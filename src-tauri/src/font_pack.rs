//! NoteBoard 应用内字体资源包：固定来源下载、完整性校验、原子安装与状态查询。
//!
//! 🔴 S06 字体服务改造（docs/启动性能与低内存根治计划.md §F）：
//!   1. 完整性验证（逐文件 SHA-256，约 35 MiB）移入受控 spawn_blocking，
//!      不再阻塞调用线程；每进程同版本最多一个并发验证任务。
//!   2. 验证结果按进程缓存；同进程复用前核对版本与文件身份（size+mtime），
//!      观测到变化即重验；跨进程启动不复用"已验证"结论。
//!   3. 安装/导入/删除/显式修复使 generation 递增，旧任务的迟到结果不得发布。
//!   4. get_font_pack_status 在验证未完成时返回 verifying + 空 faces，
//!      验证完成后经 noteboard-font-pack-changed 广播最终状态。

use std::{
    fs,
    io::{ErrorKind, Read, Write},
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant, SystemTime},
};

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter};
use uuid::Uuid;
use zip::ZipArchive;

use crate::{
    dto::{FontPackFace, FontPackStatus},
    settings::model::app_data_dir,
    updater::commands::{build_direct_http_client, build_update_http_client},
    updater::stable_version,
};

const FONT_PACK_ID: &str = "core";
const FONT_PACK_VERSION: &str = "1.0.0";
const FONT_PACK_RELEASE_TAG: &str = "fonts-v1.0.0";
const FONT_PACK_ASSET_NAME: &str = "NoteBoard-fontpack-core-v1.0.0.zip";
const FONT_PACK_DOWNLOAD_URL: &str = "https://github.com/CrazyFigure/NoteBoard/releases/download/fonts-v1.0.0/NoteBoard-fontpack-core-v1.0.0.zip";
// GitHub 工作流使用 Deflate ZIP；下载时优先采用实际 Content-Length，此值只用于下载前的界面说明。
const FONT_PACK_DOWNLOAD_ESTIMATE_BYTES: u64 = 19 * 1024 * 1024;
const FONT_PACK_INSTALLED_BYTES: u64 = 36_441_444;
// 压缩包只应包含约 35 MiB 原始字体及少量文本，限制压缩体积可阻止错误资产无限写盘。
const FONT_PACK_ARCHIVE_MAX_BYTES: u64 = 30 * 1024 * 1024;
const FONT_PACK_DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(600);
const FONT_PACK_PROGRESS_EVENT: &str = "noteboard-font-pack-download-progress";
const FONT_PACK_CHANGED_EVENT: &str = "noteboard-font-pack-changed";
const FONT_PACK_PROGRESS_THROTTLE: Duration = Duration::from_millis(100);

#[derive(Clone, Copy)]
struct FontFileSpec {
    name: &'static str,
    size: u64,
    sha256: &'static str,
}

// 文件清单固定在应用版本内：即使 GitHub 资产被替换，也必须逐文件大小与哈希完全一致。
const FONT_FILES: &[FontFileSpec] = &[
    FontFileSpec {
        name: "JetBrainsMono-Bold.woff2",
        size: 94_588,
        sha256: "c503cc5ec5f8b2c7666b7ecda1adf44bd45f2e6579b2eba0fc292150416588a2",
    },
    FontFileSpec {
        name: "JetBrainsMono-BoldItalic.woff2",
        size: 98_152,
        sha256: "3a013466c0eee979fb9d42c2d7a8887cd3645dc8b897cfc5b71781cf982efc5a",
    },
    FontFileSpec {
        name: "JetBrainsMono-Italic.woff2",
        size: 95_864,
        sha256: "cb6a1b246318ed3885d7dffa14a2609297fe80e9b8e500bea33b52fa312a36a4",
    },
    FontFileSpec {
        name: "JetBrainsMono-Regular.woff2",
        size: 92_164,
        sha256: "a9cb1cd82332b23a47e3a1239d25d13c86d16c4220695e34b243effa999f45f2",
    },
    FontFileSpec {
        name: "MapleMonoNormal-NF-CN-Bold.ttf",
        size: 17_957_868,
        sha256: "ab69a5e2abc5de7c031d2409f674e7a5957ae88f50c5d4ecb07c8e84f79ece07",
    },
    FontFileSpec {
        name: "MapleMonoNormal-NF-CN-Regular.ttf",
        size: 18_102_808,
        sha256: "0a02d131cf514418c560b516fe53094a1b2ac94a54771cd817b44d61a924ed9b",
    },
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FontPackDownloadProgressEvent {
    downloaded_bytes: u64,
    total_bytes: Option<u64>,
    percent: Option<u32>,
}

/// 后端只暴露稳定错误码，用户可见中文由前端统一生成。
pub(crate) fn font_pack_error(code: &str, detail: impl AsRef<str>) -> String {
    let detail = detail.as_ref();
    if detail.is_empty() {
        format!("font_pack_error:{code}")
    } else {
        format!("font_pack_error:{code}:{detail}")
    }
}

/// Windows 安装发布版把可重新下载的大体积资源放入 LOCALAPPDATA，普通卸载和覆盖升级均可保留；
/// 免安装版的字体与插件必须随 data 目录携带，禁止与安装版共享资源状态。
/// 开发版继续使用 NoteBoard 配置目录，避免调试构建误用已安装应用的正式字体缓存。
pub(crate) fn font_packs_root_dir() -> PathBuf {
    if let Some(root) = crate::app_dirs::portable_data_root() {
        return root.join("font-packs");
    }
    if !cfg!(debug_assertions) && cfg!(windows) {
        if let Ok(local_appdata) = std::env::var("LOCALAPPDATA") {
            let trimmed = local_appdata.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed)
                    .join("com.crazyfigure.noteboard")
                    .join("font-packs");
            }
        }
    }
    app_data_dir().join("font-packs")
}

