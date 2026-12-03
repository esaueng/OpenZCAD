//! ADR-024 stage (c) spike scenarios ("Open before stage (c)", items 1–5).

use super::*;
use crate::pq::{HybridKem, OzSuite, CLASSICAL_SUITE, PQ_SUITE};
use hpke::{
    aead::AesGcm128, kdf::HkdfSha256, kem::MlKem768P256, Deserializable as _, Kem as _, OpModeR,
    OpModeS, Serializable as _,
};
use mls_rs::{
    extension::recommended::LastResortKeyPackageExt, group::CommitEffect,
    ProtocolVersion,
};
use mls_rs_core::crypto::{HpkeCiphertext, HpkeContextR as _, HpkeContextS as _, HpkePublicKey};

fn finish(report: &Report) -> Result<String, JsValue> {
    serde_json::to_string(report).map_err(|e| JsValue::from_str(&e.to_string()))
}

fn ok_if(cond: bool, yes: String, no: &str) -> R<String> {
    if cond { Ok(yes) } else { Err(format!("{no} ({yes})")) }
}

// ---------------------------------------------------------------------------
// 1. Provider conformance: the spike's MLKEM768-P256 HPKE against rust-hpke's
//    own (KAT-tested) implementation, in the same WASM host.

#[wasm_bindgen]
pub async fn run_conformance() -> Result<String, JsValue> {
    configure(PQ_SUITE.raw_value(), false);
    let mut report = Report::new();
    if let Err(e) = conformance(&mut report).await {
        report.step("aborted", Err(e));
    }
    finish(&report)
}

async fn conformance(report: &mut Report) -> R<()> {
    let provider = Provider::new();
    let cs = provider.cipher_suite_provider(PQ_SUITE).ok_or("PQ suite unsupported")?;
    if !matches!(cs, OzSuite::Pq(_)) {
        return Err("PQ suite did not select the hybrid provider".into());
    }
    let info = b"openzcad spike info";
    let aad = b"openzcad spike aad";
    let pt = b"group secrets stand-in: 32 bytes!";

    // DeriveKeyPair: the provider's kem_derive equals draft-ietf-hpke-pq
    // DeriveKeyPair(ikm) as rust-hpke computes it.
    let mut ikm = [0u8; 32];
    CipherSuiteProvider::random_bytes(&cs, &mut ikm).map_err(s)?;
    let (sk, pk) = cs.kem_derive(&ikm).await.map_err(s)?;
    let (ref_sk, ref_pk) = MlKem768P256::derive_keypair(&ikm);
    report.sizes.insert("hpke_public_key".into(), pk.len());
    report.sizes.insert("hpke_secret_key".into(), sk.len());
    report.step(
        "DeriveKeyPair matches draft-ietf-hpke-pq (rust-hpke)",
        ok_if(
            pk.as_ref() == ref_pk.to_bytes().as_slice() && sk.as_ref() == ref_sk.to_bytes().as_slice(),
            format!("{}-byte public key, {}-byte seed", pk.len(), sk.len()),
            "derived keys differ",
        ),
    );

    // Provider seals, rust-hpke opens.
    let ct = cs.hpke_seal(&pk, info, Some(aad), pt).await.map_err(s)?;
    report.sizes.insert("hpke_kem_output".into(), ct.kem_output.len());
    let enc = <MlKem768P256 as hpke::Kem>::EncappedKey::from_bytes(&ct.kem_output).map_err(s)?;
    let opened = hpke::single_shot_open::<AesGcm128, HkdfSha256, MlKem768P256>(
        &OpModeR::Base,
        &ref_sk,
        &enc,
        info,
        &ct.ciphertext,
        aad,
    )
    .map_err(s)?;
    report.step(
        "provider seal → rust-hpke open (Base mode)",
        ok_if(opened == pt, format!("{}-byte enc", ct.kem_output.len()), "plaintext differs"),
    );

    // rust-hpke seals, provider opens.
    let (enc2, ct2) = hpke::single_shot_seal::<AesGcm128, HkdfSha256, MlKem768P256>(
        &OpModeS::Base,
        &ref_pk,
        info,
        pt,
        aad,
    )
    .map_err(s)?;
    let ct2 = HpkeCiphertext { kem_output: enc2.to_bytes().to_vec(), ciphertext: ct2 };
    let opened2 = cs.hpke_open(&ct2, &sk, &pk, info, Some(aad)).await.map_err(s)?;
    report.step(
        "rust-hpke seal → provider open (Base mode)",
        ok_if(opened2.as_slice() == pt, "ok".into(), "plaintext differs"),
    );

    // Exporter (MLS external init uses SetupBaseS + Export).
    let (enc3, ctx_s) = cs.hpke_setup_s(&pk, info).await.map_err(s)?;
    let exported = ctx_s.export(b"external init", 32).await.map_err(s)?;
    let ref_ctx = hpke::setup_receiver::<AesGcm128, HkdfSha256, MlKem768P256>(
        &OpModeR::Base,
        &ref_sk,
        &<MlKem768P256 as hpke::Kem>::EncappedKey::from_bytes(&enc3).map_err(s)?,
        info,
    )
    .map_err(s)?;
    let mut ref_out = [0u8; 32];
    ref_ctx.export(b"external init", &mut ref_out).map_err(s)?;
    let ctx_r = cs.hpke_setup_r(&enc3, &sk, &pk, info).await.map_err(s)?;
    let exported_r = ctx_r.export(b"external init", 32).await.map_err(s)?;
    report.step(
        "HPKE exporter agrees (external init path)",
        ok_if(exported.as_slice() == ref_out && exported_r.as_slice() == ref_out, "ok".into(), "exports differ"),
    );

    // Both halves matter: corrupting either half of the encapsulation makes
    // decapsulation produce another secret (ML-KEM implicit rejection), so
    // the AEAD open fails.
    let mut results = Vec::new();
    for (label, offset) in [("ML-KEM ciphertext", 10usize), ("P-256 share", 1088 + 20)] {
        let mut bad = ct.clone();
        bad.kem_output[offset] ^= 0x01;
        let r = cs.hpke_open(&bad, &sk, &pk, info, Some(aad)).await;
        results.push((label, r.is_err()));
    }
    report.step(
        "tampering with either KEM half fails the open",
        ok_if(results.iter().all(|(_, e)| *e), format!("{results:?}"), "a tampered open succeeded"),
    );

    // Public key validation.
    let classical = provider.cipher_suite_provider(CLASSICAL_SUITE).ok_or("classical unsupported")?;
    let (_, p256_pk) = classical.kem_generate().await.map_err(s)?;
    let mut bad_point = pk.to_vec();
    let last = bad_point.len() - 1;
    bad_point[last] ^= 0xFF; // P-256 point no longer on the curve
    let truncated = HpkePublicKey::from(pk[..pk.len() - 1].to_vec());
    let checks = [
        ("valid key", cs.kem_public_key_validate(&pk).is_ok()),
        ("P-256-only key refused", cs.kem_public_key_validate(&p256_pk).is_err()),
        ("truncated key refused", cs.kem_public_key_validate(&truncated).is_err()),
        ("off-curve P-256 half refused", cs.kem_public_key_validate(&HpkePublicKey::from(bad_point)).is_err()),
    ];
    report.step(
        "kem_public_key_validate",
        ok_if(checks.iter().all(|(_, ok)| *ok), format!("{checks:?}"), "a validation check failed"),
    );

    // The classical suite in the same provider is unchanged RustCrypto 0x0002.
    let (csk, cpk) = classical.kem_generate().await.map_err(s)?;
    let cct = classical.hpke_seal(&cpk, info, Some(aad), pt).await.map_err(s)?;
    let copen = classical.hpke_open(&cct, &csk, &cpk, info, Some(aad)).await.map_err(s)?;
    report.sizes.insert("classical_hpke_kem_output".into(), cct.kem_output.len());
    report.step(
        "classical suite 0x0002 unchanged in the same provider",
        ok_if(
            copen.as_slice() == pt && classical.cipher_suite() == CLASSICAL_SUITE && cs.cipher_suite() == PQ_SUITE,
            format!("suites {:?} / {:?}", classical.cipher_suite(), cs.cipher_suite()),
            "classical round trip failed",
        ),
    );

    // The generic mls-rs-crypto-hpke derive (dkp_prk first) differs from
    // the draft's DeriveKeyPair: the override in pq.rs is required.
    if let OzSuite::Pq(inner) = &cs {
        let (_, generic_pk) = inner.kem_derive(&ikm).await.map_err(s)?;
        report.step(
            "generic mls-rs-crypto-hpke derive differs (override needed)",
            ok_if(generic_pk != pk, "differs, as expected".into(), "unexpectedly equal"),
        );
    }
    let _ = HybridKem;
    Ok(())
}

