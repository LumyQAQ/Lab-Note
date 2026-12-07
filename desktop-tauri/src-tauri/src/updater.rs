use serde::Serialize;
use std::{
    io::{BufRead, BufReader, Write},
    net::{TcpListener, TcpStream},
    sync::{
        atomic::{AtomicBool, AtomicU16, Ordering},
        mpsc, Arc, Mutex,
    },
    thread,
    time::Duration,
};
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_updater::UpdaterExt;

const MAX_HEADER_LINES: usize = 64;
const MAX_LINE_BYTES: usize = 4096;

#[derive(Clone, Debug, Serialize)]
pub struct UpdaterSnapshot {
    pub supported: bool,
    pub phase: String,
    pub current_version: String,
    pub version: Option<String>,
    pub notes: Option<String>,
    pub pub_date: Option<String>,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub progress_pct: Option<u8>,
    pub error: Option<String>,
}

impl UpdaterSnapshot {
    pub fn initial(current_version: impl Into<String>) -> Self {
        Self {
            supported: true,
            phase: "idle".into(),
            current_version: current_version.into(),
            version: None,
            notes: None,
            pub_date: None,
            downloaded_bytes: 0,
            total_bytes: None,
            progress_pct: None,
            error: None,
        }
    }
}

pub struct UpdaterBridge {
    port: AtomicU16,
    busy: Arc<AtomicBool>,
    snapshot: Arc<Mutex<UpdaterSnapshot>>,
}

impl UpdaterBridge {
    pub fn new(current_version: impl Into<String>) -> Self {
        Self {
            port: AtomicU16::new(0),
            busy: Arc::new(AtomicBool::new(false)),
            snapshot: Arc::new(Mutex::new(UpdaterSnapshot::initial(current_version))),
        }
    }

    pub fn port(&self) -> u16 {
        self.port.load(Ordering::SeqCst)
    }

    pub fn snapshot(&self) -> UpdaterSnapshot {
        crate::lock_or_recover(&self.snapshot).clone()
    }
}

pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

#[derive(Debug, PartialEq, Eq)]
struct ParsedRequest {
    method: String,
    path: String,
    token: Option<String>,
}

fn parse_http_request<R: BufRead>(mut reader: R) -> Result<ParsedRequest, &'static str> {
    let mut first = String::new();
    let n = reader.read_line(&mut first).map_err(|_| "read failed")?;
    if n == 0 || first.len() > MAX_LINE_BYTES {
        return Err("invalid request line");
    }
    let mut parts = first.split_whitespace();
    let method = parts.next().ok_or("missing method")?.to_string();
    let raw_path = parts.next().ok_or("missing path")?;
    let path = raw_path.split('?').next().unwrap_or(raw_path).to_string();
    let mut token = None;
    for _ in 0..MAX_HEADER_LINES {
        let mut line = String::new();
        let read = reader.read_line(&mut line).map_err(|_| "header read failed")?;
        if read == 0 || line == "\r\n" || line == "\n" {
            return Ok(ParsedRequest { method, path, token });
        }
        if line.len() > MAX_LINE_BYTES {
            return Err("header too long");
        }
        if let Some((name, value)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case("x-lab-token") {
                token = Some(value.trim().to_string());
            }
        }
    }
    Err("too many headers")
}

fn write_json(stream: &mut TcpStream, status: u16, reason: &str, body: &impl Serialize) {
    let payload = serde_json::to_vec(body).unwrap_or_else(|_| b"{}".to_vec());
    let header = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        payload.len()
    );
    let _ = stream.write_all(header.as_bytes());
    let _ = stream.write_all(&payload);
    let _ = stream.flush();
}

fn summarize_error(err: impl std::fmt::Display) -> String {
    let raw = err.to_string();
    let preview: String = raw.chars().take(240).collect();
    if raw.chars().count() > 240 {
        format!("{preview}…")
    } else {
        preview
    }
}

