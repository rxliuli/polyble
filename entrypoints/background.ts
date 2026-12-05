import {
  BackgroundController,
  type PermissionStore,
  type PersistedPermissionsMap,
} from '@/lib/background-controller'
import { SafariNativeMessenger } from '@/lib/native-bridge'
import {
  POLYBLE_PORT_POPUP,
  POLYBLE_PORT_TAB,
  type PopupPortToBgMessage,
  type TabPortToBgMessage,
} from '@/lib/protocol'

const PERMISSIONS_STORAGE_KEY = 'polyble:permissions'

function createBrowserPermissionStore(): PermissionStore {
  return {
    async load(): Promise<PersistedPermissionsMap> {
      try {
        const result = await browser.storage.local.get(PERMISSIONS_STORAGE_KEY)
        const stored = result?.[PERMISSIONS_STORAGE_KEY]
        if (stored && typeof stored === 'object') {
          return stored as PersistedPermissionsMap
        }
      } catch {
        // Ignore storage read errors
      }
      return {}
    },
    async save(data: PersistedPermissionsMap): Promise<void> {
      try {
        await browser.storage.local.set({ [PERMISSIONS_STORAGE_KEY]: data })
      } catch {
        // Ignore storage write errors
      }
    },
  }
}

export default defineBackground(() => {
  type RuntimePort = ReturnType<typeof browser.runtime.connect>
  const tabPorts = new Map<string, RuntimePort>()
  const popupPorts = new Map<string, RuntimePort>()
  let portSeq = 0

  const messenger = new SafariNativeMessenger()
  const controller = new BackgroundController(messenger, {
    permissionStore: createBrowserPermissionStore(),
    openPopup: async () => {
      const actionApi = (
        browser as unknown as {
          action?: { openPopup?: () => Promise<void> }
        }
      ).action
      if (!actionApi || typeof actionApi.openPopup !== 'function') {
        throw new Error('browser.action.openPopup is not supported')
      }
      await actionApi.openPopup()
    },
    postToTab: (portId, message) => {
      const port = tabPorts.get(portId)
      if (!port) return
      try {
        port.postMessage(message)
      } catch {
        tabPorts.delete(portId)
        controller.unregisterTabPort(portId)
      }
    },
    postToPopup: (portId, message) => {
      const port = popupPorts.get(portId)
      if (!port) return
      try {
        port.postMessage(message)
      } catch {
        popupPorts.delete(portId)
        controller.unregisterPopupPort(portId)
      }
    },
  })

  browser.runtime.onConnect.addListener((port) => {
    const portId = `port-${++portSeq}`

    if (port.name === POLYBLE_PORT_TAB) {
      tabPorts.set(portId, port)
      controller.registerTabPort(portId, port.sender?.tab?.id, port.sender?.tab?.title)

      port.onMessage.addListener((raw: unknown) => {
        if (raw && typeof raw === 'object') {
          controller.handleTabMessage(portId, raw as TabPortToBgMessage)
        }
      })

      port.onDisconnect.addListener(() => {
        tabPorts.delete(portId)
        controller.unregisterTabPort(portId)
      })
    } else if (port.name === POLYBLE_PORT_POPUP) {
      popupPorts.set(portId, port)
      controller.registerPopupPort(portId)

      port.onMessage.addListener((raw: unknown) => {
        if (raw && typeof raw === 'object') {
          controller.handlePopupMessage(portId, raw as PopupPortToBgMessage)
        }
      })

      port.onDisconnect.addListener(() => {
        popupPorts.delete(portId)
        controller.unregisterPopupPort(portId)
      })
    }
  })
})
