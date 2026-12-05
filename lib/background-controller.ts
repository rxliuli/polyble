import { matchesPeripheral } from './filters'
import { NativeEventPump, type NativeMessenger } from './native-bridge'
import {
  type AdapterState,
  type AuthorizedDeviceSnapshot,
  type BgToPopupPortMessage,
  type BgToTabPortMessage,
  type ConnectedDeviceSnapshot,
  type DeviceInfo,
  type DiscoveredPeripheral,
  type ExtensionStatusSnapshot,
  type GattCharacteristicInfo,
  type GattDescriptorInfo,
  type GattServiceInfo,
  type NativeEvent,
  type NormalizedRequestDeviceOptions,
  type PendingChooserSnapshot,
  type PopupPortToBgMessage,
  type PushEventPayload,
  type RpcRequestPayload,
  type SerializedError,
  type TabPortToBgMessage,
} from './protocol'
import { formatUuidForDisplay, normalizeCoreBluetoothUUID } from './uuid'

export interface PersistedOriginDevice {
  deviceId: string
  name?: string
  allowedServices: string[]
  grantedAt: number
}

export type PersistedPermissionsMap = Record<string, PersistedOriginDevice[]>

export interface PermissionStore {
  load: () => Promise<PersistedPermissionsMap>
  save: (data: PersistedPermissionsMap) => Promise<void>
}

export interface BackgroundHost {
  openPopup: () => Promise<void>
  postToTab: (portId: string, message: BgToTabPortMessage) => void
  postToPopup: (portId: string, message: BgToPopupPortMessage) => void
  permissionStore?: PermissionStore
  popupFallbackDelayMs?: number
  pollTimeoutMs?: number
}

interface TabSession {
  portId: string
  tabId?: number
  tabTitle?: string
  origin?: string
  connectedDevices: Set<string>
  // deviceId -> Set of `${serviceUuid}|${characteristicUuid}`
  subscriptions: Map<string, Set<string>>
}

interface OriginPermission {
  deviceId: string
  name?: string
  allowedServices: Set<string>
  grantedAt: number
}

interface ActiveChooser {
  requestId: string
  rpcId: string
  tabPortId: string
  origin: string
  tabTitle?: string
  options: NormalizedRequestDeviceOptions
  scanning: boolean
  devices: Map<string, DiscoveredPeripheral>
  observedDevices: Map<string, DiscoveredPeripheral>
  fallbackOpen: boolean
  fallbackTimer?: ReturnType<typeof setTimeout>
  error?: string
}

function summarizeFilters(options: NormalizedRequestDeviceOptions): string {
  if (options.acceptAllDevices) return 'All Bluetooth devices'
  const parts: string[] = []
  for (const f of options.filters) {
    const clauses: string[] = []
    if (f.name) clauses.push(`name "${f.name}"`)
    if (f.namePrefix) clauses.push(`name "${f.namePrefix}…"`)
    if (f.services?.length) {
      clauses.push(f.services.map(formatUuidForDisplay).join(' + '))
    }
    if (f.manufacturerData?.length) {
      clauses.push(
        f.manufacturerData
          .map((m) => `mfg 0x${m.companyIdentifier.toString(16).padStart(4, '0')}`)
          .join(', '),
      )
    }
    if (f.serviceData?.length) {
      clauses.push(
        f.serviceData.map((s) => `data ${formatUuidForDisplay(s.service)}`).join(', '),
      )
    }
    if (clauses.length > 0) parts.push(clauses.join(' & '))
  }
  return parts.slice(0, 3).join(' or ') + (parts.length > 3 ? ` (+${parts.length - 3} more)` : '')
}

export class BackgroundController {
  private readonly messenger: NativeMessenger
  private readonly host: BackgroundHost
  private readonly pump: NativeEventPump
  private readonly tabSessions = new Map<string, TabSession>()
  private readonly popupPorts = new Set<string>()
  // origin -> Map<deviceId, OriginPermission>
  private readonly originPermissions = new Map<string, Map<string, OriginPermission>>()
  // deviceId -> { origin, tabPortIds, tabId, name }
  private readonly activeConnections = new Map<
    string,
    { origin: string; tabPortIds: Set<string>; tabId?: number; name?: string }
  >()
  private pendingChooser: ActiveChooser | null = null
  private adapterState: AdapterState = 'unknown'
  private nativeReachable = true
  private nativeError: string | undefined
  private chooserSeq = 0
  private permissionsLoaded = false
  private permissionsLoadPromise: Promise<void> | null = null

  constructor(messenger: NativeMessenger, host: BackgroundHost) {
    this.messenger = messenger
    this.host = host
    this.pump = new NativeEventPump(
      messenger,
      {
        onEvents: (events) => this.handleNativeEvents(events),
        onTransportError: (message) => {
          this.nativeReachable = false
          this.nativeError = message
          this.broadcastStatus()
        },
        onTransportRecovered: () => {
          this.nativeReachable = true
          this.nativeError = undefined
          this.broadcastStatus()
        },
      },
      host.pollTimeoutMs ?? 12000,
    )
  }

