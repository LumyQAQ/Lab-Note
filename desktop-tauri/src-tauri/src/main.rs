#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Deserialize;
use std::env;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{Manager, RunEvent};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

struct SidecarHandle {
    child: Child,
    stdin: Option<ChildStdin>,
}

struct AppState {
    sidecar: Mutex<Option<SidecarHandle>>,
    data_dir: PathBuf,
}

impl AppState {
    fn shutdown_sidecar(&self) {
        let mut guard = match self.sidecar.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        if let Some(mut handle) = guard.take() {
            // Closing stdin triggers --shutdown-on-stdin-eof in server.py so it cleans runtime.json cleanly.
            drop(handle.stdin.take());
            let deadline = Instant::now() + Duration::from_secs(3);
            while Instant::now() < deadline {
                match handle.child.try_wait() {
                    Ok(Some(_)) => return,
                    Ok(None) => thread::sleep(Duration::from_millis(50)),
                    Err(_) => break,
                }
            }
            let _ = handle.child.kill();
            let _ = handle.child.wait();
        }
    }
}

#[derive(Deserialize)]
struct ReadyMessage {
    ready: bool,
    url: String,
}

fn default_user_data_dir() -> PathBuf {
    if let Ok(explicit) = env::var("LAB_NOTE_DATA_DIR") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    #[cfg(target_os = "windows")]
    {
        if let Ok(local) = env::var("LOCALAPPDATA") {
            return PathBuf::from(local).join("Lab Note");
        }
        if let Ok(profile) = env::var("USERPROFILE") {
            return PathBuf::from(profile)
                .join("AppData")
                .join("Local")
                .join("Lab Note");
        }
        return PathBuf::from("Lab Note");
    }
    #[cfg(target_os = "macos")]
    {
        if let Ok(home) = env::var("HOME") {
            // Matches app/platform_config.py default_data_dir() so existing macOS users keep 100% of their data.
            return PathBuf::from(home)
                .join("Library")
                .join("Application Support")
                .join("Culture Notes Share");
        }
        return PathBuf::from("Culture Notes Share");
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        if let Ok(home) = env::var("HOME") {
            return PathBuf::from(home)
                .join(".local")
                .join("share")
                .join("Lab Note");
        }
        return PathBuf::from("Lab Note");
    }
}

fn find_bundled_app_dir(resource_dir: &Path) -> Option<PathBuf> {
    let candidates = [
        resource_dir.join("resources").join("app"),
        resource_dir.join("app"),
        resource_dir.to_path_buf(),
    ];
    for c in candidates {
        if c.join("server.py").is_file() {
            return Some(c);
        }
    }
    None
}

fn find_python_executable(resource_dir: &Path) -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        let bundled = [
            resource_dir.join("resources").join("runtime").join("python.exe"),
            resource_dir.join("runtime").join("python.exe"),
        ];
        for p in bundled {
            if p.is_file() {
                return Some(p);
            }
        }
        return Some(PathBuf::from("python.exe"));
    }
    #[cfg(not(target_os = "windows"))]
    {
        let candidates = [
            resource_dir.join("resources").join("runtime").join("bin").join("python3"),
            resource_dir.join("runtime").join("bin").join("python3"),
            PathBuf::from("/Library/Frameworks/Python.framework/Versions/Current/bin/python3"),
            PathBuf::from("/opt/homebrew/bin/python3"),
            PathBuf::from("/usr/local/bin/python3"),
            PathBuf::from("/usr/bin/python3"),
        ];
        for p in candidates {
            if p.is_file() {
                return Some(p);
            }
        }
        Some(PathBuf::from("python3"))
    }
}

fn open_directory_in_os(dir: &Path) {
    let _ = std::fs::create_dir_all(dir);
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open").arg(dir).spawn();
    }
    #[cfg(target_os = "windows")]
    {
        let _ = Command::new("explorer").arg(dir).spawn();
    }
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        let _ = Command::new("xdg-open").arg(dir).spawn();
    }
}

fn show_error_in_window(app: &tauri::AppHandle, msg: &str) {
    if let Some(win) = app.get_webview_window("main") {
        let escaped = serde_json::to_string(msg).unwrap_or_else(|_| "\"启动失败\"".to_string());
        let _ = win.eval(&format!("window.__labNoteShowError && window.__labNoteShowError({escaped});"));
    }
}

