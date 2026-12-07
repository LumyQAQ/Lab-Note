#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use fs2::FileExt;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{env, fs, io::{BufRead, BufReader, Read, Seek, SeekFrom, Write}, path::{Path, PathBuf}, process::{Child, Command, Stdio}, sync::{atomic::{AtomicBool, AtomicUsize, Ordering}, mpsc, Arc, Mutex, MutexGuard}, thread, time::{Duration, Instant}};
use tauri::{Manager, RunEvent, menu::{Menu, MenuItem}, tray::TrayIconBuilder};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

mod updater;

type Result<T> = std::result::Result<T, String>;

const SIDECAR_LOG_NAME: &str = "desktop-sidecar.log";
const MAX_STDERR_TAIL_BYTES: usize = 16 * 1024;
const MAX_SIDECAR_LOG_BYTES: usize = 256 * 1024;
const TRAY_HINT_MARKER: &str = ".desktop-tray-notified";

pub(crate) fn lock_or_recover<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

fn append_bounded_tail(tail: &mut Vec<u8>, chunk: &[u8]) {
    if chunk.len() >= MAX_STDERR_TAIL_BYTES {
        tail.clear();
        tail.extend_from_slice(&chunk[chunk.len() - MAX_STDERR_TAIL_BYTES..]);
        return;
    }
    let overflow = (tail.len() + chunk.len()).saturating_sub(MAX_STDERR_TAIL_BYTES);
    if overflow > 0 {
        tail.drain(..overflow);
    }
    tail.extend_from_slice(chunk);
}

fn format_stderr_hint(tail: &[u8]) -> String {
    let text = String::from_utf8_lossy(tail);
    let last = text.lines().rev().map(str::trim).find(|line| !line.is_empty());
    match last {
        Some(line) => {
            let mut preview: String = line.chars().take(240).collect();
            if line.chars().count() > 240 {
                preview.push('…');
            }
            format!("（最后报错：{preview}；详见数据目录 {SIDECAR_LOG_NAME}）")
        }
        None => String::new(),
    }
}

fn should_notify_tray_hide(data_dir: &Path) -> bool {
    fs::OpenOptions::new().write(true).create_new(true).open(data_dir.join(TRAY_HINT_MARKER)).is_ok()
}

fn append_bounded_log(file: &mut fs::File, chunk: &[u8]) -> std::io::Result<()> {
    let chunk = &chunk[chunk.len().saturating_sub(MAX_SIDECAR_LOG_BYTES)..];
    let length = file.metadata()?.len();
    if length.saturating_add(chunk.len() as u64) > MAX_SIDECAR_LOG_BYTES as u64 {
        // Keep recent context and make room for continued output after the cap.
        let keep = (MAX_SIDECAR_LOG_BYTES / 2).min(MAX_SIDECAR_LOG_BYTES - chunk.len());
        let keep = length.min(keep as u64) as usize;
        file.seek(SeekFrom::End(-(keep as i64)))?;
        let mut recent = vec![0; keep];
        file.read_exact(&mut recent)?;
        file.set_len(0)?;
        file.seek(SeekFrom::Start(0))?;
        file.write_all(&recent)?;
    }
    file.seek(SeekFrom::End(0))?;
    file.write_all(chunk)
}

struct StderrCollector {
    tail: Arc<Mutex<Vec<u8>>>,
    finished: mpsc::Receiver<()>,
}

impl StderrCollector {
    fn hint(&self) -> String {
        // Stdout can close before the stderr worker has drained the final error.
        // Bound the wait because a timed-out backend may still hold stderr open.
        let _ = self.finished.recv_timeout(Duration::from_millis(500));
        format_stderr_hint(&lock_or_recover(&self.tail))
    }
}

fn spawn_stderr_collector<R: Read + Send + 'static>(mut reader: R, log_path: PathBuf) -> StderrCollector {
    let tail = Arc::new(Mutex::new(Vec::new()));
    let worker_tail = Arc::clone(&tail);
    let (finished_sender, finished) = mpsc::channel();
    thread::spawn(move || {
        let mut log_file = fs::OpenOptions::new().create(true).read(true).write(true).truncate(false)
            .open(&log_path).ok().and_then(|mut file| {
                append_bounded_log(&mut file, &[]).ok()?;
                Some(file)
            });
        let mut buf = [0u8; 4096];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => break,
                Ok(n) => {
                    append_bounded_tail(&mut lock_or_recover(&worker_tail), &buf[..n]);
                    if let Some(file) = log_file.as_mut() {
                        if append_bounded_log(file, &buf[..n]).is_err() {
                            log_file = None;
                        }
                    }
                }
            }
        }
        drop(log_file);
        let _ = finished_sender.send(());
    });
    StderrCollector { tail, finished }
}

