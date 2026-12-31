import { contextBridge, ipcRenderer } from 'electron'
import type { Api } from '../shared/types'

/** Errors cross as data, because Electron would prefix the message with its own text. */
async function call(channel: string, ...args: unknown[]): Promise<never> {
  const result = await ipcRenderer.invoke(channel, ...args)
  if (result.error !== undefined) throw new Error(result.error)
  return result.value as never
}

function listen<T>(channel: string, listener: (value: T) => void): () => void {
  const wrapped = (_event: unknown, value: T): void => listener(value)
  ipcRenderer.on(channel, wrapped)
  return () => ipcRenderer.removeListener(channel, wrapped)
}

const api: Api = {
  snapshot: () => call('snapshot'),
  settings: () => call('settings'),
  info: () => call('info'),
  saveSettings: (settings) => call('saveSettings', settings),
  probe: (request) => call('probe', request),
  findVideos: (request) => call('findVideos', request),
  stopFinding: () => call('stopFinding'),
  updateVideoSupport: () => call('updateVideoSupport'),
  add: (requests) => call('add', requests),
  action: (ids, action) => call('action', ids, action),
  patch: (id, patch) => call('patch', id, patch),
  remove: (ids, deleteFiles) => call('remove', ids, deleteFiles),
  pickDirectory: (current) => call('pickDirectory', current),
  copyText: (text) => call('copyText', text),
  openExtensionFolder: () => call('openExtensionFolder'),
  resetPairingCode: () => call('resetPairingCode'),
  updateState: () => call('updateState'),
  checkForUpdate: () => call('checkForUpdate'),
  installUpdate: () => call('installUpdate'),
  cancelUpdate: () => call('cancelUpdate'),
  onUpdate: (listener) => listen('update', listener),
  onSnapshot: (listener) => listen('snapshot', listener),
  onAddPrompt: (listener) => listen('add-prompt', listener)
}

contextBridge.exposeInMainWorld('api', api)
