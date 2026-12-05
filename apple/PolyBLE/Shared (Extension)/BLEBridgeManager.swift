//
//  BLEBridgeManager.swift
//  PolyBLE — Shared (Extension)
//
//  Thread-safe CoreBluetooth central manager & GATT bridge for Safari Web Extension
//  native messaging (iOS & macOS).
//

import CoreBluetooth
import Foundation
import os.log

private let bleLog = OSLog(subsystem: "com.rxliuli.polyble", category: "BLEBridge")

private let baseUUIDSuffix = "-0000-1000-8000-00805f9b34fb"

extension CBUUID {
    /// Expands CoreBluetooth's 16-bit ("180F"), 32-bit, or 128-bit uppercase UUID string
    /// to the canonical lowercase 128-bit UUID required by the W3C Web Bluetooth API.
    var canonicalWebBluetoothString: String {
        let lower = uuidString.lowercased()
        if lower.count == 4 {
            return "0000\(lower)\(baseUUIDSuffix)"
        }
        if lower.count == 8 {
            return "\(lower)\(baseUUIDSuffix)"
        }
        return lower
    }
}

private func makeCBUUID(from canonical: String) -> CBUUID? {
    let trimmed = canonical.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    guard !trimmed.isEmpty else { return nil }
    if trimmed.count == 36, trimmed.hasPrefix("0000"), trimmed.hasSuffix(baseUUIDSuffix) {
        let start = trimmed.index(trimmed.startIndex, offsetBy: 4)
        let end = trimmed.index(start, offsetBy: 4)
        return CBUUID(string: String(trimmed[start..<end]))
    }
    return CBUUID(string: trimmed)
}

private func adapterStateString(_ state: CBManagerState) -> String {
    switch state {
    case .unknown: return "unknown"
    case .resetting: return "resetting"
    case .unsupported: return "unsupported"
    case .unauthorized: return "unauthorized"
    case .poweredOff: return "poweredOff"
    case .poweredOn: return "poweredOn"
    @unknown default: return "unknown"
    }
}

private func okResponse(_ data: [String: Any] = [:]) -> [String: Any] {
    return ["ok": true, "data": data]
}

private func errorResponse(name: String, message: String) -> [String: Any] {
    return [
        "ok": false,
        "error": [
            "name": name,
            "message": message,
        ],
    ]
}

private func describeBLEError(_ error: Error) -> String {
    let nsErr = error as NSError
    return "\(nsErr.localizedDescription) (domain=\(nsErr.domain), code=\(nsErr.code))"
}

private struct PendingOperation<T> {
    let timeoutWork: DispatchWorkItem
    let completion: (Result<T, BLEBridgeError>) -> Void
}

private struct BLEBridgeError: Error {
    let name: String
    let message: String
}

private struct PollWaiter {
    let sinceSeq: Int
    let timeoutWork: DispatchWorkItem
    let completion: ([String: Any]) -> Void
}

private struct QueuedEvent {
    let seq: Int
    let payload: [String: Any]
}

final class BLEBridgeManager: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate, @unchecked Sendable {
    static let shared = BLEBridgeManager()

    private let queue = DispatchQueue(label: "com.rxliuli.polyble.ble", qos: .userInitiated)
    private var centralManager: CBCentralManager?

    // Scan state
    private var wantScanning = false
    private var pendingScanServices: [CBUUID]?
    private var pendingRetrieveServices: [CBUUID]?
    private var discoveredPeripherals: [UUID: CBPeripheral] = [:]
    private var lastAdvertisedAt: [UUID: TimeInterval] = [:]
    private var lastAdvertisedSignature: [UUID: String] = [:]

    // Pending async GATT operations keyed by peripheral UUID / composite key
    private var pendingAvailabilityWaiters: [PendingOperation<CBManagerState>] = []
    private var pendingConnects: [UUID: [PendingOperation<Void>]] = [:]
    private var pendingServiceDiscoveries: [UUID: [PendingOperation<[CBService]>]] = [:]
    private var pendingIncludedServiceDiscoveries: [String: [PendingOperation<[CBService]>]] = [:]
    private var pendingCharacteristicDiscoveries: [String: [PendingOperation<[CBCharacteristic]>]] = [:]
    private var pendingCharacteristicReads: [String: [PendingOperation<Data>]] = [:]
    private var pendingCharacteristicWrites: [String: [PendingOperation<Void>]] = [:]
    private var pendingWriteWithoutResponse: [UUID: [PendingOperation<Void>]] = [:]
    private var pendingNotificationChanges: [String: [PendingOperation<Void>]] = [:]
    private var pendingDescriptorDiscoveries: [String: [PendingOperation<[CBDescriptor]>]] = [:]
    private var pendingDescriptorReads: [String: [PendingOperation<Data>]] = [:]
    private var pendingDescriptorWrites: [String: [PendingOperation<Void>]] = [:]

    // Event ring buffer + long-poll waiter
    private let bootId = UUID().uuidString
    private let maxBufferedEvents = 500
    private var nextEventSeq = 0
    private var eventQueue: [QueuedEvent] = []
    private var activePollWaiter: PollWaiter?

    private override init() {
        super.init()
    }

    // MARK: - Entry Point

    func handle(message: [String: Any], completion: @escaping ([String: Any]) -> Void) {
        queue.async { [weak self] in
            guard let self else {
                completion(errorResponse(name: "NetworkError", message: "PolyBLE native manager unavailable."))
                return
            }
            guard let action = message["action"] as? String else {
                completion(errorResponse(name: "TypeError", message: "Missing 'action' field in native message."))
                return
            }

            switch action {
            case "ping":
                completion(okResponse(["pong": true, "state": self.currentAdapterStateString()]))
            case "getAvailability":
                self.handleGetAvailability(completion: completion)
            case "startScan":
                self.handleStartScan(message: message, completion: completion)
            case "stopScan":
                self.handleStopScan(completion: completion)
            case "connect":
                self.handleConnect(message: message, completion: completion)
            case "disconnect":
                self.handleDisconnect(message: message, completion: completion)
            case "getPrimaryServices":
                self.handleGetPrimaryServices(message: message, completion: completion)
            case "getIncludedServices":
                self.handleGetIncludedServices(message: message, completion: completion)
            case "getCharacteristics":
                self.handleGetCharacteristics(message: message, completion: completion)
            case "readCharacteristic":
                self.handleReadCharacteristic(message: message, completion: completion)
            case "writeCharacteristic":
                self.handleWriteCharacteristic(message: message, completion: completion)
            case "setNotifications":
                self.handleSetNotifications(message: message, completion: completion)
            case "getDescriptors":
                self.handleGetDescriptors(message: message, completion: completion)
            case "readDescriptor":
                self.handleReadDescriptor(message: message, completion: completion)
            case "writeDescriptor":
                self.handleWriteDescriptor(message: message, completion: completion)
            case "pollEvents":
                self.handlePollEvents(message: message, completion: completion)
            default:
                completion(errorResponse(name: "NotSupportedError", message: "Unsupported native action: \(action)"))
            }
        }
    }

