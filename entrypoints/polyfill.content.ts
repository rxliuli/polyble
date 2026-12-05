import { installWebBluetoothPolyfill, type PolyBLETransport } from '@/lib/polyfill'
import {
  createDOMException,
  POLYBLE_CHANNEL_EXT_TO_PAGE,
  POLYBLE_CHANNEL_PAGE_TO_EXT,
  type ExtToPageMessage,
  type PageToExtMessage,
  type PushEventPayload,
  type RpcRequestPayload,
} from '@/lib/protocol'

export default defineContentScript({
  matches: ['<all_urls>'],
  runAt: 'document_start',
  world: 'MAIN',
  main() {
    let seq = 0
    const pending = new Map<
      string,
      { resolve: (value: unknown) => void; reject: (reason: unknown) => void }
    >()
    const eventListeners = new Set<(event: PushEventPayload) => void>()

    const getTargetOrigin = (): string => {
      try {
        const origin = window.location.origin
        return origin && origin !== 'null' ? origin : '*'
      } catch {
        return '*'
      }
    }

    window.addEventListener('message', (event: MessageEvent) => {
      if (event.source !== window) return
      const data = event.data as ExtToPageMessage | undefined
      if (!data || data.channel !== POLYBLE_CHANNEL_EXT_TO_PAGE) return

      if (data.kind === 'response') {
        const entry = pending.get(data.id)
        if (!entry) return
        pending.delete(data.id)
        if (data.ok) {
          entry.resolve(data.result)
        } else {
          entry.reject(createDOMException(data.error.name, data.error.message))
        }
      } else if (data.kind === 'event') {
        for (const listener of eventListeners) {
          try {
            listener(data.payload)
          } catch {
            // Isolate user listener errors
          }
        }
      }
    })

    const transport: PolyBLETransport = {
      request<T = unknown>(payload: RpcRequestPayload): Promise<T> {
        return new Promise<T>((resolve, reject) => {
          const id = `polyble-${Date.now().toString(36)}-${++seq}`
          pending.set(id, {
            resolve: resolve as (v: unknown) => void,
            reject,
          })
          const message: PageToExtMessage = {
            channel: POLYBLE_CHANNEL_PAGE_TO_EXT,
            id,
            payload,
          }
          window.postMessage(message, getTargetOrigin())
        })
      },
      onEvent(listener: (event: PushEventPayload) => void): () => void {
        eventListeners.add(listener)
        return () => {
          eventListeners.delete(listener)
        }
      },
    }

    installWebBluetoothPolyfill(window, transport)

    // Synchronous handshake so the ISOLATED bridge knows MAIN-world injection succeeded
    // even before `document.documentElement` is created at early `document_start`.
    window.addEventListener('polyble:probe', () => {
      window.dispatchEvent(new Event('polyble:ready'))
    })

    const markReadyAttr = () => {
      try {
        document.documentElement?.setAttribute('data-polyble-ready', '1')
      } catch {
        // Ignore if documentElement is unavailable
      }
    }
    markReadyAttr()
    if (!document.documentElement) {
      document.addEventListener('readystatechange', markReadyAttr, { once: true })
      document.addEventListener('DOMContentLoaded', markReadyAttr, { once: true })
    }
  },
})
