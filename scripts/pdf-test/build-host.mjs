// Cargo example 不继承 Tauri 主程序的 Windows 通用控件 v6 清单，需显式链接。
import { execFileSync } from 'node:child_process';
const args = ['rustc', '--manifest-path', 'src-tauri/Cargo.toml', '--example', 'pdf_export'];
if (process.platform === 'win32') args.push('--', '-C', 'link-arg=/MANIFEST:EMBED', '-C',
  "link-arg=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'");
execFileSync('cargo', args, { stdio: 'inherit' });
