// NoteBoard 文件读取 — 编码探测 + 行尾符探测
// FR-210: UTF-8（含 BOM）/ GBK 自动识别
// FR-211: CRLF / LF 自动识别

use crate::dto::{Encoding, Eol};
use std::fs;
use std::io::Read;
use std::path::Path;

/// 文件读取结果
pub struct FileReadResult {
    pub content: String,
    pub encoding: Encoding,
    pub eol: Eol,
    pub size: u64,
    pub mtime: i64,
    pub readonly: bool,
}

/// Office 按格式限制原文件大小；PDF 的整文件兼容入口仍为 50 MiB，大 PDF 走分块入口。
pub fn preview_file_limit(path: &Path) -> u64 {
    match path.extension().and_then(|ext| ext.to_str()).unwrap_or_default().to_ascii_lowercase().as_str() {
        "doc" | "docx" | "xls" | "xlsx" => 100 * 1024 * 1024,
        "ppt" | "pptx" => 512 * 1024 * 1024,
        _ => 50 * 1024 * 1024,
    }
}

/// 从同一文件句柄校验格式、普通文件和大小，避免先检查路径再读取另一个文件。
fn open_preview_file(path: &Path) -> Result<fs::File, String> {
    if crate::dto::kind_from_path(&path.to_string_lossy()).0 != crate::dto::DocumentKind::Preview {
        return Err("此入口仅用于插件查看的文档".into());
    }
    let file = fs::File::open(path).map_err(|e| e.to_string())?;
    let metadata = file.metadata().map_err(|e| e.to_string())?;
    let limit = preview_file_limit(path);
    if !metadata.is_file() || metadata.len() > limit {
        return Err(format!("查看文件须为 {} MB 以内的普通文件", limit / 1024 / 1024));
    }
    Ok(file)
}

