// This test-only reader follows ADR-024's Seal 2 wire format and the
// canonical string context encoding in packages/crypto/README.md.
package seal2

import (
	"bufio"
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/hkdf"
	"crypto/mlkem"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"os"
	"strings"
	"testing"
)

const (
	kemOffset = 1 + 65
	ivOffset  = kemOffset + mlkem.CiphertextSize768
	gcmOffset = ivOffset + 12
	keySize   = 32
	tagSize   = 16
)

var (
	errFormat = errors.New("invalid Seal 2 record")
	errFloor  = errors.New("Seal 1 delivery refused at the PQ floor")
	errTag    = errors.New("Seal 2 authentication failed")
)

type record struct {
	version, ephemeral, encapsulation, nonce, ciphertext, tag []byte
}

// Both fixed vectors carry a 32-byte key. Account-key delivery at the PQ
// floor requires version 2 before any cryptographic operation.
func parse(recordBytes []byte) (record, error) {
	if len(recordBytes) > 0 && recordBytes[0] == 1 {
		return record{}, errFloor
	}
	if len(recordBytes) != gcmOffset+keySize+tagSize || recordBytes[0] != 2 {
		return record{}, errFormat
	}
	return record{
		version:       recordBytes[:1],
		ephemeral:     recordBytes[1:kemOffset],
		encapsulation: recordBytes[kemOffset:ivOffset],
		nonce:         recordBytes[ivOffset:gcmOffset],
		ciphertext:    recordBytes[gcmOffset : gcmOffset+keySize],
		tag:           recordBytes[gcmOffset+keySize:],
	}, nil
}

type wrapContext struct {
	method, purpose, unlockID, userID string
}

func (c wrapContext) encode() []byte {
	var encoded []byte
	// Canonical alphabetical order of field names.
	for _, field := range [][2]string{
		{"method", c.method}, {"purpose", c.purpose},
		{"unlockId", c.unlockID}, {"userId", c.userID},
	} {
		name, value := field[0], field[1]
		encoded = append(encoded, byte(len(name)))
		encoded = append(encoded, name...)
		encoded = append(encoded, 1) // UTF-8 string
		encoded = binary.BigEndian.AppendUint16(encoded, uint16(len(value)))
		encoded = append(encoded, value...)
	}
	return encoded
}

type recipient struct {
	p256  *ecdh.PrivateKey
	mlkem *mlkem.DecapsulationKey768
}

type opened struct {
	ecdhSecret, mlkemSecret, kek, plaintext []byte
}

func (keys recipient) open(data []byte, context wrapContext) (opened, error) {
	r, err := parse(data)
	if err != nil {
		return opened{}, err
	}
	ephemeral, err := ecdh.P256().NewPublicKey(r.ephemeral)
	if err != nil {
		return opened{}, err
	}
	ecdhSecret, err := keys.p256.ECDH(ephemeral)
	if err != nil {
		return opened{}, err
	}
	mlkemSecret, err := keys.mlkem.Decapsulate(r.encapsulation)
	if err != nil {
		return opened{}, err
	}
	recipientHash := sha256.Sum256(keys.mlkem.EncapsulationKey().Bytes())
	salt := bytes.Join([][]byte{r.ephemeral, keys.p256.PublicKey().Bytes(), recipientHash[:], r.encapsulation}, nil)
	ikm := bytes.Join([][]byte{ecdhSecret, mlkemSecret}, nil)
	kek, err := hkdf.Key(sha256.New, ikm, salt, "OpenZCAD E2EE v2 seal "+context.purpose, keySize)
	if err != nil {
		return opened{}, err
	}
	block, err := aes.NewCipher(kek)
	if err != nil {
		return opened{}, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return opened{}, err
	}
	aad := bytes.Join([][]byte{r.version, r.ephemeral, r.encapsulation, context.encode()}, nil)
	plaintext, err := gcm.Open(nil, r.nonce, bytes.Join([][]byte{r.ciphertext, r.tag}, nil), aad)
	if err != nil {
		return opened{}, errTag
	}
	return opened{ecdhSecret, mlkemSecret, kek, plaintext}, nil
}

type vectors map[string][]byte

