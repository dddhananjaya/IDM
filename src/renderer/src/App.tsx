import {
  AppWindow, Archive, CircleAlert, CircleArrowUp, CircleCheck, Clapperboard, Clock, Download, File, FileText, Gauge, Image, List,
  Music, Pause, Play, Plus, Search, Settings as Gear, Trash2, X, type LucideIcon
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent } from 'react'
import { APP_NAME, COMPANY_NAME, MADE_IN } from '../../shared/app'
import { parseUrls } from '../../shared/batch'
import type { AddPrompt, ItemAction, ItemView, Settings, Snapshot, UpdateState } from '../../shared/types'
import { AddDialog } from './AddDialog'
import { Details } from './Details'
import { Check, Dialog } from './Dialog'
import { bytes, isRunning, percent, speed, statusText } from './format'
import { SegmentBar } from './SegmentBar'
import { SettingsDialog } from './SettingsDialog'
import { HISTORY_SECONDS, SpeedChart } from './SpeedChart'

const STATES: { name: string; icon: LucideIcon; match(item: ItemView): boolean }[] = [
  { name: 'All', icon: List, match: () => true },
  { name: 'Downloading', icon: Download, match: isRunning },
  { name: 'Waiting', icon: Clock, match: (i) => i.status === 'queued' || i.status === 'paused' },
  { name: 'Complete', icon: CircleCheck, match: (i) => i.status === 'completed' },
  { name: 'Failed', icon: CircleAlert, match: (i) => i.status === 'error' }
]

const CATEGORY_ICONS: Record<string, LucideIcon> = {
  Video: Clapperboard,
  Music,
  Documents: FileText,
  Programs: AppWindow,
  Archives: Archive,
  Images: Image,
  Other: File
}

type Filter = { kind: 'state' | 'category'; name: string }
type History = { total: number[]; items: Map<string, number[]> }

const append = (samples: number[] | undefined, value: number): number[] => [...(samples ?? []), value].slice(-HISTORY_SECONDS)

/** One sample a second, for the speed charts. */
function useHistory(snapshot: Snapshot): History {
  const latest = useRef(snapshot)
  latest.current = snapshot
  const [history, setHistory] = useState<History>({ total: [], items: new Map() })
  useEffect(() => {
    const timer = setInterval(() => {
      const running = latest.current.items.filter(isRunning)
      setHistory((old) => ({
        total: append(old.total, running.reduce((sum, i) => sum + i.speed, 0)),
        items: new Map(running.map((i) => [i.id, append(old.items.get(i.id), i.speed)]))
      }))
    }, 1000)
    return () => clearInterval(timer)
  }, [])
  return history
}

