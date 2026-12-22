// NoteBoard 会话与草稿 — IPC 接口

use serde::{Deserialize, Serialize};
use std::path::PathBuf;

// 应用数据目录统一由 app_dirs 提供（安装版、免安装版及其他端遵循各自目录规则）。
fn app_data_dir() -> PathBuf {
    crate::app_dirs::app_data_dir()
}

// ── Session ──

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    #[serde(default)]
    pub schema_version: u32,
    #[serde(default)]
    pub saved_at: i64,
    #[serde(default)]
    pub windows: Vec<SessionWindow>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct SessionWindow {
    pub seq: u32,
    #[serde(default)]
    pub explorer_root: String,
    #[serde(default)]
    pub layout: SessionLayout,
    #[serde(default)]
    pub tabs: Vec<SessionTab>,
    #[serde(default)]
    pub active_key: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct SessionLayout {
    pub explorer_visible: bool,
    pub explorer_width: f64,
    pub outline_visible: bool,
    pub outline_width: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct SessionTab {
    pub key: String,
    pub is_pinned: bool,
    pub view_mode: Option<String>,
    // 原文件路径优先用于恢复；未命名文档为空。
    #[serde(default)]
    pub source_path: Option<String>,
    // 用户选择暂存关闭或异常保护时生成的普通文件路径，仅在原路径缺失时回退使用。
    #[serde(default)]
    pub staged_path: Option<String>,
    // 保留关闭时的标题，用于兼容未命名或旧路径场景。
    #[serde(default)]
    pub display_name: String,
}

/// 会话快照文件名。
/// 开发版在独立数据目录内沿用 session-dev.json，兼容已生成的开发配置与其他平台会话。
fn session_file_name() -> &'static str {
    if cfg!(debug_assertions) {
        "session-dev.json"
    } else {
        "session.json"
    }
}

/// 一次性更新重启快照文件名（与普通 session.json 隔离，避免影响日常关闭恢复）。
fn update_restart_session_file_name() -> &'static str {
    if cfg!(debug_assertions) {
        "update-restart-session-dev.json"
    } else {
        "update-restart-session.json"
    }
}

/// 更新重启快照有效期（30 分钟）：超时视为过期残留并丢弃。
pub const UPDATE_RESTART_SESSION_TTL_MS: i64 = 30 * 60 * 1000;

/// 桌面窗口重启几何信息（物理像素位置与尺寸）。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RestartWindowBounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

/// 单个窗口在更新重启时的完整快照（会话内容 + 几何信息 + 是否恢复焦点）。
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RestartWindowSnapshot {
    pub window: SessionWindow,
    #[serde(default)]
    pub bounds: Option<RestartWindowBounds>,
    #[serde(default)]
    pub should_focus: bool,
}

/// 多窗口更新自动重启时的一次性会话快照。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct UpdateRestartSession {
    #[serde(default)]
    pub schema_version: u32,
    #[serde(default)]
    pub saved_at: i64,
    #[serde(default)]
    pub windows: Vec<RestartWindowSnapshot>,
}

/// 串行读写更新重启快照文件，防止安装失败清理与写入竞态。
static UPDATE_RESTART_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn update_restart_session_path_in_dir(dir: &std::path::Path) -> PathBuf {
    dir.join(update_restart_session_file_name())
}

/// 将多窗口更新重启快照原子写入指定数据目录。
pub fn save_update_restart_session_in_dir(
    dir: &std::path::Path,
    session: &UpdateRestartSession,
) -> Result<(), String> {
    let _guard = UPDATE_RESTART_LOCK
        .lock()
        .map_err(|_| "更新重启快照锁已损坏".to_string())?;
    if !dir.exists() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let path = update_restart_session_path_in_dir(dir);
    let json = serde_json::to_string_pretty(session).map_err(|e| e.to_string())?;
    crate::fsio::write::atomic_write(&path, json.as_bytes()).map_err(|e| e.to_string())
}

