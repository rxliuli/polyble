import { expect, test, webkit } from '@playwright/test'
import { spawn, execFileSync } from 'node:child_process'
import readline from 'node:readline'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { BackgroundController } from '../lib/background-controller'
import type { NativeMessenger } from '../lib/native-bridge'
import type {
  BgToTabPortMessage,
  NativeRequest,
  NativeResponse,
  TabPortToBgMessage,
} from '../lib/protocol'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')
const safariDistDir = path.join(rootDir, '.output', 'safari-mv3')

class LiveSwiftCoreBluetoothMessenger implements NativeMessenger {
  private readonly proc
  private readonly pending = new Map<string, (res: NativeResponse) => void>()
  private seq = 0

  constructor(binaryPath: string) {
    this.proc = spawn(binaryPath, [], { stdio: ['pipe', 'pipe', 'pipe'] })
    const rl = readline.createInterface({ input: this.proc.stdout })
    rl.on('line', (line) => {
      try {
        const msg = JSON.parse(line) as { id: string; response: NativeResponse }
        const resolve = this.pending.get(msg.id)
        if (resolve) {
          this.pending.delete(msg.id)
          resolve(msg.response)
        }
      } catch {
        // Ignore non-JSON log lines
      }
    })
  }

  send<T = Record<string, unknown>>(request: NativeRequest): Promise<NativeResponse<T>> {
    return new Promise((resolve) => {
      const id = `hw-${++this.seq}`
      this.pending.set(id, (res) => resolve(res as NativeResponse<T>))
      this.proc.stdin.write(JSON.stringify({ id, request }) + '\n')
    })
  }

  close(): void {
    this.proc.kill()
  }
}

test('Live 4-layer E2E: Real WebKit -> built polyfill & bridge -> BackgroundController -> Real Swift CoreBluetooth -> Physical EDIFIER BLE', async () => {
  test.skip(process.env.POLYBLE_LIVE_BLE !== '1', 'Set POLYBLE_LIVE_BLE=1 to run live CoreBluetooth hardware E2E')

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyble-hw-e2e-'))
  const wrapperSwift = path.join(tmpDir, 'StdioBridge.swift')
  const binaryPath = path.join(tmpDir, 'polyble-stdio-bridge')

  fs.writeFileSync(
    wrapperSwift,
    `import Foundation
@main
struct StdioBridge {
    static let writeQueue = DispatchQueue(label: "stdout")
    static func sendLine(_ obj: [String: Any]) {
        writeQueue.async {
            if let data = try? JSONSerialization.data(withJSONObject: obj),
               let line = String(data: data, encoding: .utf8) {
                FileHandle.standardOutput.write(Data((line + "\\n").utf8))
            }
        }
    }
    static func main() {
        while let line = readLine() {
            guard let data = line.data(using: .utf8),
                  let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let id = json["id"] as? String,
                  let req = json["request"] as? [String: Any] else { continue }
            BLEBridgeManager.shared.handle(message: req) { res in
                sendLine(["id": id, "response": res])
            }
        }
    }
}
`,
  )

  execFileSync('swiftc', [
    '-framework',
    'CoreBluetooth',
    '-framework',
    'Foundation',
    path.join(rootDir, 'apple/PolyBLE/Shared (Extension)/BLEBridgeManager.swift'),
    wrapperSwift,
    '-o',
    binaryPath,
  ])

  const nativeMessenger = new LiveSwiftCoreBluetoothMessenger(binaryPath)
  const browser = await webkit.launch()
  const page = await browser.newPage()

  try {
    const controller = new BackgroundController(nativeMessenger, {
      popupFallbackDelayMs: 20,
      pollTimeoutMs: 500,
      openPopup: async () => {
        throw new Error('Fallback to Shadow DOM chooser in headless WebKit')
      },
      postToTab: (_portId, msg: BgToTabPortMessage) => {
        void page.evaluate((m) => {
          ;(window as unknown as { __polybleBgToTab?: (x: unknown) => void }).__polybleBgToTab?.(m)
        }, msg)
      },
      postToPopup: () => {},
    })
    controller.registerTabPort('hw-tab-1', 1, 'Live Hardware Test')

    await page.exposeFunction('__polybleTabToBg', (msg: TabPortToBgMessage) => {
      controller.handleTabMessage('hw-tab-1', msg)
    })

    const polyfillCode = fs.readFileSync(
      path.join(safariDistDir, 'content-scripts', 'polyfill.js'),
      'utf8',
    )
    const bridgeCode = fs.readFileSync(
      path.join(safariDistDir, 'content-scripts', 'bridge.js'),
      'utf8',
    )

    await page.addInitScript(() => {
      const listeners: Array<(m: unknown) => void> = []
      ;(window as unknown as { __polybleBgToTab?: (m: unknown) => void }).__polybleBgToTab = (
        m: unknown,
      ) => {
        for (const fn of listeners) fn(m)
      }
      ;(globalThis as unknown as { browser: unknown }).browser = {
        runtime: {
          id: 'polyble-live-hw',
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

    await page.route('https://polyble-hw.test/**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><html><body><h1>Live Hardware E2E</h1></body></html>',
      }),
    )
    await page.goto('https://polyble-hw.test/')

    const hwFlow = page.evaluate(async () => {
      const bt = (navigator as unknown as {
        bluetooth: {
          getAvailability: () => Promise<boolean>
          requestDevice: (opts: unknown) => Promise<{
            id: string
            name?: string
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
                        startNotifications: () => Promise<unknown>
                      }>
                    >
                  }>
                >
                disconnect: () => void
              }>
            }
          }>
        }
      }).bluetooth

      const available = await bt.getAvailability()
      const device = await bt.requestDevice({
        filters: [{ namePrefix: 'EDIFIER' }],
        optionalServices: ['48093801-1a48-11e9-ab14-d663bd873d93'],
      })
      const server = await device.gatt.connect()
      const services = await server.getPrimaryServices()
      const chars = await services[0].getCharacteristics()
      const rx = chars.find((c) => c.properties.notify)!
      await rx.startNotifications()
      server.disconnect()

      return {
        available,
        deviceName: device.name,
        serviceUuids: services.map((s) => s.uuid),
        charUuids: chars.map((c) => c.uuid),
        connectedAfterDisconnect: server.connected,
      }
    })

    // Wait for real physical EDIFIER BLE headset to appear via live CoreBluetooth scan
    await expect
      .poll(() => controller.getStatusSnapshot().pendingChooser?.devices.length ?? 0, {
        timeout: 8000,
      })
      .toBeGreaterThan(0)

    const pending = controller.getStatusSnapshot().pendingChooser!
    const edifier = pending.devices[0]
    controller.handleTabMessage('hw-tab-1', {
      type: 'chooser:select',
      requestId: pending.requestId,
      deviceId: edifier.id,
    })

    const result = await hwFlow
    expect(result.available).toBe(true)
    expect(result.deviceName?.toUpperCase()).toContain('EDIFIER')
    expect(result.serviceUuids).toContain('48093801-1a48-11e9-ab14-d663bd873d93')
    expect(result.charUuids).toContain('48090001-1a48-11e9-ab14-d663bd873d93')
    expect(result.charUuids).toContain('48090002-1a48-11e9-ab14-d663bd873d93')
    expect(result.connectedAfterDisconnect).toBe(false)

    controller.unregisterTabPort('hw-tab-1')
  } finally {
    await browser.close()
    nativeMessenger.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
