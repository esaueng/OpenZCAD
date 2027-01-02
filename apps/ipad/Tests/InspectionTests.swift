import UIKit
import XCTest
@testable import ZCADiPad

final class InspectionTests: XCTestCase {
    private func part(version: Int = 1, value: String = "12", width: CGFloat = 720) -> Inspection {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let image = UIGraphicsImageRenderer(size: CGSize(width: width, height: 400), format: format)
            .pngData { context in context.fill(CGRect(x: 20, y: 20, width: 60, height: 60)) }
        return Inspection(v: version, name: "Pipe flange", revision: 3, configuration: nil,
                          readings: [.init(label: "Bore radius", value: value, unit: "mm"),
                                     .init(label: "Bolt holes", value: "6", unit: "")],
                          images: Array(repeating: image, count: 4))
    }

    func testPhoneRenderedExample() throws {
        let sample = try Inspection.example(in: Bundle(for: InspectionTests.self))
        XCTAssertEqual(sample.readings.map(\.formatted), ["12 mm", "3 mm", "6"])
        XCTAssertEqual(Set(sample.images).count, 4)
        let fitted = try XCTUnwrap(Inspection.fittedImage(sample.images[0]))
        XCTAssertLessThan(fitted.width, 720)
        XCTAssertGreaterThan(fitted.width, 200)
    }

    func testBridgeAndOfflineCacheRoundTrip() throws {
        let bytes = try JSONEncoder().encode(part())
        let payload = try JSONDecoder().decode(Inspection.self, from: bytes)
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: file) }
        let original = InspectionRecord(sequence: 1_900_000_000_000, sent: Date(), part: payload)
        try original.write(to: file)
        let saved = try InspectionRecord.read(file)
        XCTAssertEqual(saved.part?.readings.map(\.formatted), ["12 mm", "6"])
        XCTAssertEqual(saved.part?.images.count, 4)
        XCTAssertFalse(original.supersedes(saved))
        let removed = InspectionRecord(sequence: original.sequence, sent: original.sent, part: nil)
        try removed.write(to: file)
        XCTAssertFalse(try original.supersedes(InspectionRecord.read(file)))
        XCTAssertTrue(InspectionRecord(sequence: saved.sequence + 1, sent: Date(), part: payload).supersedes(removed))
    }

    func testRejectsUnknownSchemasInvalidValuesAndWrongImageSizes() {
        XCTAssertThrowsError(try part(version: 2).validate())
        XCTAssertThrowsError(try part(value: "NaN").validate())
        XCTAssertThrowsError(try part(width: 721).validate())
    }
}
