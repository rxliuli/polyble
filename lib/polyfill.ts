import {
  normalizeRequestDeviceOptions,
  type WebBluetoothRequestDeviceOptions,
} from './filters'
import {
  base64ToDataView,
  bufferSourceToUint8Array,
  bytesToBase64,
  createDOMException,
  type CharacteristicPropertiesSnapshot,
  type DeviceInfo,
  type GattCharacteristicInfo,
  type GattDescriptorInfo,
  type GattServiceInfo,
  type PushEventPayload,
  type RpcRequestPayload,
} from './protocol'
import { PolyBLEBluetoothUUID, type BluetoothUUIDInput } from './uuid'

export interface PolyBLETransport {
  request<T = unknown>(payload: RpcRequestPayload): Promise<T>
  onEvent(listener: (event: PushEventPayload) => void): () => void
}

type EventHandler = ((this: unknown, ev: Event) => unknown) | null

const RUNTIME_INVOKES_ON_HANDLER = (() => {
  if (typeof EventTarget === 'undefined' || typeof Event === 'undefined') return false
  let called = false
  const probe = new EventTarget() as EventTarget & { onpolybleprobe?: () => void }
  probe.onpolybleprobe = () => {
    called = true
  }
  probe.dispatchEvent(new Event('polybleprobe'))
  return called
})()

function bindEventHandlerProperty(
  target: EventTarget,
  propName: string,
  eventType: string,
): void {
  let current: EventHandler = null
  Object.defineProperty(target, propName, {
    configurable: true,
    enumerable: true,
    get() {
      return current
    },
    set(fn: EventHandler) {
      if (!RUNTIME_INVOKES_ON_HANDLER && current) {
        target.removeEventListener(eventType, current as EventListener)
      }
      current = typeof fn === 'function' ? fn : null
      if (!RUNTIME_INVOKES_ON_HANDLER && current) {
        target.addEventListener(eventType, current as EventListener)
      }
    },
  })
}

export class PolyBLERemoteGATTDescriptor {
  readonly characteristic: PolyBLERemoteGATTCharacteristic
  readonly uuid: string
  private _value: DataView | null = null
  private readonly transport: PolyBLETransport

  constructor(
    characteristic: PolyBLERemoteGATTCharacteristic,
    info: GattDescriptorInfo,
    transport: PolyBLETransport,
  ) {
    this.characteristic = characteristic
    this.uuid = info.uuid
    this.transport = transport
  }

  get value(): DataView | null {
    return this._value
  }

  get [Symbol.toStringTag](): string {
    return 'BluetoothRemoteGATTDescriptor'
  }

  async readValue(): Promise<DataView> {
    if (!this.characteristic.service.device.gatt.connected) {
      throw createDOMException('NetworkError', 'GATT Server is disconnected. Cannot retrieve descriptor.')
    }
    const res = await this.transport.request<{ valueBase64: string }>({
      method: 'readDescriptor',
      deviceId: this.characteristic.service.device.id,
      serviceUuid: this.characteristic.service.uuid,
      characteristicUuid: this.characteristic.uuid,
      descriptorUuid: this.uuid,
    })
    this._value = base64ToDataView(res.valueBase64)
    return this._value
  }

  async writeValue(value: BufferSource): Promise<void> {
    if (!this.characteristic.service.device.gatt.connected) {
      throw createDOMException('NetworkError', 'GATT Server is disconnected. Cannot write descriptor.')
    }
    const bytes = bufferSourceToUint8Array(value)
    await this.transport.request({
      method: 'writeDescriptor',
      deviceId: this.characteristic.service.device.id,
      serviceUuid: this.characteristic.service.uuid,
      characteristicUuid: this.characteristic.uuid,
      descriptorUuid: this.uuid,
      valueBase64: bytesToBase64(bytes),
    })
    this._value = new DataView(bytes.slice().buffer)
  }
}

export class PolyBLERemoteGATTCharacteristic extends EventTarget {
  readonly service: PolyBLERemoteGATTService
  readonly uuid: string
  readonly properties: Readonly<CharacteristicPropertiesSnapshot>
  private _value: DataView | null = null
  private readonly transport: PolyBLETransport
  private readonly descriptorCache = new Map<string, PolyBLERemoteGATTDescriptor>()
  oncharacteristicvaluechanged: EventHandler = null

  constructor(
    service: PolyBLERemoteGATTService,
    info: GattCharacteristicInfo,
    transport: PolyBLETransport,
  ) {
    super()
    this.service = service
    this.uuid = info.uuid
    this.properties = Object.freeze({ ...info.properties })
    this.transport = transport
    bindEventHandlerProperty(this, 'oncharacteristicvaluechanged', 'characteristicvaluechanged')
  }

