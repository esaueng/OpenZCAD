//! Full-record qualification with RustCrypto and the host's device-key
//! operations. The production host provides ECDH and ML-KEM over IPC.

use super::*;
use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use hkdf::Hkdf;
use sha2::{Digest, Sha256};

const KEM_START: usize = 1 + 65;
const IV_START: usize = KEM_START + 1088;
const PAYLOAD_START: usize = IV_START + 12;
const RECORD_LEN: usize = PAYLOAD_START + 32 + 16;

struct Context {
    purpose: &'static str,
    method: &'static str,
    unlock_id: &'static str,
}

impl Context {
    fn encode(&self) -> Vec<u8> {
        let mut bytes = Vec::new();
        for (label, value) in [
            ("method", self.method),
            ("purpose", self.purpose),
            ("unlockId", self.unlock_id),
            ("userId", "usr_1"),
        ] {
            bytes.push(label.len().try_into().unwrap());
            bytes.extend_from_slice(label.as_bytes());
            bytes.push(1);
            bytes.extend_from_slice(&u16::try_from(value.len()).unwrap().to_be_bytes());
            bytes.extend_from_slice(value.as_bytes());
        }
        bytes
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Reject {
    Floor,
    Format,
    Authentication,
}

struct Opened {
    ecdh: Vec<u8>,
    kem: Vec<u8>,
    kek: [u8; 32],
    plaintext: Vec<u8>,
}

fn open(
    data: &[u8],
    context: &Context,
    store: &MemoryStore,
    key_id: &str,
    recipient_public: &[u8],
    recipient_kem_hash: &[u8],
) -> Result<Opened, Reject> {
    if data.first() == Some(&1) {
        return Err(Reject::Floor);
    }
    if data.first() != Some(&2) || data.len() != RECORD_LEN {
        return Err(Reject::Format);
    }
    let ephemeral = &data[1..KEM_START];
    let encapsulation = &data[KEM_START..IV_START];
    let nonce = Nonce::try_from(&data[IV_START..PAYLOAD_START]).unwrap();
    let ecdh = derive(store, key_id, ephemeral).unwrap();
    let kem = decapsulate(store, key_id, encapsulation).unwrap();
    let salt = [
        ephemeral,
        recipient_public,
        recipient_kem_hash,
        encapsulation,
    ]
    .concat();
    let mut kek = [0; 32];
    Hkdf::<Sha256>::new(Some(&salt), &[ecdh.as_slice(), kem.as_slice()].concat())
        .expand(
            format!("OpenZCAD E2EE v2 seal {}", context.purpose).as_bytes(),
            &mut kek,
        )
        .unwrap();
    let aad = [&data[..IV_START], context.encode().as_slice()].concat();
    let plaintext = Aes256Gcm::new_from_slice(&kek)
        .unwrap()
        .decrypt(
            &nonce,
            Payload {
                msg: &data[PAYLOAD_START..],
                aad: &aad,
            },
        )
        .map_err(|_| Reject::Authentication)?;
    Ok(Opened {
        ecdh,
        kem: kem.to_vec(),
        kek,
        plaintext,
    })
}

#[test]
fn opens_shared_seal2_vectors() {
    let vectors = read_cross_vectors(include_str!("../seal2_vectors.txt"));
    let get = |name: &str| vectors[name].as_slice();
    let key_id = format!("{KEY_ID_PREFIX}{}", "cd".repeat(KEY_ID_HEX_BYTES));
    let store = MemoryStore::default();
    store
        .put(&unlock_account(&key_id), get("recipient_ecdh_private_key"))
        .unwrap();
    store
        .put(&ml_kem_account(&key_id), get("ml_kem_seed"))
        .unwrap();
    let recipient = load_secret(&store, &unlock_account(&key_id)).unwrap();
    let recipient_public = public_bytes(&recipient);
    let ephemeral = SecretKey::from_slice(get("ephemeral_ecdh_private_key")).unwrap();
    let ephemeral_public = public_bytes(&ephemeral);
    let kem = ml_kem_key(get("ml_kem_seed")).unwrap();
    let kem_hash = Sha256::digest(ml_kem_public(&kem));
    assert_eq!(recipient_public, get("recipient_ecdh_public_key"));
    assert_eq!(ephemeral_public, get("ephemeral_ecdh_public_key"));
    assert_eq!(kem_hash.as_slice(), get("ml_kem_public_key_hash"));

    let account = Context {
        purpose: "account-key",
        method: "device",
        unlock_id: "dev_1",
    };
    let identity = Context {
        purpose: "identity-pq-key",
        method: "recovery-key",
        unlock_id: "rk_1",
    };
    let open_record = |data: &[u8], context: &Context| {
        open(data, context, &store, &key_id, &recipient_public, &kem_hash)
    };
    let cuts: Vec<_> = get("truncation_lengths")
        .chunks(2)
        .map(|pair| usize::from(u16::from_be_bytes(pair.try_into().unwrap())))
        .collect();
    assert_eq!(
        cuts,
        [
            0,
            1,
            KEM_START,
            IV_START,
            PAYLOAD_START,
            RECORD_LEN - 16,
            RECORD_LEN - 1
        ]
    );
    for (prefix, context) in [("account_key", &account), ("identity_pq_key", &identity)] {
        let field = |name| get(&format!("{prefix}_{name}"));
        let record = field("record");
        let opened = open_record(record, context).unwrap();
        assert_eq!(&record[1..KEM_START], ephemeral_public);
        assert_eq!(&record[IV_START..PAYLOAD_START], get("iv"));
        assert_eq!(context.encode(), field("context"));
        assert_eq!(opened.ecdh, get("ecdh_shared_secret"));
        assert_eq!(opened.kem, get("ml_kem_shared_secret"));
        assert_eq!(opened.kek, field("kek"));
        assert_eq!(opened.plaintext, field("plaintext"));
        for &cut in &cuts {
            assert_eq!(
                open_record(&record[..cut], context).err(),
                Some(Reject::Format),
                "{prefix} at {cut} bytes"
            );
        }
    }
    for (field, range) in [
        ("swapped_ml_kem_ciphertext", KEM_START..IV_START),
        ("wrong_recipient_hash_payload", PAYLOAD_START..RECORD_LEN),
    ] {
        let mut record = get("account_key_record").to_vec();
        assert_ne!(&record[range.clone()], get(field));
        record[range].copy_from_slice(get(field));
        assert_eq!(
            open_record(&record, &account).err(),
            Some(Reject::Authentication),
            "{field}"
        );
    }
    assert_eq!(
        open_record(get("seal1_account_key_record"), &account).err(),
        Some(Reject::Floor)
    );
}