fn perform_check_blocking(app: &tauri::AppHandle) -> UpdaterSnapshot {
    let bridge = app.state::<UpdaterBridge>();
    if bridge.busy.swap(true, Ordering::SeqCst) {
        return bridge.snapshot();
    }
    let snapshot_arc = Arc::clone(&bridge.snapshot);
    let busy_arc = Arc::clone(&bridge.busy);
    {
        let mut snap = crate::lock_or_recover(&snapshot_arc);
        snap.phase = "checking".into();
        snap.error = None;
    }
    let (tx, rx) = mpsc::channel();
    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let outcome = async {
            let updater = app_handle.updater().map_err(|e| summarize_error(e))?;
            updater.check().await.map_err(|e| summarize_error(e))
        }
        .await;
        let final_snap = {
            let mut snap = crate::lock_or_recover(&snapshot_arc);
            match outcome {
                Ok(Some(update)) => {
                    snap.phase = "available".into();
                    snap.version = Some(update.version.clone());
                    snap.notes = update.body.clone();
                    snap.pub_date = update.date.map(|d| d.to_string());
                    snap.downloaded_bytes = 0;
                    snap.total_bytes = None;
                    snap.progress_pct = None;
                    snap.error = None;
                }
                Ok(None) => {
                    snap.phase = "up_to_date".into();
                    snap.version = None;
                    snap.notes = None;
                    snap.pub_date = None;
                    snap.downloaded_bytes = 0;
                    snap.total_bytes = None;
                    snap.progress_pct = None;
                    snap.error = None;
                }
                Err(message) => {
                    snap.phase = "error".into();
                    snap.error = Some(message);
                }
            }
            snap.clone()
        };
        busy_arc.store(false, Ordering::SeqCst);
        let _ = tx.send(final_snap);
    });
    match rx.recv_timeout(Duration::from_secs(25)) {
        Ok(snap) => snap,
        Err(_) => {
            let mut snap = crate::lock_or_recover(&bridge.snapshot);
            snap.phase = "error".into();
            snap.error = Some("检查签名更新超时，请稍后重试。".into());
            snap.clone()
        }
    }
}

fn spawn_install(app: tauri::AppHandle) -> Result<UpdaterSnapshot, UpdaterSnapshot> {
    let bridge = app.state::<UpdaterBridge>();
    if bridge.busy.swap(true, Ordering::SeqCst) {
        return Err(bridge.snapshot());
    }
    let snapshot_arc = Arc::clone(&bridge.snapshot);
    let busy_arc = Arc::clone(&bridge.busy);
    let starting = {
        let mut snap = crate::lock_or_recover(&snapshot_arc);
        snap.phase = "downloading".into();
        snap.downloaded_bytes = 0;
        snap.total_bytes = None;
        snap.progress_pct = Some(0);
        snap.error = None;
        snap.clone()
    };
    tauri::async_runtime::spawn(async move {
        let check_res = async {
            let updater = app.updater().map_err(|e| summarize_error(e))?;
            updater.check().await.map_err(|e| summarize_error(e))
        }
        .await;

        let update = match check_res {
            Ok(Some(u)) => u,
            Ok(None) => {
                let mut snap = crate::lock_or_recover(&snapshot_arc);
                snap.phase = "up_to_date".into();
                snap.version = None;
                snap.downloaded_bytes = 0;
                snap.total_bytes = None;
                snap.progress_pct = None;
                snap.error = None;
                busy_arc.store(false, Ordering::SeqCst);
                return;
            }
            Err(message) => {
                let mut snap = crate::lock_or_recover(&snapshot_arc);
                snap.phase = "error".into();
                snap.error = Some(message);
                busy_arc.store(false, Ordering::SeqCst);
                return;
            }
        };

        {
            let mut snap = crate::lock_or_recover(&snapshot_arc);
            snap.version = Some(update.version.clone());
            snap.notes = update.body.clone();
            snap.pub_date = update.date.map(|d| d.to_string());
        }

        let mut downloaded: u64 = 0;
        let progress_arc = Arc::clone(&snapshot_arc);
        let done_arc = Arc::clone(&snapshot_arc);
        let downloaded_bytes = update
            .download(
                |chunk_len, content_len| {
                    downloaded = downloaded.saturating_add(chunk_len as u64);
                    let pct = content_len.and_then(|total| {
                        if total > 0 {
                            Some(((downloaded.saturating_mul(100)) / total).min(100) as u8)
                        } else {
                            None
                        }
                    });
                    let mut snap = crate::lock_or_recover(&progress_arc);
                    snap.downloaded_bytes = downloaded;
                    snap.total_bytes = content_len;
                    snap.progress_pct = pct;
                },
                || {
                    let mut snap = crate::lock_or_recover(&done_arc);
                    snap.progress_pct = Some(100);
                },
            )
            .await;

        let bytes = match downloaded_bytes {
            Ok(b) => b,
            Err(err) => {
                let mut snap = crate::lock_or_recover(&snapshot_arc);
                snap.phase = "error".into();
                snap.error = Some(format!("下载或签名校验失败：{}", summarize_error(err)));
                busy_arc.store(false, Ordering::SeqCst);
                return;
            }
        };

        {
            let mut snap = crate::lock_or_recover(&snapshot_arc);
            snap.phase = "installing".into();
            snap.progress_pct = Some(100);
            snap.error = None;
        }
        // Let the UI poll observe the "installing" state before the local backend exits.
        thread::sleep(Duration::from_millis(450));

        // Release the owned Python sidecar and runtime files before replacing application binaries.
        app.state::<crate::State>().shutdown();

        match update.install(bytes) {
            Ok(()) => {
                #[cfg(not(windows))]
                app.restart();
            }
            Err(err) => {
                let message = format!(
                    "安装更新失败：{}\n若在 macOS 磁盘映像（DMG）内直接运行，请先将 Lab Note 拖入「应用程序」后再重试更新。",
                    summarize_error(err)
                );
                app.dialog().message(&message).title("Lab Note").show(|_| {});
                app.exit(1);
            }
        }
    });
    Ok(starting)
}

