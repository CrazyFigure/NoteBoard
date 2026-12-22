//! 桌面一键更新。只从官方发布渠道下载与本机安装方式匹配的签名附件。

use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};

use base64::{engine::general_purpose::STANDARD, Engine};
use minisign_verify::{PublicKey, Signature};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tokio::sync::Notify;

use super::commands::{
    build_direct_http_client, build_update_http_client, download_installer_with_fallback,
    update_cache_dir,
};
use super::stable_version;
use crate::{
    dto::TransferState,
    release_channel::{ReleaseChannel, GITHUB_DOWNLOAD_BASE},
    session::{RestartWindowBounds, RestartWindowSnapshot, SessionWindow, UpdateRestartSession},
    state::AppState,
};

// 正式构建由发布工作流嵌入公钥；开发版和没有签名配置的发行版仅提供手动下载。
const PUBLIC_KEY: Option<&str> = option_env!("NOTEBOARD_UPDATE_PUBLIC_KEY");
const SIGNATURE_TIMEOUT: Duration = Duration::from_secs(40);
/// 等待所有窗口完成刷盘与状态上报的总超时上限。
const PREPARE_TIMEOUT: Duration = Duration::from_secs(15);

/// 进程级更新锁状态广播事件名。
pub const DESKTOP_UPDATE_STATE_EVENT: &str = "nb://desktop-update-state";
/// Rust 向各窗口定向下发的更新前准备请求事件名。
pub const UPDATE_PREPARE_REQUEST_EVENT: &str = "nb://update-prepare-request";
/// 更新准备中止/失败后广播解冻事件名。
pub const UPDATE_PREPARE_ABORTED_EVENT: &str = "nb://update-prepare-aborted";

/// 允许前端主动申请的更新阶段名。
const VALID_UPDATE_PHASES: &[&str] = &["components", "downloading", "preparing", "installing"];

/// 进程级桌面更新锁权威状态（通过 IPC 查询与广播同步给所有窗口）。
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "kebab-case")]
pub enum DesktopUpdateLockStatus {
    Idle,
    #[serde(rename_all = "camelCase")]
    Updating {
        owner_label: String,
        phase: String,
        version: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Restarting {
        owner_label: String,
        version: Option<String>,
    },
}

impl Default for DesktopUpdateLockStatus {
    fn default() -> Self {
        Self::Idle
    }
}

/// 广播给各窗口的更新准备请求载荷。
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdatePrepareRequest {
    prepare_id: String,
    owner_label: String,
}

/// 广播给各窗口的更新准备中止载荷。
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdatePrepareAborted {
    prepare_id: String,
}

/// 各窗口完成刷盘与校验后上报的结果。
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowUpdatePrepareReport {
    pub prepare_id: String,
    pub ok: bool,
    #[serde(default)]
    pub unsaved_names: Vec<String>,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub window: Option<SessionWindow>,
}

#[derive(Clone, Copy)]
enum PackageKind {
    #[cfg(windows)]
    Nsis,
    #[cfg(windows)]
    Portable,
    #[cfg(target_os = "macos")]
    App,
    #[cfg(target_os = "linux")]
    AppImage,
    #[cfg(target_os = "linux")]
    Deb,
}

impl PackageKind {
    /// 保留原有安装形态。AppImage 通过真正的外层文件路径更新；DEB 通过包管理器更新。
    fn running(app: &AppHandle) -> Option<Self> {
        #[cfg(windows)]
        {
            let _ = app;
            return Some(if crate::app_dirs::portable_data_root().is_some() {
                Self::Portable
            } else {
                Self::Nsis
            });
        }
        #[cfg(target_os = "macos")]
        {
            let _ = app;
            return mac_app_path().ok().map(|_| Self::App);
        }
        #[cfg(target_os = "linux")]
        {
            use tauri::utils::{config::BundleType, platform::bundle_type};
            match bundle_type() {
                Some(BundleType::AppImage) if app.env().appimage.is_some() => Some(Self::AppImage),
                Some(BundleType::Deb) => Some(Self::Deb),
                _ => None,
            }
        }
    }

