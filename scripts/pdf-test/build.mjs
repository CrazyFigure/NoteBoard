// 沿用生产导出逻辑，只替换需要手动操作的另存为对话框。
import { build } from 'vite';
import { resolve } from 'node:path';
await build({
  configFile: false,
  publicDir: false,
  esbuild: { jsx: 'automatic' },
  // 只在测试构建记录进入真实 IPC 的时间，不在产品中添加日志。
  plugins: [{
    name: 'measure-print',
    transform(code, id) {
      if (id.endsWith('/src/features/export/markdownPdfExport.ts')) {
        return code.replace('await ipc.printWindowToPdf(', 'window.reportPrint(); window.printStart = performance.now(); await ipc.printWindowToPdf(');
      }
    },
  }],
  define: { __NB_TARGET_PLATFORM__: JSON.stringify(process.platform), 'process.env.NODE_ENV': '"production"' },
  resolve: { alias: { '@': resolve('src'), '@tauri-apps/plugin-dialog': resolve('scripts/pdf-test/dialog.js') } },
  build: {
    target: 'esnext',
    outDir: 'test-results/pdf-site',
    lib: { entry: 'scripts/pdf-test/sample.js', formats: ['es'], fileName: () => 'sample.js', cssFileName: 'sample' },
  },
});
