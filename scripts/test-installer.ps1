# Installs, starts, updates and uninstalls the app that `npm run dist` built.
# Changes the current Windows account, so it is meant for the build server.
$ErrorActionPreference = 'Stop'
$setup = (Get-Item "$PSScriptRoot/../dist/Rivulet-Setup-*.exe").FullName
$version = (Get-Content "$PSScriptRoot/../package.json" | ConvertFrom-Json).version
$folder = "$env:LOCALAPPDATA\Programs\Rivulet"
$exe = "$folder\Rivulet.exe"
$data = "$env:APPDATA\Rivulet"
$shortcuts = "$([Environment]::GetFolderPath('Desktop'))\Rivulet.lnk", "$([Environment]::GetFolderPath('Programs'))\Rivulet.lnk"
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'

function Check($what, [scriptblock]$test, $seconds = 60) {
  for ($i = 0; $i -lt $seconds; $i++) {
    if (& $test) { return Write-Host "ok: $what" }
    Start-Sleep 1
  }
  throw "Failed: $what"
}
function Entry { Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' | Where-Object DisplayName -Like 'Rivulet*' }
function Login { (Get-ItemProperty $run -ErrorAction SilentlyContinue).'app.rivulet.desktop' }
function Install {
  $code = (Start-Process $setup '/S' -Wait -PassThru).ExitCode
  if ($code) { throw "The installer ended with $code" }
}

# What someone who used the portable version already has.
New-Item -ItemType Directory -Force $data | Out-Null
'{"launchAtLogin":true,"notifications":false}' | Set-Content "$data\settings.json"
if (!(Test-Path $run)) { New-Item -Force $run | Out-Null }
Set-ItemProperty $run 'app.rivulet.desktop' '"C:\Old\Rivulet-Portable.exe" --hidden'

Install
Check 'the app is installed' { Test-Path $exe }
Check 'the shortcuts exist' { !($shortcuts | Where-Object { !(Test-Path $_) }) }
Check 'Windows lists the app with its version and company' {
  $entry = Entry
  $entry.DisplayVersion -eq $version -and $entry.Publisher -eq 'Luminara Technologies'
}

Start-Process $exe
Check 'the installed app starts and takes over starting at sign-in' { "$(Login)".Contains($exe) }
Check 'the app answers the browser extension' { Test-NetConnection 127.0.0.1 -Port 17651 -InformationLevel Quiet -WarningAction SilentlyContinue }

Install
Check 'installing again keeps the settings and sign-in entry' { (Test-Path $exe) -and (Test-Path "$data\settings.json") -and (Login) }

Start-Process $exe
Check 'the app starts again' { Test-NetConnection 127.0.0.1 -Port 17651 -InformationLevel Quiet -WarningAction SilentlyContinue }
Start-Process "$folder\Uninstall Rivulet.exe" '/S' -Wait
Check 'uninstalling closes and removes the app' { !(Test-Path $folder) -and !(Get-Process Rivulet -ErrorAction SilentlyContinue) }
Check 'the shortcuts are gone' { !($shortcuts | Where-Object { Test-Path $_ }) }
Check 'Windows no longer lists or starts the app' { !(Entry) -and !(Login) }
Check 'the settings are kept unless asked' { Test-Path "$data\settings.json" }
