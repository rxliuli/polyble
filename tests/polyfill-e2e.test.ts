import { describe, expect, it } from 'vitest'
import {
  BackgroundController,
  type PermissionStore,
  type PersistedPermissionsMap,
} from '@/lib/background-controller'
import { NativeEventPump, type NativeMessenger } from '@/lib/native-bridge'
import { installWebBluetoothPolyfill, type PolyBLETransport } from '@/lib/polyfill'
import {
  base64ToUint8Array,
  bytesToBase64,
  createDOMException,
  type BgToPopupPortMessage,
  type BgToTabPortMessage,
  type NativeEvent,
  type NativeRequest,
  type NativeResponse,
  type PushEventPayload,
  type RpcRequestPayload,
} from '@/lib/protocol'

const EDIFIER_SERVICE = '48093801-1a48-11e9-ab14-d663bd873d93'
const EDIFIER_RX_CHAR = '48090001-1a48-11e9-ab14-d663bd873d93'
const EDIFIER_TX_CHAR = '48090002-1a48-11e9-ab14-d663bd873d93'
const SECRET_SERVICE = '0000180a-0000-1000-8000-00805f9b34fb'
const CCCD_UUID = '00002902-0000-1000-8000-00805f9b34fb'

type NativeEventInput = NativeEvent extends infer U
  ? U extends NativeEvent
    ? Omit<U, 'seq'>
    : never
  : never

class MockCoreBluetoothMessenger implements NativeMessenger {
  readonly calls: NativeRequest[] = []
  readonly bootId = 'mock-boot-1'
  private seq = 0
  private events: NativeEvent[] = []
  private pollWaiter: ((res: NativeResponse) => void) | null = null
  private readCounter = 0

  pushEvent(event: NativeEventInput): void {
    const full = { ...event, seq: ++this.seq } as NativeEvent
    this.events.push(full)
    if (this.pollWaiter) {
      const resolve = this.pollWaiter
      this.pollWaiter = null
      resolve({ ok: true, data: { events: [full], lastSeq: this.seq, bootId: this.bootId } })
    }
  }

  async send<T = Record<string, unknown>>(request: NativeRequest): Promise<NativeResponse<T>> {
    this.calls.push(request)
    switch (request.action) {
      case 'getAvailability':
        return { ok: true, data: { available: true, state: 'poweredOn' } as T }

      case 'startScan':
        // Simulate discovering an Edifier headset shortly after scan starts
        queueMicrotask(() => {
          this.pushEvent({
            type: 'deviceDiscovered',
            device: {
              id: 'dev-edifier-1',
              name: 'EDIFIER W820NB',
              rssi: -48,
              serviceUuids: ['3800'],
            },
          })
          this.pushEvent({
            type: 'deviceDiscovered',
            device: {
              id: 'dev-other-2',
              name: 'Random Sensor',
              rssi: -70,
              serviceUuids: ['180D'],
            },
          })
        })
        return {
          ok: true,
          data: {
            state: 'poweredOn',
            connectedPeripherals: [],
            lastSeq: this.seq,
            bootId: this.bootId,
          } as T,
        }

      case 'connect':
        this.events = this.events.filter(
          (e) => !(e.type === 'deviceDisconnected' && e.deviceId === request.deviceId),
        )
        return {
          ok: true,
          data: { connected: true, lastSeq: this.seq, bootId: this.bootId } as T,
        }

      case 'stopScan':
      case 'disconnect':
      case 'writeCharacteristic':
      case 'setNotifications':
      case 'writeDescriptor':
        return { ok: true, data: {} as T }

      case 'getPrimaryServices':
        return {
          ok: true,
          data: {
            services: [
              { uuid: EDIFIER_SERVICE.toUpperCase(), isPrimary: true },
              { uuid: '180A', isPrimary: true },
            ],
          } as T,
        }

      case 'getCharacteristics':
        return {
          ok: true,
          data: {
            characteristics: [
              {
                uuid: EDIFIER_RX_CHAR,
                properties: {
                  broadcast: false,
                  read: true,
                  writeWithoutResponse: false,
                  write: false,
                  notify: true,
                  indicate: false,
                  authenticatedSignedWrites: false,
                  reliableWrite: false,
                  writableAuxiliaries: false,
                },
              },
              {
                uuid: EDIFIER_TX_CHAR,
                properties: {
                  broadcast: false,
                  read: false,
                  writeWithoutResponse: true,
                  write: true,
                  notify: false,
                  indicate: false,
                  authenticatedSignedWrites: false,
                  reliableWrite: false,
                  writableAuxiliaries: false,
                },
              },
            ],
          } as T,
        }

      case 'readCharacteristic':
        this.readCounter += 1
        return {
          ok: true,
          data: { valueBase64: bytesToBase64(new Uint8Array([0xbb, this.readCounter])) } as T,
        }

      case 'getDescriptors':
        return {
          ok: true,
          data: { descriptors: [{ uuid: '2902' }] } as T,
        }

      case 'readDescriptor':
        return {
          ok: true,
          data: { valueBase64: bytesToBase64(new Uint8Array([0x01, 0x00])) } as T,
        }

      case 'pollEvents': {
        const isStaleCursor =
          request.sinceSeq < 0 ||
          (request.bootId && request.bootId !== this.bootId) ||
          request.sinceSeq > this.seq
        const effectiveSince = isStaleCursor ? this.seq : request.sinceSeq
        const pending = this.events.filter((e) => e.seq > effectiveSince)
        if (pending.length > 0) {
          return {
            ok: true,
            data: { events: pending, lastSeq: this.seq, bootId: this.bootId } as T,
          }
        }
        return new Promise<NativeResponse<T>>((resolve) => {
          const timer = setTimeout(() => {
            if (this.pollWaiter) {
              this.pollWaiter = null
              resolve({
                ok: true,
                data: { events: [], lastSeq: this.seq, bootId: this.bootId } as T,
              })
            }
          }, Math.min(request.timeoutMs, 100))
          this.pollWaiter = (res) => {
            clearTimeout(timer)
            resolve(res as NativeResponse<T>)
          }
        })
      }

      default:
        return { ok: false, error: { name: 'NotSupportedError', message: 'Unknown action' } }
    }
  }
}