    // MARK: - Central Manager Lifecycle

    private func ensureCentralManager() -> CBCentralManager {
        if let existing = centralManager {
            return existing
        }
        let manager = CBCentralManager(
            delegate: self,
            queue: queue,
            options: [CBCentralManagerOptionShowPowerAlertKey: false]
        )
        centralManager = manager
        return manager
    }

    private func currentAdapterStateString() -> String {
        if let manager = centralManager {
            return adapterStateString(manager.state)
        }
        switch CBCentralManager.authorization {
        case .denied, .restricted:
            return "unauthorized"
        case .notDetermined:
            return "unknown"
        case .allowedAlways:
            return "unknown"
        @unknown default:
            return "unknown"
        }
    }

    // MARK: - Command Handlers

    private func handleGetAvailability(completion: @escaping ([String: Any]) -> Void) {
        let auth = CBCentralManager.authorization
        if auth == .denied || auth == .restricted {
            completion(okResponse(["available": false, "state": "unauthorized"]))
            return
        }

        // Avoid triggering the OS Bluetooth permission dialog purely on page load
        // when a site probes `navigator.bluetooth.getAvailability()` before user intent.
        if auth == .notDetermined && centralManager == nil {
            completion(okResponse(["available": true, "state": "unknown"]))
            return
        }

        let manager = ensureCentralManager()
        if manager.state != .unknown {
            completion(okResponse([
                "available": manager.state == .poweredOn,
                "state": adapterStateString(manager.state),
            ]))
            return
        }

        let timeout = DispatchWorkItem { [weak self] in
            guard let self else { return }
            let waiters = self.pendingAvailabilityWaiters
            self.pendingAvailabilityWaiters.removeAll()
            let state = self.centralManager?.state ?? .unknown
            for waiter in waiters {
                waiter.completion(.success(state))
            }
        }
        queue.asyncAfter(deadline: .now() + 1.5, execute: timeout)
        pendingAvailabilityWaiters.append(
            PendingOperation(timeoutWork: timeout) { result in
                switch result {
                case .success(let state):
                    completion(okResponse([
                        "available": state == .poweredOn,
                        "state": adapterStateString(state),
                    ]))
                case .failure(let err):
                    completion(errorResponse(name: err.name, message: err.message))
                }
            }
        )
    }

    private func handleStartScan(message: [String: Any], completion: @escaping ([String: Any]) -> Void) {
        let scanUuids = (message["serviceUuids"] as? [String])?.compactMap(makeCBUUID(from:))
        let retrieveUuids = (message["retrieveServiceUuids"] as? [String])?.compactMap(makeCBUUID(from:))

        wantScanning = true
        pendingScanServices = (scanUuids?.isEmpty == false) ? scanUuids : nil
        pendingRetrieveServices = (retrieveUuids?.isEmpty == false) ? retrieveUuids : nil
        lastAdvertisedAt.removeAll()
        lastAdvertisedSignature.removeAll()

        let manager = ensureCentralManager()
        let state = manager.state

        if state == .poweredOn {
            let alreadyConnected = beginHardwareScan(manager: manager)
            completion(okResponse([
                "state": adapterStateString(state),
                "connectedPeripherals": alreadyConnected,
                "lastSeq": nextEventSeq,
                "bootId": bootId,
            ]))
            return
        }

        if state == .poweredOff {
            completion(okResponse([
                "state": "poweredOff",
                "connectedPeripherals": [],
            ]))
            return
        }

        if state == .unauthorized || state == .unsupported {
            wantScanning = false
            completion(okResponse([
                "state": adapterStateString(state),
                "connectedPeripherals": [],
            ]))
            return
        }

        // State is `.unknown` or `.resetting` (e.g. awaiting user response to iOS Bluetooth
        // permission prompt). Return immediately; `centralManagerDidUpdateState` will start
        // scanning automatically as soon as `.poweredOn` arrives.
        completion(okResponse([
            "state": adapterStateString(state),
            "connectedPeripherals": [],
        ]))
    }

    @discardableResult
    private func beginHardwareScan(manager: CBCentralManager) -> [[String: Any]] {
        var connectedPayloads: [[String: Any]] = []

        // Also surface peripherals already connected at the OS level (e.g. paired BLE audio
        // headsets that have stopped advertising while connected to iOS/macOS).
        // Query per service UUID so each peripheral only reports services it actually exposes.
        if let retrieveIds = pendingRetrieveServices, !retrieveIds.isEmpty {
            var matchedServicesByPeripheral: [UUID: (CBPeripheral, Set<String>)] = [:]
            for serviceCBUUID in retrieveIds {
                let connected = manager.retrieveConnectedPeripherals(withServices: [serviceCBUUID])
                let canonical = serviceCBUUID.canonicalWebBluetoothString
                for peripheral in connected {
                    discoveredPeripherals[peripheral.identifier] = peripheral
                    if var entry = matchedServicesByPeripheral[peripheral.identifier] {
                        entry.1.insert(canonical)
                        matchedServicesByPeripheral[peripheral.identifier] = entry
                    } else {
                        matchedServicesByPeripheral[peripheral.identifier] = (peripheral, [canonical])
                    }
                }
            }
            for (_, (peripheral, serviceSet)) in matchedServicesByPeripheral {
                let payload: [String: Any] = [
                    "id": peripheral.identifier.uuidString,
                    "name": peripheral.name ?? "",
                    "serviceUuids": Array(serviceSet).sorted(),
                    "connectable": true,
                    "connectedToSystem": true,
                ]
                connectedPayloads.append(payload)
            }
        }

        manager.scanForPeripherals(
            withServices: pendingScanServices,
            options: [CBCentralManagerScanOptionAllowDuplicatesKey: true]
        )
        os_log(.info, log: bleLog, "Started CoreBluetooth scan (services: %{public}d)", pendingScanServices?.count ?? 0)
        return connectedPayloads
    }

    private func handleStopScan(completion: @escaping ([String: Any]) -> Void) {
        wantScanning = false
        pendingScanServices = nil
        pendingRetrieveServices = nil
        if let manager = centralManager, manager.isScanning {
            manager.stopScan()
            os_log(.info, log: bleLog, "Stopped CoreBluetooth scan")
        }
        completion(okResponse())
    }

    private func resolvePeripheral(deviceId: String) -> CBPeripheral? {
        guard let uuid = UUID(uuidString: deviceId) else { return nil }
        if let cached = discoveredPeripherals[uuid] {
            return cached
        }
        let manager = ensureCentralManager()
        if let retrieved = manager.retrievePeripherals(withIdentifiers: [uuid]).first {
            discoveredPeripherals[uuid] = retrieved
            return retrieved
        }
        return nil
    }

