import AuthenticationServices
import UIKit
import WebKit

/// The one message handler the workspace may call (ADR-026, "Bridge flow"),
/// version 1, session operations only. Passkey operations arrive with the
/// passkey step; until then `capabilities` says passkeys are unsupported and
/// every `passkey.*` request is refused.
@MainActor
final class NativeBridge: NSObject, WKScriptMessageHandlerWithReply {
    static let name = "openzcadNative"

    enum Operation: String { case capabilities, status = "session.status", signIn = "session.signIn",
        signOut = "session.signOut", prepare = "session.prepare" }

    let session: NativeSession
    let signIn: NativeSignIn
    /// The workspace's own web view, and whether it is past its bootstrap.
    var admits: (WKWebView) -> Bool = { _ in false }

    init(session: NativeSession, signIn: NativeSignIn) {
        self.session = session
        self.signIn = signIn
    }

    /// The validated operation, or nil for anything outside schema version 1:
    /// another version, an unknown op, or any extra key.
    nonisolated static func operation(_ body: Any) -> Operation? {
        guard let object = body as? [String: Any], object.count == 2,
              let version = object["v"] as? NSNumber, version == 1, CFGetTypeID(version) != CFBooleanGetTypeID(),
              let op = object["op"] as? String else { return nil }
        return Operation(rawValue: op)
    }

    /// The main frame of the workspace's private origin, and nothing else.
    nonisolated static func admitsFrame(isMainFrame: Bool, originScheme: String, originHost: String, originPort: Int,
                            requestURL: URL?) -> Bool {
        guard isMainFrame, originScheme == BundleServer.scheme, originHost == "app", originPort == 0,
              let requestURL, WorkspaceViewController.isWorkspaceURL(requestURL) else { return false }
        return true
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        let frame = message.frameInfo
        guard let webView = message.webView, admits(webView),
              Self.admitsFrame(isMainFrame: frame.isMainFrame, originScheme: frame.securityOrigin.protocol,
                               originHost: frame.securityOrigin.host, originPort: frame.securityOrigin.port,
                               requestURL: frame.request.url)
        else { return replyHandler(Self.failure("SecurityError", "This request is not allowed."), nil) }
        guard let operation = Self.operation(message.body) else {
            return replyHandler(Self.failure("NotSupportedError", "This request is not supported."), nil)
        }
        Task { replyHandler(await handle(operation, from: webView), nil) }
    }

    private func handle(_ operation: Operation, from webView: WKWebView) async -> [String: Any] {
        switch operation {
        case .capabilities:
            return Self.success(["bridge": 1, "passkeys": "unsupported", "realm": "stable",
                                 "apiHost": NativeAPI.origin.host ?? ""])
        case .status:
            return Self.success(["signedIn": session.signedIn])
        case .prepare:
            do {
                let handle = try await session.prepare()
                return Self.success(["handle": handle ?? NSNull()])
            } catch {
                return Self.failure("NetworkError", error.localizedDescription)
            }
        case .signOut:
            await signOut()
            return Self.success(["signedIn": false])
        case .signIn:
            do {
                let signedIn = try await signIn.run(session: session)
                return signedIn ? Self.success(["signedIn": true])
                    : Self.failure("NotAllowedError", "Sign-in was cancelled.")
            } catch {
                return Self.failure("NetworkError", error.localizedDescription)
            }
        }
    }

    /// Tells the server, then forgets the session whether or not it heard.
    private func signOut() async {
        if let token = try? await session.currentAccess() {
            var request = URLRequest(url: NativeAPI.origin.appendingPathComponent("api/auth/desktop/logout"))
            request.httpMethod = "POST"
            request.setValue("Bearer \(token)", forHTTPHeaderField: "authorization")
            _ = try? await session.http.send(request)
        }
        session.forgetSession()
    }

    static func success(_ result: [String: Any]) -> [String: Any] { ["ok": true, "result": result] }

    static func failure(_ name: String, _ message: String) -> [String: Any] {
        ["ok": false, "error": ["name": name, "message": message]]
    }
}