struct OwnedChild { child: Child }
struct Shutdown { forced: bool, reaped: bool }
impl OwnedChild {
    fn shutdown(&mut self) -> Shutdown {
        drop(self.child.stdin.take());
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            match self.child.try_wait() {
                Ok(Some(_)) => return Shutdown { forced: false, reaped: true },
                Ok(None) => thread::sleep(Duration::from_millis(25)),
                Err(_) => break,
            }
        }
        let _ = self.child.kill();
        Shutdown { forced: true, reaped: self.child.wait().is_ok() }
    }
}
impl Drop for OwnedChild { fn drop(&mut self) { self.shutdown(); } }


fn cleanup_owned_metadata(data_dir: &Path, pid: u32, reaped: bool) {
    if !reaped { return; }
    for name in ["runtime.json", "server.json"] {
        let path = data_dir.join(name);
        if let Ok(bytes) = fs::read(&path) {
            if serde_json::from_slice::<Value>(&bytes).ok().and_then(|v| v["pid"].as_u64()) == Some(pid as u64) {
                let _ = fs::remove_file(path);
            }
        }
    }
}

pub(crate) struct State {
    child: Mutex<Option<OwnedChild>>,
    stopped: AtomicBool,
    page_loaded: AtomicBool,
    tray_hint_shown: AtomicBool,
    allowed_origin: Mutex<Option<url::Origin>>,
    data_dir: PathBuf,
    smoke: bool,
    smoke_result: Mutex<Value>,
    second_instances: AtomicUsize,
}
impl State {
    pub(crate) fn shutdown(&self) {
        self.stopped.store(true, Ordering::SeqCst);
        if let Some(mut child) = lock_or_recover(&self.child).take() {
            let pid = child.child.id();
            let outcome = child.shutdown();
            // A forced exit cannot run Python's finally block. Clean up only this reaped child's metadata.
            cleanup_owned_metadata(&self.data_dir, pid, outcome.reaped);
            let mut report = lock_or_recover(&self.smoke_result);
            report["forced"] = json!(outcome.forced);
            report["reaped"] = json!(outcome.reaped);
            let runtime_removed = !self.data_dir.join("runtime.json").exists();
            report["runtime_removed"] = json!(runtime_removed);
            if outcome.forced || !outcome.reaped || !runtime_removed { report["ok"] = json!(false); }
        }
    }
}

#[derive(Deserialize, Debug)]
struct Ready { ready: bool, url: String, port: u16, pid: u32, data_dir: PathBuf }
#[derive(Deserialize)]
struct Runtime { url: String, port: u16, pid: u32, data_dir: PathBuf, token: String }

