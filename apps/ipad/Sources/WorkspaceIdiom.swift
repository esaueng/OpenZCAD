import UIKit

/// The shell decisions that differ between an iPhone and an iPad.
/// Every other idiom (Mac Catalyst is off, Vision runs the iPad app) keeps the
/// tablet behaviour the app shipped with.
enum WorkspaceIdiom: Equatable {
    case phone
    case tablet

    init(_ idiom: UIUserInterfaceIdiom) {
        self = idiom == .phone ? .phone : .tablet
    }

    static var current: WorkspaceIdiom { WorkspaceIdiom(UIDevice.current.userInterfaceIdiom) }

    /// The phone shows its status bar so the web content's
    /// `env(safe-area-inset-*)` keeps clear of the notch or Dynamic Island.
    var prefersStatusBarHidden: Bool { self == .tablet }

    /// Matches `UISupportedInterfaceOrientations~iphone` and `~ipad`.
    var supportedOrientations: UIInterfaceOrientationMask {
        self == .phone ? .allButUpsideDown : .all
    }

    /// The web workspace's zoom for the person's iOS text size. The web app
    /// sets its type in CSS pixels, so the text size reaches it only through
    /// the page's scale (`viewportScript`): the default size (Large, a 17 pt
    /// body) is 1, and each
    /// larger size zooms by its body size over 17. Smaller sizes stay at 1,
    /// which keeps every control at its full touch size. Zoom narrows the
    /// page as well, so it stops where the page would be narrower than the
    /// 320 CSS px the compact layout is built down to, and at 1.5 on any
    /// device: the largest accessibility sizes (a 53 pt body) get as much as
    /// a CAD workspace can hold, not their full size.
    static func pageZoom(bodyPointSize: CGFloat, shortSide: CGFloat) -> CGFloat {
        // Hundredths: the size rounds to the nearest, the ceiling down, so a
        // rounded zoom never narrows the page past the floor.
        let wanted = (bodyPointSize / defaultBodyPointSize * 100).rounded() / 100
        let ceiling = (min(maximumPageZoom, shortSide / minimumPageWidth) * 100).rounded(.down) / 100
        return min(max(wanted, 1), max(ceiling, 1))
    }

    /// The zoom for a text size, read from the system's own body font.
    static func pageZoom(for category: UIContentSizeCategory, shortSide: CGFloat) -> CGFloat {
        let traits = UITraitCollection(preferredContentSizeCategory: category)
        let body = UIFont.preferredFont(forTextStyle: .body, compatibleWith: traits).pointSize
        return pageZoom(bodyPointSize: body, shortSide: shortSide)
    }

    /// Sets the workspace page's viewport for a zoom, and `viewport-fit=cover`
    /// so the page reaches under the status bar and home indicator and keeps
    /// clear of them with its own safe-area insets. Zoomed, the viewport names
    /// an initial scale and no width, which WebKit lays out at the view's
    /// width over that scale: the page reflows narrower and is drawn larger.
    /// (`WKWebView.pageZoom` drew it larger at its full width instead, off
    /// the screen's edge.) Run again, it replaces what it set.
    ///
    /// The scale is also pinned: the minimum and maximum equal it and user
    /// scaling is off. The workspace is an app, not a document: the model
    /// zooms inside its canvas, and a pinch or double tap on the header or a
    /// toolbar, or focus in a field with type under 16 px, otherwise zoomed
    /// the whole page and left it zoomed, the header and side controls cut
    /// off at the screen's edges. WKWebView honours these limits because the
    /// app leaves `ignoresViewportScaleLimits` off.
    static func viewportScript(zoom: CGFloat) -> String {
        #"""
        (() => {
            const viewport = document.querySelector('meta[name="viewport"]');
            if (!viewport) return;
            const zoom = \#(Double(zoom));
            const kept = viewport.content.split(',').map((part) => part.trim())
                .filter((part) => part && !/^(width|initial-scale|minimum-scale|maximum-scale|user-scalable|viewport-fit)\s*=/i.test(part));
            viewport.content = [
                zoom === 1 ? 'width=device-width, initial-scale=1' : `initial-scale=${zoom}`,
                `minimum-scale=${zoom}`,
                `maximum-scale=${zoom}`,
                'user-scalable=no',
                ...kept,
                'viewport-fit=cover'
            ].join(', ');
        })();
        """#
    }

    /// The page's own background in each appearance (`--color-bg` in
    /// theme/tokens.css), which the launch screen is drawn in too
    /// (`UILaunchScreen` in Info.plist): launch to workspace is one colour.
    static var launchBackground: UIColor { UIColor(named: "LaunchBackground") ?? .systemBackground }

    /// Status bar ink that reads on `background`: dark on a light page, light
    /// on a dark one. The system's choice until the page has named its colour.
    static func statusBarStyle(over background: UIColor?) -> UIStatusBarStyle {
        var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0
        guard let background, background.getRed(&red, green: &green, blue: &blue, alpha: nil) else { return .default }
        return 0.299 * red + 0.587 * green + 0.114 * blue > 0.5 ? .darkContent : .lightContent
    }

    /// A navigation that ended on purpose: superseded by another, or handed
    /// to a download or the link policy (WebKit's "frame load interrupted").
    static func isInterruptedLoad(_ error: NSError) -> Bool {
        (error.domain == NSURLErrorDomain && error.code == NSURLErrorCancelled)
            || (error.domain == "WebKitErrorDomain" && error.code == 102)
    }

    static let defaultBodyPointSize: CGFloat = 17
    static let minimumPageWidth: CGFloat = 320
    static let maximumPageZoom: CGFloat = 1.5

    /// Scripts injected at document start for this idiom.
    var documentStartScripts: [String] {
        self == .phone ? [Self.seedCompactLayout] : []
    }

    /// The web app's per-device layout preference (`'automatic' | 'compact' | 'tablet' |
    /// 'full'`), owned by the web settings code.
    static let layoutPreferenceKey = "openzcad.layout:v1"

    /// Opens the phone in the compact layout unless the person already chose
    /// one. Only the workspace document itself is touched: never the earlier
    /// prototype's origin, and never the native bootstrap page that restores
    /// its storage, so a copy that fails leaves nothing written. A storage
    /// failure leaves the web app on its own default.
    static let seedCompactLayout = """
    try {
        if (location.protocol === '\(BundleServer.scheme):' && location.host === '\(BundleServer.origin.host!)'
            && location.pathname !== '/\(BundleServer.bootstrapPath)'
            && localStorage.getItem('\(layoutPreferenceKey)') === null) {
            localStorage.setItem('\(layoutPreferenceKey)', 'compact');
        }
    } catch (error) {}
    """
}