  get value(): DataView | null {
    return this._value
  }

  get [Symbol.toStringTag](): string {
    return 'BluetoothRemoteGATTCharacteristic'
  }

  /** @internal */
  _handleValueUpdate(valueBase64: string): void {
    this._value = base64ToDataView(valueBase64)
    this.dispatchEvent(new Event('characteristicvaluechanged'))
  }

  /** @internal */
  _clearCache(): void {
    this.descriptorCache.clear()
  }

  private assertConnected(): void {
    if (!this.service.device.gatt.connected) {
      throw createDOMException(
        'NetworkError',
        'GATT Server is disconnected. Cannot perform GATT operations.',
      )
    }
  }

  async getDescriptor(descriptor: BluetoothUUIDInput): Promise<PolyBLERemoteGATTDescriptor> {
    const uuid = PolyBLEBluetoothUUID.getDescriptor(descriptor)
    const descriptors = await this.getDescriptors(uuid)
    if (descriptors.length === 0) {
      throw createDOMException(
        'NotFoundError',
        `No Descriptors matching UUID ${uuid} found in Characteristic with UUID ${this.uuid}.`,
      )
    }
    return descriptors[0]
  }

  async getDescriptors(descriptor?: BluetoothUUIDInput): Promise<PolyBLERemoteGATTDescriptor[]> {
    this.assertConnected()
    const descriptorUuid =
      descriptor !== undefined ? PolyBLEBluetoothUUID.getDescriptor(descriptor) : undefined

    const infos = await this.transport.request<GattDescriptorInfo[]>({
      method: 'getDescriptors',
      deviceId: this.service.device.id,
      serviceUuid: this.service.uuid,
      characteristicUuid: this.uuid,
      descriptorUuid,
    })

    return infos.map((info) => {
      let cached = this.descriptorCache.get(info.uuid)
      if (!cached) {
        cached = new PolyBLERemoteGATTDescriptor(this, info, this.transport)
        this.descriptorCache.set(info.uuid, cached)
      }
      return cached
    })
  }

  async readValue(): Promise<DataView> {
    this.assertConnected()
    const res = await this.transport.request<{ valueBase64: string }>({
      method: 'readCharacteristic',
      deviceId: this.service.device.id,
      serviceUuid: this.service.uuid,
      characteristicUuid: this.uuid,
    })
    const view = base64ToDataView(res.valueBase64)
    this._value = view
    this.dispatchEvent(new Event('characteristicvaluechanged'))
    return view
  }

  async writeValue(value: BufferSource): Promise<void> {
    this.assertConnected()
    const bytes = bufferSourceToUint8Array(value)
    await this.transport.request({
      method: 'writeCharacteristic',
      deviceId: this.service.device.id,
      serviceUuid: this.service.uuid,
      characteristicUuid: this.uuid,
      valueBase64: bytesToBase64(bytes),
      mode: 'auto',
    })
  }

  async writeValueWithResponse(value: BufferSource): Promise<void> {
    this.assertConnected()
    const bytes = bufferSourceToUint8Array(value)
    await this.transport.request({
      method: 'writeCharacteristic',
      deviceId: this.service.device.id,
      serviceUuid: this.service.uuid,
      characteristicUuid: this.uuid,
      valueBase64: bytesToBase64(bytes),
      mode: 'withResponse',
    })
  }

  async writeValueWithoutResponse(value: BufferSource): Promise<void> {
    this.assertConnected()
    const bytes = bufferSourceToUint8Array(value)
    await this.transport.request({
      method: 'writeCharacteristic',
      deviceId: this.service.device.id,
      serviceUuid: this.service.uuid,
      characteristicUuid: this.uuid,
      valueBase64: bytesToBase64(bytes),
      mode: 'withoutResponse',
    })
  }

  async startNotifications(): Promise<PolyBLERemoteGATTCharacteristic> {
    this.assertConnected()
    await this.transport.request({
      method: 'setNotifications',
      deviceId: this.service.device.id,
      serviceUuid: this.service.uuid,
      characteristicUuid: this.uuid,
      enabled: true,
    })
    return this
  }

  async stopNotifications(): Promise<PolyBLERemoteGATTCharacteristic> {
    this.assertConnected()
    await this.transport.request({
      method: 'setNotifications',
      deviceId: this.service.device.id,
      serviceUuid: this.service.uuid,
      characteristicUuid: this.uuid,
      enabled: false,
    })
    return this
  }
}

