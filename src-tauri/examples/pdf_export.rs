// 仅测试程序加载导出样本，不依赖主应用的用户配置、文件选择框和插件。
#[path = "../src/window/print_pdf.rs"]
mod print_pdf;

#[tauri::command]
fn finish(app: tauri::AppHandle, error: String) {
    eprintln!("PDF test: {error}");
    app.exit(i32::from(!error.is_empty()));
}

fn main() {
    eprintln!("启动 PDF 测试宿主");
    let mut context = tauri::generate_context!();
    let window = &mut context.config_mut().app.windows[0];
    window.visible = true;
    window.title = "NoteBoard PDF test".into();
    tauri::Builder::default()
        .on_page_load(|_, payload| eprintln!("测试页面事件：{:?}", payload.event()))
        .invoke_handler(tauri::generate_handler![print_pdf::print_window_to_pdf, finish])
        .run(context)
        .expect("启动 PDF 测试窗口失败");
}
