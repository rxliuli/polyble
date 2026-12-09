# PolyBLE

**Open-source Web Bluetooth API (`navigator.bluetooth`) polyfill for Safari on iOS and macOS.**

Safari and WebKit do not implement the [W3C Web Bluetooth API](https://webbluetoothcg.github.io/web-bluetooth/). **PolyBLE** bridges standard Web Bluetooth calls directly to Apple's native `CoreBluetooth` framework through a lightweight Safari Web Extension—with no subscriptions, no in-app purchases, no proprietary website passes, and full source transparency.

## Install

- **App Store (macOS & iOS Safari, $4.99 one-time purchase)**: <https://apps.apple.com/app/id6843270447>
- **Build from source (free, GPL-3.0)**: see [Development](#development) below.

After installing, open **PolyBLE** once to grant Bluetooth access, then enable the extension in Safari (**Safari → Settings → Extensions** on macOS, or **Settings → Apps → Safari → Extensions** on iOS).

### Why is the App Store version paid?

The one-time $4.99 purchase covers the $99/year Apple Developer Program fee, signed macOS & iOS distribution (without 7-day sideload re-signing), and ongoing Safari compatibility maintenance. Keeping PolyBLE 100% user-funded means there is no need for subscriptions, tracking, or selling paid website whitelists that create conflicts of interest with browser Bluetooth privacy boundaries. If you prefer not to buy it, the full source code is open under GPL-3.0 and free to build yourself.

## Architecture

```text
Web Page (MAIN World, document_start)
  navigator.bluetooth / BluetoothUUID / GATT classes
        │ window.postMessage (same-window scoped)
        ▼
Content Bridge (ISOLATED World)
  + Closed Shadow DOM <dialog> fallback device chooser
        │ browser.runtime.connect ("polyble-tab")
        ▼
Background Event Page (MV3, non-persistent)
  Origin permissions, GATT session tracking, Popup chooser,
  on-demand long-polling event pump
        │ browser.runtime.sendNativeMessage
        ▼
SafariWebExtensionHandler + BLEBridgeManager (Swift / CoreBluetooth)
  CBCentralManager / CBPeripheral, canonical 128-bit UUIDs,
  retrieveConnectedPeripherals, thread-safe GATT & event queue
```

### Key Highlights

- **Standard W3C Web Bluetooth API**: `navigator.bluetooth.getAvailability()`, `requestDevice()`, `getDevices()`, `BluetoothUUID`, `BluetoothDevice`, `BluetoothRemoteGATTServer`, `BluetoothRemoteGATTService`, `BluetoothRemoteGATTCharacteristic` (`readValue`, `writeValue`, `writeValueWithResponse`, `writeValueWithoutResponse`, `startNotifications`, `stopNotifications`), `BluetoothRemoteGATTDescriptor`, and standard `DOMException` error types.
- **Dual-Mode Device Picker**: Attempts `browser.action.openPopup()` immediately on `requestDevice()` (renders as an iOS Bottom Sheet / macOS Popover). If Safari does not propagate the webpage user gesture across `openPopup()`, seamlessly falls back to an isolated closed Shadow DOM native `<dialog>` chooser so pairing never dead-ends.
- **System-Connected BLE Peripherals**: Combines `scanForPeripherals` with `retrieveConnectedPeripherals(withServices:)` so BLE devices already connected to iOS/macOS (such as Bluetooth headphones) appear immediately even when not actively advertising.
- **Privacy & Battery Friendly**: Never triggers the OS Bluetooth permission dialog on passive page load (`getAvailability()`), enforces W3C `allowedServices` (`filters` + `optionalServices`), and only runs the native long-poll event pump while scanning, connected, or viewing the popup.

## Project Structure

- `entrypoints/polyfill.content.ts` — `MAIN` world `document_start` Web Bluetooth polyfill
- `entrypoints/bridge.content.ts` — `ISOLATED` world message bridge + Safari < 18 injection fallback + closed Shadow DOM `<dialog>` chooser
- `entrypoints/background.ts` — Safari MV3 non-persistent event page
- `entrypoints/popup/` — Extension popup & iOS bottom sheet device picker / connection manager
- `lib/` — Pure TypeScript W3C spec implementation (`uuid.ts`, `filters.ts`, `polyfill.ts`, `background-controller.ts`, `native-bridge.ts`, `fallback-chooser.ts`, `protocol.ts`)
- `apple/PolyBLE/` — Universal macOS & iOS Xcode project containing `BLEBridgeManager.swift`, `SafariWebExtensionHandler.swift`, entitlements, `Info.plist`, and host app setup UI (synced automatically on `pnpm build` via `@extport/wxt`)

## Development

### Prerequisites

- Node.js 20+ & `pnpm`
- macOS with Xcode (includes macOS & iOS SDKs)

### Commands

```bash
# Install dependencies
pnpm install

# Run TypeScript typecheck & Vitest unit/integration tests
pnpm typecheck
pnpm test

# Run real macOS CoreBluetooth native Swift integration test
pnpm test:native

# Run Playwright browser E2E tests (WebKit + Chromium unpacked MV3 extension)
pnpm test:e2e

# Optional: Run live 4-layer WebKit -> Swift CoreBluetooth hardware E2E test
POLYBLE_LIVE_BLE=1 pnpm exec playwright test e2e/live-hardware.spec.ts

# Build Safari Web Extension and sync resources into apple/PolyBLE/
pnpm build

# Build macOS app (unsigned Debug build)
pnpm build:macos

# Build iOS Simulator app (unsigned Debug build)
pnpm build:ios
```

### Running in Safari (macOS)

1. Run `pnpm build`.
2. Open `apple/PolyBLE/PolyBLE.xcodeproj` in Xcode.
3. Select the **PolyBLE (macOS)** scheme, pick your Apple Developer Team in Signing & Capabilities (or build unsigned and enable **Safari → Settings → Advanced → Show features for web developers** and **Develop → Allow Unsigned Extensions**).
4. Run the app once, click **Allow Bluetooth Access**, then enable **PolyBLE** in **Safari → Settings → Extensions** and allow it on the websites you want to test.

### Running in Safari (iOS)

1. Run `pnpm build`.
2. Open `apple/PolyBLE/PolyBLE.xcodeproj` in Xcode, select the **PolyBLE (iOS)** scheme, choose your Apple Developer Team, and run on your iPhone/iPad.
3. Open **PolyBLE** on your device to grant Bluetooth permission.
4. Enable the extension in **Settings → Apps → Safari → Extensions → PolyBLE**.

## License

[GNU GPL v3.0](./LICENSE) © 2026 rxliuli
