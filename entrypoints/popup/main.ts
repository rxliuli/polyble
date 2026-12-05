import {
  POLYBLE_PORT_POPUP,
  type AdapterState,
  type BgToPopupPortMessage,
  type DiscoveredPeripheral,
  type ExtensionStatusSnapshot,
  type PopupPortToBgMessage,
} from '@/lib/protocol'
import { formatUuidForDisplay } from '@/lib/uuid'

const adapterBadge = document.getElementById('adapter-badge') as HTMLSpanElement
const liveStatus = document.getElementById('live-status') as HTMLParagraphElement
const chooserSection = document.getElementById('chooser-section') as HTMLElement
const dashboardSection = document.getElementById('dashboard-section') as HTMLElement
const chooserOrigin = document.getElementById('chooser-origin') as HTMLParagraphElement
const chooserFilter = document.getElementById('chooser-filter') as HTMLParagraphElement
const scanProgressWrap = document.getElementById('scan-progress-wrap') as HTMLDivElement
const chooserError = document.getElementById('chooser-error') as HTMLParagraphElement
const deviceList = document.getElementById('device-list') as HTMLUListElement
const deviceEmpty = document.getElementById('device-empty') as HTMLParagraphElement
const rescanBtn = document.getElementById('rescan-btn') as HTMLButtonElement
const cancelBtn = document.getElementById('cancel-btn') as HTMLButtonElement
const pairBtn = document.getElementById('pair-btn') as HTMLButtonElement
const adapterAlert = document.getElementById('adapter-alert') as HTMLParagraphElement
const connCount = document.getElementById('conn-count') as HTMLSpanElement
const connectionList = document.getElementById('connection-list') as HTMLUListElement
const connectionEmpty = document.getElementById('connection-empty') as HTMLParagraphElement
const authorizedBlock = document.getElementById('authorized-block') as HTMLDivElement
const authCount = document.getElementById('auth-count') as HTMLSpanElement
const authorizedList = document.getElementById('authorized-list') as HTMLUListElement

let currentStatus: ExtensionStatusSnapshot | null = null
let selectedDeviceId: string | null = null
let lastAnnouncedCount = -1
let closingAfterResolution = false

type RuntimeLike = {
  getManifest?: () => { version?: string }
  connect?: (info: { name: string }) => {
    postMessage: (msg: PopupPortToBgMessage) => void
    onMessage: { addListener: (fn: (msg: unknown) => void) => void }
    onDisconnect: { addListener: (fn: () => void) => void }
  }
}

const runtime: RuntimeLike | undefined =
  (globalThis as unknown as { browser?: { runtime?: RuntimeLike }; chrome?: { runtime?: RuntimeLike } })
    .browser?.runtime ??
  (globalThis as unknown as { chrome?: { runtime?: RuntimeLike } }).chrome?.runtime

const appVersionEl = document.getElementById('app-version')
const manifestVersion = runtime?.getManifest?.()?.version
if (appVersionEl && manifestVersion) {
  appVersionEl.textContent = `v${manifestVersion}`
}

const port =
  runtime && typeof runtime.connect === 'function'
    ? runtime.connect({ name: POLYBLE_PORT_POPUP })
    : null

function postToBg(message: PopupPortToBgMessage): void {
  port?.postMessage(message)
}

function adapterLabel(state: AdapterState, reachable: boolean): { text: string; dataState: string } {
  if (!reachable) return { text: 'Bridge Offline', dataState: 'disconnected' }
  switch (state) {
    case 'poweredOn':
      return { text: 'Bluetooth On', dataState: 'poweredOn' }
    case 'poweredOff':
      return { text: 'Bluetooth Off', dataState: 'poweredOff' }
    case 'unauthorized':
      return { text: 'Permission Needed', dataState: 'unauthorized' }
    case 'unsupported':
      return { text: 'Unsupported', dataState: 'unsupported' }
    case 'resetting':
      return { text: 'Resetting', dataState: 'resetting' }
    default:
      return { text: 'Ready', dataState: 'poweredOn' }
  }
}

function adapterAlertMessage(status: ExtensionStatusSnapshot): string | null {
  if (!status.nativeReachable) {
    return (
      status.nativeError ??
      'Native CoreBluetooth bridge is not reachable. Open the PolyBLE app and ensure Safari extension permissions are enabled.'
    )
  }
  switch (status.adapterState) {
    case 'poweredOff':
      return 'Bluetooth is turned off. Enable Bluetooth in System Settings to connect to BLE devices.'
    case 'unauthorized':
      return 'Bluetooth permission was denied. Enable Bluetooth access for PolyBLE in Settings → Privacy & Security → Bluetooth.'
    case 'unsupported':
      return 'This device does not support Bluetooth Low Energy (BLE).'
    default:
      return null
  }
}

