import UIKit
import WebKit

/// Minimal host for the M0a V6 device probe.
///
/// The app deliberately does NOT inject any JavaScript: no WKUserScript, no
/// evaluateJavaScript, no custom URL scheme handler. It only loads the probe
/// page served by `scripts/ios-device-run.mjs` over the local network. All
/// measurements are produced by the page itself and POSTed back to the Mac.
final class ProbeViewController: UIViewController, WKNavigationDelegate {
    private let webView: WKWebView = {
        let configuration = WKWebViewConfiguration()
        // Keep the default data store and defaults; the probe measures the stock WebKit.
        return WKWebView(frame: .zero, configuration: configuration)
    }()

    private let statusLabel: UILabel = {
        let label = UILabel()
        label.font = UIFont.monospacedSystemFont(ofSize: 11, weight: .regular)
        label.textColor = .secondaryLabel
        label.numberOfLines = 2
        label.textAlignment = .center
        return label
    }()

    private static func probeURL() -> URL? {
        let args = ProcessInfo.processInfo.arguments
        for flag in ["--url", "-url"] {
            if let index = args.firstIndex(of: flag), index + 1 < args.count, let url = URL(string: args[index + 1]) {
                return url
            }
        }
        // `-url <value>` launch arguments are also surfaced through UserDefaults.
        if let raw = UserDefaults.standard.string(forKey: "url"), let url = URL(string: raw) {
            return url
        }
        if let raw = ProcessInfo.processInfo.environment["M0A_PROBE_URL"], let url = URL(string: raw) {
            return url
        }
        return URL(string: "http://192.0.2.10:8080/ios-probe/index.html?mode=wkwebview")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        webView.navigationDelegate = self
        webView.translatesAutoresizingMaskIntoConstraints = false
        statusLabel.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(statusLabel)
        view.addSubview(webView)
        NSLayoutConstraint.activate([
            statusLabel.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 4),
            statusLabel.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 8),
            statusLabel.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -8),
            webView.topAnchor.constraint(equalTo: statusLabel.bottomAnchor, constant: 4),
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            webView.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])

        guard let url = Self.probeURL() else {
            statusLabel.text = "invalid probe URL"
            return
        }
        statusLabel.text = "loading \(url.absoluteString)"
        webView.load(URLRequest(url: url))
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        statusLabel.text = "loaded \(webView.url?.absoluteString ?? "")"
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        statusLabel.text = "navigation failed: \(error.localizedDescription)"
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        statusLabel.text = "load failed: \(error.localizedDescription)"
    }
}
