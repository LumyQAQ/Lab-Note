use super::*;

#[test]
fn loopback_endpoint_rejects_external_and_credential_urls() {
    for candidate in ["https://127.0.0.1:8875", "http://localhost:8875", "http://example.com:8875", "http://127.0.0.1:8875@evil.test", "http://a@127.0.0.1:8875", "http://127.0.0.1:8875/path", "http://127.0.0.1:8875/?token=x", "http://127.0.0.1:8875/#x"] {
        assert!(loopback_url(candidate, 8875).is_err(), "{candidate}");
    }
    assert!(loopback_url("http://127.0.0.1:8875", 8875).is_ok());
    assert!(loopback_url("http://127.0.0.1:8875", 8876).is_err());
}

#[test]
fn fresh_macos_uses_lab_note_and_legacy_database_is_reused() {
    let home = tempfile::tempdir().unwrap();
    let base = home.path().join("Library/Application Support");
    let legacy = base.join("Culture Notes Share");
    assert_eq!(mac_data_dir(home.path()), base.join("Lab Note"));
    fs::create_dir_all(&legacy).unwrap();
    assert_eq!(mac_data_dir(home.path()), base.join("Lab Note"));
    fs::write(legacy.join("culture.sqlite3"), b"").unwrap();
    assert_eq!(mac_data_dir(home.path()), legacy);
    fs::create_dir_all(base.join("Lab Note")).unwrap();
    fs::write(base.join("Lab Note/culture.sqlite3"), b"").unwrap();
    assert_eq!(mac_data_dir(home.path()), base.join("Lab Note"));
}

#[test]
fn readiness_requires_own_pid_and_same_canonical_directory() {
    let dir = tempfile::tempdir().unwrap();
    let other = tempfile::tempdir().unwrap();
    let mut ready = Ready { ready: true, url: "http://127.0.0.1:4567".into(), port: 4567, pid: 42, data_dir: dir.path().into() };
    assert!(validate_ready(&ready, 42, dir.path()).is_ok());
    assert!(validate_ready(&ready, 43, dir.path()).is_err());
    assert!(validate_ready(&ready, 42, other.path()).is_err());
    ready.ready = false;
    assert!(validate_ready(&ready, 42, dir.path()).is_err());
}

#[test]
fn owned_child_closes_stdin_and_reaps_process() {
    let python = if cfg!(windows) { "python" } else { "python3" };
    let child = Command::new(python).args(["-c", "import sys; sys.stdin.read()"])
        .stdin(Stdio::piped()).stdout(Stdio::null()).spawn().unwrap();
    let mut owned = OwnedChild { child };
    assert!(!owned.shutdown().forced);
    assert!(owned.child.try_wait().unwrap().unwrap().success());
}

#[test]
fn owned_child_forces_only_after_grace_period_and_reaps() {
    let python = if cfg!(windows) { "python" } else { "python3" };
    let child = Command::new(python).args(["-c", "import time; time.sleep(60)"])
        .stdin(Stdio::piped()).stdout(Stdio::null()).spawn().unwrap();
    let mut owned = OwnedChild { child };
    let start = Instant::now();
    assert!(owned.shutdown().forced);
    assert!(start.elapsed() >= Duration::from_secs(3));
    assert!(owned.child.try_wait().unwrap().is_some());
}

#[test]
fn live_existing_backend_is_refused_without_spawning_or_stopping_it() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("server.json"), serde_json::to_vec(&json!({"pid": std::process::id(), "port": 0})).unwrap()).unwrap();
    assert!(refuse_existing(dir.path()).is_err());
    assert!(process_alive(std::process::id()));
}

#[test]
fn malformed_existing_metadata_is_not_overwritten() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("runtime.json"), b"partial-write").unwrap();
    assert!(refuse_existing(dir.path()).is_err());
    assert_eq!(fs::read(dir.path().join("runtime.json")).unwrap(), b"partial-write");
}

#[test]
fn child_drop_reaps_without_explicit_shutdown() {
    let python = if cfg!(windows) { "python" } else { "python3" };
    let child = Command::new(python).args(["-c", "import sys; sys.stdin.read()"])
        .stdin(Stdio::piped()).stdout(Stdio::null()).spawn().unwrap();
    let pid = child.id();
    drop(OwnedChild { child });
    assert!(!process_alive(pid));
}
