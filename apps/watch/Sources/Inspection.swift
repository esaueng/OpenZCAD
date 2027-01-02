import CoreGraphics
import Foundation
import ImageIO

/// Shared by the iPhone and Watch targets. Angles are presentation images,
/// never a source of measurements. Units and precision belong to ZCAD.
struct Inspection: Codable {
    struct Reading: Codable {
        let label: String
        let value: String
        let unit: String

        var formatted: String { unit.isEmpty ? value : "\(value) \(unit)" }
    }

    static let angles = ["Isometric", "Front", "Top", "Right"]
    static let byteLimit = 4 * 1024 * 1024
    let v: Int
    let name: String
    let revision: Int64
    let configuration: String?
    let readings: [Reading]
    let images: [Data]

    static func example(in bundle: Bundle) throws -> Inspection {
        guard let url = bundle.url(forResource: "PipeFlange", withExtension: "json") else {
            throw CocoaError(.fileNoSuchFile)
        }
        let example = try JSONDecoder().decode(Inspection.self, from: Data(contentsOf: url))
        try example.validate()
        return example
    }

    func validate() throws {
        guard v == 1, revision >= 0, !name.isEmpty, name.count <= 256,
              (configuration?.count ?? 0) <= 256,
              readings.count <= 256, readings.allSatisfy({
                  !$0.label.isEmpty && $0.label.count <= 256 &&
                  $0.value.count <= 32 && Double($0.value)?.isFinite == true &&
                  $0.unit.count <= 12
              }),
              images.count == Self.angles.count,
              images.allSatisfy({ Self.image($0) != nil }) else {
            throw CocoaError(.fileReadCorruptFile)
        }
    }

    /// Shelf cards fit a bounding sphere in a wide canvas. Trim just the
    /// transparent margin for the smaller Watch display. Scan a downsampled
    /// alpha mask, with a full mask pixel of bleed on every side.
    static func fittedImage(_ data: Data) -> CGImage? {
        guard let image = image(data) else { return nil }
        let width = image.width / 4, height = image.height / 4
        guard let mask = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                                   bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(),
                                   bitmapInfo: CGBitmapInfo.byteOrder32Big.rawValue |
                                    CGImageAlphaInfo.premultipliedLast.rawValue),
              let buffer = mask.data else { return image }
        let rect = CGRect(x: 0, y: 0, width: width, height: height)
        mask.clear(rect)
        mask.interpolationQuality = .high
        mask.draw(image, in: rect)
        let alpha = buffer.assumingMemoryBound(to: UInt8.self)
        var left = width, top = height, right = 0, bottom = 0
        for y in 0..<height {
            for x in 0..<width where alpha[(y * width + x) * 4 + 3] > 0 {
                left = min(left, x)
                right = max(right, x + 1)
                top = min(top, y)
                bottom = max(bottom, y + 1)
            }
        }
        guard left < right, top < bottom else { return image }
        let bounds = CGRect(x: left, y: top, width: right - left, height: bottom - top)
            .insetBy(dx: -1, dy: -1).intersection(rect)
            .applying(CGAffineTransform(scaleX: 4, y: 4))
        return image.cropping(to: bounds) ?? image
    }

    static func image(_ data: Data) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              CGImageSourceGetCount(source) == 1,
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              properties[kCGImagePropertyPixelWidth] as? Int == 720,
              properties[kCGImagePropertyPixelHeight] as? Int == 400,
              CGImageSourceGetStatus(source) == .statusComplete else { return nil }
        return CGImageSourceCreateImageAtIndex(source, 0, nil)
    }
}

/// A removal retains only the high-water mark. A delayed transfer cannot
/// silently replace a newer snapshot or bring a removed part back.
struct InspectionRecord: Codable {
    let sequence: Int64
    let sent: Date
    let part: Inspection?

    func write(to url: URL) throws {
        let bytes = try PropertyListEncoder().encode(self)
        guard bytes.count <= Inspection.byteLimit else { throw CocoaError(.fileWriteOutOfSpace) }
        try bytes.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    static func read(_ url: URL) throws -> Self {
        let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize
        guard let size, size > 0, size <= Inspection.byteLimit else { throw CocoaError(.fileReadTooLarge) }
        let record = try PropertyListDecoder().decode(Self.self, from: Data(contentsOf: url))
        try record.part?.validate()
        return record
    }

    func supersedes(_ other: Self?) -> Bool {
        part != nil && sequence > (other?.sequence ?? 0)
    }
}
