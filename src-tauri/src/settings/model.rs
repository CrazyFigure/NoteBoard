// NoteBoard 设置模型
// 持久化在 app_dirs 选择的应用数据目录中，免安装版与安装版互不读取设置。
// 读取容错：任一字段缺失用默认值填充，不整体丢弃

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// v3 移除 Markdown 回车互换设置；旧字段由反序列化忽略，迁移保存时从文件清除。
/// v4 首次加载时将低于 26px 的文件树条目行高提高到 26px。
pub const CURRENT_SCHEMA_VERSION: u32 = 4;

// 应用数据目录统一由 app_dirs 提供（兼容 Windows 安装版、免安装版及其他端的平台目录）。
pub(crate) fn app_data_dir() -> PathBuf {
    crate::app_dirs::app_data_dir()
}

fn settings_path() -> PathBuf {
    app_data_dir().join("settings.json")
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    // 旧配置缺失 schemaVersion 时按 v1 处理，以便触发后续版本迁移
    #[serde(default = "default_legacy_schema_version")]
    pub schema_version: u32,
    #[serde(default)]
    pub revision: u64,

    #[serde(default)]
    pub appearance: AppearanceSettings,
    #[serde(default)]
    pub typography: TypographySettings,
    #[serde(default)]
    pub editor: EditorSettings,
    #[serde(default)]
    pub file: FileSettings,
    #[serde(default)]
    pub layout: LayoutSettings,
    // 系统集成：关闭到托盘、全局唤起快捷键（仅桌面端生效）
    #[serde(default)]
    pub system: SystemSettings,
    // 本地文件搜索：开关与索引位置（仅桌面端生效）
    #[serde(default)]
    pub local_search: LocalSearchSettings,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            schema_version: CURRENT_SCHEMA_VERSION,
            revision: 0,
            appearance: AppearanceSettings::default(),
            typography: TypographySettings::default(),
            editor: EditorSettings::default(),
            file: FileSettings::default(),
            layout: LayoutSettings::default(),
            system: SystemSettings::default(),
            local_search: LocalSearchSettings::default(),
        }
    }
}

