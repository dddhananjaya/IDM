import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { cp, mkdtemp, rm, rmdir } from 'node:fs/promises'
import type { Server } from 'node:http'
import { dirname, extname, join } from 'node:path'
import {
  app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, Notification,
  powerSaveBlocker, safeStorage, session, shell, Tray
} from 'electron'
import { APP_NAME, INTEGRATION_PORT, UPDATE_URL } from '../shared/app'
import { isDownloadUrl } from '../shared/batch'
import type { AddPrompt, AddRequest, Api, AppInfo, ItemAction, ItemPatch, Settings, Snapshot } from '../shared/types'
import icon from '../../build/icon.png?asset'
import { finalPath, partPath } from './engine/download'
import { describeError } from './engine/errors'
import { Manager, type StoredItem } from './engine/manager'
import { defaultSettings, normalizeSettings } from './engine/settings'
import { JsonStore } from './engine/store'
import { Updater } from './engine/update'
import { startIntegration } from './integration'
import { scanInWindow } from './scan'
import { cleanVideoFolder, updateYtDlp, videoTools, videoVersion } from './videoTools'

const isWindows = process.platform === 'win32'
/** Another address, for trying an update before it is on the website. */
const testUpdateUrl = process.env.RIVULET_UPDATE_URL
const UPDATE_INTERVAL = 6 * 60 * 60_000
const UPDATE_REMINDER = 7 * 24 * 60 * 60_000
const loginItem = { path: process.env.PORTABLE_EXECUTABLE_FILE ?? process.execPath, args: ['--hidden'] }

let window: BrowserWindow | null = null
let tray: Tray | null = null
let manager: Manager
let settings: Settings
let settingsStore: JsonStore<Partial<Settings>>
let pairingStore: JsonStore<{ code: string }>
let pairingCode = ''
let integration: Server | null = null
let integrationError: string | null = null
let quitting = false
let updater: Updater
let updateStore: JsonStore<{ version: string; at: number }>
let lastUpdateCheck = 0
/** Runs once everything is saved and the app is about to end. */
let runInstaller: (() => void) | null = null
let finding: AbortController | null = null
let lastClipboard = ''
let blocker: number | null = null
/** Links that arrive before the window has loaded. */
let pendingPrompts: AddPrompt[] = []
let windowReady = false

if (!app.requestSingleInstanceLock()) {
  app.exit()
} else {
  app.on('second-instance', () => showWindow())
  app.on('window-all-closed', () => app.quit())
  app.on('before-quit', (event) => {
    if (quitting) return
    event.preventDefault()
    quitting = true
    finding?.abort()
    updater?.stop()
    integration?.close()
    void Promise.resolve(manager?.close())
      .catch((error) => console.error('Could not save on exit:', error))
      .finally(() => {
        runInstaller?.()
        app.exit()
      })
  })
  app.whenReady().then(start).catch((error) => {
    dialog.showErrorBox(`${APP_NAME} could not start`, describeError(error))
    app.exit(1)
  })
}