export class PolyBLERemoteGATTService extends EventTarget {
  readonly device: PolyBLEDevice
  readonly uuid: string
  readonly isPrimary: boolean
  private readonly transport: PolyBLETransport
  private readonly characteristicCache = new Map<string, PolyBLERemoteGATTCharacteristic>()
  private readonly includedServiceCache = new Map<string, PolyBLERemoteGATTService>()

  constructor(device: PolyBLEDevice, info: GattServiceInfo, transport: PolyBLETransport) {
    super()
    this.device = device
    this.uuid = info.uuid
    this.isPrimary = info.isPrimary
    this.transport = transport
  }

  get [Symbol.toStringTag](): string {
    return 'BluetoothRemoteGATTService'
  }

  /** @internal */
  _getCachedCharacteristic(uuid: string): PolyBLERemoteGATTCharacteristic | undefined {
    return this.characteristicCache.get(uuid)
  }

  /** @internal */
  _clearCache(): void {
    for (const ch of this.characteristicCache.values()) {
      ch._clearCache()
    }
    this.characteristicCache.clear()
    for (const svc of this.includedServiceCache.values()) {
      svc._clearCache()
    }
    this.includedServiceCache.clear()
  }

  private assertConnected(): void {
    if (!this.device.gatt.connected) {
      throw createDOMException(
        'NetworkError',
        'GATT Server is disconnected. Cannot retrieve characteristics.',
      )
    }
  }

  async getCharacteristic(
    characteristic: BluetoothUUIDInput,
  ): Promise<PolyBLERemoteGATTCharacteristic> {
    const uuid = PolyBLEBluetoothUUID.getCharacteristic(characteristic)
    const chars = await this.getCharacteristics(uuid)
    if (chars.length === 0) {
      throw createDOMException(
        'NotFoundError',
        `No Characteristics matching UUID ${uuid} found in Service with UUID ${this.uuid}.`,
      )
    }
    return chars[0]
  }

  async getCharacteristics(
    characteristic?: BluetoothUUIDInput,
  ): Promise<PolyBLERemoteGATTCharacteristic[]> {
    this.assertConnected()
    const characteristicUuid =
      characteristic !== undefined
        ? PolyBLEBluetoothUUID.getCharacteristic(characteristic)
        : undefined

    const infos = await this.transport.request<GattCharacteristicInfo[]>({
      method: 'getCharacteristics',
      deviceId: this.device.id,
      serviceUuid: this.uuid,
      characteristicUuid,
    })

    if (characteristicUuid && infos.length === 0) {
      throw createDOMException(
        'NotFoundError',
        `No Characteristics matching UUID ${characteristicUuid} found in Service with UUID ${this.uuid}.`,
      )
    }

    return infos.map((info) => {
      let cached = this.characteristicCache.get(info.uuid)
      if (!cached) {
        cached = new PolyBLERemoteGATTCharacteristic(this, info, this.transport)
        this.characteristicCache.set(info.uuid, cached)
      }
      return cached
    })
  }

  async getIncludedService(service: BluetoothUUIDInput): Promise<PolyBLERemoteGATTService> {
    const uuid = PolyBLEBluetoothUUID.getService(service)
    const services = await this.getIncludedServices(uuid)
    if (services.length === 0) {
      throw createDOMException(
        'NotFoundError',
        `No Services matching UUID ${uuid} found in Service with UUID ${this.uuid}.`,
      )
    }
    return services[0]
  }

  async getIncludedServices(service?: BluetoothUUIDInput): Promise<PolyBLERemoteGATTService[]> {
    this.assertConnected()
    const includedServiceUuid =
      service !== undefined ? PolyBLEBluetoothUUID.getService(service) : undefined

    const infos = await this.transport.request<GattServiceInfo[]>({
      method: 'getIncludedServices',
      deviceId: this.device.id,
      serviceUuid: this.uuid,
      includedServiceUuid,
    })

    return infos.map((info) => {
      let cached = this.includedServiceCache.get(info.uuid)
      if (!cached) {
        cached = new PolyBLERemoteGATTService(this.device, info, this.transport)
        this.includedServiceCache.set(info.uuid, cached)
      }
      return cached
    })
  }
}

export class PolyBLERemoteGATTServer {
  readonly device: PolyBLEDevice
  private _connected = false
  private readonly transport: PolyBLETransport
  private readonly serviceCache = new Map<string, PolyBLERemoteGATTService>()

