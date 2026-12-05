export const POLYBLE_CHANNEL_PAGE_TO_EXT = 'polyble:page->ext' as const
export const POLYBLE_CHANNEL_EXT_TO_PAGE = 'polyble:ext->page' as const
export const POLYBLE_PORT_TAB = 'polyble-tab' as const
export const POLYBLE_PORT_POPUP = 'polyble-popup' as const
export const POLYBLE_NATIVE_APP_ID = 'com.rxliuli.polyble' as const

export type DOMExceptionName =
  | 'NotFoundError'
  | 'SecurityError'
  | 'NetworkError'
  | 'InvalidStateError'
  | 'NotSupportedError'
  | 'InvalidModificationError'
  | 'AbortError'
  | 'TypeError'

export interface SerializedError {
  name: DOMExceptionName | string
  message: string
}

export type AdapterState =
  | 'unknown'
  | 'resetting'
  | 'unsupported'
  | 'unauthorized'
  | 'poweredOff'
  | 'poweredOn'

export interface NormalizedDataFilter {
  dataPrefix?: string // base64
  mask?: string // base64
}

export interface NormalizedManufacturerFilter extends NormalizedDataFilter {
  companyIdentifier: number
}

export interface NormalizedServiceDataFilter extends NormalizedDataFilter {
  service: string // canonical 128-bit lowercase UUID
}

export interface NormalizedScanFilter {
  services?: string[]
  name?: string
  namePrefix?: string
  manufacturerData?: NormalizedManufacturerFilter[]
  serviceData?: NormalizedServiceDataFilter[]
}

export interface NormalizedRequestDeviceOptions {
  acceptAllDevices: boolean
  filters: NormalizedScanFilter[]
  exclusionFilters: NormalizedScanFilter[]
  optionalServices: string[]
  allowedServices: string[]
}

export interface ManufacturerDataEntry {
  companyIdentifier: number
  dataBase64: string
}

export interface DiscoveredPeripheral {
  id: string
  name?: string
  localName?: string
  rssi?: number
  serviceUuids: string[]
  manufacturerData?: ManufacturerDataEntry[]
  serviceData?: Record<string, string> // uuid -> base64
  txPowerLevel?: number
  connectable?: boolean
  connectedToSystem?: boolean
  lastSeenAt?: number
}

export interface DeviceInfo {
  id: string
  name?: string
  connected: boolean
}

export interface GattServiceInfo {
  uuid: string
  isPrimary: boolean
}

export interface CharacteristicPropertiesSnapshot {
  broadcast: boolean
  read: boolean
  writeWithoutResponse: boolean
  write: boolean
  notify: boolean
  indicate: boolean
  authenticatedSignedWrites: boolean
  reliableWrite: boolean
  writableAuxiliaries: boolean
}

export interface GattCharacteristicInfo {
  uuid: string
  properties: CharacteristicPropertiesSnapshot
}

export interface GattDescriptorInfo {
  uuid: string
}

// ============================================================
// Page <-> Content Script <-> Background RPC
// ============================================================

export type RpcRequestPayload =
  | { method: 'getAvailability' }
  | { method: 'getDevices' }
  | { method: 'requestDevice'; options: NormalizedRequestDeviceOptions }
  | { method: 'forgetDevice'; deviceId: string }
  | { method: 'gattConnect'; deviceId: string }
  | { method: 'gattDisconnect'; deviceId: string }
  | { method: 'getPrimaryServices'; deviceId: string; serviceUuid?: string }
  | { method: 'getIncludedServices'; deviceId: string; serviceUuid: string; includedServiceUuid?: string }
  | { method: 'getCharacteristics'; deviceId: string; serviceUuid: string; characteristicUuid?: string }
  | { method: 'readCharacteristic'; deviceId: string; serviceUuid: string; characteristicUuid: string }
  | {
      method: 'writeCharacteristic'
      deviceId: string
      serviceUuid: string
      characteristicUuid: string
      valueBase64: string
      mode: 'withResponse' | 'withoutResponse' | 'auto'
    }
  | {
      method: 'setNotifications'
      deviceId: string
      serviceUuid: string
      characteristicUuid: string
      enabled: boolean
    }
  | {
      method: 'getDescriptors'
      deviceId: string
      serviceUuid: string
      characteristicUuid: string
      descriptorUuid?: string
    }
  | {
      method: 'readDescriptor'
      deviceId: string
      serviceUuid: string
      characteristicUuid: string
      descriptorUuid: string
    }
  | {
      method: 'writeDescriptor'
      deviceId: string
      serviceUuid: string
      characteristicUuid: string
      descriptorUuid: string
      valueBase64: string
    }

export type PushEventPayload =
  | { event: 'availabilitychanged'; value: boolean }
  | { event: 'gattserverdisconnected'; deviceId: string }
  | {
      event: 'characteristicvaluechanged'
      deviceId: string
      serviceUuid: string
      characteristicUuid: string
      valueBase64: string
    }

export interface PageToExtMessage {
  channel: typeof POLYBLE_CHANNEL_PAGE_TO_EXT
  id: string
  payload: RpcRequestPayload
}

export type ExtToPageMessage =
  | {
      channel: typeof POLYBLE_CHANNEL_EXT_TO_PAGE
      kind: 'response'
      id: string
      ok: true
      result: unknown
    }
  | {
      channel: typeof POLYBLE_CHANNEL_EXT_TO_PAGE
      kind: 'response'
      id: string
      ok: false
      error: SerializedError
    }
  | {
      channel: typeof POLYBLE_CHANNEL_EXT_TO_PAGE
      kind: 'event'
      payload: PushEventPayload
    }

