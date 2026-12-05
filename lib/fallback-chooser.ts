import type { AdapterState, DiscoveredPeripheral, PendingChooserSnapshot } from './protocol'
import { formatUuidForDisplay } from './uuid'

export interface FallbackChooserCallbacks {
  onSelect: (requestId: string, deviceId: string) => void
  onCancel: (requestId: string) => void
  onRescan: (requestId: string) => void
}

const DIALOG_STYLES = `
:host {
  all: initial;
  color-scheme: light dark;
}

dialog {
  --surface-light: #ffffff;
  --surface-dark: #1c1c1e;
  --surface-subtle-light: #f2f2f7;
  --surface-subtle-dark: #2c2c2e;
  --border-light: rgba(60, 60, 67, 0.16);
  --border-dark: rgba(235, 235, 245, 0.18);
  --text-light: #111114;
  --text-dark: #f5f5f7;
  --muted-light: #5c5c66;
  --muted-dark: #a1a1aa;
  --accent-light: #0066cc;
  --accent-dark: #409cff;
  --accent-text-light: #ffffff;
  --accent-text-dark: #001833;
  --danger-light: #c62828;
  --danger-dark: #ff6961;

  --surface: var(--surface-light);
  --surface-subtle: var(--surface-subtle-light);
  --border: var(--border-light);
  --text: var(--text-light);
  --muted: var(--muted-light);
  --accent: var(--accent-light);
  --accent-text: var(--accent-text-light);
  --danger: var(--danger-light);

  color-scheme: light dark;
  box-sizing: border-box;
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", sans-serif;
  width: min(420px, calc(100vw - 24px));
  max-height: min(560px, calc(100dvh - 32px));
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 16px;
  background: var(--surface);
  color: var(--text);
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.32);
}

@media (prefers-color-scheme: dark) {
  dialog {
    --surface: var(--surface-dark);
    --surface-subtle: var(--surface-subtle-dark);
    --border: var(--border-dark);
    --text: var(--text-dark);
    --muted: var(--muted-dark);
    --accent: var(--accent-dark);
    --accent-text: var(--accent-text-dark);
    --danger: var(--danger-dark);
  }
}

@supports (color: light-dark(white, black)) {
  dialog {
    --surface: light-dark(var(--surface-light), var(--surface-dark));
    --surface-subtle: light-dark(var(--surface-subtle-light), var(--surface-subtle-dark));
    --border: light-dark(var(--border-light), var(--border-dark));
    --text: light-dark(var(--text-light), var(--text-dark));
    --muted: light-dark(var(--muted-light), var(--muted-dark));
    --accent: light-dark(var(--accent-light), var(--accent-dark));
    --accent-text: light-dark(var(--accent-text-light), var(--accent-text-dark));
    --danger: light-dark(var(--danger-light), var(--danger-dark));
  }
}

dialog[open] {
  display: flex;
  flex-direction: column;
}

dialog:modal {
  overscroll-behavior: contain;
}

dialog::backdrop {
  background: rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(4px);
  overflow: hidden;
  overscroll-behavior: contain;
}

.header {
  padding: 16px 18px 12px;
  border-bottom: 1px solid var(--border);
}

.title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

h1 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  line-height: 1.3;
}

.brand-pill {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--surface-subtle);
  color: var(--muted);
}

.origin {
  margin: 4px 0 0;
  font-size: 13px;
  color: var(--muted);
  word-break: break-all;
}

.scan-bar {
  padding: 8px 18px 0;
}

progress {
  width: 100%;
  height: 4px;
  accent-color: var(--accent);
}

.status-line {
  margin: 8px 18px 0;
  font-size: 12px;
  color: var(--muted);
}

.status-line.error {
  color: var(--danger);
}

.body {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 12px 18px;
  min-height: 140px;
}

ul.device-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.device-btn {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  text-align: left;
  padding: 10px 12px;
  min-block-size: 44px;
  border-radius: 10px;
  border: 1.5px solid var(--border);
  background: var(--surface-subtle);
  color: var(--text);
  cursor: pointer;
  font: inherit;
}

.device-btn[aria-pressed="true"] {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 12%, var(--surface-subtle));
}

.device-btn:focus-visible,
.action-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.device-main {
  min-width: 0;
  flex: 1;
}

.device-name {
  display: block;
  font-size: 14px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.device-meta {
  display: block;
  font-size: 12px;
  color: var(--muted);
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.device-rssi {
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--muted);
  flex-shrink: 0;
}

.empty-state {
  text-align: center;
  padding: 28px 12px;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.5;
}

.footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 12px 18px 16px;
  border-top: 1px solid var(--border);
}

.footer-right {
  display: flex;
  gap: 8px;
}

.action-btn {
  min-block-size: 36px;
  min-inline-size: 72px;
  padding: 6px 14px;
  border-radius: 9px;
  border: 1px solid var(--border);
  background: var(--surface-subtle);
  color: var(--text);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
}

.action-btn.primary {
  border-color: transparent;
  background: var(--accent);
  color: var(--accent-text);
  font-weight: 600;
}

.action-btn[disabled] {
  opacity: 0.45;
  cursor: not-allowed;
}

@media (pointer: coarse) {
  .action-btn {
    min-block-size: 44px;
    padding: 8px 16px;
  }
}
`