fn pack_version_dir(root: &Path) -> PathBuf {
    root.join(FONT_PACK_ID).join(FONT_PACK_VERSION)
}

/// 枚举正式安装完成的旧版本。安装记录只用于识别版本，不作为加载字体的信任依据。
fn older_installed_packs(
    pack_root: &Path,
    pack_id: &str,
    target_version: &str,
) -> Vec<([u64; 3], String)> {
    // 只识别应用资源目录内实际的版本目录，避免跟随可改指向的目录链接。
    if !fs::symlink_metadata(pack_root).is_ok_and(|metadata| metadata.is_dir()) {
        return Vec::new();
    }
    let (Some(target), Ok(entries)) = (stable_version(target_version), fs::read_dir(pack_root))
    else {
        return Vec::new();
    };
    entries
        .filter_map(|entry| {
            let entry = entry.ok()?;
            let name = entry.file_name().into_string().ok()?;
            let version = stable_version(&name)?;
            // 忽略新版本、临时目录和符号链接。安装记录很小，读取上限防止异常文件拖慢检查。
            if version >= target || !entry.file_type().ok()?.is_dir() {
                return None;
            }
            let path = entry.path().join("font-pack.json");
            if !fs::symlink_metadata(&path).ok()?.is_file() {
                return None;
            }
            const MAX_RECEIPT_BYTES: u64 = 4096;
            let mut receipt = Vec::new();
            fs::File::open(path)
                .ok()?
                .take(MAX_RECEIPT_BYTES + 1)
                .read_to_end(&mut receipt)
                .ok()?;
            if receipt.len() as u64 > MAX_RECEIPT_BYTES {
                return None;
            }
            let receipt: serde_json::Value = serde_json::from_slice(&receipt).ok()?;
            let matches_pack = receipt["id"].as_str() == Some(pack_id)
                && receipt["version"].as_str() == Some(name.as_str());
            matches_pack.then_some((version, name))
        })
        .collect()
}

/// 当前版本缺失时展示最近的旧版安装，字体加载仍只认当前程序随附的清单。
pub(crate) fn installed_pack_version(
    root: &Path,
    pack_id: &str,
    target_version: &str,
    state: &str,
) -> Option<String> {
    if state != "missing" {
        return Some(target_version.to_owned());
    }
    older_installed_packs(&root.join(pack_id), pack_id, target_version)
        .into_iter()
        .max_by_key(|(version, _)| *version)
        .map(|(_, name)| name)
}

/// 卸载时同步删除已识别的旧版安装，避免更新中心下一轮把已卸载的包再次报成可更新。
pub(crate) fn remove_older_packs(
    root: &Path,
    pack_id: &str,
    target_version: &str,
) -> Result<(), String> {
    let pack_root = root.join(pack_id);
    for (_, version) in older_installed_packs(&pack_root, pack_id, target_version) {
        match fs::remove_dir_all(pack_root.join(&version)) {
            Ok(()) => {}
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => return Err(font_pack_error("remove", error.to_string())),
        }
    }
    Ok(())
}