/// 一次性读取并删除指定数据目录中的更新重启快照；损坏、空窗口或超过 TTL 时返回 None。
pub fn take_update_restart_session_in_dir(
    dir: &std::path::Path,
    now_ms: i64,
) -> Option<UpdateRestartSession> {
    let _guard = UPDATE_RESTART_LOCK.lock().ok()?;
    let path = update_restart_session_path_in_dir(dir);
    if !path.exists() {
        return None;
    }
    let content = std::fs::read_to_string(&path).ok();
    // 无论解析是否成功或是否过期，都立即删除，防止后续普通启动重复误恢复。
    let _ = std::fs::remove_file(&path);
    let session: UpdateRestartSession = serde_json::from_str(&content?).ok()?;
    if session.windows.is_empty() {
        return None;
    }
    if now_ms.saturating_sub(session.saved_at) > UPDATE_RESTART_SESSION_TTL_MS {
        return None;
    }
    Some(session)
}

/// 删除指定数据目录中的更新重启快照（安装失败回滚时调用）。
pub fn clear_update_restart_session_in_dir(dir: &std::path::Path) -> Result<(), String> {
    let _guard = UPDATE_RESTART_LOCK
        .lock()
        .map_err(|_| "更新重启快照锁已损坏".to_string())?;
    let path = update_restart_session_path_in_dir(dir);
    if path.exists() {
        std::fs::remove_file(&path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// 原子保存当前应用的更新重启快照。
pub fn save_update_restart_session(session: &UpdateRestartSession) -> Result<(), String> {
    save_update_restart_session_in_dir(&app_data_dir(), session)
}

/// 一次性消费当前应用的更新重启快照。
pub fn take_update_restart_session() -> Option<UpdateRestartSession> {
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64;
    take_update_restart_session_in_dir(&app_data_dir(), now_ms)
}

/// 清除当前应用的更新重启快照。
pub fn clear_update_restart_session() -> Result<(), String> {
    clear_update_restart_session_in_dir(&app_data_dir())
}

pub mod commands {
    use super::*;
    use std::sync::Mutex;

    // 多窗口可能近乎同时关闭；按 saved_at 比较并串行落盘，保证最终保留真正较晚的窗口。
    static SESSION_WRITE_LOCK: Mutex<()> = Mutex::new(());
    // 多选或连续打开文件时串行更新最近打开列表，防止并发写覆盖丢记录。
    static RECENT_WRITE_LOCK: Mutex<()> = Mutex::new(());
    /// 最近文件最大持久化数量（高于前端展示上限 100，保证排除已打开文件后仍可展示满 100 条）
    const MAX_RECENT_FILES: usize = 200;
    /// 最近目录最大持久化数量
    const MAX_RECENT_DIRS: usize = 50;

    fn session_path() -> PathBuf {
        app_data_dir().join(super::session_file_name())
    }

    fn recent_path_in_dir(dir: &std::path::Path) -> PathBuf {
        dir.join("recent.json")
    }

    /// 生成用于最近打开去重的规范比较键（Windows 统一反斜杠并忽略大小写，POSIX 保留大小写）
    pub fn recent_compare_key(path: &str) -> String {
        let trimmed = path.trim();
        if cfg!(windows) {
            let mut norm = trimmed.replace('/', "\\");
            // 非盘符根目录去除末尾反斜杠，避免同一路径因尾斜杠差异重复入列
            if !matches!(norm.as_bytes(), [_, b':', b'\\']) {
                while norm.ends_with('\\') {
                    norm.pop();
                }
            }
            norm.to_lowercase()
        } else if trimmed == "/" {
            "/".to_string()
        } else {
            trimmed.trim_end_matches('/').to_string()
        }
    }

    /// 从指定数据目录读取最近打开列表
    pub fn list_recent_in_dir(dir: &std::path::Path) -> Result<RecentList, String> {
        let path = recent_path_in_dir(dir);
        if !path.exists() {
            return Ok(RecentList::default());
        }
        let content = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
        let list: RecentList = serde_json::from_str(&content).unwrap_or_default();
        Ok(list)
    }

    /// 向指定数据目录写入最近打开记录（按规范键去重、最新置顶并分别截断上限）
    pub fn push_recent_in_dir(
        dir: &std::path::Path,
        path: String,
        is_dir: bool,
    ) -> Result<(), String> {
        let trimmed = path.trim().to_string();
        if trimmed.is_empty() {
            return Ok(());
        }
        let recent_path = recent_path_in_dir(dir);
        if !dir.exists() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }

        let mut list = if recent_path.exists() {
            let content = std::fs::read_to_string(&recent_path).unwrap_or_default();
            serde_json::from_str::<RecentList>(&content).unwrap_or_default()
        } else {
            RecentList::default()
        };

        let target_key = recent_compare_key(&trimmed);
        let entry = RecentEntry {
            path: trimmed,
            is_dir,
            opened_at: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as i64,
        };

        list.schema_version = 1;
        if is_dir {
            list.dirs.retain(|e| recent_compare_key(&e.path) != target_key);
            list.dirs.insert(0, entry);
            list.dirs.truncate(MAX_RECENT_DIRS);
        } else {
            list.files.retain(|e| recent_compare_key(&e.path) != target_key);
            list.files.insert(0, entry);
            list.files.truncate(MAX_RECENT_FILES);
        }

        let json = serde_json::to_string_pretty(&list).map_err(|e| e.to_string())?;
        crate::fsio::write::atomic_write(&recent_path, json.as_bytes())
            .map_err(|e| e.to_string())
    }

    fn drafts_dir() -> PathBuf {
        app_data_dir().join("drafts")
    }

    /// 读取会话
    #[tauri::command]
    pub fn load_session() -> Result<Option<Session>, String> {
        let path = session_path();
        if !path.exists() {
            return Ok(None);
        }
        let content = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
        let session: Session = serde_json::from_str(&content).unwrap_or_default();
        Ok(Some(session))
    }

    /// 保存会话
    #[tauri::command]
    pub fn save_session(session: Session) -> Result<(), String> {
        let _write_guard = SESSION_WRITE_LOCK
            .lock()
            .map_err(|_| "会话写入锁已损坏，请重启 NoteBoard".to_string())?;
        let dir = app_data_dir();
        if !dir.exists() {
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        }
        // 较早窗口若因线程调度稍晚到达，不得覆盖已经写入的较新关闭窗口。
        if let Ok(existing_content) = std::fs::read_to_string(session_path()) {
            if let Ok(existing) = serde_json::from_str::<Session>(&existing_content) {
                if existing.saved_at > session.saved_at {
                    return Ok(());
                }
            }
        }
        let json = serde_json::to_string_pretty(&session).map_err(|e| e.to_string())?;
        crate::fsio::write::atomic_write(&session_path(), json.as_bytes())
            .map_err(|e| e.to_string())
    }

    /// 清除最近关闭窗口快照；关闭恢复开关或完成一次恢复后调用。
    #[tauri::command]
    pub fn clear_session() -> Result<(), String> {
        let _write_guard = SESSION_WRITE_LOCK
            .lock()
            .map_err(|_| "会话写入锁已损坏，请重启 NoteBoard".to_string())?;
        let path = session_path();
        if path.exists() {
            std::fs::remove_file(&path).map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    /// 读取最近打开列表
    #[tauri::command]
    pub fn list_recent() -> Result<RecentList, String> {
        let _guard = RECENT_WRITE_LOCK
            .lock()
            .map_err(|_| "最近打开写入锁已损坏，请重启 NoteBoard".to_string())?;
        list_recent_in_dir(&app_data_dir())
    }

    /// 推入最近打开
    #[tauri::command]
    pub fn push_recent(path: String, is_dir: bool) -> Result<(), String> {
        let _guard = RECENT_WRITE_LOCK
            .lock()
            .map_err(|_| "最近打开写入锁已损坏，请重启 NoteBoard".to_string())?;
        push_recent_in_dir(&app_data_dir(), path, is_dir)
    }

    /// 写入草稿
    #[tauri::command]
    pub fn write_draft(key: String, content: String, kind: String) -> Result<(), String> {
        let dir = drafts_dir();
        if !dir.exists() {
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        }

        let hash = sha256_hex(&key.to_lowercase());
        let path = dir.join(format!("{}.json", hash));

        let draft = Draft {
            schema_version: 1,
            key,
            kind,
            content,
            saved_at: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as i64,
            disk_mtime_when_opened: 0,
        };

        let json = serde_json::to_string_pretty(&draft).map_err(|e| e.to_string())?;
        crate::fsio::write::atomic_write(&path, json.as_bytes())
            .map_err(|e| e.to_string())
    }

    /// 删除草稿
    #[tauri::command]
    pub fn delete_draft(key: String) -> Result<(), String> {
        let hash = sha256_hex(&key.to_lowercase());
        let path = drafts_dir().join(format!("{}.json", hash));
        if path.exists() {
            std::fs::remove_file(&path).map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    /// 列出草稿
    #[tauri::command]
    pub fn list_drafts() -> Result<Vec<DraftEntry>, String> {
        let dir = drafts_dir();
        if !dir.exists() {
            return Ok(Vec::new());
        }

        let mut entries = Vec::new();
        for entry in std::fs::read_dir(&dir).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            let content = std::fs::read_to_string(entry.path()).unwrap_or_default();
            if let Ok(draft) = serde_json::from_str::<Draft>(&content) {
                // 清理超过 7 天的孤儿草稿
                let now = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_millis() as i64;
                if now - draft.saved_at > 7 * 24 * 3600 * 1000 {
                    let _ = std::fs::remove_file(entry.path());
                    continue;
                }
                entries.push(DraftEntry {
                    key: draft.key,
                    kind: draft.kind,
                    saved_at: draft.saved_at,
                });
            }
        }

        Ok(entries)
    }

    // ── helpers ──

    fn sha256_hex(input: &str) -> String {
        // 简单 hash，实际应用应使用 sha2 crate
        // 这里用一个简单的 hash 替代
        let mut hash: u64 = 0;
        for byte in input.bytes() {
            hash = hash.wrapping_mul(31).wrapping_add(byte as u64);
        }
        format!("{:016x}", hash)
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct RecentList {
    #[serde(default)]
    pub schema_version: u32,
    #[serde(default)]
    pub files: Vec<RecentEntry>,
    #[serde(default)]
    pub dirs: Vec<RecentEntry>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RecentEntry {
    pub path: String,
    pub is_dir: bool,
    pub opened_at: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    pub schema_version: u32,
    pub key: String,
    pub kind: String,
    pub content: String,
    pub saved_at: i64,
    pub disk_mtime_when_opened: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DraftEntry {
    pub key: String,
    pub kind: String,
    pub saved_at: i64,
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 旧版会话标签缺少原路径、暂存路径和显示名时仍能读取，避免升级后丢弃整个快照。
    #[test]
    fn old_session_tab_receives_new_field_defaults() {
        let tab: SessionTab = serde_json::from_str(
            r#"{"key":"C:\\notes\\a.md","isPinned":false,"viewMode":"visual"}"#,
        )
        .expect("旧版会话标签应能补全新字段");
        assert!(tab.source_path.is_none());
        assert!(tab.staged_path.is_none());
        assert!(tab.display_name.is_empty());
    }

    /// 开发版（debug 构建）使用独立快照文件，不覆盖安装版记住的标签。
    #[test]
    fn debug_build_uses_separate_session_file() {
        let expected = if cfg!(debug_assertions) { "session-dev.json" } else { "session.json" };
        assert_eq!(session_file_name(), expected);
    }

    /// 最近打开支持保存 200 条文件与 50 条目录，且按规范键去重并将新记录置顶
    #[test]
    fn push_recent_keeps_up_to_200_files_dedupes_and_isolates_dirs() {
        let temp_dir = std::env::temp_dir().join(format!(
            "noteboard-recent-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::remove_dir_all(&temp_dir);

        // 写入 215 个文件，验证截断上限为 200 且最新文件位于队首
        for idx in 0..215 {
            commands::push_recent_in_dir(&temp_dir, format!("C:/notes/file-{idx}.md"), false).unwrap();
        }
        // 写入 60 个目录，验证目录独立上限为 50 且不影响文件数量
        for idx in 0..60 {
            commands::push_recent_in_dir(&temp_dir, format!("C:/folders/dir-{idx}"), true).unwrap();
        }
        // 重复打开旧文件（Windows 下测试斜杠与大小写差异去重）
        let dup_path = if cfg!(windows) {
            "c:\\notes\\file-100.md".to_string()
        } else {
            "C:/notes/file-100.md".to_string()
        };
        commands::push_recent_in_dir(&temp_dir, dup_path.clone(), false).unwrap();

        let list = commands::list_recent_in_dir(&temp_dir).unwrap();
        assert_eq!(list.schema_version, 1);
        assert_eq!(list.files.len(), 200);
        assert_eq!(list.dirs.len(), 50);
        assert_eq!(list.files[0].path, dup_path);
        assert_eq!(
            list.files
                .iter()
                .filter(|item| commands::recent_compare_key(&item.path) == commands::recent_compare_key("C:/notes/file-100.md"))
                .count(),
            1
        );
        assert_eq!(list.dirs[0].path, "C:/folders/dir-59");

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    /// 更新重启快照支持多窗口与几何信息保存、一次性消费、TTL 过期忽略与失败清理。
    #[test]
    fn update_restart_session_is_one_shot_and_respects_ttl() {
        let temp_dir = std::env::temp_dir().join(format!(
            "noteboard-restart-session-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::remove_dir_all(&temp_dir);

        let now = 1_700_000_000_000_i64;
        let session = UpdateRestartSession {
            schema_version: 1,
            saved_at: now,
            windows: vec![
                RestartWindowSnapshot {
                    window: SessionWindow {
                        seq: 0,
                        explorer_root: "C:/notes".into(),
                        layout: SessionLayout {
                            explorer_visible: true,
                            explorer_width: 240.0,
                            outline_visible: false,
                            outline_width: 220.0,
                        },
                        tabs: vec![],
                        active_key: String::new(),
                    },
                    bounds: Some(RestartWindowBounds {
                        x: 100,
                        y: 80,
                        width: 1200,
                        height: 800,
                        maximized: false,
                    }),
                    should_focus: true,
                },
                RestartWindowSnapshot {
                    window: SessionWindow {
                        seq: 1,
                        explorer_root: String::new(),
                        layout: SessionLayout::default(),
                        tabs: vec![SessionTab {
                            key: "C:/notes/b.md".into(),
                            is_pinned: false,
                            view_mode: Some("visual".into()),
                            source_path: Some("C:/notes/b.md".into()),
                            staged_path: None,
                            display_name: "b.md".into(),
                        }],
                        active_key: "C:/notes/b.md".into(),
                    },
                    bounds: None,
                    should_focus: false,
                },
            ],
        };

        save_update_restart_session_in_dir(&temp_dir, &session).unwrap();
        let loaded = take_update_restart_session_in_dir(&temp_dir, now + 5_000).unwrap();
        assert_eq!(loaded.windows.len(), 2);
        assert_eq!(loaded.windows[0].bounds.as_ref().unwrap().width, 1200);
        assert!(loaded.windows[0].should_focus);
        assert_eq!(loaded.windows[1].window.active_key, "C:/notes/b.md");
        // 第二次读取必须为空（文件已被一次性消费删除）
        assert!(take_update_restart_session_in_dir(&temp_dir, now + 6_000).is_none());

        // 超过 TTL 的快照必须被丢弃并清理
        save_update_restart_session_in_dir(&temp_dir, &session).unwrap();
        assert!(take_update_restart_session_in_dir(
            &temp_dir,
            now + UPDATE_RESTART_SESSION_TTL_MS + 1
        )
        .is_none());
        assert!(!update_restart_session_path_in_dir(&temp_dir).exists());

        // clear_update_restart_session_in_dir 可在安装失败时主动清理
        save_update_restart_session_in_dir(&temp_dir, &session).unwrap();
        clear_update_restart_session_in_dir(&temp_dir).unwrap();
        assert!(!update_restart_session_path_in_dir(&temp_dir).exists());

        let _ = std::fs::remove_dir_all(&temp_dir);
    }
}
