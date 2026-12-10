//! NoteBoard 自动更新与系统外链模块

pub mod commands;
#[cfg(desktop)]
pub mod desktop;

/// 只允许规范的正式版本号进入路径，排除预发布、目录片段和前导零。
pub(crate) fn stable_version(version: &str) -> Option<[u64; 3]> {
    let mut parts = version.split('.');
    let mut next = || {
        let value = parts.next()?;
        let number = value.parse::<u64>().ok()?;
        (number.to_string() == value).then_some(number)
    };
    let version = [next()?, next()?, next()?];
    parts.next().is_none().then_some(version)
}