pub(crate) fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file =
        fs::File::open(path).map_err(|error| font_pack_error("read", error.to_string()))?;
    let mut hasher = Sha256::new();
    let mut buffer = [0_u8; 64 * 1024];
    loop {
        let size = file
            .read(&mut buffer)
            .map_err(|error| font_pack_error("read", error.to_string()))?;
        if size == 0 {
            break;
        }
        hasher.update(&buffer[..size]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// 每次启动校验完整大小与 SHA-256，不能只凭目录存在就把字体二进制交给 WebView。
fn verify_installed_pack(version_dir: &Path) -> Result<(), String> {
    for spec in FONT_FILES {
        let path = version_dir.join("fonts").join(spec.name);
        let metadata =
            fs::metadata(&path).map_err(|_| font_pack_error("missing_file", spec.name))?;
        if !metadata.is_file() || metadata.len() != spec.size {
            return Err(font_pack_error("invalid_file", spec.name));
        }
        if sha256_file(&path)? != spec.sha256 {
            return Err(font_pack_error("invalid_file", spec.name));
        }
    }
    Ok(())
}

fn face(version_dir: &Path, family: &str, weight: &str, style: &str, file: &str) -> FontPackFace {
    FontPackFace {
        family: family.to_string(),
        weight: weight.to_string(),
        style: style.to_string(),
        path: version_dir
            .join("fonts")
            .join(file)
            .to_string_lossy()
            .to_string(),
    }
}

/// 字体族与旧版 CSS 声明完全一致，已有用户设置无需迁移即可继续生效。
fn build_font_faces(version_dir: &Path) -> Vec<FontPackFace> {
    vec![
        face(
            version_dir,
            "JetBrains Mono",
            "400",
            "normal",
            "JetBrainsMono-Regular.woff2",
        ),
        face(
            version_dir,
            "JetBrains Mono",
            "400",
            "italic",
            "JetBrainsMono-Italic.woff2",
        ),
        face(
            version_dir,
            "JetBrains Mono",
            "700",
            "normal",
            "JetBrainsMono-Bold.woff2",
        ),
        face(
            version_dir,
            "JetBrains Mono",
            "700",
            "italic",
            "JetBrainsMono-BoldItalic.woff2",
        ),
        face(
            version_dir,
            "Maple Mono Normal NF CN",
            "400",
            "normal",
            "MapleMonoNormal-NF-CN-Regular.ttf",
        ),
        face(
            version_dir,
            "Maple Mono Normal NF CN",
            "700",
            "normal",
            "MapleMonoNormal-NF-CN-Bold.ttf",
        ),
    ]
}

fn build_status(root: &Path) -> FontPackStatus {
    let version_dir = pack_version_dir(root);
    let (state, faces) = if !version_dir.exists() {
        ("missing", Vec::new())
    } else if verify_installed_pack(&version_dir).is_ok() {
        ("ready", build_font_faces(&version_dir))
    } else {
        ("invalid", Vec::new())
    };
    FontPackStatus {
        faces,
        ..status_snapshot(root, state)
    }
}

// ── S06 验证状态机（进程级共享；F 节） ──

/// 缓存的一次验证结果：记录验证时的文件身份，同进程复用前核对
struct CachedPackStatus {
    generation: u64,
    status: FontPackStatus,
    /// 验证时的文件身份（name → (size, mtime)）
    file_identity: Vec<(String, u64, Option<SystemTime>)>,
}

struct PackVerification {
    generation: u64,
    /// 已缓存的验证结果（missing 状态不缓存——目录不存在即缺失，无需验证）
    cached: Option<CachedPackStatus>,
    /// 是否有验证任务正在运行（每进程同版本最多一个）
    verifying: bool,
    /// 🔴 R11：验证进行中又有 refresh 请求（generation 已递增）——任务结束时接续最新验证，
    ///    前端不会停在 verifying
    pending_rerun: bool,
}

static PACK_VERIFICATION: OnceLock<Mutex<PackVerification>> = OnceLock::new();

fn pack_verification() -> &'static Mutex<PackVerification> {
    PACK_VERIFICATION.get_or_init(|| {
        Mutex::new(PackVerification {
            generation: 0,
            cached: None,
            verifying: false,
            pending_rerun: false,
        })
    })
}

/// 构造指定状态的轻量快照（不触发验证；missing/verifying 等初始态 faces 为空）
fn status_snapshot(root: &Path, state: &str) -> FontPackStatus {
    FontPackStatus {
        id: FONT_PACK_ID.to_string(),
        version: FONT_PACK_VERSION.to_string(),
        installed_version: installed_pack_version(root, FONT_PACK_ID, FONT_PACK_VERSION, state),
        state: state.to_string(),
        installed_size_bytes: FONT_PACK_INSTALLED_BYTES,
        download_size_bytes: FONT_PACK_DOWNLOAD_ESTIMATE_BYTES,
        download_url: FONT_PACK_DOWNLOAD_URL.to_string(),
        faces: Vec::new(),
    }
}

/// 采集当前包目录的文件身份（size + mtime），用于缓存复用前的变更检测
fn collect_file_identity(version_dir: &Path) -> Vec<(String, u64, Option<SystemTime>)> {
    FONT_FILES
        .iter()
        .map(|spec| {
            let path = version_dir.join("fonts").join(spec.name);
            match fs::metadata(&path) {
                Ok(meta) => (
                    spec.name.to_string(),
                    meta.len(),
                    meta.modified().ok(),
                ),
                Err(_) => (spec.name.to_string(), 0, None),
            }
        })
        .collect()
}

/// 缓存是否仍有效：generation 匹配且文件身份未变
fn cache_is_valid(cache: &CachedPackStatus, root: &Path, generation: u64) -> bool {
    if cache.generation != generation {
        return false;
    }
    // 包被移除：身份集合第一个元素应为空文件 → 直接失效
    let current = collect_file_identity(&pack_version_dir(root));
    if current.len() != cache.file_identity.len() {
        return false;
    }
    current == cache.file_identity
}

/// 在后台验证并缓存结果；完成后向所有窗口广播。
/// 每进程同版本最多一个并发验证任务；旧 generation 的迟到结果不发布。
fn spawn_verification(app_handle: AppHandle, root: PathBuf) {
    {
        let mut guard = pack_verification().lock().unwrap();
        if guard.verifying {
            // 🔴 R11：已有任务在跑（refresh 场景：generation 已递增，旧任务结果将作废）——
            //    登记 pending_rerun 由旧任务结束时接续，前端不会停在 verifying
            guard.pending_rerun = true;
            return;
        }
        guard.verifying = true;
    }
    let generation = {
        let guard = pack_verification().lock().unwrap();
        guard.generation
    };
    let handle = app_handle.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let version_dir = pack_version_dir(&root);
        let file_identity = if version_dir.exists() {
            collect_file_identity(&version_dir)
        } else {
            Vec::new()
        };
        // 🔴 全量 SHA-256（约 35 MiB）在 blocking worker 上执行，不占用 UI 线程
        let status = build_status(&root);
        let (publish, rerun) = {
            let mut guard = pack_verification().lock().unwrap();
            guard.verifying = false;
            // generation 已变（安装/删除/刷新）：本结果作废，不发布不缓存
            if guard.generation != generation {
                let rerun = guard.pending_rerun;
                guard.pending_rerun = false;
                (false, rerun)
            } else {
                guard.cached = Some(CachedPackStatus {
                    generation,
                    status: status.clone(),
                    file_identity,
                });
                (true, guard.pending_rerun)
            }
        };
        if publish {
            emit_changed(&handle, &status);
        }
        // 🔴 R11：验证期间又有 refresh 请求（generation 已递增）→ 接续最新验证
        if rerun {
            spawn_verification(handle, root);
        }
    });
}

