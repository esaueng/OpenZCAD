import SwiftUI

@main
struct ZCADWatch: App {
    @StateObject private var store = InspectionStore()

    var body: some Scene {
        WindowGroup {
            Inspector(store: store)
                .tint(Color(red: 0.55, green: 0.69, blue: 1))
        }
    }
}

private struct Inspector: View {
    @ObservedObject var store: InspectionStore
    @Environment(\.isLuminanceReduced) private var dimmed
    @State private var removing = false
    // Keep the on-screen revision stable until the reader opens its replacement.
    @State private var displayed: InspectionRecord?

    var body: some View {
        NavigationStack {
            if let record = displayed, let part = record.part {
                ScrollView {
                    VStack(spacing: 4) {
                        if store.record?.part != nil && record.sequence != store.record?.sequence {
                            Button("Open new part") { displayed = store.record }
                        }
                        Text(part.name).font(.headline).multilineTextAlignment(.center)
                        if let configuration = part.configuration {
                            Text(configuration).font(.caption)
                        }
                        NavigationLink {
                            ModelViews(part: part)
                        } label: {
                            ModelImage(data: part.images[0])
                                .frame(height: 98)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Inspect \(part.name) from four angles")
                        Text(record.sequence == 0 ? "Example" :
                             "Sent \(record.sent.formatted(date: .numeric, time: .shortened))")
                            .font(.caption2).foregroundStyle(.secondary)
                        if part.readings.isEmpty {
                            Text("No dimensions shared").font(.footnote)
                        } else {
                            NavigationLink("Dimensions") { Dimensions(part: part) }
                                .buttonStyle(.borderedProminent)
                                .foregroundStyle(.black)
                        }
                        Text("Revision \(part.revision)").font(.caption).foregroundStyle(.secondary)
                        if record.sequence == 0 {
                            Button("Close example") { displayed = store.record }
                        } else {
                            Button("Remove from Watch", role: .destructive) { removing = true }
                                .font(.footnote)
                                .disabled(record.sequence != store.record?.sequence)
                                .confirmationDialog("Remove this part?", isPresented: $removing) {
                                    Button("Remove", role: .destructive) {
                                        if record.sequence == store.record?.sequence { store.remove() }
                                    }
                                }
                        }
                    }
                }
                .navigationTitle("ZCAD")
            } else {
                ScrollView {
                    VStack(spacing: 8) {
                        Image(systemName: "cube").font(.title).foregroundStyle(.tint)
                        Text("No part yet").font(.headline)
                        Text("On iPhone, open View → Parts → Send to Watch.")
                            .font(.footnote).multilineTextAlignment(.center)
                        Button("Try example") {
                            do {
                                displayed = InspectionRecord(sequence: 0, sent: Date(),
                                    part: try Inspection.example(in: .main))
                            } catch {
                                store.problem = "Could not load the example."
                            }
                        }
                    }
                }
                .navigationTitle("ZCAD")
            }
        }
        .id(displayed?.sequence)
        .onChange(of: store.record?.sequence, initial: true) { _, _ in
            if displayed?.part == nil || (store.record?.part == nil && displayed?.sequence != 0) {
                displayed = store.record
            }
        }
        .privacySensitive()
        .opacity(dimmed ? 0 : 1)
        .alert("Apple Watch", isPresented: Binding(get: { store.problem != nil },
                                                set: { if !$0 { store.problem = nil } })) {
            Button("OK") { store.problem = nil }
        } message: { Text(store.problem ?? "") }
    }
}

private struct ModelImage: View {
    let data: Data
    @State private var preview: CGImage?

    var body: some View {
        Group {
            if let preview {
                Image(decorative: preview, scale: 2).resizable().scaledToFit()
            } else {
                ProgressView()
            }
        }
        .onChange(of: data, initial: true) { _, bytes in
            preview = Inspection.fittedImage(bytes)
        }
    }
}

private struct ModelViews: View {
    let part: Inspection
    @State private var position = 0.0
    @State private var magnified = false
    @State private var offset = CGSize.zero
    @State private var preview: CGImage?
    @GestureState private var drag = CGSize.zero

