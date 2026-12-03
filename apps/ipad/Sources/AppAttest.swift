import CryptoKit
import DeviceCheck
import Foundation

/// Apple App Attest for the native sign-in (the server side is
/// `iosAttestClientData`, `iosStartClientData`, `registerIosAppAttestKey` and
/// `startDesktopAuthorization` in `apps/web/worker/auth.ts`).
///
/// The client id `openzcad-ios` is public, so the server starts an
/// `openzcad-ios` sign-in only with an App Attest assertion from a key Apple
/// certified for this app:
///
/// 1. Once per install: `generateKey()`, then
///    `POST /api/auth/desktop/attest/challenge` `{ clientId }` →
///    `{ challenge, expiresInSeconds }`, `attestKey(keyId, SHA256(attest
///    client data))` and `POST /api/auth/desktop/attest`
///    `{ clientId, keyId, challenge, attestation }` → 201. The key identifier
///    is kept only once the server registered it, as the Keychain item
///    `ios-app-attest-key` (after first unlock, this device only).
/// 2. Every sign-in start: a fresh challenge, then `generateAssertion(keyId,
///    SHA256(start client data))`, sent as `appAttest: { keyId, challenge,
///    assertion }` in the `/api/auth/desktop/start` body (`NativeSession`).
///
/// Client data is UTF-8, its lines joined by `\n`, byte for byte what the
/// server hashes. Base64 is standard and padded (`Data.base64EncodedString()`).
/// Nothing here is logged, and nothing here is reachable from the WebView:
/// the bridge has no attest operation and the proxy refuses every
/// `/api/auth/desktop/*` route but config and logout.
enum AppAttestProtocol {
    static let attestVersion = "openzcad-ios-attest/v1"
    static let startVersion = "openzcad-ios-start/v1"
    static let challengePath = "/api/auth/desktop/attest/challenge"
    static let attestPath = "/api/auth/desktop/attest"

    /// What `attestKey` signs (`iosAttestClientData`).
    static func attestClientData(challenge: String) -> Data {
        Data([attestVersion, challenge].joined(separator: "\n").utf8)
    }

    /// What a start assertion signs (`iosStartClientData`).
    static func startClientData(challenge: String, clientId: String, state: String, codeChallenge: String) -> Data {
        Data([startVersion, challenge, clientId, state, codeChallenge].joined(separator: "\n").utf8)
    }

    static func clientDataHash(_ clientData: Data) -> Data {
        Data(SHA256.hash(data: clientData))
    }

    /// A server challenge: 43 base64url characters (32 random bytes), so it
    /// can never carry the client data's separator.
    static func isChallenge(_ value: String) -> Bool {
        value.utf8.count == 43
            && value.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }
    }
}

/// The server's App Attest refusals (`IOS_APP_ATTEST_*` in auth.ts).
enum AppAttestCode {
    static let required = "IOS_APP_ATTEST_REQUIRED"
    static let invalid = "IOS_APP_ATTEST_INVALID"
    static let keyUnknown = "IOS_APP_ATTEST_KEY_UNKNOWN"
    static let challengeInvalid = "IOS_APP_ATTEST_CHALLENGE_INVALID"
    static let unavailable = "IOS_APP_ATTEST_UNAVAILABLE"

    /// The app's own copy for each refusal it cannot recover from by itself.
    static func error(for code: String?) -> NativeSessionError? {
        switch code {
        case required, invalid: return .appAttestRejected
        case unavailable: return .appAttestServerUnavailable
        case keyUnknown, challengeInvalid: return .appAttestRetryFailed
        default: return nil
        }
    }
}