/// 使缓存失效并递增 generation（安装/导入/删除/显式修复时调用）
fn invalidate_cache() {
    let mut guard = pack_verification().lock().unwrap();
    guard.generation += 1;
    guard.cached = None;
}

/// 安装/删除路径完成后直接写入新缓存（这些路径已在 blocking 上下文完成全量验证）
fn store_cache(status: FontPackStatus, root: &Path) {
    let file_identity = collect_file_identity(&pack_version_dir(root));
    let mut guard = pack_verification().lock().unwrap();
    guard.generation += 1;
    guard.cached = Some(CachedPackStatus {
        generation: guard.generation,
        status,
        file_identity,
    });
    guard.verifying = false;
}

fn emit_changed(app_handle: &AppHandle, status: &FontPackStatus) {
    // 多窗口各自拥有独立 FontFaceSet，状态变化必须广播，不能只更新发起命令的窗口。
    let _ = app_handle.emit(FONT_PACK_CHANGED_EVENT, status);
}

/// 下载来源描述：核心字体包与画板手写字体包共用同一套流式下载、限额与代理回退逻辑。
pub(crate) struct ArchiveSource<'a> {
    /// GitHub Release 附件地址（CNB 渠道自动改写）
    pub url: &'a str,
    /// 附件体积上限，Content-Length 与实际接收字节均受约束
    pub max_bytes: u64,
    /// 进度事件名，不同资源包互不干扰
    pub progress_event: &'a str,
}

