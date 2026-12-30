const MAX_EXPANSION = 1000

/** Expands one numeric range such as `file[01-20].zip`, keeping the zero padding. */
export function expandPattern(line: string): string[] {
  const match = /\[(\d+)-(\d+)\]/.exec(line)
  if (!match) return [line]
  const [token, from, to] = match
  const first = Number(from)
  const last = Number(to)
  if (last < first || last - first >= MAX_EXPANSION) return [line]
  const width = from.startsWith('0') ? from.length : 0
  const before = line.slice(0, match.index)
  const after = line.slice(match.index + token.length)
  return Array.from(
    { length: last - first + 1 },
    (_, i) => before + String(first + i).padStart(width, '0') + after
  )
}

export function isDownloadUrl(text: string): boolean {
  if (/\s/.test(text)) return false
  try {
    return ['http:', 'https:'].includes(new URL(text).protocol)
  } catch {
    return false
  }
}

/** One address per line, ranges expanded, duplicates and non-links dropped. */
export function parseUrls(text: string): string[] {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  return [...new Set(lines.flatMap(expandPattern).filter(isDownloadUrl))]
}