export function App() {
  const [snapshot, setSnapshot] = useState<Snapshot>({ items: [], scheduleOpen: true })
  const [settings, setSettings] = useState<Settings | null>(null)
  const [platform, setPlatform] = useState('')
  const [version, setVersion] = useState('')
  const [filter, setFilter] = useState<Filter>({ kind: 'state', name: 'All' })
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<string[]>([])
  const [prompts, setPrompts] = useState<(AddPrompt | null)[]>([])
  const [showSettings, setShowSettings] = useState(false)
  const [removing, setRemoving] = useState<string[] | null>(null)
  const [update, setUpdate] = useState<UpdateState | null>(null)
  const [postponed, setPostponed] = useState('')
  const [message, setMessage] = useState('')
  const history = useHistory(snapshot)

  useEffect(() => {
    const stopSnapshots = window.api.onSnapshot(setSnapshot)
    const stopPrompts = window.api.onAddPrompt((prompt) => setPrompts((p) => [...p, prompt]))
    const stopUpdates = window.api.onUpdate(setUpdate)
    void window.api.updateState().then(setUpdate)
    void window.api.settings().then(setSettings)
    void window.api.info().then((info) => {
      setPlatform(info.platform)
      setVersion(info.version)
    })
    void window.api.snapshot().then(setSnapshot)
    return () => {
      stopSnapshots()
      stopPrompts()
      stopUpdates()
    }
  }, [])

  useEffect(() => {
    if (!message) return
    const timer = setTimeout(() => setMessage(''), 6000)
    return () => clearTimeout(timer)
  }, [message])

  /** Runs a command and shows its error, if any. */
  const run = useCallback((command: Promise<unknown>): void => {
    command.catch((error: Error) => setMessage(error.message))
  }, [])

  const { items, scheduleOpen } = snapshot
  const visible = useMemo(() => {
    const state = STATES.find((s) => s.name === filter.name)
    return items
      .filter((i) => (filter.kind === 'category' ? i.category === filter.name : state!.match(i)))
      .filter((i) => `${i.filename} ${i.url}`.toLowerCase().includes(query.trim().toLowerCase()))
      .toSorted((a, b) => b.createdAt - a.createdAt)
  }, [items, filter, query])
  const chosen = visible.filter((i) => selected.includes(i.id))
  const focus = chosen.length === 1 ? chosen[0] : null
  const total = items.reduce((sum, i) => sum + i.speed, 0)
  const targets = chosen.length ? chosen : visible
  const pausable = targets.filter((i) => isRunning(i) || i.status === 'queued')
  const startable = targets.filter((i) => i.status === 'paused' || i.status === 'error')
  const dialogOpen = prompts.length > 0 || showSettings || removing !== null

  const act = (ids: string[], action: ItemAction): void => run(window.api.action(ids, action))

  const select = (event: MouseEvent, id: string): void => {
    if (event.shiftKey && selected.length) {
      const from = visible.findIndex((i) => i.id === selected[0])
      const to = visible.findIndex((i) => i.id === id)
      const range = visible.slice(Math.min(from, to), Math.max(from, to) + 1).map((i) => i.id)
      setSelected([selected[0], ...range.filter((i) => i !== selected[0])])
    } else if (event.ctrlKey || event.metaKey) {
      setSelected((s) => (s.includes(id) ? s.filter((i) => i !== id) : [...s, id]))
    } else {
      setSelected([id])
    }
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const typing = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement
      if (dialogOpen || typing) return
      if (event.key === 'Delete' && chosen.length) setRemoving(chosen.map((i) => i.id))
      if (event.key === 'Escape') setSelected([])
      if (event.ctrlKey && event.key === 'a') {
        event.preventDefault()
        setSelected(visible.map((i) => i.id))
      }
      if (event.ctrlKey && event.key === 'n') setPrompts([null])
    }
    const onPaste = (event: ClipboardEvent): void => {
      if (dialogOpen || event.target instanceof HTMLInputElement) return
      const urls = parseUrls(event.clipboardData?.getData('text') ?? '')
      if (urls.length) setPrompts([{ url: urls.join('\n'), source: 'clipboard' }])
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('paste', onPaste)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('paste', onPaste)
    }
  })

  const onDrop = (event: DragEvent): void => {
    event.preventDefault()
    const urls = parseUrls(event.dataTransfer.getData('text/uri-list') || event.dataTransfer.getData('text'))
    if (urls.length && !dialogOpen) setPrompts([{ url: urls.join('\n'), source: 'drop' }])
  }

  if (!settings) return null
  const updating = update?.phase === 'downloading' || update?.phase === 'installing'
  const offered = updating || (update?.phase === 'available' && postponed !== update.version) ? update : null
  const navItem = (kind: Filter['kind'], name: string, Icon: LucideIcon, count: number) => (
    <button
      key={name}
      aria-current={filter.kind === kind && filter.name === name}
      onClick={() => {
        setFilter({ kind, name })
        setSelected([])
      }}
    >
      <Icon size={17} /> {name} {count > 0 && <span>{count}</span>}
    </button>
  )

  return (
    <div className={`app ${platform === 'win32' ? 'overlay' : ''} ${offered ? 'with-update' : ''}`} onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
      <header className="titlebar">
        <strong className="brand">{APP_NAME}</strong>
        <button className="primary" onClick={() => setPrompts([null])}><Plus size={17} /> Add download</button>
        <button className="fold" aria-label={chosen.length ? 'Start' : 'Start all'} disabled={!startable.length} onClick={() => act(startable.map((i) => i.id), 'start')}>
          <Play size={16} /> <span>{chosen.length ? 'Start' : 'Start all'}</span>
        </button>
        <button className="fold" aria-label={chosen.length ? 'Pause' : 'Pause all'} disabled={!pausable.length} onClick={() => act(pausable.map((i) => i.id), 'pause')}>
          <Pause size={16} /> <span>{chosen.length ? 'Pause' : 'Pause all'}</span>
        </button>
        <button className="fold" aria-label="Delete" disabled={!chosen.length} title="Cancel or delete the selected downloads" onClick={() => setRemoving(chosen.map((i) => i.id))}>
          <Trash2 size={16} /> <span>Delete</span>
        </button>
        <label className="search">
          <Search size={16} />
          <input type="search" aria-label="Search downloads" placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <button
          aria-pressed={settings.speedLimitEnabled}
          title={`Limit the total speed to ${speed(settings.speedLimit)}`}
          onClick={() => run(window.api.saveSettings({ ...settings, speedLimitEnabled: !settings.speedLimitEnabled }).then(setSettings))}
        >
          <Gauge size={16} /> {settings.speedLimitEnabled ? speed(settings.speedLimit) : 'No limit'}
        </button>
        <button className="icon" aria-label="Settings" title="Settings" onClick={() => setShowSettings(true)}><Gear size={18} /></button>
      </header>

      {offered && <UpdateBar update={offered} onLater={() => setPostponed(offered.version)} />}

      <nav className="sidebar" aria-label="Filter downloads">
        {STATES.map((s) => navItem('state', s.name, s.icon, items.filter(s.match).length))}
        <h2>File types</h2>
        {[...settings.categories.map((c) => c.name), 'Other'].map((name) =>
          navItem('category', name, CATEGORY_ICONS[name] ?? File, items.filter((i) => i.category === name).length)
        )}
        <div className="total">
          <span>Total speed</span>
          <strong>{speed(total)}</strong>
          <SpeedChart samples={history.total} height={40} label={`Total speed over the last minute, now ${speed(total)}`} />
        </div>
        <footer className="credit">
          <p>{APP_NAME} {version}</p>
          <p>{COMPANY_NAME}</p>
          <p>{MADE_IN}</p>
        </footer>
      </nav>

      <main onClick={(e) => e.target === e.currentTarget && setSelected([])}>
        {visible.length === 0 ? (
          <div className="empty">
            <h2>{items.length ? 'Nothing matches this view' : 'No downloads yet'}</h2>
            <p>{items.length ? 'Choose another filter or clear the search.' : 'Paste a link, drop one here, or press Ctrl+N.'}</p>
          </div>
        ) : (
          <ul aria-label="Downloads">
            {visible.map((item) => (
              <Row
                key={item.id}
                item={item}
                scheduleOpen={scheduleOpen}
                selected={selected.includes(item.id)}
                onSelect={(event) => select(event, item.id)}
                onAction={(action) => act([item.id], action)}
                onRemove={() => setRemoving([item.id])}
              />
            ))}
          </ul>
        )}
      </main>

      {focus && (
        <Details
          key={focus.id}
          item={focus}
          history={history.items.get(focus.id) ?? []}
          scheduleOpen={scheduleOpen}
          onAction={(action) => act([focus.id], action)}
          onPatch={(patch) => run(window.api.patch(focus.id, patch))}
          onRemove={() => setRemoving([focus.id])}
        />
      )}

      {message && <div className="toast" role="alert">{message}</div>}
      {/* One at a time, in the order they arrived. */}
      {prompts.length > 0 && (
        <AddDialog
          key={prompts[0]?.url ?? 'new'}
          prompt={prompts[0]}
          settings={settings}
          onClose={() => setPrompts((p) => p.slice(1))}
        />
      )}
      {showSettings && <SettingsDialog settings={settings} onSaved={setSettings} onClose={() => setShowSettings(false)} />}
      {removing && (
        <RemoveDialog
          items={items.filter((i) => removing.includes(i.id))}
          onClose={() => setRemoving(null)}
          onRemove={(deleteFiles) => {
            run(window.api.remove(removing, deleteFiles))
            setRemoving(null)
            setSelected([])
          }}
        />
      )}
    </div>
  )
}