// ============================================================
// Chooser & Popup State Protocol
// ============================================================

export interface PendingChooserSnapshot {
  requestId: string
  origin: string
  tabTitle?: string
  scanning: boolean
  filterSummary: string
  filteredOutCount: number
  filteredOutExamples: string[]
  devices: DiscoveredPeripheral[]
  error?: string
}

export interface ConnectedDeviceSnapshot {
  id: string
  name?: string
  origin: string
  tabId?: number
}

export interface AuthorizedDeviceSnapshot {
  id: string
  name?: string
  origin: string
  connected: boolean
}

export interface ExtensionStatusSnapshot {
  adapterState: AdapterState
  nativeReachable: boolean
  nativeError?: string
  pendingChooser: PendingChooserSnapshot | null
  connectedDevices: ConnectedDeviceSnapshot[]
  authorizedDevices: AuthorizedDeviceSnapshot[]
}

export type TabPortToBgMessage =
  | { type: 'rpc'; id: string; origin: string; payload: RpcRequestPayload }
  | { type: 'chooser:select'; requestId: string; deviceId: string }
  | { type: 'chooser:cancel'; requestId: string }
  | { type: 'chooser:rescan'; requestId: string }

export type BgToTabPortMessage =
  | { type: 'rpc:response'; id: string; ok: true; result: unknown }
  | { type: 'rpc:response'; id: string; ok: false; error: SerializedError }
  | { type: 'event'; payload: PushEventPayload }
  | { type: 'fallback-chooser:open'; chooser: PendingChooserSnapshot; adapterState: AdapterState }
  | { type: 'fallback-chooser:update'; chooser: PendingChooserSnapshot; adapterState: AdapterState }
  | { type: 'fallback-chooser:close'; requestId: string }

export type PopupPortToBgMessage =
  | { type: 'popup:get-status' }
  | { type: 'chooser:select'; requestId: string; deviceId: string }
  | { type: 'chooser:cancel'; requestId: string }
  | { type: 'chooser:rescan'; requestId: string }
  | { type: 'device:disconnect'; deviceId: string }
  | { type: 'device:forget'; origin: string; deviceId: string }

export type BgToPopupPortMessage = {
  type: 'status'
  status: ExtensionStatusSnapshot
}

// ============================================================
// Background <-> Native Swift (SafariWebExtensionHandler)
// ============================================================

export type NativeEvent =
  | { seq: number; type: 'adapterStateChanged'; state: AdapterState }
  | { seq: number; type: 'deviceDiscovered'; device: DiscoveredPeripheral }
  | { seq: number; type: 'deviceDisconnected'; deviceId: string; reason?: string }
  | {
      seq: number
      type: 'characteristicValueChanged'
      deviceId: string
      serviceUuid: string
      characteristicUuid: string
      valueBase64: string
    }

export type NativeRequest =
  | { action: 'ping' }
  | { action: 'getAvailability' }
  | { action: 'startScan'; serviceUuids?: string[]; retrieveServiceUuids?: string[] }
  | { action: 'stopScan' }
  | { action: 'connect'; deviceId: string }
  | { action: 'disconnect'; deviceId: string }
  | { action: 'getPrimaryServices'; deviceId: string; serviceUuid?: string }
  | { action: 'getIncludedServices'; deviceId: string; serviceUuid: string; includedServiceUuid?: string }
  | { action: 'getCharacteristics'; deviceId: string; serviceUuid: string; characteristicUuid?: string }
  | { action: 'readCharacteristic'; deviceId: string; serviceUuid: string; characteristicUuid: string }
  | {
      action: 'writeCharacteristic'
      deviceId: string
      serviceUuid: string
      characteristicUuid: string
      valueBase64: string
      withResponse: boolean
    }
  | {
      action: 'setNotifications'
      deviceId: string
      serviceUuid: string
      characteristicUuid: string
      enabled: boolean
    }
  | {
      action: 'getDescriptors'
      deviceId: string
      serviceUuid: string
      characteristicUuid: string
      descriptorUuid?: string
    }
  | {
      action: 'readDescriptor'
      deviceId: string
      serviceUuid: string
      characteristicUuid: string
      descriptorUuid: string
    }
  | {
      action: 'writeDescriptor'
      deviceId: string
      serviceUuid: string
      characteristicUuid: string
      descriptorUuid: string
      valueBase64: string
    }
  | { action: 'pollEvents'; sinceSeq: number; bootId?: string; timeoutMs: number }

export interface NativeResponse<T = Record<string, unknown>> {
  ok: boolean
  data?: T
  error?: SerializedError
}

// ============================================================
// Binary Encoding Helpers
// ============================================================

export function bufferSourceToUint8Array(source: BufferSource): Uint8Array {
  if (source instanceof ArrayBuffer) {
    return new Uint8Array(source)
  }
  if (ArrayBuffer.isView(source)) {
    return new Uint8Array(source.buffer, source.byteOffset, source.byteLength)
  }
  throw new TypeError('Value must be an ArrayBuffer or ArrayBufferView')
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) return ''
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize)
    binary += String.fromCharCode(...chunk)
  }
  return btoa(binary)
}

export function base64ToUint8Array(base64: string): Uint8Array {
  if (!base64) return new Uint8Array(0)
  const binary = atob(base64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i)
  }
  return out
}

export function base64ToDataView(base64: string): DataView {
  const bytes = base64ToUint8Array(base64)
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

export function createDOMException(name: string, message: string): Error {
  if (name === 'TypeError') {
    return new TypeError(message)
  }
  if (typeof DOMException !== 'undefined') {
    return new DOMException(message, name)
  }
  const err = new Error(message)
  err.name = name
  return err
}