func readVectors(t *testing.T) vectors {
	t.Helper()
	file, err := os.Open("../../apps/desktop/device-keys/src/seal2_vectors.txt")
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()

	scanner := bufio.NewScanner(file)
	fields := make(vectors)
	var name string
	for scanner.Scan() {
		line := scanner.Text()
		switch {
		case strings.HasPrefix(line, "#") || strings.TrimSpace(line) == "":
			continue
		case strings.HasSuffix(line, ":"):
			name = strings.TrimSuffix(line, ":")
			if _, exists := fields[name]; exists {
				t.Fatalf("duplicate fixture field %q", name)
			}
			fields[name] = nil
		case name != "" && strings.HasPrefix(line, "  "):
			chunk, err := hex.DecodeString(strings.TrimSpace(line))
			if err != nil {
				t.Fatalf("%s: %v", name, err)
			}
			fields[name] = append(fields[name], chunk...)
		default:
			t.Fatalf("unexpected fixture line %q", line)
		}
	}
	if err := scanner.Err(); err != nil {
		t.Fatal(err)
	}
	return fields
}

func (v vectors) require(t *testing.T, name string, actual []byte) {
	t.Helper()
	if expected := v[name]; len(expected) == 0 || !bytes.Equal(actual, expected) {
		t.Errorf("%s: got %x, want %x", name, actual, expected)
	}
}

func TestSeal2(t *testing.T) {
	v := readVectors(t)
	p256, err := ecdh.P256().NewPrivateKey(v["recipient_ecdh_private_key"])
	if err != nil {
		t.Fatal(err)
	}
	kem, err := mlkem.NewDecapsulationKey768(v["ml_kem_seed"])
	if err != nil {
		t.Fatal(err)
	}
	keys := recipient{p256, kem}
	ephemeral, err := ecdh.P256().NewPrivateKey(v["ephemeral_ecdh_private_key"])
	if err != nil {
		t.Fatal(err)
	}
	v.require(t, "recipient_ecdh_public_key", p256.PublicKey().Bytes())
	v.require(t, "ephemeral_ecdh_public_key", ephemeral.PublicKey().Bytes())
	kemHash := sha256.Sum256(kem.EncapsulationKey().Bytes())
	v.require(t, "ml_kem_public_key_hash", kemHash[:])

	account := wrapContext{"device", "account-key", "dev_1", "usr_1"}
	cases := map[string]wrapContext{
		"account_key":     account,
		"identity_pq_key": {"recovery-key", "identity-pq-key", "rk_1", "usr_1"},
	}
	cuts := v["truncation_lengths"]
	wantCuts := []uint16{0, 1, kemOffset, ivOffset, gcmOffset, gcmOffset + keySize, gcmOffset + keySize + tagSize - 1}
	if len(cuts) != 2*len(wantCuts) {
		t.Fatal("incomplete truncation fixture")
	}
	for i, want := range wantCuts {
		if binary.BigEndian.Uint16(cuts[2*i:]) != want {
			t.Fatalf("truncation %d should end at byte %d", i, want)
		}
	}
	for name, context := range cases {
		t.Run(name, func(t *testing.T) {
			data := v[name+"_record"]
			r, err := parse(data)
			if err != nil {
				t.Fatal(err)
			}
			v.require(t, "ephemeral_ecdh_public_key", r.ephemeral)
			v.require(t, "iv", r.nonce)
			v.require(t, name+"_context", context.encode())
			got, err := keys.open(data, context)
			if err != nil {
				t.Fatal(err)
			}
			v.require(t, "ecdh_shared_secret", got.ecdhSecret)
			v.require(t, "ml_kem_shared_secret", got.mlkemSecret)
			v.require(t, name+"_kek", got.kek)
			v.require(t, name+"_plaintext", got.plaintext)
			for i := 0; i < len(cuts); i += 2 {
				length := binary.BigEndian.Uint16(cuts[i:])
				if _, err := keys.open(data[:length], context); err != errFormat {
					t.Errorf("truncation at %d: got %v, want %v", length, err, errFormat)
				}
			}
		})
	}

	t.Run("invalid_account_key_deliveries", func(t *testing.T) {
		checkReplacement := func(field string, start, end int) {
			t.Helper()
			data := bytes.Clone(v["account_key_record"])
			if len(data) != gcmOffset+keySize+tagSize {
				t.Fatal("invalid positive account-key fixture")
			}
			replacement := v[field]
			if len(replacement) != end-start || bytes.Equal(data[start:end], replacement) {
				t.Fatalf("%s: invalid replacement bytes", field)
			}
			copy(data[start:end], replacement)
			if _, err := keys.open(data, account); err != errTag {
				t.Errorf("%s: got %v, want %v", field, err, errTag)
			}
		}
		checkReplacement("swapped_ml_kem_ciphertext", kemOffset, ivOffset)
		checkReplacement("wrong_recipient_hash_payload", gcmOffset, gcmOffset+keySize+tagSize)
		if _, err := keys.open(v["seal1_account_key_record"], account); err != errFloor {
			t.Errorf("Seal 1 after PQ floor: got %v, want %v", err, errFloor)
		}
	})
}