/// Office 解析需要完整字节；有界读取阻止文件在校验后持续增长而突破内存预算。
pub fn read_preview_bytes(path: &Path) -> Result<Vec<u8>, String> {
    let file = open_preview_file(path)?;
    let limit = preview_file_limit(path);
    let mut bytes = Vec::with_capacity(file.metadata().map_err(|e| e.to_string())?.len().min(limit) as usize);
    file.take(limit + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    if bytes.len() as u64 > limit { return Err("文件读取期间超过大小上限，请重新打开".into()); }
    Ok(bytes)
}

/// XMind 按原始二进制读取，不经过文本编码探测；后续格式校验与风险确认由导入流程统一执行。
pub fn read_xmind_bytes(path: &Path) -> Result<Vec<u8>, String> {
    // 此入口只服务 XMind，避免为了资源管理器打开而扩大文件插件的全局路径权限。
    if !path
        .extension()
        .and_then(|value| value.to_str())
        .is_some_and(|value| value.eq_ignore_ascii_case("xmind"))
    {
        return Err("此读取入口仅支持 .xmind 文件".to_string());
    }
    fs::read(path).map_err(|error| format!("读取 XMind 文件失败: {}", error))
}

/// 与网页文件接口统一单文件上限，归档只读取用户选择范围内的普通文件。
pub fn read_note_archive_bytes(path: &Path, root: &Path) -> Result<Vec<u8>, String> {
    const LIMIT: u64 = 50 * 1024 * 1024;
    let root = dunce::canonicalize(root).map_err(|e| e.to_string())?;
    let target = dunce::canonicalize(path).map_err(|e| e.to_string())?;
    let meta = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !meta.is_file() || target == root || !target.starts_with(&root) {
        return Err("文件不在可导出的目录范围内，或不是普通文件".into());
    }
    let file = fs::File::open(target).map_err(|e| e.to_string())?;
    let size = file.metadata().map_err(|e| e.to_string())?.len();
    if size > LIMIT {
        return Err("文件超过 50 MB 上限".into());
    }
    let mut bytes = Vec::with_capacity(size as usize);
    file.take(LIMIT + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    if bytes.len() as u64 > LIMIT {
        return Err("文件读取期间超过 50 MB 上限".into());
    }
    Ok(bytes)
}

#[cfg(test)]
#[test]
fn note_archive_preserves_binary_and_refuses_files_outside_its_read_root() {
    let base = tempfile::tempdir().unwrap();
    let root = base.path().join("笔记");
    fs::create_dir(&root).unwrap();
    let file = root.join("附件.pdf");
    let outside = base.path().join("外部附件.pdf");
    let bytes = [0xff, 0, 0x14];
    fs::write(&file, bytes).unwrap();
    fs::write(&outside, bytes).unwrap();
    assert_eq!(read_note_archive_bytes(&file, &root).unwrap(), bytes);
    assert!(read_note_archive_bytes(&outside, &root).is_err());
    assert!(read_note_archive_bytes(&root, &root).is_err());
}

/// 读取文件并探测编码与行尾符
pub fn read_file(path: &Path) -> Result<FileReadResult, String> {
    let metadata = fs::metadata(path).map_err(|e| format!("无法读取文件信息: {}", e))?;

    let size = metadata.len();
    let mtime = metadata
        .modified()
        .map(|t| t.duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as i64)
        .unwrap_or(0);
    let readonly = metadata.permissions().readonly();

    // 读取原始字节
    let mut file = fs::File::open(path).map_err(|e| format!("无法打开文件: {}", e))?;
    let mut bytes = Vec::with_capacity(size as usize);
    file.read_to_end(&mut bytes).map_err(|e| format!("读取文件失败: {}", e))?;

    // 探测编码
    let (content, encoding) = decode_bytes(&bytes);

    // 探测行尾符
    let eol = detect_eol(&content);

    Ok(FileReadResult {
        content,
        encoding,
        eol,
        size,
        mtime,
        readonly,
    })
}

/// 解码字节数组：自动探测 UTF-8 BOM / UTF-8 / GBK
pub fn decode_bytes(bytes: &[u8]) -> (String, Encoding) {
    // 检查 BOM
    if bytes.len() >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF {
        // UTF-8 BOM
        let content = String::from_utf8_lossy(&bytes[3..]).to_string();
        return (content, Encoding::Utf8Bom);
    }

    // 尝试 UTF-8
    if let Ok(s) = std::str::from_utf8(bytes) {
        return (s.to_string(), Encoding::Utf8);
    }

    // 尝试 GBK（用 chardetng 探测）
    let mut detector = chardetng::EncodingDetector::new();
    detector.feed(bytes, true);
    let enc = detector.guess(None, true);

    // 如果探测到是 GBK 或类似中文编码
    if enc == encoding_rs::GBK || enc == encoding_rs::GB18030 {
        let (cow, _, _) = encoding_rs::GBK.decode(bytes);
        return (cow.to_string(), Encoding::Gbk);
    }

    // 兜底：用 chardetng 探测的编码
    let (cow, _, _) = enc.decode(bytes);
    (cow.to_string(), Encoding::Utf8)
}

/// 探测行尾符
fn detect_eol(content: &str) -> Eol {
    let has_crlf = content.contains("\r\n");
    let has_lf = content.contains('\n') && !has_crlf;
    let lf_count = content.matches('\n').count();
    let crlf_count = content.matches("\r\n").count();

    if crlf_count > 0 && crlf_count >= lf_count - crlf_count {
        Eol::Crlf
    } else if has_lf {
        Eol::Lf
    } else if has_crlf {
        Eol::Crlf
    } else {
        // 新建文件默认 CRLF（FR-211）
        Eol::Crlf
    }
}

/// 检查文件是否是文本（非二进制）
pub fn is_text_file(path: &Path) -> Result<bool, String> {
    let mut file = fs::File::open(path).map_err(|e| format!("无法打开文件: {}", e))?;
    let mut buf = [0u8; 8192];
    let n = file.read(&mut buf).map_err(|e| format!("读取文件失败: {}", e))?;

    if n == 0 {
        return Ok(true); // 空文件视为文本
    }

    // 检查是否含 NUL 字节
    Ok(!buf[..n].contains(&0x00))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_office_preview_limits_and_binary_read() {
        let directory = tempfile::tempdir().unwrap();
        // 大小边界只检查句柄元信息，测试不分配 512 MiB 正文。
        for (ext, mb) in [("doc",100),("DOCX",100),("xls",100),("XLSX",100),("ppt",512),("PPTX",512),("pdf",50),("epub",50)] {
            let path = directory.path().join(format!("document.{}", ext));
            let file = fs::File::create(&path).unwrap();
            let limit = mb * 1024 * 1024;
            assert_eq!(preview_file_limit(&path), limit);
            file.set_len(limit).unwrap();
            assert!(open_preview_file(&path).is_ok());
            file.set_len(limit + 1).unwrap();
            assert!(open_preview_file(&path).is_err());
            drop(file);
            fs::write(&path, [80,75,0,255]).unwrap();
            assert_eq!(read_preview_bytes(&path).unwrap(), [80,75,0,255]);
        }
        assert!(read_preview_bytes(&directory.path().join("not-preview.txt")).is_err());
    }

    #[test]
    fn test_read_xmind_preserves_binary_and_source() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("导图.XMIND");
        let bytes = [b'P', b'K', 0, 255, 128, b'\n'];
        fs::write(&path, bytes).unwrap();
        assert_eq!(read_xmind_bytes(&path).unwrap(), bytes);
        assert_eq!(fs::read(&path).unwrap(), bytes);
        assert!(read_xmind_bytes(&directory.path().join("other.txt")).is_err());
        assert!(read_xmind_bytes(&directory.path().join("missing.xmind")).is_err());
    }

    #[test]
    fn test_decode_utf8_bom() {
        let bytes = [0xEF, 0xBB, 0xBF, b'h', b'i'];
        let (s, enc) = decode_bytes(&bytes);
        assert_eq!(s, "hi");
        assert_eq!(enc, Encoding::Utf8Bom);
    }

    #[test]
    fn test_decode_utf8() {
        let bytes = b"hello world";
        let (s, enc) = decode_bytes(bytes);
        assert_eq!(s, "hello world");
        assert_eq!(enc, Encoding::Utf8);
    }

    #[test]
    fn test_detect_eol_crlf() {
        assert_eq!(detect_eol("line1\r\nline2\r\n"), Eol::Crlf);
    }

    #[test]
    fn test_detect_eol_lf() {
        assert_eq!(detect_eol("line1\nline2\n"), Eol::Lf);
    }
}
