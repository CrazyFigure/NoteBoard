import * as ipc from '../../core/ipc/commands';
import { joinPath } from '../explorer/pathUtils';
import { ARCHIVE_ENTRY_LIMIT, ARCHIVE_FILE_LIMIT, ARCHIVE_TOTAL_LIMIT, validArchiveName, validateArchivePath } from './archivePaths';
import type { NoteImportPlan } from './noteImportTypes';

/** 同名目录默认加编号，导入始终进入新目录，保留现有笔记。 */
export async function suggestImportFolder(folder: string, name: string): Promise<string> {
  const existing = new Set((await ipc.readDir(folder, true)).map((entry) => entry.name.normalize('NFC').toLowerCase()));
  let candidate = name;
  for (let index = 2; existing.has(candidate.normalize('NFC').toLowerCase()); index++) {
    const suffix = ` (${index})`;
    let prefix = name;
    while (!validArchiveName(prefix + suffix)) prefix = Array.from(prefix).slice(0, -1).join('');
    candidate = prefix + suffix;
  }
  return candidate;
}

/** 先完整写入同目录下的临时目录，写入成功才将其发布成用户选择的目录名。 */
export async function saveImportedNotes(
  folder: string,
  name: string,
  plan: NoteImportPlan,
  onFileWritten?: (count: number) => void,
): Promise<void> {
  if (!validArchiveName(name) || name.startsWith('.')) throw new Error('请输入有效的文件夹名称');
  const destination = joinPath(folder, name);
  if ((await ipc.pathExists(destination)).exists) throw new Error('已存在同名文件或文件夹，请换一个名称');
  if (plan.files.length + plan.directories.length > ARCHIVE_ENTRY_LIMIT) throw new Error('导入包包含太多文件');
  for (const path of [...plan.directories, ...plan.files.map((file) => file.path)]) validateArchivePath(path);

  // getRandomValues 也可在用户通过普通 HTTP 访问内部部署时使用。
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
  const temporaryName = `.nb-import-${id}`;
  const temporary = joinPath(folder, temporaryName);
  await ipc.createDir(folder, temporaryName);
  try {
    for (const relative of plan.directories) {
      const parts = relative.split('/');
      const child = parts.pop()!;
      await ipc.createDir(parts.reduce(joinPath, temporary), child);
    }
    let total = 0;
    let writtenFiles = 0;
    for (const file of plan.files) {
      const bytes = await file.read();
      total += bytes.length;
      if (bytes.length !== file.size || bytes.length > ARCHIVE_FILE_LIMIT || total > ARCHIVE_TOTAL_LIMIT) {
        throw new Error(`文件尺寸无效：${file.path}`);
      }
      const result = await ipc.writeNoteArchiveFile(file.path.split('/').reduce(joinPath, temporary), bytes);
      if (!result.ok) throw new Error(`无法写入 ${file.path}`);
      // 仅在写入成功后推进计数，目录创建与最终发布由原有事务流程完成。
      writtenFiles += 1;
      onFileWritten?.(writtenFiles);
    }
    await ipc.renamePath(temporary, destination);
  } catch (error) {
    // 只清理本次创建且尚未发布的目录，回收失败把路径明确告诉用户。
    try { await ipc.moveToTrash(temporary); }
    catch { throw new Error(`${String(error)}。清理导入临时目录失败：${temporary}`); }
    throw error;
  }
}