    private func whenCentralReady(timeoutSeconds: Double = 3.0, completion: @escaping (CBManagerState) -> Void) {
        let manager = ensureCentralManager()
        if manager.state != .unknown && manager.state != .resetting {
            completion(manager.state)
            return
        }

        let timeout = DispatchWorkItem { [weak self] in
            guard let self else { return }
            let waiters = self.pendingAvailabilityWaiters
            self.pendingAvailabilityWaiters.removeAll()
            let state = self.centralManager?.state ?? .unknown
            for waiter in waiters {
                waiter.completion(.success(state))
            }
        }
        queue.asyncAfter(deadline: .now() + timeoutSeconds, execute: timeout)
        pendingAvailabilityWaiters.append(
            PendingOperation(timeoutWork: timeout) { result in
                switch result {
                case .success(let state):
                    completion(state)
                case .failure:
                    completion(.unknown)
                }
            }
        )
    }

    private func handleConnect(message: [String: Any], completion: @escaping ([String: Any]) -> Void) {
        guard let deviceId = message["deviceId"] as? String else {
            completion(errorResponse(name: "NotFoundError", message: "Bluetooth peripheral not found."))
            return
        }

        // Wait briefly for CBCentralManager to transition out of `.unknown` on cold start
        // (e.g., when a page calls `getDevices()` -> `gatt.connect()` right after Safari launches).
        whenCentralReady(timeoutSeconds: 3.0) { [weak self] state in
            guard let self else {
                completion(errorResponse(name: "NetworkError", message: "PolyBLE native manager unavailable."))
                return
            }
            guard state == .poweredOn else {
                completion(errorResponse(name: "NetworkError", message: "Bluetooth adapter is not powered on (\(adapterStateString(state)))."))
                return
            }
            guard let peripheral = self.resolvePeripheral(deviceId: deviceId),
                  let manager = self.centralManager else {
                completion(errorResponse(name: "NotFoundError", message: "Bluetooth peripheral not found."))
                return
            }

            peripheral.delegate = self
            let pidString = peripheral.identifier.uuidString
            self.purgeStaleDisconnectEvents(for: pidString)
            if peripheral.state == .connected {
                completion(okResponse([
                    "connected": true,
                    "lastSeq": self.nextEventSeq,
                    "bootId": self.bootId,
                ]))
                return
            }

            let pid = peripheral.identifier
            let timeout = DispatchWorkItem { [weak self] in
                guard let self else { return }
                let waiters = self.pendingConnects.removeValue(forKey: pid) ?? []
                if !waiters.isEmpty {
                    manager.cancelPeripheralConnection(peripheral)
                    for waiter in waiters {
                        waiter.completion(.failure(BLEBridgeError(name: "NetworkError", message: "Timed out connecting to Bluetooth device.")))
                    }
                }
            }
            self.queue.asyncAfter(deadline: .now() + 15.0, execute: timeout)

            let op = PendingOperation<Void>(timeoutWork: timeout) { [weak self] result in
                switch result {
                case .success:
                    completion(okResponse([
                        "connected": true,
                        "lastSeq": self?.nextEventSeq ?? 0,
                        "bootId": self?.bootId ?? "",
                    ]))
                case .failure(let err):
                    completion(errorResponse(name: err.name, message: err.message))
                }
            }
            self.pendingConnects[pid, default: []].append(op)
            manager.connect(peripheral, options: nil)
        }
    }

    private func handleDisconnect(message: [String: Any], completion: @escaping ([String: Any]) -> Void) {
        guard let deviceId = message["deviceId"] as? String,
              let uuid = UUID(uuidString: deviceId) else {
            completion(okResponse())
            return
        }
        if let peripheral = discoveredPeripherals[uuid], let manager = centralManager {
            manager.cancelPeripheralConnection(peripheral)
        }
        failPendingOperations(for: uuid, error: BLEBridgeError(name: "NetworkError", message: "GATT Server is disconnected."))
        completion(okResponse())
    }

    private func connectedPeripheral(from message: [String: Any]) -> Result<CBPeripheral, BLEBridgeError> {
        guard let deviceId = message["deviceId"] as? String,
              let peripheral = resolvePeripheral(deviceId: deviceId) else {
            return .failure(BLEBridgeError(name: "NotFoundError", message: "Bluetooth peripheral not found."))
        }
        guard peripheral.state == .connected else {
            return .failure(BLEBridgeError(name: "NetworkError", message: "GATT Server is disconnected."))
        }
        peripheral.delegate = self
        return .success(peripheral)
    }

    private func handleGetPrimaryServices(message: [String: Any], completion: @escaping ([String: Any]) -> Void) {
        switch connectedPeripheral(from: message) {
        case .failure(let err):
            completion(errorResponse(name: err.name, message: err.message))
        case .success(let peripheral):
            let requestedUuid = (message["serviceUuid"] as? String)?.lowercased()
            let filterCBUUIDs: [CBUUID]? = requestedUuid.flatMap(makeCBUUID(from:)).map { [$0] }

            let formatServices: ([CBService]) -> [[String: Any]] = { services in
                services
                    .filter { svc in
                        guard let requestedUuid else { return true }
                        return svc.uuid.canonicalWebBluetoothString == requestedUuid
                    }
                    .map { svc in
                        [
                            "uuid": svc.uuid.canonicalWebBluetoothString,
                            "isPrimary": svc.isPrimary,
                        ]
                    }
            }

            if let cached = peripheral.services, !cached.isEmpty {
                let matched = formatServices(cached)
                if requestedUuid == nil || !matched.isEmpty {
                    completion(okResponse(["services": matched]))
                    return
                }
            }

            let pid = peripheral.identifier
            let timeout = DispatchWorkItem { [weak self] in
                guard let self else { return }
                let waiters = self.pendingServiceDiscoveries.removeValue(forKey: pid) ?? []
                for waiter in waiters {
                    waiter.completion(.failure(BLEBridgeError(name: "NetworkError", message: "Timed out discovering GATT services.")))
                }
            }
            queue.asyncAfter(deadline: .now() + 10.0, execute: timeout)
            pendingServiceDiscoveries[pid, default: []].append(
                PendingOperation(timeoutWork: timeout) { result in
                    switch result {
                    case .success(let services):
                        completion(okResponse(["services": formatServices(services)]))
                    case .failure(let err):
                        completion(errorResponse(name: err.name, message: err.message))
                    }
                }
            )
            peripheral.discoverServices(filterCBUUIDs)
        }
    }

    private func findService(_ peripheral: CBPeripheral, serviceUuid: String) -> CBService? {
        let target = serviceUuid.lowercased()
        return peripheral.services?.first { $0.uuid.canonicalWebBluetoothString == target }
    }

    private func findCharacteristic(_ peripheral: CBPeripheral, serviceUuid: String, characteristicUuid: String) -> CBCharacteristic? {
        guard let service = findService(peripheral, serviceUuid: serviceUuid) else { return nil }
        let target = characteristicUuid.lowercased()
        return service.characteristics?.first { $0.uuid.canonicalWebBluetoothString == target }
    }

