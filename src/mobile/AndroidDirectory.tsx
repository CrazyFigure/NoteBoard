// Android 系统目录选择器返回 content://，备份和暂存需要能长期直接读写的文件系统路径。
import { useEffect, useState } from 'react';
import { Folder, FolderOpen } from 'lucide-react';
import * as ipc from '../core/ipc/commands';
import type { FileTreeNode } from '../core/ipc/types';
import { dirnameOf, isSubPath, joinPath, normalizePath } from '../features/explorer/pathUtils';
import { BottomSheet } from './components';
import { useMobileStore } from './mobileStore';

interface DirectoryProps {
  label: string;
  value: string;
  onSelect: (path: string) => void | Promise<void>;
  /** 仅本地备份传入，未设置同步文件夹时传空字符串。 */
  backupSource?: string;
  /** 先执行设置项自身的范围约束，拒绝时不新建目录。 */
  validate?: (path: string) => string | undefined;
  onReset?: () => Promise<void>;
}

/** 手输与选择共用同一套校验，失败时由当前输入区或面板展示原因。 */
async function prepare(path: string, { validate, backupSource }: DirectoryProps) {
  const message = validate?.(path);
  if (message) throw new Error(message);
  await ipc.prepareMobileDirectory(path, backupSource);
}

/** 输入期间保留已生效配置，确认后才创建并探测目录，避免每输入一个字符就写盘。 */
export function AndroidDirectoryField(props: DirectoryProps) {
  const { label, value, onSelect, onReset } = props;
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? value;
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { setDraft(null); setError(''); }, [value]);

  const apply = async (reset = false) => {
    const path = normalizePath(text);
    setBusy(true);
    try {
      if (reset && onReset) {
        // 默认路径本来就已生效时也要丢弃尚未应用的输入。
        await onReset();
        setDraft(null);
      } else {
        await prepare(path, props);
        await onSelect(path);
        setDraft(null);
      }
      setError('');
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="nb-android-directory">
      <input className="nb-sync-input" type="text" aria-label={label} value={text} disabled={busy}
        placeholder="输入绝对路径或选择文件夹" autoCapitalize="none" spellCheck={false}
        onChange={(event) => { setDraft(event.target.value); setError(''); }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing && text !== value) void apply();
        }} />
      {text !== value && (
        <button type="button" className="nb-btn-primary" disabled={busy || !text.trim()} onClick={() => void apply()}>应用路径</button>
      )}
      <button type="button" className="nb-btn-secondary" disabled={busy} onClick={() => setOpen(true)}>
        <FolderOpen size={14} />选择文件夹
      </button>
      {onReset && <button type="button" className="nb-btn-secondary" disabled={busy} onClick={() => void apply(true)}>恢复默认</button>}
      {error && <small role="alert">{error}</small>}
      {open && <AndroidDirectoryPicker {...props} onClose={() => setOpen(false)}
        onSelect={async (path) => { await onSelect(path); setDraft(null); setError(''); }} />}
    </div>
  );
}

/** 在应用工作区和已授权的手机存储中浏览，目录切换不改变首页位置。 */
export function AndroidDirectoryPicker(props: DirectoryProps & { onClose: () => void }) {
  const { label, value, backupSource, onSelect, onClose } = props;
  const platform = useMobileStore((state) => state.platform);
  const workspace = platform?.defaultWorkspace ?? '';
  const device = platform?.allFilesAccess ? platform.externalRoot : '';
  // 私有备份与「我的笔记」同级，未授权手机存储时也能使用。
  const privateBackup = workspace ? joinPath(dirnameOf(workspace), 'backups') : '';
  const [folder, setFolder] = useState(() => {
    if (isSubPath(device, value) || isSubPath(workspace, value) || (privateBackup && value === privateBackup)) return value;
    return backupSource !== undefined ? device || privateBackup : workspace;
  });
  const [items, setItems] = useState<FileTreeNode[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const root = isSubPath(device, folder) ? device : workspace;
  const parent = dirnameOf(folder);

  useEffect(() => {
    let cancelled = false;
    setItems([]);
    setError('');
    // 私有备份快捷项只在确认时创建，取消不产生目录。
    if (!folder || folder === privateBackup) return;
    void ipc.readDir(folder, false).then((nodes) => {
      if (!cancelled) setItems(nodes.filter((node) => node.isDir && !node.isSymlink));
    }).catch((reason) => { if (!cancelled) setError(String(reason)); });
    return () => { cancelled = true; };
  }, [folder, privateBackup]);

  /** 授权后 MobileShell 在回到前台时刷新平台信息，用户可再次点击手机存储。 */
  const openDevice = async () => {
    if (device) { setFolder(device); return; }
    try {
      await ipc.requestAllFilesAccess();
    } catch (reason) {
      setError(String(reason));
    }
  };

  const confirm = async () => {
    setBusy(true);
    try {
      await prepare(folder, props);
      await onSelect(folder);
      onClose();
    } catch (reason) {
      setError(String(reason));
      setBusy(false);
    }
  };

  return (
    <BottomSheet open title={label} onClose={() => { if (!busy) onClose(); }}>
      <div className="nb-android-directory nb-android-picker">
        {backupSource !== undefined
          ? <button type="button" className="nb-btn-secondary" disabled={busy} onClick={() => setFolder(privateBackup)}>应用内备份</button>
          : <button type="button" className="nb-btn-secondary" disabled={busy} onClick={() => setFolder(workspace)}>我的笔记</button>}
        <button type="button" className="nb-btn-secondary" disabled={busy} onClick={openDevice}>
          {device ? '手机存储' : '授权手机存储'}
        </button>
        {folder !== root && isSubPath(root, parent) && (
          <button type="button" className="nb-btn-secondary" disabled={busy} onClick={() => setFolder(parent)}>上一级</button>
        )}
        <div className="nb-android-path">{folder}</div>
        {folder === privateBackup && <small>卸载应用会删除应用内备份，请另存重要文件。</small>}
        {error && <small role="alert">{error}</small>}
        <button type="button" className="nb-btn-primary" disabled={busy || !folder} onClick={confirm}>选择此文件夹</button>
        <button type="button" className="nb-btn-secondary" disabled={busy} onClick={onClose}>取消</button>
        <div className="nb-m-action-list" key={folder}>
          {items.map((node) => (
            <button type="button" className="nb-m-action" key={node.path} disabled={busy} onClick={() => setFolder(node.path)}>
              <Folder size={18} /><span>{node.name}</span>
            </button>
          ))}
        </div>
      </div>
    </BottomSheet>
  );
}