    /// 文件名与发布工作流一致，并进入签名的可信注释，防止拿旧版本或其他发行格式冒充当前更新。
    fn filename(self, version: &str) -> Option<String> {
        let (windows, macos, linux) = match std::env::consts::ARCH {
            "x86_64" => ("x64", "x64", "amd64"),
            "aarch64" => ("arm64", "aarch64", "arm64"),
            _ => return None,
        };
        let _ = (windows, macos, linux);
        let name = match self {
            #[cfg(windows)]
            Self::Nsis => format!("NoteBoard_{version}_windows_{windows}-setup.exe"),
            #[cfg(windows)]
            Self::Portable => format!("NoteBoard_{version}_windows_{windows}_portable.exe"),
            #[cfg(target_os = "macos")]
            Self::App => format!("NoteBoard_{version}_{macos}.app.tar.gz"),
            #[cfg(target_os = "linux")]
            Self::AppImage => format!("NoteBoard_{version}_{linux}.AppImage"),
            #[cfg(target_os = "linux")]
            Self::Deb => format!("NoteBoard_{version}_{linux}.deb"),
        };
        Some(name)
    }
}

fn signing_key() -> Result<PublicKey, String> {
    let value = PUBLIC_KEY
        .filter(|key| !key.trim().is_empty())
        .ok_or("此构建未配置桌面更新签名")?;
    let decoded = decode_signed_text(value)?;
    PublicKey::decode(&decoded).map_err(|error| format!("更新公钥无效：{error}"))
}

fn decode_signed_text(value: &str) -> Result<String, String> {
    let bytes = STANDARD
        .decode(value.trim())
        .map_err(|error| error.to_string())?;
    String::from_utf8(bytes).map_err(|error| error.to_string())
}

/// 发布列表只在客户端能校验签名、且版本与安装方式匹配时显示一键更新。
pub(super) fn package_for_release(app: &AppHandle, tag: &str) -> Option<String> {
    let version = tag.strip_prefix('v')?;
    stable_version(version)?;
    signing_key().ok()?;
    if cfg!(debug_assertions) {
        return None;
    }
    PackageKind::running(app)?.filename(version)
}

struct PreparedUpdate {
    id: String,
    owner: String,
    version: String,
    kind: PackageKind,
    file: PathBuf,
    signature: Signature,
    // 临时目录随准备结果释放，下载失败或换版本时自动清理。
    _directory: tempfile::TempDir,
}

/// 执行阻塞校验与安装时的轻量副本，不跨锁持有 PreparedUpdate。
struct PreparedPackageMeta {
    id: String,
    version: String,
    kind: PackageKind,
    file: PathBuf,
    signature: Signature,
}

/// 进行中的多窗口准备协调会话。
struct PendingPrepareSession {
    prepare_id: String,
    owner_label: String,
    expected_windows: HashSet<String>,
    reports: HashMap<String, WindowUpdatePrepareReport>,
    owner_closed: bool,
    notify: Arc<Notify>,
}

impl PendingPrepareSession {
    /// 判断准备阶段是否已收到终止条件（失败、发起窗口销毁，或所有存活窗口均已回报）。
    fn is_finished(&self) -> bool {
        self.owner_closed
            || self.reports.values().any(|r| !r.ok)
            || self
                .expected_windows
                .iter()
                .all(|label| self.reports.contains_key(label))
    }
}

/// 进程级更新锁与协调状态机（同步短锁内执行，绝不跨 await 持有）。
#[derive(Default)]
struct DesktopUpdateCoordinator {
    status: DesktopUpdateLockStatus,
    prepared: Option<PreparedUpdate>,
    active_prepare: Option<PendingPrepareSession>,
    downloading: bool,
    applying: bool,
}

impl DesktopUpdateCoordinator {
    /// 申请或推进更新锁；Restarting 与他窗 Updating 一律拒绝。
    fn try_begin(
        &mut self,
        label: &str,
        phase: &str,
        version: Option<String>,
    ) -> Result<DesktopUpdateLockStatus, String> {
        if !VALID_UPDATE_PHASES.contains(&phase) {
            return Err(format!("无效的更新阶段：{phase}"));
        }
        match &self.status {
            DesktopUpdateLockStatus::Restarting { .. } => {
                return Err("应用正在重启以完成更新，请稍候".into());
            }
            DesktopUpdateLockStatus::Updating { owner_label, .. } if owner_label != label => {
                return Err("其他窗口正在执行更新，无法重复更新".into());
            }
            _ => {}
        }
        self.status = DesktopUpdateLockStatus::Updating {
            owner_label: label.to_string(),
            phase: phase.to_string(),
            version,
        };
        Ok(self.status.clone())
    }

    /// 释放本窗口持有的锁；Restarting、下载中或应用中不允许提前释放。
    fn release(&mut self, label: &str) -> Result<Option<DesktopUpdateLockStatus>, String> {
        match &self.status {
            DesktopUpdateLockStatus::Restarting { .. } => {
                return Err("应用正在重启以完成更新，无法释放更新锁".into());
            }
            DesktopUpdateLockStatus::Idle => return Ok(None),
            DesktopUpdateLockStatus::Updating { owner_label, .. } => {
                if owner_label != label {
                    return Err("仅发起更新的窗口可以释放更新锁".into());
                }
                if self.downloading || self.applying {
                    return Err("当前更新操作尚在执行中，无法释放更新锁".into());
                }
            }
        }
        self.status = DesktopUpdateLockStatus::Idle;
        Ok(Some(self.status.clone()))
    }

    /// 强制把状态回滚到 Idle（仅内部下载/准备/安装失败路径调用）。
    fn reset_to_idle(&mut self) -> DesktopUpdateLockStatus {
        self.downloading = false;
        self.applying = false;
        self.active_prepare = None;
        if !matches!(self.status, DesktopUpdateLockStatus::Restarting { .. }) {
            self.status = DesktopUpdateLockStatus::Idle;
        }
        self.status.clone()
    }

    /// 记录某个窗口的准备结果，并在达到终止条件时返回待唤醒通知器。
    fn record_prepare_report(
        &mut self,
        label: &str,
        report: WindowUpdatePrepareReport,
    ) -> Result<Option<Arc<Notify>>, String> {
        let Some(session) = self.active_prepare.as_mut() else {
            return Err("当前没有进行中的更新准备任务".into());
        };
        if session.prepare_id != report.prepare_id {
            return Err("更新准备任务已过期".into());
        }
        if !session.expected_windows.contains(label) {
            return Err("当前窗口不在本次更新准备范围内".into());
        }
        session.reports.insert(label.to_string(), report);
        Ok(session.is_finished().then(|| session.notify.clone()))
    }

