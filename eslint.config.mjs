import eslint from '@eslint/js';
import tseslint from '@typescript-eslint/eslint-plugin';
import tsParser from '@typescript-eslint/parser';
// 🔴 修复既有配置缺陷：TS 文件在 WebView（浏览器）运行时使用 window/document 等
//    全局；此前未声明 browser globals 导致全量 no-undef 误报。
import globals from 'globals';

// ESLint 9 使用 Flat Config；这里集中定义项目源码、测试和 Node 脚本的检查边界。
const nodeGlobals = {
  AbortSignal: 'readonly',
  Buffer: 'readonly',
  URL: 'readonly',
  console: 'readonly',
  fetch: 'readonly',
  process: 'readonly',
  setTimeout: 'readonly',
  clearTimeout: 'readonly',
  setInterval: 'readonly',
  clearInterval: 'readonly',
  structuredClone: 'readonly',
};

export default [
  {
    // 构建产物、依赖和 Rust 工程不属于前端 JavaScript 静态检查范围。
    ignores: ['dist/**', 'dist-web/**', 'plugins/dist/**', '**/node_modules/**', 'src-tauri/**', 'coverage/**', 'test-results/**', 'tools/**'],
  },
  {
    // JavaScript 配置和脚本使用 ESLint 核心推荐规则，并声明 Node 运行时全局变量。
    files: ['**/*.{js,mjs,cjs}'],
    ...eslint.configs.recommended,
    languageOptions: {
      ...eslint.configs.recommended.languageOptions,
      globals: nodeGlobals,
    },
  },
  {
    // 官方查看器和工作台模块运行于浏览器，构建脚本继续使用 Node 全局。
    files: ['plugins/{shared,word,excel,powerpoint,pdf,cad,epub,notability,goodnotes,workbench,note-import}/**/*.mjs'],
    languageOptions: { globals: globals.browser },
  },
  {
    // 插件测试在 Node 中通过 jsdom 提供浏览器接口，同时保留脚本的 Node 全局声明。
    files: ['plugins/test/**/*.test.mjs'],
    languageOptions: { globals: globals.browser },
  },
  {
    // TypeScript 由 typescript-eslint 解析器处理，启用其不依赖类型信息的推荐规则。
    files: ['**/*.{ts,tsx,mts,cts}'],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
      },
      // 前端源码运行于 WebView2（浏览器全局）与 Node 脚本环境（vitest 配置等）
      globals: {
        ...globals.browser,
        ...globals.node,
      },
    },
    plugins: {
      '@typescript-eslint': tseslint,
    },
    rules: {
      ...eslint.configs.recommended.rules,
      ...tseslint.configs['flat/recommended'][1].rules,
      ...tseslint.configs['flat/recommended'][2].rules,
      // 下划线前缀表示刻意忽略的参数或解构字段，常用于清理第三方运行时状态。
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
        },
      ],
    },
  },
];
