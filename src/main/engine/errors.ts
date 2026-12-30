export class HttpError extends Error {
  constructor(readonly status: number, readonly retryAfterMs = 0) {
    super(describeStatus(status))
  }
}

/** Trying again cannot help: the user has to change something. */
export class FatalError extends Error {}

function describeStatus(status: number): string {
  switch (status) {
    case 401:
      return 'The server needs a user name and password (401)'
    case 403:
      return 'The server refused access. The link may have expired (403)'
    case 404:
    case 410:
      return `The file is no longer at this address (${status})`
    case 407:
      return 'The proxy needs a user name and password (407)'
    case 429:
      return 'The server says there are too many requests (429)'
    default:
      return `The server answered with an error (${status})`
  }
}

export function describeError(error: unknown): string {
  const code = (error as NodeJS.ErrnoException)?.code
  switch (code) {
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return 'Could not find the server. Check the address and your connection'
    case 'ECONNREFUSED':
      return 'The server refused the connection'
    case 'ECONNRESET':
    case 'UND_ERR_SOCKET':
      return 'The connection was dropped'
    case 'UND_ERR_CONNECT_TIMEOUT':
    case 'UND_ERR_HEADERS_TIMEOUT':
    case 'UND_ERR_BODY_TIMEOUT':
    case 'ETIMEDOUT':
      return 'The server stopped responding'
    case 'ENOSPC':
      return 'The disk is full'
    case 'EACCES':
    case 'EPERM':
      return 'No permission to write to the download folder'
  }
  return error instanceof Error ? error.message : String(error)
}

/** Disk problems and fatal errors stop the whole download instead of one connection. */
export function isFatal(error: unknown): boolean {
  if (error instanceof FatalError) return true
  const code = (error as NodeJS.ErrnoException)?.code ?? ''
  return ['ENOSPC', 'EACCES', 'EPERM', 'EROFS', 'EIO', 'ENOENT', 'EBUSY'].includes(code)
}
