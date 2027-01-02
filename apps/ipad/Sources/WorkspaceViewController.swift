import WatchConnectivity
import SafariServices
import UIKit
import WebKit

final class WorkspaceViewController: UIViewController, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    private var webView: WKWebView!
    private var server: BundleServer?
    private var downloads: [ObjectIdentifier: URL] = [:]
    /// Finished exports the share sheet has not shown yet, oldest first.
    private var waitingExports: [Export] = []
    /// The export the share sheet is showing.
    private var shownExport: Export?
    private weak var exportSheet: UIActivityViewController?
    private var exportRetryScheduled = false
    private enum Bootstrap { case legacy, copy, workspace }
    private var bootstrap: Bootstrap = .workspace
    private var pendingSnapshot: String?
    private var migrationDefaultsKey = PrototypeStorage.marker
    private var bootstrapGeneration = 0
    private var processRecoveries = 0
    private var lastRecovery = Date.distantPast
    /// The page's `theme-color`, which follows the theme chosen in the app.
    private var themeObservation: NSKeyValueObservation?
    private var textZoom: CGFloat = 1
    private var bridge: NativeBridge?
    private var bridgeInstalled = false
    private var testing = false
    /// The web app's device-local cloud switch, which builds before the
    /// native session forced off on every load. Released once, so a choice
    /// the person makes afterwards stands.
    private static let cloudSwitchKey = "openzcad-cloud-functions-enabled:v1"
    private static let cloudSwitchReleased = "openzcad.cloud-switch-released:v1"

    private let idiom = WorkspaceIdiom.current

    override var prefersStatusBarHidden: Bool { idiom.prefersStatusBarHidden }
    /// Ink that reads on the page behind it. The page may be on the other
    /// theme than the device, which `.default` followed: white clock and
    /// battery over a light workspace.
    override var preferredStatusBarStyle: UIStatusBarStyle {
        WorkspaceIdiom.statusBarStyle(over: webView?.themeColor)
    }
    override var prefersHomeIndicatorAutoHidden: Bool { true }
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask { idiom.supportedOrientations }

    override func viewDidLoad() {
        super.viewDidLoad()
        let launchColor = WorkspaceIdiom.launchBackground
        view.backgroundColor = launchColor
        guard let root = Bundle.main.url(forResource: "Web", withExtension: nil) else {
            showFailure("OpenZCAD could not start",
                        "The bundled CAD files are missing. Run pnpm prepare:ipad, then rebuild the app.")
            return
        }
        let configuration = WKWebViewConfiguration()
        let testing = ProcessInfo.processInfo.arguments.contains("--ui-testing")
            || ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil
            || NSClassFromString("XCTestCase") != nil
        configuration.websiteDataStore = testing
            ? WKWebsiteDataStore(forIdentifier: PrototypeStorage.testStore) : .default()
        if testing { migrationDefaultsKey += "-tests" }
        self.testing = testing
        let server = BundleServer(root: root)
        self.server = server
        // The cloud session (ADR-026). UI tests keep theirs in memory so
        // they never touch this device's Keychain item.
        // So is the App Attest key identifier the sign-in proves the app with.
        let store: RefreshTokenStore = testing ? MemoryRefreshTokenStore() : KeychainRefreshTokenStore()
        let appAttestKeys: AppAttestKeyStore = testing ? MemoryAppAttestKeyStore() : KeychainAppAttestKeyStore()
        if !testing {
            KeychainRefreshTokenStore.removeLeftoverAfterInstall(store: store)
            KeychainRefreshTokenStore.removeLeftoverAfterInstall(appAttestKeys: appAttestKeys)
        }
        let session = NativeSession(store: store, appAttestDevice: SystemAppAttestDevice(), appAttestKeys: appAttestKeys)
        let proxy = ApiProxy(session: session)
        proxy.admits = { [weak self] candidate in self?.admitsNative(candidate) ?? false }
        server.proxy = proxy
        let signIn = NativeSignIn()
        signIn.presenter = self
        let bridge = NativeBridge(session: session, signIn: signIn)
        bridge.admits = { [weak self] candidate in self?.admitsNative(candidate) ?? false }
        self.bridge = bridge
        configuration.setURLSchemeHandler(server, forURLScheme: BundleServer.scheme)
        installUserScripts(in: configuration.userContentController)
        webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.scrollView.bounces = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        // Until the workspace has painted, the launch screen's colour shows
        // through: opaque, the web view drew white between the two.
        webView.isOpaque = false
        webView.backgroundColor = launchColor
        webView.scrollView.backgroundColor = launchColor
        // A held link raised WebKit's web preview, past the app's own route
        // for the pages it may open (`ExternalLinks`).
        webView.allowsLinkPreview = false
        themeObservation = webView.observe(\.themeColor) { [weak self] _, _ in
            MainActor.assumeIsolated { self?.followPageColor() }
        }
        webView.translatesAutoresizingMaskIntoConstraints = false
        #if DEBUG
        webView.isInspectable = true
        #endif
        view.addSubview(webView)
        // The workspace ends at the keyboard's top. Left full height, the
        // keyboard covered its lower half and WebKit scrolled the whole page
        // up to show a focused field: the header went offscreen and Undo and
        // Redo slid under the status bar. Resized instead, the page lays out
        // above the keyboard and nothing scrolls. Without a keyboard the
        // guide sits at the view's bottom edge, under the home indicator,
        // which the page clears with its own safe-area insets.
        view.keyboardLayoutGuide.usesBottomSafeArea = false
        NSLayoutConstraint.activate([
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            webView.topAnchor.constraint(equalTo: view.topAnchor),
            webView.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor)
        ])
        // The person's text size, now and whenever it changes in Settings.
        registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) {
            (controller: WorkspaceViewController, _: UITraitCollection) in
            controller.applyTextSize()
        }
        if UserDefaults.standard.bool(forKey: migrationDefaultsKey) {
            installBridge()
            webView.load(URLRequest(url: BundleServer.origin))
        } else {
            bootstrap = .legacy
            // The bootstrap HTML is supplied by native code. Its base URL
            // selects the earlier IndexedDB origin without making an HTTP
            // request or accepting any content from a loopback process.
            webView.loadHTMLString(BundleServer.blankPage, baseURL: PrototypeStorage.legacyOrigin)
        }
    }

    /// The page changed theme: what shows around it, and the status bar's
    /// ink. Never `overrideUserInterfaceStyle`, which would change what the
    /// page's own System choice sees.
    private func followPageColor() {
        if let color = webView.themeColor { view.backgroundColor = color }
        setNeedsStatusBarAppearanceUpdate()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        applyTextSize()
    }

    /// The scripts every workspace document starts with. The viewport one
    /// carries the text size's zoom, so they are installed again when it
    /// changes, for the documents loaded after.
    private func installUserScripts(in controller: WKUserContentController) {
        controller.removeAllUserScripts()
        // Tests stay offline: they keep the switch forced off.
        if testing || !UserDefaults.standard.bool(forKey: Self.cloudSwitchReleased) {
            controller.addUserScript(WKUserScript(
                source: testing ? "localStorage.setItem('\(Self.cloudSwitchKey)', 'false');"
                    : "localStorage.removeItem('\(Self.cloudSwitchKey)');",
                injectionTime: .atDocumentStart, forMainFrameOnly: true
            ))
        }
        for source in idiom.documentStartScripts {
            controller.addUserScript(WKUserScript(
                source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true
            ))
        }
        controller.addUserScript(WKUserScript(
            source: WorkspaceIdiom.viewportScript(zoom: textZoom),
            injectionTime: .atDocumentEnd, forMainFrameOnly: true
        ))
    }

    /// Zooms the workspace for the iOS text size (`WorkspaceIdiom.pageZoom`),
    /// in the document on screen and in every one loaded after. The shorter
    /// side keeps the zoom the same in both orientations.
    private func applyTextSize() {
        guard let webView, view.bounds.width > 0 else { return }
        let zoom = WorkspaceIdiom.pageZoom(
            for: traitCollection.preferredContentSizeCategory,
            shortSide: min(view.bounds.width, view.bounds.height)
        )
        guard zoom != textZoom else { return }
        textZoom = zoom
        installUserScripts(in: webView.configuration.userContentController)
        webView.evaluateJavaScript(WorkspaceIdiom.viewportScript(zoom: zoom))
    }

    /// Replaces the workspace with a message, and a way back where loading
    /// it again can help. Shown by the system's own unavailable view, so it
    /// follows the text size, the appearance and VoiceOver.
    private func showFailure(_ title: String, _ message: String, canReload: Bool = false) {
        var content = UIContentUnavailableConfiguration.empty()
        content.image = UIImage(systemName: "exclamationmark.triangle")
        content.text = title
        content.secondaryText = message
        if canReload {
            content.button = .borderedProminent()
            content.button.title = "Reload workspace"
            content.buttonProperties.primaryAction = UIAction { [weak self] _ in self?.reloadAfterFailure() }
        }
        webView?.isHidden = true
        view.backgroundColor = WorkspaceIdiom.launchBackground
        contentUnavailableConfiguration = content
    }

    private func clearFailure() {
        contentUnavailableConfiguration = nil
        webView.isHidden = false
    }

    private func reloadAfterFailure() {
        processRecoveries = 0
        clearFailure()
        loadBootstrapStep()
    }

    /// Loads the document for where the app is in its bootstrap, so a reload
    /// never skips the copy of an earlier prototype's projects.
    private func loadBootstrapStep() {
        switch bootstrap {
        case .legacy:
            // Never turn the native-supplied legacy bootstrap into an HTTP reload.
            webView.loadHTMLString(BundleServer.blankPage, baseURL: PrototypeStorage.legacyOrigin)
        case .copy:
            webView.load(URLRequest(url: BundleServer.origin.appendingPathComponent(BundleServer.bootstrapPath)))
        case .workspace:
            // The private origin and its durable store.
            webView.load(URLRequest(url: BundleServer.origin))
        }
    }

    func webView(
        _ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = navigationAction.request.url else { decisionHandler(.cancel); return }
        if bootstrap == .legacy && (url.scheme == "about" || (url.scheme == "http" && url.host == "127.0.0.1" && url.port == 27183 && url.path == "/")) {
            decisionHandler(.allow)
            return
        }
        // A `target="_blank"` link asks here first, before any window: the
        // policy below cancels every other origin, which dropped it.
        if navigationAction.targetFrame == nil, let external = externalLink(navigationAction, in: webView) {
            showExternal(external)
            decisionHandler(.cancel)
            return
        }
        if navigationAction.shouldPerformDownload &&
            (url.scheme == "blob" || Self.isWorkspaceURL(url)) {
            decisionHandler(.download)
        } else {
            // `/api/*` is data for fetch, never a document.
            decisionHandler(Self.isWorkspaceURL(url) && !BundleServer.isApiRequest(url) ? .allow : .cancel)
        }
    }

    /// A new-window request that reached WebKit's UI delegate (`window.open`).
    /// No second web view is ever made, so nil is always the answer; an
    /// approved page opens as a `target="_blank"` link does.
    func webView(
        _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if let external = externalLink(navigationAction, in: webView) { showExternal(external) }
        return nil
    }

    /// The page a new-window request from the workspace may open: the
    /// privacy policy, the source code and provider data policies, exactly
    /// (`ExternalLinks`), asked for by the workspace's own main frame.
    /// Without this, WKWebView dropped those links and they did nothing.
    private func externalLink(_ navigationAction: WKNavigationAction, in webView: WKWebView) -> URL? {
        let source = navigationAction.sourceFrame
        guard webView === self.webView, source.isMainFrame,
              source.securityOrigin.protocol == BundleServer.scheme,
              source.securityOrigin.host == "app", source.securityOrigin.port == 0 else { return nil }
        return ExternalLinks.approvedURL(navigationAction.request.url)
    }

    /// Shows an approved page in an in-app Safari view over the workspace.
    private func showExternal(_ url: URL) {
        guard presentedViewController == nil else { return }
        let safari = SFSafariViewController(url: url)
        safari.dismissButtonStyle = .done
        present(safari, animated: true)
    }

    /// Where an export's share sheet or failure shows: over the workspace, or
    /// over a policy page left open in Safari. Nil while anything else is
    /// presented, or while Safari is closing, which would take it along.
    private var exportPresenter: UIViewController? {
        switch presentedViewController {
        case nil: return self
        case let safari as SFSafariViewController
            where safari.presentedViewController == nil && !safari.isBeingDismissed: return safari
        default: return nil
        }
    }

    /// The native session's admission: the workspace's own web view, past
    /// its bootstrap, showing the workspace origin.
    func admitsNative(_ candidate: WKWebView) -> Bool {
        candidate === webView && bootstrap == .workspace && bridgeInstalled
            && candidate.url.map(Self.isWorkspaceURL) == true
    }

    /// Registers the message handler, only for the workspace and only in
    /// the page's content world. Never in the legacy loopback bootstrap.
    private func installBridge() {
        guard !bridgeInstalled, bootstrap == .workspace, let bridge else { return }
        webView.configuration.userContentController.addScriptMessageHandler(
            bridge, contentWorld: .page, name: NativeBridge.name)
        if idiom == .phone, !testing, WCSession.isSupported() {
            webView.configuration.userContentController.addScriptMessageHandler(
                WatchExport.shared, contentWorld: .page, name: WatchExport.name)
        }
        bridgeInstalled = true
    }

    static func isWorkspaceURL(_ url: URL) -> Bool {
        url.scheme == BundleServer.scheme && url.host == "app" && url.port == nil
            && url.user == nil && url.password == nil
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        clearFailure()
        // A zoom that changed while this document was loading.
        if textZoom != 1 { webView.evaluateJavaScript(WorkspaceIdiom.viewportScript(zoom: textZoom)) }
        if !testing, bootstrap == .workspace, webView.url.map(Self.isWorkspaceURL) == true,
           !UserDefaults.standard.bool(forKey: Self.cloudSwitchReleased) {
            UserDefaults.standard.set(true, forKey: Self.cloudSwitchReleased)
            installUserScripts(in: webView.configuration.userContentController)
        }
        if bootstrap == .workspace {
            // The page has its own background now; opaque composites faster.
            webView.isOpaque = true
            // A hardware keyboard's shortcuts reach the page only once the
            // web view is first responder, which waited for the first tap.
            if presentedViewController == nil { webView.becomeFirstResponder() }
        }
        guard bootstrap != .workspace else { return }
        let generation = bootstrapGeneration
        Task { @MainActor in
            do {
                switch bootstrap {
                case .legacy:
                    let result = try await webView.callAsyncJavaScript(PrototypeStorage.collect, arguments: [:], in: nil, contentWorld: .page)
                    guard generation == bootstrapGeneration else { return }
                    guard let snapshot = result as? String else { throw URLError(.cannotDecodeContentData) }
                    pendingSnapshot = snapshot
                    bootstrap = .copy
                    webView.load(URLRequest(url: BundleServer.origin.appendingPathComponent(BundleServer.bootstrapPath)))
                case .copy:
                    guard let snapshot = pendingSnapshot else { throw URLError(.cannotDecodeContentData) }
                    _ = try await webView.callAsyncJavaScript(PrototypeStorage.restore, arguments: ["snapshot": snapshot], in: nil, contentWorld: .page)
                    guard generation == bootstrapGeneration else { return }
                    pendingSnapshot = nil
                    UserDefaults.standard.set(true, forKey: migrationDefaultsKey)
                    bootstrap = .workspace
                    installBridge()
                    webView.load(URLRequest(url: BundleServer.origin))
                case .workspace: break
                }
            } catch {
                guard generation == bootstrapGeneration else { return }
                #if DEBUG
                let failure = error as NSError
                print("Prototype bootstrap error", failure.domain, failure.code)
                #endif
                // No reload here: the copy starts over with the app.
                showFailure("Earlier projects were not copied",
                            "Earlier prototype data could not be copied. Its original data is still on this device. Close the app and try again.")
            }
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        loadFailed(error as NSError)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        loadFailed(error as NSError)
    }

    /// A document that never loaded left a blank page and no way on.
    private func loadFailed(_ error: NSError) {
        guard !WorkspaceIdiom.isInterruptedLoad(error) else { return }
        showFailure("The workspace could not load",
                    "Your saved projects are still on this device.", canReload: true)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(
        _ download: WKDownload, decideDestinationUsing response: URLResponse,
        suggestedFilename: String, completionHandler: @escaping (URL?) -> Void
    ) {
        do {
            let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            let name = (suggestedFilename as NSString).lastPathComponent
            let safeName = name.isEmpty || name == "." || name == ".." ? "model.step" : name
            let destination = folder.appendingPathComponent(safeName)
            downloads[ObjectIdentifier(download)] = destination
            completionHandler(destination)
            reportExport(.started, source: Self.source(of: download))
        } catch {
            completionHandler(nil)
            reportExport(.failed, source: Self.source(of: download))
        }
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let file = downloads.removeValue(forKey: ObjectIdentifier(download)) else { return }
        waitingExports.append(Export(file: file, source: Self.source(of: download)))
        presentNextExport()
    }

    /// Shows the oldest finished export in the share sheet: Save to Files,
    /// AirDrop, a slicer, Mail. While something else is up (the sign-in
    /// sheet, a Safari page that is closing) the file waits for it to go,
    /// rather than being thrown away.
    private func presentNextExport() {
        guard shownExport == nil, let export = waitingExports.first else { return }
        guard let presenter = exportPresenter else {
            guard !exportRetryScheduled else { return }
            exportRetryScheduled = true
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in
                self?.exportRetryScheduled = false
                self?.presentNextExport()
            }
            return
        }
        waitingExports.removeFirst()
        shownExport = export
        let sheet = UIActivityViewController(activityItems: [export.file], applicationActivities: nil)
        sheet.completionWithItemsHandler = { [weak self] activity, completed, _, _ in
            guard let self else { return }
            // An activity backed out of (Files' Cancel) leaves the sheet up,
            // still holding the file; the sheet's own close names no activity.
            if completed || activity == nil {
                self.finishExport(completed ? .saved : .cancelled)
            } else {
                self.settleClosedSheet()
            }
        }
        // An iPad shows it as a popover, which has to come from somewhere:
        // the page asked for it, so it stands in the middle, without an arrow.
        if let popover = sheet.popoverPresentationController, let source = presenter.view {
            popover.sourceView = source
            popover.sourceRect = CGRect(x: source.bounds.midX, y: source.bounds.midY, width: 0, height: 0)
            popover.permittedArrowDirections = []
        }
        exportSheet = sheet
        presenter.present(sheet, animated: true) { [weak self] in
            self?.reportExport(.presented, source: export.source)
        }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if let file = downloads.removeValue(forKey: ObjectIdentifier(download)) {
            try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
        }
        reportExport(.failed, source: Self.source(of: download))
        let alert = UIAlertController(title: "Export failed", message: "The file could not be prepared. Try exporting again.", preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default))
        exportPresenter?.present(alert, animated: true)
    }

    /// An activity that was backed out of may have taken the sheet with it,
    /// with no later word: ends the export once the sheet is really gone, so
    /// the next one is not held behind it.
    private func settleClosedSheet() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
            guard let self, self.shownExport != nil else { return }
            if self.exportSheet?.presentingViewController == nil {
                self.finishExport(.cancelled)
            } else {
                self.settleClosedSheet()
            }
        }
    }

    private func finishExport(_ outcome: ExportState) {
        guard let export = shownExport else { return }
        try? FileManager.default.removeItem(at: export.file.deletingLastPathComponent())
        shownExport = nil
        reportExport(outcome, source: export.source)
        presentNextExport()
    }

    /// A finished download, and the blob URL the page started it from: the
    /// page's own name for the export, which its reports carry back.
    private struct Export {
        let file: URL
        let source: String?
    }

    private static func source(of download: WKDownload) -> String? {
        download.originalRequest?.url?.absoluteString
    }

    /// Where an export stands, as `saveFile.ts` hears it. `failed` comes
    /// without a sheet, where `cancelled` ends one.
    private enum ExportState: String { case started, presented, saved, cancelled, failed }

    /// Tells the page, so a sheet closed without saving is not reported there
    /// as an export. It carries no file name or path, only the state and the
    /// blob URL the page itself made, passed as values and never as script.
    private func reportExport(_ state: ExportState, source: String?) {
        guard let webView, admitsNative(webView) else { return }
        webView.callAsyncJavaScript(
            "window.dispatchEvent(new CustomEvent('openzcad-native-export', { detail: { state, download } }));",
            arguments: ["state": state.rawValue, "download": source ?? NSNull()], in: nil, in: .page)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        bootstrapGeneration += 1
        // Only repeated crashes are a failure. iOS ending the page's process
        // in the background, hours apart, is not: a reload brings it back.
        if Date().timeIntervalSince(lastRecovery) > 300 { processRecoveries = 0 }
        guard processRecoveries < 2 else {
            showFailure("The workspace stopped",
                        "It restarted repeatedly. Your saved projects are still on this device.", canReload: true)
            return
        }
        processRecoveries += 1
        lastRecovery = Date()
        loadBootstrapStep()
    }
}