async function start(): Promise<void> {
  app.setAppUserModelId('app.rivulet.desktop')
  Menu.setApplicationMenu(null)
  const data = app.getPath('userData')
  settingsStore = new JsonStore(join(data, 'settings.json'))
  settings = normalizeSettings(await settingsStore.load({}), defaultSettings(app.getPath('downloads')))
  pairingStore = new JsonStore(join(data, 'pairing.json'))
  pairingCode = (await pairingStore.load({ code: '' })).code || (await newPairingCode())

  manager = new Manager({
    store: new JsonStore<StoredItem[]>(join(data, 'downloads.json')),
    settings,
    resolveSystemProxy,
    videoTools,
    scan: (url, signal) => scanInWindow(url, signal, settings),
    seal: (text) => (safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(text).toString('base64') : null),
    unseal: (sealed) => {
      try {
        return safeStorage.decryptString(Buffer.from(sealed, 'base64'))
      } catch {
        return null
      }
    }
  })
  manager.on('change', pushSnapshot)
  manager.on('completed', (item) => notify('Download complete', item.filename, () => shell.showItemInFolder(finalPath(item))))
  manager.on('failed', (item) => notify('Download failed', `${item.filename}\n${item.error}`, showWindow))
  const updates = join(data, 'updates')
  // After an update the installer is no longer needed.
  await rm(updates, { recursive: true, force: true }).catch(() => {})
  updateStore = new JsonStore(join(data, 'update-notice.json'))
  updater = new Updater({
    manifestUrl: testUpdateUrl ?? UPDATE_URL,
    currentVersion: app.getVersion(),
    directory: updates,
    resolveProxy: (url) => manager.proxyFor(url),
    onChange: (state) => {
      if (window && !window.isDestroyed()) window.webContents.send('update', state)
    },
    install: (path) => void installAndRestart(path)
  })
  registerIpc()
  claimLoginItem()
  nativeTheme.themeSource = settings.theme
  nativeTheme.on('updated', styleTitleBar)
  await cleanVideoFolder().catch(() => {})
  await manager.start()
  createWindow(!process.argv.includes('--hidden'))
  createTray()
  await applyIntegration()
  await copyExtension().catch((error) => console.error('Could not copy the browser extension:', error))
  lastClipboard = (await clipboard.readText()).trim()
  setInterval(() => void checkClipboard().catch(() => {}), 1000)
  if (app.isPackaged || testUpdateUrl) {
    // Looks at the clock often, because a timer stands still while the computer sleeps.
    const look = (): void => void lookForUpdate().catch((error) => console.error('Could not check for updates:', error))
    setTimeout(look, testUpdateUrl ? 0 : 15_000)
    setInterval(look, 10 * 60_000)
  }
}

async function lookForUpdate(): Promise<void> {
  if (!settings.checkForUpdates || Date.now() - lastUpdateCheck < UPDATE_INTERVAL) return
  lastUpdateCheck = Date.now()
  const { phase, version } = await updater.check(true)
  if (phase !== 'available') return
  const last = await updateStore.load({ version: '', at: 0 })
  if (last.version === version && Date.now() - last.at < UPDATE_REMINDER) return
  await updateStore.save({ version, at: Date.now() })
  notify(`${APP_NAME} ${version} is available`, 'Click here to update.', showWindow, true)
}

/** The user's own folder needs no permission; one for all users does. */
async function canReplaceApp(): Promise<boolean> {
  try {
    await rmdir(await mkdtemp(join(dirname(process.execPath), 'update-')))
    return true
  } catch {
    return false
  }
}

async function installAndRestart(path: string): Promise<void> {
  // The portable version has no installation to replace, so its user goes through the normal
  // steps. So does someone who must let Windows change an installation for all users.
  const args = process.env.PORTABLE_EXECUTABLE_FILE ? [] : (await canReplaceApp()) ? ['--updated', '/S', '--force-run'] : ['--updated']
  runInstaller = () => spawn(path, args, { detached: true, stdio: 'ignore' }).on('error', () => {}).unref()
  app.quit()
}

/**
 * After moving from the portable version, Windows would still start that one at
 * sign-in. An entry that is already right stays as it is, because the user may
 * have turned it off in Task Manager.
 */
function claimLoginItem(): void {
  if (!app.isPackaged || process.env.PORTABLE_EXECUTABLE_FILE || !settings.launchAtLogin) return
  if (!app.getLoginItemSettings(loginItem).openAtLogin) app.setLoginItemSettings({ ...loginItem, openAtLogin: true })
}

/** Translates Chromium's answer, such as "PROXY host:8080; DIRECT". */
async function resolveSystemProxy(url: string): Promise<string | null> {
  const [first] = (await session.defaultSession.resolveProxy(url)).split(';')
  const [kind, address] = first.trim().split(/\s+/)
  if (!address) return null
  const schemes: Record<string, string> = { PROXY: 'http', HTTPS: 'https', SOCKS5: 'socks5' }
  return schemes[kind] ? `${schemes[kind]}://${address}` : null
}

const titleBarColors = (): Electron.TitleBarOverlayOptions =>
  nativeTheme.shouldUseDarkColors
    ? { color: '#161a22', symbolColor: '#c3cad6', height: 47 }
    : { color: '#ffffff', symbolColor: '#434c5c', height: 47 }