fn loopback_url(raw: &str, port: u16) -> Result<url::Url> {
    let url = url::Url::parse(raw).map_err(|e| e.to_string())?;
    if port == 0 || url.scheme() != "http" || url.host_str() != Some("127.0.0.1") || url.port_or_known_default() != Some(port)
        || !url.username().is_empty() || url.password().is_some() || url.path() != "/" || url.query().is_some() || url.fragment().is_some() {
        return Err("服务返回了无效的本机地址".into());
    }
    Ok(url)
}
fn same_dir(a: &Path, b: &Path) -> bool { matches!((a.canonicalize(), b.canonicalize()), (Ok(a), Ok(b)) if a == b) }
fn validate_ready(ready: &Ready, pid: u32, dir: &Path) -> Result<url::Url> {
    if !ready.ready || ready.pid != pid || !same_dir(&ready.data_dir, dir) { return Err("服务进程或数据目录与启动请求不一致".into()); }
    loopback_url(&ready.url, ready.port)
}
fn mac_data_dir(home: &Path) -> PathBuf {
    let base = home.join("Library/Application Support");
    let standard = base.join("Lab Note");
    let legacy = base.join("Culture Notes Share");
    if !standard.join("culture.sqlite3").is_file() && legacy.join("culture.sqlite3").is_file() { legacy } else { standard }
}
fn options() -> Result<(PathBuf, bool)> {
    let mut args = env::args().skip(1);
    let mut data = env::var_os("LAB_NOTE_DATA_DIR").filter(|s| !s.is_empty()).map(PathBuf::from);
    let mut smoke = false;
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--data-dir" => data = Some(PathBuf::from(args.next().ok_or("--data-dir 缺少目录")?)),
            "--smoke-test" => smoke = true,
            _ => {}
        }
    }
    if smoke && data.is_none() { return Err("--smoke-test 必须指定隔离的 --data-dir".into()); }
    let dir = if let Some(data) = data { data } else {
        #[cfg(target_os = "macos")]
        { mac_data_dir(Path::new(&env::var_os("HOME").ok_or("无法定位用户目录")?)) }
        #[cfg(target_os = "windows")]
        { PathBuf::from(env::var_os("LOCALAPPDATA").ok_or("无法定位 LOCALAPPDATA")?).join("Lab Note") }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        { PathBuf::from(env::var_os("HOME").ok_or("无法定位用户目录")?).join(".local/share/Lab Note") }
    };
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok((dir.canonicalize().map_err(|e| e.to_string())?, smoke))
}
fn http() -> Result<reqwest::blocking::Client> {
    reqwest::blocking::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none()).timeout(Duration::from_secs(2)).build().map_err(|e| e.to_string())
}
#[cfg(unix)]
fn process_alive(pid: u32) -> bool { pid > 0 && (unsafe { libc::kill(pid as i32, 0) } == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)) }
#[cfg(windows)]
fn process_alive(pid: u32) -> bool {
    #[link(name = "kernel32")]
    extern "system" { fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut std::ffi::c_void; fn CloseHandle(handle: *mut std::ffi::c_void) -> i32; fn GetExitCodeProcess(handle: *mut std::ffi::c_void, code: *mut u32) -> i32; fn GetLastError() -> u32; }
    unsafe {
        let handle = OpenProcess(0x1000, 0, pid);
        if handle.is_null() { return GetLastError() == 5; }
        let mut code = 0;
        let ok = GetExitCodeProcess(handle, &mut code);
        CloseHandle(handle);
        ok != 0 && code == 259
    }
}
fn refuse_existing(dir: &Path) -> Result<()> {
    for name in ["runtime.json", "server.json"] {
        if let Ok(bytes) = fs::read(dir.join(name)) {
            let value: Value = serde_json::from_slice(&bytes).map_err(|_| format!("{name} 无法解析。请先确认免安装版已退出，再移走此运行状态文件重试。"))?;
            if value["pid"].as_u64().is_some_and(|pid| pid <= u32::MAX as u64 && process_alive(pid as u32)) {
                return Err("这个数据目录已有工作台服务运行。请先退出免安装版，再启动桌面版。".into());
            }
            if let Some(port) = value["port"].as_u64().filter(|p| *p > 0 && *p <= 65535) {
                if http()?.get(format!("http://127.0.0.1:{port}/api/health")).send().is_ok() {
                    return Err("这个数据目录记录的本机端口仍在使用。请先退出免安装版再重试。".into());
                }
            }
        }
    }
    Ok(())
}
fn runtime(dir: &Path, pid: u32) -> Result<Runtime> {
    let info: Runtime = serde_json::from_slice(&fs::read(dir.join("runtime.json")).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    loopback_url(&info.url, info.port)?;
    if info.pid != pid || !same_dir(&info.data_dir, dir) || info.token.is_empty() { return Err("运行状态校验失败".into()); }
    Ok(info)
}
pub(crate) fn active_backend_token(app: &tauri::AppHandle) -> Option<String> {
    let state = app.state::<State>();
    let pid = lock_or_recover(&state.child).as_ref().map(|p| p.child.id())?;
    runtime(&state.data_dir, pid).ok().map(|info| info.token)
}
fn api(app: &tauri::AppHandle, endpoint: &str) -> Result<Value> {
    let state = app.state::<State>();
    let pid = lock_or_recover(&state.child).as_ref().map(|p| p.child.id()).ok_or("工作台服务尚未就绪")?;
    let info = runtime(&state.data_dir, pid)?;
    http()?.get(format!("{}{endpoint}", info.url.trim_end_matches('/'))).header("X-Lab-Token", info.token)
        .send().and_then(|r| r.error_for_status()).and_then(|r| r.json()).map_err(|e| e.to_string())
}
fn focus(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") { let _ = window.unminimize(); let _ = window.show(); let _ = window.set_focus(); }
}
fn error(app: &tauri::AppHandle, message: &str) {
    if let Some(window) = app.get_webview_window("main") {
        let text = serde_json::to_string(message).unwrap();
        let _ = window.eval(&format!("window.__labNoteShowError?.({text})"));
    }
    if !app.state::<State>().smoke { app.dialog().message(message).title("Lab Note").show(|_| {}); }
}
fn start_backend(app: &tauri::AppHandle, resources: &Path) -> Result<url::Url> {
    let state = app.state::<State>();
    let lock = fs::OpenOptions::new().read(true).write(true).create(true).truncate(false).open(state.data_dir.join("launcher.lock")).map_err(|e| e.to_string())?;
    lock.try_lock_exclusive().map_err(|_| "另一份工作台正在启动，请稍后重试".to_string())?;
    refuse_existing(&state.data_dir)?;
    let base = [resources.join("resources"), resources.to_path_buf()].into_iter().find(|p| p.join("app/server.py").is_file()).ok_or("安装包缺少内置服务，请重新安装")?;
    let python = if cfg!(windows) { base.join("runtime/python.exe") } else { base.join("runtime/bin/python3") };
    if !python.is_file() { return Err("安装包缺少内置 Python 运行环境，请重新安装".into()); }
    let app_dir = base.join("app");
    let mut command = Command::new(python);
    command.current_dir(&app_dir).args(["-E", "-s", "-X", "utf8", "-B"]).arg(app_dir.join("server.py"))
        .args(["--port", "0", "--data-dir"]).arg(&state.data_dir).args(["--ready-json", "--shutdown-on-stdin-eof"])
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    // Retain adjacent app imports while ignoring user Python packages/environment.
    command.env_remove("PYTHONHOME").env_remove("PYTHONPATH").env("PYTHONNOUSERSITE", "1");
    if let Some(bridge) = app.try_state::<updater::UpdaterBridge>() {
        let updater_port = bridge.port();
        if updater_port > 0 {
            command.env("LAB_NOTE_UPDATER_PORT", updater_port.to_string());
        }
    }
    #[cfg(windows)]
    { use std::os::windows::process::CommandExt; command.creation_flags(0x0800_0000); }
    let (sender, receiver) = mpsc::channel();
    let pid;
    let stderr_tail;
    {
        // The mutex closes the spawn/quit race: exit cannot miss a newly owned process.
        let mut slot = lock_or_recover(&state.child);
        if state.stopped.load(Ordering::SeqCst) { return Err("启动已取消".into()); }
        let mut child = command.spawn().map_err(|e| format!("无法启动内置服务：{e}"))?;
        pid = child.id();
        stderr_tail = child.stderr.take().map(|stderr| spawn_stderr_collector(stderr, state.data_dir.join(SIDECAR_LOG_NAME)));
        if let Some(stdout) = child.stdout.take() {
            thread::spawn(move || {
                let mut reader = BufReader::new(stdout);
                loop {
                    let mut line = String::new();
                    match reader.by_ref().take(65537).read_line(&mut line) {
                        Ok(0) | Err(_) => break,
                        Ok(_) if line.len() > 65536 => break,
                        Ok(_) => { if let Ok(ready) = serde_json::from_str::<Ready>(&line) { let _ = sender.send(ready); } }
                    }
                }
            });
        }
        *slot = Some(OwnedChild { child });
    }
    lock_or_recover(&state.smoke_result)["backend_pid"] = json!(pid);
    let deadline = Instant::now() + Duration::from_secs(20);
    let stderr_hint = || -> String {
        stderr_tail.as_ref().map(StderrCollector::hint).unwrap_or_default()
    };
    loop {
        if state.stopped.load(Ordering::SeqCst) { return Err("启动已取消".into()); }
        match receiver.recv_timeout(Duration::from_millis(100)) {
            Ok(ready) => {
                let url = validate_ready(&ready, pid, &state.data_dir)?;
                let info = runtime(&state.data_dir, pid)?;
                if info.url.trim_end_matches('/') != ready.url.trim_end_matches('/') || info.port != ready.port { return Err("就绪消息与运行状态不一致".into()); }
                api(app, "/api/v1/health")?;
                fs::write(state.data_dir.join("server.json"), serde_json::to_vec(&json!({"pid": pid, "port": ready.port})).unwrap()).map_err(|e| e.to_string())?;
                return Ok(url);
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => return Err(format!("本机服务在就绪前退出，请重新安装或检查数据目录权限。{}", stderr_hint())),
            Err(_) if Instant::now() >= deadline => return Err(format!("本机服务未在 20 秒内就绪。{}", stderr_hint())),
            Err(_) => {}
        }
    }
}
fn tray_action(app: &tauri::AppHandle, id: &str) -> Result<()> {
    match id {
        "open" => focus(app),
        "open_dir" => {
            let info = api(app, "/api/backup-dir")?;
            let backup = info["backup_dir"].as_str().ok_or("服务未返回备份目录")?;
            fs::create_dir_all(backup).map_err(|e| e.to_string())?;
            app.opener().open_path(backup, None::<&str>).map_err(|e| e.to_string())?;
        }
        "copy_mcp" => {
            let config = api(app, "/api/mcp-config")?;
            app.clipboard().write_text(config["json"].as_str().ok_or("服务未返回 MCP 配置")?).map_err(|e| e.to_string())?;
        }
        "check_update" => {
            focus(app);
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.eval("window.__labNoteOpenUpdateCheck?.()");
            }
        }
        "quit" => app.exit(0),
        _ => {}
    }
    Ok(())
}
fn main() {
    let (data_dir, smoke) = match options() { Ok(v) => v, Err(e) => { eprintln!("{e}"); std::process::exit(2); } };
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| { focus(app); if let Some(state) = app.try_state::<State>() { state.second_instances.fetch_add(1, Ordering::SeqCst); } }))
        .plugin(tauri_plugin_clipboard_manager::init()).plugin(tauri_plugin_dialog::init()).plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updater::UpdaterBridge::new(env!("CARGO_PKG_VERSION")))
        .manage(State { child: Mutex::new(None), stopped: AtomicBool::new(false), page_loaded: AtomicBool::new(false), tray_hint_shown: AtomicBool::new(false), allowed_origin: Mutex::new(None), data_dir, smoke, smoke_result: Mutex::new(json!({"ok": false})), second_instances: AtomicUsize::new(0) })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
                let state = window.state::<State>();
                if !state.smoke && !state.tray_hint_shown.swap(true, Ordering::SeqCst) && should_notify_tray_hide(&state.data_dir) {
                    window.app_handle().dialog()
                        .message("Lab Note 已隐藏到系统托盘继续后台运行（用于自动留档与更新检查）。点击托盘图标可重新打开窗口或彻底退出。")
                        .title("Lab Note")
                        .show(|_| {});
                }
            }
        })
        .on_page_load(|webview, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Finished && payload.url().host_str() == Some("127.0.0.1") {
                webview.state::<State>().page_loaded.store(true, Ordering::SeqCst);
            }
        })
        .setup(|app| {
            let nav_app = app.handle().clone();
            let popup_app = app.handle().clone();
            tauri::WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?
                .on_navigation(move |url| {
                    let state = nav_app.state::<State>();
                    let allowed = lock_or_recover(&state.allowed_origin);
                    let shell = allowed.is_none() && ((url.scheme() == "tauri" && url.host_str() == Some("localhost"))
                        || (matches!(url.scheme(), "http" | "https") && url.host_str() == Some("tauri.localhost")));
                    let own_backend = allowed.as_ref().is_some_and(|origin| url.origin() == *origin && url.username().is_empty() && url.password().is_none());
                    if shell || own_backend { return true; }
                    if matches!(url.scheme(), "https" | "http") && url.host_str() != Some("127.0.0.1") {
                        let _ = nav_app.opener().open_url(url.as_str(), None::<&str>);
                    }
                    false
                })
                .on_new_window(move |url, _| {
                    if matches!(url.scheme(), "https" | "http") { let _ = popup_app.opener().open_url(url.as_str(), None::<&str>); }
                    tauri::webview::NewWindowResponse::Deny
                }).build()?;
            let open = MenuItem::with_id(app, "open", "打开工作台", true, None::<&str>)?;
            let directory = MenuItem::with_id(app, "open_dir", "打开数据与备份目录", true, None::<&str>)?;
            let copy = MenuItem::with_id(app, "copy_mcp", "复制 WorkBuddy MCP 配置", true, None::<&str>)?;
            let check_update = MenuItem::with_id(app, "check_update", "检查并更新桌面版", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "退出 Lab Note", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &directory, &copy, &check_update, &quit])?;
            let icon = app.default_window_icon().ok_or("安装包缺少托盘图标")?.clone();
            TrayIconBuilder::with_id("lab-note").icon(icon).menu(&menu).tooltip("Lab Note · 实验笔记")
                .on_menu_event(|app, event| { if let Err(e) = tray_action(app, event.id().as_ref()) { error(app, &e); } }).build(app)?;
            lock_or_recover(&app.state::<State>().smoke_result)["tray_created"] = json!(true);
            let _updater_port = updater::start_control_server(app.handle().clone()).map_err(|e| std::io::Error::other(e))?;
            let resources = app.path().resource_dir()?;
            let handle = app.handle().clone();
            thread::spawn(move || {
                let result = start_backend(&handle, &resources).and_then(|url| {
                    let window = handle.get_webview_window("main").ok_or("工作台窗口已关闭")?;
                    *lock_or_recover(&handle.state::<State>().allowed_origin) = Some(url.origin());
                    window.navigate(url).map_err(|e| e.to_string())?;
                    if handle.state::<State>().smoke {
                        let backup = api(&handle, "/api/backup-dir")?;
                        let config = api(&handle, "/api/mcp-config")?;
                        let updater_status = api(&handle, "/api/desktop-updater/status")?;
                        if !config["config"]["mcpServers"].is_object() || !backup["backup_dir"].is_string() { return Err("桌面菜单接口自检失败".into()); }
                        if updater_status["supported"] != json!(true) || updater_status["phase"] != json!("idle") {
                            return Err("桌面应用内更新桥接自检失败".into());
                        }
                        lock_or_recover(&handle.state::<State>().smoke_result)["updater_bridge"] = json!(true);
                        let state = handle.state::<State>();
                        let until = Instant::now() + Duration::from_secs(10);
                        while !state.page_loaded.load(Ordering::SeqCst) && Instant::now() < until && !state.stopped.load(Ordering::SeqCst) {
                            thread::sleep(Duration::from_millis(50));
                        }
                        if !state.page_loaded.load(Ordering::SeqCst) { return Err("WebView 页面未完成加载".into()); }
                        let mut report = lock_or_recover(&state.smoke_result);
                        report["webview_loaded"] = json!(true);
                        report["ok"] = json!(true);
                        drop(report);
                        // Leave the event loop alive for CI's second-instance activation test.
                        thread::sleep(Duration::from_secs(4));
                        tray_action(&handle, "quit")?;
                    }
                    Ok(())
                });
                if let Err(e) = result {
                    let state = handle.state::<State>();
                    lock_or_recover(&state.smoke_result)["error"] = json!(e);
                    state.shutdown();
                    error(&handle, &e);
                    if state.smoke { handle.exit(1); }
                }
            });
            Ok(())
        }).build(tauri::generate_context!()).expect("无法创建 Lab Note 桌面窗口");
    app.run(|app, event| {
        #[cfg(target_os = "macos")]
        if matches!(event, RunEvent::Reopen { .. }) { focus(app); }
        if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
            let state = app.state::<State>();
            state.shutdown();
            if state.smoke {
                let mut result = lock_or_recover(&state.smoke_result);
                result["second_instances"] = json!(state.second_instances.load(Ordering::SeqCst));
                let _ = fs::write(state.data_dir.join("desktop-smoke.json"), serde_json::to_vec_pretty(&*result).unwrap());
            }
        }
    });
}

#[cfg(test)]
mod runtime_tests;
