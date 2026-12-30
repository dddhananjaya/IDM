import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/** A JSON file that is replaced as a whole, so a crash never leaves half of it. */
export class JsonStore<T> {
  private queue: Promise<void> = Promise.resolve()

  constructor(private path: string) {}

  async load(fallback: T): Promise<T> {
    let text: string
    try {
      text = await readFile(this.path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return fallback
      throw error
    }
    try {
      return JSON.parse(text)
    } catch {
      // Keep the unreadable file for recovery instead of overwriting it.
      await rename(this.path, `${this.path}.damaged`)
      return fallback
    }
  }

  save(value: T): Promise<void> {
    const text = JSON.stringify(value)
    const write = async (): Promise<void> => {
      await mkdir(dirname(this.path), { recursive: true })
      const temporary = `${this.path}.tmp`
      await writeFile(temporary, text, { mode: 0o600, flush: true })
      await rename(temporary, this.path)
    }
    this.queue = this.queue.then(write, write)
    return this.queue
  }
}