function UpdateBar({ update, onLater }: { update: UpdateState; onLater(): void }) {
  const { phase, version, notes, percent: done, error } = update
  return (
    <section className="update-bar" aria-label="Update">
      <CircleArrowUp size={20} />
      <div role="status">
        <strong>
          {phase === 'available' && `${APP_NAME} ${version} is available`}
          {phase === 'downloading' && `Downloading ${APP_NAME} ${version}, ${done}%`}
          {phase === 'installing' && `Installing ${APP_NAME} ${version}`}
        </strong>
        {error ? (
          <p className="bad">{error}</p>
        ) : (
          <p>{phase === 'available' ? notes : `${APP_NAME} will close, update and open again. Your downloads carry on afterwards.`}</p>
        )}
      </div>
      {phase === 'available' && (
        <>
          <button onClick={onLater}>Later</button>
          <button className="primary" onClick={() => void window.api.installUpdate()}>{error ? 'Try again' : 'Update now'}</button>
        </>
      )}
      {phase === 'downloading' && <button onClick={() => void window.api.cancelUpdate()}>Cancel</button>}
    </section>
  )
}

interface RowProps {
  item: ItemView
  selected: boolean
  scheduleOpen: boolean
  onSelect(event: MouseEvent): void
  onAction(action: ItemAction): void
  onRemove(): void
}

