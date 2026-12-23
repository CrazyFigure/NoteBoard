import type { CSSProperties } from 'react';

const ellipsis: CSSProperties = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

/** 与文件树重命名规则一致，只拆最后一个点。目录、隐藏文件的前导点及末尾空扩展名按普通名称处理。 */
export function FileNameLabel({ name, isDir, style }: { name: string; isDir?: boolean; style?: CSSProperties }) {
  const dot = isDir ? -1 : name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) {
    return <span style={{ ...ellipsis, ...style }}>{name}</span>;
  }

  // 主名让出扩展名所需的实际宽度，随侧栏拖动、字体缩放和标签宽度实时调整。
  return (
    <span style={{ display: 'flex', minWidth: 0, overflow: 'hidden', ...style }}>
      <span style={ellipsis}>{name.slice(0, dot)}</span>
      <span style={{ ...ellipsis, flexShrink: 0, maxWidth: '100%' }}>{name.slice(dot)}</span>
    </span>
  );
}
