"""构建 example 和测试网页后运行，使用真实桌面 WebView，不触碰用户文件。"""
import hashlib
import json
import os
import subprocess
import sys
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import psutil
from pypdf import PdfReader

output = Path("test-results", sys.argv[1]).resolve()
output.mkdir(parents=True, exist_ok=True)
samples = ["10", "50", "100", "charts", "charts-long", "mixed", "images", "500", "1024"] + [f"repeat{i}" for i in range(10)]
reports = []


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args):
        super().__init__(*args, directory="test-results/pdf-site")

    def do_GET(self):
        if self.path != "/":
            return super().do_GET()
        print("测试页面已打开", flush=True)
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.end_headers()
        self.wfile.write(f"""<!doctype html><meta charset=utf-8><link rel=stylesheet href=/sample.css>
        <script>window.output={json.dumps(output.as_posix())};window.samples={json.dumps(samples)};
        window.trace=(data)=>fetch('/',{{method:'POST',body:JSON.stringify(data)}});
        window.onerror=(msg,url,line)=>window.trace({{error:String(msg),url,line}});
        window.addEventListener('unhandledrejection',e=>window.trace({{error:String(e.reason)}}));</script>
        <body><script type=module>import('/sample.js').catch(e=>window.trace({{error:String(e)}}));</script>""".encode())

    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        print(data, flush=True)
        if "phase" not in data:
            reports.append(dict(data, rss=memory, peakSoFar=peak))
        self.send_response(200)
        self.end_headers()

    def log_error(self, fmt, *args):
        print(self.path, fmt % args, flush=True)

    def log_message(self, *_):
        pass


# 限定本地回环地址，关闭窗口、超时或异常时同步停止测试服务。
memory = 0
peak = 0
with ThreadingHTTPServer(("127.0.0.1", 1421), Handler) as server:
    threading.Thread(target=server.serve_forever, daemon=True).start()
    exe = "src-tauri/target/debug/examples/pdf_export" + (".exe" if os.name == "nt" else "")
    # 给测试运行分配独立的 WebView2 数据目录，避免与正在使用的桌面应用共享缓存。
    env = dict(os.environ, WEBVIEW2_USER_DATA_FOLDER=str(output / "webview"))
    with subprocess.Popen([exe], env=env) as app:
        try:
            start = time.monotonic()
            process = psutil.Process(app.pid)
            last_report = start
            # 仅在 CI 长时间没有结果时采集测试宿主的主线程调用栈。
            sampled = False
            progress = start
            count = 0
            while app.poll() is None:
                # 基线同样限制磁盘占用，避免有缺陷的原生打印填满 CI 运行器。
                # 首份 10 KiB 纯文本只有数页。对测试中途写出的 PDF 也检查，记录重复页证据。
                if not reports:
                    for f in [output / "10.pdf", *output.glob(".noteboard-pdf-*/print.pdf")]:
                        try:
                            if f.stat().st_size > 16 * 1024**2:
                                with f.open("rb") as stream:
                                    prefix = stream.read(4 * 1024**2)
                                raise RuntimeError(f"首份样本超过 16 MiB，前 4 MiB 内 Page 标记数 {prefix.count(b'/Page')}")
                        except FileNotFoundError:
                            pass
                if any(f.stat().st_size > 512 * 1024**2 for f in output.glob("*.pdf")):
                    raise RuntimeError("单个 PDF 超过 512 MiB，停止测试")
                if time.monotonic() - start > 300 or any("error" in r for r in reports):
                    raise RuntimeError("测试超时或脚本错误")
                try:
                    memory = sum(p.memory_info().rss for p in [process, *process.children(recursive=True)])
                    peak = max(memory, peak)
                except psutil.NoSuchProcess:
                    pass
                if count != len(reports):
                    count, progress = len(reports), time.monotonic()
                if sys.platform == "darwin" and os.environ.get("CI") and not sampled and time.monotonic() - progress > 30:
                    sampled = True
                    subprocess.run(["sample", str(app.pid), "1", "10", "-file", str(output / "stacks.txt")],
                                   timeout=20, check=False)
                if time.monotonic() - last_report > 15:
                    last_report = time.monotonic()
                    sizes = {}
                    for f in output.rglob("*.pdf"):
                        try:
                            sizes[str(f.relative_to(output))] = f.stat().st_size
                        except FileNotFoundError:
                            pass  # 校验结束后临时文件会被原子替换。
                    print("已完成", len(reports), "RSS", memory, "文件大小", sizes, flush=True)
                time.sleep(0.1)
            assert app.returncode == 0 and len(reports) == len(samples), (app.returncode, reports)
        finally:
            if app.poll() is None:
                app.kill()
            server.shutdown()

print("peak RSS", peak)
issues = []
for row in reports:
    name = row["name"]
    path = output / (name + ".pdf")
    pdf = PdfReader(path)
    pages = [page.extract_text() for page in pdf.pages]
    images, fonts, visited, fingerprints = {}, set(), set(), set()

    # Quartz 会把页面内容包在 Form XObject 中，递归检查资源，并按对象编号去重。
    def inspect(resources):
        if "/Font" in resources:
            fonts.update(obj.idnum for obj in resources["/Font"].values())
        if "/XObject" not in resources:
            return
        for obj in resources["/XObject"].values():
            if obj.idnum in visited:
                continue
            visited.add(obj.idnum)
            item = obj.get_object()
            if item.get("/Subtype") == "/Image":
                images[obj.idnum] = [item["/Width"], item["/Height"]]
                fingerprints.add(hashlib.sha256(item.get_data()).digest())
            elif "/Resources" in item:
                inspect(item["/Resources"])

    for page in pdf.pages:
        inspect(page["/Resources"])
    row["duplicateImages"] = len(images) - len(fingerprints)
    row.update(size=path.stat().st_size, pages=len(pages), images=images, fonts=len(fonts),
               chars=[len(text.strip()) for text in pages])
    print(name, row["size"], len(pages), len(fonts), images, flush=True)
    text = "".join("".join(pages).split())
    if text.count("BEGINMARK") != 1 or text.count("ENDMARK") != 1:
        issues.append(name + " 正文不完整")
    if name not in ("images", "mixed") and (not all(row["chars"]) or text.count("123456789") != row["paragraphs"] * 5):
        issues.append(name + " 空白页、重复或缺失正文")
    if name.startswith("charts"):
        groups = len(row["markers"]) // 3
        if row["blocks"] != dict(flows=groups, info=groups, math=groups, maps=groups, placeholders=0):
            issues.append(name + " 图表尚未渲染完成")
    for marker in row.get("markers", []):
        if marker not in text:
            issues.append(name + " 图表缺失 " + marker)
    if name == "50" and (row["size"] > 5 * 1024**2 or row["total"] > 10000):
        issues.append("50 KB 超出体积或时间预算")
    if name == "images" and (not images or max(dim[0] for dim in images.values()) > 1290):
        issues.append("图片尺寸异常")
if any(output.glob(".noteboard-pdf-*")):
    issues.append("临时目录未清理")
if len({r["pages"] for r in reports if r["name"].startswith("repeat")}) != 1:
    issues.append("连续导出分页不稳定")
(output / "report.json").write_text(json.dumps(dict(peak=peak, reports=reports, issues=issues)), encoding="utf8")
if issues and sys.argv[1] != "baseline":
    raise RuntimeError(issues)
