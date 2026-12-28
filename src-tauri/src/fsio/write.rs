// NoteBoard 原子写入 — 先写临时文件再 rename 覆盖
// FR-1205: 避免写入中断导致文件损坏
// 临时文件必须与目标同目录（跨卷 rename 不是原子操作）

use crate::dto::{Encoding, Eol, WriteError};
use std::io::Write;
use std::path::Path;

/// 原子写入
pub fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), WriteError> {
    let dir = path.parent().ok_or_else(|| WriteError::PathNotFound {
        path: path.to_string_lossy().to_string(),
    })?;

    // 确保目录存在
    if !dir.exists() {
        return Err(WriteError::PathNotFound {
            path: dir.to_string_lossy().to_string(),
        });
    }

    // ① 创建同目录临时文件
    let tmp = match tempfile::Builder::new()
        .prefix(".nb-tmp-")
        .tempfile_in(dir)
    {
        Ok(f) => f,
        Err(e) => {
            if e.kind() == std::io::ErrorKind::PermissionDenied {
                return Err(WriteError::PermissionDenied {
                    path: path.to_string_lossy().to_string(),
                });
            }
            return Err(WriteError::Io {
                message: e.to_string(),
            });
        }
    };

    // ② 写入数据
    if let Err(e) = tmp.as_file().write_all(bytes) {
        if e.kind() == std::io::ErrorKind::StorageFull {
            return Err(WriteError::DiskFull);
        }
        return Err(WriteError::Io {
            message: e.to_string(),
        });
    }

    // ③ 落盘（sync_all）
    if let Err(e) = tmp.as_file().sync_all() {
        return Err(WriteError::Io {
            message: e.to_string(),
        });
    }

    // ④ rename 覆盖（NTFS 同目录原子）
    if let Err(e) = tmp.persist(path) {
        let e_str = e.to_string();
        let e_lower = e_str.to_lowercase();
        if e_lower.contains("permission") || e_lower.contains("access") {
            return Err(WriteError::PermissionDenied {
                path: path.to_string_lossy().to_string(),
            });
        }
        if e_lower.contains("readonly") {
            return Err(WriteError::Readonly {
                path: path.to_string_lossy().to_string(),
            });
        }
        return Err(WriteError::Io {
            message: e_str,
        });
    }

    Ok(())
}

/// 编码并写入文件
pub fn write_with_encoding(
    path: &Path,
    content: &str,
    encoding: Encoding,
    eol: Eol,
) -> Result<(u64, i64), WriteError> {
    // 统一行尾符
    let content = match eol {
        Eol::Crlf => content.replace('\n', "\r\n").replace("\r\r\n", "\r\n"),
        Eol::Lf => content.replace("\r\n", "\n").replace('\r', "\n"),
    };

    // 编码
    let bytes: Vec<u8> = match encoding {
        Encoding::Utf8 => content.into_bytes(),
        Encoding::Utf8Bom => {
            let mut v = vec![0xEF, 0xBB, 0xBF];
            v.extend_from_slice(content.as_bytes());
            v
        }
        Encoding::Gbk => {
            let (cow, _, _) = encoding_rs::GBK.encode(&content);
            cow.to_vec()
        }
    };

    let size = bytes.len() as u64;

    // 已有桌面文档保留文件身份，其余路径继续原子替换。
    #[cfg(desktop)]
    save_document(path, &bytes, dirs::desktop_dir().as_deref())?;
    #[cfg(mobile)]
    atomic_write(path, &bytes)?;

    // 获取写入后的 mtime
    let mtime = std::fs::metadata(path)
        .ok()
        .and_then(|m| {
            m.modified()
                .ok()
                .map(|t| t.duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as i64)
        })
        .unwrap_or(0);

    Ok((size, mtime))
}

/// 仅桌面根目录下的已有普通文件需要保留图标位置。符号链接仍按原策略替换链接本身。
#[cfg(desktop)]
fn save_document(path: &Path, bytes: &[u8], desktop: Option<&Path>) -> Result<(), WriteError> {
    let on_desktop = path.parent().zip(desktop).is_some_and(|(parent, desktop)| {
        parent == desktop
            || matches!((parent.canonicalize(), desktop.canonicalize()), (Ok(a), Ok(b)) if a == b)
    });
    if !on_desktop || !path.symlink_metadata().is_ok_and(|m| m.is_file()) {
        return atomic_write(path, bytes);
    }

    // 打开时不截断，也不跟随检查后被换入的符号链接。
    let mut options = std::fs::OpenOptions::new();
    options.read(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(windows::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT.0);
    }
    let map_error = |error: std::io::Error| match error.kind() {
        std::io::ErrorKind::StorageFull => WriteError::DiskFull,
        std::io::ErrorKind::PermissionDenied => WriteError::PermissionDenied {
            path: path.to_string_lossy().into_owned(),
        },
        _ => WriteError::Io {
            message: error.to_string(),
        },
    };
    let mut file = options.open(path).map_err(map_error)?;
    // 防止并发保存交错写入或回滚覆盖另一份修改，关闭文件时自动释放锁。
    file.try_lock().map_err(|error| match error {
        std::fs::TryLockError::WouldBlock => WriteError::FileLocked {
            path: path.to_string_lossy().into_owned(),
        },
        std::fs::TryLockError::Error(e) => map_error(e),
    })?;
    overwrite_with_backup(&mut file, |file| {
        // 先写后截短，短文本和空文档也不会残留旧内容。
        file.write_all(bytes)?;
        file.set_len(bytes.len() as u64)?;
        file.sync_all()
    })
    .map_err(map_error)
}