  constructor(device: PolyBLEDevice, transport: PolyBLETransport, initiallyConnected = false) {
    this.device = device
    this.transport = transport
    this._connected = initiallyConnected
  }

  get connected(): boolean {
    return this._connected
  }

  get [Symbol.toStringTag](): string {
    return 'BluetoothRemoteGATTServer'
  }

  /** @internal */
  _setConnected(connected: boolean): void {
    this._connected = connected
    if (!connected) {
      for (const svc of this.serviceCache.values()) {
        svc._clearCache()
      }
      this.serviceCache.clear()
    }
  }

  /** @internal */
  _dispatchCharacteristicValueChanged(
    serviceUuid: string,
    characteristicUuid: string,
    valueBase64: string,
  ): void {
    const svc = this.serviceCache.get(serviceUuid)
    const ch = svc?._getCachedCharacteristic(characteristicUuid)
    ch?._handleValueUpdate(valueBase64)
  }

  async connect(): Promise<PolyBLERemoteGATTServer> {
    await this.transport.request({
      method: 'gattConnect',
      deviceId: this.device.id,
    })
    this._connected = true
    return this
  }

  disconnect(): void {
    const wasConnected = this._connected
    this._setConnected(false)
    void this.transport
      .request({
        method: 'gattDisconnect',
        deviceId: this.device.id,
      })
      .catch(() => undefined)
    if (wasConnected) {
      this.device._emitDisconnected()
    }
  }

  async getPrimaryService(service: BluetoothUUIDInput): Promise<PolyBLERemoteGATTService> {
    const uuid = PolyBLEBluetoothUUID.getService(service)
    const services = await this.getPrimaryServices(uuid)
    if (services.length === 0) {
      throw createDOMException(
        'NotFoundError',
        `No Services matching UUID ${uuid} found in Device.`,
      )
    }
    return services[0]
  }

  async getPrimaryServices(service?: BluetoothUUIDInput): Promise<PolyBLERemoteGATTService[]> {
    if (!this._connected) {
      throw createDOMException(
        'NetworkError',
        'GATT Server is disconnected. Cannot retrieve services.',
      )
    }
    const serviceUuid =
      service !== undefined ? PolyBLEBluetoothUUID.getService(service) : undefined

    const infos = await this.transport.request<GattServiceInfo[]>({
      method: 'getPrimaryServices',
      deviceId: this.device.id,
      serviceUuid,
    })

    if (serviceUuid && infos.length === 0) {
      throw createDOMException(
        'NotFoundError',
        `No Services matching UUID ${serviceUuid} found in Device.`,
      )
    }

    return infos.map((info) => {
      let cached = this.serviceCache.get(info.uuid)
      if (!cached) {
        cached = new PolyBLERemoteGATTService(this.device, info, this.transport)
        this.serviceCache.set(info.uuid, cached)
      }
      return cached
    })
  }
}

export class PolyBLEDevice extends EventTarget {
  readonly id: string
  private _name: string | undefined
  readonly gatt: PolyBLERemoteGATTServer
  private readonly transport: PolyBLETransport
  private readonly onForget: (deviceId: string) => void
  ongattserverdisconnected: EventHandler = null

  constructor(
    info: DeviceInfo,
    transport: PolyBLETransport,
    onForget: (deviceId: string) => void,
  ) {
    super()
    this.id = info.id
    this._name = info.name
    this.transport = transport
    this.onForget = onForget
    this.gatt = new PolyBLERemoteGATTServer(this, transport, info.connected)
    bindEventHandlerProperty(this, 'ongattserverdisconnected', 'gattserverdisconnected')
  }

  get name(): string | undefined {
    return this._name
  }

  get [Symbol.toStringTag](): string {
    return 'BluetoothDevice'
  }

  /** @internal */
  _updateInfo(info: DeviceInfo): void {
    if (info.name !== undefined) {
      this._name = info.name
    }
  }

  /** @internal */
  _emitDisconnected(): void {
    this.gatt._setConnected(false)
    this.dispatchEvent(new Event('gattserverdisconnected'))
  }

  async forget(): Promise<void> {
    if (this.gatt.connected) {
      this.gatt.disconnect()
    }
    await this.transport.request({
      method: 'forgetDevice',
      deviceId: this.id,
    })
    this.onForget(this.id)
  }
}

export class PolyBLEBluetooth extends EventTarget {
  private readonly transport: PolyBLETransport
  private readonly devices = new Map<string, PolyBLEDevice>()
  private readonly unsubscribeEvents: () => void
  onavailabilitychanged: EventHandler = null