function styleTitleBar(): void {
  if (isWindows) window?.setTitleBarOverlay(titleBarColors())
}

function createWindow(show: boolean): void {
  window = new BrowserWindow({
    width: 1160,
    height: 740,
    minWidth: 820,
    minHeight: 520,
    show: false,
    title: APP_NAME,
    icon,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#161a22' : '#ffffff',
    ...(isWindows ? { titleBarStyle: 'hidden' as const, titleBarOverlay: titleBarColors() } : {}),
    webPreferences: { preload: join(import.meta.dirname, '../preload/index.cjs'), sandbox: true }
  })
  if (show) window.once('ready-to-show', () => window?.show())
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.webContents.on('did-start-loading', () => (windowReady = false))
  window.on('close', (event) => {
    if (quitting || !settings.closeToTray) return
    event.preventDefault()
    window?.hide()
  })
  const devServer = process.env.ELECTRON_RENDERER_URL
  if (devServer && !app.isPackaged) void window.loadURL(devServer)
  else void window.loadFile(join(import.meta.dirname, '../renderer/index.html'))
}

function showWindow(): void {
  if (!window) return
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}

function createTray(): void {
  tray = new Tray(nativeImage.createFromPath(icon).resize({ width: 16, height: 16 }))
  tray.setToolTip(APP_NAME)
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: `Open ${APP_NAME}`, click: showWindow },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() }
    ])
  )
  tray.on('click', showWindow)
}

function snapshot(): Snapshot {
  return { items: manager.views(), scheduleOpen: manager.scheduleOpen }
}

function pushSnapshot(): void {
  const active = manager.activeCount
  if (active && blocker === null) blocker = powerSaveBlocker.start('prevent-app-suspension')
  if (!active && blocker !== null) {
    powerSaveBlocker.stop(blocker)
    blocker = null
  }
  if (!window || window.isDestroyed()) return
  const current = snapshot()
  const running = current.items.filter((i) => i.status === 'downloading' && i.size > 0)
  const total = running.reduce((sum, i) => sum + i.size, 0)
  window.setProgressBar(total ? running.reduce((sum, i) => sum + i.received, 0) / total : -1)
  if (window.isVisible()) window.webContents.send('snapshot', current)
}

function notify(title: string, body: string, onClick: () => void, wanted = settings.notifications): void {
  if (!wanted || !Notification.isSupported()) return
  const notification = new Notification({ title, body, icon })
  notification.on('click', onClick)
  notification.show()
}

function promptAdd(prompt: AddPrompt): void {
  showWindow()
  if (windowReady) window?.webContents.send('add-prompt', prompt)
  else pendingPrompts.push(prompt)
}

async function checkClipboard(): Promise<void> {
  if (!settings.watchClipboard) return
  const text = (await clipboard.readText()).trim()
  if (text === lastClipboard) return
  lastClipboard = text
  if (!isDownloadUrl(text)) return
  const extension = extname(new URL(text).pathname).slice(1).toLowerCase()
  if (settings.categories.some((c) => c.extensions.includes(extension))) promptAdd({ url: text, source: 'clipboard' })
}

async function newPairingCode(): Promise<string> {
  const code = randomBytes(16).toString('hex')
  await pairingStore.save({ code })
  return code
}

async function applyIntegration(): Promise<void> {
  if (!settings.browserIntegration) {
    integration?.close()
    integration = null
    integrationError = null
    return
  }
  if (integration) return
  try {
    integration = await startIntegration(INTEGRATION_PORT, {
      pairingCode: () => pairingCode,
      probe: (request) => manager.probe(request),
      accept: async (request) => {
        if (settings.confirmBrowserDownloads) promptAdd({ ...request, source: 'browser' })
        else await manager.add(request)
      }
    })
    integrationError = null
  } catch (error) {
    integrationError =
      (error as NodeJS.ErrnoException).code === 'EADDRINUSE'
        ? `Another program is using port ${INTEGRATION_PORT}, so the browser extension cannot connect.`
        : describeError(error)
  }
}