extension NativeSessionError {
    static let appAttestUnsupported = NativeSessionError(
        message: "This device cannot verify the OpenZCAD app, so it cannot sign in. Use OpenZCAD on the web, or sign in on another iPhone or iPad.")
    static let appAttestRejected = NativeSessionError(
        message: "This copy of the OpenZCAD app could not be verified. Install it from the App Store or TestFlight and try again.")
    static let appAttestServerUnavailable = NativeSessionError(
        message: "Signing in from the iPhone and iPad app is not available on this server.")
    static let appAttestRetryFailed = NativeSessionError(
        message: "OpenZCAD could not verify this app with the server. Try again.")
    static let appAttestAppleUnavailable = NativeSessionError(
        message: "Apple's app verification service could not be reached. Try again later.")
    static let appAttestDeviceFailed = NativeSessionError(
        message: "OpenZCAD could not verify this app on this device. Try again.")
}

/// The device side of App Attest: `DCAppAttestService` in the app, a stub in
/// tests (the Simulator has no App Attest).
@MainActor
protocol AppAttestDevice: AnyObject {
    var isSupported: Bool { get }
    func generateKey() async throws -> String
    func attestKey(_ keyId: String, clientDataHash: Data) async throws -> Data
    func generateAssertion(_ keyId: String, clientDataHash: Data) async throws -> Data
}

@MainActor
final class SystemAppAttestDevice: AppAttestDevice {
    var isSupported: Bool { DCAppAttestService.shared.isSupported }

    func generateKey() async throws -> String {
        try await DCAppAttestService.shared.generateKey()
    }

    func attestKey(_ keyId: String, clientDataHash: Data) async throws -> Data {
        try await DCAppAttestService.shared.attestKey(keyId, clientDataHash: clientDataHash)
    }

    func generateAssertion(_ keyId: String, clientDataHash: Data) async throws -> Data {
        try await DCAppAttestService.shared.generateAssertion(keyId, clientDataHash: clientDataHash)
    }
}

/// Where the registered key identifier is kept: the Keychain in the app,
/// memory in tests.
protocol AppAttestKeyStore: AnyObject {
    func load() throws -> String?
    func save(_ keyId: String) throws
    func delete() throws
}

/// The generic-password item `ios-app-attest-key` for this bundle, beside
/// `ios-refresh` and with the same protection.
final class KeychainAppAttestKeyStore: AppAttestKeyStore {
    static let account = "ios-app-attest-key"
    private let item: KeychainRefreshTokenStore

    init(service: String = Bundle.main.bundleIdentifier ?? "app.esau.openzcad.ios") {
        item = KeychainRefreshTokenStore(service: service, account: Self.account)
    }

    func load() throws -> String? { try item.load() }
    func save(_ keyId: String) throws { try item.save(keyId) }
    func delete() throws { try item.delete() }
}

final class MemoryAppAttestKeyStore: AppAttestKeyStore {
    private var keyId: String?
    func load() throws -> String? { keyId }
    func save(_ keyId: String) throws { self.keyId = keyId }
    func delete() throws { keyId = nil }
}

/// The `appAttest` member of a start body.
struct AppAttestStartProof: Equatable {
    let keyId: String
    let challenge: String
    let assertion: String

    var body: [String: String] { ["keyId": keyId, "challenge": challenge, "assertion": assertion] }
}

/// Keeps this install's attested key and makes each start's assertion.
@MainActor
final class NativeAppAttest {
    let device: AppAttestDevice
    let keys: AppAttestKeyStore
    private let http: NativeHTTP
    /// The one key registration in flight: concurrent sign-ins share it, so
    /// they never generate or attest two keys.
    private var provisioning: Task<String, Error>?

    init(device: AppAttestDevice, keys: AppAttestKeyStore, http: NativeHTTP) {
        self.device = device
        self.keys = keys
        self.http = http
    }

    var isSupported: Bool { device.isSupported }

