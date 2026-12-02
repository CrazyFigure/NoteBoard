import { create } from 'zustand';
import { isSharedPath } from '../account/accountState';
import { isTransferInternal } from './archivePaths';

interface FolderTransferTarget {
  folder: string;
  workspace: string | null;
  refresh: () => Promise<void>;
}

/** 桌面、触屏及文件树右键菜单共用一份文件夹操作。 */
export const useFolderTransferStore = create<{ target: FolderTransferTarget | null }>(() => ({ target: null }));

/** 共享聚合节点与程序内部目录没有可导出的用户文件树。 */
export function canTransferFolder(folder: string): boolean {
  const parts = folder.split(/[/\\]/).filter(Boolean);
  return !(isSharedPath(folder) && parts.length < 3) && !parts.some(isTransferInternal);
}

/** 绑定用户操作时选中的目录，切换资源管理器不会变更正在预览的目标。 */
export function showFolderTransfer(folder: string, workspace: string | null, refresh: () => Promise<void>): void {
  if (canTransferFolder(folder)) useFolderTransferStore.setState({ target: { folder, workspace, refresh } });
}
