import Foundation
import WebKit

/// Resolves immutable bundled resources inside this app's WebKit process.
/// No socket, user-document endpoint, write API, or remote origin is exposed.
/// `/api/*` is a separate path that never reads files: it goes to the native
/// cloud proxy when the app has one (ADR-026), and fails otherwise.
final class BundleServer: NSObject, WKURLSchemeHandler {
    static let scheme = "zcad-ipad"
    static let origin = URL(string: "zcad-ipad://app")!
    /// The native-supplied blank page the earlier prototype's storage is
    /// restored into before the workspace loads.
    static let bootstrapPath = "__native_bootstrap__"
    /// The empty document both bootstrap steps run in. It draws nothing of its
    /// own, so the launch colour stays up behind it in either appearance.
    static let blankPage = "<!doctype html><html style=\"background:transparent\"><head>"
        + "<meta name=\"color-scheme\" content=\"light dark\"></head><body></body></html>"
    /// Every workspace document's policy. Frames are refused outright, so
    /// only the main frame can reach the native message handler; the one
    /// remote connection is the live-room socket on the API host.
    static let policy = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; "
        + "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; "
        + "font-src 'self' data:; connect-src 'self' wss://\(NativeAPI.origin.host!); worker-src 'self' blob:; "
        + "frame-src 'none'; child-src 'none'; "
        + "object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'"
    private let root: URL
    var proxy: ApiProxy?

    init(root: URL) { self.root = root }

    static func isApiRequest(_ url: URL) -> Bool {
        URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedPath.hasPrefix("/api/") == true
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
        MainActor.assumeIsolated { proxy?.stop(task) }
    }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        if let url = task.request.url, Self.isApiRequest(url) {
            MainActor.assumeIsolated {
                if let proxy { proxy.start(task, in: webView) } else { task.didFailWithError(URLError(.unsupportedURL)) }
            }
            return
        }
        guard let url = task.request.url,
              WorkspaceViewController.isWorkspaceURL(url),
              task.request.httpMethod == "GET" || task.request.httpMethod == "HEAD" else {
            task.didFailWithError(URLError(.unsupportedURL))
            return
        }
        let bootstrap = url.path == "/\(Self.bootstrapPath)"
        let resource = Self.resource(root: root, target: url.path.isEmpty ? "/" : url.path)
        let data = bootstrap ? Data(Self.blankPage.utf8)
            : resource.flatMap { try? Data(contentsOf: $0, options: .mappedIfSafe) }
        let policy = Self.policy
        let response = HTTPURLResponse(url: url, statusCode: data == nil ? 404 : 200,
            httpVersion: "HTTP/1.1", headerFields: [
                "Content-Type": bootstrap ? "text/html" : resource.map(Self.contentType) ?? "text/plain",
                "Content-Length": String(data?.count ?? 0),
                "Content-Security-Policy": policy,
                "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"
            ])!
        // Synchronous completion means no callback can outlive a cancelled task.
        task.didReceive(response)
        if task.request.httpMethod != "HEAD", let data { task.didReceive(data) }
        task.didFinish()
    }


    static func resource(root: URL, target: String) -> URL? {
        guard target.hasPrefix("/"), !target.hasPrefix("//"),
              let path = target.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)
                .first.flatMap({ String($0).removingPercentEncoding }),
              !path.contains("\0"), !path.contains("\\"),
              !path.split(separator: "/").contains(where: { $0 == "." || $0 == ".." }) else {
            return nil
        }
        let canonicalRoot = root.resolvingSymlinksInPath().standardizedFileURL
        let relative = path == "/" ? "index.html" : String(path.dropFirst())
        let candidate = canonicalRoot.appendingPathComponent(relative)
            .resolvingSymlinksInPath().standardizedFileURL
        guard candidate.path.hasPrefix(canonicalRoot.path + "/"),
              (try? candidate.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else {
            return nil
        }
        return candidate
    }

    static func contentType(_ url: URL) -> String {
        switch url.pathExtension.lowercased() {
        case "html": return "text/html; charset=utf-8"
        case "js", "mjs": return "text/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "wasm": return "application/wasm"
        case "json", "webmanifest": return "application/json"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "woff2": return "font/woff2"
        case "ttf": return "font/ttf"
        case "pdf": return "application/pdf"
        default: return "application/octet-stream"
        }
    }

}