function formatDeviceMeta(device: DiscoveredPeripheral): string {
  const parts: string[] = []
  if (device.connectedToSystem) parts.push('Connected')
  if (device.serviceUuids.length > 0) {
    parts.push(device.serviceUuids.slice(0, 2).map(formatUuidForDisplay).join(', '))
  }
  if (parts.length === 0) {
    parts.push(device.id.slice(0, 12))
  }
  return parts.join(' · ')
}

function renderStatus(status: ExtensionStatusSnapshot): void {
  currentStatus = status
  const badge = adapterLabel(status.adapterState, status.nativeReachable)
  adapterBadge.textContent = badge.text
  adapterBadge.dataset.state = badge.dataState

  const alertMsg = adapterAlertMessage(status)

  if (status.pendingChooser) {
    const chooser = status.pendingChooser
    chooserSection.hidden = false
    dashboardSection.hidden = true

    chooserOrigin.textContent = `${chooser.origin} wants to pair`
    chooserFilter.hidden = !chooser.filterSummary
    chooserFilter.textContent = chooser.filterSummary ? `Filter: ${chooser.filterSummary}` : ''
    scanProgressWrap.hidden = !chooser.scanning

    const errText = chooser.error ?? alertMsg
    chooserError.hidden = !errText
    chooserError.textContent = errText ?? ''

    if (
      selectedDeviceId &&
      !chooser.devices.some((d) => d.id === selectedDeviceId)
    ) {
      selectedDeviceId = null
    }
    pairBtn.disabled = !selectedDeviceId

    if (chooser.devices.length !== lastAnnouncedCount && chooser.devices.length > 0) {
      lastAnnouncedCount = chooser.devices.length
      liveStatus.textContent = `${chooser.devices.length} Bluetooth ${
        chooser.devices.length === 1 ? 'device' : 'devices'
      } available.`
    }

    if (chooser.devices.length === 0) {
      deviceList.replaceChildren()
      deviceEmpty.hidden = false
      if (errText) {
        deviceEmpty.textContent = 'Check the Bluetooth status above, then tap Rescan.'
      } else if (chooser.filteredOutCount > 0) {
        const names =
          chooser.filteredOutExamples.length > 0
            ? ` (including ${chooser.filteredOutExamples.join(', ')})`
            : ''
        deviceEmpty.textContent = `No devices matched this site's filter yet. Detected ${chooser.filteredOutCount} other nearby/connected BLE ${chooser.filteredOutCount === 1 ? 'device' : 'devices'}${names}.`
      } else {
        deviceEmpty.textContent = chooser.scanning
          ? 'Scanning for nearby Bluetooth Low Energy devices…'
          : 'No compatible devices found.'
      }
    } else {
      deviceEmpty.hidden = true
      const rows = chooser.devices.map((dev) => {
        const li = document.createElement('li')
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = 'device-row'
        btn.setAttribute('aria-pressed', String(dev.id === selectedDeviceId))

        const info = document.createElement('span')
        info.className = 'item-info'
        const name = document.createElement('span')
        name.className = 'item-title'
        name.textContent = dev.name || dev.localName || 'Unnamed Bluetooth Device'
        const meta = document.createElement('span')
        meta.className = 'item-meta'
        meta.textContent = formatDeviceMeta(dev)
        info.append(name, meta)

        const rssi = document.createElement('span')
        rssi.className = 'item-rssi'
        rssi.textContent = typeof dev.rssi === 'number' ? `${dev.rssi} dBm` : ''

        btn.append(info, rssi)
        btn.addEventListener('click', () => {
          selectedDeviceId = dev.id
          pairBtn.disabled = false
          renderStatus(status)
        })
        btn.addEventListener('dblclick', () => {
          selectedDeviceId = dev.id
          confirmPair()
        })

        li.appendChild(btn)
        return li
      })
      deviceList.replaceChildren(...rows)
    }
  } else {
    if (closingAfterResolution) {
      closingAfterResolution = false
      window.close()
      return
    }
    chooserSection.hidden = true
    dashboardSection.hidden = false
    selectedDeviceId = null
    lastAnnouncedCount = -1

    adapterAlert.hidden = !alertMsg
    adapterAlert.textContent = alertMsg ?? ''

    connCount.textContent = String(status.connectedDevices.length)

    if (status.connectedDevices.length === 0) {
      connectionList.replaceChildren()
      connectionEmpty.hidden = false
    } else {
      connectionEmpty.hidden = true
      const items = status.connectedDevices.map((conn) => {
        const li = document.createElement('li')
        li.className = 'connection-card'

        const info = document.createElement('div')
        info.className = 'item-info'
        const name = document.createElement('span')
        name.className = 'item-title'
        name.textContent = conn.name || 'Bluetooth Device'
        const meta = document.createElement('span')
        meta.className = 'item-meta'
        meta.textContent = conn.origin
        info.append(name, meta)

        const disconnectBtn = document.createElement('button')
        disconnectBtn.type = 'button'
        disconnectBtn.className = 'btn btn-danger'
        disconnectBtn.textContent = 'Disconnect'
        disconnectBtn.setAttribute(
          'aria-label',
          `Disconnect ${conn.name || 'Bluetooth Device'}`,
        )
        disconnectBtn.addEventListener('click', () => {
          postToBg({ type: 'device:disconnect', deviceId: conn.id })
        })

        li.append(info, disconnectBtn)
        return li
      })
      connectionList.replaceChildren(...items)
    }

    const authorized = status.authorizedDevices ?? []
    authorizedBlock.hidden = authorized.length === 0
    authCount.textContent = String(authorized.length)
    if (authorized.length > 0) {
      const authItems = authorized.map((dev) => {
        const li = document.createElement('li')
        li.className = 'connection-card'

        const info = document.createElement('div')
        info.className = 'item-info'
        const name = document.createElement('span')
        name.className = 'item-title'
        name.textContent = dev.name || 'Bluetooth Device'
        const meta = document.createElement('span')
        meta.className = 'item-meta'
        meta.textContent = dev.origin
        info.append(name, meta)

        const forgetBtn = document.createElement('button')
        forgetBtn.type = 'button'
        forgetBtn.className = 'btn'
        forgetBtn.textContent = 'Forget'
        forgetBtn.setAttribute(
          'aria-label',
          `Forget ${dev.name || 'Bluetooth Device'} on ${dev.origin}`,
        )
        forgetBtn.addEventListener('click', () => {
          postToBg({ type: 'device:forget', origin: dev.origin, deviceId: dev.id })
        })

        li.append(info, forgetBtn)
        return li
      })
      authorizedList.replaceChildren(...authItems)
    } else {
      authorizedList.replaceChildren()
    }
  }
}