function formatAdapterHint(state: AdapterState): string | null {
  switch (state) {
    case 'poweredOff':
      return 'Bluetooth is turned off. Enable Bluetooth in System Settings.'
    case 'unauthorized':
      return 'Bluetooth access is denied. Allow Bluetooth for PolyBLE in Settings.'
    case 'unsupported':
      return 'Bluetooth Low Energy is not supported on this device.'
    default:
      return null
  }
}

function formatDeviceMeta(device: DiscoveredPeripheral): string {
  const parts: string[] = []
  if (device.connectedToSystem) {
    parts.push('Connected')
  }
  if (device.serviceUuids.length > 0) {
    parts.push(
      device.serviceUuids
        .slice(0, 2)
        .map(formatUuidForDisplay)
        .join(', '),
    )
  }
  if (parts.length === 0) {
    parts.push(device.id.slice(0, 12))
  }
  return parts.join(' · ')
}

export class FallbackChooserController {
  private readonly callbacks: FallbackChooserCallbacks
  private hostEl: HTMLDivElement | null = null
  private dialogEl: HTMLDialogElement | null = null
  private originEl: HTMLParagraphElement | null = null
  private scanBarEl: HTMLDivElement | null = null
  private statusEl: HTMLParagraphElement | null = null
  private listEl: HTMLUListElement | null = null
  private emptyEl: HTMLDivElement | null = null
  private pairBtn: HTMLButtonElement | null = null

  private activeRequestId: string | null = null
  private selectedDeviceId: string | null = null
  private lastDevices: DiscoveredPeripheral[] = []
  private closingProgrammatically = false

  constructor(callbacks: FallbackChooserCallbacks) {
    this.callbacks = callbacks
  }

  open(chooser: PendingChooserSnapshot, adapterState: AdapterState): void {
    this.ensureMounted()
    this.activeRequestId = chooser.requestId
    this.selectedDeviceId = null
    this.render(chooser, adapterState)

    if (this.dialogEl && !this.dialogEl.open) {
      this.dialogEl.showModal()
    }
  }

  update(chooser: PendingChooserSnapshot, adapterState: AdapterState): void {
    if (this.activeRequestId !== chooser.requestId) return
    this.render(chooser, adapterState)
  }

  close(requestId?: string): void {
    if (requestId && this.activeRequestId !== requestId) return
    this.activeRequestId = null
    this.selectedDeviceId = null
    if (this.dialogEl?.open) {
      this.closingProgrammatically = true
      this.dialogEl.close()
      this.closingProgrammatically = false
    }
    this.unmount()
  }