    private func findDescriptor(
        _ peripheral: CBPeripheral,
        serviceUuid: String,
        characteristicUuid: String,
        descriptorUuid: String
    ) -> CBDescriptor? {
        guard let ch = findCharacteristic(peripheral, serviceUuid: serviceUuid, characteristicUuid: characteristicUuid) else {
            return nil
        }
        let target = descriptorUuid.lowercased()
        return ch.descriptors?.first { $0.uuid.canonicalWebBluetoothString == target }
    }

    private func handleGetIncludedServices(message: [String: Any], completion: @escaping ([String: Any]) -> Void) {
        switch connectedPeripheral(from: message) {
        case .failure(let err):
            completion(errorResponse(name: err.name, message: err.message))
        case .success(let peripheral):
            guard let serviceUuid = message["serviceUuid"] as? String,
                  let service = findService(peripheral, serviceUuid: serviceUuid) else {
                completion(errorResponse(name: "NotFoundError", message: "GATT Service not found."))
                return
            }
            let requestedUuid = (message["includedServiceUuid"] as? String)?.lowercased()
            let filterCBUUIDs = requestedUuid.flatMap(makeCBUUID(from:)).map { [$0] }
            let key = "\(peripheral.identifier.uuidString)|\(service.uuid.canonicalWebBluetoothString)"

            let timeout = DispatchWorkItem { [weak self] in
                guard let self else { return }
                let waiters = self.pendingIncludedServiceDiscoveries.removeValue(forKey: key) ?? []
                for waiter in waiters {
                    waiter.completion(.failure(BLEBridgeError(name: "NetworkError", message: "Timed out discovering included services.")))
                }
            }
            queue.asyncAfter(deadline: .now() + 10.0, execute: timeout)
            pendingIncludedServiceDiscoveries[key, default: []].append(
                PendingOperation(timeoutWork: timeout) { result in
                    switch result {
                    case .success(let services):
                        let list = services
                            .filter { requestedUuid == nil || $0.uuid.canonicalWebBluetoothString == requestedUuid }
                            .map { ["uuid": $0.uuid.canonicalWebBluetoothString, "isPrimary": $0.isPrimary] }
                        completion(okResponse(["services": list]))
                    case .failure(let err):
                        completion(errorResponse(name: err.name, message: err.message))
                    }
                }
            )
            peripheral.discoverIncludedServices(filterCBUUIDs, for: service)
        }
    }

    private func serializeCharacteristic(_ ch: CBCharacteristic) -> [String: Any] {
        let p = ch.properties
        return [
            "uuid": ch.uuid.canonicalWebBluetoothString,
            "properties": [
                "broadcast": p.contains(.broadcast),
                "read": p.contains(.read),
                "writeWithoutResponse": p.contains(.writeWithoutResponse),
                "write": p.contains(.write),
                "notify": p.contains(.notify),
                "indicate": p.contains(.indicate),
                "authenticatedSignedWrites": p.contains(.authenticatedSignedWrites),
                "reliableWrite": p.contains(.extendedProperties),
                "writableAuxiliaries": p.contains(.extendedProperties),
            ],
        ]
    }

    private func handleGetCharacteristics(message: [String: Any], completion: @escaping ([String: Any]) -> Void) {
        switch connectedPeripheral(from: message) {
        case .failure(let err):
            completion(errorResponse(name: err.name, message: err.message))
        case .success(let peripheral):
            guard let serviceUuid = message["serviceUuid"] as? String,
                  let service = findService(peripheral, serviceUuid: serviceUuid) else {
                completion(errorResponse(name: "NotFoundError", message: "GATT Service not found."))
                return
            }
            let requestedUuid = (message["characteristicUuid"] as? String)?.lowercased()
            let filterCBUUIDs = requestedUuid.flatMap(makeCBUUID(from:)).map { [$0] }

            let formatChars: ([CBCharacteristic]) -> [[String: Any]] = { chars in
                chars
                    .filter { requestedUuid == nil || $0.uuid.canonicalWebBluetoothString == requestedUuid }
                    .map(self.serializeCharacteristic)
            }

            if let cached = service.characteristics, !cached.isEmpty {
                let matched = formatChars(cached)
                if requestedUuid == nil || !matched.isEmpty {
                    completion(okResponse(["characteristics": matched]))
                    return
                }
            }

            let key = "\(peripheral.identifier.uuidString)|\(service.uuid.canonicalWebBluetoothString)"
            let timeout = DispatchWorkItem { [weak self] in
                guard let self else { return }
                let waiters = self.pendingCharacteristicDiscoveries.removeValue(forKey: key) ?? []
                for waiter in waiters {
                    waiter.completion(.failure(BLEBridgeError(name: "NetworkError", message: "Timed out discovering GATT characteristics.")))
                }
            }
            queue.asyncAfter(deadline: .now() + 10.0, execute: timeout)
            pendingCharacteristicDiscoveries[key, default: []].append(
                PendingOperation(timeoutWork: timeout) { result in
                    switch result {
                    case .success(let chars):
                        completion(okResponse(["characteristics": formatChars(chars)]))
                    case .failure(let err):
                        completion(errorResponse(name: err.name, message: err.message))
                    }
                }
            )
            peripheral.discoverCharacteristics(filterCBUUIDs, for: service)
        }
    }

    private func charKey(_ peripheral: CBPeripheral, _ characteristic: CBCharacteristic) -> String {
        let svcUuid = characteristic.service?.uuid.canonicalWebBluetoothString ?? ""
        return "\(peripheral.identifier.uuidString)|\(svcUuid)|\(characteristic.uuid.canonicalWebBluetoothString)"
    }

    private func descriptorKey(_ peripheral: CBPeripheral, _ descriptor: CBDescriptor) -> String {
        let svcUuid = descriptor.characteristic?.service?.uuid.canonicalWebBluetoothString ?? ""
        let chUuid = descriptor.characteristic?.uuid.canonicalWebBluetoothString ?? ""
        return "\(peripheral.identifier.uuidString)|\(svcUuid)|\(chUuid)|\(descriptor.uuid.canonicalWebBluetoothString)"
    }

