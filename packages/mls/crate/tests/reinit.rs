use mls_rs::{
    client_builder::MlsConfig,
    identity::{
        basic::{BasicCredential, BasicIdentityProvider},
        SigningIdentity,
    },
    CipherSuite, CipherSuiteProvider, Client, CryptoProvider, ProtocolVersion,
};
use mls_rs_crypto_rustcrypto::RustCryptoProvider;

const SUITE: CipherSuite = CipherSuite::P256_AES128;

fn client(name: &str) -> Client<impl MlsConfig> {
    let crypto = RustCryptoProvider::with_enabled_cipher_suites(vec![SUITE]);
    let (secret, public) = crypto
        .cipher_suite_provider(SUITE)
        .unwrap()
        .signature_key_generate()
        .unwrap();
    let credential = BasicCredential::new(name.as_bytes().to_vec()).into_credential();

    Client::builder()
        .identity_provider(BasicIdentityProvider)
        .crypto_provider(crypto)
        .signing_identity(SigningIdentity::new(credential, public), secret, SUITE)
        .build()
}

// Exercise the upstream #424 case with the provider and features OpenZCAD ships.
#[test]
fn reinit_works_after_removing_a_middle_leaf() {
    let alice = client("alice");
    let bob = client("bob");
    let carol = client("carol");
    let mut alice_group = alice.group_builder().unwrap().build().unwrap();
    let add = alice_group
        .commit_builder()
        .add_member(
            bob.generate_key_package_message(Default::default(), Default::default(), None)
                .unwrap(),
        )
        .unwrap()
        .add_member(
            carol
                .generate_key_package_message(Default::default(), Default::default(), None)
                .unwrap(),
        )
        .unwrap()
        .build()
        .unwrap();
    alice_group.apply_pending_commit().unwrap();
    let (mut carol_group, _) = carol.join_group(None, &add.welcome_messages[0], None).unwrap();
    assert_eq!(carol_group.current_member_index(), 2);

    let removal = alice_group.commit_builder().remove_member(1).unwrap().build().unwrap();
    alice_group.apply_pending_commit().unwrap();
    carol_group.process_incoming_message(removal.commit_message).unwrap();

    let reinit = alice_group
        .commit_builder()
        .reinit(None, ProtocolVersion::MLS_10, SUITE, Default::default())
        .unwrap()
        .build()
        .unwrap();
    alice_group.apply_pending_commit().unwrap();
    carol_group.process_incoming_message(reinit.commit_message).unwrap();

    let alice = alice_group.get_reinit_client(None, None).unwrap();
    let carol = carol_group.get_reinit_client(None, None).unwrap();
    let key_package = carol.generate_key_package(None).unwrap();
    let (alice_group, welcome) = alice.commit(vec![key_package], Default::default(), None).unwrap();
    let (carol_group, _) = carol.join(&welcome[0], None, None).unwrap();

    assert_eq!(alice_group.roster().members_iter().count(), 2);
    assert_eq!(carol_group.roster().members_iter().count(), 2);
}
