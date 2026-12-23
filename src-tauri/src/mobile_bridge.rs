// NoteBoard 平台信息与移动端原生桥接
// 前端通过这里的命令获取平台信息、默认工作区，并在 Android 上调用 NbMobilePlugin（Kotlin）：
// 所有文件访问权限、外部文件收件、系统分享。桌面端对应命令返回安全的默认值。

use serde::Serialize;
use std::path::Path;

/// 平台信息（供前端选择桌面/移动界面与存储策略）
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PlatformInfo {
    /// 平台标识：windows / macos / linux / android / ios
    pub platform: String,
    /// 是否为移动端
    pub is_mobile: bool,
    /// 默认笔记工作区路径（移动端为应用私有目录；桌面端仅在强制移动布局调试时使用，不会主动创建）
    pub default_workspace: String,
    /// 外部存储根目录（仅 Android，例如 /storage/emulated/0）
    pub external_root: String,
    /// 是否已获得外部存储完整访问权限（仅 Android）
    pub all_files_access: bool,
}

/// 当前平台标识
fn platform_name() -> &'static str {
    if cfg!(target_os = "android") {
        "android"
    } else if cfg!(target_os = "ios") {
        "ios"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else {
        "linux"
    }
}

/// 移动端首次启动的欢迎笔记
const WELCOME_NOTE: &str = "# 欢迎使用 NoteBoard\n\n这是你的笔记工作区，所有内容默认保存在本应用的私有目录中。\n\n## 快速上手\n\n- 点击右下角 **＋** 新建笔记、画板、思维导图或多维表格\n- 长按文件可重命名、分享、加入收藏或删除\n- 在「设置 → 存储」中授权后，可以打开手机里的其它文件夹\n- 编辑页右上角 **⋮** 可切换源码 / 可视化模式、查看大纲\n\n> [!TIP]\n> 从其它应用「分享」或「用其他应用打开」文件到 NoteBoard，即可直接编辑。\n";

/// 确保默认工作区存在；首次创建时写入欢迎笔记（不覆盖已有文件）
fn ensure_workspace(dir: &Path) -> Result<(), String> {
    let existed = dir.exists();
    std::fs::create_dir_all(dir).map_err(|e| format!("创建工作区失败: {}", e))?;
    if !existed {
        let welcome = dir.join("欢迎使用 NoteBoard.md");
        if !welcome.exists() {
            std::fs::write(&welcome, WELCOME_NOTE).map_err(|e| format!("写入欢迎笔记失败: {}", e))?;
        }
    }
    Ok(())
}

// ── Android 原生插件注册 ──

#[cfg(target_os = "android")]
pub struct NbMobile<R: tauri::Runtime>(pub tauri::plugin::PluginHandle<R>);

/// 注册 Kotlin 侧 NbMobilePlugin（类由 CI 复制到生成工程的应用包名下）
#[cfg(target_os = "android")]
pub fn plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    use tauri::Manager;
    tauri::plugin::Builder::new("nb-mobile")
        .setup(|app, api| {
            let handle = api.register_android_plugin("com.crazyfigure.noteboard", "NbMobilePlugin")?;
            app.manage(NbMobile(handle));
            Ok(())
        })
        .build()
}

#[cfg(target_os = "android")]
#[derive(serde::Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct StorageInfoResponse {
    #[serde(default)]
    all_files_access: bool,
    #[serde(default)]
    external_root: String,
}

#[cfg(target_os = "android")]
#[derive(serde::Deserialize, Default)]
struct IncomingFilesResponse {
    #[serde(default)]
    files: Vec<String>,
}

pub mod commands {
    use super::*;

    /// 获取平台信息（只读，不创建任何目录）
    #[tauri::command]
    pub fn get_platform_info(app: tauri::AppHandle) -> Result<PlatformInfo, String> {
        let _ = &app;
        #[allow(unused_mut)]
        let mut info = PlatformInfo {
            platform: platform_name().to_string(),
            is_mobile: cfg!(mobile),
            default_workspace: crate::app_dirs::default_workspace_dir().to_string_lossy().to_string(),
            external_root: String::new(),
            all_files_access: false,
        };
        #[cfg(target_os = "android")]
        {
            use tauri::Manager;
            if let Some(bridge) = app.try_state::<NbMobile<tauri::Wry>>() {
                if let Ok(storage) = bridge.0.run_mobile_plugin::<StorageInfoResponse>("getStorageInfo", ()) {
                    info.all_files_access = storage.all_files_access;
                    info.external_root = storage.external_root;
                }
            }
        }
        Ok(info)
    }