  private async ensurePermissionsLoaded(): Promise<void> {
    if (this.permissionsLoaded) return
    if (!this.host.permissionStore) {
      this.permissionsLoaded = true
      return
    }
    if (!this.permissionsLoadPromise) {
      this.permissionsLoadPromise = this.host.permissionStore
        .load()
        .then((raw) => {
          if (!raw || typeof raw !== 'object') return
          for (const [origin, list] of Object.entries(raw)) {
            if (!Array.isArray(list)) continue
            let originMap = this.originPermissions.get(origin)
            if (!originMap) {
              originMap = new Map()
              this.originPermissions.set(origin, originMap)
            }
            for (const item of list) {
              if (!item || typeof item.deviceId !== 'string') continue
              const existing = originMap.get(item.deviceId)
              const services = new Set<string>(existing?.allowedServices ?? [])
              for (const svc of item.allowedServices ?? []) {
                services.add(normalizeCoreBluetoothUUID(svc))
              }
              originMap.set(item.deviceId, {
                deviceId: item.deviceId,
                name: existing?.name ?? item.name,
                allowedServices: services,
                grantedAt: existing?.grantedAt ?? item.grantedAt ?? Date.now(),
              })
            }
          }
        })
        .catch(() => undefined)
        .finally(() => {
          this.permissionsLoaded = true
        })
    }
    await this.permissionsLoadPromise
  }

  private async persistPermissions(): Promise<void> {
    if (!this.host.permissionStore) return
    const serialized: PersistedPermissionsMap = {}
    for (const [origin, map] of this.originPermissions.entries()) {
      if (map.size === 0) continue
      serialized[origin] = Array.from(map.values()).map((p) => ({
        deviceId: p.deviceId,
        name: p.name,
        allowedServices: Array.from(p.allowedServices),
        grantedAt: p.grantedAt,
      }))
    }
    await this.host.permissionStore.save(serialized).catch(() => undefined)
  }

  registerTabPort(portId: string, tabId?: number, tabTitle?: string): void {
    this.tabSessions.set(portId, {
      portId,
      tabId,
      tabTitle,
      connectedDevices: new Set(),
      subscriptions: new Map(),
    })
  }

  unregisterTabPort(portId: string): void {
    const session = this.tabSessions.get(portId)
    if (!session) return
    this.tabSessions.delete(portId)

    if (this.pendingChooser && this.pendingChooser.tabPortId === portId) {
      void this.cancelPendingChooser('User cancelled the requestDevice() chooser.')
    }

    for (const deviceId of session.connectedDevices) {
      const owner = this.activeConnections.get(deviceId)
      if (owner) {
        owner.tabPortIds.delete(portId)
        if (owner.tabPortIds.size === 0) {
          this.activeConnections.delete(deviceId)
          void this.messenger.send({ action: 'disconnect', deviceId })
        }
      }
    }

    this.syncPumpLifecycle()
    this.broadcastStatus()
  }

  registerPopupPort(portId: string): void {
    this.popupPorts.add(portId)

    // If a fallback modal was opened while waiting for the popup, close it now
    // because the native Safari Popup has taken over cleanly.
    if (this.pendingChooser) {
      if (this.pendingChooser.fallbackTimer) {
        clearTimeout(this.pendingChooser.fallbackTimer)
        this.pendingChooser.fallbackTimer = undefined
      }
      if (this.pendingChooser.fallbackOpen) {
        this.pendingChooser.fallbackOpen = false
        this.host.postToTab(this.pendingChooser.tabPortId, {
          type: 'fallback-chooser:close',
          requestId: this.pendingChooser.requestId,
        })
      }
    }

    this.syncPumpLifecycle()
    void Promise.all([this.ensurePermissionsLoaded(), this.refreshAdapterState()]).then(() => {
      this.sendStatusToPopup(portId)
    })
  }

  unregisterPopupPort(portId: string): void {
    this.popupPorts.delete(portId)

    // If the user dismissed the Safari Popup (e.g., swiped down the iOS bottom sheet)
    // while a device chooser was active and no fallback dialog is open, reject with NotFoundError.
    if (
      this.popupPorts.size === 0 &&
      this.pendingChooser &&
      !this.pendingChooser.fallbackOpen
    ) {
      void this.cancelPendingChooser('User cancelled the requestDevice() chooser.')
    }

    this.syncPumpLifecycle()
  }

