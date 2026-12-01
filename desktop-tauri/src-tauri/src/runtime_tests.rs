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
    let pid = child.id();
    let dir = tempfile::tempdir().unwrap();
    for name in ["runtime.json", "server.json"] {
        fs::write(dir.path().join(name), serde_json::to_vec(&json!({"pid": pid})).unwrap()).unwrap();
    }
    let state = State {
        child: Mutex::new(Some(OwnedChild { child })), stopped: AtomicBool::new(false),
        page_loaded: AtomicBool::new(false), tray_hint_shown: AtomicBool::new(false),
        allowed_origin: Mutex::new(None),
        data_dir: dir.path().into(), smoke: true, smoke_result: Mutex::new(json!({"ok": true})),
        second_instances: AtomicUsize::new(0),
    };
    let start = Instant::now();
    state.shutdown();
    assert!(start.elapsed() >= Duration::from_secs(3));
    assert!(!process_alive(pid));
    assert!(state.child.lock().unwrap().is_none());
    let report = state.smoke_result.lock().unwrap();
    assert_eq!(report["forced"], true);
    assert_eq!(report["reaped"], true);
    assert_eq!(report["runtime_removed"], true);
    for name in ["runtime.json", "server.json"] { assert!(!dir.path().join(name).exists()); }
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


#[test]
fn metadata_cleanup_requires_reaped_child_and_matching_pid() {
    let dir = tempfile::tempdir().unwrap();
    for name in ["runtime.json", "server.json"] {
        fs::write(dir.path().join(name), b"{\"pid\":42}").unwrap();
    }
    cleanup_owned_metadata(dir.path(), 42, false);
    for name in ["runtime.json", "server.json"] { assert!(dir.path().join(name).exists()); }
    cleanup_owned_metadata(dir.path(), 43, true);
    for name in ["runtime.json", "server.json"] { assert!(dir.path().join(name).exists()); }
    cleanup_owned_metadata(dir.path(), 42, true);
    for name in ["runtime.json", "server.json"] { assert!(!dir.path().join(name).exists()); }
}

#[test]
fn metadata_cleanup_preserves_malformed_or_missing_pid_files() {
    let dir = tempfile::tempdir().unwrap();
    for bytes in [b"partial-write".as_slice(), b"{}", b"{\"pid\":\"42\"}"] {
        for name in ["runtime.json", "server.json"] { fs::write(dir.path().join(name), bytes).unwrap(); }
        cleanup_owned_metadata(dir.path(), 42, true);
        for name in ["runtime.json", "server.json"] { assert_eq!(fs::read(dir.path().join(name)).unwrap(), bytes); }
    }
}

#[test]
fn stderr_tail_collector_bounds_memory_writes_log_and_formats_last_line() {
    let dir = tempfile::tempdir().unwrap();
    let log_path = dir.path().join(SIDECAR_LOG_NAME);
    let payload = format!("{}\nTraceback (most recent call last):\nPermissionError: cannot write db\n\n", "x".repeat(MAX_STDERR_TAIL_BYTES + 128));
    let tail = spawn_stderr_collector(std::io::Cursor::new(payload.into_bytes()), log_path.clone());
    tail.finished.recv_timeout(Duration::from_secs(2)).unwrap();
    let bytes = lock_or_recover(&tail.tail).clone();
    assert!(bytes.len() <= MAX_STDERR_TAIL_BYTES);
    let hint = format_stderr_hint(&bytes);
    assert!(hint.contains("PermissionError: cannot write db"), "{hint}");
    assert!(hint.contains(SIDECAR_LOG_NAME), "{hint}");
    assert!(fs::read_to_string(&log_path).unwrap().contains("PermissionError: cannot write db"));
    assert_eq!(format_stderr_hint(b"   \n\t\n"), "");
}

#[test]
fn tray_hide_notice_fires_once_per_data_dir_and_lock_recovers_poison() {
    let dir = tempfile::tempdir().unwrap();
    assert!(should_notify_tray_hide(dir.path()));
    assert!(!should_notify_tray_hide(dir.path()));

    let mutex = Arc::new(Mutex::new(10usize));
    let poisoned = Arc::clone(&mutex);
    let _ = thread::spawn(move || {
        let mut guard = poisoned.lock().unwrap();
        *guard = 99;
        panic!("intentional poison");
    }).join();
    assert!(mutex.is_poisoned());
    assert_eq!(*lock_or_recover(&mutex), 99);
}