/// 下载附件到指定临时文件；系统代理失败或返回 403 时回退直连。失败时由调用方清理临时文件。
pub(crate) async fn download_archive_with_fallback(
    app_handle: &AppHandle,
    archive_path: &Path,
    source: &ArchiveSource<'_>,
) -> Result<(), String> {
    let client = build_update_http_client(FONT_PACK_DOWNLOAD_TIMEOUT)
        .map_err(|error| font_pack_error("download", error))?;
    match download_archive(app_handle, &client, archive_path, source).await {
        Err(error) if error.contains("403") => {
            let direct_client = build_direct_http_client(FONT_PACK_DOWNLOAD_TIMEOUT)
                .map_err(|direct_error| font_pack_error("download", direct_error))?;
            download_archive(app_handle, &direct_client, archive_path, source).await
        }
        result => result,
    }
}

/// 流式下载到唯一临时文件，并以固定上限约束 Content-Length 与实际接收字节数。
async fn download_archive(
    app_handle: &AppHandle,
    client: &reqwest::Client,
    archive_path: &Path,
    source: &ArchiveSource<'_>,
) -> Result<(), String> {
    // 登记地址固定为 GitHub，选择 CNB 渠道时替换为镜像中同名附件
    let download_url =
        crate::release_channel::ReleaseChannel::current().rewrite_download_url(source.url);
    let mut response = client
        .get(download_url)
        .header(reqwest::header::USER_AGENT, "NoteBoard")
        .send()
        .await
        .map_err(|error| font_pack_error("download", error.to_string()))?
        .error_for_status()
        .map_err(|error| font_pack_error("download", error.to_string()))?;
    let total_bytes = response.content_length();
    if total_bytes.is_some_and(|size| size == 0 || size > source.max_bytes) {
        return Err(font_pack_error("archive_size", "content-length"));
    }

    let mut output = fs::File::create(archive_path)
        .map_err(|error| font_pack_error("write", error.to_string()))?;
    let mut downloaded_bytes = 0_u64;
    let mut last_emit = Instant::now();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| font_pack_error("download", error.to_string()))?
    {
        downloaded_bytes += chunk.len() as u64;
        if downloaded_bytes > source.max_bytes {
            return Err(font_pack_error("archive_size", "downloaded"));
        }
        output
            .write_all(&chunk)
            .map_err(|error| font_pack_error("write", error.to_string()))?;
        if last_emit.elapsed() >= FONT_PACK_PROGRESS_THROTTLE {
            let percent = total_bytes.map(|total| {
                ((downloaded_bytes as f64 / total as f64) * 100.0)
                    .min(100.0)
                    .round() as u32
            });
            let _ = app_handle.emit(
                source.progress_event,
                &FontPackDownloadProgressEvent {
                    downloaded_bytes,
                    total_bytes,
                    percent,
                },
            );
            last_emit = Instant::now();
        }
    }
    output
        .flush()
        .map_err(|error| font_pack_error("write", error.to_string()))?;
    if downloaded_bytes == 0 {
        return Err(font_pack_error("archive_size", "empty"));
    }
    let _ = app_handle.emit(
        source.progress_event,
        &FontPackDownloadProgressEvent {
            downloaded_bytes,
            total_bytes: total_bytes.or(Some(downloaded_bytes)),
            percent: Some(100),
        },
    );
    Ok(())
}