// ---------------------------------------------------------------------------
// Helpers for the multi-device scenarios

/// The same device key, with a version 3 (hybrid) certification stand-in.
fn v3_identity<C: MlsConfig>(d: &Device<C>) -> R<SigningIdentity> {
    let cred = DeviceCredential {
        user_id: d.user.clone(),
        device_id: d.name.as_bytes().to_vec(),
        certification: vec![0xC3; CERT_V3_BYTES],
    };
    let credential = Credential::Custom(CustomCredential::new(
        DEVICE_CREDENTIAL,
        cred.mls_encode_to_vec().map_err(s)?,
    ));
    Ok(SigningIdentity::new(credential, d.identity.signature_key.clone()))
}

fn last_resort_ext() -> R<ExtensionList> {
    let mut list = ExtensionList::new();
    list.set_from(LastResortKeyPackageExt).map_err(s)?;
    Ok(list)
}

fn parse_list(csv: &str) -> Vec<u32> {
    csv.split(',').filter_map(|x| x.trim().parse().ok()).collect()
}

/// Leaves up to and including the rightmost member: what mls-rs's trimmed
/// node vector holds (2 × span − 1 nodes), and so what its ReInit check
/// compares.
fn leaf_span(group: &Group<impl MlsConfig>) -> u32 {
    group.roster().members().iter().map(|m| m.index).max().unwrap_or(0) + 1
}

// ---------------------------------------------------------------------------
// 2 + 3. ReInit from a classical group to the PQ suite

/// `leaves` devices: leaf 0 is the owner A1, leaf i is device D{i} of user
/// U{i} (editor). `remove`: leaves the owner removes in an ordinary Commit
/// before the ReInit. `omit`: leaves whose KeyPackage the owner leaves out of
/// the reinit. `offline`: one leaf that is offline during the ReInit and is
/// welcomed with its last-resort PQ KeyPackage, joining when it returns.
#[wasm_bindgen]
pub async fn run_reinit_scenario(
    project_id: String,
    hooks: JsValue,
    leaves: u32,
    remove: String,
    omit: String,
    offline: u32,
    tightened: bool,
    fresh: bool,
) -> Result<String, JsValue> {
    configure(CLASSICAL_SUITE.raw_value(), tightened);
    let hooks = Hooks { obj: hooks };
    let mut report = Report::new();
    let r = reinit_scenario(&hooks, &mut report, project_id.as_bytes(), leaves, &parse_list(&remove), &parse_list(&omit), offline, fresh).await;
    if let Err(e) = r {
        report.step("aborted", Err(e));
    }
    finish(&report)
}