    private func handleReadCharacteristic(message: [String: Any], completion: @escaping ([String: Any]) -> Void) {
        switch connectedPeripheral(from: message) {
        case .failure(let err):
            completion(errorResponse(name: err.name, message: err.message))
        case .success(let peripheral):
            guard let serviceUuid = message["serviceUuid"] as? String,
                  let charUuid = message["characteristicUuid"] as? String,
                  let ch = findCharacteristic(peripheral, serviceUuid: serviceUuid, characteristicUuid: charUuid) else {
                completion(errorResponse(name: "NotFoundError", message: "GATT Characteristic not found."))
                return
            }
            guard ch.properties.contains(.read) else {
                completion(errorResponse(name: "NotSupportedError", message: "GATT operation not permitted: characteristic is not readable."))
                return
            }

            let key = charKey(peripheral, ch)
            let timeout = DispatchWorkItem { [weak self] in
                guard let self else { return }
                let waiters = self.pendingCharacteristicReads.removeValue(forKey: key) ?? []
                for waiter in waiters {
                    waiter.completion(.failure(BLEBridgeError(name: "NetworkError", message: "Timed out reading characteristic value.")))
                }
            }
            queue.asyncAfter(deadline: .now() + 10.0, execute: timeout)
            pendingCharacteristicReads[key, default: []].append(
                PendingOperation(timeoutWork: timeout) { result in
                    switch result {
                    case .success(let data):
                        completion(okResponse(["valueBase64": data.base64EncodedString()]))
                    case .failure(let err):
                        completion(errorResponse(name: err.name, message: err.message))
                    }
                }
            )
            peripheral.readValue(for: ch)
        }
    }

    private func handleWriteCharacteristic(message: [String: Any], completion: @escaping ([String: Any]) -> Void) {
        switch connectedPeripheral(from: message) {
        case .failure(let err):
            completion(errorResponse(name: err.name, message: err.message))
        case .success(let peripheral):
            guard let serviceUuid = message["serviceUuid"] as? String,
                  let charUuid = message["characteristicUuid"] as? String,
                  let ch = findCharacteristic(peripheral, serviceUuid: serviceUuid, characteristicUuid: charUuid) else {
                completion(errorResponse(name: "NotFoundError", message: "GATT Characteristic not found."))
                return
            }
            let valueBase64 = (message["valueBase64"] as? String) ?? ""
            guard let data = Data(base64Encoded: valueBase64) else {
                completion(errorResponse(name: "TypeError", message: "Invalid base64 payload for writeCharacteristic."))
                return
            }

            let requestedWithResponse = (message["withResponse"] as? Bool) ?? true
            let writeType: CBCharacteristicWriteType
            if requestedWithResponse {
                if ch.properties.contains(.write) {
                    writeType = .withResponse
                } else if ch.properties.contains(.writeWithoutResponse) {
                    writeType = .withoutResponse
                } else {
                    completion(errorResponse(name: "NotSupportedError", message: "GATT operation not permitted: characteristic is not writable."))
                    return
                }
            } else {
                if ch.properties.contains(.writeWithoutResponse) {
                    writeType = .withoutResponse
                } else {
                    completion(errorResponse(name: "NotSupportedError", message: "GATT operation not permitted: characteristic does not support writeWithoutResponse."))
                    return
                }
            }

            if writeType == .withoutResponse {
                if peripheral.canSendWriteWithoutResponse {
                    peripheral.writeValue(data, for: ch, type: .withoutResponse)
                    completion(okResponse())
                    return
                }

                // Wait briefly for CoreBluetooth TX buffer availability
                let pid = peripheral.identifier
                let timeout = DispatchWorkItem { [weak self] in
                    guard let self else { return }
                    let waiters = self.pendingWriteWithoutResponse.removeValue(forKey: pid) ?? []
                    for waiter in waiters {
                        waiter.completion(.failure(BLEBridgeError(name: "NetworkError", message: "Timed out waiting for BLE write buffer.")))
                    }
                }
                queue.asyncAfter(deadline: .now() + 5.0, execute: timeout)
                pendingWriteWithoutResponse[pid, default: []].append(
                    PendingOperation(timeoutWork: timeout) { result in
                        switch result {
                        case .success:
                            peripheral.writeValue(data, for: ch, type: .withoutResponse)
                            completion(okResponse())
                        case .failure(let err):
                            completion(errorResponse(name: err.name, message: err.message))
                        }
                    }
                )
                return
            }

            let key = charKey(peripheral, ch)
            let timeout = DispatchWorkItem { [weak self] in
                guard let self else { return }
                let waiters = self.pendingCharacteristicWrites.removeValue(forKey: key) ?? []
                for waiter in waiters {
                    waiter.completion(.failure(BLEBridgeError(name: "NetworkError", message: "Timed out writing characteristic value.")))
                }
            }
            queue.asyncAfter(deadline: .now() + 10.0, execute: timeout)
            pendingCharacteristicWrites[key, default: []].append(
                PendingOperation(timeoutWork: timeout) { result in
                    switch result {
                    case .success:
                        completion(okResponse())
                    case .failure(let err):
                        completion(errorResponse(name: err.name, message: err.message))
                    }
                }
            )
            peripheral.writeValue(data, for: ch, type: .withResponse)
        }
    }

    private func handleSetNotifications(message: [String: Any], completion: @escaping ([String: Any]) -> Void) {
        switch connectedPeripheral(from: message) {
        case .failure(let err):
            completion(errorResponse(name: err.name, message: err.message))
        case .success(let peripheral):
            guard let serviceUuid = message["serviceUuid"] as? String,
                  let charUuid = message["characteristicUuid"] as? String,
                  let ch = findCharacteristic(peripheral, serviceUuid: serviceUuid, characteristicUuid: charUuid) else {
                completion(errorResponse(name: "NotFoundError", message: "GATT Characteristic not found."))
                return
            }
            let enabled = (message["enabled"] as? Bool) ?? true
            if enabled && !ch.properties.contains(.notify) && !ch.properties.contains(.indicate) {
                completion(errorResponse(name: "NotSupportedError", message: "Characteristic does not support notifications or indications."))
                return
            }
            if ch.isNotifying == enabled {
                completion(okResponse())
                return
            }

            let key = charKey(peripheral, ch)
            let timeout = DispatchWorkItem { [weak self] in
                guard let self else { return }
                let waiters = self.pendingNotificationChanges.removeValue(forKey: key) ?? []
                for waiter in waiters {
                    waiter.completion(.failure(BLEBridgeError(name: "NetworkError", message: "Timed out updating characteristic notification state.")))
                }
            }
            queue.asyncAfter(deadline: .now() + 10.0, execute: timeout)
            pendingNotificationChanges[key, default: []].append(
                PendingOperation(timeoutWork: timeout) { result in
                    switch result {
                    case .success:
                        completion(okResponse())
                    case .failure(let err):
                        completion(errorResponse(name: err.name, message: err.message))
                    }
                }
            )
            peripheral.setNotifyValue(enabled, for: ch)
        }
    }