  handleTabMessage(portId: string, message: TabPortToBgMessage): void {
    const session = this.tabSessions.get(portId)
    if (!session) return

    if (message.type === 'chooser:select') {
      void this.completeChooserSelection(message.requestId, message.deviceId)
      return
    }
    if (message.type === 'chooser:cancel') {
      if (this.pendingChooser?.requestId === message.requestId) {
        void this.cancelPendingChooser('User cancelled the requestDevice() chooser.')
      }
      return
    }
    if (message.type === 'chooser:rescan') {
      if (this.pendingChooser?.requestId === message.requestId) {
        void this.restartChooserScan()
      }
      return
    }

    // RPC message
    session.origin = message.origin
    if (message.payload.method === 'requestDevice') {
      // IMPORTANT: Start requestDevice synchronously so openPopup() is called
      // before any await, preserving user gesture propagation when Safari allows it.
      this.startRequestDevice(session, message.id, message.origin, message.payload.options)
      return
    }

    void this.handleRpc(session, message.id, message.origin, message.payload)
  }

  handlePopupMessage(portId: string, message: PopupPortToBgMessage): void {
    if (message.type === 'popup:get-status') {
      void Promise.all([this.ensurePermissionsLoaded(), this.refreshAdapterState()]).then(() => {
        this.sendStatusToPopup(portId)
      })
      return
    }
    if (message.type === 'chooser:select') {
      void this.completeChooserSelection(message.requestId, message.deviceId)
      return
    }
    if (message.type === 'chooser:cancel') {
      if (this.pendingChooser?.requestId === message.requestId) {
        void this.cancelPendingChooser('User cancelled the requestDevice() chooser.')
      }
      return
    }
    if (message.type === 'chooser:rescan') {
      if (this.pendingChooser?.requestId === message.requestId) {
        void this.restartChooserScan()
      }
      return
    }
    if (message.type === 'device:disconnect') {
      void this.disconnectDeviceById(message.deviceId)
      return
    }
    if (message.type === 'device:forget') {
      void this.forgetAuthorizedDevice(message.origin, message.deviceId)
    }
  }

  getStatusSnapshot(): ExtensionStatusSnapshot {
    const connectedDevices: ConnectedDeviceSnapshot[] = []
    for (const [id, info] of this.activeConnections.entries()) {
      connectedDevices.push({
        id,
        name: info.name,
        origin: info.origin,
        tabId: info.tabId,
      })
    }

    const authorizedDevices: AuthorizedDeviceSnapshot[] = []
    for (const [origin, map] of this.originPermissions.entries()) {
      for (const perm of map.values()) {
        authorizedDevices.push({
          id: perm.deviceId,
          name: perm.name,
          origin,
          connected: this.activeConnections.has(perm.deviceId),
        })
      }
    }

    return {
      adapterState: this.adapterState,
      nativeReachable: this.nativeReachable,
      nativeError: this.nativeError,
      pendingChooser: this.pendingChooser ? this.buildChooserSnapshot(this.pendingChooser) : null,
      connectedDevices,
      authorizedDevices,
    }
  }

  private buildChooserSnapshot(chooser: ActiveChooser): PendingChooserSnapshot {
    const devices = Array.from(chooser.devices.values()).sort((a, b) => {
      // System-connected devices first, then named devices, then strongest RSSI
      if (Boolean(a.connectedToSystem) !== Boolean(b.connectedToSystem)) {
        return a.connectedToSystem ? -1 : 1
      }
      const aHasName = Boolean(a.name || a.localName)
      const bHasName = Boolean(b.name || b.localName)
      if (aHasName !== bHasName) return aHasName ? -1 : 1
      return (b.rssi ?? -127) - (a.rssi ?? -127)
    })

    const filteredOut: DiscoveredPeripheral[] = []
    for (const [id, dev] of chooser.observedDevices.entries()) {
      if (!chooser.devices.has(id)) {
        filteredOut.push(dev)
      }
    }
    const filteredOutExamples = filteredOut
      .map((d) => d.name || d.localName)
      .filter((n): n is string => Boolean(n && n.trim()))
      .filter((n, idx, arr) => arr.indexOf(n) === idx)
      .slice(0, 3)

    return {
      requestId: chooser.requestId,
      origin: chooser.origin,
      tabTitle: chooser.tabTitle,
      scanning: chooser.scanning,
      filterSummary: summarizeFilters(chooser.options),
      filteredOutCount: filteredOut.length,
      filteredOutExamples,
      devices,
      error: chooser.error,
    }
  }

  private sendRpcOk(portId: string, id: string, result: unknown): void {
    this.host.postToTab(portId, { type: 'rpc:response', id, ok: true, result })
  }

  private sendRpcErr(portId: string, id: string, error: SerializedError): void {
    this.host.postToTab(portId, { type: 'rpc:response', id, ok: false, error })
  }

  private sendStatusToPopup(portId: string): void {
    this.host.postToPopup(portId, { type: 'status', status: this.getStatusSnapshot() })
  }

  private broadcastStatus(): void {
    const status = this.getStatusSnapshot()
    for (const portId of this.popupPorts) {
      this.host.postToPopup(portId, { type: 'status', status })
    }
    if (this.pendingChooser && this.pendingChooser.fallbackOpen) {
      this.host.postToTab(this.pendingChooser.tabPortId, {
        type: 'fallback-chooser:update',
        chooser: this.buildChooserSnapshot(this.pendingChooser),
        adapterState: this.adapterState,
      })
    }
  }

