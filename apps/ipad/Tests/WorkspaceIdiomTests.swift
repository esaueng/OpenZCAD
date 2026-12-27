import XCTest
import UIKit
import WebKit
@testable import ZCADiPad

final class WorkspaceIdiomTests: XCTestCase {
    func testPhoneAndTabletShellDecisions() {
        XCTAssertEqual(WorkspaceIdiom(.phone), .phone)
        XCTAssertEqual(WorkspaceIdiom(.pad), .tablet)
        XCTAssertEqual(WorkspaceIdiom(.unspecified), .tablet)

        XCTAssertFalse(WorkspaceIdiom.phone.prefersStatusBarHidden)
        XCTAssertEqual(WorkspaceIdiom.phone.supportedOrientations, .allButUpsideDown)
        XCTAssertEqual(WorkspaceIdiom.phone.documentStartScripts, [WorkspaceIdiom.seedCompactLayout])

        XCTAssertTrue(WorkspaceIdiom.tablet.prefersStatusBarHidden)
        XCTAssertEqual(WorkspaceIdiom.tablet.supportedOrientations, .all)
        XCTAssertEqual(WorkspaceIdiom.tablet.documentStartScripts, [])
    }

    func testStatusBarInkReadsOnThePage() {
        // theme-color of the light and dark themes (lib/themeColor.ts).
        let light = UIColor(red: 0xF3 / 255, green: 0xF2 / 255, blue: 0xEF / 255, alpha: 1)
        let dark = UIColor(red: 0x18 / 255, green: 0x19 / 255, blue: 0x1C / 255, alpha: 1)
        XCTAssertEqual(WorkspaceIdiom.statusBarStyle(over: light), .darkContent)
        XCTAssertEqual(WorkspaceIdiom.statusBarStyle(over: dark), .lightContent)
        XCTAssertEqual(WorkspaceIdiom.statusBarStyle(over: nil), .default)
    }

    func testLaunchColorFollowsTheAppearance() throws {
        // The colour set the launch screen names has to be in the bundle.
        let color = try XCTUnwrap(UIColor(named: "LaunchBackground"))
        let light = color.resolvedColor(with: UITraitCollection(userInterfaceStyle: .light))
        let dark = color.resolvedColor(with: UITraitCollection(userInterfaceStyle: .dark))
        XCTAssertEqual(WorkspaceIdiom.statusBarStyle(over: light), .darkContent)
        XCTAssertEqual(WorkspaceIdiom.statusBarStyle(over: dark), .lightContent)
    }

    func testOnlyRealLoadFailuresShowTheFailureScreen() {
        func error(_ domain: String, _ code: Int) -> NSError { NSError(domain: domain, code: code) }
        XCTAssertTrue(WorkspaceIdiom.isInterruptedLoad(error(NSURLErrorDomain, NSURLErrorCancelled)))
        XCTAssertTrue(WorkspaceIdiom.isInterruptedLoad(error("WebKitErrorDomain", 102)))
        XCTAssertFalse(WorkspaceIdiom.isInterruptedLoad(error(NSURLErrorDomain, NSURLErrorTimedOut)))
    }

    func testPageZoomFollowsTheTextSize() {
        // The default size is the page as built; smaller sizes keep it.
        XCTAssertEqual(WorkspaceIdiom.pageZoom(for: .large, shortSide: 420), 1)
        XCTAssertEqual(WorkspaceIdiom.pageZoom(for: .extraSmall, shortSide: 420), 1)
        // Larger sizes zoom by their body size over 17 pt.
        XCTAssertEqual(WorkspaceIdiom.pageZoom(bodyPointSize: 19, shortSide: 420), 1.12)
        XCTAssertGreaterThan(WorkspaceIdiom.pageZoom(for: .extraExtraLarge, shortSide: 420), 1)
        // The largest sizes stop where the page would be under 320 CSS px wide,
        // and at 1.5 however wide the device is.
        XCTAssertEqual(WorkspaceIdiom.pageZoom(for: .accessibilityExtraExtraExtraLarge, shortSide: 420), 1.31)
        XCTAssertEqual(WorkspaceIdiom.pageZoom(for: .accessibilityExtraExtraExtraLarge, shortSide: 375), 1.17)
        XCTAssertEqual(WorkspaceIdiom.pageZoom(for: .accessibilityExtraExtraExtraLarge, shortSide: 1024), 1.5)
        // 402 / 320 is 1.25625: rounded down, never up past the floor.
        XCTAssertEqual(WorkspaceIdiom.pageZoom(for: .accessibilityExtraExtraExtraLarge, shortSide: 402), 1.25)
        XCTAssertGreaterThanOrEqual(402 / WorkspaceIdiom.pageZoom(bodyPointSize: 53, shortSide: 402), 320)
        // A device narrower than the floor is never zoomed out.
        XCTAssertEqual(WorkspaceIdiom.pageZoom(bodyPointSize: 40, shortSide: 300), 1)
    }

