import { ArrowDown, ArrowUp, Copy, ExternalLink, FolderOpen, Pause, Play, RotateCcw, Trash2, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { ItemAction, ItemPatch, ItemView } from '../../shared/types'
import { Dialog, Field } from './Dialog'
import { bytes, dateTime, isRunning, percent, speed, statusText } from './format'
import { SegmentBar } from './SegmentBar'
import { SpeedChart } from './SpeedChart'

interface Props {
  item: ItemView
  history: number[]
  scheduleOpen: boolean
  onAction(action: ItemAction): void
  onPatch(patch: ItemPatch): void
  onRemove(): void
}

export function Details({ item, history, scheduleOpen, onAction, onPatch, onRemove }: Props) {
  const [replacing, setReplacing] = useState(false)
  const done = item.status === 'completed'
  const running = isRunning(item)
  const progress = percent(item)
  return (
    <aside className="details" aria-label="Download details">
      <h2 title={item.filename}>{item.filename}</h2>
      <p className={item.status === 'error' ? 'bad' : 'muted'}>{statusText(item, scheduleOpen)}</p>

      <SegmentBar item={item} tall />
      <div className="figures">
        <strong>{progress === null ? bytes(item.received) : `${progress}%`}</strong>
        <span>{item.size < 0 ? 'Unknown size' : done ? bytes(item.size) : `${bytes(item.received)} of ${bytes(item.size)}`}</span>
      </div>

      <div className="actions">
        {done ? (
          <>
            <button className="primary" onClick={() => onAction('open')}><ExternalLink size={16} /> Open</button>
            <button onClick={() => onAction('reveal')}><FolderOpen size={16} /> Show in folder</button>
          </>
        ) : running ? (
          <button className="primary" onClick={() => onAction('pause')}><Pause size={16} /> Pause</button>
        ) : (
          <button className="primary" onClick={() => onAction('start')}>
            <Play size={16} /> {item.status === 'error' ? 'Try again' : item.received ? 'Resume' : 'Start now'}
          </button>
        )}
        {item.status === 'queued' && (
          <>
            <button className="icon" aria-label="Move up in the queue" title="Move up in the queue" onClick={() => onAction('moveUp')}><ArrowUp size={16} /></button>
            <button className="icon" aria-label="Move down in the queue" title="Move down in the queue" onClick={() => onAction('moveDown')}><ArrowDown size={16} /></button>
          </>
        )}
        <button className="icon" aria-label="Restart from the beginning" title="Restart from the beginning" onClick={() => onAction('restart')}><RotateCcw size={16} /></button>
        <button onClick={onRemove}>{done ? <><Trash2 size={16} /> Delete</> : <><X size={16} /> Cancel</>}</button>
      </div>

      {running && (
        <section>
          <h3>Speed <span>{speed(item.speed)}</span></h3>
          <SpeedChart samples={history} label={`Download speed over the last minute, now ${speed(item.speed)}`} />
        </section>
      )}

      {!done && (
        <section className="grid">
          <NumberSetting
            label={running ? `Connections (${item.activeConnections} open)` : 'Connections'}
            value={item.connections}
            min={1}
            max={32}
            disabled={item.resumable === false}
            onCommit={(connections) => onPatch({ connections })}
          />
          <NumberSetting
            label="Limit KB/s (0 = off)"
            value={Math.round(item.speedLimit / 1024)}
            min={0}
            onCommit={(limit) => onPatch({ speedLimit: limit * 1024 })}
          />
        </section>
      )}

      <dl>
        <dt>Folder</dt>
        <dd>{item.directory}</dd>
        {item.video && (<><dt>Quality</dt><dd>{item.video.audioOnly ? 'Audio only' : item.video.height ? `Up to ${item.video.height}p` : 'Best'}</dd></>)}
        <dt>Address</dt>
        <dd className="address">{item.video?.page ?? item.url}</dd>
        <dt>Added</dt>
        <dd>{dateTime(item.createdAt)}</dd>
        {item.completedAt && (<><dt>Finished</dt><dd>{dateTime(item.completedAt)}</dd></>)}
        {item.resumable === false && !done && (<><dt>Resume</dt><dd>Not supported by the server. A pause starts over.</dd></>)}
        {item.checksum && (
          <>
            <dt>Checksum</dt>
            <dd>{item.checksum.algorithm.toUpperCase()}, {item.checksumOk ? 'matches' : item.checksumOk === false ? 'does not match' : 'not checked yet'}</dd>
          </>
        )}
      </dl>
      <div className="actions">
        <button onClick={() => void window.api.copyText(item.video?.page ?? item.url)}><Copy size={16} /> Copy link</button>
        {!done && !item.video && <button onClick={() => setReplacing(true)}>Replace link</button>}
      </div>
      {replacing && <ReplaceLink onClose={() => setReplacing(false)} onReplace={(url) => onPatch({ url })} />}
    </aside>
  )
}

function ReplaceLink({ onClose, onReplace }: { onClose(): void; onReplace(url: string): void }) {
  const [url, setUrl] = useState('')
  return (
    <Dialog
      title="Replace link"
      onClose={onClose}
      onSubmit={() => {
        onReplace(url.trim())
        onClose()
      }}
      footer={<button className="primary" disabled={!url.trim()}>Replace and resume</button>}
    >
      <Field label="New link to the same file" hint="Use this when the old link has expired. The part you already have is kept if the size is the same.">
        <input autoFocus type="url" required value={url} spellCheck={false} onChange={(e) => setUrl(e.target.value)} />
      </Field>
    </Dialog>
  )
}

interface NumberSettingProps {
  label: string
  value: number
  min: number
  max?: number
  disabled?: boolean
  onCommit(value: number): void
}

/** Commits on Enter or when focus leaves, so half-typed numbers are not applied. */
function NumberSetting({ label, value, min, max, disabled, onCommit }: NumberSettingProps) {
  const [text, setText] = useState(String(value))
  useEffect(() => setText(String(value)), [value])
  const commit = (): void => {
    const number = Math.round(Number(text))
    if (text === '' || !Number.isFinite(number) || number === value) return setText(String(value))
    onCommit(Math.min(max ?? Infinity, Math.max(min, number)))
  }
  return (
    <Field label={label}>
      <input
        type="number"
        min={min}
        max={max}
        disabled={disabled}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
      />
    </Field>
  )
}