/**
 * The browser loads the extension from its folder at every start. The portable
 * version unpacks itself into a temporary folder, so the browser needs a lasting copy.
 */
async function copyExtension(): Promise<string> {
  const target = join(app.getPath('userData'), 'extension')
  await cp(join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'extension'), target, { recursive: true })
  return target
}

const info = (): AppInfo => ({ version: app.getVersion(), platform: process.platform, pairingCode, integrationError, videoVersion: videoVersion() })

function registerIpc(): void {
  type Handlers = Omit<Api, 'onSnapshot' | 'onAddPrompt' | 'onUpdate'>
  const handlers: Handlers = {
    snapshot: async () => {
      windowReady = true
      for (const prompt of pendingPrompts.splice(0)) setImmediate(() => promptAdd(prompt))
      return snapshot()
    },
    settings: async () => settings,
    info: async () => info(),
    saveSettings: async (next: Settings) => {
      settings = normalizeSettings(next, defaultSettings(app.getPath('downloads')))
      await settingsStore.save(settings)
      manager.applySettings(settings)
      nativeTheme.themeSource = settings.theme
      if (app.isPackaged) {
        app.setLoginItemSettings({ ...loginItem, openAtLogin: settings.launchAtLogin })
      }
      if (settings.watchClipboard) lastClipboard = (await clipboard.readText()).trim()
      await applyIntegration()
      return settings
    },
    probe: (request: AddRequest) => manager.probe(request),
    findVideos: async (request: AddRequest) => {
      finding?.abort()
      const search = new AbortController()
      finding = search
      try {
        return await manager.findVideos(request, search.signal)
      } finally {
        if (finding === search) finding = null
      }
    },
    stopFinding: async () => finding?.abort(),
    updateVideoSupport: async () => {
      await updateYtDlp(await manager.proxyFor('https://github.com/'))
      return info()
    },
    add: async (requests: AddRequest[]) => {
      const ids: string[] = []
      for (const request of requests) ids.push(await manager.add(request))
      return ids
    },
    action: async (ids: string[], action: ItemAction) => {
      for (const id of ids) await runAction(id, action)
    },
    patch: (id: string, patch: ItemPatch) => manager.patch(id, patch),
    remove: async (ids: string[], deleteFiles: boolean) => {
      for (const id of ids) await manager.remove(id, deleteFiles)
    },
    pickDirectory: async (current?: string) => {
      const result = await dialog.showOpenDialog(window!, { defaultPath: current, properties: ['openDirectory', 'createDirectory'] })
      return result.filePaths[0] ?? null
    },
    copyText: async (text: string) => {
      lastClipboard = text.trim()
      await clipboard.writeText(text)
    },
    openExtensionFolder: async () => {
      const problem = await shell.openPath(await copyExtension())
      if (problem) throw new Error(problem)
    },
    updateState: async () => updater.state,
    checkForUpdate: () => updater.check(),
    installUpdate: () => updater.install(),
    cancelUpdate: async () => updater.stop(),
    resetPairingCode: async () => {
      pairingCode = await newPairingCode()
      return info()
    }
  }
  for (const [name, handler] of Object.entries(handlers)) {
    ipcMain.handle(name, async (event, ...args) => {
      if (event.senderFrame !== window?.webContents.mainFrame) throw new Error('Unknown sender')
      try {
        return { value: await (handler as (...args: unknown[]) => Promise<unknown>)(...args) }
      } catch (error) {
        return { error: describeError(error) }
      }
    })
  }
}

async function runAction(id: string, action: ItemAction): Promise<void> {
  const item = manager.find(id)
  switch (action) {
    case 'start':
      return manager.resume(id)
    case 'pause':
      return manager.pause(id)
    case 'restart':
      return manager.restart(id)
    case 'moveUp':
      return manager.move(id, -1)
    case 'moveDown':
      return manager.move(id, 1)
    case 'open': {
      if (item.status !== 'completed') throw new Error('The download is not complete yet')
      const problem = await shell.openPath(finalPath(item))
      if (problem) throw new Error(problem)
      return
    }
    case 'reveal':
      return shell.showItemInFolder(item.status === 'completed' ? finalPath(item) : partPath(item))
  }
}
