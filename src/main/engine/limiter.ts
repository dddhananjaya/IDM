interface Waiter {
  bytes: number
  resolve: () => void
}

/** Token bucket shared by every connection that must stay under one rate. */
export class RateLimiter {
  private rate = 0
  private tokens = 0
  private last = performance.now()
  private waiters: Waiter[] = []
  private timer: NodeJS.Timeout | null = null

  constructor(rate = 0) {
    this.setRate(rate)
  }

  /** Bytes per second; 0 means unlimited. Takes effect at once for waiting connections. */
  setRate(rate: number): void {
    if (rate === this.rate) return
    this.rate = Math.max(0, rate)
    this.tokens = 0
    this.last = performance.now()
    this.pump()
  }

  take(bytes: number, signal: AbortSignal): Promise<void> {
    if (!this.rate || signal.aborted) return Promise.resolve()
    return new Promise((resolve) => {
      const waiter: Waiter = {
        bytes,
        resolve: () => {
          signal.removeEventListener('abort', cancel)
          resolve()
        }
      }
      const cancel = (): void => {
        this.waiters = this.waiters.filter((w) => w !== waiter)
        waiter.resolve()
      }
      signal.addEventListener('abort', cancel, { once: true })
      this.waiters.push(waiter)
      this.pump()
    })
  }

  private pump(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const now = performance.now()
    // At most 100 ms of credit builds up, so an idle limiter cannot cause a burst.
    this.tokens = Math.min(this.rate / 10, this.tokens + ((now - this.last) / 1000) * this.rate)
    this.last = now
    // A chunk may take the balance below zero, and the next one waits for the debt.
    while (this.waiters.length && (!this.rate || this.tokens >= 0)) {
      const waiter = this.waiters.shift()!
      this.tokens -= waiter.bytes
      waiter.resolve()
    }
    if (this.waiters.length) {
      this.timer = setTimeout(() => this.pump(), Math.max(5, (-this.tokens / this.rate) * 1000))
    }
  }
}