    /// 处理窗口销毁：移除准备等待中的窗口，并清理组件阶段的孤儿锁。
    fn handle_window_destroyed(
        &mut self,
        label: &str,
    ) -> (Option<Arc<Notify>>, Option<DesktopUpdateLockStatus>) {
        let mut notify = None;
        if let Some(session) = self.active_prepare.as_mut() {
            let mut changed = session.expected_windows.remove(label);
            if session.owner_label == label {
                session.owner_closed = true;
                changed = true;
            }
            if changed && session.is_finished() {
                notify = Some(session.notify.clone());
            }
        }
        let released = match &self.status {
            DesktopUpdateLockStatus::Updating {
                owner_label, phase, ..
            } if owner_label == label && phase == "components" && !self.downloading && !self.applying => {
                self.status = DesktopUpdateLockStatus::Idle;
                Some(self.status.clone())
            }
            _ => None,
        };
        (notify, released)
    }
}

#[derive(Default)]
pub struct DesktopUpdateState {
    coord: Mutex<DesktopUpdateCoordinator>,
}

/// 在锁外广播当前更新锁状态给所有存活窗口。
fn emit_lock_status(app: &AppHandle, status: &DesktopUpdateLockStatus) {
    let _ = app.emit(DESKTOP_UPDATE_STATE_EVENT, status);
}

/// 在锁外广播更新准备中止事件，通知所有已冻结窗口恢复输入与快照追踪。
fn emit_prepare_aborted(app: &AppHandle, prepare_id: &str) {
    let _ = app.emit(
        UPDATE_PREPARE_ABORTED_EVENT,
        &UpdatePrepareAborted {
            prepare_id: prepare_id.to_string(),
        },
    );
}

/// 查询当前进程级桌面更新锁状态。
#[tauri::command]
pub fn get_desktop_update_status(state: tauri::State<'_, DesktopUpdateState>) -> DesktopUpdateLockStatus {
    state
        .coord
        .lock()
        .map(|coord| coord.status.clone())
        .unwrap_or_default()
}

/// 申请或推进当前窗口持有的桌面更新锁（用于组件更新批次与跨窗口互斥）。
#[tauri::command]
pub fn begin_desktop_update(
    app: AppHandle,
    window: WebviewWindow,
    state: tauri::State<'_, DesktopUpdateState>,
    phase: String,
    version: Option<String>,
) -> Result<DesktopUpdateLockStatus, String> {
    let next = {
        let mut coord = state.coord.lock().map_err(|e| e.to_string())?;
        coord.try_begin(window.label(), &phase, version)?
    };
    emit_lock_status(&app, &next);
    Ok(next)
}

/// 释放当前窗口持有的桌面更新锁。
#[tauri::command]
pub fn release_desktop_update(
    app: AppHandle,
    window: WebviewWindow,
    state: tauri::State<'_, DesktopUpdateState>,
) -> Result<(), String> {
    let next = {
        let mut coord = state.coord.lock().map_err(|e| e.to_string())?;
        coord.release(window.label())?
    };
    if let Some(status) = next {
        emit_lock_status(&app, &status);
    }
    Ok(())
}

/// 接收单个窗口对更新准备请求的回报。
#[tauri::command]
pub fn report_desktop_update_prepare(
    window: WebviewWindow,
    state: tauri::State<'_, DesktopUpdateState>,
    report: WindowUpdatePrepareReport,
) -> Result<(), String> {
    let notify = {
        let mut coord = state.coord.lock().map_err(|e| e.to_string())?;
        coord.record_prepare_report(window.label(), report)?
    };
    if let Some(notify) = notify {
        notify.notify_waiters();
    }
    Ok(())
}

/// 窗口销毁时通知更新协调器：避免准备等待挂起或组件更新锁永久滞留。
pub fn on_window_destroyed(app: &AppHandle, label: &str) {
    let Some(state) = app.try_state::<DesktopUpdateState>() else {
        return;
    };
    let (notify, released) = {
        let Ok(mut coord) = state.coord.lock() else {
            return;
        };
        coord.handle_window_destroyed(label)
    };
    if let Some(notify) = notify {
        notify.notify_waiters();
    }
    if let Some(status) = released {
        emit_lock_status(app, &status);
    }
}

/// 使用 Tauri 签名格式流式校验发布包与签名中绑定的文件名。
fn verify_package(
    path: &Path,
    name: &str,
    key: &PublicKey,
    signature: &Signature,
) -> Result<(), String> {
    let signed_name = format!("file:{name}");
    if !signature
        .trusted_comment()
        .split('\t')
        .any(|part| part == signed_name)
    {
        return Err("签名与当前版本的更新包文件名不符".into());
    }
    let verify = || -> Result<(), Box<dyn std::error::Error>> {
        let mut file = BufReader::new(fs::File::open(path)?);
        let mut verifier = key.verify_stream(signature)?;
        loop {
            let chunk = file.fill_buf()?;
            if chunk.is_empty() {
                break;
            }
            verifier.update(chunk);
            let length = chunk.len();
            file.consume(length);
        }
        verifier.finalize()?;
        Ok(())
    };
    verify().map_err(|error| format!("更新包签名校验失败：{error}"))
}

/// 签名体积固定为几百字节，限制响应大小并沿用系统代理、直连回退。
async fn download_signature(url: &str) -> Result<Signature, String> {
    let request = |client: reqwest::Client| async move {
        let mut response = client
            .get(url)
            .header(reqwest::header::USER_AGENT, "NoteBoard")
            .send()
            .await
            .map_err(|e| e.to_string())?
            .error_for_status()
            .map_err(|e| e.to_string())?;
        let mut encoded = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
            if encoded.len() + chunk.len() > 4096 {
                return Err("更新签名数据过大".to_string());
            }
            encoded.extend_from_slice(&chunk);
        }
        let decoded =
            decode_signed_text(std::str::from_utf8(&encoded).map_err(|e| e.to_string())?)?;
        Signature::decode(&decoded).map_err(|e| e.to_string())
    };
    match request(build_update_http_client(SIGNATURE_TIMEOUT)?).await {
        Ok(signature) => Ok(signature),
        Err(_) => request(build_direct_http_client(SIGNATURE_TIMEOUT)?).await,
    }
    .map_err(|error| format!("无法获取更新签名：{error}"))
}

