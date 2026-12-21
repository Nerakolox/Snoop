const TEST_KEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDdCRjg2OEY2OUQxRDNBRDAKUldUUU9oMmQ5bWo0ZXp3TmFkVHN4Z0NyNnRDRDc3YUFmR1prMEJzUFNQSkgxeHBxL3MyL1NEZVIK";
const SIGNATURE: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVUUU9oMmQ5bWo0ZTlaNTh4UVNKZTlUNGpjSjNuaDE1ZkNrWEFKeHZRUUZrTDY1Nk5jbEcrZXdRaStaZFRhV080ZUFrTUw5WC9NUUhkTzQ5cDdkdFpLR3puNlp3cnpHelFNPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk3ODIzMDcxCWZpbGU6bGF0ZXN0Lmpzb24KSEt1c0IxZ21HaGZuSkRkK3F6OTZoa0xmK2JBdW9kdzMvWUw5REZyU1g2b3IrSlJ2Kzh4dUI3TmtoUlo5UDA3UDRCaXFody9UbExISUJSZUkvK2xtQnc9PQo=";
const MANIFEST: &str = r#"{
  "version": "99.0.0",
  "notes": "",
  "platforms": {
    "windows-x86_64": {
      "version": "99.0.0",
      "url": "Snoop_99.0.0_x64-setup.exe",
      "sha256": "6b9fdebf5b00e422a7d3cc227559c4682b8ef3a23ec2b1a65d0dc90860131f87"
    },
    "darwin-aarch64": {
      "version": "",
      "url": "",
      "sha256": ""
    },
    "darwin-x86_64": {
      "version": "",
      "url": "",
      "sha256": ""
    }
  }
}
"#;

use super::*;

fn signed_manifest() -> SignedManifest {
    SignedManifest {
        manifest: MANIFEST.to_owned(),
        signature: SIGNATURE.to_owned(),
    }
}

fn pending_fixture() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let pending = dir.path().join("pending_update.json");
    let installer = dir.path().join(INSTALLER_NAME);
    std::fs::write(&pending, serde_json::to_vec(&signed_manifest()).unwrap()).unwrap();
    std::fs::write(&installer, b"test installer").unwrap();
    (dir, pending, installer)
}

#[test]
fn tauri_signature_authenticates_platform_and_version() {
    let signed = signed_manifest();
    let update = signed
        .verified_update(TEST_KEY, WINDOWS_PLATFORM, "1.0.0")
        .unwrap()
        .unwrap();
    assert_eq!(update.version, "99.0.0");
    assert_eq!(
        update.url,
        format!("{UPDATE_BASE_URL}/Snoop_99.0.0_x64-setup.exe")
    );
    assert!(signed
        .verified_update(TEST_KEY, WINDOWS_PLATFORM, "99.0.0")
        .unwrap()
        .is_none());
    assert!(signed
        .verified_update(TEST_KEY, "darwin-aarch64", "1.0.0")
        .unwrap()
        .is_none());
    assert!(signed
        .verified_update(TEST_KEY, "unsupported", "1.0.0")
        .is_err());
}

#[test]
fn production_key_is_valid_and_distinct_from_test_key() {
    PublicKey::decode(&decode_signing_text(UPDATE_PUBLIC_KEY).unwrap()).unwrap();
    assert!(signed_manifest()
        .verified_update(UPDATE_PUBLIC_KEY, WINDOWS_PLATFORM, "1.0.0")
        .is_err());
}

#[test]
fn only_exactly_signed_manifest_bytes_are_accepted() {
    let mut signed = signed_manifest();
    signed.manifest.push(' ');
    assert!(signed
        .verified_update(TEST_KEY, WINDOWS_PLATFORM, "1.0.0")
        .is_err());
    for invalid in ["", "invalid!", "YWJj"] {
        let mut unsigned = signed_manifest();
        unsigned.signature = invalid.to_string();
        assert!(unsigned
            .verified_update(TEST_KEY, WINDOWS_PLATFORM, "1.0.0")
            .is_err());
    }
}

