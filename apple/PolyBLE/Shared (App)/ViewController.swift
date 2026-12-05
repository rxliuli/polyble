//
//  ViewController.swift
//  PolyBLE — Shared (App)
//
//  Containing app UI for macOS & iOS: guides Safari extension activation and
//  allows pre-authorizing CoreBluetooth access cleanly.
//

import CoreBluetooth
import WebKit

#if os(iOS)
import UIKit
typealias PlatformViewController = UIViewController
#elseif os(macOS)
import Cocoa
import SafariServices
typealias PlatformViewController = NSViewController
#endif

let extensionBundleIdentifier = "com.rxliuli.polyble.Extension"
let githubRepositoryURL = URL(string: "https://github.com/rxliuli/polyble")!

class ViewController: PlatformViewController, WKNavigationDelegate, WKScriptMessageHandler, CBCentralManagerDelegate {

    @IBOutlet var webView: WKWebView!
    private var centralManager: CBCentralManager?

    override func viewDidLoad() {
        super.viewDidLoad()

        self.webView.navigationDelegate = self

#if os(iOS)
        self.webView.scrollView.isScrollEnabled = true
#endif

        self.webView.configuration.userContentController.add(self, name: "controller")

        if let htmlUrl = Bundle.main.url(forResource: "Main", withExtension: "html"),
           let resourceUrl = Bundle.main.resourceURL {
            self.webView.loadFileURL(htmlUrl, allowingReadAccessTo: resourceUrl)
        }
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        if let url = navigationAction.request.url,
           let scheme = url.scheme?.lowercased(),
           scheme == "https" || scheme == "http" {
            openExternalURL(url)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    private func openExternalURL(_ url: URL) {
#if os(macOS)
        NSWorkspace.shared.open(url)
#elseif os(iOS)
        UIApplication.shared.open(url)
#endif
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
#if os(iOS)
        webView.evaluateJavaScript("show('ios')")
#elseif os(macOS)
        webView.evaluateJavaScript("show('mac')")

        SFSafariExtensionManager.getStateOfSafariExtension(withIdentifier: extensionBundleIdentifier) { (state, error) in
            guard let state = state, error == nil else {
                return
            }
            let enabled = state.isEnabled
            DispatchQueue.main.async {
                if #available(macOS 13, *) {
                    webView.evaluateJavaScript("show('mac', \(enabled), true)")
                } else {
                    webView.evaluateJavaScript("show('mac', \(enabled), false)")
                }
            }
        }
#endif
        pushBluetoothStatus()
    }

    private func bluetoothStatusTuple() -> (auth: String, state: String) {
        let auth: String
        switch CBCentralManager.authorization {
        case .allowedAlways: auth = "allowed"
        case .denied: auth = "denied"
        case .restricted: auth = "restricted"
        case .notDetermined: auth = "notDetermined"
        @unknown default: auth = "unknown"
        }

        let state: String
        if let central = centralManager {
            switch central.state {
            case .poweredOn: state = "poweredOn"
            case .poweredOff: state = "poweredOff"
            case .unauthorized: state = "unauthorized"
            case .unsupported: state = "unsupported"
            case .resetting: state = "resetting"
            case .unknown: state = "unknown"
            @unknown default: state = "unknown"
            }
        } else {
            state = "unknown"
        }
        return (auth, state)
    }

    private func pushBluetoothStatus() {
        let status = bluetoothStatusTuple()
        webView?.evaluateJavaScript("updateBluetoothStatus('\(status.auth)', '\(status.state)')")
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let command = message.body as? String else { return }

        if command == "request-bluetooth" {
            if centralManager == nil {
                centralManager = CBCentralManager(
                    delegate: self,
                    queue: nil,
                    options: [CBCentralManagerOptionShowPowerAlertKey: true]
                )
            }
            pushBluetoothStatus()
            return
        }

        if command == "open-github" {
            openExternalURL(githubRepositoryURL)
            return
        }

#if os(macOS)
        if command == "open-preferences" {
            SFSafariApplication.showPreferencesForExtension(withIdentifier: extensionBundleIdentifier) { error in
                guard error == nil else { return }
                DispatchQueue.main.async {
                    NSApp.terminate(self)
                }
            }
        }
#elseif os(iOS)
        if command == "open-settings", let url = URL(string: UIApplication.openSettingsURLString) {
            UIApplication.shared.open(url)
        }
#endif
    }

    nonisolated func centralManagerDidUpdateState(_ central: CBCentralManager) {
        Task { @MainActor [weak self] in
            self?.pushBluetoothStatus()
        }
    }
}