    @MainActor
    func testViewportScriptScalesThePageAndPutsItBack() async throws {
        let web = WKWebView(frame: CGRect(x: 0, y: 0, width: 420, height: 900))
        let navigation = LoadProbe()
        web.navigationDelegate = navigation
        navigation.loaded = expectation(description: "page loaded")
        web.loadHTMLString(
            #"<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1.0, user-scalable=yes"></head><body></body></html>"#,
            baseURL: nil)
        await fulfillment(of: [navigation.loaded!], timeout: 10)
        func viewport(after zoom: CGFloat) async throws -> String? {
            _ = try await web.callAsyncJavaScript(
                WorkspaceIdiom.viewportScript(zoom: zoom), arguments: [:], in: nil, contentWorld: .page)
            return try await web.callAsyncJavaScript(
                "return document.querySelector('meta[name=viewport]').content;",
                arguments: [:], in: nil, contentWorld: .page) as? String
        }
        // Zoomed: a scale and no width, so the page reflows narrower. The
        // scale is pinned either way, replacing the page's own limits.
        let zoomed = try await viewport(after: 1.31)
        XCTAssertEqual(zoomed, "initial-scale=1.31, minimum-scale=1.31, maximum-scale=1.31, user-scalable=no, viewport-fit=cover")
        let again = try await viewport(after: 1.31)
        XCTAssertEqual(again, zoomed)
        let restored = try await viewport(after: 1)
        XCTAssertEqual(restored, "width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover")
    }