function closeWhenBackgroundConfirms(): void {
  closingAfterResolution = true
  pairBtn.disabled = true
  cancelBtn.disabled = true
  // Wait for Background to acknowledge via `status` (pendingChooser === null) before
  // closing the popup, avoiding a Safari port.onDisconnect race with postMessage.
  setTimeout(() => {
    if (closingAfterResolution) {
      closingAfterResolution = false
      window.close()
    }
  }, 300)
}

function confirmPair(): void {
  const reqId = currentStatus?.pendingChooser?.requestId
  if (!reqId || !selectedDeviceId) return
  postToBg({ type: 'chooser:select', requestId: reqId, deviceId: selectedDeviceId })
  closeWhenBackgroundConfirms()
}

pairBtn.addEventListener('click', confirmPair)

cancelBtn.addEventListener('click', () => {
  const reqId = currentStatus?.pendingChooser?.requestId
  if (reqId) {
    postToBg({ type: 'chooser:cancel', requestId: reqId })
    closeWhenBackgroundConfirms()
    return
  }
  window.close()
})

rescanBtn.addEventListener('click', () => {
  const reqId = currentStatus?.pendingChooser?.requestId
  if (reqId) {
    selectedDeviceId = null
    pairBtn.disabled = true
    postToBg({ type: 'chooser:rescan', requestId: reqId })
  }
})

if (port) {
  port.onMessage.addListener((raw: unknown) => {
    const msg = raw as BgToPopupPortMessage | undefined
    if (msg?.type === 'status') {
      renderStatus(msg.status)
    }
  })
  postToBg({ type: 'popup:get-status' })
} else {
  // Standalone preview fallback (when opened directly outside extension context)
  renderStatus({
    adapterState: 'unknown',
    nativeReachable: false,
    nativeError: 'Preview mode — load PolyBLE in Safari to connect to CoreBluetooth.',
    pendingChooser: null,
    connectedDevices: [],
    authorizedDevices: [],
  })
}