function Row({ item, selected, scheduleOpen, onSelect, onAction, onRemove }: RowProps) {
  const Icon = CATEGORY_ICONS[item.category] ?? File
  const running = isRunning(item)
  const done = item.status === 'completed'
  const progress = percent(item)
  return (
    <li className={selected ? 'selected' : ''} onClick={onSelect} onDoubleClick={() => done && onAction('open')}>
      <Icon className="kind" size={20} />
      <div className="summary">
        <button className="name" title={item.filename}>{item.filename}</button>
        {!done && <SegmentBar item={item} />}
        <div className="line">
          <span className={item.status === 'error' ? 'bad' : ''}>{statusText(item, scheduleOpen)}</span>
          <span>{item.size < 0 && !item.received ? '' : done || !item.received ? bytes(item.size) : item.size < 0 ? bytes(item.received) : `${bytes(item.received)} of ${bytes(item.size)}`}</span>
        </div>
      </div>
      <div className="rate">
        {running && <strong>{speed(item.speed)}</strong>}
        {!done && progress !== null && <span>{progress}%</span>}
      </div>
      {/* A click here must not also select or open the row. */}
      <div className="row-actions" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
        {!done && (
          <button
            className="icon"
            aria-label={`${running ? 'Pause' : 'Start'} ${item.filename}`}
            title={running ? 'Pause' : 'Start'}
            onClick={() => onAction(running ? 'pause' : 'start')}
          >
            {running ? <Pause size={18} /> : <Play size={18} />}
          </button>
        )}
        <button className="icon" aria-label={`${done ? 'Delete' : 'Cancel'} ${item.filename}`} title={done ? 'Delete' : 'Cancel'} onClick={onRemove}>
          {done ? <Trash2 size={18} /> : <X size={18} />}
        </button>
      </div>
    </li>
  )
}

function RemoveDialog({ items, onClose, onRemove }: { items: ItemView[]; onClose(): void; onRemove(deleteFiles: boolean): void }) {
  const [deleteFiles, setDeleteFiles] = useState(false)
  const finished = items.some((i) => i.status === 'completed')
  const unfinished = items.some((i) => i.status !== 'completed')
  const verb = finished ? 'Delete' : 'Cancel'
  const what = items.length === 1 ? 'download' : `${items.length} downloads`
  return (
    <Dialog
      title={`${verb} ${what}`}
      onClose={onClose}
      onSubmit={() => onRemove(deleteFiles)}
      footer={
        <>
          <button type="button" onClick={onClose}>Keep</button>
          <button className="danger" autoFocus>{verb} {what}</button>
        </>
      }
    >
      {items.length === 1 && <p className="wrap">{items[0].filename}</p>}
      {unfinished && <p>Unfinished downloads stop, and the parts already downloaded are deleted.</p>}
      {finished && <Check label="Also delete the finished files from this computer" checked={deleteFiles} onChange={setDeleteFiles} />}
    </Dialog>
  )
}