    private func handleGetDescriptors(message: [String: Any], completion: @escaping ([String: Any]) -> Void) {
        switch connectedPeripheral(from: message) {
        case .failure(let err):
            completion(errorResponse(name: err.name, message: err.message))
        case .success(let peripheral):
            guard let serviceUuid = message["serviceUuid"] as? String,
                  let charUuid = message["characteristicUuid"] as? String,
                  let ch = findCharacteristic(peripheral, serviceUuid: serviceUuid, characteristicUuid: charUuid) else {
                completion(errorResponse(name: "NotFoundError", message: "GATT Characteristic not found."))
                return
            }
            let requestedUuid = (message["descriptorUuid"] as? String)?.lowercased()
            let formatDescriptors: ([CBDescriptor]) -> [[String: Any]] = { descriptors in
                descriptors
                    .filter { requestedUuid == nil || $0.uuid.canonicalWebBluetoothString == requestedUuid }
                    .map { ["uuid": $0.uuid.canonicalWebBluetoothString] }
            }

            if let cached = ch.descriptors, !cached.isEmpty {
                let matched = formatDescriptors(cached)
                if requestedUuid == nil || !matched.isEmpty {
                    completion(okResponse(["descriptors": matched]))
                    return
                }
            }

            let key = charKey(peripheral, ch)
            let timeout = DispatchWorkItem { [weak self] in
                guard let self else { return }
                let waiters = self.pendingDescriptorDiscoveries.removeValue(forKey: key) ?? []
                for waiter in waiters {
                    waiter.completion(.failure(BLEBridgeError(name: "NetworkError", message: "Timed out discovering descriptors.")))
                }
            }
            queue.asyncAfter(deadline: .now() + 10.0, execute: timeout)
            pendingDescriptorDiscoveries[key, default: []].append(
                PendingOperation(timeoutWork: timeout) { result in
                    switch result {
                    case .success(let descriptors):
                        completion(okResponse(["descriptors": formatDescriptors(descriptors)]))
                    case .failure(let err):
                        completion(errorResponse(name: err.name, message: err.message))
                    }
                }
            )
            peripheral.discoverDescriptors(for: ch)
        }
    }

    private func descriptorValueToData(_ value: Any?) -> Data {
        if let data = value as? Data {
            return data
        }
        if let str = value as? String {
            return Data(str.utf8)
        }
        if let num = value as? NSNumber {
            var val = num.uint16Value.littleEndian
            return Data(bytes: &val, count: MemoryLayout<UInt16>.size)
        }
        if let cbuuid = value as? CBUUID {
            return cbuuid.data
        }
        return Data()
    }

    private func handleReadDescriptor(message: [String: Any], completion: @escaping ([String: Any]) -> Void) {
        switch connectedPeripheral(from: message) {
        case .failure(let err):
            completion(errorResponse(name: err.name, message: err.message))
        case .success(let peripheral):
            guard let serviceUuid = message["serviceUuid"] as? String,
                  let charUuid = message["characteristicUuid"] as? String,
                  let descUuid = message["descriptorUuid"] as? String,
                  let desc = findDescriptor(peripheral, serviceUuid: serviceUuid, characteristicUuid: charUuid, descriptorUuid: descUuid) else {
                completion(errorResponse(name: "NotFoundError", message: "GATT Descriptor not found."))
                return
            }

            let key = descriptorKey(peripheral, desc)
            let timeout = DispatchWorkItem { [weak self] in
                guard let self else { return }
                let waiters = self.pendingDescriptorReads.removeValue(forKey: key) ?? []
                for waiter in waiters {
                    waiter.completion(.failure(BLEBridgeError(name: "NetworkError", message: "Timed out reading descriptor value.")))
                }
            }
            queue.asyncAfter(deadline: .now() + 10.0, execute: timeout)
            pendingDescriptorReads[key, default: []].append(
                PendingOperation(timeoutWork: timeout) { result in
                    switch result {
                    case .success(let data):
                        completion(okResponse(["valueBase64": data.base64EncodedString()]))
                    case .failure(let err):
                        completion(errorResponse(name: err.name, message: err.message))
                    }
                }
            )
            peripheral.readValue(for: desc)
        }
    }

    private func handleWriteDescriptor(message: [String: Any], completion: @escaping ([String: Any]) -> Void) {
        switch connectedPeripheral(from: message) {
        case .failure(let err):
            completion(errorResponse(name: err.name, message: err.message))
        case .success(let peripheral):
            guard let serviceUuid = message["serviceUuid"] as? String,
                  let charUuid = message["characteristicUuid"] as? String,
                  let descUuid = message["descriptorUuid"] as? String,
                  let desc = findDescriptor(peripheral, serviceUuid: serviceUuid, characteristicUuid: charUuid, descriptorUuid: descUuid) else {
                completion(errorResponse(name: "NotFoundError", message: "GATT Descriptor not found."))
                return
            }
            let valueBase64 = (message["valueBase64"] as? String) ?? ""
            guard let data = Data(base64Encoded: valueBase64) else {
                completion(errorResponse(name: "TypeError", message: "Invalid base64 payload for writeDescriptor."))
                return
            }

            let key = descriptorKey(peripheral, desc)
            let timeout = DispatchWorkItem { [weak self] in
                guard let self else { return }
                let waiters = self.pendingDescriptorWrites.removeValue(forKey: key) ?? []
                for waiter in waiters {
                    waiter.completion(.failure(BLEBridgeError(name: "NetworkError", message: "Timed out writing descriptor value.")))
                }
            }
            queue.asyncAfter(deadline: .now() + 10.0, execute: timeout)
            pendingDescriptorWrites[key, default: []].append(
                PendingOperation(timeoutWork: timeout) { result in
                    switch result {
                    case .success:
                        completion(okResponse())
                    case .failure(let err):
                        completion(errorResponse(name: err.name, message: err.message))
                    }
                }
            )
            peripheral.writeValue(data, for: desc)
        }
    }

    // MARK: - Event Queue & Long-Polling

    private func purgeStaleDisconnectEvents(for deviceId: String) {
        eventQueue.removeAll { item in
            (item.payload["type"] as? String) == "deviceDisconnected"
                && (item.payload["deviceId"] as? String) == deviceId
        }
    }

    private func handlePollEvents(message: [String: Any], completion: @escaping ([String: Any]) -> Void) {
        let rawSinceSeq = (message["sinceSeq"] as? Int) ?? -1
        let clientBootId = message["bootId"] as? String
        let rawTimeoutMs = (message["timeoutMs"] as? Int) ?? 12000
        let timeoutMs = max(100, min(25000, rawTimeoutMs))

        // If the JS background event page just woke up (sinceSeq < 0), or the native process
        // restarted (bootId changed), or cursor jumped ahead of nextEventSeq, do NOT replay stale
        // historical events (such as old deviceDisconnected events from previous tabs).
        let isStaleCursor =
            rawSinceSeq < 0
            || (clientBootId != nil && !clientBootId!.isEmpty && clientBootId != bootId)
            || rawSinceSeq > nextEventSeq

        let effectiveSinceSeq = isStaleCursor ? nextEventSeq : rawSinceSeq

        let pending = eventQueue.filter { $0.seq > effectiveSinceSeq }
        if !pending.isEmpty {
            completion(okResponse([
                "events": pending.map(\.payload),
                "lastSeq": nextEventSeq,
                "bootId": bootId,
            ]))
            return
        }

        // Complete any superseded poll cleanly so NSExtensionContext never leaks
        if let previous = activePollWaiter {
            previous.timeoutWork.cancel()
            activePollWaiter = nil
            previous.completion(okResponse([
                "events": [],
                "lastSeq": nextEventSeq,
                "bootId": bootId,
            ]))
        }

        let timeoutWork = DispatchWorkItem { [weak self] in
            guard let self, let waiter = self.activePollWaiter else { return }
            self.activePollWaiter = nil
            waiter.completion(okResponse([
                "events": [],
                "lastSeq": self.nextEventSeq,
                "bootId": self.bootId,
            ]))
        }
        queue.asyncAfter(deadline: .now() + .milliseconds(timeoutMs), execute: timeoutWork)

        activePollWaiter = PollWaiter(
            sinceSeq: effectiveSinceSeq,
            timeoutWork: timeoutWork,
            completion: completion
        )
    }

