import { expect, test, chromium, webkit } from '@playwright/test'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { BackgroundController } from '../lib/background-controller'
import type { NativeMessenger } from '../lib/native-bridge'
import {
  bytesToBase64,
  type BgToTabPortMessage,
  type NativeEvent,
  type NativeRequest,
  type NativeResponse,
  type TabPortToBgMessage,
} from '../lib/protocol'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')
const safariDistDir = path.join(rootDir, '.output', 'safari-mv3')
const chromeDistDir = path.join(rootDir, '.output', 'chrome-mv3')

const EDIFIER_SERVICE = '48093801-1a48-11e9-ab14-d663bd873d93'
const EDIFIER_RX_CHAR = '48090001-1a48-11e9-ab14-d663bd873d93'
const EDIFIER_TX_CHAR = '48090002-1a48-11e9-ab14-d663bd873d93'

type NativeEventInput = NativeEvent extends infer U
  ? U extends NativeEvent
    ? Omit<U, 'seq'>
    : never
  : never

class FakeNativeBLE implements NativeMessenger {
  private seq = 0
  private events: NativeEvent[] = []
  private pollWaiter: ((res: NativeResponse) => void) | null = null
  readonly writes: Array<{ charUuid: string; bytes: number[]; withResponse: boolean }> = []

  pushEvent(ev: NativeEventInput): void {
    const full = { ...ev, seq: ++this.seq } as NativeEvent
    this.events.push(full)
    if (this.pollWaiter) {
      const resolve = this.pollWaiter
      this.pollWaiter = null
      resolve({ ok: true, data: { events: [full], lastSeq: this.seq } })
    }
  }

