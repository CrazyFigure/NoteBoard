import { markdownLanguage } from '@codemirror/lang-markdown';
import { scanImageRefs } from '../editor-md/imageRefs';
import { extractWikiLinks } from '../wikilink/wikiLinkSyntax';

/** 保留原地址的源码偏移，迁移时只替换目标，保留标题、引号、表格和其他正文。 */
export interface MarkdownDestination {
  from: number;
  to: number;
  value: string;
  type: 'link' | 'media' | 'wiki' | 'wiki-embed';
}

/** 解析链接、引用式链接、原生媒体及双链，代码示例和 front matter 不参与附件发现。 */
export function scanMarkdownDestinations(source: string): MarkdownDestination[] {
  const tree = markdownLanguage.parser.parse(source);
  const metadataEnd = /^(?:\uFEFF)?---[ \t]*\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(source)?.[0].length ?? 0;
  const results: MarkdownDestination[] = [];
  const protectedRanges = new Set(['FencedCode', 'CodeBlock', 'InlineCode', 'Comment', 'CommentBlock']);
  const canScan = (from: number) => {
    if (from < metadataEnd) return false;
    for (let node = tree.resolveInner(from, 1); node; ) {
      if (protectedRanges.has(node.name)) return false;
      if (!node.parent) break;
      node = node.parent;
    }
    return true;
  };

  for (const ref of scanImageRefs(source)) {
    if (canScan(ref.from)) results.push({ from: ref.from, to: ref.to, value: ref.src, type: 'media' });
  }
  const imageStarts = new Set(results.map((ref) => ref.from));
  tree.iterate({ enter(node) {
    if (node.to <= metadataEnd || protectedRanges.has(node.name)) return false;
    if (node.name === 'URL' && ['Link', 'Image', 'LinkReference'].includes(node.node.parent?.name ?? '') && !imageStarts.has(node.from)) {
      const raw = source.slice(node.from, node.to);
      results.push({
        from: node.from, to: node.to,
        value: raw.replace(/^<([\s\S]*)>$/, '$1').replace(/\\([()[\]\\])/g, '$1').replace(/&amp;/g, '&'),
        type: node.node.parent?.name === 'Image' ? 'media' : 'link',
      });
    } else if (node.name === 'HTMLTag' || node.name === 'HTMLBlock') {
      // 思源和 NoteBoard 可将原生影音或带尺寸的图片写成 HTML。
      const html = source.slice(node.from, node.to);
      for (const tag of html.matchAll(/<!--[\s\S]*?-->|<(audio|video|source|img|a)\b[^>]*>/gi)) {
        if (!tag[1]) continue;
        for (const attr of tag[0].matchAll(/\s(src|srcset|href|poster)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) {
          const value = attr[2] ?? attr[3] ?? attr[4];
          const from = node.from + tag.index + attr.index + attr[0].length - value.length - (attr[4] === undefined ? 1 : 0);
          if (attr[1].toLowerCase() === 'srcset') {
            // 保留 1x、2x 或宽度描述；data URL 本身有逗号，按完整地址消费。
            for (const image of value.matchAll(/(?:^|,)\s*(data:[^\s]+|[^,\s]+)/gi)) {
              const offset = from + image.index + image[0].length - image[1].length;
              results.push({ from: offset, to: offset + image[1].length, value: image[1], type: 'media' });
            }
          } else if (!imageStarts.has(from)) {
            results.push({ from, to: from + value.length, value: value.replace(/&amp;/g, '&'), type: tag[1].toLowerCase() === 'a' ? 'link' : 'media' });
          }
        }
      }
    }
  } });
  for (const wiki of extractWikiLinks(source)) {
    if (canScan(wiki.from)) results.push({ from: wiki.from, to: wiki.to, value: wiki.inner, type: wiki.embed ? 'wiki-embed' : 'wiki' });
  }
  // 嵌套链接可能有多个地址，倒序替换时只处理互不重叠的源码片段。
  return results.sort((a, b) => b.from - a.from || b.to - a.to);
}

/** 按源码偏移替换地址，避免重新序列化整篇笔记。 */
export function rewriteMarkdownDestinations(source: string, edits: Array<{ from: number; to: number; text: string }>): string {
  const parts: string[] = [];
  let end = source.length;
  for (const { from, to, text } of edits) {
    if (to > end) continue;
    parts.push(source.slice(to, end), text);
    end = from;
  }
  parts.push(source.slice(0, end));
  return parts.reverse().join('');
}