/// 只按固定名称提取受信文件，输出路径不采用 ZIP 内部路径，彻底规避目录穿越。
fn extract_verified_archive(archive_path: &Path, staging_dir: &Path) -> Result<(), String> {
    let file =
        fs::File::open(archive_path).map_err(|error| font_pack_error("read", error.to_string()))?;
    let mut archive = ZipArchive::new(file)
        .map_err(|error| font_pack_error("invalid_archive", error.to_string()))?;
    let fonts_dir = staging_dir.join("fonts");
    fs::create_dir_all(&fonts_dir).map_err(|error| font_pack_error("write", error.to_string()))?;

    for spec in FONT_FILES {
        let entry_name = format!("fonts/{}", spec.name);
        let mut entry = archive
            .by_name(&entry_name)
            .map_err(|_| font_pack_error("missing_file", spec.name))?;
        if entry.is_dir() || entry.size() != spec.size {
            return Err(font_pack_error("invalid_file", spec.name));
        }
        let output_path = fonts_dir.join(spec.name);
        let mut output = fs::File::create(&output_path)
            .map_err(|error| font_pack_error("write", error.to_string()))?;
        let mut hasher = Sha256::new();
        let mut written = 0_u64;
        let mut buffer = [0_u8; 64 * 1024];
        loop {
            let size = entry
                .read(&mut buffer)
                .map_err(|error| font_pack_error("invalid_archive", error.to_string()))?;
            if size == 0 {
                break;
            }
            written += size as u64;
            if written > spec.size {
                return Err(font_pack_error("invalid_file", spec.name));
            }
            hasher.update(&buffer[..size]);
            output
                .write_all(&buffer[..size])
                .map_err(|error| font_pack_error("write", error.to_string()))?;
        }
        output
            .flush()
            .map_err(|error| font_pack_error("write", error.to_string()))?;
        if written != spec.size || format!("{:x}", hasher.finalize()) != spec.sha256 {
            return Err(font_pack_error("invalid_file", spec.name));
        }
    }

    // 本地清单只记录校验后的安装来源；启动状态仍逐文件复核，不信任清单自身。
    let installed_manifest = serde_json::json!({
        "id": FONT_PACK_ID,
        "version": FONT_PACK_VERSION,
        "releaseTag": FONT_PACK_RELEASE_TAG,
        "assetName": FONT_PACK_ASSET_NAME,
        "installedAt": chrono::Utc::now().to_rfc3339(),
    });
    fs::write(
        staging_dir.join("font-pack.json"),
        serde_json::to_vec_pretty(&installed_manifest)
            .map_err(|error| font_pack_error("write", error.to_string()))?,
    )
    .map_err(|error| font_pack_error("write", error.to_string()))?;
    Ok(())
}

/// 先完整解压到同盘临时目录，再用目录重命名切换；失败时恢复旧包，避免修复破坏可用版本。
fn install_archive_atomically(archive_path: &Path, root: &Path) -> Result<FontPackStatus, String> {
    let pack_root = root.join(FONT_PACK_ID);
    fs::create_dir_all(&pack_root).map_err(|error| font_pack_error("write", error.to_string()))?;
    let operation_id = Uuid::new_v4();
    let target_dir = pack_version_dir(root);
    let staging_dir = pack_root.join(format!(".{FONT_PACK_VERSION}-installing-{operation_id}"));
    let backup_dir = pack_root.join(format!(".{FONT_PACK_VERSION}-backup-{operation_id}"));

    if let Err(error) = extract_verified_archive(archive_path, &staging_dir) {
        let _ = fs::remove_dir_all(&staging_dir);
        return Err(error);
    }

    if target_dir.exists() {
        fs::rename(&target_dir, &backup_dir)
            .map_err(|error| font_pack_error("write", error.to_string()))?;
    }
    if let Err(error) = fs::rename(&staging_dir, &target_dir) {
        if backup_dir.exists() {
            let _ = fs::rename(&backup_dir, &target_dir);
        }
        let _ = fs::remove_dir_all(&staging_dir);
        return Err(font_pack_error("write", error.to_string()));
    }
    // 理论上解压阶段已经校验；若落盘后仍发生异常，必须恢复旧版本而不是遗留损坏目录。
    if let Err(error) = verify_installed_pack(&target_dir) {
        let _ = fs::remove_dir_all(&target_dir);
        if backup_dir.exists() {
            let _ = fs::rename(&backup_dir, &target_dir);
        }
        return Err(error);
    }
    let _ = fs::remove_dir_all(&backup_dir);
    Ok(build_status(root))
}