function createHarness(options: {
  popupSucceeds: boolean
  permissionStore?: PermissionStore
}) {
  const messenger = new MockCoreBluetoothMessenger()
  const tabMessages: BgToTabPortMessage[] = []
  const popupMessages: BgToPopupPortMessage[] = []
  const rpcResolvers = new Map<
    string,
    { resolve: (v: unknown) => void; reject: (e: unknown) => void }
  >()
  const eventListeners = new Set<(ev: PushEventPayload) => void>()

  const controller = new BackgroundController(messenger, {
    permissionStore: options.permissionStore,
    popupFallbackDelayMs: 30,
    pollTimeoutMs: 60,
    openPopup: async () => {
      if (!options.popupSucceeds) {
        throw new Error('User gesture required')
      }
      queueMicrotask(() => {
        controller.registerPopupPort('popup-1')
      })
    },
    postToTab: (_portId, msg) => {
      tabMessages.push(msg)
      if (msg.type === 'rpc:response') {
        const entry = rpcResolvers.get(msg.id)
        if (!entry) return
        rpcResolvers.delete(msg.id)
        if (msg.ok) {
          entry.resolve(msg.result)
        } else {
          entry.reject(createDOMException(msg.error.name, msg.error.message))
        }
      } else if (msg.type === 'event') {
        for (const fn of eventListeners) fn(msg.payload)
      }
    },
    postToPopup: (_portId, msg) => {
      popupMessages.push(msg)
    },
  })

  controller.registerTabPort('tab-1', 1, 'Edifier Connect')

  let seq = 0
  const transport: PolyBLETransport = {
    request<T = unknown>(payload: RpcRequestPayload): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        const id = `rpc-${++seq}`
        rpcResolvers.set(id, { resolve: resolve as (v: unknown) => void, reject })
        controller.handleTabMessage('tab-1', {
          type: 'rpc',
          id,
          origin: 'https://edifier.example',
          payload,
        })
      })
    },
    onEvent(listener) {
      eventListeners.add(listener)
      return () => eventListeners.delete(listener)
    },
  }

  return { messenger, controller, transport, tabMessages, popupMessages }
}

