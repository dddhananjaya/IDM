import { FolderOpen } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { parseUrls } from '../../shared/batch'
import type { AddPrompt, AddRequest, FoundVideo, HashAlgorithm, ProbeResult, Settings } from '../../shared/types'
import { Check, Dialog, Field } from './Dialog'
import { bytes } from './format'
import { QualitySelect, videoOptions, VideoList } from './VideoChoice'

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

/** Web pages and stream playlists hold a video at most; they are not worth saving themselves. */
const holdsVideo = (probe: ProbeResult): boolean =>
  /^(text\/html|application\/xhtml|application\/(vnd\.apple\.mpegurl|x-mpegurl|dash\+xml)|audio\/(x-)?mpegurl)/i.test(probe.mime) ||
  /\.(m3u8|mpd)$/i.test(new URL(probe.url).pathname)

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
  const [found, setFound] = useState<FoundVideo[] | 'loading' | Error | null>(null)
  const [picked, setPicked] = useState<number[]>([])
  const [quality, setQuality] = useState('')
  const [asFile, setAsFile] = useState(false)
  const [fromPages, setFromPages] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const urls = useMemo(() => parseUrls(text), [text])
  const single = urls.length === 1 ? urls[0] : null
  const videos = single && !asFile && Array.isArray(found) ? found : null
  const chosen = videos?.filter((_, i) => picked.includes(i)) ?? []
  const wantsVideo = !!videos || (urls.length > 1 && fromPages)
  const searching = !!single && !asFile && (probe === 'loading' || found === 'loading')

  // Cookies from the browser belong to the page's link, so they go with that link only.
  const secretsFor = (url: string): AddRequest['secrets'] => ({
    username: username || undefined,
    password: password || undefined,
    headers: parseHeaders(headers),
    cookies: url === prompt?.url ? prompt.secrets?.cookies : undefined
  })

  useEffect(() => {
    setFound(null)
    setAsFile(false)
    if (!single) return setProbe(null)
    let current = true
    let looking = false
    setProbe('loading')

    const look = async (request: AddRequest): Promise<void> => {
      looking = true
      setFound('loading')
      try {
        const result = await window.api.findVideos(request)
        if (!current) return
        const first = result.findIndex((video) => !video.live)
        setPicked(first < 0 ? [] : [first])
        setQuality('')
        setFound(result)
      } catch (problem) {
        if (current) setFound(problem as Error)
      }
      looking = false
    }

    const check = async (): Promise<void> => {
      try {
        const request = { url: single, referer: referer || undefined, userAgent: prompt?.userAgent, secrets: secretsFor(single) }
        try {
          const result = await window.api.probe(request)
          if (!current) return
          setProbe(result)
          if (holdsVideo(result)) await look(request)
        } catch (problem) {
          if (!current) return
          setProbe(problem as Error)
          // Some sites turn away everything that is not a browser, but still have a video.
          const refused = /\((4\d\d|5\d\d)\)$/.test((problem as Error).message)
          const isFile = settings.categories.some((c) => c.extensions.includes(new URL(single).pathname.split('.').pop()!.toLowerCase()))
          if (refused && !isFile) await look(request)
        }
      } catch (problem) {
        if (current) setProbe(problem as Error)
      }
    }
    const timer = setTimeout(() => void check(), 500)
    return () => {
      current = false
      clearTimeout(timer)
      if (looking) void window.api.stopFinding()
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
      if (videos && !chosen.length) throw new Error('Choose at least one video')
      const common = {
        directory: directory || undefined,
        connections,
        speedLimit: Math.round(Number(limit) * 1024) || 0,
        startAt: startAt ? new Date(startAt).getTime() : undefined,
        autoStart
      }
      setBusy(true)
      await window.api.add(
        videos ? chosen.map((video) => ({
          ...common,
          ...video.request,
          filename: (chosen.length === 1 && filename.trim()) || video.title,
          video: { ...video.request.video, ...videoOptions(quality) }
        })) : urls.map((url) => ({
          ...common,
          url,
          filename: (single && filename.trim()) || undefined,
          video: wantsVideo ? videoOptions(quality) : undefined,
          checksum: single && expected ? { algorithm, expected } : undefined,
          referer: referer.trim() || undefined,
          userAgent: url === prompt?.url ? prompt.userAgent : undefined,
          secrets: secretsFor(url)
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
          <button className="primary" disabled={busy || searching}>
            {videos && chosen.length > 1 ? `Download ${chosen.length} videos` : urls.length > 1 ? `Download ${urls.length} ${wantsVideo ? 'videos' : 'files'}` : 'Download'}
          </button>
        </>
      }
    >
      <Field label="Links" hint="Files, or web pages that play a video. One per line. A range such as file[01-20].jpg adds every file in it.">
        <textarea
          autoFocus
          rows={urls.length > 1 ? 5 : 2}
          value={text}
          spellCheck={false}
          placeholder="https://"
          onChange={(e) => setText(e.target.value)}
        />
      </Field>
      {videos && <VideoList videos={videos} picked={picked} onPick={setPicked} />}
      {single && !videos && (
        <div className="probe" role="status">
          {probe === 'loading' && 'Checking the link'}
          {!asFile && found === 'loading' && (
            <>
              <strong>Looking for a video on this page</strong>
              <span>
                This can take up to a minute.{' '}
                <button type="button" className="link" onClick={() => { setAsFile(true); void window.api.stopFinding() }}>Save the page itself</button>
              </span>
            </>
          )}
          {!asFile && found instanceof Error && <span className="bad">{found.message}</span>}
          {(asFile || !found) && probe instanceof Error && <span className="bad">{probe.message}</span>}
          {(asFile || found !== 'loading') && probe && probe !== 'loading' && !(probe instanceof Error) && (
            <>
              <strong>{probe.filename}</strong>
              <span>
                {bytes(probe.size)}, {probe.resumable ? 'can be paused and resumed' : 'cannot be resumed after a pause'}
              </span>
            </>
          )}
        </div>
      )}
      {urls.length > 1 && (
        <Check label="Download the videos on these pages" hint="For links to web pages that play a video, not for direct links to files" checked={fromPages} onChange={setFromPages} />
      )}
      {wantsVideo && <QualitySelect videos={chosen} value={quality} onChange={setQuality} />}
      {single && (!videos || chosen.length === 1) && (
        <Field label="Save as">
          <input
            value={filename}
            placeholder={videos ? chosen[0].title : probe && probe !== 'loading' && !(probe instanceof Error) ? probe.filename : 'Name from the server'}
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
        {single && !videos && (
          <Field label="Checksum" hint="MD5, SHA-1, SHA-256 or SHA-512. The finished file is checked against it.">
            <input value={hash} spellCheck={false} onChange={(e) => setHash(e.target.value)} />
          </Field>
        )}
        {!wantsVideo && <Field label="Extra request headers" hint="One per line, such as X-Token: abc">
          <textarea rows={2} value={headers} spellCheck={false} onChange={(e) => setHeaders(e.target.value)} />
        </Field>}
      </details>
      {error && <p className="bad" role="alert">{error}</p>}
    </Dialog>
  )
}