  private syncPumpLifecycle(): void {
    const shouldRun =
      Boolean(this.pendingChooser?.scanning) ||
      this.activeConnections.size > 0 ||
      this.popupPorts.size > 0

    if (shouldRun) {
      this.pump.start()
    } else {
      this.pump.stop()
    }
  }

  private async refreshAdapterState(): Promise<void> {
    const res = await this.messenger.send<{ available?: boolean; state?: AdapterState }>({
      action: 'getAvailability',
    })
    if (!res.ok) {
      this.nativeReachable = false
      this.nativeError = res.error?.message
      return
    }
    this.nativeReachable = true
    this.nativeError = undefined
    if (res.data?.state) {
      this.adapterState = res.data.state
    }
  }

  private startRequestDevice(
    session: TabSession,
    rpcId: string,
    origin: string,
    options: NormalizedRequestDeviceOptions,
  ): void {
    if (this.pendingChooser) {
      void this.cancelPendingChooser('Replaced by a newer requestDevice() call.')
    }

    const requestId = `req-${++this.chooserSeq}`
    const chooser: ActiveChooser = {
      requestId,
      rpcId,
      tabPortId: session.portId,
      origin,
      tabTitle: session.tabTitle,
      options,
      scanning: true,
      devices: new Map(),
      observedDevices: new Map(),
      fallbackOpen: false,
    }
    this.pendingChooser = chooser
    this.syncPumpLifecycle()

    // 1. Try opening the native Safari Extension Popup synchronously before any await
    const popupAlreadyOpen = this.popupPorts.size > 0
    if (popupAlreadyOpen) {
      this.broadcastStatus()
    } else {
      let openPromise: Promise<void>
      try {
        openPromise = this.host.openPopup()
      } catch (err) {
        openPromise = Promise.reject(err)
      }

      const openFallbackIfNeeded = () => {
        if (this.pendingChooser !== chooser) return
        if (this.popupPorts.size > 0 || chooser.fallbackOpen) return
        chooser.fallbackOpen = true
        this.host.postToTab(chooser.tabPortId, {
          type: 'fallback-chooser:open',
          chooser: this.buildChooserSnapshot(chooser),
          adapterState: this.adapterState,
        })
      }

      // Safety-net timer in case openPopup() resolves without opening a popup port
      const delayMs = this.host.popupFallbackDelayMs ?? 600
      chooser.fallbackTimer = setTimeout(openFallbackIfNeeded, delayMs)

      void openPromise.catch(() => {
        if (chooser.fallbackTimer) {
          clearTimeout(chooser.fallbackTimer)
          chooser.fallbackTimer = undefined
        }
        openFallbackIfNeeded()
      })
    }

    // 2. Start BLE scanning in native CoreBluetooth
    void this.beginNativeScan(chooser)
  }

  private async beginNativeScan(chooser: ActiveChooser): Promise<void> {
    // Use broad foreground CoreBluetooth scanning (`serviceUuids: undefined`) and apply exact
    // W3C filter matching in JS so peripherals advertising via Service Data or overflow UUIDs
    // are never dropped by hardware filter quirks, and we can surface helpful filter diagnostics.
    const retrieveServiceUuids =
      chooser.options.allowedServices.length > 0 ? chooser.options.allowedServices : undefined

    const res = await this.messenger.send<{
      state?: AdapterState
      connectedPeripherals?: DiscoveredPeripheral[]
      lastSeq?: number
      bootId?: string
    }>({
      action: 'startScan',
      retrieveServiceUuids,
    })

    if (this.pendingChooser !== chooser) return

    if (!res.ok) {
      this.nativeReachable = res.error?.name !== 'NotSupportedError'
      this.nativeError = res.error?.message
      chooser.scanning = false
      chooser.error = res.error?.message ?? 'Failed to start Bluetooth scan.'
      this.broadcastStatus()
      return
    }

    this.pump.syncCursor(res.data?.bootId, res.data?.lastSeq)

    this.nativeReachable = true
    this.nativeError = undefined
    if (res.data?.state) {
      this.adapterState = res.data.state
    }

    for (const dev of res.data?.connectedPeripherals ?? []) {
      this.ingestDiscoveredPeripheral(dev)
    }

    this.broadcastStatus()
  }

  private async restartChooserScan(): Promise<void> {
    const chooser = this.pendingChooser
    if (!chooser) return
    chooser.devices.clear()
    chooser.observedDevices.clear()
    chooser.error = undefined
    chooser.scanning = true
    this.broadcastStatus()
    await this.messenger.send({ action: 'stopScan' })
    if (this.pendingChooser === chooser) {
      await this.beginNativeScan(chooser)
    }
  }