/// 下载并校验。由 Rust 拼装官方附件地址，IPC 不接收任意 URL 或本地路径。
#[tauri::command]
pub async fn stage_desktop_update(
    app: AppHandle,
    window: WebviewWindow,
    version: String,
    channel: String,
) -> Result<String, String> {
    let current = stable_version(env!("CARGO_PKG_VERSION")).ok_or("当前版本号无效")?;
    if !stable_version(&version).is_some_and(|next| next > current) {
        return Err("更新版本必须高于当前版本".into());
    }
    let tag = format!("v{version}");
    let name = package_for_release(&app, &tag).ok_or("当前安装方式暂不可一键更新")?;
    let kind = PackageKind::running(&app).ok_or("无法识别当前安装方式")?;
    let owner_label = window.label().to_string();

    // 抢占更新锁并检查是否可复用已校验的同版本更新包。
    let (reused_id, lock_status) = {
        let state = app.state::<DesktopUpdateState>();
        let mut coord = state.coord.lock().map_err(|e| e.to_string())?;
        if coord.downloading || coord.applying {
            return Err("已有更新任务正在执行".into());
        }
        let status = coord.try_begin(&owner_label, "downloading", Some(version.clone()))?;
        if let Some(prepared) = coord
            .prepared
            .as_mut()
            .filter(|item| item.file.ends_with(&name))
        {
            // 用户修复未保存文档或换到另一窗口重试时，直接复用已校验的包并转移持锁者。
            prepared.owner = owner_label.clone();
            (Some(prepared.id.clone()), status)
        } else {
            coord.downloading = true;
            (None, status)
        }
    };
    emit_lock_status(&app, &lock_status);
    if let Some(id) = reused_id {
        return Ok(id);
    }

    let download_result = async {
        let cache = update_cache_dir();
        fs::create_dir_all(&cache).map_err(|e| e.to_string())?;
        let directory = tempfile::tempdir_in(cache).map_err(|e| e.to_string())?;
        let file = directory.path().join(&name);
        let url = ReleaseChannel::from_setting(&channel)
            .rewrite_download_url(&format!("{GITHUB_DOWNLOAD_BASE}{tag}/{name}"));
        let signature = download_signature(&format!("{url}.sig")).await?;
        download_installer_with_fallback(&app, &url, &file, None).await?;
        let verify_name = name.clone();
        let (signature, file) = tauri::async_runtime::spawn_blocking(move || {
            verify_package(&file, &verify_name, &signing_key()?, &signature)?;
            Ok::<_, String>((signature, file))
        })
        .await
        .map_err(|e| e.to_string())??;
        Ok::<_, String>((directory, file, signature))
    }
    .await;

    let (directory, file, signature) = match download_result {
        Ok(result) => result,
        Err(error) => {
            let idle = {
                let state = app.state::<DesktopUpdateState>();
                let mut coord = state.coord.lock().map_err(|e| e.to_string())?;
                coord.reset_to_idle()
            };
            emit_lock_status(&app, &idle);
            return Err(error);
        }
    };

    // 下载期间若发起窗口已被销毁，立即释放更新锁并返回错误，避免孤儿锁阻塞其他窗口。
    if app.get_webview_window(&owner_label).is_none() {
        let idle = {
            let state = app.state::<DesktopUpdateState>();
            let mut coord = state.coord.lock().map_err(|e| e.to_string())?;
            coord.reset_to_idle()
        };
        emit_lock_status(&app, &idle);
        return Err("发起更新的窗口已关闭".into());
    }

    let id = uuid::Uuid::new_v4().to_string();
    {
        let state = app.state::<DesktopUpdateState>();
        let mut coord = state.coord.lock().map_err(|e| e.to_string())?;
        coord.downloading = false;
        coord.prepared = Some(PreparedUpdate {
            id: id.clone(),
            owner: owner_label,
            version,
            kind,
            file,
            signature,
            _directory: directory,
        });
    }
    Ok(id)
}

/// 组装未保存文档提示文案，区分是否全部集中在其他窗口。
fn format_unsaved_error(owner_label: &str, unsaved_by_window: &[(String, Vec<String>)]) -> String {
    let mut names = Vec::new();
    let mut only_others = true;
    for (label, items) in unsaved_by_window {
        if label == owner_label {
            only_others = false;
        }
        names.extend(items.iter().cloned());
    }
    let preview: Vec<String> = names.into_iter().take(3).collect();
    let detail = if preview.is_empty() {
        String::new()
    } else {
        format!("（{}）", preview.join("、"))
    };
    if only_others {
        format!("请先保存其他窗口中未保存的文档{detail}，再重试更新")
    } else {
        format!("请先保存未保存的文档{detail}，再重试更新")
    }
}

/// 读取桌面窗口的物理像素几何信息（跳过最小化或离屏异常坐标）。
fn capture_window_bounds(win: &WebviewWindow) -> Option<RestartWindowBounds> {
    if win.is_minimized().unwrap_or(false) {
        return None;
    }
    let maximized = win.is_maximized().unwrap_or(false);
    let size = win.inner_size().ok()?;
    let pos = win.outer_position().ok()?;
    if size.width < 360 || size.height < 240 || pos.x <= -10_000 || pos.y <= -10_000 {
        return None;
    }
    Some(RestartWindowBounds {
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
        maximized,
    })
}

/// 失败回滚统一出口：按需广播解冻，重置锁为 Idle（保留已校验更新包供重试）。
fn rollback_apply(app: &AppHandle, prepare_id: Option<&str>) {
    if let Some(pid) = prepare_id {
        emit_prepare_aborted(app, pid);
    }
    let idle = {
        let state = app.state::<DesktopUpdateState>();
        let Ok(mut coord) = state.coord.lock() else {
            return;
        };
        coord.reset_to_idle()
    };
    emit_lock_status(app, &idle);
}