/// 原地更新不能依靠 rename 保底。先把旧内容同步到系统临时目录，写入失败时从备份恢复。
#[cfg(desktop)]
fn overwrite_with_backup(
    file: &mut std::fs::File,
    overwrite: impl FnOnce(&mut std::fs::File) -> std::io::Result<()>,
) -> std::io::Result<()> {
    use std::io::{copy, Seek};

    let mut backup = tempfile::Builder::new()
        .prefix("noteboard-recovery-")
        .tempfile()?;
    let old_len = copy(file, &mut backup)?;
    backup.as_file().sync_all()?;
    file.rewind()?;
    if let Err(error) = overwrite(file) {
        let mut restore = || -> std::io::Result<()> {
            backup.rewind()?;
            file.rewind()?;
            copy(&mut backup, file)?;
            file.set_len(old_len)?;
            file.sync_all()
        };
        if let Err(recovery_error) = restore() {
            // 恢复也失败时保留原文并告知路径，避免临时文件自动清理。
            backup.disable_cleanup(true);
            return Err(std::io::Error::other(format!(
                "保存失败：{error}，恢复失败：{recovery_error}，原文件备份位于 {}",
                backup.path().display()
            )));
        }
        return Err(error);
    }
    Ok(())
}

#[cfg(all(test, desktop))]
mod tests {
    use super::*;
    use std::fs::{self, File};
    use std::io::{Read, Seek};

    // 保持旧句柄打开，验证保存前后指向同一个文件，且桌面不产生临时文件。
    #[test]
    fn desktop_save_preserves_identity_and_truncates() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("笔记.md");
        save_document(&path, b"first", Some(dir.path())).unwrap();
        let mut original = File::open(&path).unwrap();
        for content in ["更长的内容", "短", ""] {
            save_document(&path, content.as_bytes(), Some(dir.path())).unwrap();
            original.rewind().unwrap();
            let mut actual = String::new();
            original.read_to_string(&mut actual).unwrap();
            assert_eq!(actual, content);
            assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        }
    }

    // 桌面的子文件夹不参与图标布局，继续原子替换。
    #[test]
    fn subdirectory_keeps_atomic_replacement() {
        let dir = tempfile::tempdir().unwrap();
        let sub = tempfile::tempdir_in(dir.path()).unwrap();
        let path = sub.path().join("note.txt");
        fs::write(&path, b"old").unwrap();
        // Windows 上打开的句柄会阻止替换，使用硬链接观察旧文件内容。
        let original = sub.path().join("original.txt");
        fs::hard_link(&path, &original).unwrap();
        save_document(&path, b"new", Some(dir.path())).unwrap();
        assert_eq!(fs::read(original).unwrap(), b"old");
        assert_eq!(fs::read(path).unwrap(), b"new");
    }

    // 遇到另一次保存持有的锁时不能退回替换文件。
    #[test]
    fn locked_document_is_untouched() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("note.txt");
        fs::write(&path, b"old").unwrap();
        let lock = File::options().read(true).write(true).open(&path).unwrap();
        lock.try_lock().unwrap();
        assert!(matches!(
            save_document(&path, b"new", Some(dir.path())),
            Err(WriteError::FileLocked { .. })
        ));
        drop(lock);
        assert_eq!(fs::read(path).unwrap(), b"old");
    }

    // 模拟部分内容落盘后失败，验证原文和原始长度均能恢复。
    #[test]
    fn failed_overwrite_restores_original() {
        let mut file = tempfile::tempfile().unwrap();
        file.write_all(b"old").unwrap();
        file.rewind().unwrap();
        let error = overwrite_with_backup(&mut file, |file| {
            file.write_all(b"partial")?;
            Err(std::io::ErrorKind::StorageFull.into())
        })
        .unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::StorageFull);
        file.rewind().unwrap();
        let mut actual = Vec::new();
        file.read_to_end(&mut actual).unwrap();
        assert_eq!(actual, b"old");
    }
}