  constructor(transport: PolyBLETransport) {
    super()
    this.transport = transport
    bindEventHandlerProperty(this, 'onavailabilitychanged', 'availabilitychanged')

    this.unsubscribeEvents = transport.onEvent((ev) => {
      if (ev.event === 'availabilitychanged') {
        const event = new Event('availabilitychanged') as Event & { value: boolean }
        Object.defineProperty(event, 'value', { value: ev.value, enumerable: true })
        this.dispatchEvent(event)
      } else if (ev.event === 'gattserverdisconnected') {
        const dev = this.devices.get(ev.deviceId)
        if (dev && dev.gatt.connected) {
          dev._emitDisconnected()
        }
      } else if (ev.event === 'characteristicvaluechanged') {
        const dev = this.devices.get(ev.deviceId)
        dev?.gatt._dispatchCharacteristicValueChanged(
          ev.serviceUuid,
          ev.characteristicUuid,
          ev.valueBase64,
        )
      }
    })
  }

  get [Symbol.toStringTag](): string {
    return 'Bluetooth'
  }

  private getOrCreateDevice(info: DeviceInfo): PolyBLEDevice {
    let device = this.devices.get(info.id)
    if (!device) {
      device = new PolyBLEDevice(info, this.transport, (id) => {
        this.devices.delete(id)
      })
      this.devices.set(info.id, device)
    } else {
      device._updateInfo(info)
    }
    return device
  }

  async getAvailability(): Promise<boolean> {
    const res = await this.transport.request<{ available: boolean }>({
      method: 'getAvailability',
    })
    return Boolean(res.available)
  }

  async getDevices(): Promise<PolyBLEDevice[]> {
    const list = await this.transport.request<DeviceInfo[]>({
      method: 'getDevices',
    })
    return list.map((info) => this.getOrCreateDevice(info))
  }

  async requestDevice(options?: WebBluetoothRequestDeviceOptions): Promise<PolyBLEDevice> {
    const normalized = normalizeRequestDeviceOptions(options)
    const info = await this.transport.request<DeviceInfo>({
      method: 'requestDevice',
      options: normalized,
    })
    return this.getOrCreateDevice(info)
  }

  /** @internal */
  _dispose(): void {
    this.unsubscribeEvents()
    this.devices.clear()
  }
}

export interface InstalledPolyBLE {
  bluetooth: PolyBLEBluetooth
  uninstall: () => void
}

const POLYBLE_INSTALLED_MARKER = '__polyble_installed__'

export function installWebBluetoothPolyfill(
  targetWindow: Window & typeof globalThis,
  transport: PolyBLETransport,
): InstalledPolyBLE | null {
  const nav = targetWindow.navigator as Navigator & {
    bluetooth?: unknown
  }

  // Respect native Web Bluetooth (e.g., Chromium) or an existing PolyBLE instance
  if (nav && 'bluetooth' in nav && nav.bluetooth) {
    return null
  }

  const bluetooth = new PolyBLEBluetooth(transport)
  Object.defineProperty(bluetooth, POLYBLE_INSTALLED_MARKER, {
    value: true,
    enumerable: false,
  })

  if (nav) {
    Object.defineProperty(nav, 'bluetooth', {
      value: bluetooth,
      configurable: true,
      enumerable: true,
      writable: false,
    })
  }

  const globals: Record<string, unknown> = {
    Bluetooth: PolyBLEBluetooth,
    BluetoothDevice: PolyBLEDevice,
    BluetoothRemoteGATTServer: PolyBLERemoteGATTServer,
    BluetoothRemoteGATTService: PolyBLERemoteGATTService,
    BluetoothRemoteGATTCharacteristic: PolyBLERemoteGATTCharacteristic,
    BluetoothRemoteGATTDescriptor: PolyBLERemoteGATTDescriptor,
    BluetoothUUID: PolyBLEBluetoothUUID,
  }

  const installedKeys: string[] = []
  const winRecord = targetWindow as unknown as Record<string, unknown>
  for (const [key, ctor] of Object.entries(globals)) {
    if (!(key in winRecord) || winRecord[key] === undefined) {
      Object.defineProperty(targetWindow, key, {
        value: ctor,
        configurable: true,
        enumerable: false,
        writable: true,
      })
      installedKeys.push(key)
    }
  }

  return {
    bluetooth,
    uninstall: () => {
      bluetooth._dispose()
      if (nav) {
        delete (nav as unknown as Record<string, unknown>).bluetooth
      }
      for (const key of installedKeys) {
        delete winRecord[key]
      }
    },
  }
}