    /// 确保默认工作区存在（首次创建时写入欢迎笔记），返回其路径
    #[tauri::command]
    pub fn ensure_default_workspace() -> Result<String, String> {
        let workspace = crate::app_dirs::default_workspace_dir();
        ensure_workspace(&workspace)?;
        Ok(workspace.to_string_lossy().to_string())
    }

    /// 确认移动端手输或选中的真实目录可用后才允许替换配置。仅本地备份传入同步根。
    #[tauri::command]
    pub fn prepare_mobile_directory(path: String, backup_source: Option<String>) -> Result<(), String> {
        let dir = Path::new(path.trim());
        if !dir.is_absolute() || dir.parent().is_none() || dir.components().any(|c| c == std::path::Component::ParentDir) {
            return Err("请填写完整的本地文件夹路径，不支持相对路径或 content:// 地址".into());
        }
        if let Some(source) = backup_source {
            crate::sync::backup::ensure_backup_dir(dir, Path::new(source.trim())).map_err(|e| e.to_string())?;
        } else {
            std::fs::create_dir_all(dir).map_err(|e| format!("无法创建文件夹：{e}"))?;
        }
        // Android 分区存储下能列出目录不代表可以写入，用独占临时文件验证并立即清理。
        std::fs::read_dir(dir).map_err(|e| format!("无法读取文件夹：{e}"))?;
        tempfile::NamedTempFile::new_in(dir)
            .and_then(|file| file.close())
            .map_err(|e| format!("文件夹不可写，请检查存储权限：{e}"))
    }