  private async completeChooserSelection(requestId: string, deviceId: string): Promise<void> {
    const chooser = this.pendingChooser
    if (!chooser || chooser.requestId !== requestId) return

    const device = chooser.devices.get(deviceId)
    if (!device) {
      return
    }

    if (chooser.fallbackTimer) {
      clearTimeout(chooser.fallbackTimer)
    }
    const wasFallbackOpen = chooser.fallbackOpen
    this.pendingChooser = null

    await this.messenger.send({ action: 'stopScan' })

    if (wasFallbackOpen) {
      this.host.postToTab(chooser.tabPortId, {
        type: 'fallback-chooser:close',
        requestId,
      })
    }

    await this.ensurePermissionsLoaded()

    // Record granted device + allowed services for this origin and persist to storage
    let originMap = this.originPermissions.get(chooser.origin)
    if (!originMap) {
      originMap = new Map()
      this.originPermissions.set(chooser.origin, originMap)
    }
    const existing = originMap.get(device.id)
    const allowedServices = new Set<string>(existing?.allowedServices ?? [])
    for (const svc of chooser.options.allowedServices) {
      allowedServices.add(svc)
    }
    const resolvedName = device.name ?? device.localName ?? existing?.name
    originMap.set(device.id, {
      deviceId: device.id,
      name: resolvedName,
      allowedServices,
      grantedAt: Date.now(),
    })
    await this.persistPermissions()

    const info: DeviceInfo = {
      id: device.id,
      name: resolvedName,
      connected: this.activeConnections.has(device.id),
    }

    this.sendRpcOk(chooser.tabPortId, chooser.rpcId, info)
    this.syncPumpLifecycle()
    this.broadcastStatus()
  }

  private async cancelPendingChooser(reason: string): Promise<void> {
    const chooser = this.pendingChooser
    if (!chooser) return

    if (chooser.fallbackTimer) {
      clearTimeout(chooser.fallbackTimer)
    }
    const wasFallbackOpen = chooser.fallbackOpen
    this.pendingChooser = null

    await this.messenger.send({ action: 'stopScan' })

    if (wasFallbackOpen) {
      this.host.postToTab(chooser.tabPortId, {
        type: 'fallback-chooser:close',
        requestId: chooser.requestId,
      })
    }

    this.sendRpcErr(chooser.tabPortId, chooser.rpcId, {
      name: 'NotFoundError',
      message: reason,
    })
    this.syncPumpLifecycle()
    this.broadcastStatus()
  }

  private getPermission(origin: string, deviceId: string): OriginPermission | undefined {
    return this.originPermissions.get(origin)?.get(deviceId)
  }

  private assertAuthorizedDevice(origin: string, deviceId: string): OriginPermission {
    const perm = this.getPermission(origin, deviceId)
    if (!perm) {
      throw {
        name: 'SecurityError',
        message: 'Origin is not allowed to access this Bluetooth device.',
      } satisfies SerializedError
    }
    return perm
  }

  private assertAuthorizedService(perm: OriginPermission, serviceUuid: string): void {
    const canonical = normalizeCoreBluetoothUUID(serviceUuid)
    if (!perm.allowedServices.has(canonical)) {
      throw {
        name: 'SecurityError',
        message: `Origin is not allowed to access service ${canonical}. Include it in 'filters' or 'optionalServices' in requestDevice().`,
      } satisfies SerializedError
    }
  }