/// Runs one sign-in in the app's private `ASWebAuthenticationSession`
/// sheet: the person signs in with their email there and taps Connect. The
/// page then hands the server's one-time approval proof back through
/// `openzcad-ios-sign-in://approved`, which only this sheet receives (the app
/// registers no URL scheme), and Swift redeems the attempt with that proof
/// and its PKCE verifier. No code is typed and nothing secret is in the URL
/// without the verifier, which never leaves the process.
@MainActor
final class NativeSignIn: NSObject, ASWebAuthenticationPresentationContextProviding {
    nonisolated static let callbackScheme = "openzcad-ios-sign-in"

    weak var presenter: UIViewController?
    private var running = false
    /// Held while the sheet is up; ASWebAuthenticationSession is not retained by the system.
    private var sheet: ASWebAuthenticationSession?

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        presenter?.view.window ?? ASPresentationAnchor()
    }

    /// True once signed in; false when the person closed the sheet.
    func run(session: NativeSession) async throws -> Bool {
        guard !running, presenter != nil else {
            throw NativeSessionError(message: "A sign-in is already in progress.")
        }
        running = true
        defer { running = false; sheet = nil }
        let pending = try await session.start()
        guard Self.isOneTapPage(pending.browserURL) else {
            throw NativeSessionError(message: "Sign-in needs a newer OpenZCAD server. Try again later.")
        }
        let callback: URL? = try await withCheckedThrowingContinuation { continuation in
            // The completion handler and a failed `start()` can both report
            // the same failure, and Apple does not say which thread the
            // handler runs on: the continuation resumes once, under a lock.
            let once = ResumeOnce()
            let finish: @Sendable (Result<URL?, Error>) -> Void = { result in
                if once.claim() { continuation.resume(with: result) }
            }
            let sheet = ASWebAuthenticationSession(url: pending.browserURL,
                                                   callbackURLScheme: Self.callbackScheme) { @Sendable url, error in
                if let url {
                    finish(.success(url))
                } else if let error = error as? ASWebAuthenticationSessionError, error.code == .canceledLogin {
                    finish(.success(nil))
                } else {
                    finish(.failure(error ?? NativeSessionError(message: "Sign-in failed.")))
                }
            }
            sheet.prefersEphemeralWebBrowserSession = true
            sheet.presentationContextProvider = self
            self.sheet = sheet
            if !sheet.start() {
                finish(.failure(NativeSessionError(message: "The sign-in page could not be opened.")))
            }
        }
        guard let callback else { return false }
        guard let proof = Self.approvalProof(callback, attemptId: pending.attemptId) else {
            throw NativeSessionError.invalidResponse
        }
        guard try await session.exchange(pending, proof: proof) else {
            throw NativeSessionError(message: "Sign-in did not finish. Start again.")
        }
        return true
    }

    /// The approval page the server returned offers the one-tap form.
    nonisolated static func isOneTapPage(_ url: URL) -> Bool {
        URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?
            .contains(where: { $0.name == "nativeApp" && $0.value == "ios" }) == true
    }

    /// The proof from exactly `openzcad-ios-sign-in://approved?attempt=<this attempt>&proof=<43 base64url>`.
    nonisolated static func approvalProof(_ url: URL, attemptId: String) -> String? {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              components.scheme == callbackScheme, components.host == "approved",
              components.path.isEmpty || components.path == "/", components.fragment == nil,
              components.user == nil, components.password == nil, components.port == nil,
              let items = components.queryItems, items.count == 2,
              items.contains(where: { $0.name == "attempt" && $0.value == attemptId }),
              let proof = items.first(where: { $0.name == "proof" })?.value,
              proof.count == 43,
              proof.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") })
        else { return nil }
        return proof
    }
}

/// True for the first `claim()` only, from any thread.
final class ResumeOnce: @unchecked Sendable {
    private let lock = NSLock()
    private var claimed = false

    func claim() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard !claimed else { return false }
        claimed = true
        return true
    }
}
