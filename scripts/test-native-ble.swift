// Native CoreBluetooth integration test runner for BLEBridgeManager.swift.
// Run via: pnpm test:native

import CoreBluetooth
import Foundation

@main
struct NativeBLETestRunner {
    static func callBridge(_ msg: [String: Any]) -> [String: Any] {
        let group = DispatchGroup()
        var result: [String: Any] = [:]
        group.enter()
        BLEBridgeManager.shared.handle(message: msg) { res in
            result = res
            group.leave()
        }
        group.wait()
        return result
    }

    static func require(_ cond: Bool, _ msg: String) {
        if !cond {
            fputs("FAIL: \(msg)\n", stderr)
            exit(1)
        }
    }

    static func main() {
        // 1. Canonical UUID conversions
        require(CBUUID(string: "180F").canonicalWebBluetoothString == "0000180f-0000-1000-8000-00805f9b34fb", "16-bit UUID expansion")
        require(CBUUID(string: "3800").canonicalWebBluetoothString == "00003800-0000-1000-8000-00805f9b34fb", "Edifier 16-bit UUID expansion")
        require(CBUUID(string: "48093801-1A48-11E9-AB14-D663BD873D93").canonicalWebBluetoothString == "48093801-1a48-11e9-ab14-d663bd873d93", "128-bit UUID lowercasing")
        print("[PASS] Canonical CBUUID normalization")

        // 2. Ping & Availability
        let ping = callBridge(["action": "ping"])
        require((ping["ok"] as? Bool) == true, "ping must succeed")
        let avail = callBridge(["action": "getAvailability"])
        require((avail["ok"] as? Bool) == true, "getAvailability must succeed")
        let availState = (avail["data"] as? [String: Any])?["state"] as? String ?? "unknown"
        print("[PASS] Adapter availability: state=\(availState)")

        // 3. Error handling for unknown action / unknown device
        let badAction = callBridge(["action": "unknownAction"])
        require((badAction["ok"] as? Bool) == false, "unknown action must fail")
        let badConnect = callBridge(["action": "connect", "deviceId": "00000000-0000-0000-0000-000000000000"])
        require((badConnect["ok"] as? Bool) == false, "unknown device connect must fail")
        print("[PASS] Native error paths")

        // 4. Live scan + per-service retrieveConnectedPeripherals + long-poll pump
        let start = callBridge([
            "action": "startScan",
            "retrieveServiceUuids": [
                "00003800-0000-1000-8000-00805f9b34fb",
                "00000d03-0000-1000-8000-00805f9b34fb",
                "48093801-1a48-11e9-ab14-d663bd873d93",
                "48090d03-1a48-11e9-ab14-d663bd873d93",
                "0000180f-0000-1000-8000-00805f9b34fb",
            ],
        ])
        require((start["ok"] as? Bool) == true, "startScan must succeed")

        var discovered: [String: [String: Any]] = [:]
        if let connected = (start["data"] as? [String: Any])?["connectedPeripherals"] as? [[String: Any]] {
            for dev in connected {
                if let id = dev["id"] as? String { discovered[id] = dev }
            }
        }

        var lastSeq = 0
        let deadline = Date().addingTimeInterval(2.0)
        while Date() < deadline {
            let poll = callBridge(["action": "pollEvents", "sinceSeq": lastSeq, "timeoutMs": 500])
            require((poll["ok"] as? Bool) == true, "pollEvents must succeed")
            if let data = poll["data"] as? [String: Any] {
                if let seq = data["lastSeq"] as? Int { lastSeq = seq }
                if let events = data["events"] as? [[String: Any]] {
                    for ev in events where (ev["type"] as? String) == "deviceDiscovered" {
                        if let dev = ev["device"] as? [String: Any], let id = dev["id"] as? String {
                            discovered[id] = dev
                        }
                    }
                }
            }
        }

        let stop = callBridge(["action": "stopScan"])
        require((stop["ok"] as? Bool) == true, "stopScan must succeed")
        print("[PASS] Live BLE scan & long-poll: discovered \(discovered.count) peripherals")

        // 5. Optional read-only live GATT test on a system-connected peripheral (e.g. EDIFIER BLE)
        if let (deviceId, dev) = discovered.first(where: { ($0.value["connectedToSystem"] as? Bool) == true }) {
            let name = dev["name"] as? String ?? "(unnamed)"
            let matchedSvcs = dev["serviceUuids"] as? [String] ?? []
            print("[INFO] Running read-only GATT check on system-connected device: \(name) matchedServices=\(matchedSvcs)")
            require(!matchedSvcs.isEmpty, "per-service retrieveConnectedPeripherals must report matched service")

            let conn = callBridge(["action": "connect", "deviceId": deviceId])
            require((conn["ok"] as? Bool) == true, "connect failed: \(conn)")

            let svcsRes = callBridge(["action": "getPrimaryServices", "deviceId": deviceId])
            require((svcsRes["ok"] as? Bool) == true, "getPrimaryServices failed: \(svcsRes)")
            let svcs = (svcsRes["data"] as? [String: Any])?["services"] as? [[String: Any]] ?? []
            require(!svcs.isEmpty, "expected at least one GATT primary service")

            if let targetSvcUuid = matchedSvcs.first ?? (svcs.first?["uuid"] as? String) {
                let charsRes = callBridge(["action": "getCharacteristics", "deviceId": deviceId, "serviceUuid": targetSvcUuid])
                require((charsRes["ok"] as? Bool) == true, "getCharacteristics failed: \(charsRes)")
                let chars = (charsRes["data"] as? [String: Any])?["characteristics"] as? [[String: Any]] ?? []
                require(!chars.isEmpty, "expected at least one characteristic")
                print("[PASS] Live GATT service \(targetSvcUuid) -> \(chars.count) characteristics")

                if let rx = chars.first(where: { (($0["properties"] as? [String: Any])?["notify"] as? Bool) == true }),
                   let rxUuid = rx["uuid"] as? String {
                    let subOn = callBridge([
                        "action": "setNotifications",
                        "deviceId": deviceId,
                        "serviceUuid": targetSvcUuid,
                        "characteristicUuid": rxUuid,
                        "enabled": true,
                    ])
                    require((subOn["ok"] as? Bool) == true, "startNotifications failed: \(subOn)")
                    print("[PASS] Live GATT startNotifications succeeded on \(rxUuid)")
                    // Best-effort unsubscribe (some headsets reject immediate CCCD disable)
                    _ = callBridge([
                        "action": "setNotifications",
                        "deviceId": deviceId,
                        "serviceUuid": targetSvcUuid,
                        "characteristicUuid": rxUuid,
                        "enabled": false,
                    ])
                }
            }

            let disc = callBridge(["action": "disconnect", "deviceId": deviceId])
            require((disc["ok"] as? Bool) == true, "disconnect failed: \(disc)")
            print("[PASS] Live GATT disconnect succeeded")
        }

        print("ALL NATIVE COREBLUETOOTH E2E CHECKS PASSED")
    }
}