    /// A pinch, a double tap or a focused small-type field zoomed the whole
    /// workspace page on iPhone and left its header cut off. With the
    /// viewport script applied, WebKit gives its scroll view one zoom scale.
    @MainActor
    func testViewportScriptStopsThePageFromZooming() async throws {
        let configuration = WKWebViewConfiguration()
        configuration.userContentController.addUserScript(WKUserScript(
            source: WorkspaceIdiom.viewportScript(zoom: 1),
            injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        let web = WKWebView(frame: window.bounds, configuration: configuration)
        window.addSubview(web)
        window.isHidden = false
        defer { window.isHidden = true }
        XCTAssertFalse(configuration.ignoresViewportScaleLimits)
        let navigation = LoadProbe()
        web.navigationDelegate = navigation
        navigation.loaded = expectation(description: "page loaded")
        // The workspace's own viewport, which leaves scaling to the person.
        web.loadHTMLString(
            #"<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><input style="font-size:12px"></body></html>"#,
            baseURL: nil)
        await fulfillment(of: [navigation.loaded!], timeout: 10)
        func pinned(at zoom: CGFloat) async throws {
            let deadline = Date().addingTimeInterval(5)
            while abs(web.scrollView.maximumZoomScale - zoom) > 0.001
                    || abs(web.scrollView.minimumZoomScale - zoom) > 0.001, Date() < deadline {
                try await Task.sleep(nanoseconds: 50_000_000)
            }
            XCTAssertEqual(web.scrollView.minimumZoomScale, zoom, accuracy: 0.001)
            XCTAssertEqual(web.scrollView.maximumZoomScale, zoom, accuracy: 0.001)
            XCTAssertEqual(web.scrollView.zoomScale, zoom, accuracy: 0.001)
        }
        func layoutWidth() async throws -> Int? {
            try await web.callAsyncJavaScript(
                "return document.documentElement.clientWidth;", arguments: [:], in: nil, contentWorld: .page) as? Int
        }
        try await pinned(at: 1)
        let full = try await layoutWidth()
        XCTAssertEqual(full, 402)
        // A larger text size still narrows the page by its zoom, pinned there.
        _ = try await web.callAsyncJavaScript(
            WorkspaceIdiom.viewportScript(zoom: 1.25), arguments: [:], in: nil, contentWorld: .page)
        try await pinned(at: 1.25)
        let narrowed = try await layoutWidth()
        XCTAssertEqual(narrowed.map { abs($0 - 322) <= 1 }, true, "\(String(describing: narrowed))")
    }

    func testWorkspaceFollowsTheHostDevice() {
        let phone = UIDevice.current.userInterfaceIdiom == .phone
        let controller = WorkspaceViewController()
        XCTAssertEqual(controller.prefersStatusBarHidden, !phone)
        XCTAssertTrue(controller.prefersHomeIndicatorAutoHidden)
        XCTAssertEqual(controller.supportedInterfaceOrientations, phone ? .allButUpsideDown : .all)
    }

    func testInfoPlistOrientationsMatchTheShell() throws {
        let url = try XCTUnwrap(Bundle.main.url(forResource: "Info", withExtension: "plist"))
        let info = try XCTUnwrap(PropertyListSerialization.propertyList(
            from: Data(contentsOf: url), format: nil) as? [String: Any])
        func mask(_ key: String) throws -> UIInterfaceOrientationMask {
            let names = try XCTUnwrap(info[key] as? [String], key)
            XCTAssertEqual(Set(names).count, names.count, key)
            return names.reduce(into: []) { mask, name in
                switch name {
                case "UIInterfaceOrientationPortrait": mask.insert(.portrait)
                case "UIInterfaceOrientationPortraitUpsideDown": mask.insert(.portraitUpsideDown)
                case "UIInterfaceOrientationLandscapeLeft": mask.insert(.landscapeLeft)
                case "UIInterfaceOrientationLandscapeRight": mask.insert(.landscapeRight)
                default: XCTFail("Unexpected orientation \(name) in \(key)")
                }
            }
        }
        XCTAssertEqual(try mask("UISupportedInterfaceOrientations~iphone"), WorkspaceIdiom.phone.supportedOrientations)
        XCTAssertEqual(try mask("UISupportedInterfaceOrientations~ipad"), WorkspaceIdiom.tablet.supportedOrientations)
        XCTAssertEqual(info["UIDeviceFamily"] as? [Int], [1, 2])
    }

    @MainActor
    func testPhoneSeedsTheCompactLayoutOnceOnTheWorkspaceOrigin() async throws {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.setURLSchemeHandler(BlankPage(), forURLScheme: BundleServer.scheme)
        for source in WorkspaceIdiom.phone.documentStartScripts {
            configuration.userContentController.addUserScript(WKUserScript(
                source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        let web = WKWebView(frame: .zero, configuration: configuration)
        let navigation = LoadProbe()
        web.navigationDelegate = navigation
        func load(_ start: (WKWebView) -> Void) async {
            navigation.loaded = expectation(description: "page loaded")
            start(web)
            await fulfillment(of: [navigation.loaded!], timeout: 10)
        }
        func layout() async throws -> String? {
            try await web.callAsyncJavaScript(
                "return localStorage.getItem(key);", arguments: ["key": WorkspaceIdiom.layoutPreferenceKey],
                in: nil, contentWorld: .page) as? String
        }

        await load { $0.load(URLRequest(url: BundleServer.origin)) }
        let seeded = try await layout()
        XCTAssertEqual(seeded, "compact")

        // A choice the person made is never replaced.
        _ = try await web.callAsyncJavaScript(
            "localStorage.setItem(key, 'full');", arguments: ["key": WorkspaceIdiom.layoutPreferenceKey],
            in: nil, contentWorld: .page)
        await load { $0.load(URLRequest(url: BundleServer.origin)) }
        let kept = try await layout()
        XCTAssertEqual(kept, "full")

        // The earlier prototype's origin is only read during its storage copy.
        await load { $0.loadHTMLString("<!doctype html><html><body></body></html>", baseURL: PrototypeStorage.legacyOrigin) }
        let legacy = try await layout()
        XCTAssertNil(legacy)
    }

    @MainActor
    func testCompactLayoutSeedToleratesUnavailableStorage() async throws {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.setURLSchemeHandler(BlankPage(), forURLScheme: BundleServer.scheme)
        let web = WKWebView(frame: .zero, configuration: configuration)
        let navigation = LoadProbe()
        web.navigationDelegate = navigation
        navigation.loaded = expectation(description: "page loaded")
        web.load(URLRequest(url: BundleServer.origin))
        await fulfillment(of: [navigation.loaded!], timeout: 10)
        let result = try await web.callAsyncJavaScript("""
            const run = (storage, place = {protocol: 'zcad-ipad:', host: 'app', pathname: '/'}) => {
                new Function('localStorage', 'location', source)(storage, place);
            };
            const writes = [];
            const recording = value => ({ getItem: () => value, setItem: (...pair) => writes.push(pair.join('=')) });
            run(recording(null));
            run(recording('automatic'));
            run(recording(null), {protocol: 'http:', host: '127.0.0.1:27183', pathname: '/'});
            // The bootstrap page that restores the earlier prototype's storage.
            run(recording(null), {protocol: 'zcad-ipad:', host: 'app', pathname: '/__native_bootstrap__'});
            run({ getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } });
            run({ getItem: () => null, setItem() { throw new Error('quota'); } });
            return writes;
            """, arguments: ["source": WorkspaceIdiom.seedCompactLayout], in: nil, contentWorld: .page)
        XCTAssertEqual(result as? [String], ["\(WorkspaceIdiom.layoutPreferenceKey)=compact"])
    }
}

private final class BlankPage: NSObject, WKURLSchemeHandler {
    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        let url = urlSchemeTask.request.url!
        let bytes = Data("<!doctype html><html><body>Workspace</body></html>".utf8)
        urlSchemeTask.didReceive(URLResponse(url: url, mimeType: "text/html", expectedContentLength: bytes.count, textEncodingName: "utf-8"))
        urlSchemeTask.didReceive(bytes)
        urlSchemeTask.didFinish()
    }
    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}
}

private final class LoadProbe: NSObject, WKNavigationDelegate {
    var loaded: XCTestExpectation?
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { loaded?.fulfill() }
}
