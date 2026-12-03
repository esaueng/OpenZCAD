import CryptoKit
import DeviceCheck
import XCTest
@testable import ZCADiPad

/// App Attest for the native sign-in against a stubbed device and the
/// stubbed cloud (`StubCloud`). The Simulator has no App Attest, so nothing
/// here talks to Apple.
final class AppAttestTests: XCTestCase {
    override func tearDown() {
        StubCloud.reset()
        super.tearDown()
    }

    private static let attempt = "0b9f0d7e-2c55-4a2d-9b8c-3f5f1e3f9a10"
    private static let startPath = "/api/auth/desktop/start"

    private static func challenge(_ seed: Character) -> String { String(repeating: seed, count: 43) }

    private static func scriptChallenges(_ seeds: [Character]) {
        for seed in seeds {
            StubCloud.respond(AppAttestProtocol.challengePath, 201,
                              #"{"challenge":"\#(challenge(seed))","expiresInSeconds":300}"#)
        }
    }

    private static func scriptStarted() {
        StubCloud.respond(startPath, 201, """
            {"attemptId":"\(attempt)","browserUrl":"https://zcad.app/?desktopAuth=\(attempt)&nativeApp=ios","expiresInSeconds":600,"userCode":"ABCD1234"}
            """)
    }

    private static func refusal(_ code: String, status: Int = 400) -> String {
        #"{"error":"refused","code":"\#(code)"}"#
    }

    @MainActor
    private func session(device: StubAppAttestDevice, keys: AppAttestKeyStore = MemoryAppAttestKeyStore()) -> NativeSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StubCloud.self]
        return NativeSession(store: MemoryRefreshTokenStore(), http: NativeHTTP(configuration: configuration),
                             appAttestDevice: device, appAttestKeys: keys, now: { 1_000 })
    }

    private func count(_ path: String) -> Int { StubCloud.requests.filter { $0 == path }.count }

    // MARK: Client data

    /// Fixed vectors, computed in Node from #2587's own
    /// `iosAttestClientData` / `iosStartClientData` and the Worker's
    /// `appAttestClientDataHash` (SHA-256 of the UTF-8 bytes).
    func testClientDataIsByteForByteTheServers() {
        let challenge = NativeSession.base64url(Data(0..<32))
        let state = NativeSession.base64url(Data(32..<64))
        let codeChallenge = NativeSession.pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
        XCTAssertEqual(challenge, "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8")
        XCTAssertEqual(state, "ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8")

        let attest = AppAttestProtocol.attestClientData(challenge: challenge)
        XCTAssertEqual(attest, Data("openzcad-ios-attest/v1\nAAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8".utf8))
        XCTAssertEqual(Self.hex(AppAttestProtocol.clientDataHash(attest)),
                       "811040dc735c5cd180199c7ee76bea28b0162e2557533f46f61cc6820c0761ee")

        let start = AppAttestProtocol.startClientData(challenge: challenge, clientId: "openzcad-ios", state: state,
                                                      codeChallenge: codeChallenge)
        XCTAssertEqual(start, Data(("openzcad-ios-start/v1\nAAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8\nopenzcad-ios\n"
            + "ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8\nE9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM").utf8))
        XCTAssertEqual(Self.hex(AppAttestProtocol.clientDataHash(start)),
                       "9b0d7c7ed644cd04f44d02211d4bcf501fdd3de93fc55e6a85a3a1545c9af5ca")
    }

    func testOnlyAPlainServerChallengeIsSigned() {
        XCTAssertTrue(AppAttestProtocol.isChallenge(Self.challenge("a")))
        XCTAssertTrue(AppAttestProtocol.isChallenge("AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"))
        for value in ["", String(repeating: "a", count: 42), String(repeating: "a", count: 44),
                      String(repeating: "a", count: 42) + "\n", String(repeating: "a", count: 42) + "=",
                      String(repeating: "a", count: 42) + "+", String(repeating: "a", count: 41) + "é"] {
            XCTAssertFalse(AppAttestProtocol.isChallenge(value), value)
        }
    }

    // MARK: Sign-in start

    @MainActor
    func testStartCarriesTheAssertionBesideTheUnchangedFields() async throws {
        Self.scriptChallenges(["k", "s"])
        StubCloud.respond(AppAttestProtocol.attestPath, 201, #"{"ok":true}"#)
        Self.scriptStarted()
        let device = StubAppAttestDevice()
        let keys = MemoryAppAttestKeyStore()
        let session = session(device: device, keys: keys)
        let pending = try await session.start()

        XCTAssertEqual(StubCloud.requests, [AppAttestProtocol.challengePath, AppAttestProtocol.attestPath,
                                            AppAttestProtocol.challengePath, Self.startPath])
        // The key's registration.
        let keyId = try XCTUnwrap(device.generatedKeys.first)
        let attest = StubCloud.objects[1]
        XCTAssertEqual(Set(attest.keys), ["clientId", "keyId", "challenge", "attestation"])
        XCTAssertEqual(attest["clientId"] as? String, "openzcad-ios")
        XCTAssertEqual(attest["keyId"] as? String, keyId)
        XCTAssertEqual(attest["challenge"] as? String, Self.challenge("k"))
        XCTAssertEqual(attest["attestation"] as? String, StubAppAttestDevice.attestation.base64EncodedString())
        XCTAssertEqual(device.attestHashes, [AppAttestProtocol.clientDataHash(
            AppAttestProtocol.attestClientData(challenge: Self.challenge("k")))])

        // The start: the same fields as before, plus `appAttest`.
        let start = StubCloud.objects[3]
        XCTAssertEqual(Set(start.keys), ["clientId", "state", "codeChallenge", "approval", "appAttest"])
        XCTAssertEqual(start["clientId"] as? String, "openzcad-ios")
        XCTAssertEqual(start["state"] as? String, pending.state)
        XCTAssertEqual(start["codeChallenge"] as? String, NativeSession.pkceChallenge(pending.verifier))
        XCTAssertEqual(start["approval"] as? String, "callback")
        XCTAssertNil(start["verifier"])
        let proof = try XCTUnwrap(start["appAttest"] as? [String: String])
        XCTAssertEqual(proof, ["keyId": keyId, "challenge": Self.challenge("s"),
                               "assertion": StubAppAttestDevice.assertion(1).base64EncodedString()])
        XCTAssertEqual(device.assertions.map(\.keyId), [keyId])
        XCTAssertEqual(device.assertions.first?.hash, AppAttestProtocol.clientDataHash(
            AppAttestProtocol.startClientData(challenge: Self.challenge("s"), clientId: "openzcad-ios",
                                              state: pending.state,
                                              codeChallenge: NativeSession.pkceChallenge(pending.verifier))))
        XCTAssertEqual(try keys.load(), keyId)
        XCTAssertEqual(pending.attemptId, Self.attempt)
    }

    @MainActor
    func testTheKeyIsAttestedOnceAndReused() async throws {
        Self.scriptChallenges(["k", "s", "t"])
        StubCloud.respond(AppAttestProtocol.attestPath, 201, #"{"ok":true}"#)
        Self.scriptStarted()
        let device = StubAppAttestDevice()
        let session = session(device: device)
        _ = try await session.start()
        _ = try await session.start()
        XCTAssertEqual(device.generatedKeys.count, 1)
        XCTAssertEqual(device.attestHashes.count, 1)
        XCTAssertEqual(count(AppAttestProtocol.attestPath), 1)
        XCTAssertEqual(device.assertions.map(\.keyId), [device.generatedKeys[0], device.generatedKeys[0]])
        let challenges = StubCloud.objects.enumerated()
            .filter { StubCloud.requests[$0.offset] == Self.startPath }
            .compactMap { ($0.element["appAttest"] as? [String: String])?["challenge"] }
        XCTAssertEqual(challenges, [Self.challenge("s"), Self.challenge("t")])
    }

    @MainActor
    func testConcurrentSignInsAttestOneKey() async throws {
        Self.scriptChallenges(["k"])
        StubCloud.respond(AppAttestProtocol.attestPath, 201, #"{"ok":true}"#, delay: 0.3)
        Self.scriptStarted()
        let device = StubAppAttestDevice()
        let session = session(device: device)
        async let first = session.start()
        async let second = session.start()
        _ = try await (first, second)
        XCTAssertEqual(device.generatedKeys.count, 1)
        XCTAssertEqual(count(AppAttestProtocol.attestPath), 1)
        XCTAssertEqual(count(Self.startPath), 2)
        XCTAssertEqual(device.assertions.map(\.keyId), [device.generatedKeys[0], device.generatedKeys[0]])
    }

    @MainActor
    func testAnUnknownKeyIsAttestedAgainExactlyOnce() async throws {
        Self.scriptChallenges(["k"])
        StubCloud.respond(AppAttestProtocol.attestPath, 201, #"{"ok":true}"#)
        StubCloud.respond(Self.startPath, 400, Self.refusal(AppAttestCode.keyUnknown))
        Self.scriptStarted()
        let device = StubAppAttestDevice()
        let keys = MemoryAppAttestKeyStore()
        let session = session(device: device, keys: keys)
        _ = try await session.start()
        XCTAssertEqual(device.generatedKeys.count, 2)
        XCTAssertEqual(count(AppAttestProtocol.attestPath), 2)
        XCTAssertEqual(count(Self.startPath), 2)
        XCTAssertEqual(device.assertions.map(\.keyId), device.generatedKeys)
        XCTAssertEqual(try keys.load(), device.generatedKeys[1])
        // Both tries were the same attempt: the same state and PKCE challenge.
        let starts = StubCloud.objects.enumerated().filter { StubCloud.requests[$0.offset] == Self.startPath }
        XCTAssertEqual(starts[0].element["state"] as? String, starts[1].element["state"] as? String)
        XCTAssertEqual(starts[0].element["codeChallenge"] as? String, starts[1].element["codeChallenge"] as? String)
    }

    @MainActor
    func testAnUnknownKeyTwiceEndsTheSignIn() async throws {
        Self.scriptChallenges(["k"])
        StubCloud.respond(AppAttestProtocol.attestPath, 201, #"{"ok":true}"#)
        StubCloud.respond(Self.startPath, 400, Self.refusal(AppAttestCode.keyUnknown))
        let device = StubAppAttestDevice()
        let session = session(device: device)
        await assertThrows(NativeSessionError.appAttestRetryFailed) { _ = try await session.start() }
        XCTAssertEqual(device.generatedKeys.count, 2)
        XCTAssertEqual(count(Self.startPath), 2)
    }

    @MainActor
    func testASpentChallengeIsReplacedExactlyOnce() async throws {
        Self.scriptChallenges(["k", "s", "t"])
        StubCloud.respond(AppAttestProtocol.attestPath, 201, #"{"ok":true}"#)
        StubCloud.respond(Self.startPath, 400, Self.refusal(AppAttestCode.challengeInvalid))
        Self.scriptStarted()
        let device = StubAppAttestDevice()
        let session = session(device: device)
        _ = try await session.start()
        XCTAssertEqual(device.generatedKeys.count, 1)
        XCTAssertEqual(count(AppAttestProtocol.challengePath), 3)
        XCTAssertEqual(count(Self.startPath), 2)
        XCTAssertEqual(device.assertions.map(\.hash).count, 2)
        let challenges = StubCloud.objects.enumerated()
            .filter { StubCloud.requests[$0.offset] == Self.startPath }
            .compactMap { ($0.element["appAttest"] as? [String: String])?["challenge"] }
        XCTAssertEqual(challenges, [Self.challenge("s"), Self.challenge("t")])
    }

    @MainActor
    func testASpentChallengeTwiceEndsTheSignIn() async throws {
        Self.scriptChallenges(["k"])
        StubCloud.respond(AppAttestProtocol.attestPath, 201, #"{"ok":true}"#)
        StubCloud.respond(Self.startPath, 400, Self.refusal(AppAttestCode.challengeInvalid))
        let device = StubAppAttestDevice()
        let session = session(device: device)
        await assertThrows(NativeSessionError.appAttestRetryFailed) { _ = try await session.start() }
        XCTAssertEqual(count(Self.startPath), 2)
    }

    @MainActor
    func testOneRetryPerStartWhicheverRefusalComesFirst() async throws {
        Self.scriptChallenges(["k"])
        StubCloud.respond(AppAttestProtocol.attestPath, 201, #"{"ok":true}"#)
        StubCloud.respond(Self.startPath, 400, Self.refusal(AppAttestCode.keyUnknown))
        StubCloud.respond(Self.startPath, 400, Self.refusal(AppAttestCode.challengeInvalid))
        let session = session(device: StubAppAttestDevice())
        await assertThrows(NativeSessionError.appAttestRetryFailed) { _ = try await session.start() }
        XCTAssertEqual(count(Self.startPath), 2)
    }

    @MainActor
    func testAnUnsupportedDeviceSendsNothing() async throws {
        let device = StubAppAttestDevice()
        device.isSupported = false
        let session = session(device: device)
        await assertThrows(NativeSessionError.appAttestUnsupported) { _ = try await session.start() }
        XCTAssertTrue(StubCloud.requests.isEmpty)
        XCTAssertTrue(device.generatedKeys.isEmpty)
        XCTAssertTrue(device.assertions.isEmpty)
    }

    @MainActor
    func testRefusalsEndTheSignInWithClearCopy() async throws {
        for (code, expected) in [(AppAttestCode.required, NativeSessionError.appAttestRejected),
                                 (AppAttestCode.invalid, NativeSessionError.appAttestRejected)] {
            StubCloud.reset()
            Self.scriptChallenges(["k"])
            StubCloud.respond(AppAttestProtocol.attestPath, 201, #"{"ok":true}"#)
            StubCloud.respond(Self.startPath, 400, Self.refusal(code))
            let keys = MemoryAppAttestKeyStore()
            let session = session(device: StubAppAttestDevice(), keys: keys)
            await assertThrows(expected) { _ = try await session.start() }
            XCTAssertEqual(count(Self.startPath), 1, code)
            // A key the server refuses outright is not kept.
            if code == AppAttestCode.invalid { XCTAssertNil(try keys.load()) }
        }
    }

    @MainActor
    func testAServerWithoutAppAttestSaysSo() async throws {
        StubCloud.respond(AppAttestProtocol.challengePath, 503, Self.refusal(AppAttestCode.unavailable))
        let device = StubAppAttestDevice()
        let session = session(device: device)
        await assertThrows(NativeSessionError.appAttestServerUnavailable) { _ = try await session.start() }
        XCTAssertEqual(StubCloud.requests, [AppAttestProtocol.challengePath])
        XCTAssertTrue(device.generatedKeys.isEmpty)
    }

    @MainActor
    func testARefusedRegistrationKeepsNoKey() async throws {
        Self.scriptChallenges(["k"])
        StubCloud.respond(AppAttestProtocol.attestPath, 400, Self.refusal(AppAttestCode.invalid))
        let keys = MemoryAppAttestKeyStore()
        let session = session(device: StubAppAttestDevice(), keys: keys)
        await assertThrows(NativeSessionError.appAttestRejected) { _ = try await session.start() }
        XCTAssertNil(try keys.load())
        XCTAssertEqual(count(Self.startPath), 0)
    }

    /// Review finding: a challenge that expires while Apple attests the key
    /// gets one fresh challenge at registration too, never more.
    @MainActor
    func testASpentRegistrationChallengeIsReplacedExactlyOnce() async throws {
        Self.scriptChallenges(["k", "l", "s"])
        StubCloud.respond(AppAttestProtocol.attestPath, 400, Self.refusal(AppAttestCode.challengeInvalid))
        StubCloud.respond(AppAttestProtocol.attestPath, 201, #"{"ok":true}"#)
        Self.scriptStarted()
        let device = StubAppAttestDevice()
        let keys = MemoryAppAttestKeyStore()
        let session = session(device: device, keys: keys)
        _ = try await session.start()
        XCTAssertEqual(count(AppAttestProtocol.attestPath), 2)
        XCTAssertEqual(device.generatedKeys.count, 2)
        XCTAssertEqual(device.attestHashes, [Character("k"), "l"].map {
            AppAttestProtocol.clientDataHash(AppAttestProtocol.attestClientData(challenge: Self.challenge($0)))
        })
        let registrations = StubCloud.objects.enumerated().filter { StubCloud.requests[$0.offset] == AppAttestProtocol.attestPath }
        XCTAssertEqual(registrations.map { $0.element["challenge"] as? String }, [Self.challenge("k"), Self.challenge("l")])
        XCTAssertEqual(registrations.map { $0.element["keyId"] as? String }, device.generatedKeys)
        XCTAssertEqual(try keys.load(), device.generatedKeys[1])
        XCTAssertEqual(device.assertions.map(\.keyId), [device.generatedKeys[1]])

        StubCloud.reset()
        Self.scriptChallenges(["k"])
        StubCloud.respond(AppAttestProtocol.attestPath, 400, Self.refusal(AppAttestCode.challengeInvalid))
        let fresh = MemoryAppAttestKeyStore()
        let again = self.session(device: StubAppAttestDevice(), keys: fresh)
        await assertThrows(NativeSessionError.appAttestRetryFailed) { _ = try await again.start() }
        XCTAssertEqual(count(AppAttestProtocol.attestPath), 2)
        XCTAssertEqual(count(Self.startPath), 0)
        XCTAssertNil(try fresh.load())
    }

    @MainActor
    func testAKeyTheDeviceLostIsReplacedOnce() async throws {
        Self.scriptChallenges(["k"])
        StubCloud.respond(AppAttestProtocol.attestPath, 201, #"{"ok":true}"#)
        Self.scriptStarted()
        let device = StubAppAttestDevice()
        device.assertionFailures = [DCError(.invalidKey)]
        let keys = MemoryAppAttestKeyStore()
        try keys.save("lost-key")
        let session = session(device: device, keys: keys)
        _ = try await session.start()
        XCTAssertEqual(device.generatedKeys.count, 1)
        XCTAssertEqual(device.assertions.map(\.keyId), ["lost-key", device.generatedKeys[0]])
        XCTAssertEqual(try keys.load(), device.generatedKeys[0])

        StubCloud.reset()
        Self.scriptChallenges(["k"])
        StubCloud.respond(AppAttestProtocol.attestPath, 201, #"{"ok":true}"#)
        device.assertionFailures = [DCError(.invalidKey), DCError(.invalidKey)]
        await assertThrows(NativeSessionError.appAttestDeviceFailed) { _ = try await session.start() }
        XCTAssertEqual(count(Self.startPath), 0)
    }

    @MainActor
    func testANewerKeyIsNotForgottenForAnOlderOne() throws {
        let keys = MemoryAppAttestKeyStore()
        try keys.save("newer")
        let session = session(device: StubAppAttestDevice(), keys: keys)
        session.appAttest.forgetKey("older")
        XCTAssertEqual(try keys.load(), "newer")
        session.appAttest.forgetKey("newer")
        XCTAssertNil(try keys.load())
    }

    // MARK: Key storage

    func testTheKeyIdentifierPersistsInTheKeychain() throws {
        let service = "app.esau.openzcad.ipad.prototype.tests.\(UUID().uuidString)"
        let first = KeychainAppAttestKeyStore(service: service)
        defer { try? first.delete() }
        XCTAssertNil(try first.load())
        let keyId = Data(repeating: 7, count: 32).base64EncodedString()
        try first.save(keyId)
        XCTAssertEqual(try KeychainAppAttestKeyStore(service: service).load(), keyId)
        // Its own item: the refresh token beside it is untouched.
        XCTAssertNil(try KeychainRefreshTokenStore(service: service).load())
        try first.delete()
        XCTAssertNil(try KeychainAppAttestKeyStore(service: service).load())
    }

    func testALeftoverKeyIdentifierIsDroppedOnceAfterInstall() throws {
        let suite = "openzcad.app-attest.tests.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let keys = MemoryAppAttestKeyStore()
        try keys.save("from-an-earlier-install")
        KeychainRefreshTokenStore.removeLeftoverAfterInstall(defaults: defaults, appAttestKeys: keys)
        XCTAssertNil(try keys.load())
        try keys.save("this-install")
        KeychainRefreshTokenStore.removeLeftoverAfterInstall(defaults: defaults, appAttestKeys: keys)
        XCTAssertEqual(try keys.load(), "this-install")
    }

    /// The WebView has no way to the key or its routes: no bridge operation
    /// names it, and the proxy refuses the attest routes like every other
    /// sign-in lifecycle route.
    func testTheKeyIsUnreachableFromTheWebView() {
        for op in ["appAttest", "appAttest.keyId", "session.appAttest", "session.attest", "keychain.load"] {
            XCTAssertNil(NativeBridge.operation(["v": 1, "op": op]), op)
        }
        for path in [AppAttestProtocol.challengePath, AppAttestProtocol.attestPath,
                     "/api/auth/desktop/%61ttest", "/api/auth/desktop/attest%2Fchallenge"] {
            for method in ["GET", "POST"] {
                XCTAssertThrowsError(try ApiDestination.resolve(method: method, path: path, shareToken: nil), path)
            }
        }
    }

    // MARK: Helpers

    private static func hex(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }

    @MainActor
    private func assertThrows(_ expected: NativeSessionError, file: StaticString = #filePath, line: UInt = #line,
                              _ body: () async throws -> Void) async {
        do {
            try await body()
            XCTFail("Expected \(expected.message)", file: file, line: line)
        } catch {
            XCTAssertEqual(error as? NativeSessionError, expected, file: file, line: line)
        }
    }
}

/// `DCAppAttestService` stand-in: counts every call and records what it signed.
@MainActor
final class StubAppAttestDevice: AppAttestDevice {
    static let attestation = Data("attestation-object".utf8)
    static func assertion(_ counter: Int) -> Data { Data("assertion-\(counter)".utf8) }

    var isSupported = true
    var generatedKeys: [String] = []
    var attestHashes: [Data] = []
    var assertions: [(keyId: String, hash: Data)] = []
    /// Thrown, in order, by the next `generateAssertion` calls.
    var assertionFailures: [Error] = []

    func generateKey() async throws -> String {
        let keyId = Data(SHA256.hash(data: Data("key-\(generatedKeys.count)".utf8))).base64EncodedString()
        generatedKeys.append(keyId)
        return keyId
    }

    func attestKey(_ keyId: String, clientDataHash: Data) async throws -> Data {
        attestHashes.append(clientDataHash)
        return Self.attestation
    }

    func generateAssertion(_ keyId: String, clientDataHash: Data) async throws -> Data {
        assertions.append((keyId, clientDataHash))
        if !assertionFailures.isEmpty { throw assertionFailures.removeFirst() }
        return Self.assertion(assertions.count)
    }
}
