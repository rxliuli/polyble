import { FallbackChooserController } from '@/lib/fallback-chooser'
import {
  POLYBLE_CHANNEL_EXT_TO_PAGE,
  POLYBLE_CHANNEL_PAGE_TO_EXT,
  POLYBLE_PORT_TAB,
  type BgToTabPortMessage,
  type ExtToPageMessage,
  type PageToExtMessage,
  type TabPortToBgMessage,
} from '@/lib/protocol'

export default defineContentScript({
  matches: ['<all_urls>'],
  runAt: 'document_start',
  main() {
    // Fallback injection for older Safari versions (< 18) that ignore manifest `world: "MAIN"`.
    // Probe synchronously via `polyble:probe` / `polyble:ready` first (works even before <html> exists).
    const injectFallbackIfNeeded = () => {
      let polyfillReady = false
      const onReady = () => {
        polyfillReady = true
      }
      window.addEventListener('polyble:ready', onReady, { once: true })
      window.dispatchEvent(new Event('polyble:probe'))
      window.removeEventListener('polyble:ready', onReady)

      if (polyfillReady || document.documentElement?.hasAttribute('data-polyble-ready')) {
        return
      }
      try {
        const root = document.documentElement
        if (!root) return
        const script = document.createElement('script')
        script.src = browser.runtime.getURL('/content-scripts/polyfill.js')
        script.async = false
        script.addEventListener('load', () => script.remove())
        script.addEventListener('error', () => script.remove())
        root.appendChild(script)
      } catch {
        // Ignore injection errors on restricted documents
      }
    }

    queueMicrotask(() => {
      if (document.documentElement) {
        injectFallbackIfNeeded()
      } else {
        document.addEventListener('readystatechange', injectFallbackIfNeeded, { once: true })
      }
    })

    let port: ReturnType<typeof browser.runtime.connect> | null = null
    const inFlightRpcIds = new Set<string>()

    const getTargetOrigin = (): string => {
      try {
        const origin = window.location.origin
        return origin && origin !== 'null' ? origin : '*'
      } catch {
        return '*'
      }
    }

    const postToPage = (message: ExtToPageMessage): void => {
      window.postMessage(message, getTargetOrigin())
    }

    const chooser = new FallbackChooserController({
      onSelect: (requestId, deviceId) => {
        sendToBackground({ type: 'chooser:select', requestId, deviceId })
      },
      onCancel: (requestId) => {
        sendToBackground({ type: 'chooser:cancel', requestId })
      },
      onRescan: (requestId) => {
        sendToBackground({ type: 'chooser:rescan', requestId })
      },
    })

    const ensurePort = (): ReturnType<typeof browser.runtime.connect> => {
      if (port) return port
      const nextPort = browser.runtime.connect({ name: POLYBLE_PORT_TAB })

      nextPort.onMessage.addListener((raw: unknown) => {
        const msg = raw as BgToTabPortMessage | undefined
        if (!msg || typeof msg !== 'object') return

        if (msg.type === 'rpc:response') {
          inFlightRpcIds.delete(msg.id)
          if (msg.ok) {
            postToPage({
              channel: POLYBLE_CHANNEL_EXT_TO_PAGE,
              kind: 'response',
              id: msg.id,
              ok: true,
              result: msg.result,
            })
          } else {
            postToPage({
              channel: POLYBLE_CHANNEL_EXT_TO_PAGE,
              kind: 'response',
              id: msg.id,
              ok: false,
              error: msg.error,
            })
          }
        } else if (msg.type === 'event') {
          postToPage({
            channel: POLYBLE_CHANNEL_EXT_TO_PAGE,
            kind: 'event',
            payload: msg.payload,
          })
        } else if (msg.type === 'fallback-chooser:open') {
          chooser.open(msg.chooser, msg.adapterState)
        } else if (msg.type === 'fallback-chooser:update') {
          chooser.update(msg.chooser, msg.adapterState)
        } else if (msg.type === 'fallback-chooser:close') {
          chooser.close(msg.requestId)
        }
      })

      nextPort.onDisconnect.addListener(() => {
        if (port === nextPort) {
          port = null
        }
        chooser.close()
        for (const rpcId of inFlightRpcIds) {
          postToPage({
            channel: POLYBLE_CHANNEL_EXT_TO_PAGE,
            kind: 'response',
            id: rpcId,
            ok: false,
            error: {
              name: 'NetworkError',
              message: 'Disconnected from PolyBLE background extension.',
            },
          })
        }
        inFlightRpcIds.clear()
      })

      port = nextPort
      return nextPort
    }

    const sendToBackground = (message: TabPortToBgMessage): void => {
      try {
        ensurePort().postMessage(message)
      } catch (err) {
        port = null
        if (message.type === 'rpc') {
          inFlightRpcIds.delete(message.id)
          postToPage({
            channel: POLYBLE_CHANNEL_EXT_TO_PAGE,
            kind: 'response',
            id: message.id,
            ok: false,
            error: {
              name: 'NetworkError',
              message:
                err instanceof Error
                  ? err.message
                  : 'Failed to reach PolyBLE extension background.',
            },
          })
        }
      }
    }

    window.addEventListener('message', (event: MessageEvent) => {
      if (event.source !== window) return
      const data = event.data as PageToExtMessage | undefined
      if (!data || data.channel !== POLYBLE_CHANNEL_PAGE_TO_EXT) return

      inFlightRpcIds.add(data.id)
      const origin =
        window.location.origin && window.location.origin !== 'null'
          ? window.location.origin
          : window.location.href

      sendToBackground({
        type: 'rpc',
        id: data.id,
        origin,
        payload: data.payload,
      })
    })
  },
})
