import Foundation

/// The pages outside the app that the workspace may open.
///
/// The workspace's links to them are `target="_blank"` anchors
/// (`ExternalAnchor.tsx`). WKWebView drops a new-window request unless the
/// app answers it, so `WorkspaceViewController` answers it by showing an
/// approved page in an in-app Safari view and never opens a second web view.
/// Only an exact URL from this list opens, never a URL the page composed, so
/// a compromised page cannot use it to open other schemes or sites. It
/// mirrors the desktop app's list (`external_links.rs`), plus the source
/// repository the iPhone About page links to; `ExternalAnchor.test.tsx`
/// checks both against the web app's links.
enum ExternalLinks {
    static let approved: [String] = [
        // The hosted service's privacy policy (About, Settings > Privacy & data, sign-in).
        "https://zcad.app/privacy",
        // The source code (About).
        "https://github.com/esaueng/OpenZCAD",
        // Assistant provider data policies (Settings > Assistant).
        "https://openrouter.ai/docs/guides/privacy/provider-logging",
        "https://developers.openai.com/api/docs/guides/your-data",
    ]

    /// The URL to open, or nil when it is not exactly an approved page.
    static func approvedURL(_ url: URL?) -> URL? {
        guard let url, url.scheme == "https", url.user == nil, url.password == nil,
              url.port == nil, url.query == nil, url.fragment == nil,
              approved.contains(url.absoluteString) else { return nil }
        return url
    }
}