/// 查询字体包状态（S06：异步命令）。
/// 目标包缺失 → 返回 missing 及此前安装版本；验证缓存有效 → 立即返回；
/// 否则返回 verifying 并启动后台验证（完成经 noteboard-font-pack-changed 广播），
/// 全量 SHA 检验在后台执行，不阻塞窗口显示与编辑器挂载。
#[tauri::command]
pub async fn get_font_pack_status(app_handle: AppHandle) -> Result<FontPackStatus, String> {
    let root = font_packs_root_dir();
    if !pack_version_dir(&root).exists() {
        return Ok(status_snapshot(&root, "missing"));
    }
    // 缓存命中：核对文件身份（同进程复用前防替换）
    {
        let guard = pack_verification().lock().unwrap();
        if let Some(cache) = guard.cached.as_ref() {
            if cache_is_valid(cache, &root, guard.generation) {
                return Ok(cache.status.clone());
            }
        }
    }
    // 无有效缓存：返回 verifying，后台完成全量验证后广播
    let status = status_snapshot(&root, "verifying");
    spawn_verification(app_handle, root);
    Ok(status)
}

/// 显式修复/刷新入口：使缓存失效并强制重验（设置页使用）
#[tauri::command]
pub async fn refresh_font_pack_status(app_handle: AppHandle) -> Result<FontPackStatus, String> {
    invalidate_cache();
    let root = font_packs_root_dir();
    if !pack_version_dir(&root).exists() {
        return Ok(status_snapshot(&root, "missing"));
    }
    let status = status_snapshot(&root, "verifying");
    spawn_verification(app_handle, root);
    Ok(status)
}

/// 从固定 GitHub Release（或其 CNB 镜像）下载并启用字体包；系统代理失败或返回 403 时回退直连。
#[tauri::command]
pub async fn download_font_pack(app_handle: AppHandle) -> Result<FontPackStatus, String> {
    let root = font_packs_root_dir();
    // S06：不在调用线程做全量 SHA——缓存判定 ready 才短路；否则直接走下载安装
    {
        let guard = pack_verification().lock().unwrap();
        if let Some(cache) = guard.cached.as_ref() {
            if cache_is_valid(cache, &root, guard.generation)
                && cache.status.state == "ready"
            {
                return Ok(cache.status.clone());
            }
        }
    }
    fs::create_dir_all(&root).map_err(|error| font_pack_error("write", error.to_string()))?;
    // 每次操作使用独立临时文件，多窗口同时请求不会互删下载中的数据。
    let archive_path = root.join(format!(
        "{FONT_PACK_ID}-{FONT_PACK_VERSION}-{}.zip.download",
        Uuid::new_v4()
    ));

    let download_result = download_archive_with_fallback(
        &app_handle,
        &archive_path,
        &ArchiveSource {
            url: FONT_PACK_DOWNLOAD_URL,
            max_bytes: FONT_PACK_ARCHIVE_MAX_BYTES,
            progress_event: FONT_PACK_PROGRESS_EVENT,
        },
    )
    .await;
    if let Err(error) = download_result {
        let _ = fs::remove_file(&archive_path);
        return Err(error);
    }

    let install_path = archive_path.clone();
    let install_root = root.clone();
    let install_result = tauri::async_runtime::spawn_blocking(move || {
        install_archive_atomically(&install_path, &install_root)
    })
    .await
    .map_err(|error| font_pack_error("install", error.to_string()))?;
    let _ = fs::remove_file(&archive_path);
    let status = install_result?;
    // S06：安装路径已在 blocking 上下文完成全量验证，直接写入新缓存（generation 递增）
    store_cache(status.clone(), &root);
    emit_changed(&app_handle, &status);
    Ok(status)
}

/// 导入离线字体包仍执行同一份大小与哈希校验，不能绕过固定清单信任根。
#[tauri::command]
pub async fn import_font_pack(
    app_handle: AppHandle,
    source_path: String,
) -> Result<FontPackStatus, String> {
    let source = PathBuf::from(source_path.trim());
    let metadata =
        fs::metadata(&source).map_err(|error| font_pack_error("read", error.to_string()))?;
    if !metadata.is_file() || metadata.len() == 0 || metadata.len() > FONT_PACK_ARCHIVE_MAX_BYTES {
        return Err(font_pack_error("archive_size", "import"));
    }
    let root = font_packs_root_dir();
    let install_path = source.clone();
    let install_root = root.clone();
    let status = tauri::async_runtime::spawn_blocking(move || {
        install_archive_atomically(&install_path, &install_root)
    })
    .await
    .map_err(|error| font_pack_error("install", error.to_string()))??;
    // S06：安装路径已完成全量验证，写入新缓存
    store_cache(status.clone(), &root);
    emit_changed(&app_handle, &status);
    Ok(status)
}