#[test]
fn stderr_log_bounds_existing_file_and_keeps_latest_output() {
    let dir = tempfile::tempdir().unwrap();
    let log_path = dir.path().join(SIDECAR_LOG_NAME);
    fs::write(&log_path, vec![b'o'; MAX_SIDECAR_LOG_BYTES - 8]).unwrap();
    let payload = b"new startup failure: permission denied\n";
    let tail = spawn_stderr_collector(std::io::Cursor::new(payload.to_vec()), log_path.clone());
    tail.finished.recv_timeout(Duration::from_secs(2)).unwrap();
    let bytes = fs::read(&log_path).unwrap();
    assert!(bytes.len() <= MAX_SIDECAR_LOG_BYTES, "log grew to {} bytes", bytes.len());
    assert!(bytes.starts_with(b"o"), "rollover should retain recent context");
    assert!(bytes.ends_with(payload));
}

#[test]
fn stderr_log_continues_recording_after_multiple_rollovers() {
    let dir = tempfile::tempdir().unwrap();
    let log_path = dir.path().join(SIDECAR_LOG_NAME);
    let payload = format!("{}\nlatest error after rollover\n", "x".repeat(MAX_SIDECAR_LOG_BYTES * 3));
    let tail = spawn_stderr_collector(std::io::Cursor::new(payload.into_bytes()), log_path.clone());
    tail.finished.recv_timeout(Duration::from_secs(2)).unwrap();
    let bytes = fs::read(&log_path).unwrap();
    assert!(bytes.len() <= MAX_SIDECAR_LOG_BYTES);
    assert!(bytes.ends_with(b"latest error after rollover\n"));
}

#[test]
fn stderr_failure_hint_waits_for_pending_output() {
    struct DelayedReader(bool);
    impl Read for DelayedReader {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            if self.0 { return Ok(0); }
            self.0 = true;
            thread::sleep(Duration::from_millis(150));
            let message = b"PermissionError: delayed final error\n";
            buf[..message.len()].copy_from_slice(message);
            Ok(message.len())
        }
    }
    let dir = tempfile::tempdir().unwrap();
    let collector = spawn_stderr_collector(DelayedReader(false), dir.path().join(SIDECAR_LOG_NAME));
    let hint = collector.hint();
    assert!(hint.contains("PermissionError: delayed final error"), "{hint}");
}

#[test]
fn stderr_collector_bounds_an_oversized_existing_log_even_without_new_output() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(SIDECAR_LOG_NAME);
    let mut old_log = vec![b'x'; MAX_SIDECAR_LOG_BYTES + 1];
    old_log.extend_from_slice(b"last old error\n");
    fs::write(&path, old_log).unwrap();
    let collector = spawn_stderr_collector(std::io::empty(), path.clone());
    collector.finished.recv_timeout(Duration::from_secs(2)).unwrap();
    let bytes = fs::read(path).unwrap();
    assert!(bytes.len() <= MAX_SIDECAR_LOG_BYTES);
    assert!(bytes.ends_with(b"last old error\n"));
}

#[test]
fn stderr_collector_preserves_failure_hint_if_log_cannot_be_opened() {
    let dir = tempfile::tempdir().unwrap();
    let collector = spawn_stderr_collector(
        std::io::Cursor::new(b"PermissionError: unavailable data directory\n".to_vec()),
        dir.path().to_path_buf(),
    );
    let hint = collector.hint();
    assert!(hint.contains("PermissionError: unavailable data directory"), "{hint}");
}

#[test]
fn stderr_failure_hint_does_not_wait_forever_for_an_open_stream() {
    struct PendingReader(mpsc::Receiver<()>);
    impl Read for PendingReader {
        fn read(&mut self, _: &mut [u8]) -> std::io::Result<usize> {
            let _ = self.0.recv();
            Ok(0)
        }
    }
    let (release, blocked) = mpsc::channel();
    let dir = tempfile::tempdir().unwrap();
    let collector = spawn_stderr_collector(PendingReader(blocked), dir.path().join(SIDECAR_LOG_NAME));
    let (hint_sender, hint_receiver) = mpsc::channel();
    let worker = thread::spawn(move || { let _ = hint_sender.send(collector.hint()); });
    let result = hint_receiver.recv_timeout(Duration::from_secs(2));
    release.send(()).unwrap();
    worker.join().unwrap();
    assert_eq!(result.unwrap(), "");
}
