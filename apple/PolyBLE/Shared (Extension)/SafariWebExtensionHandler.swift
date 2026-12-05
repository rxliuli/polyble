//
//  SafariWebExtensionHandler.swift
//  PolyBLE — Shared (Extension)
//
//  Bridges `browser.runtime.sendNativeMessage` requests from the Safari Web Extension
//  to `BLEBridgeManager` (CoreBluetooth).
//

import Foundation
import SafariServices
import os.log

private let handlerLog = OSLog(subsystem: "com.rxliuli.polyble", category: "SafariHandler")

private func completeExtensionRequest(_ context: NSExtensionContext, body: [String: Any]) {
    let response = NSExtensionItem()
    if #available(iOS 15.0, macOS 11.0, *) {
        response.userInfo = [SFExtensionMessageKey: body]
    } else {
        response.userInfo = ["message": body]
    }
    context.completeRequest(returningItems: [response], completionHandler: nil)
}

class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {
    func beginRequest(with context: NSExtensionContext) {
        let request = context.inputItems.first as? NSExtensionItem

        let rawMessage: Any?
        if #available(iOS 15.0, macOS 11.0, *) {
            rawMessage = request?.userInfo?[SFExtensionMessageKey]
        } else {
            rawMessage = request?.userInfo?["message"]
        }

        guard let payload = rawMessage as? [String: Any] else {
            os_log(.error, log: handlerLog, "Received non-dictionary native message")
            completeExtensionRequest(context, body: [
                "ok": false,
                "error": [
                    "name": "TypeError",
                    "message": "Invalid message format sent to PolyBLE native bridge.",
                ],
            ])
            return
        }

        BLEBridgeManager.shared.handle(message: payload) { responseBody in
            completeExtensionRequest(context, body: responseBody)
        }
    }
}