  private async handleRpc(
    session: TabSession,
    rpcId: string,
    origin: string,
    payload: RpcRequestPayload,
  ): Promise<void> {
    try {
      await this.ensurePermissionsLoaded()
      switch (payload.method) {
        case 'getAvailability': {
          const res = await this.messenger.send<{ available?: boolean; state?: AdapterState }>({
            action: 'getAvailability',
          })
          if (!res.ok) {
            this.nativeReachable = false
            this.nativeError = res.error?.message
            this.sendRpcOk(session.portId, rpcId, { available: false })
            return
          }
          this.nativeReachable = true
          this.nativeError = undefined
          if (res.data?.state) {
            this.adapterState = res.data.state
          }
          this.sendRpcOk(session.portId, rpcId, { available: Boolean(res.data?.available) })
          return
        }

        case 'getDevices': {
          const perms = this.originPermissions.get(origin)
          const devices: DeviceInfo[] = []
          if (perms) {
            const ordered = Array.from(perms.values()).sort((a, b) => b.grantedAt - a.grantedAt)
            for (const p of ordered) {
              devices.push({
                id: p.deviceId,
                name: p.name,
                connected: this.activeConnections.has(p.deviceId),
              })
            }
          }
          this.sendRpcOk(session.portId, rpcId, devices)
          return
        }

        case 'forgetDevice': {
          await this.forgetAuthorizedDevice(origin, payload.deviceId)
          this.sendRpcOk(session.portId, rpcId, null)
          return
        }

        case 'gattConnect': {
          const perm = this.assertAuthorizedDevice(origin, payload.deviceId)
          const res = await this.messenger.send<{ lastSeq?: number; bootId?: string }>({
            action: 'connect',
            deviceId: payload.deviceId,
          })
          if (!res.ok) {
            throw res.error ?? { name: 'NetworkError', message: 'Failed to connect to GATT server.' }
          }
          this.pump.syncCursor(res.data?.bootId, res.data?.lastSeq)
          session.connectedDevices.add(payload.deviceId)
          const existingConn = this.activeConnections.get(payload.deviceId)
          if (existingConn) {
            existingConn.tabPortIds.add(session.portId)
          } else {
            this.activeConnections.set(payload.deviceId, {
              origin,
              tabPortIds: new Set([session.portId]),
              tabId: session.tabId,
              name: perm.name,
            })
          }
          this.syncPumpLifecycle()
          this.broadcastStatus()
          this.sendRpcOk(session.portId, rpcId, { connected: true })
          return
        }

        case 'gattDisconnect': {
          this.assertAuthorizedDevice(origin, payload.deviceId)
          session.connectedDevices.delete(payload.deviceId)
          session.subscriptions.delete(payload.deviceId)
          const owner = this.activeConnections.get(payload.deviceId)
          let shouldDisconnectNative = true
          if (owner) {
            owner.tabPortIds.delete(session.portId)
            if (owner.tabPortIds.size > 0) {
              shouldDisconnectNative = false
            } else {
              this.activeConnections.delete(payload.deviceId)
            }
          }
          if (shouldDisconnectNative) {
            await this.messenger.send({ action: 'disconnect', deviceId: payload.deviceId })
          }
          this.syncPumpLifecycle()
          this.broadcastStatus()
          this.sendRpcOk(session.portId, rpcId, null)
          return
        }

        case 'getPrimaryServices': {
          const perm = this.assertAuthorizedDevice(origin, payload.deviceId)
          if (payload.serviceUuid) {
            this.assertAuthorizedService(perm, payload.serviceUuid)
          }
          const res = await this.messenger.send<{ services?: GattServiceInfo[] }>({
            action: 'getPrimaryServices',
            deviceId: payload.deviceId,
            serviceUuid: payload.serviceUuid,
          })
          if (!res.ok) {
            throw res.error ?? { name: 'NetworkError', message: 'Failed to discover services.' }
          }
          const allServices = (res.data?.services ?? []).map((s) => ({
            uuid: normalizeCoreBluetoothUUID(s.uuid),
            isPrimary: s.isPrimary,
          }))
          const filtered = allServices.filter((s) => perm.allowedServices.has(s.uuid))
          this.sendRpcOk(session.portId, rpcId, filtered)
          return
        }

        case 'getIncludedServices': {
          const perm = this.assertAuthorizedDevice(origin, payload.deviceId)
          this.assertAuthorizedService(perm, payload.serviceUuid)
          if (payload.includedServiceUuid) {
            this.assertAuthorizedService(perm, payload.includedServiceUuid)
          }
          const res = await this.messenger.send<{ services?: GattServiceInfo[] }>({
            action: 'getIncludedServices',
            deviceId: payload.deviceId,
            serviceUuid: payload.serviceUuid,
            includedServiceUuid: payload.includedServiceUuid,
          })
          if (!res.ok) {
            throw res.error ?? { name: 'NetworkError', message: 'Failed to discover included services.' }
          }
          const filtered = (res.data?.services ?? [])
            .map((s) => ({
              uuid: normalizeCoreBluetoothUUID(s.uuid),
              isPrimary: s.isPrimary,
            }))
            .filter((s) => perm.allowedServices.has(s.uuid))
          this.sendRpcOk(session.portId, rpcId, filtered)
          return
        }

        case 'getCharacteristics': {
          const perm = this.assertAuthorizedDevice(origin, payload.deviceId)
          this.assertAuthorizedService(perm, payload.serviceUuid)
          const res = await this.messenger.send<{ characteristics?: GattCharacteristicInfo[] }>({
            action: 'getCharacteristics',
            deviceId: payload.deviceId,
            serviceUuid: payload.serviceUuid,
            characteristicUuid: payload.characteristicUuid,
          })
          if (!res.ok) {
            throw res.error ?? { name: 'NetworkError', message: 'Failed to discover characteristics.' }
          }
          const chars = (res.data?.characteristics ?? []).map((c) => ({
            uuid: normalizeCoreBluetoothUUID(c.uuid),
            properties: c.properties,
          }))
          this.sendRpcOk(session.portId, rpcId, chars)
          return
        }

        case 'readCharacteristic': {
          const perm = this.assertAuthorizedDevice(origin, payload.deviceId)
          this.assertAuthorizedService(perm, payload.serviceUuid)
          const res = await this.messenger.send<{ valueBase64: string }>({
            action: 'readCharacteristic',
            deviceId: payload.deviceId,
            serviceUuid: payload.serviceUuid,
            characteristicUuid: payload.characteristicUuid,
          })
          if (!res.ok || !res.data) {
            throw res.error ?? { name: 'NetworkError', message: 'Failed to read characteristic.' }
          }
          this.sendRpcOk(session.portId, rpcId, { valueBase64: res.data.valueBase64 ?? '' })
          return
        }

        case 'writeCharacteristic': {
          const perm = this.assertAuthorizedDevice(origin, payload.deviceId)
          this.assertAuthorizedService(perm, payload.serviceUuid)
          const withResponse = payload.mode !== 'withoutResponse'
          const res = await this.messenger.send({
            action: 'writeCharacteristic',
            deviceId: payload.deviceId,
            serviceUuid: payload.serviceUuid,
            characteristicUuid: payload.characteristicUuid,
            valueBase64: payload.valueBase64,
            withResponse,
          })
          if (!res.ok) {
            throw res.error ?? { name: 'NetworkError', message: 'Failed to write characteristic.' }
          }
          this.sendRpcOk(session.portId, rpcId, null)
          return
        }

        case 'setNotifications': {
          const perm = this.assertAuthorizedDevice(origin, payload.deviceId)
          this.assertAuthorizedService(perm, payload.serviceUuid)
          const key = `${normalizeCoreBluetoothUUID(payload.serviceUuid)}|${normalizeCoreBluetoothUUID(payload.characteristicUuid)}`
          let shouldCallNative = true
          if (!payload.enabled) {
            for (const other of this.tabSessions.values()) {
              if (other.portId !== session.portId && other.subscriptions.get(payload.deviceId)?.has(key)) {
                shouldCallNative = false
                break
              }
            }
          }
          if (shouldCallNative) {
            const res = await this.messenger.send({
              action: 'setNotifications',
              deviceId: payload.deviceId,
              serviceUuid: payload.serviceUuid,
              characteristicUuid: payload.characteristicUuid,
              enabled: payload.enabled,
            })
            if (!res.ok) {
              throw res.error ?? { name: 'NetworkError', message: 'Failed to change notifications.' }
            }
          }
          let subSet = session.subscriptions.get(payload.deviceId)
          if (payload.enabled) {
            if (!subSet) {
              subSet = new Set()
              session.subscriptions.set(payload.deviceId, subSet)
            }
            subSet.add(key)
          } else {
            subSet?.delete(key)
          }
          this.sendRpcOk(session.portId, rpcId, null)
          return
        }

        case 'getDescriptors': {
          const perm = this.assertAuthorizedDevice(origin, payload.deviceId)
          this.assertAuthorizedService(perm, payload.serviceUuid)
          const res = await this.messenger.send<{ descriptors?: GattDescriptorInfo[] }>({
            action: 'getDescriptors',
            deviceId: payload.deviceId,
            serviceUuid: payload.serviceUuid,
            characteristicUuid: payload.characteristicUuid,
            descriptorUuid: payload.descriptorUuid,
          })
          if (!res.ok) {
            throw res.error ?? { name: 'NetworkError', message: 'Failed to discover descriptors.' }
          }
          const descriptors = (res.data?.descriptors ?? []).map((d) => ({
            uuid: normalizeCoreBluetoothUUID(d.uuid),
          }))
          this.sendRpcOk(session.portId, rpcId, descriptors)
          return
        }

        case 'readDescriptor': {
          const perm = this.assertAuthorizedDevice(origin, payload.deviceId)
          this.assertAuthorizedService(perm, payload.serviceUuid)
          const res = await this.messenger.send<{ valueBase64: string }>({
            action: 'readDescriptor',
            deviceId: payload.deviceId,
            serviceUuid: payload.serviceUuid,
            characteristicUuid: payload.characteristicUuid,
            descriptorUuid: payload.descriptorUuid,
          })
          if (!res.ok || !res.data) {
            throw res.error ?? { name: 'NetworkError', message: 'Failed to read descriptor.' }
          }
          this.sendRpcOk(session.portId, rpcId, { valueBase64: res.data.valueBase64 ?? '' })
          return
        }

        case 'writeDescriptor': {
          const perm = this.assertAuthorizedDevice(origin, payload.deviceId)
          this.assertAuthorizedService(perm, payload.serviceUuid)
          const res = await this.messenger.send({
            action: 'writeDescriptor',
            deviceId: payload.deviceId,
            serviceUuid: payload.serviceUuid,
            characteristicUuid: payload.characteristicUuid,
            descriptorUuid: payload.descriptorUuid,
            valueBase64: payload.valueBase64,
          })
          if (!res.ok) {
            throw res.error ?? { name: 'NetworkError', message: 'Failed to write descriptor.' }
          }
          this.sendRpcOk(session.portId, rpcId, null)
          return
        }

        case 'requestDevice':
          return
      }
    } catch (err) {
      const serialized: SerializedError =
        err && typeof err === 'object' && 'name' in err && 'message' in err
          ? (err as SerializedError)
          : {
              name: 'NetworkError',
              message: err instanceof Error ? err.message : String(err),
            }
      this.sendRpcErr(session.portId, rpcId, serialized)
    }
  }

