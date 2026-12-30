import { FolderOpen } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { parseUrls } from '../../shared/batch'
import type { AddPrompt, AddRequest, HashAlgorithm, ProbeResult, Settings } from '../../shared/types'
import { Dialog, Field } from './Dialog'
import { bytes } from './format'

const HASH_BY_LENGTH: Record<number, HashAlgorithm> = { 32: 'md5', 40: 'sha1', 64: 'sha256', 128: 'sha512' }

function parseHeaders(text: string): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const line of text.split('\n').filter((l) => l.trim())) {
    const match = /^\s*([!#$%&'*+.^_`|~\w-]+)\s*:\s*(.*?)\s*$/.exec(line)
    if (!match) throw new Error(`This header is not in the form "Name: value": ${line.trim()}`)
    headers[match[1]] = match[2]
  }
  return headers
}

interface Props {
  prompt: AddPrompt | null
  settings: Settings
  onClose(): void
}

export function AddDialog({ prompt, settings, onClose }: Props) {
  const [text, setText] = useState(prompt?.url ?? '')
  const [filename, setFilename] = useState('')
  const [directory, setDirectory] = useState('')
  const [connections, setConnections] = useState(settings.connections)
  const [limit, setLimit] = useState('')
  const [startAt, setStartAt] = useState('')
  const [hash, setHash] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [referer, setReferer] = useState(prompt?.referer ?? '')
  const [headers, setHeaders] = useState('')
  const [probe, setProbe] = useState<ProbeResult | 'loading' | Error | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const urls = useMemo(() => parseUrls(text), [text])
  const single = urls.length === 1 ? urls[0] : null

  // Cookies from the browser belong to the page's link, so they go with that link only.
  const secretsFor = (url: string): AddRequest['secrets'] => ({
    username: username || undefined,
    password: password || undefined,
    headers: parseHeaders(headers),
    cookies: url === prompt?.url ? prompt.secrets?.cookies : undefined
  })

  useEffect(() => {
    if (!single) return setProbe(null)
    let current = true
    setProbe('loading')
    const timer = setTimeout(() => {
      Promise.resolve()
        .then(() => window.api.probe({ url: single, referer: referer || undefined, userAgent: prompt?.userAgent, secrets: secretsFor(single) }))
        .then((result) => current && setProbe(result), (problem) => current && setProbe(problem))
    }, 500)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [single, username, password, referer, headers])

  const submit = async (autoStart: boolean): Promise<void> => {
    setError('')
    try {
      if (!urls.length) throw new Error('Paste at least one link that starts with http:// or https://')
      const expected = hash.trim().replace(/^\w+:/, '')
      const algorithm = HASH_BY_LENGTH[expected.length]
      if (single && expected && (!algorithm || !/^[0-9a-f]+$/i.test(expected))) {
        throw new Error('This is not an MD5, SHA-1, SHA-256 or SHA-512 checksum')
      }
      setBusy(true)
      await window.api.add(
        urls.map((url) => ({
          url,
          filename: (single && filename.trim()) || undefined,
          directory: directory || undefined,
          connections,
          speedLimit: Math.round(Number(limit) * 1024) || 0,
          checksum: single && expected ? { algorithm, expected } : undefined,
          referer: referer.trim() || undefined,
          userAgent: url === prompt?.url ? prompt.userAgent : undefined,
          secrets: secretsFor(url),
          startAt: startAt ? new Date(startAt).getTime() : undefined,
          autoStart
        }))
      )
      onClose()
    } catch (problem) {
      setError((problem as Error).message)
      setBusy(false)
    }
  }

  return (
    <Dialog
      title="Add download"
      onClose={onClose}
      onSubmit={() => void submit(true)}
      footer={
        <>
          <button type="button" onClick={() => void submit(false)} disabled={busy}>
            Add paused
          </button>
          <button className="primary" disabled={busy}>
            {urls.length > 1 ? `Download ${urls.length} files` : 'Download'}
          </button>
        </>
      }
    >
      <Field label="Links" hint="One per line. A range such as file[01-20].jpg adds every file in it.">
        <textarea
          autoFocus
          rows={urls.length > 1 ? 5 : 2}
          value={text}
          spellCheck={false}
          placeholder="https://"
          onChange={(e) => setText(e.target.value)}
        />
      </Field>
      {single && (
        <div className="probe" role="status">
          {probe === 'loading' && 'Checking the link'}
          {probe instanceof Error && <span className="bad">{probe.message}</span>}
          {probe && probe !== 'loading' && !(probe instanceof Error) && (
            <>
              <strong>{probe.filename}</strong>
              <span>
                {bytes(probe.size)}, {probe.resumable ? 'can be paused and resumed' : 'cannot be resumed after a pause'}
              </span>
            </>
          )}
        </div>
      )}
      {single && (
        <Field label="Save as">
          <input
            value={filename}
            placeholder={probe && probe !== 'loading' && !(probe instanceof Error) ? probe.filename : 'Name from the server'}
            onChange={(e) => setFilename(e.target.value)}
          />
        </Field>
      )}
      <div className="field">
        <span>Folder</span>
        <div className="joined">
          <input
            aria-label="Folder"
            readOnly
            value={directory}
            placeholder={settings.useCategoryFolders ? `${settings.downloadDirectory}, sorted by file type` : settings.downloadDirectory}
          />
          <button type="button" onClick={async () => setDirectory((await window.api.pickDirectory(directory || settings.downloadDirectory)) ?? directory)}>
            <FolderOpen size={16} /> Change
          </button>
        </div>
      </div>
      <details>
        <summary>Advanced options</summary>
        <div className="grid">
          <Field label="Connections">
            <input type="number" min={1} max={32} value={connections} onChange={(e) => setConnections(Number(e.target.value))} />
          </Field>
          <Field label="Speed limit (KB/s)">
            <input type="number" min={0} value={limit} placeholder="No limit" onChange={(e) => setLimit(e.target.value)} />
          </Field>
          <Field label="Start at">
            <input type="datetime-local" value={startAt} onChange={(e) => setStartAt(e.target.value)} />
          </Field>
          <Field label="Referring page">
            <input value={referer} onChange={(e) => setReferer(e.target.value)} />
          </Field>
          <Field label="User name">
            <input value={username} autoComplete="off" onChange={(e) => setUsername(e.target.value)} />
          </Field>
          <Field label="Password">
            <input type="password" value={password} autoComplete="off" onChange={(e) => setPassword(e.target.value)} />
          </Field>
        </div>
        {single && (
          <Field label="Checksum" hint="MD5, SHA-1, SHA-256 or SHA-512. The finished file is checked against it.">
            <input value={hash} spellCheck={false} onChange={(e) => setHash(e.target.value)} />
          </Field>
        )}
        <Field label="Extra request headers" hint="One per line, such as X-Token: abc">
          <textarea rows={2} value={headers} spellCheck={false} onChange={(e) => setHeaders(e.target.value)} />
        </Field>
      </details>
      {error && <p className="bad" role="alert">{error}</p>}
    </Dialog>
  )
}