    /// 申请外部存储完整访问权限（Android 跳转系统设置页；其它平台无需申请）
    #[tauri::command]
    pub fn request_all_files_access(app: tauri::AppHandle) -> Result<(), String> {
        let _ = &app;
        #[cfg(target_os = "android")]
        {
            use tauri::Manager;
            let bridge = app.try_state::<NbMobile<tauri::Wry>>().ok_or("原生桥接未初始化")?;
            bridge
                .0
                .run_mobile_plugin::<serde_json::Value>("requestAllFilesAccess", ())
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    /// 取出外部传入（打开方式 / 分享）的文件：content:// 已复制到收件箱，返回可直接读写的路径
    #[tauri::command]
    pub fn take_incoming_files(app: tauri::AppHandle) -> Result<Vec<String>, String> {
        let _ = &app;
        #[cfg(target_os = "android")]
        {
            use tauri::Manager;
            let bridge = app.try_state::<NbMobile<tauri::Wry>>().ok_or("原生桥接未初始化")?;
            let inbox = crate::app_dirs::inbox_dir();
            let response = bridge
                .0
                .run_mobile_plugin::<IncomingFilesResponse>(
                    "takeIncomingFiles",
                    serde_json::json!({ "inboxDir": inbox.to_string_lossy() }),
                )
                .map_err(|e| e.to_string())?;
            return Ok(response.files);
        }
        #[allow(unreachable_code)]
        Ok(Vec::new())
    }

    /// 将应用退到后台（Android 首页按返回键时使用；其它平台无操作）
    #[tauri::command]
    pub fn move_app_to_background(app: tauri::AppHandle) -> Result<(), String> {
        let _ = &app;
        #[cfg(target_os = "android")]
        {
            use tauri::Manager;
            let bridge = app.try_state::<NbMobile<tauri::Wry>>().ok_or("原生桥接未初始化")?;
            bridge
                .0
                .run_mobile_plugin::<serde_json::Value>("moveToBackground", ())
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    /// 正文单击确认后唤起 Android 输入法，兼容未提供网页键盘接口的 WebView
    #[tauri::command]
    pub fn show_editor_keyboard(app: tauri::AppHandle) -> Result<(), String> {
        let _ = &app;
        #[cfg(target_os = "android")]
        {
            use tauri::Manager;
            let bridge = app.try_state::<NbMobile<tauri::Wry>>().ok_or("原生桥接未初始化")?;
            bridge
                .0
                .run_mobile_plugin::<serde_json::Value>("showEditorKeyboard", ())
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    /// 设置系统栏（状态栏/导航栏）背景色与图标深浅，跟随应用主题（仅 Android）
    #[tauri::command]
    pub fn set_system_bar_style(app: tauri::AppHandle, color: String, dark: bool) -> Result<(), String> {
        let _ = (&app, &color, dark);
        #[cfg(target_os = "android")]
        {
            use tauri::Manager;
            let bridge = app.try_state::<NbMobile<tauri::Wry>>().ok_or("原生桥接未初始化")?;
            bridge
                .0
                .run_mobile_plugin::<serde_json::Value>(
                    "setSystemBarStyle",
                    serde_json::json!({ "color": color, "dark": dark }),
                )
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    /// 调用系统分享面板分享文件（仅移动端）
    #[tauri::command]
    pub fn share_file(app: tauri::AppHandle, path: String) -> Result<(), String> {
        let _ = (&app, &path);
        #[cfg(target_os = "android")]
        {
            use tauri::Manager;
            let bridge = app.try_state::<NbMobile<tauri::Wry>>().ok_or("原生桥接未初始化")?;
            bridge
                .0
                .run_mobile_plugin::<serde_json::Value>("shareFile", serde_json::json!({ "path": path }))
                .map_err(|e| e.to_string())?;
            return Ok(());
        }
        #[allow(unreachable_code)]
        Err("当前平台不支持系统分享".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 路径验证不能留下探测文件，也不能把 URI 当作普通文件夹。
    #[test]
    fn mobile_directory_checks_real_paths() {
        use commands::prepare_mobile_directory as prepare;
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("暂存/中文 目录");
        let name = path.to_string_lossy().into_owned();
        assert!(prepare("content://tree/primary".into(), None).is_err());
        assert!(prepare("relative".into(), None).is_err());
        assert!(prepare(name.clone(), Some(root.path().to_string_lossy().into_owned())).is_err());
        prepare(name, None).unwrap();
        assert_eq!(std::fs::read_dir(&path).unwrap().count(), 0);
        let file = path.join("文档.md");
        std::fs::write(&file, "内容").unwrap();
        assert!(prepare(file.to_string_lossy().into_owned(), None).is_err());
    }

    /// 数据根目录是进程级单例，独立进程验证修改设置、重新读盘和暂存覆盖，不接触用户配置。
    #[test]
    fn mobile_staging_follows_saved_directory() {
        use crate::settings::model;
        use crate::staging::commands::{delete_staged_file, stash_documents, StagingDocument};
        const CHILD: &str = "NOTEBOARD_STAGING_TEST_CHILD";
        if std::env::var_os(CHILD).is_none() {
            let status = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "mobile_bridge::tests::mobile_staging_follows_saved_directory"])
                .env(CHILD, "1")
                .status().unwrap();
            assert!(status.success());
            return;
        }
        let root = tempfile::tempdir().unwrap();
        crate::app_dirs::set_data_root(root.path().to_owned());
        assert_eq!(crate::app_dirs::app_data_dir(), root.path());
        let mut settings = model::load();
        let custom = root.path().join("自定义 暂存");
        settings.file.staging_directory = custom.to_string_lossy().into_owned();
        commands::prepare_mobile_directory(settings.file.staging_directory.clone(), None).unwrap();
        model::save(&mut settings).unwrap();
        let stash = |target_path, content: &str| {
            stash_documents(vec![StagingDocument {
                key: "test".into(),
                display_name: "测试.md".into(),
                content: content.into(),
                encoding: crate::dto::Encoding::Utf8,
                eol: crate::dto::Eol::Lf,
                target_path,
            }]).unwrap().remove(0).target_path
        };
        let first = stash(None, "草稿");
        assert_eq!(Path::new(&first).parent(), Some(custom.as_path()));
        assert_eq!(stash(Some(first.clone()), "续写"), first);
        assert_eq!(std::fs::read_to_string(&first).unwrap(), "续写");
        settings.file.staging_directory = model::default_staging_directory();
        model::save(&mut settings).unwrap();
        let next = stash(Some(first.clone()), "恢复默认");
        assert!(Path::new(&next).starts_with(root.path().join("staging")));
        assert_eq!(std::fs::read_to_string(&next).unwrap(), "恢复默认");
        delete_staged_file(first).unwrap();
        assert_eq!(std::fs::read_dir(custom).unwrap().count(), 0);
    }

    #[test]
    fn ensure_workspace_writes_welcome_once() {
        let root = tempfile::tempdir().unwrap();
        let workspace = root.path().join("workspace");
        ensure_workspace(&workspace).unwrap();
        let welcome = workspace.join("欢迎使用 NoteBoard.md");
        assert!(welcome.exists());
        // 用户删除欢迎笔记后，再次调用不得重新写入
        std::fs::remove_file(&welcome).unwrap();
        ensure_workspace(&workspace).unwrap();
        assert!(!welcome.exists());
    }
}
