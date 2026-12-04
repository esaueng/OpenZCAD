# Seal 2 interoperability checker

Run `pnpm check:seal2-interop` from the repository root with Go 1.26.11 or
later. The checker uses the Go standard library, with no external modules.

The reader follows the [ADR-024 Seal 2 section](../../docs/adrs/ADR-024-end-to-end-encrypted-projects.md#seal-2)
and the [canonical context format](../../packages/crypto/README.md#key-wrapping).
It opens the fixed account key and identity ML-DSA seed in the
[shared fixture](../../apps/desktop/device-keys/src/seal2_vectors.txt).
It checks the recipient and ephemeral P-256 public keys, the recipient
ML-KEM public key hash, both shared secrets, each encoded context and
HKDF key, the IV and the recovered plaintext byte for byte. Go's public
`crypto/mlkem` API generates encapsulation randomness internally. The
checker uses the recipient seed to verify the fixed ciphertext by
decapsulation.

The shared negatives replace the ML-KEM ciphertext, use a GCM payload
sealed with an incorrect ML-KEM recipient key hash, deliver a valid Seal 1
record at the PQ floor, and truncate each positive record at the
published offsets. Go and the RustCrypto test enforce the floor at their
record parser. The TypeScript test calls the Worker's post-floor delivery
validator.

The reusable CI workflow runs the Go and RustCrypto checkers in
`checks / validate` on pull requests and merge groups that change the
Seal 2 inputs. The TypeScript check runs in the root unit suite.
