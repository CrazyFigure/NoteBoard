//! 外观资源与平台强调色。文件名只允许随机标识，不接收任意路径。
use std::path::PathBuf;
use tauri::ipc::{InvokeBody, Request, Response};

const MAX_BYTES: usize = 4 * 1024 * 1024;

fn wallpaper_path(id: &str) -> Result<PathBuf, String> {
    if id.len() != 32 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("无效的背景图片标识".into());
    }
    Ok(super::app_data_dir()
        .join("wallpapers")
        .join(format!("{id}.img")))
}

fn wallpaper_bytes(body: &InvokeBody) -> Result<std::borrow::Cow<'_, [u8]>, String> {
    // Android 的 postMessage 不支持原始二进制。用临时 Base64 传输，
    // 避免一张图片展开成数百万个 serde_json::Value。桌面协议回退时也兼容数字数组。
    let decoded = match body {
        InvokeBody::Raw(data) => return Ok(std::borrow::Cow::Borrowed(data)),
        InvokeBody::Json(value) if value.is_object() => {
            use base64::Engine;
            let encoded = value["encoded"].as_str().ok_or("缺少图片数据")?;
            if encoded.len() > (MAX_BYTES + 32).div_ceil(3) * 4 {
                return Err("图片过大".into());
            }
            base64::engine::general_purpose::STANDARD
                .decode(encoded)
                .map_err(|_| "图片数据无效")?
        }
        other => crate::ipc_body::body_bytes(other).ok_or("需要二进制图片")?,
    };
    Ok(std::borrow::Cow::Owned(decoded))
}