/// 协调所有存活窗口完成刷盘与快照上报，校验通过后写入重启快照、执行安装并统一关闭全部窗口。
#[tauri::command]
pub async fn apply_desktop_update(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
) -> Result<(), String> {
    let owner_label = window.label().to_string();

    // 1. 校验持锁归属与已准备包元信息，锁定 applying 标记防止并发重复调用。
    let meta = {
        let state = app.state::<DesktopUpdateState>();
        let mut coord = state.coord.lock().map_err(|e| e.to_string())?;
        if matches!(coord.status, DesktopUpdateLockStatus::Restarting { .. }) {
            return Err("应用正在重启以完成更新，请稍候".into());
        }
        if matches!(
            &coord.status,
            DesktopUpdateLockStatus::Updating { owner_label: holder, .. } if holder != &owner_label
        ) {
            return Err("其他窗口正在执行更新，无法重复更新".into());
        }
        if coord.downloading || coord.applying {
            return Err("已有更新任务正在执行".into());
        }
        let meta = {
            let update = coord
                .prepared
                .as_ref()
                .filter(|item| item.id == id && item.owner == owner_label)
                .ok_or("请重新准备当前窗口的更新包")?;
            PreparedPackageMeta {
                id: update.id.clone(),
                version: update.version.clone(),
                kind: update.kind,
                file: update.file.clone(),
                signature: update.signature.clone(),
            }
        };
        coord.applying = true;
        meta
    };

    // 2. 安装前再次校验签名；缓存损坏时丢弃以便下次重新下载。
    let verify_file = meta.file.clone();
    let verify_sig = meta.signature.clone();
    let verify_result = tauri::async_runtime::spawn_blocking(move || {
        let name = verify_file
            .file_name()
            .and_then(|value| value.to_str())
            .ok_or("更新包文件名无效")?;
        verify_package(&verify_file, name, &signing_key()?, &verify_sig)
    })
    .await
    .map_err(|e| e.to_string())?;
    if let Err(error) = verify_result {
        let idle = {
            let state = app.state::<DesktopUpdateState>();
            let mut coord = state.coord.lock().map_err(|e| e.to_string())?;
            coord.prepared = None;
            coord.reset_to_idle()
        };
        emit_lock_status(&app, &idle);
        return Err(error);
    }

    // 3. 推进到 preparing 阶段并检查所有存活窗口与迁移状态。
    let preparing_status = {
        let state = app.state::<DesktopUpdateState>();
        let mut coord = state.coord.lock().map_err(|e| e.to_string())?;
        coord.try_begin(&owner_label, "preparing", Some(meta.version.clone()))?
    };
    emit_lock_status(&app, &preparing_status);

    let (ordered_windows, last_active_label) = {
        let app_state = app.state::<Mutex<AppState>>();
        let s = app_state.lock().map_err(|e| e.to_string())?;
        if s.transfers
            .values()
            .any(|t| matches!(t.state, TransferState::Preparing | TransferState::TargetPrepared))
        {
            drop(s);
            rollback_apply(&app, None);
            return Err("标签正在移动，请完成后再重试更新".into());
        }
        let mut windows: Vec<(u32, String, bool)> = s
            .windows
            .values()
            .filter(|w| !s.is_closing(&w.label))
            .map(|w| (w.seq, w.label.clone(), w.is_ready))
            .collect();
        if windows.iter().any(|(_, _, is_ready)| !*is_ready) {
            drop(s);
            rollback_apply(&app, None);
            return Err("有窗口正在初始化，请稍后重试更新".into());
        }
        windows.sort_by_key(|(seq, label, _)| (*seq, label.clone()));
        let last_active = s.last_active_window().cloned();
        (windows.into_iter().map(|(_, label, _)| label).collect::<Vec<_>>(), last_active)
    };

    if ordered_windows.is_empty() {
        rollback_apply(&app, None);
        return Err("未找到可准备更新的活动窗口".into());
    }

    // 4. 创建跨窗口准备会话并向所有存活窗口定向发送准备请求。
    let prepare_id = uuid::Uuid::new_v4().to_string();
    let notify = Arc::new(Notify::new());
    {
        let state = app.state::<DesktopUpdateState>();
        let mut coord = state.coord.lock().map_err(|e| e.to_string())?;
        coord.active_prepare = Some(PendingPrepareSession {
            prepare_id: prepare_id.clone(),
            owner_label: owner_label.clone(),
            expected_windows: ordered_windows.iter().cloned().collect(),
            reports: HashMap::new(),
            owner_closed: false,
            notify: notify.clone(),
        });
    }
    for label in &ordered_windows {
        let _ = app.emit_to(
            label.as_str(),
            UPDATE_PREPARE_REQUEST_EVENT,
            &UpdatePrepareRequest {
                prepare_id: prepare_id.clone(),
                owner_label: owner_label.clone(),
            },
        );
    }

    // 5. 异步等待全部窗口回报（带总超时保护，防止某个窗口异常挂死）。
    let deadline = tokio::time::Instant::now() + PREPARE_TIMEOUT;
    let timed_out = loop {
        // 必须先注册 notified 再检查条件，防止检查后、await 前丢失唤醒信号。
        let notified = notify.notified();
        tokio::pin!(notified);
        let finished = {
            let state = app.state::<DesktopUpdateState>();
            let coord = state.coord.lock().map_err(|e| e.to_string())?;
            coord
                .active_prepare
                .as_ref()
                .is_none_or(PendingPrepareSession::is_finished)
        };
        if finished {
            break false;
        }
        if tokio::time::timeout_at(deadline, notified).await.is_err() {
            break true;
        }
    };

    let (reports, expected_windows, owner_closed) = {
        let state = app.state::<DesktopUpdateState>();
        let mut coord = state.coord.lock().map_err(|e| e.to_string())?;
        let Some(session) = coord.active_prepare.take() else {
            rollback_apply(&app, Some(&prepare_id));
            return Err("更新准备会话已中断，请重试".into());
        };
        (session.reports, session.expected_windows, session.owner_closed)
    };

    if owner_closed {
        rollback_apply(&app, Some(&prepare_id));
        return Err("发起更新的窗口已关闭".into());
    }
    if timed_out {
        rollback_apply(&app, Some(&prepare_id));
        return Err("等待其他窗口保存状态超时，请重试更新".into());
    }

    let mut unsaved_by_window: Vec<(String, Vec<String>)> = Vec::new();
    let mut first_error: Option<String> = None;
    for label in &ordered_windows {
        if !expected_windows.contains(label) {
            continue;
        }
        if let Some(report) = reports.get(label) {
            if !report.ok {
                if !report.unsaved_names.is_empty() {
                    unsaved_by_window.push((label.clone(), report.unsaved_names.clone()));
                } else if first_error.is_none() {
                    first_error = report.error.clone();
                }
            }
        }
    }
    if !unsaved_by_window.is_empty() {
        rollback_apply(&app, Some(&prepare_id));
        return Err(format_unsaved_error(&owner_label, &unsaved_by_window));
    }
    if let Some(err) = first_error {
        rollback_apply(&app, Some(&prepare_id));
        return Err(err);
    }

    // 6. 最终一致性复核：确认无脏文档、无在途迁移，且准备期间未新增窗口。
    {
        let app_state = app.state::<Mutex<AppState>>();
        let s = app_state.lock().map_err(|e| e.to_string())?;
        if s.documents.values().any(|doc| doc.is_dirty) {
            drop(s);
            rollback_apply(&app, Some(&prepare_id));
            return Err("请先保存未保存的文档，再重试更新".into());
        }
        if s.transfers
            .values()
            .any(|t| matches!(t.state, TransferState::Preparing | TransferState::TargetPrepared))
        {
            drop(s);
            rollback_apply(&app, Some(&prepare_id));
            return Err("标签正在移动，请完成后再重试更新".into());
        }
        let current_live: HashSet<String> = s
            .windows
            .keys()
            .filter(|label| !s.is_closing(label))
            .cloned()
            .collect();
        if current_live != expected_windows {
            drop(s);
            rollback_apply(&app, Some(&prepare_id));
            return Err("窗口状态在准备期间发生变化，请重试更新".into());
        }
    }

    // 7. 汇总所有窗口快照与物理几何信息，原子写入一次性重启快照。
    let surviving_labels: Vec<String> = ordered_windows
        .into_iter()
        .filter(|label| expected_windows.contains(label))
        .collect();
    let focus_label = last_active_label
        .filter(|label| surviving_labels.contains(label))
        .or_else(|| surviving_labels.iter().find(|label| *label == &owner_label).cloned())
        .or_else(|| surviving_labels.first().cloned());

    let mut restart_windows = Vec::with_capacity(surviving_labels.len());
    for label in &surviving_labels {
        let Some(report) = reports.get(label) else {
            continue;
        };
        let Some(win_snapshot) = report.window.clone() else {
            continue;
        };
        let bounds = app
            .get_webview_window(label.as_str())
            .and_then(|win| capture_window_bounds(&win));
        restart_windows.push(RestartWindowSnapshot {
            window: win_snapshot,
            bounds,
            should_focus: focus_label.as_deref() == Some(label.as_str()),
        });
    }
    let restart_session = UpdateRestartSession {
        schema_version: 1,
        saved_at: crate::window::manager::now_ms(),
        windows: restart_windows,
    };
    if let Err(error) = crate::session::save_update_restart_session(&restart_session) {
        rollback_apply(&app, Some(&prepare_id));
        return Err(format!("无法保存多窗口重启快照：{error}"));
    }

    // 8. 推进至 installing 阶段并执行平台安装。
    let installing_status = {
        let state = app.state::<DesktopUpdateState>();
        let mut coord = state.coord.lock().map_err(|e| e.to_string())?;
        coord.try_begin(&owner_label, "installing", Some(meta.version.clone()))?
    };
    emit_lock_status(&app, &installing_status);

    let install_app = app.clone();
    let install_version = meta.version.clone();
    let install_result =
        tauri::async_runtime::spawn_blocking(move || install(&install_app, &meta))
            .await
            .map_err(|e| e.to_string())?;
    if let Err(error) = install_result {
        let _ = crate::session::clear_update_restart_session();
        rollback_apply(&app, Some(&prepare_id));
        return Err(format!("无法安装更新：{error}"));
    }

    // 9. 安装器/替换助手已启动，不可逆进入 Restarting，统一关闭所有窗口并退出/重启。
    let restarting_status = {
        let state = app.state::<DesktopUpdateState>();
        let mut coord = state.coord.lock().map_err(|e| e.to_string())?;
        coord.prepared = None;
        coord.applying = false;
        coord.status = DesktopUpdateLockStatus::Restarting {
            owner_label,
            version: Some(install_version),
        };
        coord.status.clone()
    };
    emit_lock_status(&app, &restarting_status);

    let all_windows: Vec<(String, WebviewWindow)> = app.webview_windows().into_iter().collect();
    {
        let app_state = app.state::<Mutex<AppState>>();
        let mut s = app_state.lock().map_err(|e| e.to_string())?;
        for (label, _) in &all_windows {
            s.mark_closing(label);
        }
    }
    for (_, win) in &all_windows {
        crate::window::commands::hide_and_close(win);
    }
    let _ = crate::perf::flush_to_disk("desktop-update-restart");
    // Windows 的安装器或更新助手负责在旧进程退出后启动；Unix 保留 Tauri 的退出清理流程。
    #[cfg(windows)]
    app.exit(0);
    #[cfg(not(windows))]
    app.request_restart();
    Ok(())
}