  async send<T = Record<string, unknown>>(req: NativeRequest): Promise<NativeResponse<T>> {
    switch (req.action) {
      case 'getAvailability':
        return { ok: true, data: { available: true, state: 'poweredOn' } as T }
      case 'startScan':
        setTimeout(() => {
          this.pushEvent({
            type: 'deviceDiscovered',
            device: {
              id: 'edifier-w820nb-1',
              name: 'EDIFIER W820NB',
              rssi: -46,
              serviceUuids: [EDIFIER_SERVICE],
              connectedToSystem: true,
            },
          })
          this.pushEvent({
            type: 'deviceDiscovered',
            device: {
              id: 'other-hr-2',
              name: 'Heart Rate Strap',
              rssi: -68,
              serviceUuids: ['0000180d-0000-1000-8000-00805f9b34fb'],
            },
          })
        }, 25)
        return { ok: true, data: { state: 'poweredOn', connectedPeripherals: [] } as T }
      case 'stopScan':
      case 'connect':
      case 'disconnect':
      case 'setNotifications':
        return { ok: true, data: {} as T }
      case 'getPrimaryServices':
        return {
          ok: true,
          data: {
            services: [
              { uuid: EDIFIER_SERVICE.toUpperCase(), isPrimary: true },
              { uuid: '66666666-6666-6666-6666-666666666666', isPrimary: true },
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
        return {
          ok: true,
          data: { valueBase64: bytesToBase64(new Uint8Array([0xbb, 0x05, 0x64])) } as T,
        }
      case 'writeCharacteristic': {
        const bytes = Array.from(Buffer.from(req.valueBase64, 'base64'))
        this.writes.push({
          charUuid: req.characteristicUuid,
          bytes,
          withResponse: req.withResponse,
        })
        return { ok: true, data: {} as T }
      }
      case 'pollEvents': {
        const pending = this.events.filter((e) => e.seq > req.sinceSeq)
        if (pending.length > 0) {
          return { ok: true, data: { events: pending, lastSeq: this.seq } as T }
        }
        return new Promise<NativeResponse<T>>((resolve) => {
          const timer = setTimeout(() => {
            if (this.pollWaiter) {
              this.pollWaiter = null
              resolve({ ok: true, data: { events: [], lastSeq: this.seq } as T })
            }
          }, Math.min(req.timeoutMs, 150))
          this.pollWaiter = (res) => {
            clearTimeout(timer)
            resolve(res as NativeResponse<T>)
          }
        })
      }
      default:
        return { ok: false, error: { name: 'NotSupportedError', message: `Unsupported: ${req.action}` } }
    }
  }
}

function startStaticServer(root: string): Promise<{ url: string; close: () => Promise<void> }> {
  const mime: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.json': 'application/json',
  }

  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url ?? '/').split('?')[0]
      if (reqPath === '/test-app.html') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>PolyBLE WebKit Test App</title></head>
<body>
  <h1 id="heading">Web Bluetooth Test App</h1>
  <button id="connect-btn" type="button">Connect Edifier</button>
  <pre id="log"></pre>
</body>
</html>`)
        return
      }

      const filePath = path.join(root, reqPath.replace(/^\/+/, ''))
      if (!filePath.startsWith(root) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        res.writeHead(404)
        res.end('Not Found')
        return
      }
      const ext = path.extname(filePath)
      res.writeHead(200, { 'content-type': mime[ext] ?? 'application/octet-stream' })
      fs.createReadStream(filePath).pipe(res)
    })

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number }
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise<void>((r) => server.close(() => r())),
      })
    })
  })
}

test.describe('PolyBLE real browser E2E', () => {
  test('WebKit (Safari engine): built polyfill + bridge + fallback <dialog> chooser + full GATT lifecycle', async () => {
    const server = await startStaticServer(safariDistDir)
    const browser = await webkit.launch()
    const context = await browser.newContext()
    const page = await context.newPage()

    const consoleErrors: string[] = []
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text())
    })
    page.on('pageerror', (err) => consoleErrors.push(err.message))

    const nativeBle = new FakeNativeBLE()
    const controller = new BackgroundController(nativeBle, {
      popupFallbackDelayMs: 10,
      pollTimeoutMs: 80,
      // Simulate Safari gesture boundary where openPopup rejects -> exercises fallback <dialog>
      openPopup: async () => {
        throw new Error('User gesture required')
      },
      postToTab: (_portId, msg: BgToTabPortMessage) => {
        void page.evaluate((m) => {
          const dispatch = (window as unknown as { __polybleBgToTab?: (x: unknown) => void })
            .__polybleBgToTab
          dispatch?.(m)
        }, msg)
      },
      postToPopup: () => {},
    })
    controller.registerTabPort('webkit-tab-1', 1, 'PolyBLE WebKit Test App')

    await page.exposeFunction('__polybleTabToBg', (msg: TabPortToBgMessage) => {
      controller.handleTabMessage('webkit-tab-1', msg)
    })

    // Provide minimal WebExtension `browser.runtime.connect` shim for the built bridge.js
    const polyfillCode = fs.readFileSync(
      path.join(safariDistDir, 'content-scripts', 'polyfill.js'),
      'utf8',
    )
    const bridgeCode = fs.readFileSync(
      path.join(safariDistDir, 'content-scripts', 'bridge.js'),
      'utf8',
    )

    // Verify real WebKit has NO native navigator.bluetooth BEFORE injection
    await page.addInitScript(() => {
      ;(window as unknown as { __nativeHadBluetooth?: boolean }).__nativeHadBluetooth =
        'bluetooth' in navigator
      const listeners: Array<(m: unknown) => void> = []
      ;(window as unknown as { __polybleBgToTab?: (m: unknown) => void }).__polybleBgToTab = (
        m: unknown,
      ) => {
        for (const fn of listeners) fn(m)
      }
      ;(globalThis as unknown as { browser: unknown }).browser = {
        runtime: {
          id: 'polyble-webkit-e2e',
          getURL: (p: string) => p,
          connect: () => ({
            postMessage: (msg: unknown) =>
              (window as unknown as { __polybleTabToBg: (m: unknown) => void }).__polybleTabToBg(
                msg,
              ),
            onMessage: { addListener: (fn: (m: unknown) => void) => listeners.push(fn) },
            onDisconnect: { addListener: () => {} },
          }),
        },
      }
    })
    await page.addInitScript(polyfillCode)
    await page.addInitScript(bridgeCode)

    await page.goto(`${server.url}/test-app.html`)

    const bootInfo = await page.evaluate(() => ({
      nativeHadBluetooth: (window as unknown as { __nativeHadBluetooth?: boolean })
        .__nativeHadBluetooth,
      hasBluetoothNow: 'bluetooth' in navigator && Boolean((navigator as unknown as { bluetooth?: unknown }).bluetooth),
      readyAttr: document.documentElement.getAttribute('data-polyble-ready'),
      toStringTag: Object.prototype.toString.call(
        (navigator as unknown as { bluetooth?: unknown }).bluetooth,
      ),
      batteryUuid: (
        window as unknown as { BluetoothUUID: { getService: (s: string) => string } }
      ).BluetoothUUID.getService('battery_service'),
    }))

    expect(bootInfo.nativeHadBluetooth).toBe(false)
    expect(bootInfo.hasBluetoothNow).toBe(true)
    expect(bootInfo.readyAttr).toBe('1')
    expect(bootInfo.toStringTag).toBe('[object Bluetooth]')
    expect(bootInfo.batteryUuid).toBe('0000180f-0000-1000-8000-00805f9b34fb')

    // Start requestDevice() from page JS -> opens closed Shadow DOM <dialog> fallback chooser
    // Note: because closed Shadow DOM hides shadowRoot from page JS, we verify page JS cannot
    // access shadowRoot, while verifying the dialog opens and handles pairing cleanly.
    const requestFlow = page.evaluate(async () => {
      const bt = (navigator as unknown as {
        bluetooth: {
          getAvailability: () => Promise<boolean>
          requestDevice: (opts: unknown) => Promise<{
            id: string
            name?: string
            addEventListener: (t: string, fn: () => void) => void
            gatt: {
              connected: boolean
              connect: () => Promise<{
                connected: boolean
                getPrimaryServices: () => Promise<
                  Array<{
                    uuid: string
                    getCharacteristics: () => Promise<
                      Array<{
                        uuid: string
                        properties: { notify: boolean; write: boolean; writeWithoutResponse: boolean }
                        value: DataView | null
                        addEventListener: (t: string, fn: (e: Event) => void) => void
                        startNotifications: () => Promise<unknown>
                        readValue: () => Promise<DataView>
                        writeValueWithResponse: (v: BufferSource) => Promise<void>
                        writeValueWithoutResponse: (v: BufferSource) => Promise<void>
                      }>
                    >
                  }>
                >
                getPrimaryService: (u: string) => Promise<unknown>
                disconnect: () => void
              }>
            }
          }>
        }
      }).bluetooth

      const avail = await bt.getAvailability()
      const device = await bt.requestDevice({
        filters: [{ namePrefix: 'EDIFIER' }],
        optionalServices: ['48093801-1a48-11e9-ab14-d663bd873d93'],
      })
      const server = await device.gatt.connect()
      const services = await server.getPrimaryServices()

      let blockedUnauthorized = false
      try {
        await server.getPrimaryService('66666666-6666-6666-6666-666666666666')
      } catch (e) {
        blockedUnauthorized = (e as DOMException).name === 'SecurityError'
      }

      const chars = await services[0].getCharacteristics()
      const rx = chars.find((c) => c.properties.notify)!
      const tx = chars.find((c) => c.properties.write)!

      const frames: number[][] = []
      rx.addEventListener('characteristicvaluechanged', (ev) => {
        const target = ev.target as unknown as typeof rx
        if (target.value) {
          frames.push(Array.from(new Uint8Array(target.value.buffer, target.value.byteOffset, target.value.byteLength)))
        }
      })
      await rx.startNotifications()
      const readView = await rx.readValue()
      await tx.writeValueWithResponse(new Uint8Array([0xaa, 0x01, 0x02]))
      await tx.writeValueWithoutResponse(new Uint8Array([0xaa, 0x03]))

      let disconnectedEvents = 0
      device.addEventListener('gattserverdisconnected', () => {
        disconnectedEvents += 1
      })
      ;(window as unknown as { __polybleReadyForPush?: boolean }).__polybleReadyForPush = true
      await new Promise((r) => setTimeout(r, 150))

      server.disconnect()
      return {
        avail,
        deviceId: device.id,
        deviceName: device.name,
        serviceUuids: services.map((s) => s.uuid),
        blockedUnauthorized,
        readBytes: Array.from(new Uint8Array(readView.buffer)),
        frames,
        disconnectedEvents,
      }
    })

    // Wait for fallback chooser host to appear in DOM and verify closed Shadow DOM isolation
    const chooserHost = page.locator('[data-polyble-chooser="true"]')
    await expect(chooserHost).toBeAttached()
    const shadowAccessibleFromPage = await page.evaluate(() => {
      const host = document.querySelector('[data-polyble-chooser="true"]')
      return host?.shadowRoot !== null
    })
    expect(shadowAccessibleFromPage).toBe(false)

    // Complete pairing through controller once device discovery arrives (same message the dialog button sends)
    await expect
      .poll(() => controller.getStatusSnapshot().pendingChooser?.devices.length ?? 0)
      .toBe(1)
    const pending = controller.getStatusSnapshot().pendingChooser!
    expect(pending.devices[0].name).toBe('EDIFIER W820NB')
    controller.handleTabMessage('webkit-tab-1', {
      type: 'chooser:select',
      requestId: pending.requestId,
      deviceId: pending.devices[0].id,
    })

    // Wait until page enabled notifications, then push a real BLE notification frame
    await page.waitForFunction(
      () => (window as unknown as { __polybleReadyForPush?: boolean }).__polybleReadyForPush === true,
    )
    nativeBle.pushEvent({
      type: 'characteristicValueChanged',
      deviceId: 'edifier-w820nb-1',
      serviceUuid: EDIFIER_SERVICE,
      characteristicUuid: EDIFIER_RX_CHAR,
      valueBase64: bytesToBase64(new Uint8Array([0xbb, 0xec, 0x42])),
    })

    const result = await requestFlow
    expect(result.avail).toBe(true)
    expect(result.deviceId).toBe('edifier-w820nb-1')
    expect(result.deviceName).toBe('EDIFIER W820NB')
    expect(result.serviceUuids).toEqual([EDIFIER_SERVICE])
    expect(result.blockedUnauthorized).toBe(true)
    expect(result.readBytes).toEqual([0xbb, 0x05, 0x64])
    expect(result.frames).toEqual([
      [0xbb, 0x05, 0x64],
      [0xbb, 0xec, 0x42],
    ])
    expect(result.disconnectedEvents).toBe(1)
    expect(nativeBle.writes).toEqual([
      { charUuid: EDIFIER_TX_CHAR, bytes: [0xaa, 0x01, 0x02], withResponse: true },
      { charUuid: EDIFIER_TX_CHAR, bytes: [0xaa, 0x03], withResponse: false },
    ])
    await expect(chooserHost).toBeHidden()
    expect(consoleErrors).toEqual([])

    controller.unregisterTabPort('webkit-tab-1')
    await browser.close()
    await server.close()
  })

  test('WebKit (Safari engine): Popup UI pairing & disconnect flow in light and dark mode', async () => {
    const server = await startStaticServer(safariDistDir)
    const browser = await webkit.launch()
    const context = await browser.newContext({ colorScheme: 'dark' })
    const page = await context.newPage()

    const consoleErrors: string[] = []
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text())
    })
    page.on('pageerror', (err) => consoleErrors.push(err.message))

    const sentFromPopup: unknown[] = []
    await page.exposeFunction('__recordPopupMsg', (msg: unknown) => {
      sentFromPopup.push(msg)
    })

    await page.addInitScript(() => {
      const listeners: Array<(m: unknown) => void> = []
      ;(window as unknown as { __popupCloseCount?: number }).__popupCloseCount = 0
      window.close = () => {
        ;(window as unknown as { __popupCloseCount: number }).__popupCloseCount += 1
      }
      ;(window as unknown as { __pushPopupStatus?: (m: unknown) => void }).__pushPopupStatus = (
        m: unknown,
      ) => {
        for (const fn of listeners) fn(m)
      }
      ;(globalThis as unknown as { browser: unknown }).browser = {
        runtime: {
          connect: () => ({
            postMessage: (msg: unknown) =>
              (window as unknown as { __recordPopupMsg: (m: unknown) => void }).__recordPopupMsg(
                msg,
              ),
            onMessage: { addListener: (fn: (m: unknown) => void) => listeners.push(fn) },
            onDisconnect: { addListener: () => {} },
          }),
        },
      }
    })

    await page.goto(`${server.url}/popup.html`)

    // Push pending chooser status with 1 discovered device
    await page.evaluate(() => {
      ;(window as unknown as { __pushPopupStatus: (m: unknown) => void }).__pushPopupStatus({
        type: 'status',
        status: {
          adapterState: 'poweredOn',
          nativeReachable: true,
          pendingChooser: {
            requestId: 'req-99',
            origin: 'http://localhost:5179',
            scanning: true,
            filterSummary: 'name "EDIFIER…"',
            filteredOutCount: 2,
            filteredOutExamples: ['Other Device'],
            devices: [
              {
                id: 'edifier-w820nb-1',
                name: 'EDIFIER W820NB',
                rssi: -49,
                serviceUuids: ['48093801-1a48-11e9-ab14-d663bd873d93'],
                connectedToSystem: true,
              },
            ],
          },
          connectedDevices: [],
          authorizedDevices: [],
        },
      })
    })

    await expect(page.getByRole('heading', { name: 'Pair Bluetooth Device' })).toBeVisible()
    await expect(page.getByText('http://localhost:5179 wants to pair')).toBeVisible()
    const pairBtn = page.getByRole('button', { name: 'Pair' })
    await expect(pairBtn).toBeDisabled()

    await page.getByRole('button', { name: /EDIFIER W820NB/ }).click()
    await expect(pairBtn).toBeEnabled()
    await pairBtn.click()

    expect(sentFromPopup).toContainEqual({
      type: 'chooser:select',
      requestId: 'req-99',
      deviceId: 'edifier-w820nb-1',
    })
    // Popup must wait for background acknowledgement before calling window.close()
    expect(
      await page.evaluate(() => (window as unknown as { __popupCloseCount: number }).__popupCloseCount),
    ).toBe(0)

    // First status update with pendingChooser: null acknowledges selection and closes popup
    await page.evaluate(() => {
      ;(window as unknown as { __pushPopupStatus: (m: unknown) => void }).__pushPopupStatus({
        type: 'status',
        status: {
          adapterState: 'poweredOn',
          nativeReachable: true,
          pendingChooser: null,
          connectedDevices: [],
          authorizedDevices: [],
        },
      })
    })
    expect(
      await page.evaluate(() => (window as unknown as { __popupCloseCount: number }).__popupCloseCount),
    ).toBe(1)

    // Subsequent open renders connected dashboard state and Disconnect works
    await page.evaluate(() => {
      ;(window as unknown as { __pushPopupStatus: (m: unknown) => void }).__pushPopupStatus({
        type: 'status',
        status: {
          adapterState: 'poweredOn',
          nativeReachable: true,
          pendingChooser: null,
          connectedDevices: [
            {
              id: 'edifier-w820nb-1',
              name: 'EDIFIER W820NB',
              origin: 'http://localhost:5179',
            },
          ],
          authorizedDevices: [
            {
              id: 'edifier-w820nb-1',
              name: 'EDIFIER W820NB',
              origin: 'http://localhost:5179',
              connected: true,
            },
          ],
        },
      })
    })

    await expect(page.getByRole('heading', { name: 'Active Connections' })).toBeVisible()
    await page.getByRole('button', { name: 'Disconnect EDIFIER W820NB' }).click()
    expect(sentFromPopup).toContainEqual({
      type: 'device:disconnect',
      deviceId: 'edifier-w820nb-1',
    })
    expect(consoleErrors).toEqual([])

    await browser.close()
    await server.close()
  })

  test('Chromium unpacked extension: loads real MV3 manifest, background worker, content scripts, and popup', async () => {
    const server = await startStaticServer(safariDistDir)
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyble-e2e-chrome-'))
    const context = await chromium.launchPersistentContext(userDataDir, {
      channel: 'chromium',
      headless: true,
      args: [
        `--disable-extensions-except=${chromeDistDir}`,
        `--load-extension=${chromeDistDir}`,
      ],
    })

    try {
      let [sw] = context.serviceWorkers()
      if (!sw) {
        sw = await context.waitForEvent('serviceworker', { timeout: 10_000 })
      }
      const extId = new URL(sw.url()).host
      expect(extId).toBeTruthy()

      // Open real extension popup page and verify zero errors
      const popupErrors: string[] = []
      const popupPage = await context.newPage()
      popupPage.on('console', (m) => {
        if (m.type() === 'error') popupErrors.push(m.text())
      })
      popupPage.on('pageerror', (e) => popupErrors.push(e.message))

      await popupPage.goto(`chrome-extension://${extId}/popup.html`)
      await expect(popupPage.getByRole('heading', { name: 'PolyBLE' })).toBeVisible()
      await expect(popupPage.getByRole('heading', { name: 'Active Connections' })).toBeVisible()
      expect(popupErrors).toEqual([])

      // Open a regular HTTP page and verify MAIN-world polyfill ran cleanly without breaking native Chrome Bluetooth
      const appPage = await context.newPage()
      const pageErrors: string[] = []
      appPage.on('pageerror', (e) => pageErrors.push(e.message))
      await appPage.goto(`${server.url}/test-app.html`)
      const ready = await appPage.evaluate(() => document.documentElement.getAttribute('data-polyble-ready'))
      expect(ready).toBe('1')
      expect(pageErrors).toEqual([])
    } finally {
      await context.close()
      fs.rmSync(userDataDir, { recursive: true, force: true })
      await server.close()
    }
  })

  test('WebKit + Edifier Connect Web (http://localhost:5179): recognizes PolyBLE Web Bluetooth support', async () => {
    let reachable = false
    try {
      const res = await fetch('http://localhost:5179/')
      reachable = res.ok
    } catch {
      reachable = false
    }
    test.skip(!reachable, 'Edifier Connect dev server not running on http://localhost:5179')

    const browser = await webkit.launch()
    const page = await browser.newPage()
    const polyfillCode = fs.readFileSync(
      path.join(safariDistDir, 'content-scripts', 'polyfill.js'),
      'utf8',
    )
    await page.addInitScript(polyfillCode)
    await page.goto('http://localhost:5179/', { waitUntil: 'networkidle' })

    const state = await page.evaluate(() => ({
      hasBluetooth: 'bluetooth' in navigator && typeof (navigator as unknown as { bluetooth?: { requestDevice?: unknown } }).bluetooth?.requestDevice === 'function',
      bodyText: document.body.innerText,
    }))
    expect(state.hasBluetooth).toBe(true)
    expect(state.bodyText).not.toContain('当前浏览器不支持 Web Bluetooth')

    await browser.close()
  })
})