    /// The assertion for one start. Refuses before any request when the
    /// device has no App Attest. A key the device no longer has (an
    /// `invalidKey` from `generateAssertion`) is replaced once.
    func startProof(clientId: String, state: String, codeChallenge: String) async throws -> AppAttestStartProof {
        guard device.isSupported else { throw NativeSessionError.appAttestUnsupported }
        var replaced = false
        while true {
            let keyId = try await registeredKey()
            let challenge = try await fetchChallenge()
            let clientData = AppAttestProtocol.startClientData(challenge: challenge, clientId: clientId, state: state,
                                                               codeChallenge: codeChallenge)
            do {
                let assertion = try await device.generateAssertion(
                    keyId, clientDataHash: AppAttestProtocol.clientDataHash(clientData))
                return AppAttestStartProof(keyId: keyId, challenge: challenge,
                                           assertion: assertion.base64EncodedString())
            } catch let error as DCError where error.code == .invalidKey && !replaced {
                replaced = true
                forgetKey(keyId)
            } catch {
                throw Self.deviceError(error)
            }
        }
    }

    /// Drops `keyId` if it is still the stored key, so the next start attests
    /// a new one. A newer key another sign-in registered stays.
    func forgetKey(_ keyId: String) {
        if (try? keys.load()) == keyId { try? keys.delete() }
    }

    /// The stored key, or a new one generated, attested and registered now.
    func registeredKey() async throws -> String {
        if let provisioning { return try await provisioning.value }
        if let keyId = try loadKey() { return keyId }
        let task = Task { try await self.provisionKey() }
        provisioning = task
        defer { provisioning = nil }
        return try await task.value
    }

    private func loadKey() throws -> String? {
        do { return try keys.load() } catch { throw NativeSessionError.keychain }
    }

    /// Generates, attests and registers a new key. A challenge that expired
    /// while Apple attested (`IOS_APP_ATTEST_CHALLENGE_INVALID`) is replaced
    /// once, with a new key: nothing was registered for the first.
    private func provisionKey() async throws -> String {
        var retried = false
        while true {
            let challenge = try await fetchChallenge()
            let keyId: String
            let attestation: Data
            do {
                keyId = try await device.generateKey()
                attestation = try await device.attestKey(
                    keyId, clientDataHash: AppAttestProtocol.clientDataHash(
                        AppAttestProtocol.attestClientData(challenge: challenge)))
            } catch {
                throw Self.deviceError(error)
            }
            let (data, response) = try await http.postJSON(AppAttestProtocol.attestPath, [
                "clientId": NativeAPI.clientId, "keyId": keyId, "challenge": challenge,
                "attestation": attestation.base64EncodedString()
            ])
            if response.statusCode == 201 {
                do { try keys.save(keyId) } catch { throw NativeSessionError.keychain }
                return keyId
            }
            let code = NativeHTTP.errorCode(data)
            if !retried, code == AppAttestCode.challengeInvalid {
                retried = true
                continue
            }
            throw AppAttestCode.error(for: code)
                ?? NativeHTTP.serverError(data, fallback: "OpenZCAD could not verify this app.")
        }
    }

    private func fetchChallenge() async throws -> String {
        let (data, response) = try await http.postJSON(AppAttestProtocol.challengePath, ["clientId": NativeAPI.clientId])
        guard (200..<300).contains(response.statusCode) else {
            throw AppAttestCode.error(for: NativeHTTP.errorCode(data))
                ?? NativeHTTP.serverError(data, fallback: "Sign-in is unavailable.")
        }
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let challenge = object["challenge"] as? String, AppAttestProtocol.isChallenge(challenge)
        else { throw NativeSessionError.invalidResponse }
        return challenge
    }

    /// The device's failures as copy, never with the key or challenge in it.
    private static func deviceError(_ error: Error) -> Error {
        if let error = error as? NativeSessionError { return error }
        guard let error = error as? DCError else { return NativeSessionError.appAttestDeviceFailed }
        switch error.code {
        case .featureUnsupported: return NativeSessionError.appAttestUnsupported
        case .serverUnavailable: return NativeSessionError.appAttestAppleUnavailable
        default: return NativeSessionError.appAttestDeviceFailed
        }
    }
}