    private func enqueueEvent(_ body: [String: Any]) {
        nextEventSeq += 1
        var payload = body
        payload["seq"] = nextEventSeq
        eventQueue.append(QueuedEvent(seq: nextEventSeq, payload: payload))
        if eventQueue.count > maxBufferedEvents {
            eventQueue.removeFirst(eventQueue.count - maxBufferedEvents)
        }

        if let waiter = activePollWaiter {
            let deliverable = eventQueue.filter { $0.seq > waiter.sinceSeq }
            if !deliverable.isEmpty {
                waiter.timeoutWork.cancel()
                activePollWaiter = nil
                waiter.completion(okResponse([
                    "events": deliverable.map(\.payload),
                    "lastSeq": nextEventSeq,
                    "bootId": bootId,
                ]))
            }
        }
    }

    private func failPendingOperations(for uuid: UUID, error: BLEBridgeError) {
        let prefix = "\(uuid.uuidString)|"

        func drain<T>(_ dict: inout [UUID: [PendingOperation<T>]]) {
            if let list = dict.removeValue(forKey: uuid) {
                for op in list {
                    op.timeoutWork.cancel()
                    op.completion(.failure(error))
                }
            }
        }

        func drainStringKeyed<T>(_ dict: inout [String: [PendingOperation<T>]]) {
            let keys = dict.keys.filter { $0.hasPrefix(prefix) }
            for key in keys {
                if let list = dict.removeValue(forKey: key) {
                    for op in list {
                        op.timeoutWork.cancel()
                        op.completion(.failure(error))
                    }
                }
            }
        }

        drain(&pendingConnects)
        drain(&pendingServiceDiscoveries)
        drain(&pendingWriteWithoutResponse)
        drainStringKeyed(&pendingIncludedServiceDiscoveries)
        drainStringKeyed(&pendingCharacteristicDiscoveries)
        drainStringKeyed(&pendingCharacteristicReads)
        drainStringKeyed(&pendingCharacteristicWrites)
        drainStringKeyed(&pendingNotificationChanges)
        drainStringKeyed(&pendingDescriptorDiscoveries)
        drainStringKeyed(&pendingDescriptorReads)
        drainStringKeyed(&pendingDescriptorWrites)
    }

    // MARK: - CBCentralManagerDelegate

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        let stateStr = adapterStateString(central.state)
        os_log(.info, log: bleLog, "CBCentralManager state changed: %{public}@", stateStr)

        if !pendingAvailabilityWaiters.isEmpty {
            let waiters = pendingAvailabilityWaiters
            pendingAvailabilityWaiters.removeAll()
            for waiter in waiters {
                waiter.timeoutWork.cancel()
                waiter.completion(.success(central.state))
            }
        }

        enqueueEvent([
            "type": "adapterStateChanged",
            "state": stateStr,
        ])