describe('PolyBLE end-to-end Web Bluetooth flow', () => {
  it('completes requestDevice via popup, GATT connect, notify, write, read, descriptor, and disconnect', async () => {
    const { messenger, controller, transport, popupMessages } = createHarness({
      popupSucceeds: true,
    })

    const fakeWin = { navigator: {} } as unknown as Window & typeof globalThis
    const installed = installWebBluetoothPolyfill(fakeWin, transport)
    expect(installed).not.toBeNull()
    const bt = installed!.bluetooth

    expect(await bt.getAvailability()).toBe(true)

    // Start requestDevice matching Edifier headset
    const devicePromise = bt.requestDevice({
      filters: [{ namePrefix: 'EDIFIER' }, { services: [0x3800] }],
      optionalServices: [EDIFIER_SERVICE],
    })

    // Wait until popup receives the discovered Edifier device (and NOT Random Sensor)
    await new Promise((r) => setTimeout(r, 40))
    const latestPopup = popupMessages.at(-1)
    expect(latestPopup?.status.pendingChooser?.devices).toHaveLength(1)
    expect(latestPopup?.status.pendingChooser?.devices[0].id).toBe('dev-edifier-1')

    // User selects device in popup
    controller.handlePopupMessage('popup-1', {
      type: 'chooser:select',
      requestId: latestPopup!.status.pendingChooser!.requestId,
      deviceId: 'dev-edifier-1',
    })

    const device = await devicePromise
    expect(device.id).toBe('dev-edifier-1')
    expect(device.name).toBe('EDIFIER W820NB')
    expect(device.gatt.connected).toBe(false)

    // getDevices() returns authorized device
    const known = await bt.getDevices()
    expect(known).toHaveLength(1)
    expect(known[0]).toBe(device)

    // Connect GATT
    const server = await device.gatt.connect()
    expect(server.connected).toBe(true)

    // getPrimaryServices() only exposes allowed services (filters + optionalServices)
    const services = await server.getPrimaryServices()
    expect(services.map((s) => s.uuid)).toEqual([EDIFIER_SERVICE])

    // Attempting to access an unrequested service throws SecurityError
    await expect(server.getPrimaryService(SECRET_SERVICE)).rejects.toMatchObject({
      name: 'SecurityError',
    })

    // Discover characteristics
    const chars = await services[0].getCharacteristics()
    const rx = chars.find((c) => c.uuid === EDIFIER_RX_CHAR)!
    const tx = chars.find((c) => c.uuid === EDIFIER_TX_CHAR)!
    expect(rx.properties.notify).toBe(true)
    expect(tx.properties.write).toBe(true)
    expect(tx.properties.writeWithoutResponse).toBe(true)

    // Start notifications and receive pushed native packet
    const receivedFrames: Uint8Array[] = []
    rx.addEventListener('characteristicvaluechanged', (ev) => {
      const target = ev.target as typeof rx
      const view = target.value!
      receivedFrames.push(new Uint8Array(view.buffer, view.byteOffset, view.byteLength))
    })
    await rx.startNotifications()

    messenger.pushEvent({
      type: 'characteristicValueChanged',
      deviceId: 'dev-edifier-1',
      serviceUuid: EDIFIER_SERVICE.toUpperCase(),
      characteristicUuid: EDIFIER_RX_CHAR.toUpperCase(),
      valueBase64: bytesToBase64(new Uint8Array([0xaa, 0xec, 0x01, 0x55])),
    })
    await new Promise((r) => setTimeout(r, 40))

    expect(receivedFrames).toHaveLength(1)
    expect(Array.from(receivedFrames[0])).toEqual([0xaa, 0xec, 0x01, 0x55])

    // Read characteristic updates `.value` and fires characteristicvaluechanged once
    const readView = await rx.readValue()
    expect(Array.from(new Uint8Array(readView.buffer))).toEqual([0xbb, 1])
    expect(receivedFrames).toHaveLength(2)

    // Write both withResponse and withoutResponse
    await tx.writeValueWithResponse(new Uint8Array([0xaa, 0x01]))
    await tx.writeValueWithoutResponse(new Uint8Array([0xaa, 0x02]))
    const writeCalls = messenger.calls.filter((c) => c.action === 'writeCharacteristic')
    expect(writeCalls).toHaveLength(2)
    expect(writeCalls[0]).toMatchObject({ withResponse: true })
    expect(writeCalls[1]).toMatchObject({ withResponse: false })
    expect(
      Array.from(
        base64ToUint8Array((writeCalls[0] as Extract<NativeRequest, { action: 'writeCharacteristic' }>).valueBase64),
      ),
    ).toEqual([0xaa, 0x01])

    // Descriptors
    const cccd = await rx.getDescriptor('gatt.client_characteristic_configuration')
    expect(cccd.uuid).toBe(CCCD_UUID)
    const cccdVal = await cccd.readValue()
    expect(cccdVal.getUint16(0, true)).toBe(1)
    await cccd.writeValue(new Uint8Array([0x02, 0x00]))

    // Native disconnect fires gattserverdisconnected and clears connected flag
    let disconnectedCount = 0
    device.ongattserverdisconnected = () => {
      disconnectedCount += 1
    }
    messenger.pushEvent({ type: 'deviceDisconnected', deviceId: 'dev-edifier-1' })
    await new Promise((r) => setTimeout(r, 40))

    expect(device.gatt.connected).toBe(false)
    expect(disconnectedCount).toBe(1)

    installed!.uninstall()
  })

  it('falls back to in-page chooser when openPopup fails and rejects with NotFoundError on cancel', async () => {
    const { controller, transport, tabMessages } = createHarness({ popupSucceeds: false })
    const fakeWin = { navigator: {} } as unknown as Window & typeof globalThis
    const installed = installWebBluetoothPolyfill(fakeWin, transport)!

    const reqPromise = installed.bluetooth.requestDevice({ acceptAllDevices: true })
    await new Promise((r) => setTimeout(r, 40))

    const openMsg = tabMessages.find((m) => m.type === 'fallback-chooser:open')
    expect(openMsg).toBeDefined()

    if (openMsg && openMsg.type === 'fallback-chooser:open') {
      controller.handleTabMessage('tab-1', {
        type: 'chooser:cancel',
        requestId: openMsg.chooser.requestId,
      })
    }

    await expect(reqPromise).rejects.toMatchObject({ name: 'NotFoundError' })
    installed.uninstall()
  })

  it('rejects pending requestDevice with NotFoundError when Safari popup is dismissed', async () => {
    const { controller, transport } = createHarness({ popupSucceeds: true })
    const fakeWin = { navigator: {} } as unknown as Window & typeof globalThis
    const installed = installWebBluetoothPolyfill(fakeWin, transport)!

    const reqPromise = installed.bluetooth.requestDevice({ acceptAllDevices: true })
    await new Promise((r) => setTimeout(r, 30))

    // User swipes down iOS bottom sheet -> popup port disconnects
    controller.unregisterPopupPort('popup-1')

    await expect(reqPromise).rejects.toMatchObject({ name: 'NotFoundError' })
    installed.uninstall()
  })

  it('disconnects active peripheral when tab port closes', async () => {
    const { messenger, controller, transport, popupMessages } = createHarness({
      popupSucceeds: true,
    })
    const fakeWin = { navigator: {} } as unknown as Window & typeof globalThis
    const installed = installWebBluetoothPolyfill(fakeWin, transport)!

    const devicePromise = installed.bluetooth.requestDevice({ acceptAllDevices: true })
    await new Promise((r) => setTimeout(r, 40))
    const reqId = popupMessages.at(-1)!.status.pendingChooser!.requestId
    controller.handlePopupMessage('popup-1', {
      type: 'chooser:select',
      requestId: reqId,
      deviceId: 'dev-edifier-1',
    })

    const device = await devicePromise
    await device.gatt.connect()

    controller.unregisterTabPort('tab-1')
    expect(messenger.calls.some((c) => c.action === 'disconnect' && c.deviceId === 'dev-edifier-1')).toBe(
      true,
    )
    installed.uninstall()
  })

  it('persists authorized devices across BackgroundController restarts for getDevices() and forget()', async () => {
    let persisted: PersistedPermissionsMap = {}
    const store: PermissionStore = {
      load: async () => structuredClone(persisted),
      save: async (data) => {
        persisted = structuredClone(data)
      },
    }

    // Session 1: authorize device once via requestDevice()
    const first = createHarness({ popupSucceeds: true, permissionStore: store })
    const win1 = { navigator: {} } as unknown as Window & typeof globalThis
    const inst1 = installWebBluetoothPolyfill(win1, first.transport)!

    const reqPromise = inst1.bluetooth.requestDevice({
      filters: [{ namePrefix: 'EDIFIER' }],
      optionalServices: [EDIFIER_SERVICE],
    })
    await new Promise((r) => setTimeout(r, 40))
    const reqId = first.popupMessages.at(-1)!.status.pendingChooser!.requestId
    first.controller.handlePopupMessage('popup-1', {
      type: 'chooser:select',
      requestId: reqId,
      deviceId: 'dev-edifier-1',
    })
    await reqPromise
    inst1.uninstall()

    // Session 2: brand new BackgroundController (simulates Safari restart / page reload)
    const second = createHarness({ popupSucceeds: true, permissionStore: store })
    const win2 = { navigator: {} } as unknown as Window & typeof globalThis
    const inst2 = installWebBluetoothPolyfill(win2, second.transport)!

    const remembered = await inst2.bluetooth.getDevices()
    expect(remembered).toHaveLength(1)
    expect(remembered[0].id).toBe('dev-edifier-1')
    expect(remembered[0].name).toBe('EDIFIER W820NB')

    // Reconnect and access allowed service directly without calling requestDevice()
    const server = await remembered[0].gatt.connect()
    const services = await server.getPrimaryServices()
    expect(services.map((s) => s.uuid)).toEqual([EDIFIER_SERVICE])

    // Forget removes device from persisted storage
    await remembered[0].forget()
    expect(await inst2.bluetooth.getDevices()).toEqual([])
    expect(persisted).toEqual({})

    inst2.uninstall()
  })

  it('does not replay stale deviceDisconnected events when a fresh background controller connects', async () => {
    const persisted: PersistedPermissionsMap = {
      'https://edifier.example': [
        {
          deviceId: 'dev-edifier-1',
          name: 'EDIFIER W820NB',
          allowedServices: [EDIFIER_SERVICE],
          grantedAt: Date.now(),
        },
      ],
    }
    const store: PermissionStore = {
      load: async () => structuredClone(persisted),
      save: async () => undefined,
    }

    const { messenger, transport } = createHarness({
      popupSucceeds: true,
      permissionStore: store,
    })

    // Simulate historical disconnect events left in the native process before this background woke up
    messenger.pushEvent({ type: 'deviceDisconnected', deviceId: 'dev-edifier-1' })
    messenger.pushEvent({ type: 'deviceDisconnected', deviceId: 'dev-other-old' })

    const fakeWin = { navigator: {} } as unknown as Window & typeof globalThis
    const inst = installWebBluetoothPolyfill(fakeWin, transport)!

    const [device] = await inst.bluetooth.getDevices()
    let disconnected = 0
    device.addEventListener('gattserverdisconnected', () => {
      disconnected += 1
    })

    const server = await device.gatt.connect()
    await new Promise((r) => setTimeout(r, 50))

    expect(server.connected).toBe(true)
    expect(disconnected).toBe(0)

    inst.uninstall()
  })

  it('keeps shared device connected and notifications active across tabs until the last tab disconnects', async () => {
    const messenger = new MockCoreBluetoothMessenger()
    const tabResolvers = new Map<
      string,
      Map<string, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>
    >()
    const tabEventListeners = new Map<string, Set<(ev: PushEventPayload) => void>>()

    const controller = new BackgroundController(messenger, {
      permissionStore: {
        load: async () => ({
          'https://edifier.example': [
            {
              deviceId: 'dev-edifier-1',
              name: 'EDIFIER W820NB',
              allowedServices: [EDIFIER_SERVICE],
              grantedAt: Date.now(),
            },
          ],
        }),
        save: async () => undefined,
      },
      popupFallbackDelayMs: 30,
      pollTimeoutMs: 60,
      openPopup: async () => undefined,
      postToTab: (portId, msg) => {
        if (msg.type === 'rpc:response') {
          const map = tabResolvers.get(portId)
          const entry = map?.get(msg.id)
          if (!entry) return
          map!.delete(msg.id)
          if (msg.ok) entry.resolve(msg.result)
          else entry.reject(createDOMException(msg.error.name, msg.error.message))
        } else if (msg.type === 'event') {
          for (const fn of tabEventListeners.get(portId) ?? []) fn(msg.payload)
        }
      },
      postToPopup: () => undefined,
    })

    const attachTab = (portId: string, tabId: number) => {
      controller.registerTabPort(portId, tabId, `Tab ${tabId}`)
      const resolvers = new Map<
        string,
        { resolve: (v: unknown) => void; reject: (e: unknown) => void }
      >()
      const listeners = new Set<(ev: PushEventPayload) => void>()
      tabResolvers.set(portId, resolvers)
      tabEventListeners.set(portId, listeners)
      let seq = 0
      const transport: PolyBLETransport = {
        request<T = unknown>(payload: RpcRequestPayload): Promise<T> {
          return new Promise<T>((resolve, reject) => {
            const id = `${portId}-${++seq}`
            resolvers.set(id, { resolve: resolve as (v: unknown) => void, reject })
            controller.handleTabMessage(portId, {
              type: 'rpc',
              id,
              origin: 'https://edifier.example',
              payload,
            })
          })
        },
        onEvent(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
      }
      const win = { navigator: {} } as unknown as Window & typeof globalThis
      return installWebBluetoothPolyfill(win, transport)!
    }

    const tab1 = attachTab('tab-1', 1)
    const tab2 = attachTab('tab-2', 2)

    const [d1] = await tab1.bluetooth.getDevices()
    const [d2] = await tab2.bluetooth.getDevices()
    const s1 = await d1.gatt.connect()
    const s2 = await d2.gatt.connect()

    const rx1 = await (await s1.getPrimaryService(EDIFIER_SERVICE)).getCharacteristic(EDIFIER_RX_CHAR)
    const rx2 = await (await s2.getPrimaryService(EDIFIER_SERVICE)).getCharacteristic(EDIFIER_RX_CHAR)

    const tab2Frames: number[][] = []
    rx2.addEventListener('characteristicvaluechanged', () => {
      const v = rx2.value!
      tab2Frames.push(Array.from(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)))
    })
    await rx1.startNotifications()
    await rx2.startNotifications()

    // Tab 1 stops notifications and disconnects — native connection & notifications must stay alive for Tab 2
    await rx1.stopNotifications()
    s1.disconnect()
    controller.unregisterTabPort('tab-1')
    await new Promise((r) => setTimeout(r, 20))

    expect(messenger.calls.some((c) => c.action === 'disconnect')).toBe(false)
    expect(
      messenger.calls.some((c) => c.action === 'setNotifications' && c.enabled === false),
    ).toBe(false)
    expect(s2.connected).toBe(true)

    // Tab 2 still receives incoming notifications from the headset
    messenger.pushEvent({
      type: 'characteristicValueChanged',
      deviceId: 'dev-edifier-1',
      serviceUuid: EDIFIER_SERVICE,
      characteristicUuid: EDIFIER_RX_CHAR,
      valueBase64: bytesToBase64(new Uint8Array([0xbb, 0x03, 0xcc, 0x02, 0x06])),
    })
    await new Promise((r) => setTimeout(r, 40))
    expect(tab2Frames).toEqual([[0xbb, 0x03, 0xcc, 0x02, 0x06]])

    // Once Tab 2 stops notifications and closes, native side cleanly disables notifications & disconnects
    await rx2.stopNotifications()
    controller.unregisterTabPort('tab-2')
    expect(
      messenger.calls.some((c) => c.action === 'setNotifications' && c.enabled === false),
    ).toBe(true)
    expect(messenger.calls.some((c) => c.action === 'disconnect')).toBe(true)

    tab1.uninstall()
    tab2.uninstall()
  })

  it('restarts NativeEventPump cleanly when stop() and start() race around an in-flight poll', async () => {
    let resolveFirstPoll: ((res: NativeResponse) => void) | null = null
    let pollCount = 0
    const received: NativeEvent[] = []

    const messenger: NativeMessenger = {
      async send<T = Record<string, unknown>>(req: NativeRequest): Promise<NativeResponse<T>> {
        if (req.action !== 'pollEvents') {
          return { ok: true, data: {} as T }
        }
        pollCount += 1
        if (pollCount === 1) {
          return new Promise<NativeResponse<T>>((resolve) => {
            resolveFirstPoll = resolve as (res: NativeResponse) => void
          })
        }
        if (pollCount === 2) {
          return {
            ok: true,
            data: {
              events: [{ type: 'adapterStateChanged', state: 'poweredOn', seq: 1 }],
              lastSeq: 1,
              bootId: 'boot-race',
            } as T,
          }
        }
        return new Promise(() => undefined)
      },
    }

    const pump = new NativeEventPump(
      messenger,
      {
        onEvents: (events) => received.push(...events),
      },
      100,
    )

    pump.start()
    expect(pollCount).toBe(1)

    // Stop pump, resolve the in-flight poll, and immediately start again before .finally clears loopPromise
    pump.stop()
    resolveFirstPoll!({ ok: true, data: { events: [], lastSeq: 0, bootId: 'boot-race' } })
    await Promise.resolve()
    pump.start()

    await new Promise((r) => setTimeout(r, 30))
    expect(pollCount).toBeGreaterThanOrEqual(2)
    expect(received).toHaveLength(1)
    pump.stop()
  })
})
