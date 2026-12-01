#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use fs2::FileExt;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{env, fs, io::{BufRead, BufReader, Read}, path::{Path, PathBuf}, process::{Child, Command, Stdio}, sync::{atomic::{AtomicBool, AtomicUsize, Ordering}, mpsc, Mutex}, thread, time::{Duration, Instant}};
use tauri::{Manager, RunEvent, menu::{Menu, MenuItem}, tray::TrayIconBuilder};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

type Result<T> = std::result::Result<T, String>;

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

struct State {
    child: Mutex<Option<OwnedChild>>,
    stopped: AtomicBool,
    page_loaded: AtomicBool,
    allowed_origin: Mutex<Option<url::Origin>>,
    data_dir: PathBuf,
    smoke: bool,
    smoke_result: Mutex<Value>,
    second_instances: AtomicUsize,
}
impl State {
    fn shutdown(&self) {
        self.stopped.store(true, Ordering::SeqCst);
        if let Some(mut child) = self.child.lock().unwrap_or_else(|e| e.into_inner()).take() {
            let pid = child.child.id();
            let outcome = child.shutdown();
            // A forced exit cannot run Python's finally block. Clean up only this reaped child's metadata.
            cleanup_owned_metadata(&self.data_dir, pid, outcome.reaped);
            let mut report = self.smoke_result.lock().unwrap();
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
fn api(app: &tauri::AppHandle, endpoint: &str) -> Result<Value> {
    let state = app.state::<State>();
    let pid = state.child.lock().unwrap().as_ref().map(|p| p.child.id()).ok_or("工作台服务尚未就绪")?;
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
    #[cfg(windows)]
    { use std::os::windows::process::CommandExt; command.creation_flags(0x0800_0000); }
    let (sender, receiver) = mpsc::channel();
    let pid;
    {
        // The mutex closes the spawn/quit race: exit cannot miss a newly owned process.
        let mut slot = state.child.lock().unwrap();
        if state.stopped.load(Ordering::SeqCst) { return Err("启动已取消".into()); }
        let mut child = command.spawn().map_err(|e| format!("无法启动内置服务：{e}"))?;
        pid = child.id();
        if let Some(stderr) = child.stderr.take() { thread::spawn(move || { let _ = std::io::copy(&mut BufReader::new(stderr), &mut std::io::sink()); }); }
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
    state.smoke_result.lock().unwrap()["backend_pid"] = json!(pid);
    let deadline = Instant::now() + Duration::from_secs(20);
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
            Err(mpsc::RecvTimeoutError::Disconnected) => return Err("本机服务在就绪前退出，请重新安装或检查数据目录权限。".into()),
            Err(_) if Instant::now() >= deadline => return Err("本机服务未在 20 秒内就绪。".into()),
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
        .manage(State { child: Mutex::new(None), stopped: AtomicBool::new(false), page_loaded: AtomicBool::new(false), allowed_origin: Mutex::new(None), data_dir, smoke, smoke_result: Mutex::new(json!({"ok": false})), second_instances: AtomicUsize::new(0) })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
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
                    let allowed = state.allowed_origin.lock().unwrap();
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
            let quit = MenuItem::with_id(app, "quit", "退出 Lab Note", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &directory, &copy, &quit])?;
            let icon = app.default_window_icon().ok_or("安装包缺少托盘图标")?.clone();
            TrayIconBuilder::with_id("lab-note").icon(icon).menu(&menu).tooltip("Lab Note · 实验笔记")
                .on_menu_event(|app, event| { if let Err(e) = tray_action(app, event.id().as_ref()) { error(app, &e); } }).build(app)?;
            app.state::<State>().smoke_result.lock().unwrap()["tray_created"] = json!(true);
            let resources = app.path().resource_dir()?;
            let handle = app.handle().clone();
            thread::spawn(move || {
                let result = start_backend(&handle, &resources).and_then(|url| {
                    let window = handle.get_webview_window("main").ok_or("工作台窗口已关闭")?;
                    *handle.state::<State>().allowed_origin.lock().unwrap() = Some(url.origin());
                    window.navigate(url).map_err(|e| e.to_string())?;
                    if handle.state::<State>().smoke {
                        let backup = api(&handle, "/api/backup-dir")?;
                        let config = api(&handle, "/api/mcp-config")?;
                        if !config["config"]["mcpServers"].is_object() || !backup["backup_dir"].is_string() { return Err("桌面菜单接口自检失败".into()); }
                        let state = handle.state::<State>();
                        let until = Instant::now() + Duration::from_secs(10);
                        while !state.page_loaded.load(Ordering::SeqCst) && Instant::now() < until && !state.stopped.load(Ordering::SeqCst) {
                            thread::sleep(Duration::from_millis(50));
                        }
                        if !state.page_loaded.load(Ordering::SeqCst) { return Err("WebView 页面未完成加载".into()); }
                        let mut report = state.smoke_result.lock().unwrap();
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
                    state.smoke_result.lock().unwrap()["error"] = json!(e);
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
                let mut result = state.smoke_result.lock().unwrap();
                result["second_instances"] = json!(state.second_instances.load(Ordering::SeqCst));
                let _ = fs::write(state.data_dir.join("desktop-smoke.json"), serde_json::to_vec_pretty(&*result).unwrap());
            }
        }
    });
}

#[cfg(test)]
mod runtime_tests;