#[allow(clippy::too_many_arguments)]
async fn reinit_scenario(
    hooks: &Hooks,
    report: &mut Report,
    project_id: &[u8],
    leaves: u32,
    remove: &[u32],
    omit: &[u32],
    offline: u32,
    fresh: bool,
) -> R<()> {
    let dir = Directory::default();
    let group_id = [b"project:".as_slice(), project_id].concat();
    let new_group_id = [b"project-pq:".as_slice(), project_id].concat();

    // Users and roles.
    let users: Vec<String> = (0..leaves).map(|i| if i == 0 { "A".to_string() } else { format!("U{i}") }).collect();
    let role_list: Vec<(&str, Role)> = users
        .iter()
        .enumerate()
        .map(|(i, u)| (u.as_str(), if i == 0 { Role::Owner } else { Role::Editor }))
        .collect();
    let roles_ext = roles(&role_list)?;

    // Devices. Each device's KeyPackage store is shared with its second
    // (PQ-suite) client, as one browser's storage would be.
    let mut devs = Vec::new();
    let mut stores = Vec::new();
    for i in 0..leaves {
        let kps = InMemoryKeyPackageStorage::default();
        NEXT_KPS.with(|k| *k.borrow_mut() = Some(kps.clone()));
        let name = if i == 0 { "A1".to_string() } else { format!("D{i}") };
        let d = device!(users[i as usize].as_str(), name.as_str(), dir, true, true);
        devs.push(d);
        stores.push(kps);
    }

    // 1. Classical group with every device.
    devs[0].group = Some(
        devs[0]
            .client
            .create_group_with_id(group_id.clone(), roles_ext.clone(), Default::default(), None)
            .await
            .map_err(s)?,
    );
    let mut kps = Vec::new();
    for d in devs.iter().skip(1) {
        kps.push(d.client.generate_key_package_message(Default::default(), Default::default(), None).await.map_err(s)?);
    }
    let mut builder = g(&mut devs[0])?.commit_builder();
    for kp in kps {
        builder = builder.add_member(kp).map_err(s)?;
    }
    let out = builder.build().await.map_err(s)?;
    g(&mut devs[0])?.apply_pending_commit().await.map_err(s)?;
    for d in devs.iter_mut().skip(1) {
        d.group = Some(d.client.join_group(None, &out.welcome_messages[0], None).await.map_err(s)?.0);
    }
    {
        let refs: Vec<&Device<_>> = devs.iter().collect();
        let r = check_agreement(report, project_id, &refs).await;
        report.step("classical group formed", r.map(|d| format!("{leaves} leaves, suite 0x0002; {d}")));
    }

    // 2. The pre-ReInit removal Commit (leaves without a PQ KeyPackage).
    if !remove.is_empty() {
        let mut b = g(&mut devs[0])?.commit_builder();
        for i in remove {
            b = b.remove_member(*i).map_err(s)?;
        }
        let out = b.build().await.map_err(s)?;
        g(&mut devs[0])?.apply_pending_commit().await.map_err(s)?;
        for (i, d) in devs.iter_mut().enumerate().skip(1) {
            let _ = g(d)?.process_incoming_message(out.commit_message.clone()).await;
            if remove.contains(&(i as u32)) {
                d.group = None;
            }
        }
    }
    let old_width = leaf_span(devs[0].group.as_ref().ok_or("owner has no group")?);
    let occupied = devs[0].group.as_ref().ok_or("no group")?.roster().members().len();
    report.sizes.insert("old_tree_leaf_span".into(), old_width as usize);
    report.sizes.insert("old_tree_occupied_leaves".into(), occupied);
    let remaining: Vec<usize> = (0..leaves as usize).filter(|i| !remove.contains(&(*i as u32))).collect();
    let blanks = old_width as usize - occupied;
    report.step(
        "pre-ReInit removal Commit",
        Ok(format!(
            "removed leaves {remove:?}; old tree: {occupied} members in {old_width} leaves ({blanks} blank)"
        )),
    );

    // 3. PQ KeyPackages. The offline device published a last-resort one
    //    earlier from a PQ-suite client over the same KeyPackage store.
    let offline = offline as usize;
    let mut offline_kp = None;
    if remaining.contains(&offline) && offline != 0 {
        let d = &devs[offline];
        NEXT_KPS.with(|k| *k.borrow_mut() = Some(stores[offline].clone()));
        NEXT_SUITE.with(|c| c.set(Some(PQ_SUITE)));
        let pq_client = make_client(v3_identity(d)?, d.secret.clone(), dir.clone(), SpikeStorage::default(), SpikePsks::default(), true, None);
        let kp = pq_client.generate_key_package_message(last_resort_ext()?, Default::default(), None).await.map_err(s)?;
        report.sizes.insert("pq_key_package_last_resort".into(), size(&kp));
        offline_kp = Some(kp);
    }

    // 4. The ReInit Commit in the old group (owner, carrying the roles).
    let reinit = g(&mut devs[0])?
        .commit_builder()
        .reinit(Some(new_group_id.clone()), ProtocolVersion::MLS_10, PQ_SUITE, roles_ext.clone())
        .map_err(s)?
        .build()
        .await
        .map_err(s)?;
    g(&mut devs[0])?.apply_pending_commit().await.map_err(s)?;
    report.sizes.insert("reinit_commit".into(), size(&reinit.commit_message));
    let mut seen = 0;
    #[allow(unused_mut)]
    let mut reinit_seen: BTreeMap<usize, mls_rs::group::proposal::ReInitProposal> = BTreeMap::new();
    for &i in remaining.iter().skip(1) {
        if i == offline {
            continue;
        }
        let out = g(&mut devs[i])?.process_incoming_message(reinit.commit_message.clone()).await.map_err(s)?;
        if let ReceivedMessage::Commit(c) = out {
            if let CommitEffect::ReInit(info) = c.effect {
                reinit_seen.insert(i, info.proposal);
                seen += 1;
            }
        }
    }
    report.step(
        "ReInit committed in the old group",
        ok_if(seen == remaining.len() - 1 - usize::from(offline != 0 && remaining.contains(&offline)), format!("{seen} online members saw CommitEffect::ReInit"), "a member did not see the ReInit"),
    );

    if fresh {
        // The fresh-group fallback: the ReInit is still committed (it ends the old
        // group and fixes the new group id, suite and extensions under the old
        // group's authentication), but the new group is an ordinary group: created
        // at epoch 0, every member added in one Commit, joined by an ordinary
        // Welcome, with **no reinit PSK**. mls-rs's resumption checks never run, so
    // each joiner checks the new group against the ReInit it processed itself.
        let old_ids = roster_ids(devs[0].group.as_ref().ok_or("owner group")?)?;
        // PQ-suite clients over each device's KeyPackage store.
        let mut kps = Vec::new();
        for &i in &remaining {
            let v3 = v3_identity(&devs[i])?;
            NEXT_KPS.with(|k| *k.borrow_mut() = Some(stores[i].clone()));
            NEXT_SUITE.with(|c| c.set(Some(PQ_SUITE)));
            devs[i].client = make_client(v3, devs[i].secret.clone(), dir.clone(), SpikeStorage::default(), SpikePsks::default(), true, None);
            if i == 0 || omit.contains(&(i as u32)) {
                continue;
            }
            if i == offline {
                kps.push(offline_kp.clone().ok_or("no offline KeyPackage")?);
            } else {
                let kp = devs[i].client.generate_key_package_message(Default::default(), Default::default(), None).await.map_err(s)?;
                kps.push(kp);
            }
        }
        let mut new_group = devs[0]
            .client
            .create_group_with_id(new_group_id.to_vec(), roles_ext.clone(), Default::default(), None)
            .await
            .map_err(s)?;
        let mut b = new_group.commit_builder();
        for kp in kps {
            b = b.add_member(kp).map_err(s)?;
        }
        let t = hooks.now();
        let out = b.build().await.map_err(s)?;
        report.add_commit_ms.push(hooks.now() - t);
        new_group.apply_pending_commit().await.map_err(s)?;
        report.sizes.insert("reinit_welcome".into(), out.welcome_messages.iter().map(size).sum());
        let new_ids = roster_ids(&new_group)?;
        report.step(
            "owner creates a fresh PQ group (no reinit PSK)",
            Ok(format!(
                "suite {:#06x}, epoch {}, {} members; old tree: {} members in {} leaves",
                new_group.cipher_suite().raw_value(),
                new_group.current_epoch(),
                new_group.roster().members().len(),
                old_ids.len(),
                leaf_span(devs[0].group.as_ref().ok_or("owner group")?)
            )),
        );
        devs[0].group = Some(new_group);

        // Each joiner: the ReInit it processed must match the new group, and the
        // new roster must equal the old one (RFC 9420 §12.4.3.1, done by the app).
        let mut joined = Vec::new();
        let mut problems = Vec::new();
        for &i in remaining.iter().skip(1) {
            if omit.contains(&(i as u32)) {
                continue;
            }
            if i == offline {
                // Returns later: catches up to the ReInit first.
                if let ReceivedMessage::Commit(c) = g(&mut devs[i])?.process_incoming_message(reinit.commit_message.clone()).await.map_err(s)? {
                    if let CommitEffect::ReInit(info) = c.effect {
                        reinit_seen.insert(i, info.proposal);
                    }
                }
            }
            let expected = reinit_seen.remove(&i).ok_or_else(|| format!("{} saw no ReInit", devs[i].name))?;
            let old = roster_ids(devs[i].group.as_ref().ok_or("old group")?)?;
            let t = hooks.now();
            let (group, _) = devs[i].client.join_group(None, &out.welcome_messages[0], None).await.map_err(s)?;
            report.welcome_join_ms.push(hooks.now() - t);
            let matches = group.group_id() == expected.group_id()
                && group.cipher_suite() == expected.new_cipher_suite()
                && &group.context().extensions == expected.new_group_context_extensions()
                && group.current_epoch() == 1
                && roster_ids(&group)? == old;
            if matches {
                devs[i].group = Some(group);
                joined.push(i);
            } else {
                problems.push(format!("{} refused: the new group does not match its ReInit or the old roster", devs[i].name));
            }
        }
        let missing = !omit.is_empty() || new_ids != old_ids;
        report.step(
            "members check the fresh group against the ReInit and join",
            if missing {
                if problems.len() == joined.len() + problems.len() && !problems.is_empty() {
                    Ok(format!("every member refused it (roster differs from the old group): {}", problems.len()))
                } else {
                    Err(format!("an incomplete roster was accepted: joined {joined:?}; {problems:?}"))
                }
            } else if problems.is_empty() {
                Ok(format!("{} joined (offline device by its last-resort KeyPackage)", joined.len()))
            } else {
                Err(problems.join("; "))
            },
        );
        if missing {
            return Ok(());
        }
        let mut members = vec![0usize];
        members.extend(joined.iter().copied());
        let refs: Vec<&Device<_>> = members.iter().map(|i| &devs[*i]).collect();
        let r = check_agreement(report, project_id, &refs).await;
        report.step("PQ group agreement", r);
        return Ok(());
    }

    // 5. Reinit clients; online members make their PQ KeyPackages with them.
    let owner_v3 = v3_identity(&devs[0])?;
    let owner_group = devs[0].group.take().ok_or("owner group")?;
    let owner_rc = owner_group.get_reinit_client(None, Some(owner_v3)).map_err(s)?;
    let mut rcs = Vec::new();
    let mut kps = Vec::new();
    for &i in remaining.iter().skip(1) {
        if i == offline {
            if !omit.contains(&(i as u32)) {
                kps.push(offline_kp.clone().ok_or("no offline KeyPackage")?);
            }
            continue;
        }
        let v3 = v3_identity(&devs[i])?;
        let group = devs[i].group.take().ok_or("member group")?;
        let rc = group.get_reinit_client(None, Some(v3)).map_err(s)?;
        let kp = rc.generate_key_package(None).await.map_err(s)?;
        report.sizes.insert("pq_key_package".into(), size(&kp));
        if !omit.contains(&(i as u32)) {
            kps.push(kp);
            rcs.push((i, rc));
        }
    }

    // 6. The owner creates the PQ group (epoch 1, reinit PSK, Welcome).
    let t = hooks.now();
    let created = owner_rc.commit(kps, Default::default(), None).await;
    report.add_commit_ms.push(hooks.now() - t);
    let (new_group, welcomes) = match created {
        Err(e) => {
            report.step(
                "owner creates the PQ group from the reinit",
                Err(format!(
                    "{}; old tree: {occupied} members in {old_width} leaves, new group: {} members",
                    short(&e),
                    remaining.len() - omit.len()
                )),
            );
            return Ok(());
        }
        Ok(x) => x,
    };
    let new_width = leaf_span(&new_group);
    report.sizes.insert("new_tree_leaf_span".into(), new_width as usize);
    report.sizes.insert("reinit_welcome".into(), welcomes.iter().map(size).sum());
    report.step(
        "owner creates the PQ group from the reinit",
        Ok(format!(
            "suite {:#06x}, epoch {}, {} members in {new_width} leaves (old tree: {occupied} members in {old_width} leaves)",
            new_group.cipher_suite().raw_value(),
            new_group.current_epoch(),
            new_group.roster().members().len()
        )),
    );
    if !omit.is_empty() {
        report.step(
            "old members missing from the new group",
            Ok(format!(
                "leaves {omit:?} were left out and the library accepted it: RFC 9420 §12.4.3.1 requires every old member in the new group, so the application must check the roster itself"
            )),
        );
    }
    devs[0].group = Some(new_group);

    // 7. Online members join by the reinit Welcome.
    let mut joined = Vec::new();
    let mut failures = Vec::new();
    for (i, rc) in rcs {
        let t = hooks.now();
        match rc.join(&welcomes[0], None, None).await {
            Ok((group, _)) => {
                report.welcome_join_ms.push(hooks.now() - t);
                devs[i].group = Some(group);
                joined.push(i);
            }
            Err(e) => failures.push(format!("{}: {}", devs[i].name, short(&e))),
        }
    }
    report.step(
        "online members join by the reinit Welcome",
        ok_if(failures.is_empty(), format!("{} joined; {failures:?}", joined.len()), "a member's join failed"),
    );

    // 8. The offline device returns: catches up to the ReInit, then joins
    //    with its last-resort KeyPackage.
    if offline != 0 && remaining.contains(&offline) && !omit.contains(&(offline as u32)) {
        let d = &mut devs[offline];
        let effect = g(d)?.process_incoming_message(reinit.commit_message.clone()).await.map_err(s)?;
        let saw = matches!(effect, ReceivedMessage::Commit(ref c) if matches!(c.effect, CommitEffect::ReInit(_)));
        let v3 = v3_identity(d)?;
        let group = d.group.take().ok_or("offline group")?;
        let rc = group.get_reinit_client(None, Some(v3)).map_err(s)?;
        let r = match rc.join(&welcomes[0], None, None).await {
            Ok((group, _)) => {
                d.group = Some(group);
                joined.push(offline);
                Ok(format!("saw ReInit: {saw}; joined with the last-resort KeyPackage"))
            }
            Err(e) => Err(short(&e)),
        };
        report.step("offline device returns and joins with its last-resort KeyPackage", r);
    }

    // 9. Agreement in the PQ group, then an ordinary PQ Commit.
    let mut members = vec![0usize];
    members.extend(joined.iter().copied());
    {
        let refs: Vec<&Device<_>> = members.iter().map(|i| &devs[*i]).collect();
        let suites_ok = refs.iter().all(|d| d.group.as_ref().map(|g| g.cipher_suite() == PQ_SUITE && g.group_id() == new_group_id.as_slice()).unwrap_or(false));
        let r = check_agreement(report, project_id, &refs).await.and_then(|d| ok_if(suites_ok, d, "suite or group id differs"));
        report.step("PQ group agreement", r);
    }
    if members.len() > 1 {
        let committer = members[1];
        let out = g(&mut devs[committer])?.commit(vec![]).await.map_err(s)?;
        g(&mut devs[committer])?.apply_pending_commit().await.map_err(s)?;
        report.sizes.insert("pq_path_commit".into(), size(&out.commit_message));
        for &i in members.iter().filter(|i| **i != committer) {
            g(&mut devs[i])?.process_incoming_message(out.commit_message.clone()).await.map_err(s)?;
        }
        let refs: Vec<&Device<_>> = members.iter().map(|i| &devs[*i]).collect();
        let r = check_agreement(report, project_id, &refs).await;
        report.step("PQ Commit after the transition", r);
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 3. KeyPackages on the PQ suite: single use, last resort, suite mismatch

#[wasm_bindgen]
pub async fn run_key_package_scenario(project_id: String, hooks: JsValue) -> Result<String, JsValue> {
    configure(PQ_SUITE.raw_value(), true);
    let hooks = Hooks { obj: hooks };
    let mut report = Report::new();
    if let Err(e) = key_package_scenario(&hooks, &mut report, project_id.as_bytes()).await {
        report.step("aborted", Err(e));
    }
    finish(&report)
}

async fn key_package_scenario(_hooks: &Hooks, report: &mut Report, project_id: &[u8]) -> R<()> {
    let dir = Directory::default();
    let mut o1 = device!("A", "A1", dir, true, true);
    let mut o2 = device!("A", "A2", dir, true, true);
    let j = device!("B", "B1", dir, true, true);
    let roles_ext = roles(&[("A", Role::Owner), ("B", Role::Editor)])?;
    let g1 = [b"kp-1:".as_slice(), project_id].concat();
    let g2 = [b"kp-2:".as_slice(), project_id].concat();
    o1.group = Some(o1.client.create_group_with_id(g1, roles_ext.clone(), Default::default(), None).await.map_err(s)?);
    o2.group = Some(o2.client.create_group_with_id(g2, roles_ext.clone(), Default::default(), None).await.map_err(s)?);

    // Ordinary KeyPackage: single use.
    let kp = j.client.generate_key_package_message(Default::default(), Default::default(), None).await.map_err(s)?;
    report.sizes.insert("pq_key_package".into(), size(&kp));
    let w1 = {
        let out = g(&mut o1)?.commit_builder().add_member(kp.clone()).map_err(s)?.build().await.map_err(s)?;
        g(&mut o1)?.apply_pending_commit().await.map_err(s)?;
        out.welcome_messages[0].clone()
    };
    let w2 = {
        let out = g(&mut o2)?.commit_builder().add_member(kp.clone()).map_err(s)?.build().await.map_err(s)?;
        g(&mut o2)?.apply_pending_commit().await.map_err(s)?;
        out.welcome_messages[0].clone()
    };
    // mls-rs deletes a used KeyPackage's private state only when the joined
    // group is first written (state_repo.rs, pending_key_package_removal).
    let first = j.client.join_group(None, &w1, None).await;
    let before_write = j.client.join_group(None, &w2, None).await.is_ok();
    let mut first = first.map_err(s)?.0;
    first.write_to_storage().await.map_err(s)?;
    let second = j.client.join_group(None, &w2, None).await;
    report.step(
        "ordinary PQ KeyPackage is single use once the joined group is written",
        match &second {
            Err(e) => Ok(format!(
                "second Welcome before the first group was written: {}; after: refused ({})",
                if before_write { "also joined" } else { "refused" },
                short(e)
            )),
            Ok(_) => Err("a used KeyPackage opened a second Welcome after the write".into()),
        },
    );

    // Last-resort KeyPackage: the library keeps its private state after use.
    let mut o3 = device!("A", "A3", dir, true, true);
    let mut o4 = device!("A", "A4", dir, true, true);
    let g3 = [b"kp-3:".as_slice(), project_id].concat();
    let g4 = [b"kp-4:".as_slice(), project_id].concat();
    o3.group = Some(o3.client.create_group_with_id(g3, roles_ext.clone(), Default::default(), None).await.map_err(s)?);
    o4.group = Some(o4.client.create_group_with_id(g4, roles_ext.clone(), Default::default(), None).await.map_err(s)?);
    let j2 = device!("B", "B2", dir, true, true);
    let lr = j2.client.generate_key_package_message(last_resort_ext()?, Default::default(), None).await.map_err(s)?;
    report.sizes.insert("pq_key_package_last_resort".into(), size(&lr));
    let mut welcomes = Vec::new();
    for o in [&mut o3, &mut o4] {
        let out = g(o)?.commit_builder().add_member(lr.clone()).map_err(s)?.build().await.map_err(s)?;
        g(o)?.apply_pending_commit().await.map_err(s)?;
        welcomes.push(out.welcome_messages[0].clone());
    }
    let a = match j2.client.join_group(None, &welcomes[0], None).await {
        Ok((mut group, _)) => {
            group.write_to_storage().await.map_err(s)?;
            Ok(())
        }
        Err(e) => Err(e),
    };
    let b = j2.client.join_group(None, &welcomes[1], None).await;
    report.step(
        "last-resort PQ KeyPackage is reusable (no library limit)",
        match (&a, &b) {
            (Ok(()), Ok(_)) => Ok("joined two groups with one last-resort KeyPackage: reuse limits are the Worker's job".into()),
            _ => Err(format!("first ok: {}, second ok: {}", a.is_ok(), b.is_ok())),
        },
    );

    // A classical KeyPackage cannot enter a PQ group.
    configure(CLASSICAL_SUITE.raw_value(), true);
    let c = device!("B", "B3", dir, true, true);
    let ckp = c.client.generate_key_package_message(Default::default(), Default::default(), None).await.map_err(s)?;
    configure(PQ_SUITE.raw_value(), true);
    report.sizes.insert("classical_key_package".into(), size(&ckp));
    let refused = match g(&mut o1)?.commit_builder().add_member(ckp) {
        Err(e) => Err(short(&e)),
        Ok(b) => b.build().await.map(|_| ()).map_err(|e| short(&e)),
    };
    g(&mut o1)?.clear_pending_commit();
    report.step(
        "classical KeyPackage refused by a PQ group",
        match refused {
            Err(e) => Ok(e),
            Ok(()) => Err("a classical KeyPackage was accepted".into()),
        },
    );
    Ok(())
}

// ---------------------------------------------------------------------------
// 4. Message sizes at the member cap

#[wasm_bindgen]
pub async fn run_size_scenario(
    project_id: String,
    hooks: JsValue,
    leaves: u32,
    suite: u16,
    cert_bytes: u32,
    tree_ext: bool,
) -> Result<String, JsValue> {
    configure(suite, false);
    CERT_OVERRIDE.store(cert_bytes as usize, Ordering::Relaxed);
    TREE_EXT.store(tree_ext, Ordering::Relaxed);
    let hooks = Hooks { obj: hooks };
    let mut report = Report::new();
    if let Err(e) = size_scenario(&hooks, &mut report, project_id.as_bytes(), leaves).await {
        report.step("aborted", Err(e));
    }
    finish(&report)
}

fn uuid_like(prefix: &str, i: u32) -> String {
    // 36 characters, as the real user and device ids are UUIDs.
    format!("{prefix}{:0>width$}", i, width = 36 - prefix.len())
}

async fn size_scenario(hooks: &Hooks, report: &mut Report, project_id: &[u8], leaves: u32) -> R<()> {
    let dir = Directory::default();
    let group_id = [b"project:".as_slice(), project_id].concat();
    let users: Vec<String> = (0..=leaves).map(|i| uuid_like("user-", i)).collect();
    let role_list: Vec<(&str, Role)> = users
        .iter()
        .enumerate()
        .map(|(i, u)| (u.as_str(), if i == 0 { Role::Owner } else { Role::Editor }))
        .collect();
    let roles_ext = roles(&role_list)?;
    let mut devs = Vec::new();
    for i in 0..=leaves {
        // One extra device (index `leaves`) joins later.
        let d = device!(users[i as usize].as_str(), uuid_like("device-", i).as_str(), dir, true, true);
        devs.push(d);
    }
    let extra = devs.pop().ok_or("no extra device")?;

    // Batch add of every member at once: the shape of the reinit Welcome.
    devs[0].group = Some(
        devs[0]
            .client
            .create_group_with_id(group_id.clone(), roles_ext.clone(), Default::default(), None)
            .await
            .map_err(s)?,
    );
    let mut kps = Vec::new();
    for d in devs.iter().skip(1) {
        let kp = d.client.generate_key_package_message(Default::default(), Default::default(), None).await.map_err(s)?;
        report.sizes.insert("key_package".into(), size(&kp));
        kps.push(kp);
    }
    let mut builder = g(&mut devs[0])?.commit_builder();
    for kp in kps {
        builder = builder.add_member(kp).map_err(s)?;
    }
    let t = hooks.now();
    let out = builder.build().await.map_err(s)?;
    report.add_commit_ms.push(hooks.now() - t);
    g(&mut devs[0])?.apply_pending_commit().await.map_err(s)?;
    report.sizes.insert("batch_add_commit".into(), size(&out.commit_message));
    report.sizes.insert("batch_welcome_messages".into(), out.welcome_messages.len());
    report.sizes.insert("batch_welcome".into(), out.welcome_messages.iter().map(size).sum());
    let tree = g(&mut devs[0])?.export_tree().into_owned();
    let tree_ext = TREE_EXT.load(Ordering::Relaxed);
    for d in devs.iter_mut().skip(1) {
        let t = hooks.now();
        let tree = (!tree_ext).then(|| tree.clone());
        d.group = Some(d.client.join_group(tree, &out.welcome_messages[0], None).await.map_err(s)?.0);
        report.welcome_join_ms.push(hooks.now() - t);
    }
    report.step("batch add of every member (reinit-shaped Welcome)", Ok(format!("{leaves} leaves")));

    // Keep four active devices processing; the others only joined.
    let last = leaves as usize - 1;
    let active = [0usize, 1, 2, last];
    async fn commit_by<C: MlsConfig>(hooks: &Hooks, report: &mut Report, devs: &mut [Device<C>], by: usize, active: &[usize]) -> R<usize> {
        let t = hooks.now();
        let out = g(&mut devs[by])?.commit(vec![]).await.map_err(s)?;
        report.commit_create_ms.push(hooks.now() - t);
        g(&mut devs[by])?.apply_pending_commit().await.map_err(s)?;
        for &i in active.iter().filter(|i| **i != by) {
            let t = hooks.now();
            g(&mut devs[i])?.process_incoming_message(out.commit_message.clone()).await.map_err(|e| format!("{i}: {e:?}"))?;
            report.commit_process_ms.push(hooks.now() - t);
        }
        Ok(size(&out.commit_message))
    }
    // First Commit by the last member: its copath resolutions are still
    // fragmented after the batch add, the worst case for path ciphertexts.
    let first = commit_by(hooks, report, &mut devs, last, &active).await?;
    report.sizes.insert("first_path_commit_after_batch_add".into(), first);
    let mut steady = 0;
    for &by in &[1usize, 2, 0, last] {
        steady = commit_by(hooks, report, &mut devs, by, &active).await?;
    }
    report.sizes.insert("path_commit".into(), steady);

    // Add one device to the full group: a Welcome carrying the whole tree.
    let kp = extra.client.generate_key_package_message(Default::default(), Default::default(), None).await.map_err(s)?;
    let out = g(&mut devs[0])?.commit_builder().add_member(kp).map_err(s)?.build().await.map_err(s)?;
    g(&mut devs[0])?.apply_pending_commit().await.map_err(s)?;
    report.sizes.insert("add_commit".into(), size(&out.commit_message));
    report.sizes.insert("welcome_1_joiner".into(), size(&out.welcome_messages[0]));
    let mut extra = extra;
    let t = hooks.now();
    let tree = (!tree_ext).then(|| g(&mut devs[0]).map(|g| g.export_tree().into_owned())).transpose()?;
    extra.group = Some(extra.client.join_group(tree, &out.welcome_messages[0], None).await.map_err(s)?.0);
    report.welcome_join_ms.push(hooks.now() - t);
    for &i in active.iter().skip(1) {
        g(&mut devs[i])?.process_incoming_message(out.commit_message.clone()).await.map_err(s)?;
    }

    // Remove it again.
    let idx = g(&mut extra)?.current_member_index();
    let out = g(&mut devs[0])?.commit_builder().remove_member(idx).map_err(s)?.build().await.map_err(s)?;
    g(&mut devs[0])?.apply_pending_commit().await.map_err(s)?;
    report.sizes.insert("remove_commit".into(), size(&out.commit_message));
    for &i in active.iter().skip(1) {
        g(&mut devs[i])?.process_incoming_message(out.commit_message.clone()).await.map_err(s)?;
    }

    // GroupInfo for external commits, and a rejoin external Commit.
    let gi = g(&mut devs[0])?.group_info_message_allowing_ext_commit(true).await.map_err(s)?;
    report.sizes.insert("group_info_with_external_pub".into(), size(&gi));
    let gi_bare = g(&mut devs[0])?.group_info_message_allowing_ext_commit(false).await.map_err(s)?;
    report.sizes.insert("group_info_without_tree".into(), size(&gi_bare));
    let old_index = g(&mut devs[2])?.current_member_index();
    let rejoin = device!(users[2].as_str(), uuid_like("device-", 2).as_str(), dir, true, true);
    let t = hooks.now();
    let mut ext = rejoin.client.external_commit_builder().map_err(s)?.with_removal(old_index);
    if !tree_ext {
        ext = ext.with_tree_data(g(&mut devs[0])?.export_tree().into_owned());
    }
    let (_, commit) = ext.build(gi).await.map_err(s)?;
    report.external_commit_ms.push(hooks.now() - t);
    report.sizes.insert("external_commit".into(), size(&commit));
    g(&mut devs[0])?.process_incoming_message(commit).await.map_err(s)?;

    // Group state a device persists.
    g(&mut devs[0])?.write_to_storage().await.map_err(s)?;
    let bytes = devs[0].storage.export(&group_id, &devs[0].identity, &devs[0].secret, &devs[0].psks).ok_or("nothing stored")?;
    report.sizes.insert("device_state".into(), bytes.len());
    report.sizes.insert("ratchet_tree".into(), g(&mut devs[0])?.export_tree().mls_encoded_len());
    report.step("sizes measured", Ok(format!("{leaves} leaves, suite {:#06x}, certification {} B, ratchet tree in Welcome/GroupInfo: {tree_ext}", suite().raw_value(), certification_len())));
    Ok(())
}

// ---------------------------------------------------------------------------
// 5. The tightened PQ policy

#[wasm_bindgen]
pub async fn run_pq_policy_scenario(project_id: String, hooks: JsValue, suite: u16) -> Result<String, JsValue> {
    configure(suite, true);
    let hooks = Hooks { obj: hooks };
    let mut report = Report::new();
    if let Err(e) = pq_policy_scenario(&hooks, &mut report, project_id.as_bytes()).await {
        report.step("aborted", Err(e));
    }
    finish(&report)
}

/// Process `msg` at every receiver; Ok(()) only if all accept.
async fn all_accept<C: MlsConfig>(msg: &MlsMessage, to: &mut [&mut Device<C>]) -> R<Result<(), String>> {
    for d in to.iter_mut() {
        if let Err(e) = g(d)?.process_incoming_message(msg.clone()).await {
            return Ok(Err(format!("{} refused: {}", d.name, short(&e))));
        }
    }
    Ok(Ok(()))
}

async fn pq_policy_scenario(hooks: &Hooks, report: &mut Report, project_id: &[u8]) -> R<()> {
    let pq = suite() == PQ_SUITE;
    let dir = Directory::default();
    let group_id = [b"project:".as_slice(), project_id].concat();
    // A1 owner (strict), A2 owner device (lax: skips its send-side policy, so
    // receivers decide), B1 editor, C1 editor.
    let mut a1 = device!("A", "A1", dir, true, true);
    let mut a2 = device!("A", "A2", dir, true, false);
    let mut b1 = device!("B", "B1", dir, true, false);
    let mut c1 = device!("C", "C1", dir, true, true);
    let roles_ext = roles(&[("A", Role::Owner), ("B", Role::Editor), ("C", Role::Editor)])?;
    a1.group = Some(a1.client.create_group_with_id(group_id.clone(), roles_ext, Default::default(), None).await.map_err(s)?);
    let mut builder = g(&mut a1)?.commit_builder();
    for d in [&a2, &b1, &c1] {
        let kp = d.client.generate_key_package_message(Default::default(), Default::default(), None).await.map_err(s)?;
        builder = builder.add_member(kp).map_err(s)?;
    }
    let out = builder.build().await.map_err(s)?;
    g(&mut a1)?.apply_pending_commit().await.map_err(s)?;
    for d in [&mut a2, &mut b1, &mut c1] {
        d.group = Some(d.client.join_group(None, &out.welcome_messages[0], None).await.map_err(s)?.0);
    }
    let r = check_agreement(report, project_id, &[&a1, &a2, &b1, &c1]).await;
    report.step("group formed", r.map(|d| format!("suite {:#06x}; {d}", suite().raw_value())));
    let expect = |refused: bool, detail: String| -> R<String> {
        // In a PQ group the tightened rule must refuse; in a classical group
        // the same code must accept (rules unchanged).
        if refused == pq { Ok(detail) } else { Err(format!("pq group: {pq}, refused: {refused}; {detail}")) }
    };

    // P1. B1's Update by reference, committed by the lax A2: members refuse
    // it in a PQ group; a classical group accepts it.
    {
        let update = g(&mut b1)?.propose_update(vec![]).await.map_err(s)?;
        for d in [&mut a1, &mut a2, &mut c1] {
            g(d)?.process_incoming_message(update.clone()).await.map_err(s)?;
        }
        let out = g(&mut a2)?.commit(vec![]).await.map_err(s)?;
        let res = all_accept(&out.commit_message, &mut [&mut a1, &mut c1]).await?;
        let refused = res.is_err();
        if refused {
            g(&mut a2)?.clear_pending_commit();
            for d in [&mut a1, &mut a2, &mut b1, &mut c1] {
                g(d)?.clear_proposal_cache();
            }
        } else {
            g(&mut a2)?.apply_pending_commit().await.map_err(s)?;
            g(&mut b1)?.process_incoming_message(out.commit_message).await.map_err(s)?;
        }
        let detail = res.err().unwrap_or_else(|| "accepted".into());
        report.step("by-reference Update: refused in PQ, accepted in classical", expect(refused, detail));
    }

    // P2. An owner's Add by reference (A2 proposes, A2 commits): refused in
    // PQ; the same Add inline is accepted.
    {
        let mut c2 = device!("C", "C2", dir, true, true);
        let kp = c2.client.generate_key_package_message(Default::default(), Default::default(), None).await.map_err(s)?;
        let proposal = g(&mut a2)?.propose_add(kp.clone(), vec![]).await.map_err(s)?;
        for d in [&mut a1, &mut b1, &mut c1] {
            g(d)?.process_incoming_message(proposal.clone()).await.map_err(s)?;
        }
        let out = g(&mut a2)?.commit(vec![]).await.map_err(s)?;
        let res = all_accept(&out.commit_message, &mut [&mut a1, &mut b1, &mut c1]).await?;
        let refused = res.is_err();
        if refused {
            g(&mut a2)?.clear_pending_commit();
            for d in [&mut a1, &mut a2, &mut b1, &mut c1] {
                g(d)?.clear_proposal_cache();
            }
            // Inline: accepted.
            let kp = c2.client.generate_key_package_message(Default::default(), Default::default(), None).await.map_err(s)?;
            let out = g(&mut a1)?.commit_builder().add_member(kp).map_err(s)?.build().await.map_err(s)?;
            g(&mut a1)?.apply_pending_commit().await.map_err(s)?;
            all_accept(&out.commit_message, &mut [&mut a2, &mut b1, &mut c1]).await?.map_err(|e| format!("inline Add refused: {e}"))?;
            c2.group = Some(c2.client.join_group(None, &out.welcome_messages[0], None).await.map_err(s)?.0);
        } else {
            g(&mut a2)?.apply_pending_commit().await.map_err(s)?;
            c2.group = Some(c2.client.join_group(None, &out.welcome_messages[0], None).await.map_err(s)?.0);
        }
        let detail = res.err().map(|e| format!("{e}; the same Add inline was accepted")).unwrap_or_else(|| "accepted".into());
        report.step("by-reference Add: refused in PQ (inline accepted), accepted in classical", expect(refused, detail));
        // Remove C2 again (inline), keeping the roster at four leaves.
        let idx = g(&mut c2)?.current_member_index();
        let out = g(&mut a1)?.commit_builder().remove_member(idx).map_err(s)?.build().await.map_err(s)?;
        g(&mut a1)?.apply_pending_commit().await.map_err(s)?;
        all_accept(&out.commit_message, &mut [&mut a2, &mut b1, &mut c1]).await?.map_err(|e| format!("remove C2: {e}"))?;
    }

    // P3. SelfRemove without a departure statement: an honest committer
    // will not commit it; one committed by the lax A2 is refused by members.
    {
        let proposal = g(&mut c1)?.propose_self_remove(vec![]).await.map_err(s)?;
        let mut pref = Vec::new();
        for d in [&mut a1, &mut a2, &mut b1] {
            if let ReceivedMessage::Proposal(p) = g(d)?.process_incoming_message(proposal.clone()).await.map_err(s)? {
                pref = p.proposal_ref.to_vec();
            }
        }
        let honest = g(&mut a1)?.commit(vec![]).await;
        let honest_refused = honest.is_err();
        if !honest_refused {
            g(&mut a1)?.clear_pending_commit();
        }
        let out = g(&mut a2)?.commit(vec![]).await.map_err(s)?;
        let res = all_accept(&out.commit_message, &mut [&mut a1, &mut b1]).await?;
        if res.is_ok() {
            g(&mut a2)?.apply_pending_commit().await.map_err(s)?;
        } else {
            g(&mut a2)?.clear_pending_commit();
        }
        let refused = res.is_err() && honest_refused;
        let mut detail = format!(
            "honest committer: {}; members: {}",
            honest.as_ref().map(|_| "built".to_string()).unwrap_or_else(|e| short(e)),
            res.clone().err().unwrap_or_else(|| "accepted".into())
        );
        if pq && refused {
            // With the verified departure, the same proposal is committed.
            dir.add_departure(&pref);
            let out = g(&mut a1)?.commit(vec![]).await.map_err(s)?;
            g(&mut a1)?.apply_pending_commit().await.map_err(s)?;
            all_accept(&out.commit_message, &mut [&mut a2, &mut b1]).await?.map_err(|e| format!("with departure: {e}"))?;
            detail.push_str("; with a verified departure it is committed and accepted");
        }
        let members = g(&mut a1)?.roster().members().len();
        detail.push_str(&format!("; {members} members remain"));
        report.step("SelfRemove without a departure: refused in PQ, accepted in classical", expect(refused, detail));
    }

    // P4. Stale-leaf removal, then recovery Add (two Commits), with a lost
    // epoch race. Owner A1 commits. B1 is B's stale leaf; B's replacement
    // device B2 certifies a KeyPackage at a given epoch.
    {
        let e = g(&mut a1)?.current_epoch();
        let stale = g(&mut b1)?.current_member_index();
        // One Commit: remove + add with a KeyPackage certified at E.
        let mut b2 = device!("B", "B2", dir, true, true);
        dir.certify_at(&b2.identity.signature_key, e);
        let kp = b2.client.generate_key_package_message(Default::default(), Default::default(), None).await.map_err(s)?;
        let one = g(&mut a1)?.commit_builder().remove_member(stale).map_err(s)?.add_member(kp.clone()).map_err(s)?.build().await;
        let one_refused = one.is_err();
        if !one_refused {
            g(&mut a1)?.clear_pending_commit();
        }
        // Two Commits: remove (E → E+1, the cutoff), then add a KeyPackage
        // certified at E+1.
        let out = g(&mut a1)?.commit_builder().remove_member(stale).map_err(s)?.build().await.map_err(s)?;
        g(&mut a1)?.apply_pending_commit().await.map_err(s)?;
        all_accept(&out.commit_message, &mut [&mut a2]).await?.map_err(|e| format!("stale removal: {e}"))?;
        let _ = g(&mut b1)?.process_incoming_message(out.commit_message).await;
        let cutoff = g(&mut a1)?.current_epoch();
        dir.set_leaf_cutoff(b"B", cutoff);
        let stale_kp_refused = g(&mut a1)?.commit_builder().add_member(kp).map_err(s)?.build().await.is_err();
        g(&mut a1)?.clear_pending_commit();
        let mut b3 = device!("B", "B3", dir, true, true);
        dir.certify_at(&b3.identity.signature_key, cutoff);
        let kp3 = b3.client.generate_key_package_message(Default::default(), Default::default(), None).await.map_err(s)?;
        // Lost race: A2 (lax) removes B's other leaf... B has none left, so
        // the race is modelled with a Commit that removes a leaf of B added
        // meanwhile: the owner adds B4 (certified at the cutoff), then A2
        // removes it, raising the cutoff before A1's Add of B3 lands.
        let mut b4 = device!("B", "B4", dir, true, true);
        dir.certify_at(&b4.identity.signature_key, cutoff);
        let kp4 = b4.client.generate_key_package_message(Default::default(), Default::default(), None).await.map_err(s)?;
        let out = g(&mut a1)?.commit_builder().add_member(kp4).map_err(s)?.build().await.map_err(s)?;
        g(&mut a1)?.apply_pending_commit().await.map_err(s)?;
        all_accept(&out.commit_message, &mut [&mut a2]).await?.map_err(|e| format!("add B4: {e}"))?;
        b4.group = Some(b4.client.join_group(None, &out.welcome_messages[0], None).await.map_err(s)?.0);
        // A1 prepares the B3 Add; A2's removal of B4 wins the epoch.
        let a1_add = g(&mut a1)?.commit_builder().add_member(kp3.clone()).map_err(s)?.build().await;
        let b4_idx = g(&mut b4)?.current_member_index();
        let win = g(&mut a2)?.commit_builder().remove_member(b4_idx).map_err(s)?.build().await.map_err(s)?;
        g(&mut a2)?.apply_pending_commit().await.map_err(s)?;
        g(&mut a1)?.clear_pending_commit();
        all_accept(&win.commit_message, &mut [&mut a1]).await?.map_err(|e| format!("race winner: {e}"))?;
        let raised = g(&mut a1)?.current_epoch();
        dir.set_leaf_cutoff(b"B", raised);
        // A1 re-fetches: B3's package (certified at the old cutoff) is now too old.
        let retry_refused = g(&mut a1)?.commit_builder().add_member(kp3).map_err(s)?.build().await.is_err();
        g(&mut a1)?.clear_pending_commit();
        // B3 re-certifies at the higher cutoff and publishes a new package.
        dir.certify_at(&b3.identity.signature_key, raised);
        let kp3b = b3.client.generate_key_package_message(Default::default(), Default::default(), None).await.map_err(s)?;
        let out = g(&mut a1)?.commit_builder().add_member(kp3b).map_err(s)?.build().await.map_err(s)?;
        g(&mut a1)?.apply_pending_commit().await.map_err(s)?;
        all_accept(&out.commit_message, &mut [&mut a2]).await?.map_err(|e| format!("recovery add: {e}"))?;
        b3.group = Some(b3.client.join_group(None, &out.welcome_messages[0], None).await.map_err(s)?.0);
        let agree = check_agreement(report, project_id, &[&a1, &a2, &b3]).await?;
        let detail = format!(
            "remove+add in one Commit refused: {one_refused}; package certified before the cutoff refused: {stale_kp_refused}; \
             first Add built before the race: {}; after the lost race the package was refused: {retry_refused}; \
             re-certified at {raised} and added; {agree}",
            a1_add.is_ok()
        );
        let pq_ok = one_refused && stale_kp_refused && retry_refused;
        let classical_ok = !one_refused && !stale_kp_refused && !retry_refused;
        report.step(
            "stale-leaf removal then recovery Add (with a lost epoch race)",
            if (pq && pq_ok) || (!pq && classical_ok) { Ok(detail) } else { Err(detail) },
        );
        let _ = (&mut b2, hooks);
    }
    Ok(())
}

/// The identity set of a roster, as the IdentityProvider names members.
fn roster_ids(group: &Group<impl MlsConfig>) -> R<std::collections::BTreeSet<Vec<u8>>> {
    group
        .roster()
        .members()
        .iter()
        .map(|m| {
            let c = device_credential(&m.signing_identity).map_err(s)?;
            Ok([c.user_id, b"/".to_vec(), c.device_id].concat())
        })
        .collect()
}

