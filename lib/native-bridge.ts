import {
  POLYBLE_NATIVE_APP_ID,
  type NativeEvent,
  type NativeRequest,
  type NativeResponse,
} from './protocol'

export interface NativeMessenger {
  send<T = Record<string, unknown>>(request: NativeRequest): Promise<NativeResponse<T>>
}

type BrowserRuntimeLike = {
  sendNativeMessage?: (
    application: string,
    message: unknown,
  ) => Promise<unknown>
}

function getRuntime(): BrowserRuntimeLike | undefined {
  const g = globalThis as unknown as {
    browser?: { runtime?: BrowserRuntimeLike }
    chrome?: { runtime?: BrowserRuntimeLike }
  }
  return g.browser?.runtime ?? g.chrome?.runtime
}

export class SafariNativeMessenger implements NativeMessenger {
  private readonly appId: string

  constructor(appId: string = POLYBLE_NATIVE_APP_ID) {
    this.appId = appId
  }

  async send<T = Record<string, unknown>>(request: NativeRequest): Promise<NativeResponse<T>> {
    const runtime = getRuntime()
    if (!runtime || typeof runtime.sendNativeMessage !== 'function') {
      return {
        ok: false,
        error: {
          name: 'NotSupportedError',
          message:
            'Safari native messaging is unavailable. Make sure PolyBLE is running inside Safari with the PolyBLE app installed.',
        },
      }
    }

    try {
      const raw = await runtime.sendNativeMessage(this.appId, request)
      if (!raw || typeof raw !== 'object') {
        return {
          ok: false,
          error: {
            name: 'NetworkError',
            message: 'Empty response from PolyBLE native CoreBluetooth bridge.',
          },
        }
      }
      return raw as NativeResponse<T>
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return {
        ok: false,
        error: {
          name: 'NetworkError',
          message: `PolyBLE native bridge error: ${message}`,
        },
      }
    }
  }
}

export interface EventPumpCallbacks {
  onEvents: (events: NativeEvent[]) => void
  onTransportError?: (message: string) => void
  onTransportRecovered?: () => void
}

/**
 * On-demand long-polling event pump over `sendNativeMessage`.
 * Runs only while scanning, while at least one device is connected,
 * or while the extension popup is open.
 */
export class NativeEventPump {
  private readonly messenger: NativeMessenger
  private readonly callbacks: EventPumpCallbacks
  private readonly pollTimeoutMs: number
  private running = false
  private loopPromise: Promise<void> | null = null
  private lastSeq = -1
  private bootId: string | undefined
  private consecutiveErrors = 0
  private hadError = false

  constructor(
    messenger: NativeMessenger,
    callbacks: EventPumpCallbacks,
    pollTimeoutMs = 12000,
  ) {
    this.messenger = messenger
    this.callbacks = callbacks
    this.pollTimeoutMs = pollTimeoutMs
  }

  get isRunning(): boolean {
    return this.running
  }

  syncCursor(bootId?: string, lastSeq?: number): void {
    if (bootId && bootId !== this.bootId) {
      this.bootId = bootId
      if (typeof lastSeq === 'number') {
        this.lastSeq = lastSeq
      }
    } else if (typeof lastSeq === 'number' && this.lastSeq < 0) {
      this.lastSeq = lastSeq
    }
  }

  start(): void {
    if (this.running) return
    this.running = true
    this.ensureLoopRunning()
  }

  private ensureLoopRunning(): void {
    if (this.loopPromise || !this.running) return
    this.loopPromise = this.runLoop().finally(() => {
      this.loopPromise = null
      if (this.running) {
        this.ensureLoopRunning()
      }
    })
  }

  stop(): void {
    this.running = false
  }

  private async runLoop(): Promise<void> {
    while (this.running) {
      const res = await this.messenger.send<{
        events?: NativeEvent[]
        lastSeq?: number
        bootId?: string
      }>({
        action: 'pollEvents',
        sinceSeq: this.lastSeq,
        bootId: this.bootId,
        timeoutMs: this.pollTimeoutMs,
      })

      if (!this.running) break

      if (!res.ok) {
        this.consecutiveErrors += 1
        this.hadError = true
        this.callbacks.onTransportError?.(res.error?.message ?? 'Native event poll failed')
        const backoffMs = Math.min(2000, 300 * this.consecutiveErrors)
        await new Promise((resolve) => setTimeout(resolve, backoffMs))
        continue
      }

      if (this.hadError) {
        this.hadError = false
        this.consecutiveErrors = 0
        this.callbacks.onTransportRecovered?.()
      } else {
        this.consecutiveErrors = 0
      }

      const data = res.data
      if (data) {
        const events = Array.isArray(data.events) ? data.events : []
        if (typeof data.bootId === 'string' && data.bootId) {
          if (this.bootId && this.bootId !== data.bootId) {
            this.lastSeq = typeof data.lastSeq === 'number' ? data.lastSeq : 0
          }
          this.bootId = data.bootId
        }
        if (typeof data.lastSeq === 'number') {
          this.lastSeq = data.lastSeq
        } else if (events.length > 0) {
          this.lastSeq = Math.max(this.lastSeq, ...events.map((e) => e.seq))
        } else if (this.lastSeq < 0) {
          this.lastSeq = 0
        }
        if (events.length > 0) {
          this.callbacks.onEvents(events)
        }
      }
    }
  }
}