#[cfg(windows)]
fn install(_: &AppHandle, update: &PreparedPackageMeta) -> std::io::Result<()> {
    use std::{io, os::windows::process::CommandExt, process::Command};

    match update.kind {
        PackageKind::Nsis => {
            // 安装器在应用退出后仍要读取自身文件；新版启动时按版本清理缓存。
            let name = update
                .file
                .file_name()
                .unwrap_or_default()
                .to_string_lossy();
            let installer = update_cache_dir().join(format!("{}_{name}", update.id));
            fs::copy(&update.file, &installer)?;
            let parent = format!("/NB_PID={}", std::process::id());
            if let Err(error) = Command::new(&installer)
                .args(["/P", "/UPDATE", "/R", &parent])
                .spawn()
            {
                let _ = fs::remove_file(installer);
                return Err(error);
            }
        }
        PackageKind::Portable => {
            // 同卷暂存使替换为原子操作，保留任意 EXE 文件名及同目录下的用户数据。
            let exe = std::env::current_exe()?;
            let parent = exe
                .parent()
                .ok_or_else(|| io::Error::other("无法定位免安装版目录"))?;
            let workspace = tempfile::Builder::new()
                .prefix(".noteboard-update-")
                .tempdir_in(parent)?;
            let source = workspace.path().join("new.exe");
            let script = workspace.path().join("apply.ps1");
            fs::copy(&update.file, &source)?;
            // Windows PowerShell 5.1 需要 BOM 才能读取 UTF-8 中文错误文案。
            fs::write(
                &script,
                concat!("\u{feff}", include_str!("replace-portable.ps1")),
            )?;
            let powershell = std::env::var_os("SystemRoot")
                .map(PathBuf::from)
                .ok_or_else(|| io::Error::other("无法定位 Windows PowerShell"))?
                .join("System32/WindowsPowerShell/v1.0/powershell.exe");
            // 参数单独传递，路径中的空格和引号不进入脚本命令。
            Command::new(powershell)
                .args([
                    "-NoProfile",
                    "-NonInteractive",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-File",
                ])
                .arg(script)
                .arg(std::process::id().to_string())
                .arg(exe)
                .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
                .spawn()?;
            let _ = workspace.keep();
        }
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn install(app: &AppHandle, update: &PreparedPackageMeta) -> std::io::Result<()> {
    use std::{io, process::Command};

    match update.kind {
        PackageKind::AppImage => {
            // 先写入同目录临时文件再原子替换，写盘失败时保留可用旧版。
            let target = tauri::process::current_binary(&app.env())?.canonicalize()?;
            let parent = target
                .parent()
                .ok_or_else(|| io::Error::other("无法定位 AppImage 目录"))?;
            let mut staged = tempfile::NamedTempFile::new_in(parent)?;
            io::copy(&mut fs::File::open(&update.file)?, &mut staged)?;
            staged
                .as_file()
                .set_permissions(fs::metadata(&target)?.permissions())?;
            staged.as_file().sync_all()?;
            staged.persist(target)?;
        }
        PackageKind::Deb => {
            // 仅由系统 polkit 请求管理员授权；取消或安装失败时继续运行旧实例。
            let status = Command::new("/usr/bin/pkexec")
                .args(["/usr/bin/dpkg", "--install"])
                .arg(&update.file)
                .status()?;
            if !status.success() {
                return Err(io::Error::other(
                    "DEB 安装未完成，请检查系统授权或使用包管理器安装",
                ));
            }
        }
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn mac_app_path() -> std::io::Result<PathBuf> {
    let binary = std::env::current_exe()?;
    binary
        .ancestors()
        .nth(3)
        .filter(|path| path.extension().is_some_and(|ext| ext == "app"))
        .map(Path::to_path_buf)
        .ok_or_else(|| std::io::Error::other("无法定位 NoteBoard.app"))
}

#[cfg(target_os = "macos")]
fn install(_: &AppHandle, update: &PreparedPackageMeta) -> std::io::Result<()> {
    use std::{ffi::CString, io, os::unix::ffi::OsStrExt, process::Command};

    let target = mac_app_path()?;
    let parent = target
        .parent()
        .ok_or_else(|| io::Error::other("无法定位应用目录"))?;
    let directory = tempfile::tempdir_in(parent)?;
    // 只解包已经校验签名的正式应用；同卷交换保留旧版，避免解包失败破坏正在用的应用。
    let status = Command::new("/usr/bin/tar")
        .arg("-xzf")
        .arg(&update.file)
        .arg("-C")
        .arg(directory.path())
        .status()?;
    let staged = directory.path().join("NoteBoard.app");
    if !status.success() || !staged.join("Contents/Info.plist").is_file() {
        return Err(io::Error::other("更新包缺少可用的 NoteBoard.app"));
    }
    let source = CString::new(staged.as_os_str().as_bytes())?;
    let destination = CString::new(target.as_os_str().as_bytes())?;
    // SAFETY: 两个路径均为有效 C 字符串，且在调用期间存活。
    if unsafe { libc::renamex_np(source.as_ptr(), destination.as_ptr(), libc::RENAME_SWAP) } != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stable_versions_exclude_path_and_prerelease() {
        assert_eq!(stable_version("1.2.3"), Some([1, 2, 3]));
        for value in [
            "1.2.3/../test",
            "1.2.3-beta",
            "v1.2.3",
            "1.02.3",
            "1.2.3.4",
            "1.2",
        ] {
            assert_eq!(stable_version(value), None, "{value}");
        }
    }

    #[test]
    fn verifies_tauri_signature_and_rejects_tampering_and_relabeling() {
        // 由 Tauri CLI 签名的公开测试样本。私钥未保存；只用于验证正式工具的签名格式。
        let public_key = PublicKey::decode(
            &decode_signed_text(concat!(
                "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDYyODU2ODRENDQ2QzgyNUMK",
                "UldSY2dteEVUV2lGWW5mam9nd0Qva3B5cWRjQ1loY1ZnMUJkdDRhZHZqdzVZNlpLblFKTW1FNDMK",
            ))
            .unwrap(),
        )
        .unwrap();
        let signature = Signature::decode(&decode_signed_text(concat!(
            "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVSY2dteEVUV2lGWWk3U2RzNUprb0Yvd05HTG5H",
            "ZHZhbTBpd2R0VnJIVy9sY0ZkTXViUnZVejVLcHp3SU92ZjBZejNvOFZJTlBJRGVNTmJZQld6T2hvSkFhRCtlWW9mVlFjPQp0cnVzdGVkIGNvbW1l",
            "bnQ6IHRpbWVzdGFtcDoxNzk1MDc2MDQ0CWZpbGU6Tm90ZUJvYXJkXzEuMi4zX3dpbmRvd3NfeDY0LXNldHVwLmV4ZQpDNitYWHJ2cmd4aEdGNVp0",
            "OW50eHhITW1oTUV6QWV5bi9wTGFuUUkxUEg5bFNLNGJOaUZ2UFZPMUN6anAxdEpkdDhVMmJEMGY2VThDWS9CMjJQTmpDdz09Cg==",
        )).unwrap()).unwrap();
        let file = tempfile::NamedTempFile::new().unwrap();
        let name = "NoteBoard_1.2.3_windows_x64-setup.exe";
        fs::write(file.path(), b"NoteBoard fixture").unwrap();
        verify_package(file.path(), name, &public_key, &signature).unwrap();
        assert!(verify_package(
            file.path(),
            "NoteBoard_1.2.4_windows_x64-setup.exe",
            &public_key,
            &signature
        )
        .is_err());
        fs::write(file.path(), b"modified fixture").unwrap();
        assert!(verify_package(file.path(), name, &public_key, &signature).is_err());
    }

    /// 进程级更新锁应阻止他窗重复更新，并允许持锁窗口推进阶段与在非重启态释放。
    #[test]
    fn desktop_update_lock_enforces_mutual_exclusion_and_restarting_is_irreversible() {
        let mut coord = DesktopUpdateCoordinator::default();
        let locked = coord.try_begin("nb-main", "downloading", Some("1.0.0".into())).unwrap();
        assert_eq!(
            locked,
            DesktopUpdateLockStatus::Updating {
                owner_label: "nb-main".into(),
                phase: "downloading".into(),
                version: Some("1.0.0".into()),
            }
        );

        // 其他窗口必须被拒绝
        assert!(coord.try_begin("nb-1", "components", None).is_err());
        assert!(coord.release("nb-1").is_err());

        // 持锁窗口可推进阶段并释放
        assert!(coord.try_begin("nb-main", "preparing", Some("1.0.0".into())).is_ok());
        assert!(coord.release("nb-main").unwrap().is_some());
        assert_eq!(coord.status, DesktopUpdateLockStatus::Idle);

        // 进入 Restarting 后任何窗口都不可再申请或释放
        coord.status = DesktopUpdateLockStatus::Restarting {
            owner_label: "nb-main".into(),
            version: Some("1.0.0".into()),
        };
        assert!(coord.try_begin("nb-main", "downloading", Some("1.0.1".into())).is_err());
        assert!(coord.try_begin("nb-1", "components", None).is_err());
        assert!(coord.release("nb-main").is_err());
    }

    /// 多窗口准备协调：全部窗口回报 ok 才完成；任一失败或窗口销毁会立即唤醒结束。
    #[test]
    fn multi_window_prepare_tracks_all_reports_and_window_destruction() {
        let mut coord = DesktopUpdateCoordinator::default();
        let notify = Arc::new(Notify::new());
        coord.active_prepare = Some(PendingPrepareSession {
            prepare_id: "p-1".into(),
            owner_label: "nb-main".into(),
            expected_windows: ["nb-main", "nb-1"].into_iter().map(String::from).collect(),
            reports: HashMap::new(),
            owner_closed: false,
            notify: notify.clone(),
        });

        let first = coord
            .record_prepare_report(
                "nb-main",
                WindowUpdatePrepareReport {
                    prepare_id: "p-1".into(),
                    ok: true,
                    unsaved_names: vec![],
                    error: None,
                    window: None,
                },
            )
            .unwrap();
        assert!(first.is_none());

        // 第二个窗口回报未保存文档时应立即唤醒
        let second = coord
            .record_prepare_report(
                "nb-1",
                WindowUpdatePrepareReport {
                    prepare_id: "p-1".into(),
                    ok: false,
                    unsaved_names: vec!["a.md".into()],
                    error: None,
                    window: None,
                },
            )
            .unwrap();
        assert!(second.is_some());

        // 窗口销毁时移除等待项，并在组件阶段释放孤儿锁
        coord.status = DesktopUpdateLockStatus::Updating {
            owner_label: "nb-1".into(),
            phase: "components".into(),
            version: None,
        };
        coord.active_prepare = Some(PendingPrepareSession {
            prepare_id: "p-2".into(),
            owner_label: "nb-main".into(),
            expected_windows: ["nb-main", "nb-1"].into_iter().map(String::from).collect(),
            reports: HashMap::new(),
            owner_closed: false,
            notify,
        });
        let _ = coord
            .record_prepare_report(
                "nb-main",
                WindowUpdatePrepareReport {
                    prepare_id: "p-2".into(),
                    ok: true,
                    unsaved_names: vec![],
                    error: None,
                    window: None,
                },
            )
            .unwrap();
        let (wake, released) = coord.handle_window_destroyed("nb-1");
        assert!(wake.is_some());
        assert_eq!(released, Some(DesktopUpdateLockStatus::Idle));

        // 区分未保存文档文案是否全在其他窗口
        assert_eq!(
            format_unsaved_error("nb-main", &[("nb-1".into(), vec!["b.md".into()])]),
            "请先保存其他窗口中未保存的文档（b.md），再重试更新"
        );
        assert_eq!(
            format_unsaved_error("nb-main", &[("nb-main".into(), vec!["a.md".into()])]),
            "请先保存未保存的文档（a.md），再重试更新"
        );
    }
}