        if central.state == .poweredOn && wantScanning {
            let connected = beginHardwareScan(manager: central)
            for dev in connected {
                enqueueEvent([
                    "type": "deviceDiscovered",
                    "device": dev,
                ])
            }
        }
    }

    func centralManager(
        _ central: CBCentralManager,
        didDiscover peripheral: CBPeripheral,
        advertisementData: [String: Any],
        rssi RSSI: NSNumber
    ) {
        let pid = peripheral.identifier
        discoveredPeripherals[pid] = peripheral

        var serviceSet = Set<String>()
        for key in [
            CBAdvertisementDataServiceUUIDsKey,
            CBAdvertisementDataOverflowServiceUUIDsKey,
            CBAdvertisementDataSolicitedServiceUUIDsKey,
        ] {
            if let uuids = advertisementData[key] as? [CBUUID] {
                for u in uuids {
                    serviceSet.insert(u.canonicalWebBluetoothString)
                }
            }
        }

        let sortedServices = Array(serviceSet).sorted()
        let localName = advertisementData[CBAdvertisementDataLocalNameKey] as? String
        let peripheralName = peripheral.name
        let signature = "\(peripheralName ?? "")|\(localName ?? "")|\(sortedServices.joined(separator: ","))"
        let now = Date().timeIntervalSinceReferenceDate

        if let prevTime = lastAdvertisedAt[pid],
           let prevSig = lastAdvertisedSignature[pid],
           prevSig == signature,
           now - prevTime < 0.4 {
            return
        }
        lastAdvertisedAt[pid] = now
        lastAdvertisedSignature[pid] = signature

        var deviceDict: [String: Any] = [
            "id": pid.uuidString,
            "serviceUuids": sortedServices,
        ]
        if let peripheralName, !peripheralName.isEmpty {
            deviceDict["name"] = peripheralName
        }
        if let localName, !localName.isEmpty {
            deviceDict["localName"] = localName
        }
        let rssiInt = RSSI.intValue
        if rssiInt != 127 {
            deviceDict["rssi"] = rssiInt
        }
        if let txPower = advertisementData[CBAdvertisementDataTxPowerLevelKey] as? NSNumber {
            deviceDict["txPowerLevel"] = txPower.intValue
        }
        if let connectable = advertisementData[CBAdvertisementDataIsConnectable] as? NSNumber {
            deviceDict["connectable"] = connectable.boolValue
        }
        if let mfgData = advertisementData[CBAdvertisementDataManufacturerDataKey] as? Data, mfgData.count >= 2 {
            let companyId = Int(mfgData[0]) | (Int(mfgData[1]) << 8)
            let payload = mfgData.dropFirst(2)
            deviceDict["manufacturerData"] = [
                [
                    "companyIdentifier": companyId,
                    "dataBase64": Data(payload).base64EncodedString(),
                ],
            ]
        }
        if let svcDataMap = advertisementData[CBAdvertisementDataServiceDataKey] as? [CBUUID: Data], !svcDataMap.isEmpty {
            var encoded: [String: String] = [:]
            for (uuid, data) in svcDataMap {
                encoded[uuid.canonicalWebBluetoothString] = data.base64EncodedString()
            }
            deviceDict["serviceData"] = encoded
        }

        enqueueEvent([
            "type": "deviceDiscovered",
            "device": deviceDict,
        ])
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        let pid = peripheral.identifier
        peripheral.delegate = self
        purgeStaleDisconnectEvents(for: pid.uuidString)
        if let waiters = pendingConnects.removeValue(forKey: pid) {
            for waiter in waiters {
                waiter.timeoutWork.cancel()
                waiter.completion(.success(()))
            }
        }
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        let pid = peripheral.identifier
        let msg = error?.localizedDescription ?? "Failed to connect to Bluetooth device."
        if let waiters = pendingConnects.removeValue(forKey: pid) {
            for waiter in waiters {
                waiter.timeoutWork.cancel()
                waiter.completion(.failure(BLEBridgeError(name: "NetworkError", message: msg)))
            }
        }
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        let pid = peripheral.identifier
        failPendingOperations(
            for: pid,
            error: BLEBridgeError(
                name: "NetworkError",
                message: error?.localizedDescription ?? "Bluetooth device disconnected."
            )
        )
        enqueueEvent([
            "type": "deviceDisconnected",
            "deviceId": pid.uuidString,
            "reason": error?.localizedDescription ?? "",
        ])
    }

    // MARK: - CBPeripheralDelegate

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        let pid = peripheral.identifier
        guard let waiters = pendingServiceDiscoveries.removeValue(forKey: pid) else { return }
        for waiter in waiters {
            waiter.timeoutWork.cancel()
            if let error {
                waiter.completion(.failure(BLEBridgeError(name: "NetworkError", message: error.localizedDescription)))
            } else {
                waiter.completion(.success(peripheral.services ?? []))
            }
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverIncludedServicesFor service: CBService, error: Error?) {
        let key = "\(peripheral.identifier.uuidString)|\(service.uuid.canonicalWebBluetoothString)"
        guard let waiters = pendingIncludedServiceDiscoveries.removeValue(forKey: key) else { return }
        for waiter in waiters {
            waiter.timeoutWork.cancel()
            if let error {
                waiter.completion(.failure(BLEBridgeError(name: "NetworkError", message: error.localizedDescription)))
            } else {
                waiter.completion(.success(service.includedServices ?? []))
            }
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        let key = "\(peripheral.identifier.uuidString)|\(service.uuid.canonicalWebBluetoothString)"
        guard let waiters = pendingCharacteristicDiscoveries.removeValue(forKey: key) else { return }
        for waiter in waiters {
            waiter.timeoutWork.cancel()
            if let error {
                waiter.completion(.failure(BLEBridgeError(name: "NetworkError", message: error.localizedDescription)))
            } else {
                waiter.completion(.success(service.characteristics ?? []))
            }
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        let key = charKey(peripheral, characteristic)
        let data = characteristic.value ?? Data()

        // If a pending `readValue()` requested this update, resolve it without emitting a
        // duplicate notification event (the JS polyfill dispatches `characteristicvaluechanged`).
        if var waiters = pendingCharacteristicReads[key], !waiters.isEmpty {
            let waiter = waiters.removeFirst()
            if waiters.isEmpty {
                pendingCharacteristicReads.removeValue(forKey: key)
            } else {
                pendingCharacteristicReads[key] = waiters
            }
            waiter.timeoutWork.cancel()
            if let error {
                waiter.completion(.failure(BLEBridgeError(name: "NetworkError", message: error.localizedDescription)))
            } else {
                waiter.completion(.success(data))
            }
            return
        }

        if error == nil, let serviceUuid = characteristic.service?.uuid.canonicalWebBluetoothString {
            enqueueEvent([
                "type": "characteristicValueChanged",
                "deviceId": peripheral.identifier.uuidString,
                "serviceUuid": serviceUuid,
                "characteristicUuid": characteristic.uuid.canonicalWebBluetoothString,
                "valueBase64": data.base64EncodedString(),
            ])
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
        let key = charKey(peripheral, characteristic)
        guard var waiters = pendingCharacteristicWrites[key], !waiters.isEmpty else { return }
        let waiter = waiters.removeFirst()
        if waiters.isEmpty {
            pendingCharacteristicWrites.removeValue(forKey: key)
        } else {
            pendingCharacteristicWrites[key] = waiters
        }
        waiter.timeoutWork.cancel()
        if let error {
            waiter.completion(.failure(BLEBridgeError(name: "NetworkError", message: error.localizedDescription)))
        } else {
            waiter.completion(.success(()))
        }
    }

    func peripheralIsReady(toSendWriteWithoutResponse peripheral: CBPeripheral) {
        let pid = peripheral.identifier
        guard var waiters = pendingWriteWithoutResponse[pid], !waiters.isEmpty else { return }
        let waiter = waiters.removeFirst()
        if waiters.isEmpty {
            pendingWriteWithoutResponse.removeValue(forKey: pid)
        } else {
            pendingWriteWithoutResponse[pid] = waiters
        }
        waiter.timeoutWork.cancel()
        waiter.completion(.success(()))
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        let key = charKey(peripheral, characteristic)
        guard let waiters = pendingNotificationChanges.removeValue(forKey: key) else { return }
        for waiter in waiters {
            waiter.timeoutWork.cancel()
            if let error {
                waiter.completion(.failure(BLEBridgeError(name: "NetworkError", message: describeBLEError(error))))
            } else {
                waiter.completion(.success(()))
            }
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverDescriptorsFor characteristic: CBCharacteristic, error: Error?) {
        let key = charKey(peripheral, characteristic)
        guard let waiters = pendingDescriptorDiscoveries.removeValue(forKey: key) else { return }
        for waiter in waiters {
            waiter.timeoutWork.cancel()
            if let error {
                waiter.completion(.failure(BLEBridgeError(name: "NetworkError", message: error.localizedDescription)))
            } else {
                waiter.completion(.success(characteristic.descriptors ?? []))
            }
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor descriptor: CBDescriptor, error: Error?) {
        let key = descriptorKey(peripheral, descriptor)
        guard var waiters = pendingDescriptorReads[key], !waiters.isEmpty else { return }
        let waiter = waiters.removeFirst()
        if waiters.isEmpty {
            pendingDescriptorReads.removeValue(forKey: key)
        } else {
            pendingDescriptorReads[key] = waiters
        }
        waiter.timeoutWork.cancel()
        if let error {
            waiter.completion(.failure(BLEBridgeError(name: "NetworkError", message: error.localizedDescription)))
        } else {
            waiter.completion(.success(descriptorValueToData(descriptor.value)))
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor descriptor: CBDescriptor, error: Error?) {
        let key = descriptorKey(peripheral, descriptor)
        guard var waiters = pendingDescriptorWrites[key], !waiters.isEmpty else { return }
        let waiter = waiters.removeFirst()
        if waiters.isEmpty {
            pendingDescriptorWrites.removeValue(forKey: key)
        } else {
            pendingDescriptorWrites[key] = waiters
        }
        waiter.timeoutWork.cancel()
        if let error {
            waiter.completion(.failure(BLEBridgeError(name: "NetworkError", message: error.localizedDescription)))
        } else {
            waiter.completion(.success(()))
        }
    }
}