  private ensureMounted(): void {
    if (this.hostEl) return
    const host = document.createElement('div')
    host.setAttribute('data-polyble-chooser', 'true')
    const shadow = host.attachShadow({ mode: 'closed' })

    const style = document.createElement('style')
    style.textContent = DIALOG_STYLES
    shadow.appendChild(style)

    const dialog = document.createElement('dialog')
    dialog.setAttribute('aria-labelledby', 'polyble-chooser-title')
    dialog.setAttribute('closedby', 'any')

    const header = document.createElement('header')
    header.className = 'header'
    const titleRow = document.createElement('div')
    titleRow.className = 'title-row'
    const heading = document.createElement('h1')
    heading.id = 'polyble-chooser-title'
    heading.textContent = 'Pair Bluetooth Device'
    const pill = document.createElement('span')
    pill.className = 'brand-pill'
    pill.textContent = 'PolyBLE'
    titleRow.append(heading, pill)

    const origin = document.createElement('p')
    origin.className = 'origin'
    header.append(titleRow, origin)

    const scanBar = document.createElement('div')
    scanBar.className = 'scan-bar'
    const progress = document.createElement('progress')
    progress.setAttribute('aria-label', 'Scanning for Bluetooth devices')
    scanBar.appendChild(progress)

    const status = document.createElement('p')
    status.className = 'status-line'
    status.setAttribute('aria-live', 'polite')

    const body = document.createElement('main')
    body.className = 'body'
    const list = document.createElement('ul')
    list.className = 'device-list'
    list.setAttribute('role', 'list')
    const empty = document.createElement('div')
    empty.className = 'empty-state'
    body.append(list, empty)

    const footer = document.createElement('footer')
    footer.className = 'footer'
    const rescanBtn = document.createElement('button')
    rescanBtn.type = 'button'
    rescanBtn.className = 'action-btn'
    rescanBtn.textContent = 'Rescan'

    const footerRight = document.createElement('div')
    footerRight.className = 'footer-right'

    const cancelBtn = document.createElement('button')
    cancelBtn.type = 'button'
    cancelBtn.className = 'action-btn'
    cancelBtn.textContent = 'Cancel'
    cancelBtn.setAttribute('autofocus', '')

    const pairBtn = document.createElement('button')
    pairBtn.type = 'button'
    pairBtn.className = 'action-btn primary'
    pairBtn.textContent = 'Pair'
    pairBtn.disabled = true

    footerRight.append(cancelBtn, pairBtn)
    footer.append(rescanBtn, footerRight)

    dialog.append(header, scanBar, status, body, footer)
    shadow.appendChild(dialog)

    // Light-dismiss fallback for browsers without native `closedBy` (e.g. Safari)
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const isOutside = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect()
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom
      }
      let pressedOutside = false
      dialog.addEventListener('pointerdown', (e) => {
        pressedOutside = isOutside(e)
      })
      dialog.addEventListener('pointerup', (e) => {
        if (pressedOutside && isOutside(e)) {
          dialog.close('cancel')
        }
      })
    }

    dialog.addEventListener('close', () => {
      const returnValue = dialog.returnValue
      dialog.returnValue = ''
      if (this.closingProgrammatically) return
      const reqId = this.activeRequestId
      this.activeRequestId = null
      this.selectedDeviceId = null
      this.unmount()
      if (reqId && returnValue !== 'pair') {
        this.callbacks.onCancel(reqId)
      }
    })

    cancelBtn.addEventListener('click', () => {
      dialog.close('cancel')
    })

    rescanBtn.addEventListener('click', () => {
      if (this.activeRequestId) {
        this.selectedDeviceId = null
        if (this.pairBtn) this.pairBtn.disabled = true
        this.callbacks.onRescan(this.activeRequestId)
      }
    })

    pairBtn.addEventListener('click', () => {
      if (this.activeRequestId && this.selectedDeviceId) {
        const reqId = this.activeRequestId
        const devId = this.selectedDeviceId
        this.closingProgrammatically = true
        dialog.close('pair')
        this.closingProgrammatically = false
        this.activeRequestId = null
        this.selectedDeviceId = null
        this.unmount()
        this.callbacks.onSelect(reqId, devId)
      }
    })

    ;(document.body || document.documentElement).appendChild(host)

    this.hostEl = host
    this.dialogEl = dialog
    this.originEl = origin
    this.scanBarEl = scanBar
    this.statusEl = status
    this.listEl = list
    this.emptyEl = empty
    this.pairBtn = pairBtn
  }

  private render(chooser: PendingChooserSnapshot, adapterState: AdapterState): void {
    if (!this.originEl || !this.scanBarEl || !this.statusEl || !this.listEl || !this.emptyEl || !this.pairBtn) {
      return
    }

    this.originEl.textContent = `${chooser.origin} wants to pair`
    this.scanBarEl.hidden = !chooser.scanning

    const adapterHint = formatAdapterHint(adapterState)
    const errorMsg = chooser.error ?? adapterHint
    this.statusEl.className = errorMsg ? 'status-line error' : 'status-line'
    if (errorMsg) {
      this.statusEl.textContent = errorMsg
    } else if (chooser.devices.length > 0) {
      this.statusEl.textContent = `${chooser.devices.length} compatible ${chooser.devices.length === 1 ? 'device' : 'devices'} found`
    } else {
      this.statusEl.textContent = ''
    }

    this.lastDevices = chooser.devices
    if (
      this.selectedDeviceId &&
      !chooser.devices.some((d) => d.id === this.selectedDeviceId)
    ) {
      this.selectedDeviceId = null
    }
    this.pairBtn.disabled = !this.selectedDeviceId

    if (chooser.devices.length === 0) {
      this.listEl.replaceChildren()
      this.emptyEl.hidden = false
      if (errorMsg) {
        this.emptyEl.textContent = 'Resolve the Bluetooth status above, then tap Rescan.'
      } else if (chooser.filteredOutCount > 0) {
        const names =
          chooser.filteredOutExamples.length > 0
            ? ` (including ${chooser.filteredOutExamples.join(', ')})`
            : ''
        this.emptyEl.textContent = `No devices matched filter (${chooser.filterSummary}) yet. Detected ${chooser.filteredOutCount} other nearby/connected BLE ${chooser.filteredOutCount === 1 ? 'device' : 'devices'}${names}.`
      } else {
        this.emptyEl.textContent = chooser.scanning
          ? 'Searching for nearby Bluetooth Low Energy devices… Make sure your device is powered on and nearby.'
          : 'No matching devices found.'
      }
      return
    }

    this.emptyEl.hidden = true
    const items: HTMLLIElement[] = []
    for (const dev of chooser.devices) {
      const li = document.createElement('li')
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'device-btn'
      const isSelected = dev.id === this.selectedDeviceId
      btn.setAttribute('aria-pressed', String(isSelected))

      const main = document.createElement('span')
      main.className = 'device-main'
      const nameSpan = document.createElement('span')
      nameSpan.className = 'device-name'
      nameSpan.textContent = dev.name || dev.localName || 'Unnamed Bluetooth Device'
      const metaSpan = document.createElement('span')
      metaSpan.className = 'device-meta'
      metaSpan.textContent = formatDeviceMeta(dev)
      main.append(nameSpan, metaSpan)

      const rssiSpan = document.createElement('span')
      rssiSpan.className = 'device-rssi'
      rssiSpan.textContent = typeof dev.rssi === 'number' ? `${dev.rssi} dBm` : ''

      btn.append(main, rssiSpan)
      btn.addEventListener('click', () => {
        this.selectedDeviceId = dev.id
        if (this.pairBtn) this.pairBtn.disabled = false
        this.syncSelectionAttributes()
      })
      btn.addEventListener('dblclick', () => {
        this.selectedDeviceId = dev.id
        this.pairBtn?.click()
      })

      li.appendChild(btn)
      items.push(li)
    }

    this.listEl.replaceChildren(...items)
  }

  private syncSelectionAttributes(): void {
    if (!this.listEl) return
    const buttons = this.listEl.querySelectorAll<HTMLButtonElement>('.device-btn')
    buttons.forEach((btn, idx) => {
      const dev = this.lastDevices[idx]
      btn.setAttribute('aria-pressed', String(Boolean(dev && dev.id === this.selectedDeviceId)))
    })
  }

  private unmount(): void {
    this.hostEl?.remove()
    this.hostEl = null
    this.dialogEl = null
    this.originEl = null
    this.scanBarEl = null
    this.statusEl = null
    this.listEl = null
    this.emptyEl = null
    this.pairBtn = null
  }
}
