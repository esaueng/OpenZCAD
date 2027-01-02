import Foundation
import SwiftUI
import WatchConnectivity

@MainActor
final class InspectionStore: NSObject, ObservableObject, WCSessionDelegate {
    @Published private(set) var record: InspectionRecord?
    @Published var problem: String?

    private let cache = URL.applicationSupportDirectory.appending(path: "inspection.plist")

    override init() {
        super.init()
        do {
            var folder = cache.deletingLastPathComponent()
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try folder.setResourceValues(values)
            if FileManager.default.fileExists(atPath: cache.path) {
                record = try InspectionRecord.read(cache)
            }
        } catch {
            problem = "Could not open the saved part. Send it again from iPhone."
        }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    func remove() {
        guard let record else { return }
        save(InspectionRecord(sequence: record.sequence, sent: record.sent, part: nil))
    }

    private func save(_ next: InspectionRecord) {
        do {
            try next.write(to: cache)
            record = next
        } catch {
            problem = "Could not update the saved part. Check Watch storage."
        }
    }

    nonisolated func session(_ session: WCSession, didReceive file: WCSessionFile) {
        // The system deletes the file on return. Finish reading it here,
        // then serialize replacement with removal on the main actor.
        guard file.metadata?["inspection"] != nil else { return }
        let incoming = try? InspectionRecord.read(file.fileURL)
        Task { @MainActor in
            guard let incoming else {
                problem = "Could not read the new part. Send it again from iPhone."
                return
            }
            if incoming.supersedes(record) { save(incoming) }
        }
    }

    nonisolated func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState,
                             error: Error?) {
        if error != nil {
            Task { @MainActor in problem = "Could not connect to iPhone. Reopen ZCAD to try again." }
        }
    }
}