fn main() {
    let data_dir = default_user_data_dir();
    let _ = std::fs::create_dir_all(&data_dir);

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
        }))
        .manage(AppState {
            sidecar: Mutex::new(None),
            data_dir: data_dir.clone(),
        })
        .setup(move |app| {
            // 1. Build native tray icon & menu
            let open_item = MenuItem::with_id(app, "open", "打开 Lab Note", true, None::<&str>)?;
            let dir_item = MenuItem::with_id(app, "open_dir", "打开数据与备份目录", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "退出 Lab Note", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open_item, &dir_item, &quit_item])?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("Lab Note · 实验笔记")
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "open" => {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.unminimize();
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                    }
                    "open_dir" => {
                        let st = app.state::<AppState>();
                        open_directory_in_os(&st.data_dir);
                    }
                    "quit" => {
                        let st = app.state::<AppState>();
                        st.shutdown_sidecar();
                        app.exit(0);
                    }
                    _ => {}
                });
            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            let _ = tray_builder.build(app);

            // 2. Spawn bundled Python sidecar on background thread and navigate window once ready
            let handle = app.handle().clone();
            let resource_dir = app.path().resource_dir().unwrap_or_else(|_| PathBuf::from("."));
            let data_dir_for_spawn = data_dir.clone();

            thread::spawn(move || {
                let Some(app_dir) = find_bundled_app_dir(&resource_dir) else {
                    show_error_in_window(
                        &handle,
                        &format!("未找到内置服务端脚本 server.py（resource_dir={}）", resource_dir.display()),
                    );
                    return;
                };
                let Some(python_exe) = find_python_executable(&resource_dir) else {
                    show_error_in_window(&handle, "未找到 Python 3.9+ 运行环境，请先安装 Python 3 后重试。");
                    return;
                };

                let server_py = app_dir.join("server.py");
                let mut cmd = Command::new(&python_exe);
                cmd.current_dir(&app_dir)
                    .arg("-X")
                    .arg("utf8")
                    .arg("-B")
                    .arg(&server_py)
                    .arg("--port")
                    .arg("0")
                    .arg("--data-dir")
                    .arg(&data_dir_for_spawn)
                    .arg("--ready-json")
                    .arg("--shutdown-on-stdin-eof")
                    .stdin(Stdio::piped())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped());

                #[cfg(target_os = "windows")]
                {
                    cmd.creation_flags(CREATE_NO_WINDOW);
                }

                let mut child = match cmd.spawn() {
                    Ok(c) => c,
                    Err(err) => {
                        show_error_in_window(
                            &handle,
                            &format!("无法启动 Python 本机服务（{}）：{}", python_exe.display(), err),
                        );
                        return;
                    }
                };

                let stdin = child.stdin.take();
                let stdout = child.stdout.take();
                let stderr = child.stderr.take();

                // Drain stderr in background so pipe never fills
                let err_buf = std::sync::Arc::new(Mutex::new(String::new()));
                let err_buf_bg = err_buf.clone();
                if let Some(err_stream) = stderr {
                    thread::spawn(move || {
                        let reader = BufReader::new(err_stream);
                        for line in reader.lines().map_while(Result::ok) {
                            if let Ok(mut b) = err_buf_bg.lock() {
                                if b.len() < 4000 {
                                    b.push_str(&line);
                                    b.push('\n');
                                }
                            }
                        }
                    });
                }

                let mut ready_url: Option<String> = None;
                if let Some(out_stream) = stdout {
                    let mut reader = BufReader::new(out_stream);
                    let mut line = String::new();
                    for _ in 0..20 {
                        line.clear();
                        match reader.read_line(&mut line) {
                            Ok(0) => break,
                            Ok(_) => {
                                let trimmed = line.trim();
                                if let Ok(msg) = serde_json::from_str::<ReadyMessage>(trimmed) {
                                    if msg.ready && msg.url.starts_with("http://127.0.0.1:") {
                                        ready_url = Some(msg.url);
                                        break;
                                    }
                                }
                            }
                            Err(_) => break,
                        }
                    }
                    // Keep draining stdout in background
                    thread::spawn(move || {
                        for _ in reader.lines() {}
                    });
                }

                // Store sidecar handle so exit cleans it up even if navigation fails
                {
                    let st = handle.state::<AppState>();
                    if let Ok(mut slot) = st.sidecar.lock() {
                        *slot = Some(SidecarHandle { child, stdin });
                    }
                }

                if let Some(url_str) = ready_url {
                    if let (Some(win), Ok(parsed)) = (handle.get_webview_window("main"), url::Url::parse(&url_str)) {
                        let _ = win.navigate(parsed);
                    }
                } else {
                    let details = err_buf.lock().map(|s| s.clone()).unwrap_or_default();
                    show_error_in_window(
                        &handle,
                        &format!("本机服务未返回就绪地址，请检查 Python 环境或端口权限。\n{}", details.trim()),
                    );
                }
            });

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to build Lab Note desktop application");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            let st = app_handle.state::<AppState>();
            st.shutdown_sidecar();
        }
    });
}