/// 删除当前字体包与残留下载文件；普通应用卸载不会调用该命令，因此升级和默认卸载均保留字体。
#[tauri::command]
pub fn remove_font_pack(app_handle: AppHandle) -> Result<FontPackStatus, String> {
    let root = font_packs_root_dir();
    remove_older_packs(&root, FONT_PACK_ID, FONT_PACK_VERSION)?;
    let version_dir = pack_version_dir(&root);
    match fs::remove_dir_all(&version_dir) {
        Ok(()) => {}
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Err(error) => return Err(font_pack_error("remove", error.to_string())),
    }
    // 清理由历史失败或中断留下的下载文件，只触碰当前字体包命名空间。
    if let Ok(entries) = fs::read_dir(&root) {
        for entry in entries.flatten() {
            let path = entry.path();
            let is_download = path
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| {
                    name.starts_with(&format!("{FONT_PACK_ID}-{FONT_PACK_VERSION}-"))
                        && name.ends_with(".zip.download")
                });
            if is_download {
                let _ = fs::remove_file(path);
            }
        }
    }
    // S06：删除使缓存失效（generation 递增），目录已不存在无需再验证
    invalidate_cache();
    let status = status_snapshot(&root, "missing");
    emit_changed(&app_handle, &status);
    Ok(status)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 旧包按数字版本识别，安装中目录、其他包记录和更新的版本不参与识别或卸载。
    #[test]
    fn reports_latest_older_installation_until_removed() {
        let root = tempfile::tempdir().unwrap();
        let pack_root = root.path().join(FONT_PACK_ID);
        for (directory, id, version) in [
            ("1.9.0", FONT_PACK_ID, "1.9.0"),
            ("1.10.0", FONT_PACK_ID, "1.10.0"),
            (".1.11.0-installing", FONT_PACK_ID, "1.11.0"),
            ("1.12.0", "board", "1.12.0"),
            ("3.0.0", FONT_PACK_ID, "3.0.0"),
        ] {
            let path = pack_root.join(directory);
            fs::create_dir_all(&path).unwrap();
            let receipt = serde_json::json!({ "id": id, "version": version });
            fs::write(path.join("font-pack.json"), receipt.to_string()).unwrap();
        }
        let current = "2.0.0";
        assert_eq!(
            installed_pack_version(root.path(), FONT_PACK_ID, current, "missing").as_deref(),
            Some("1.10.0")
        );
        assert_eq!(
            installed_pack_version(root.path(), FONT_PACK_ID, current, "ready").as_deref(),
            Some(current)
        );
        remove_older_packs(root.path(), FONT_PACK_ID, current).unwrap();
        assert_eq!(
            installed_pack_version(root.path(), FONT_PACK_ID, current, "missing"),
            None
        );
        for untouched in [".1.11.0-installing", "1.12.0", "3.0.0"] {
            assert!(pack_root.join(untouched).is_dir());
        }
    }

    /// 内置总体积用于界面说明，必须与逐文件信任清单严格一致。
    #[test]
    fn font_manifest_size_matches_file_specs() {
        let total: u64 = FONT_FILES.iter().map(|spec| spec.size).sum();
        assert_eq!(total, FONT_PACK_INSTALLED_BYTES);
    }

    /// 每个 WebView 注册描述都必须引用清单中的受信文件。
    #[test]
    fn font_face_files_are_all_declared_in_manifest() {
        let root = Path::new("C:/font-pack-test");
        let declared = FONT_FILES
            .iter()
            .map(|spec| spec.name)
            .collect::<std::collections::HashSet<_>>();
        for face in build_font_faces(root) {
            let name = Path::new(&face.path)
                .file_name()
                .and_then(|value| value.to_str())
                .expect("字体描述应包含 UTF-8 文件名");
            assert!(declared.contains(name));
        }
    }

    /// 仓库内用于 GitHub Action 制包的源文件必须与应用内置哈希清单相同。
    #[test]
    fn source_font_files_match_embedded_manifest() {
        let font_source_dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("src")
            .join("assets")
            .join("fonts");
        for spec in FONT_FILES {
            let path = font_source_dir.join(spec.name);
            let metadata = fs::metadata(&path).expect("字体包源文件应存在");
            assert_eq!(metadata.len(), spec.size, "字体大小不匹配：{}", spec.name);
            assert_eq!(
                sha256_file(&path).expect("字体包源文件应可读取"),
                spec.sha256,
                "字体哈希不匹配：{}",
                spec.name
            );
        }
    }
}