#[test]
fn startup_retries_after_cancel_and_consumes_pending_only_on_success() {
    let (_dir, pending, setup) = pending_fixture();
    assert!(!install_on_startup(
        &pending,
        TEST_KEY,
        false,
        |installer, args| {
            assert_eq!(installer.path, setup);
            assert_eq!(args, "/S /UPDATE /R");
            Err("用户取消 UAC".into())
        }
    ));
    assert!(pending.exists() && setup.exists());
    assert!(install_on_startup(
        &pending,
        TEST_KEY,
        true,
        |installer, args| {
            assert_eq!(installer.path, setup);
            assert_eq!(args, "/S /UPDATE /R /ARGS --autostart");
            Ok(())
        }
    ));
    assert!(!pending.exists());
    assert!(!install_on_startup(
        &pending,
        TEST_KEY,
        false,
        |_, _| panic!("重复安装")
    ));
}

#[test]
fn startup_never_launches_an_unverified_installer() {
    let (_dir, pending, _) = pending_fixture();
    assert!(!install_on_startup(
        &pending,
        UPDATE_PUBLIC_KEY,
        true,
        |_, _| panic!("签名不匹配")
    ));

    let (_dir, pending, setup) = pending_fixture();
    std::fs::write(&setup, b"corrupted-installer").unwrap();
    assert!(!install_on_startup(
        &pending,
        TEST_KEY,
        false,
        |_, _| panic!("摘要不匹配")
    ));
}

#[test]
fn verified_pending_installer_remains_retryable() {
    let (_dir, pending, setup) = pending_fixture();
    for _ in 0..2 {
        let installer = verified_pending_installer(&pending, TEST_KEY).unwrap();
        assert_eq!(installer.path, setup);
        assert_eq!(installer.update.version, "99.0.0");
    }
}

#[test]
fn unsigned_old_records_are_rejected_without_following_paths() {
    let (dir, pending, setup) = pending_fixture();
    let other = dir.path().join("other.exe");
    let legacy = dir.path().join("pending.exe");
    std::fs::copy(&setup, &other).unwrap();
    std::fs::copy(&setup, &legacy).unwrap();
    let unsigned = serde_json::json!({
        "version": "99.0.0",
        "installer_path": other,
        "sha256": hex::encode(Sha256::digest(b"test installer")),
    });
    std::fs::write(&pending, unsigned.to_string()).unwrap();
    assert!(verified_pending_installer(&pending, TEST_KEY).is_err());
    assert!(other.exists());
    assert!(!pending.exists() && !setup.exists() && !legacy.exists());
}

#[test]
fn pending_manifest_is_reverified_before_installing() {
    let (_dir, pending, setup) = pending_fixture();
    let mut signed = signed_manifest();
    signed.manifest = signed.manifest.replace("99.0.0", "99.0.1");
    std::fs::write(&pending, serde_json::to_vec(&signed).unwrap()).unwrap();
    assert!(verified_pending_installer(&pending, TEST_KEY).is_err());
    assert!(!pending.exists() && !setup.exists());
}

#[test]
fn missing_or_corrupted_installer_clears_pending_record() {
    let (_dir, pending, setup) = pending_fixture();
    std::fs::write(&setup, b"corrupted-installer").unwrap();
    assert!(
        matches!(verified_pending_installer(&pending, TEST_KEY), Err(message) if message.contains("SHA256"))
    );
    assert!(!pending.exists() && !setup.exists());

    let (_dir, pending, setup) = pending_fixture();
    std::fs::remove_file(&setup).unwrap();
    assert!(verified_pending_installer(&pending, TEST_KEY).is_err());
    assert!(!pending.exists());
}

#[test]
fn verifies_sha256_across_multiple_reads() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(INSTALLER_NAME);
    let data = vec![0x7b; 64 * 1024 + 17];
    std::fs::write(&path, &data).unwrap();
    let expected = hex::encode_upper(Sha256::digest(&data));
    assert!(verify_sha256(&std::fs::File::open(&path).unwrap(), &expected).unwrap());
    assert!(!verify_sha256(&std::fs::File::open(&path).unwrap(), &"0".repeat(64)).unwrap());
}