  private async forgetAuthorizedDevice(origin: string, deviceId: string): Promise<void> {
    await this.ensurePermissionsLoaded()
    const originMap = this.originPermissions.get(origin)
    if (originMap) {
      originMap.delete(deviceId)
      if (originMap.size === 0) {
        this.originPermissions.delete(origin)
      }
      await this.persistPermissions()
    }
    const owner = this.activeConnections.get(deviceId)
    if (owner && owner.origin === origin) {
      await this.disconnectDeviceById(deviceId)
    } else {
      this.broadcastStatus()
    }
  }

  private async disconnectDeviceById(deviceId: string): Promise<void> {
    const owner = this.activeConnections.get(deviceId)
    this.activeConnections.delete(deviceId)
    await this.messenger.send({ action: 'disconnect', deviceId })
    if (owner) {
      for (const tabPortId of owner.tabPortIds) {
        const session = this.tabSessions.get(tabPortId)
        if (session) {
          session.connectedDevices.delete(deviceId)
          session.subscriptions.delete(deviceId)
          this.pushToTab(session.portId, { event: 'gattserverdisconnected', deviceId })
        }
      }
    }
    this.syncPumpLifecycle()
    this.broadcastStatus()
  }

  private ingestDiscoveredPeripheral(raw: DiscoveredPeripheral): void {
    const chooser = this.pendingChooser
    if (!chooser) return

    const normalized: DiscoveredPeripheral = {
      ...raw,
      serviceUuids: (raw.serviceUuids ?? []).map(normalizeCoreBluetoothUUID),
      lastSeenAt: Date.now(),
    }

    // Merge previously observed advertisement fields (e.g. scan response vs adv packet)
    const prev = chooser.observedDevices.get(normalized.id)
    const merged: DiscoveredPeripheral = prev
      ? {
          ...prev,
          ...normalized,
          name: normalized.name || prev.name,
          localName: normalized.localName || prev.localName,
          serviceUuids: Array.from(new Set([...prev.serviceUuids, ...normalized.serviceUuids])),
          manufacturerData: normalized.manufacturerData ?? prev.manufacturerData,
          serviceData: { ...prev.serviceData, ...normalized.serviceData },
          connectedToSystem: normalized.connectedToSystem ?? prev.connectedToSystem,
        }
      : normalized

    chooser.observedDevices.set(merged.id, merged)

    if (matchesPeripheral(merged, chooser.options)) {
      chooser.devices.set(merged.id, merged)
    }
  }

