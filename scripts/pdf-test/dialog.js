export async function save({ defaultPath }) {
  return defaultPath;
}

// 真实编辑器的导入功能可能引用该接口，测试只允许导出。
export function open() {
  throw new Error('导出测试不应触发打开文件');
}
