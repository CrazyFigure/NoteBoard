import type { scanMarkdownDestinations, rewriteMarkdownDestinations } from './markdownDestinations';

/** 源文件树与 ZIP 都只向插件提供本次用户选择的内容。 */
export type NoteImportSource =
  | { format: 'obsidian'; name: string; folder: Array<{ path: string; size: number; read: () => Promise<Uint8Array> }> }
  | { format: 'obsidian' | 'siyuan'; archive: Pick<File, 'name' | 'size' | 'arrayBuffer'> };

/** 预览与写入使用同一份计划，附件延迟解压，避免预览时将整个库读入内存。 */
export interface NoteImportPlan {
  name: string;
  notes: number;
  attachments: number;
  directories: string[];
  files: Array<{ path: string; size: number; read: () => Promise<Uint8Array> }>;
  warnings: string[];
}

/** 插件处理来源格式，路径选择、预览和落盘权限由宿主负责。 */
export interface NoteImportPlugin {
  prepareNoteImport: (
    source: NoteImportSource,
    markdown: { scan: typeof scanMarkdownDestinations; rewrite: typeof rewriteMarkdownDestinations },
  ) => Promise<NoteImportPlan>;
}
