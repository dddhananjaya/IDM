// Installs an older copy of the app and lets it update itself to the one that `npm run dist` built.
// Changes the current Windows account, so it is meant for the build server.
import { execFileSync, execSync } from 'node:child_process'
import { createReadStream, existsSync } from 'node:fs'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { basename, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { _electron } from 'playwright-core'

const root = join(import.meta.dirname, '..')
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const OLD = '0.0.1'
const folder = join(process.env.LOCALAPPDATA, 'Programs', 'Rivulet')
const exe = join(folder, 'Rivulet.exe')
const settings = join(process.env.APPDATA, 'Rivulet', 'settings.json')
const installedVersion = () =>
  execFileSync('powershell', ['-NoProfile', '-C', `(Get-Item '${exe}').VersionInfo.ProductVersion`], { encoding: 'utf8' }).trim()
const answers = () => fetch('http://127.0.0.1:17651/ping').then(() => true, () => false)

async function until(what, test, seconds) {
  const start = Date.now()
  while (Date.now() - start < seconds * 1000) {
    if (await test()) return console.log(`ok: ${what} (${Math.round((Date.now() - start) / 1000)} s)`)
    await sleep(1000)
  }
  throw new Error(`Failed: ${what}`)
}

execSync(
  `npx electron-builder --win nsis --publish never -c.extraMetadata.version=${OLD} -c.directories.output=dist-old -c.compression=store`,
  { cwd: root, stdio: 'inherit' }
)
execFileSync(join(root, 'dist-old', `Rivulet-Setup-${OLD}.exe`), ['/S'])
await until('the older version is installed', () => existsSync(exe) && installedVersion().startsWith(OLD), 60)
await mkdir(join(settings, '..'), { recursive: true })
await writeFile(settings, JSON.stringify({ maxConcurrent: 7, closeToTray: true }))

const server = createServer(async (request, response) => {
  const path = join(root, 'dist', basename(request.url))
  response.setHeader('content-length', (await stat(path)).size)
  createReadStream(path).pipe(response)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))

const app = await _electron.launch({
  executablePath: exe,
  env: { ...process.env, RIVULET_UPDATE_URL: `http://127.0.0.1:${server.address().port}/update.json` }
})
const page = await app.firstWindow()
await page.getByText(`Rivulet ${version} is available`).waitFor({ timeout: 30_000 })
const closed = new Promise((resolve) => app.once('close', resolve))
await page.getByRole('button', { name: 'Update now' }).click()
await closed
console.log('ok: the older version closed itself')
await until('the new version is installed', () => existsSync(exe) && installedVersion().startsWith(version), 180)
await until('the new version opened by itself', answers, 60)
if (JSON.parse(await readFile(settings, 'utf8')).maxConcurrent !== 7) throw new Error('The settings were lost')
console.log('ok: the settings are kept')
execFileSync('taskkill', ['/F', '/IM', 'Rivulet.exe'])
server.close()