fn handle_client(mut stream: TcpStream, app: &tauri::AppHandle) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let parsed = {
        let reader = BufReader::new(&stream);
        match parse_http_request(reader) {
            Ok(req) => req,
            Err(reason) => {
                write_json(&mut stream, 400, "Bad Request", &serde_json::json!({"error": reason}));
                return;
            }
        }
    };

    let expected = match crate::active_backend_token(app) {
        Some(tok) if !tok.is_empty() => tok,
        _ => {
            write_json(&mut stream, 503, "Service Unavailable", &serde_json::json!({"error": "工作台服务尚未就绪"}));
            return;
        }
    };
    let provided = parsed.token.as_deref().unwrap_or("");
    if !constant_time_eq(provided.as_bytes(), expected.as_bytes()) {
        write_json(&mut stream, 401, "Unauthorized", &serde_json::json!({"error": "本机更新凭据无效"}));
        return;
    }

    match (parsed.method.as_str(), parsed.path.as_str()) {
        ("GET", "/status") => {
            let snap = app.state::<UpdaterBridge>().snapshot();
            write_json(&mut stream, 200, "OK", &snap);
        }
        ("POST", "/check") => {
            let snap = perform_check_blocking(app);
            write_json(&mut stream, 200, "OK", &snap);
        }
        ("POST", "/install") => match spawn_install(app.clone()) {
            Ok(snap) => write_json(&mut stream, 202, "Accepted", &snap),
            Err(snap) => write_json(&mut stream, 409, "Conflict", &snap),
        },
        _ => {
            write_json(&mut stream, 404, "Not Found", &serde_json::json!({"error": "未知更新控制接口"}));
        }
    }
}

pub fn start_control_server(app: tauri::AppHandle) -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| format!("无法监听本机更新控制端口：{e}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    app.state::<UpdaterBridge>().port.store(port, Ordering::SeqCst);
    thread::spawn(move || {
        for incoming in listener.incoming() {
            let Ok(stream) = incoming else { continue };
            let handle = app.clone();
            thread::spawn(move || handle_client(stream, &handle));
        }
    });
    Ok(port)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn constant_time_eq_compares_bytes_accurately() {
        assert!(constant_time_eq(b"secret-token-123", b"secret-token-123"));
        assert!(!constant_time_eq(b"secret-token-123", b"secret-token-124"));
        assert!(!constant_time_eq(b"short", b"longer"));
        assert!(constant_time_eq(b"", b""));
    }

    #[test]
    fn parse_http_request_extracts_method_path_and_case_insensitive_token() {
        let raw = b"POST /check?force=1 HTTP/1.1\r\nHost: 127.0.0.1\r\nx-lab-token: abc123 \r\n\r\n";
        let req = parse_http_request(Cursor::new(raw)).unwrap();
        assert_eq!(req.method, "POST");
        assert_eq!(req.path, "/check");
        assert_eq!(req.token.as_deref(), Some("abc123"));
    }

    #[test]
    fn parse_http_request_rejects_empty_and_oversized_headers() {
        assert!(parse_http_request(Cursor::new(b"")).is_err());
        let mut flood = b"GET /status HTTP/1.1\r\n".to_vec();
        for i in 0..=MAX_HEADER_LINES {
            flood.extend_from_slice(format!("X-H-{i}: v\r\n").as_bytes());
        }
        flood.extend_from_slice(b"\r\n");
        assert!(parse_http_request(Cursor::new(flood)).is_err());
    }

    #[test]
    fn initial_snapshot_reports_supported_idle_state() {
        let bridge = UpdaterBridge::new("1.9.0-beta.2");
        let snap = bridge.snapshot();
        assert!(snap.supported);
        assert_eq!(snap.phase, "idle");
        assert_eq!(snap.current_version, "1.9.0-beta.2");
        assert_eq!(bridge.port(), 0);
    }
}