  private pushToTab(portId: string, payload: PushEventPayload): void {
    this.host.postToTab(portId, { type: 'event', payload })
  }

  private handleNativeEvents(events: NativeEvent[]): void {
    let statusChanged = false

    for (const ev of events) {
      if (ev.type === 'adapterStateChanged') {
        if (this.adapterState !== ev.state) {
          this.adapterState = ev.state
          statusChanged = true
          const available = ev.state === 'poweredOn'
          for (const portId of this.tabSessions.keys()) {
            this.pushToTab(portId, { event: 'availabilitychanged', value: available })
          }
        }
      } else if (ev.type === 'deviceDiscovered') {
        if (this.pendingChooser) {
          this.ingestDiscoveredPeripheral(ev.device)
          statusChanged = true
        }
      } else if (ev.type === 'deviceDisconnected') {
        const owner = this.activeConnections.get(ev.deviceId)
        this.activeConnections.delete(ev.deviceId)
        statusChanged = true
        if (owner) {
          for (const tabPortId of owner.tabPortIds) {
            const session = this.tabSessions.get(tabPortId)
            if (session) {
              session.connectedDevices.delete(ev.deviceId)
              session.subscriptions.delete(ev.deviceId)
              this.pushToTab(session.portId, {
                event: 'gattserverdisconnected',
                deviceId: ev.deviceId,
              })
            }
          }
        }
      } else if (ev.type === 'characteristicValueChanged') {
        const serviceUuid = normalizeCoreBluetoothUUID(ev.serviceUuid)
        const characteristicUuid = normalizeCoreBluetoothUUID(ev.characteristicUuid)
        const key = `${serviceUuid}|${characteristicUuid}`
        for (const session of this.tabSessions.values()) {
          const subs = session.subscriptions.get(ev.deviceId)
          if (subs?.has(key)) {
            this.pushToTab(session.portId, {
              event: 'characteristicvaluechanged',
              deviceId: ev.deviceId,
              serviceUuid,
              characteristicUuid,
              valueBase64: ev.valueBase64,
            })
          }
        }
      }
    }

    if (statusChanged) {
      this.syncPumpLifecycle()
      this.broadcastStatus()
    }
  }
}