    var body: some View {
        let index = Int(position.rounded())
        VStack(spacing: 0) {
            GeometryReader { frame in
                let width = frame.size.width
                let height = frame.size.height
                let scale: CGFloat = magnified ? 2.3 : 1
                let ratio = CGFloat(preview?.width ?? 1) / CGFloat(preview?.height ?? 1)
                let dx = max(0, (min(width, height * ratio) * scale - width) / 2)
                let dy = max(0, (min(height, width / ratio) * scale - height) / 2)
                Group {
                    if let preview {
                        Image(decorative: preview, scale: 2).resizable().scaledToFit()
                    } else {
                        ProgressView()
                    }
                }
                    .frame(width: width, height: height)
                    .scaleEffect(scale)
                    .offset(x: min(dx, max(-dx, offset.width + drag.width)),
                            y: min(dy, max(-dy, offset.height + drag.height)))
                    .frame(width: width, height: height)
                    .clipped()
                    .contentShape(Rectangle())
                    .onTapGesture { magnified.toggle(); offset = .zero }
                    .simultaneousGesture(DragGesture().updating($drag) { value, state, _ in
                        state = value.translation
                    }.onEnded { value in
                        offset.width = min(dx, max(-dx, offset.width + value.translation.width))
                        offset.height = min(dy, max(-dy, offset.height + value.translation.height))
                    }, including: magnified ? .all : .none)
                    .accessibilityElement()
                    .accessibilityLabel("\(Inspection.angles[index]) view of \(part.name)")
                    .accessibilityAddTraits(.isButton)
                    .accessibilityHint(magnified ? "Fit part" : "Magnify part")
                    .accessibilityAction { magnified.toggle(); offset = .zero }
            }
            Pager(position: $position, count: part.images.count, title: Inspection.angles[index])
        }
        .navigationTitle("Model")
        .onChange(of: index, initial: true) { _, next in
            offset = .zero
            preview = Inspection.fittedImage(part.images[next])
        }
    }
}

private struct Dimensions: View {
    let part: Inspection

    var body: some View {
        List(part.readings.indices, id: \.self) { index in
            let reading = part.readings[index]
            NavigationLink {
                ReadingDetail(part: part, index: index)
            } label: {
                ViewThatFits(in: .horizontal) {
                    HStack {
                        Text(reading.label)
                        Spacer(minLength: 4)
                        Text(reading.formatted).foregroundStyle(.tint).monospacedDigit()
                    }.fixedSize(horizontal: true, vertical: false)
                    VStack(alignment: .leading) {
                        Text(reading.label)
                        Text(reading.formatted).foregroundStyle(.tint).monospacedDigit()
                    }
                }
                .font(.footnote)
                .fixedSize(horizontal: false, vertical: true)
                .frame(minHeight: 44)
            }
            .accessibilityLabel("\(reading.label), \(reading.formatted)")
        }
        .navigationTitle("Dimensions")
    }
}

private struct ReadingDetail: View {
    let part: Inspection
    @State private var position: Double

    init(part: Inspection, index: Int) {
        self.part = part
        _position = State(initialValue: Double(index))
    }

    var body: some View {
        let index = min(part.readings.count - 1, max(0, Int(position.rounded())))
        let reading = part.readings[index]
        VStack(spacing: 3) {
            ViewThatFits(in: .vertical) {
                readout(reading).fixedSize(horizontal: false, vertical: true)
                ScrollView { readout(reading) }
            }
            if part.readings.count > 1 {
                Pager(position: $position, count: part.readings.count,
                      title: "\(index + 1) of \(part.readings.count)")
            }
        }
        .navigationTitle("Detail")
    }

    private func readout(_ reading: Inspection.Reading) -> some View {
        VStack(spacing: 3) {
            Text(reading.label).font(.headline)
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Text(reading.value).font(.system(size: 56, weight: .bold, design: .rounded)).monospacedDigit()
                if !reading.unit.isEmpty {
                    Text(reading.unit).font(.title3.bold()).foregroundStyle(.tint)
                }
            }
            .lineLimit(1).minimumScaleFactor(0.25)
            Text(part.name).font(.caption).foregroundStyle(.secondary)
        }
        .multilineTextAlignment(.center)
        .accessibilityElement(children: .combine)
    }
}

private struct Pager: View {
    @Binding var position: Double
    let count: Int
    let title: String

    var body: some View {
        let last = Double(count - 1)
        HStack(spacing: 2) {
            Button { position = max(0, position.rounded() - 1) } label: {
                Image(systemName: "chevron.left")
            }
            .frame(width: 44, height: 44)
            .accessibilityLabel("Previous").disabled(position < 0.5)
            Text(title).font(.caption).monospacedDigit().frame(maxWidth: .infinity)
            Button { position = min(last, position.rounded() + 1) } label: {
                Image(systemName: "chevron.right")
            }
            .frame(width: 44, height: 44)
            .accessibilityLabel("Next").disabled(position > last - 0.5)
        }
        .buttonBorderShape(.circle)
        .focusable(count > 1)
        .digitalCrownRotation($position, from: 0, through: max(1, last), by: 1,
                              sensitivity: .low, isContinuous: false, isHapticFeedbackEnabled: true)
    }
}
