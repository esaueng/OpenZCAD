import UIKit
import WatchConnectivity
import WebKit

/// Separate from the account bridge. Only a foreground, confirmed send
/// can stage a file. WCSession owns delivery after the phone goes away.
@MainActor
final class WatchExport: NSObject, WKScriptMessageHandlerWithReply, WCSessionDelegate {
    static let name = "openzcadWatch"
    static let shared = WatchExport()
    private let session = WCSession.default
    private let sequenceKey = "watch.inspection.sequence"

    private override init() {
        super.init()
        session.delegate = self
        session.activate()
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        let frame = message.frameInfo
        guard let view = message.webView,
              let presenter = view.navigationDelegate as? WorkspaceViewController,
              presenter.admitsNative(view),
              NativeBridge.admitsFrame(isMainFrame: frame.isMainFrame,
                  originScheme: frame.securityOrigin.protocol, originHost: frame.securityOrigin.host,
                  originPort: frame.securityOrigin.port, requestURL: frame.request.url),
              presenter.presentedViewController == nil, view.window != nil,
              let json = message.body as? String, json.utf8.count <= Inspection.byteLimit,
              let part = try? JSONDecoder().decode(Inspection.self, from: Data(json.utf8)),
              (try? part.validate()) != nil else {
            return replyHandler(nil, "This part cannot be sent to Apple Watch.")
        }
        guard session.activationState == .activated, session.isPaired, session.isWatchAppInstalled else {
            return replyHandler(nil, "Install ZCAD on your paired Apple Watch, then try again.")
        }
        let detail = [part.name, part.configuration, "Revision \(part.revision)"].compactMap { $0 }.joined(separator: " · ")
        let alert = UIAlertController(title: "Send to Watch?",
            message: "\(detail)\nFour views and \(part.readings.count) values will replace the previous part on your Watch.",
            preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in replyHandler("Cancelled.", nil) })
        alert.addAction(UIAlertAction(title: "Send", style: .default) { [weak presenter, weak view] _ in
            guard let view, presenter?.admitsNative(view) == true, self.session.activationState == .activated,
                  self.session.isPaired, self.session.isWatchAppInstalled else {
                return replyHandler(nil, "Apple Watch unavailable. Try again.")
            }
            do {
                try self.enqueue(part)
                replyHandler("Queued for Apple Watch.", nil)
            } catch {
                replyHandler(nil, "Could not prepare the Watch transfer.")
            }
        })
        presenter.present(alert, animated: true)
    }

    private func enqueue(_ part: Inspection) throws {
        let now = Date()
        let previous = UserDefaults.standard.object(forKey: sequenceKey) as? NSNumber
        let sequence = max(Int64(now.timeIntervalSince1970 * 1000), (previous?.int64Value ?? 0) + 1)
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try InspectionRecord(sequence: sequence, sent: now, part: part).write(to: url)
        UserDefaults.standard.set(sequence, forKey: sequenceKey)
        session.transferFile(url, metadata: ["inspection": sequence])
    }

    nonisolated func session(_ session: WCSession, didFinish fileTransfer: WCSessionFileTransfer, error: Error?) {
        if fileTransfer.file.metadata?["inspection"] != nil {
            try? FileManager.default.removeItem(at: fileTransfer.file.fileURL)
        }
    }

    nonisolated func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState,
                             error: Error?) {}
    nonisolated func sessionDidBecomeInactive(_ session: WCSession) {}
    nonisolated func sessionDidDeactivate(_ session: WCSession) { session.activate() }
}
