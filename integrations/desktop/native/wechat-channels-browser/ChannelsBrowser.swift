import Cocoa
import WebKit

@MainActor
final class ChannelsBrowser: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate {
    private let profile: UUID
    private let probe: String
    private let entry = URL(string: "https://channels.weixin.qq.com/platform/")!
    private var window: NSWindow?
    private var browser: WKWebView?
    private var timer: Timer?
    private var previous: Data?
    private var reading = false

    init(profile: UUID, probe: String) {
        self.profile = profile
        self.probe = probe
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard #available(macOS 14.0, *) else {
            print("{\"kind\":\"unavailable\"}")
            NSApp.terminate(nil)
            return
        }
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = WKWebsiteDataStore(forIdentifier: profile)
        let browser = WKWebView(frame: .zero, configuration: configuration)
        browser.navigationDelegate = self
        browser.uiDelegate = self
        self.browser = browser
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1080, height: 800),
            styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.contentView = browser
        window.minSize = NSSize(width: 620, height: 500)
        window.title = "iPolloWork · 视频号助手"
        window.center()
        window.makeKeyAndOrderFront(nil)
        self.window = window
        NSApp.activate(ignoringOtherApps: true)
        browser.load(URLRequest(url: entry))
        timer = Timer.scheduledTimer(timeInterval: 1.5, target: self, selector: #selector(inspect), userInfo: nil, repeats: true)
        let input = Thread { [weak self] in
            while let command = readLine() {
                if command == "close" { break }
                if command == "raise" {
                    DispatchQueue.main.async { [weak self] in
                        self?.window?.deminiaturize(nil)
                        self?.window?.makeKeyAndOrderFront(nil)
                        NSApp.activate(ignoringOtherApps: true)
                    }
                }
            }
            DispatchQueue.main.async { NSApp.terminate(nil) }
        }
        input.start()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    private func allowed(_ url: URL?) -> Bool {
        guard let url, url.scheme == "https", url.user == nil, url.password == nil,
              url.port == nil || url.port == 443, let host = url.host else { return false }
        return host == "weixin.qq.com" || host.hasSuffix(".weixin.qq.com")
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let allowedFrame = action.targetFrame?.isMainFrame == false
            || (action.targetFrame != nil && allowed(action.request.url))
        decisionHandler(allowedFrame ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if allowed(action.request.url) { webView.load(action.request) }
        return nil
    }

    @objc private func inspect() {
        guard !reading, let browser, let address = browser.url,
              address.host == "channels.weixin.qq.com" else { return }
        reading = true
        browser.evaluateJavaScript(probe) { [weak self] value, _ in
            guard let self else { return }
            self.reading = false
            guard browser.url == address else { return }
            let data = value.flatMap { report in
                JSONSerialization.isValidJSONObject(report)
                    ? (try? JSONSerialization.data(withJSONObject: report, options: [.sortedKeys])) : nil
            }
            guard data != self.previous else { return }
            self.previous = data
            if let data, let line = String(data: data, encoding: .utf8) {
                FileHandle.standardOutput.write(Data((line + "\n").utf8))
            }
        }
    }
}

@main
struct ChannelsBrowserMain {
    @MainActor static func main() {
        let probeFile = Bundle.main.bundleURL.deletingLastPathComponent().appendingPathComponent("identity.js")
        guard CommandLine.arguments.count == 2, let profile = UUID(uuidString: CommandLine.arguments[1]),
              let probe = try? String(contentsOf: probeFile, encoding: .utf8) else { exit(1) }
        let application = NSApplication.shared
        let delegate = ChannelsBrowser(profile: profile, probe: probe)
        application.delegate = delegate
        application.setActivationPolicy(.accessory)
        withExtendedLifetime(delegate) { application.run() }
    }
}