/// 原始消息前 32 字节是标识，余下为浏览器已缩小并重新编码的静态图。
#[tauri::command]
pub async fn save_wallpaper(request: Request<'_>) -> Result<(), String> {
    let body = wallpaper_bytes(request.body())?;
    if !(44..=MAX_BYTES + 32).contains(&body.len()) {
        return Err("图片大小超出限制".into());
    }
    let (id, data) = body.split_at(32);
    let path = wallpaper_path(std::str::from_utf8(id).map_err(|e| e.to_string())?)?;
    if !(data.starts_with(b"RIFF") && &data[8..12] == b"WEBP"
        || data.starts_with(&[0xff, 0xd8, 0xff])
        || data.starts_with(b"\x89PNG\r\n\x1a\n"))
    {
        return Err("不支持的图片格式".into());
    }
    std::fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    crate::fsio::write::atomic_write(&path, data).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn read_wallpaper(id: String) -> Result<Response, String> {
    use std::io::Read;
    let file = std::fs::File::open(wallpaper_path(&id)?).map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    file.take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() > MAX_BYTES {
        return Err("背景文件过大".into());
    }
    Ok(Response::new(bytes))
}

#[tauri::command]
pub async fn remove_wallpaper(id: String) -> Result<(), String> {
    match std::fs::remove_file(wallpaper_path(&id)?) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

/// 桌面命令在主线程读取 AppKit / GTK，Android 插件调用单独走异步命令。
#[cfg(not(target_os = "android"))]
#[tauri::command]
pub fn system_accent(_window: tauri::WebviewWindow) -> Option<String> {
    #[cfg(windows)]
    {
        // Windows DWM 强调色按 ABGR 排列。
        let key = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER)
            .open_subkey(r"Software\Microsoft\Windows\DWM")
            .ok()?;
        let [r, g, b, _] = key.get_value::<u32, _>("AccentColor").ok()?.to_le_bytes();
        return Some(format!("#{r:02x}{g:02x}{b:02x}"));
    }
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::{NSColor, NSColorSpace};
        let c =
            NSColor::controlAccentColor().colorUsingColorSpace(&NSColorSpace::sRGBColorSpace())?;
        return Some(rgb(c.redComponent(), c.greenComponent(), c.blueComponent()));
    }
    #[cfg(target_os = "linux")]
    {
        use gtk::prelude::*;
        let style = _window.gtk_window().ok()?.style_context();
        let c = style
            .lookup_color("accent_color")
            .or_else(|| style.lookup_color("theme_selected_bg_color"))?;
        return Some(rgb(c.red(), c.green(), c.blue()));
    }
    #[cfg(target_os = "ios")]
    None
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn rgb(r: f64, g: f64, b: f64) -> String {
    let [r, g, b] = [r, g, b].map(|v| (v.clamp(0., 1.) * 255.).round() as u8);
    format!("#{r:02x}{g:02x}{b:02x}")
}

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn system_accent(app: tauri::AppHandle) -> Option<String> {
    use tauri::Manager;
    let bridge = app.try_state::<crate::mobile_bridge::NbMobile<tauri::Wry>>()?;
    let result = bridge
        .0
        .run_mobile_plugin::<serde_json::Value>("systemAccent", ())
        .ok()?;
    Some(result["accent"].as_str()?.to_owned())
}

/// 用户显式导入才发起请求，禁用自动跳转以免自定义认证头泄漏给其他域名。
#[tauri::command]
pub async fn download_wallpaper(
    url: String,
    headers: Vec<(String, String)>,
) -> Result<Response, String> {
    use reqwest::header::{HeaderMap, HeaderName, HeaderValue, LOCATION};
    use std::time::Duration;
    const LIMIT: usize = 16 * 1024 * 1024;
    let mut target = url::Url::parse(&url).map_err(|_| "图片链接无效")?;
    let mut custom = HeaderMap::new();
    if headers.len() > 16 {
        return Err("最多填写 16 个请求头".into());
    }
    for (key, value) in headers {
        let name = HeaderName::from_bytes(key.as_bytes()).map_err(|_| "请求头名称无效")?;
        if matches!(
            name.as_str(),
            "host"
                | "connection"
                | "content-length"
                | "transfer-encoding"
                | "upgrade"
                | "accept-encoding"
                | "proxy-authorization"
                | "te"
                | "trailer"
                | "expect"
        ) || value.len() > 8192
        {
            return Err("请求头不受支持或过长".into());
        }
        custom.insert(
            name,
            HeaderValue::from_str(&value).map_err(|_| "请求头内容无效")?,
        );
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("NoteBoard")
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|_| "无法初始化图片请求")?;
    for _ in 0..=4 {
        if !matches!(target.scheme(), "http" | "https")
            || !target.username().is_empty()
            || target.password().is_some()
        {
            return Err("请填写不含账号密码的 HTTP(S) 图片链接".into());
        }
        if target.scheme() != "https"
            && custom.keys().any(|key| {
                !matches!(
                    key.as_str(),
                    "accept" | "referer" | "user-agent" | "origin" | "accept-language"
                )
            })
        {
            return Err("带认证信息的图片请使用 HTTPS".into());
        }
        let mut res = client
            .get(target.clone())
            .headers(custom.clone())
            .send()
            .await
            .map_err(|_| "连接图片服务器失败")?;
        if res.status().is_redirection() {
            let next = res
                .headers()
                .get(LOCATION)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| target.join(v).ok())
                .ok_or("图片重定向无效")?;
            if target.scheme() == "https" && next.scheme() != "https" {
                return Err("拒绝不安全的跳转".into());
            }
            if target.origin() != next.origin() {
                custom.clear();
            }
            target = next;
            continue;
        }
        if !res.status().is_success() {
            return Err(format!("下载图片失败（HTTP {}）", res.status().as_u16()));
        }
        if res.content_length().unwrap_or(0) > LIMIT as u64 {
            return Err("图片不能超过 16 MB".into());
        }
        let mut data = Vec::new();
        while let Some(chunk) = res.chunk().await.map_err(|_| "读取图片失败")? {
            if data.len() + chunk.len() > LIMIT {
                return Err("图片不能超过 16 MB".into());
            }
            data.extend_from_slice(&chunk);
        }
        return Ok(Response::new(data));
    }
    Err("图片重定向次数过多".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn wallpaper_ids_are_not_paths() {
        assert!(wallpaper_path(&"a".repeat(32)).is_ok());
        for id in ["", "../settings.json", "1234567890abcdef1234567890abcde/"] {
            assert!(wallpaper_path(id).is_err());
        }
    }

    #[test]
    fn desktop_and_android_transfer_the_same_bytes() {
        let raw = InvokeBody::Raw(vec![0, 137, 255]);
        let android = InvokeBody::Json(serde_json::json!({"encoded":"AIn/"}));
        let fallback = InvokeBody::Json(serde_json::json!([0, 137, 255]));
        assert_eq!(
            wallpaper_bytes(&raw).unwrap(),
            wallpaper_bytes(&android).unwrap()
        );
        assert_eq!(
            wallpaper_bytes(&raw).unwrap(),
            wallpaper_bytes(&fallback).unwrap()
        );
        assert!(wallpaper_bytes(&InvokeBody::Json(serde_json::json!({"encoded":"%%"}))).is_err());
    }

    #[test]
    fn reject_insecure_headers_before_sending() {
        // 非法配置在网络请求前就必须失败，报错也不能包含认证值。
        for (target, key) in [
            ("http://example.invalid", "Authorization"),
            ("https://example.invalid", "Host"),
            ("file:///test", "Accept"),
        ] {
            let error = tauri::async_runtime::block_on(download_wallpaper(
                target.into(),
                vec![(key.into(), "private-value".into())],
            ))
            .err()
            .unwrap();
            assert!(!error.contains("private-value"));
            assert!(!error.contains("连接图片服务器失败"));
        }
    }

    #[test]
    fn appearance_round_trips_without_changing_legacy_defaults() {
        let old: super::super::AppearanceSettings = serde_json::from_str("{}").unwrap();
        assert!(old.personalization.is_none());
        let data = serde_json::json!({"themeMode":"schedule","systemLightTheme":"paper","systemDarkTheme":"dusk",
          "personalization":{"darkAt":"21:15","paper":{"kind":"grid","spacing":28}}});
        let settings: super::super::AppearanceSettings =
            serde_json::from_value(data.clone()).unwrap();
        assert_eq!(serde_json::to_value(settings).unwrap(), data);
    }
}
