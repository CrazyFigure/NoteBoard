// 只计算格式转换额外生成的内容。6400 万个 UTF-16 单元在拼接与编码前就可能占用约 128 MiB。
// 按实际展开量保护内存，不限制源正文、原始附件或正常长文本的大小。
export function createExpansionGuard(format: string) {
  let remaining = 64 * 1024 * 1024;
  return (extra: number) => {
    remaining -= Math.max(0, extra);
    if (remaining < 0) throw new Error(`${format} 展开后内容过大，请拆分后导出`);
  };
}