/// 本地文件搜索设置
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct LocalSearchSettings {
    // 总开关（默认关闭）
    #[serde(default)]
    pub enabled: bool,
    // 索引位置：文件夹或整个磁盘的绝对路径（有序，先添加的优先建立内容索引）
    #[serde(default)]
    pub roots: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AppearanceSettings {
    #[serde(default = "default_theme_mode")]
    pub theme_mode: String,
    // 外观扩展仅存主题参数和本机图片标识，旧版本没有此字段时沿用原默认映射。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub personalization: Option<serde_json::Value>,
    #[serde(default = "default_light_theme")]
    pub system_light_theme: String,
    #[serde(default = "default_dark_theme")]
    pub system_dark_theme: String,
}

impl Default for AppearanceSettings {
    fn default() -> Self {
        Self {
            theme_mode: "system".to_string(),
            personalization: None,
            system_light_theme: "chen-guang".to_string(),
            system_dark_theme: "mo-ye".to_string(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TypographySettings {
    // 正文西文字体（留空跟随系统）
    #[serde(default)]
    pub content_font_family: String,
    // 正文中文字体（留空跟随系统）
    #[serde(default)]
    pub content_font_family_zh: String,
    // 代码西文等宽字体
    #[serde(default = "default_mono_font")]
    pub mono_font_family: String,
    // 代码中文等宽/中文字体
    #[serde(default = "default_mono_font_zh")]
    pub mono_font_family_zh: String,
    #[serde(default = "default_content_font_size")]
    pub content_font_size: u32,
    #[serde(default = "default_mono_font_size")]
    pub mono_font_size: u32,
    #[serde(default = "default_line_height")]
    pub content_line_height: f64,
    // Markdown 正文段落间距 (px)
    #[serde(default = "default_paragraph_spacing")]
    pub content_paragraph_spacing: u32,
    // 代码/纯文本行高
    #[serde(default = "default_mono_line_height")]
    pub mono_line_height: f64,
    // Markdown 正文编辑区宽度（默认宽屏 wide）
    #[serde(default = "default_content_width")]
    pub content_width: String,
    // 代码与纯文本编辑区宽度（默认全宽 full）
    #[serde(default = "default_mono_content_width")]
    pub mono_content_width: String,
    // 代码与纯文本编辑区上下内边距 (px)
    #[serde(default = "default_mono_padding_y")]
    pub mono_padding_y: u32,
    // 代码与纯文本编辑区左右内边距 (px)
    #[serde(default = "default_mono_padding_x")]
    pub mono_padding_x: u32,
    // 文件树西文字体（留空跟随系统）
    #[serde(default)]
    pub explorer_font_family: String,
    // 文件树中文字体（留空跟随系统）
    #[serde(default)]
    pub explorer_font_family_zh: String,
    // 文件树字号
    #[serde(default = "default_explorer_font_size")]
    pub explorer_font_size: u32,
    // 文件树条目行高
    #[serde(default = "default_explorer_line_height")]
    pub explorer_line_height: u32,
    // 软件界面 UI 西文字体（留空跟随系统）
    #[serde(default)]
    pub ui_font_family: String,
    // 软件界面 UI 中文字体（留空跟随系统）
    #[serde(default)]
    pub ui_font_family_zh: String,
    // 软件界面 UI 字号
    #[serde(default = "default_ui_font_size")]
    pub ui_font_size: u32,
}

impl Default for TypographySettings {
    fn default() -> Self {
        Self {
            content_font_family: String::new(),
            content_font_family_zh: String::new(),
            // 默认代码西文字体优先使用可选应用字体包中的 JetBrains Mono。
            mono_font_family: "JetBrains Mono".to_string(),
            // 默认代码中文字体优先使用可选应用字体包中的 Maple Mono Normal NF CN。
            mono_font_family_zh: "Maple Mono Normal NF CN".to_string(),
            content_font_size: 16,
            mono_font_size: 14,
            content_line_height: 1.7,
            content_paragraph_spacing: default_paragraph_spacing(),
            mono_line_height: 1.5,
            content_width: "wide".to_string(),
            mono_content_width: "full".to_string(),
            mono_padding_y: default_mono_padding_y(),
            mono_padding_x: default_mono_padding_x(),
            explorer_font_family: String::new(),
            explorer_font_family_zh: String::new(),
            explorer_font_size: 13,
            explorer_line_height: default_explorer_line_height(),
            ui_font_family: String::new(),
            ui_font_family_zh: String::new(),
            ui_font_size: 13,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct EditorSettings {
    #[serde(default = "default_view_mode")]
    pub default_view_mode: String,
    #[serde(default = "default_true")]
    pub soft_wrap: bool,
    #[serde(default = "default_true")]
    pub show_line_numbers: bool,
    #[serde(default = "default_true")]
    pub show_indent_guides: bool,
    #[serde(default = "default_tab_size")]
    pub tab_size: u32,
    #[serde(default = "default_true")]
    pub insert_spaces: bool,
    #[serde(default = "default_true")]
    pub enable_math: bool,
    #[serde(default = "default_true")]
    pub enable_mermaid: bool,
    #[serde(default = "default_true")]
    pub enable_alerts: bool,
    #[serde(default = "default_true")]
    pub enable_block_handle: bool,
    // 显示空格与空白字符（默认 false）
    #[serde(default)]
    pub show_whitespace: bool,
    // 显示换行符号（默认 false）
    #[serde(default)]
    pub show_line_endings: bool,
    // 允许进入列编辑模式（默认 true；关闭时已进入的编辑器立即退出）
    #[serde(default = "default_true")]
    pub enable_column_edit: bool,
    // 旧配置沿用桌面端悬浮切换入口，移动端仍使用更多菜单。
    #[serde(default = "default_true")]
    pub show_markdown_mode_toggle: bool,
    // 可视化模式中代码块默认展开（默认 true，仅影响显示，不写入文件）
    #[serde(default = "default_true")]
    pub code_block_default_expanded: bool,
    // 可视化模式中折叠块 <details> 默认展开（默认 false；源码带 open 属性时始终展开）
    #[serde(default)]
    pub details_default_expanded: bool,
    // 多维表格中子任务默认收起（默认 false，即默认展开；仅影响显示，不写入文件）
    #[serde(default)]
    pub bitable_subtask_default_collapsed: bool,
    // 思维导图节点最大宽度（px），超出后自动换行；手动拉伸过的节点不受影响
    #[serde(default = "default_mindmap_node_max_width")]
    pub mindmap_node_max_width: u32,
    // 思维导图节点标题默认对齐：left（左对齐）/ center（居中）
    #[serde(default = "default_mindmap_text_align")]
    pub mindmap_text_align: String,
    // 思维导图节点图片默认显示方式：original（原始比例）/ fill（宽度填充）
    #[serde(default = "default_mindmap_image_fit")]
    pub mindmap_image_fit: String,
    // Markdown 大纲位置：sidebar（右侧栏）/ inline（编辑区内悬浮目录）
    #[serde(default = "default_outline_position")]
    pub outline_position: String,
    // 编辑区内目录靠哪一侧：left / right
    #[serde(default = "default_outline_inline_side")]
    pub outline_inline_side: String,
    // Markdown 可视化模式 Ctrl+C 的复制格式：markdown（带格式）/ plain（纯文本）
    #[serde(default = "default_copy_format")]
    pub copy_format: String,
    // 用户固定的自定义颜色（十六进制），按用途分组；旧配置缺失时为空
    #[serde(default)]
    pub custom_colors: CustomColorSettings,
}

/// 固定的自定义颜色：多维表格标签 / Markdown 字体颜色 / Markdown 高亮
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct CustomColorSettings {
    #[serde(default)]
    pub tag: Vec<String>,
    #[serde(default)]
    pub text: Vec<String>,
    #[serde(default)]
    pub highlight: Vec<String>,
}

impl Default for EditorSettings {
    fn default() -> Self {
        Self {
            default_view_mode: "visual".to_string(),
            soft_wrap: true,
            show_line_numbers: true,
            show_indent_guides: true,
            tab_size: 2,
            insert_spaces: true,
            enable_math: true,
            enable_mermaid: true,
            enable_alerts: true,
            enable_block_handle: true,
            show_whitespace: false,
            show_line_endings: false,
            enable_column_edit: true,
            show_markdown_mode_toggle: true,
            code_block_default_expanded: true,
            details_default_expanded: false,
            bitable_subtask_default_collapsed: false,
            mindmap_node_max_width: default_mindmap_node_max_width(),
            mindmap_text_align: default_mindmap_text_align(),
            mindmap_image_fit: default_mindmap_image_fit(),
            outline_position: default_outline_position(),
            outline_inline_side: default_outline_inline_side(),
            copy_format: default_copy_format(),
            custom_colors: CustomColorSettings::default(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FileSettings {
    // 自动保存设置：Markdown / 画板 / 其他文本（默认均关闭，即手动保存）
    #[serde(default)]
    pub auto_save_markdown: bool,
    #[serde(default)]
    pub auto_save_board: bool,
    #[serde(default)]
    pub auto_save_other: bool,
    // 信息图（.infographic / .ig）单独的自动保存开关；缺省时沿用 auto_save_other
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_save_infographic: Option<bool>,
    // 思维导图 / Draw.io / 多维表格自动保存（默认关闭）
    #[serde(default)]
    pub auto_save_mindmap: bool,
    #[serde(default)]
    pub auto_save_drawio: bool,
    #[serde(default)]
    pub auto_save_bitable: bool,
    // 自动保存间隔（毫秒）：停止编辑多久后写盘；旧配置缺失时为 1000
    #[serde(default = "default_auto_save_delay_ms")]
    pub auto_save_delay_ms: u32,
    #[serde(default)]
    pub force_manual_save: bool,
    // 文件在外部被修改时自动重新加载（默认 false，保持弹窗确认）
    #[serde(default)]
    pub auto_reload_on_external_change: bool,
    #[serde(default)]
    pub show_hidden_files: bool,
    #[serde(default = "default_true")]
    pub restore_session: bool,
    // 阅读位置与恢复标签列表独立；旧配置缺失时默认启用。
    #[serde(default = "default_true")]
    pub restore_reading_position: bool,
    // 图片目录名称：同级模式为文档所在目录下的子文件夹，统一模式为统一目录所在位置下的文件夹
    #[serde(default = "default_image_dir")]
    pub image_dir_name: String,
    // 图片存放模式：sibling（文档同级子目录）/ global（统一目录）；旧配置缺失时保持同级
    #[serde(default = "default_image_storage_mode")]
    pub image_storage_mode: String,
    // 统一目录所在位置（绝对路径）；为空时跟随同步文件夹
    #[serde(default)]
    pub image_global_root: String,
    #[serde(default = "default_large_file_mb")]
    pub large_file_confirm_mb: u32,
    // 暂存目录使用绝对路径；旧版设置缺失该字段时自动补为应用数据目录下的 staging。
    #[serde(default = "default_staging_directory")]
    pub staging_directory: String,
    // 资源管理器打开文件的方式：double（双击打开）/ single（单击打开）
    #[serde(default = "default_explorer_open_mode")]
    pub explorer_open_mode: String,
    // 文档中本地 HTML 链接的打开方式：browser（系统默认浏览器）/ app（本软件分屏预览）
    #[serde(default = "default_html_open_mode")]
    pub html_open_mode: String,
}

impl Default for FileSettings {
    fn default() -> Self {
        Self {
            auto_save_markdown: false,
            auto_save_board: false,
            auto_save_other: false,
            auto_save_infographic: None,
            auto_save_mindmap: false,
            auto_save_drawio: false,
            auto_save_bitable: false,
            auto_save_delay_ms: default_auto_save_delay_ms(),
            force_manual_save: false,
            auto_reload_on_external_change: false,
            show_hidden_files: false,
            restore_session: true,
            restore_reading_position: true,
            image_dir_name: "img".to_string(),
            image_storage_mode: default_image_storage_mode(),
            image_global_root: String::new(),
            large_file_confirm_mb: 50,
            staging_directory: default_staging_directory(),
            explorer_open_mode: default_explorer_open_mode(),
            html_open_mode: default_html_open_mode(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LayoutSettings {
    #[serde(default = "default_true")]
    pub status_bar_visible: bool,
    #[serde(default = "default_ui_scale")]
    pub ui_scale: u32,
    // 新建格式入口布局（主页与「+」菜单共用）；前端负责剔除未知 id 并补齐新增格式
    #[serde(default)]
    pub create_formats: CreateFormatsLayout,
    // 标题栏可选按钮是否展示（默认全部展示）
    #[serde(default)]
    pub title_bar_buttons: TitleBarButtons,
    // 只保存关闭的导航快捷键，旧配置和新增动作均默认开启。
    #[serde(default)]
    pub disabled_navigation_shortcuts: Vec<String>,
    // 左侧栏自动关闭（默认 false，保持默认展开；开启后在 Home 及打开文件时不自动展开，打开文件夹时仍展开）
    #[serde(default)]
    pub auto_close_explorer: bool,
}

impl Default for LayoutSettings {
    fn default() -> Self {
        Self {
            status_bar_visible: true,
            ui_scale: 100,
            create_formats: CreateFormatsLayout::default(),
            title_bar_buttons: TitleBarButtons::default(),
            disabled_navigation_shortcuts: Vec::new(),
            auto_close_explorer: false,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TitleBarButtons {
    // 回到主界面
    #[serde(default = "default_true")]
    pub home: bool,
    // 检查更新
    #[serde(default = "default_true")]
    pub check_update: bool,
    // 快捷切换主题
    #[serde(default = "default_true")]
    pub theme: bool,
    // 极窄模式入口
    #[serde(default = "default_true")]
    pub compact_mode: bool,
}

impl Default for TitleBarButtons {
    fn default() -> Self {
        Self { home: true, check_update: true, theme: true, compact_mode: true }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CreateFormatsLayout {
    // 直接展示的格式 id（有序）
    #[serde(default)]
    pub primary: Vec<String>,
    // 收进「更多」的格式 id（有序）
    #[serde(default)]
    pub more: Vec<String>,
}

impl Default for CreateFormatsLayout {
    // 默认值与前端 DEFAULT_CREATE_FORMATS 保持一致
    fn default() -> Self {
        let ids = |list: &[&str]| list.iter().map(|s| s.to_string()).collect();
        Self {
            primary: ids(&["markdown", "text", "bitable", "mindmap", "board", "drawio"]),
            more: ids(&["textdiff", "infographic", "mermaid", "plantuml", "json", "sql"]),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SystemSettings {
    // 关闭按钮最小化到托盘（默认 false）：开启后关闭仅隐藏窗口，不再弹出未保存确认
    #[serde(default)]
    pub close_to_tray: bool,
    // 全局唤起窗口快捷键（默认留空不注册），格式如 Ctrl+Alt+N
    #[serde(default)]
    pub show_window_shortcut: String,
    // 更新渠道：github（默认）或 cnb；同时决定安装包、字体包与插件的下载来源
    #[serde(default = "default_update_channel")]
    pub update_channel: String,
    // 自动检查更新（默认 true）：启动及每 5 分钟静默检查，由前端读取
    #[serde(default = "default_true")]
    pub auto_check_update: bool,
}

impl Default for SystemSettings {
    fn default() -> Self {
        Self {
            close_to_tray: false,
            show_window_shortcut: String::new(),
            update_channel: default_update_channel(),
            auto_check_update: true,
        }
    }
}

// 默认值函数
// 旧版配置文件若缺少 schemaVersion 字段，默认按 v1 反序列化以触发一次性迁移
fn default_legacy_schema_version() -> u32 { 1 }
fn default_theme_mode() -> String { "system".to_string() }
fn default_light_theme() -> String { "chen-guang".to_string() }
fn default_dark_theme() -> String { "mo-ye".to_string() }
// 默认代码西文字体：JetBrains Mono
fn default_mono_font() -> String { "JetBrains Mono".to_string() }
// 默认代码中文字体：Maple Mono Normal NF CN
fn default_mono_font_zh() -> String { "Maple Mono Normal NF CN".to_string() }
fn default_content_font_size() -> u32 { 16 }
fn default_mono_font_size() -> u32 { 14 }
fn default_line_height() -> f64 { 1.7 }
// 默认 Markdown 正文段落间距 (px)
fn default_paragraph_spacing() -> u32 { 14 }
fn default_mono_line_height() -> f64 { 1.5 }
fn default_explorer_font_size() -> u32 { 13 }
fn default_explorer_line_height() -> u32 { 26 }
fn default_ui_font_size() -> u32 { 13 }
// 默认 Markdown 内容宽度：wide (92%)
fn default_content_width() -> String { "wide".to_string() }
// 默认代码与纯文本内容宽度：full (100%)
fn default_mono_content_width() -> String { "full".to_string() }
// 默认代码与纯文本编辑区内边距 (px)
fn default_mono_padding_y() -> u32 { 16 }
fn default_mono_padding_x() -> u32 { 24 }
fn default_view_mode() -> String { "visual".to_string() }
fn default_true() -> bool { true }
fn default_tab_size() -> u32 { 2 }
fn default_mindmap_node_max_width() -> u32 { 280 }
fn default_mindmap_text_align() -> String { "left".to_string() }
fn default_mindmap_image_fit() -> String { "original".to_string() }
fn default_outline_position() -> String { "sidebar".to_string() }
fn default_outline_inline_side() -> String { "left".to_string() }
fn default_copy_format() -> String { "markdown".to_string() }
fn default_image_dir() -> String { "img".to_string() }
fn default_image_storage_mode() -> String { "sibling".to_string() }
fn default_large_file_mb() -> u32 { 50 }
fn default_auto_save_delay_ms() -> u32 { 1000 }
fn default_explorer_open_mode() -> String { "double".to_string() }
fn default_html_open_mode() -> String { "browser".to_string() }
// 默认暂存目录与设置文件同属应用数据区，避免依赖用户是否存在“文档”库。
pub fn default_staging_directory() -> String {
    app_data_dir().join("staging").to_string_lossy().to_string()
}
fn default_ui_scale() -> u32 { 100 }
fn default_update_channel() -> String { "github".to_string() }

/// 按结构版本执行一次性设置迁移；返回是否发生变更
pub(crate) fn migrate(settings: &mut Settings) -> bool {
    if settings.schema_version >= CURRENT_SCHEMA_VERSION {
        return false;
    }
    // 仅跨过 v4 时提高偏小的行高，后续版本升级保留用户调整。
    if settings.schema_version < 4 {
        settings.typography.explorer_line_height = settings.typography.explorer_line_height.max(26);
    }
    // 旧版设置读取后按当前结构写回，清除已移除的回车互换字段。
    settings.schema_version = CURRENT_SCHEMA_VERSION;
    true
}

/// 读取设置（容错：缺字段填默认，损坏文件不 panic；旧版本配置自动执行一次性迁移并写回）
pub fn load() -> Settings {
    load_from_path(&settings_path(), crate::app_dirs::portable_data_root().is_some())
}

/// 从指定路径读取设置并在需要时执行结构迁移（拆分出来便于单元测试验证落盘行为）
fn load_from_path(path: &Path, portable: bool) -> Settings {
    if !path.exists() {
        return Settings::default();
    }

    let content = match std::fs::read_to_string(path) {
        Ok(s) => s,
        Err(_) => return Settings::default(),
    };

    // 尝试解析，失败则备份 + 返回默认
    match serde_json::from_str::<Settings>(&content) {
        Ok(mut s) => {
            if migrate(&mut s) {
                // 迁移完成后静默写回磁盘（不递增 revision，写入失败不影响读取）
                if let Ok(json) = serialize_settings_for_disk(&s, portable) {
                    let _ = crate::fsio::write::atomic_write(path, json.as_bytes());
                }
            }
            s
        }
        Err(_) => {
            // 损坏文件备份
            let backup = path.with_extension(format!("corrupt-{}.json",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_secs()));
            let _ = std::fs::rename(path, &backup);
            Settings::default()
        }
    }
}

/// 保存设置（原子写 + revision 递增）
pub fn save(settings: &mut Settings) -> Result<u64, String> {
    // 确保当前运行模式选择的数据目录存在，不另行推导 APPDATA。
    let dir = app_data_dir();
    if !dir.exists() {
        std::fs::create_dir_all(&dir).map_err(|e| format!("创建数据目录失败: {}", e))?;
    }

    // 落盘时统一写入当前最新结构版本，避免已由用户显式修改的配置再次触发旧迁移
    settings.schema_version = settings.schema_version.max(CURRENT_SCHEMA_VERSION);

    // revision 递增
    settings.revision += 1;

    let json = serialize_settings_for_disk(settings, crate::app_dirs::portable_data_root().is_some())
        .map_err(|e| format!("序列化设置失败: {}", e))?;

    let path = settings_path();

    // 原子写
    crate::fsio::write::atomic_write(&path, json.as_bytes())
        .map_err(|e| e.to_string())?;

    Ok(settings.revision)
}

/// 免安装版的默认暂存目录随程序位置重新推导；仅磁盘存储省略默认值，IPC 仍返回完整路径。
/// 用户自选目录必须原样保留，安装版及其他端的持久化格式保持兼容。
fn serialize_settings_for_disk(settings: &Settings, portable: bool) -> Result<String, serde_json::Error> {
    // 只有免安装默认暂存需要省略字段，其余情况沿用原序列化，避免无关平台的配置文件变化。
    if !portable || !crate::path::same_key(&settings.file.staging_directory, &default_staging_directory()) {
        return serde_json::to_string_pretty(settings);
    }
    let mut value = serde_json::to_value(settings)?;
    if let Some(file) = value.get_mut("file").and_then(serde_json::Value::as_object_mut) {
        file.remove("stagingDirectory");
    }
    serde_json::to_string_pretty(&value)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 默认暂存路径不绑定旧的盘符或程序位置，读取时补全到当前数据目录；普通版仍保留原字段。
    #[test]
    fn portable_default_staging_follows_the_current_data_directory() {
        let settings = Settings::default();
        let portable_json = serialize_settings_for_disk(&settings, true).unwrap();
        let stored: serde_json::Value = serde_json::from_str(&portable_json).unwrap();
        assert!(stored["file"].get("stagingDirectory").is_none());
        let restored: Settings = serde_json::from_str(&portable_json).unwrap();
        assert_eq!(restored.file.staging_directory, default_staging_directory());
        assert_eq!(settings.file.staging_directory, restored.file.staging_directory);
        let installed: serde_json::Value = serde_json::from_str(&serialize_settings_for_disk(&settings, false).unwrap()).unwrap();
        assert_eq!(installed["file"]["stagingDirectory"], settings.file.staging_directory);
    }

    /// 用户明确指定的暂存位置不因免安装模式而被重写。
    #[test]
    fn portable_custom_staging_directory_is_preserved() {
        let mut settings = Settings::default();
        settings.file.staging_directory = "custom-staging".to_string();
        let stored: Settings = serde_json::from_str(&serialize_settings_for_disk(&settings, true).unwrap()).unwrap();
        assert_eq!(stored.file.staging_directory, "custom-staging");
    }

    /// 旧版 settings.json 不含暂存字段时必须无损迁移到默认目录，不能导致整份设置解析失败。
    #[test]
    fn old_settings_receive_default_staging_directory() {
        let settings: Settings = serde_json::from_str(r#"{"file":{"imageDirName":"images"}}"#)
            .expect("旧版设置应能补全新字段");
        assert_eq!(settings.file.image_dir_name, "images");
        assert_eq!(settings.file.staging_directory, default_staging_directory());
        // 旧版设置缺失打开方式时保持双击打开
        assert_eq!(settings.file.explorer_open_mode, "double");
        // 旧版设置缺失 HTML 链接打开方式时保持系统浏览器打开
        assert_eq!(settings.file.html_open_mode, "browser");
        assert!(settings.file.restore_reading_position);
        // 旧版设置缺失图片存放模式时保持文档同级目录
        assert_eq!(settings.file.image_storage_mode, "sibling");
        // 旧版设置缺失统一目录位置时跟随同步文件夹
        assert_eq!(settings.file.image_global_root, "");
        // 旧版设置缺失外部变更自动重载开关时默认关闭（保持弹窗确认）
        assert!(!settings.file.auto_reload_on_external_change);
    }

    /// 外部变更自动重载开关显式开启后，保存和重新加载不被默认值覆盖。
    #[test]
    fn auto_reload_on_external_change_defaults_off_and_round_trips() {
        let legacy: Settings = serde_json::from_str(r#"{"file":{"showHiddenFiles":true}}"#).unwrap();
        assert!(!legacy.file.auto_reload_on_external_change);

        let enabled: Settings =
            serde_json::from_str(r#"{"file":{"autoReloadOnExternalChange":true}}"#).unwrap();
        assert!(enabled.file.auto_reload_on_external_change);
        let restored: Settings =
            serde_json::from_str(&serde_json::to_string(&enabled).unwrap()).unwrap();
        assert!(restored.file.auto_reload_on_external_change);
    }

    /// 阅读位置开关显式关闭后，保存和重新加载不能被默认开启覆盖。
    #[test]
    fn reading_position_can_be_disabled_and_round_tripped() {
        let settings: Settings = serde_json::from_str(r#"{"file":{"restoreReadingPosition":false}}"#).unwrap();
        assert!(!settings.file.restore_reading_position);
        let restored: Settings = serde_json::from_str(&serde_json::to_string(&settings).unwrap()).unwrap();
        assert!(!restored.file.restore_reading_position);
    }

    /// 旧版设置缺少列编辑开关时默认开启；显式关闭后保存和重新加载不被默认值覆盖。
    #[test]
    fn column_edit_defaults_on_and_can_be_disabled() {
        let legacy: Settings = serde_json::from_str(r#"{"editor":{"softWrap":false}}"#).unwrap();
        assert!(legacy.editor.enable_column_edit);
        let disabled: Settings = serde_json::from_str(r#"{"editor":{"enableColumnEdit":false}}"#).unwrap();
        let restored: Settings = serde_json::from_str(&serde_json::to_string(&disabled).unwrap()).unwrap();
        assert!(!restored.editor.enable_column_edit);
    }

    /// 旧版设置缺少多维表格子任务默认收起开关时默认关闭；显式开启后保存和重新加载不被默认值覆盖。
    #[test]
    fn bitable_subtask_default_collapsed_defaults_off_and_round_trips() {
        let legacy: Settings = serde_json::from_str(r#"{"editor":{"softWrap":false}}"#).unwrap();
        assert!(!legacy.editor.bitable_subtask_default_collapsed);
        let enabled: Settings =
            serde_json::from_str(r#"{"editor":{"bitableSubtaskDefaultCollapsed":true}}"#).unwrap();
        assert!(enabled.editor.bitable_subtask_default_collapsed);
        let restored: Settings =
            serde_json::from_str(&serde_json::to_string(&enabled).unwrap()).unwrap();
        assert!(restored.editor.bitable_subtask_default_collapsed);
    }

    /// 旧版设置不含 system 分组时，托盘与全局快捷键均保持关闭
    #[test]
    fn old_settings_default_system_integration_off() {
        let settings: Settings = serde_json::from_str(r#"{"layout":{"uiScale":110}}"#)
            .expect("旧版设置应能补全 system 分组");
        assert!(!settings.system.close_to_tray);
        assert!(settings.system.show_window_shortcut.is_empty());
    }

    /// 旧版 layout 不含新建格式布局时补齐默认分组
    #[test]
    fn old_settings_receive_default_create_formats() {
        let settings: Settings = serde_json::from_str(r#"{"layout":{"uiScale":110}}"#)
            .expect("旧版设置应能补全新建格式布局");
        assert_eq!(settings.layout.create_formats.primary.first().map(String::as_str), Some("markdown"));
        assert_eq!(settings.layout.create_formats.more.len(), 6);
    }

    /// 旧版编辑器配置保留悬浮入口，手动关闭后重载仍生效。
    #[test]
    fn markdown_toggle_defaults_on_and_round_trips() {
        let mut editor: EditorSettings = serde_json::from_str("{}").unwrap();
        assert!(editor.show_markdown_mode_toggle);
        editor.show_markdown_mode_toggle = false;
        let saved = serde_json::to_value(editor).unwrap();
        assert_eq!(saved["showMarkdownModeToggle"], false);
        assert!(!serde_json::from_value::<EditorSettings>(saved).unwrap().show_markdown_mode_toggle);
    }

    /// 旧配置默认开启所有导航键，已关闭的方向可独立持久化。
    #[test]
    fn navigation_shortcuts_default_on_and_round_trip() {
        let mut settings: Settings = serde_json::from_str("{}").unwrap();
        assert!(settings.layout.disabled_navigation_shortcuts.is_empty());
        settings.layout.disabled_navigation_shortcuts.push("cursorBack".into());
        let saved = serde_json::to_value(settings).unwrap();
        assert_eq!(saved["layout"]["disabledNavigationShortcuts"][0], "cursorBack");
        let restored: Settings = serde_json::from_value(saved).unwrap();
        assert_eq!(restored.layout.disabled_navigation_shortcuts, ["cursorBack"]);
    }

    /// 旧版 layout 不含标题栏按钮开关时默认全部展示，缺失的单项同样补为展示
    #[test]
    fn old_settings_show_all_title_bar_buttons() {
        let settings: Settings = serde_json::from_str(r#"{"layout":{"uiScale":110}}"#)
            .expect("旧版设置应能补全标题栏按钮开关");
        let buttons = &settings.layout.title_bar_buttons;
        assert!(buttons.home && buttons.check_update && buttons.theme && buttons.compact_mode);

        let partial: Settings = serde_json::from_str(r#"{"layout":{"titleBarButtons":{"theme":false}}}"#)
            .expect("部分字段应能补全");
        assert!(!partial.layout.title_bar_buttons.theme);
        assert!(partial.layout.title_bar_buttons.home);
    }

    /// 旧版设置缺少左侧栏自动关闭开关时默认关闭（保持默认展开）；显式开启后保存和重新加载不被默认值覆盖。
    #[test]
    fn auto_close_explorer_defaults_off_and_round_trips() {
        let legacy: Settings = serde_json::from_str(r#"{"layout":{"uiScale":110}}"#)
            .expect("旧版设置应能补全左侧栏自动关闭默认值");
        assert!(!legacy.layout.auto_close_explorer);

        let enabled: Settings =
            serde_json::from_str(r#"{"layout":{"autoCloseExplorer":true}}"#).unwrap();
        assert!(enabled.layout.auto_close_explorer);
        let restored: Settings =
            serde_json::from_str(&serde_json::to_string(&enabled).unwrap()).unwrap();
        assert!(restored.layout.auto_close_explorer);
    }

    /// 只提高偏小的旧行高，用户改回旧默认值后重载仍应保留。
    #[test]
    fn explorer_height_migrates_once() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        assert_eq!(Settings::default().typography.explorer_line_height, 26);
        for (old, expected) in [(24, 26), (26, 26), (32, 32)] {
            let original = serde_json::json!({
                "schemaVersion": 3, "typography": { "explorerLineHeight": old }
            });
            std::fs::write(&path, original.to_string()).unwrap();
            let loaded = load_from_path(&path, false);
            assert_eq!(loaded.typography.explorer_line_height, expected);
            let mut saved: Settings = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
            assert_eq!(saved.typography.explorer_line_height, expected);
            saved.typography.explorer_line_height = 24;
            std::fs::write(&path, serde_json::to_vec(&saved).unwrap()).unwrap();
            assert_eq!(load_from_path(&path, false).typography.explorer_line_height, 24);
        }
    }

    /// 各旧版首次加载时清除回车互换字段，保留其他设置，且不递增 revision。
    #[test]
    fn legacy_settings_remove_swap_enter_keys() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");

        for original in [
            r#"{"revision":7,"editor":{"swapEnterKeys":false,"tabSize":8}}"#,
            r#"{"schemaVersion":1,"revision":7,"editor":{"swapEnterKeys":false,"tabSize":8}}"#,
            r#"{"schemaVersion":2,"revision":7,"editor":{"swapEnterKeys":true,"tabSize":8}}"#,
        ] {
            std::fs::write(&path, original).unwrap();
            let mut migrated = load_from_path(&path, false);
            assert_eq!(migrated.schema_version, CURRENT_SCHEMA_VERSION);
            assert_eq!(migrated.revision, 7);
            assert_eq!(migrated.editor.tab_size, 8);
            let persisted: serde_json::Value =
                serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
            assert_eq!(persisted["schemaVersion"], CURRENT_SCHEMA_VERSION);
            assert!(persisted["editor"].get("swapEnterKeys").is_none());
            assert!(!migrate(&mut migrated));
        }
    }
}
