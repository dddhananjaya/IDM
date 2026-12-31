import { FolderOpen } from 'lucide-react'
import { useEffect, useState } from 'react'
import { APP_NAME, COMPANY_NAME, MADE_IN } from '../../shared/app'
import type { AppInfo, Settings, UpdateState } from '../../shared/types'
import { Check, Dialog, Field } from './Dialog'
import logo from '../../../build/icon.svg'

const TABS = ['General', 'Transfers', 'Schedule', 'Browser', 'About'] as const
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

const UPDATE_TEXT: Record<UpdateState['phase'], string> = {
  idle: '',
  checking: 'Checking',
  current: 'You have the newest version.',
  available: 'Rivulet closes, updates and opens again.',
  downloading: 'Downloading the new version',
  installing: 'Installing the new version'
}

interface Props {
  settings: Settings
  onSaved(settings: Settings): void
  onClose(): void
}

export function SettingsDialog({ settings, onSaved, onClose }: Props) {
  const [tab, setTab] = useState<(typeof TABS)[number]>('General')
  const [draft, setDraft] = useState(settings)
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const [updating, setUpdating] = useState<'busy' | 'done' | null>(null)
  const [update, setUpdate] = useState<UpdateState | null>(null)
  useEffect(() => void window.api.info().then(setInfo), [])
  useEffect(() => {
    void window.api.updateState().then(setUpdate)
    return window.api.onUpdate(setUpdate)
  }, [])

  const set = (patch: Partial<Settings>): void => setDraft((d) => ({ ...d, ...patch }))
  const setSchedule = (patch: Partial<Settings['schedule']>): void => set({ schedule: { ...draft.schedule, ...patch } })

  const save = async (): Promise<void> => {
    try {
      if (draft.proxyMode === 'manual' && !/^(https?|socks5):\/\/[^/\s]+/i.test(draft.proxyUrl)) {
        setTab('Transfers')
        throw new Error('The proxy address must look like http://host:8080 or socks5://host:1080')
      }
      if (draft.schedule.enabled && !draft.schedule.days.length) {
        setTab('Schedule')
        throw new Error('Choose at least one day, or turn the schedule off')
      }
      onSaved(await window.api.saveSettings(draft))
      onClose()
    } catch (problem) {
      setError((problem as Error).message)
    }
  }

  return (
    <Dialog
      title="Settings"
      className="settings"
      onClose={onClose}
      onSubmit={() => void save()}
      footer={
        <>
          {error && <p className="bad" role="alert">{error}</p>}
          <button type="button" onClick={onClose}>Cancel</button>
          <button className="primary">Save</button>
        </>
      }
    >
      <nav role="tablist">
        {TABS.map((name) => (
          <button key={name} type="button" role="tab" aria-selected={tab === name} onClick={() => setTab(name)}>
            {name}
          </button>
        ))}
      </nav>
      <div className="panel" role="tabpanel" aria-label={tab}>
        {tab === 'General' && (
          <>
            <div className="field">
              <span>Download folder</span>
              <div className="joined">
                <input aria-label="Download folder" readOnly value={draft.downloadDirectory} />
                <button
                  type="button"
                  onClick={async () => {
                    const folder = await window.api.pickDirectory(draft.downloadDirectory)
                    if (folder) set({ downloadDirectory: folder })
                  }}
                >
                  <FolderOpen size={16} /> Change
                </button>
              </div>
            </div>
            <Check
              label="Sort files into folders by type"
              hint="Video, Music, Documents, Programs, Archives and Images"
              checked={draft.useCategoryFolders}
              onChange={(useCategoryFolders) => set({ useCategoryFolders })}
            />
            <Field label="Appearance">
              <select value={draft.theme} onChange={(e) => set({ theme: e.target.value as Settings['theme'] })}>
                <option value="system">Same as Windows</option>
                <option value="light">Light</option>
                <option value="dark">Dark</option>
              </select>
            </Field>
            <Check label="Notify when a download finishes or fails" checked={draft.notifications} onChange={(notifications) => set({ notifications })} />
            <Check label="Offer to download links that I copy" checked={draft.watchClipboard} onChange={(watchClipboard) => set({ watchClipboard })} />
            <Check label="Keep running in the tray when the window is closed" checked={draft.closeToTray} onChange={(closeToTray) => set({ closeToTray })} />
            <Check label="Look for new versions of Rivulet and tell me" checked={draft.checkForUpdates} onChange={(checkForUpdates) => set({ checkForUpdates })} />
            <Check label="Start when I sign in to Windows" checked={draft.launchAtLogin} onChange={(launchAtLogin) => set({ launchAtLogin })} />
          </>
        )}
        {tab === 'Transfers' && (
          <>
            <div className="grid">
              <Field label="Downloads at once">
                <input type="number" min={1} max={20} value={draft.maxConcurrent} onChange={(e) => set({ maxConcurrent: Number(e.target.value) })} />
              </Field>
              <Field label="Connections per download">
                <input type="number" min={1} max={32} value={draft.connections} onChange={(e) => set({ connections: Number(e.target.value) })} />
              </Field>
              <Field label="Total speed limit (KB/s)">
                <input
                  type="number"
                  min={1}
                  value={Math.round(draft.speedLimit / 1024)}
                  onChange={(e) => set({ speedLimit: Number(e.target.value) * 1024 })}
                />
              </Field>
              <Field label="Retries per connection">
                <input type="number" min={0} max={100} value={draft.retries} onChange={(e) => set({ retries: Number(e.target.value) })} />
              </Field>
            </div>
            <Check label="Limit the total speed" checked={draft.speedLimitEnabled} onChange={(speedLimitEnabled) => set({ speedLimitEnabled })} />
            <Field label="Proxy">
              <select value={draft.proxyMode} onChange={(e) => set({ proxyMode: e.target.value as Settings['proxyMode'] })}>
                <option value="system">Use the Windows proxy settings</option>
                <option value="none">No proxy</option>
                <option value="manual">Use this proxy</option>
              </select>
            </Field>
            {draft.proxyMode === 'manual' && (
              <Field label="Proxy address">
                <input value={draft.proxyUrl} placeholder="http://host:8080" spellCheck={false} onChange={(e) => set({ proxyUrl: e.target.value.trim() })} />
              </Field>
            )}
            <div className="field">
              <span>Video support</span>
              <div className="update">
                <button
                  type="button"
                  disabled={updating === 'busy'}
                  onClick={() => {
                    setError('')
                    setUpdating('busy')
                    window.api.updateVideoSupport().then(
                      (next) => { setInfo(next); setUpdating('done') },
                      (problem) => { setError(problem.message); setUpdating(null) }
                    )
                  }}
                >
                  {updating === 'busy' ? 'Updating' : 'Update now'}
                </button>
                <small role="status">
                  Version {info?.videoVersion}{updating === 'done' ? ', up to date' : ''}. Video sites change often, so update this when one stops working.
                </small>
              </div>
            </div>
            <Field label="Browser identity (User-Agent)">
              <input value={draft.userAgent} spellCheck={false} onChange={(e) => set({ userAgent: e.target.value })} />
            </Field>
          </>
        )}
        {tab === 'Schedule' && (
          <>
            <Check
              label="Run the queue only at certain times"
              hint="Downloads that you start by hand ignore the schedule."
              checked={draft.schedule.enabled}
              onChange={(enabled) => setSchedule({ enabled })}
            />
            <fieldset disabled={!draft.schedule.enabled}>
              <div className="grid">
                <Field label="Start">
                  <input type="time" required value={draft.schedule.start} onChange={(e) => setSchedule({ start: e.target.value })} />
                </Field>
                <Field label="Stop">
                  <input type="time" required value={draft.schedule.stop} onChange={(e) => setSchedule({ stop: e.target.value })} />
                </Field>
              </div>
              <div className="days" role="group" aria-label="Days">
                {DAYS.map((name, day) => {
                  const on = draft.schedule.days.includes(day)
                  return (
                    <button
                      key={name}
                      type="button"
                      aria-pressed={on}
                      onClick={() => setSchedule({ days: on ? draft.schedule.days.filter((d) => d !== day) : [...draft.schedule.days, day] })}
                    >
                      {name}
                    </button>
                  )
                })}
              </div>
              <small>When the stop time is earlier than the start time, the queue runs past midnight.</small>
            </fieldset>
          </>
        )}
        {tab === 'Browser' && (
          <>
            <Check
              label="Accept downloads from the browser extension"
              checked={draft.browserIntegration}
              onChange={(browserIntegration) => set({ browserIntegration })}
            />
            <Check
              label="Ask before each browser download starts"
              checked={draft.confirmBrowserDownloads}
              onChange={(confirmBrowserDownloads) => set({ confirmBrowserDownloads })}
            />
            {info?.integrationError && <p className="bad">{info.integrationError}</p>}
            <div className="steps">
              <h3>Connect Chrome or Edge</h3>
              <ol>
                <li>Open <code>chrome://extensions</code> or <code>edge://extensions</code> and turn on Developer mode.</li>
                <li>
                  Choose “Load unpacked” and select the extension folder.{' '}
                  <button type="button" className="link" onClick={() => window.api.openExtensionFolder().catch((e) => setError(e.message))}>
                    Show the folder
                  </button>
                </li>
                <li>Click the extension’s icon and paste this pairing code.</li>
              </ol>
              <div className="joined">
                <input aria-label="Pairing code" readOnly value={info?.pairingCode ?? ''} />
                <button
                  type="button"
                  onClick={async () => {
                    await window.api.copyText(info?.pairingCode ?? '')
                    setCopied(true)
                  }}
                >
                  {copied ? 'Copied' : 'Copy'}
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    setInfo(await window.api.resetPairingCode())
                    setCopied(false)
                  }}
                >
                  New code
                </button>
              </div>
            </div>
          </>
        )}
        {tab === 'About' && (
          <div className="about">
            <img src={logo} alt="" />
            <h3>{APP_NAME}</h3>
            <p className="muted">Version {info?.version}</p>
            <dl>
              <dt>Developed by</dt>
              <dd>{COMPANY_NAME}</dd>
            </dl>
            <p>{MADE_IN}</p>
            <div className="version">
              {update?.phase === 'available' ? (
                <button type="button" className="primary" onClick={() => { void window.api.installUpdate(); onClose() }}>
                  Update to {update.version}
                </button>
              ) : (
                <button type="button" disabled={update?.phase !== 'idle' && update?.phase !== 'current'} onClick={() => void window.api.checkForUpdate()}>
                  Check for updates
                </button>
              )}
              <small role="status" className={update?.error ? 'bad' : ''}>{update && (update.error || UPDATE_TEXT[update.phase])}</small>
            </div>
          </div>
        )}
      </div>
    </Dialog>
  )
}
