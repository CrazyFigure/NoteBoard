// NoteBoard 🔴 R3-10 外部修改冲突处理编排
//
// ExternalChangeBanner 的“重新加载 / 覆盖磁盘文件”此前只 setExternalStatus(clean)——
// 既不读盘也不写盘，旧正文保留、自动保存保护解除（反例：用户处理链断开）。
// 本模块提供真正的处理链：
//   重新加载 = 确认磁盘内容 → 应用到内核/store（含历史基线重置）→ 解除冲突；
//   覆盖 = 受保护保存（flush 权威内容 → 写队列落盘 → 基线对齐）→ 解除冲突；
//   失败 = 保持冲突状态（不解除保护），可重试。

import * as ipc from '../../core/ipc/commands';
import type { DocumentPayload } from '../../core/ipc/types';
import { useDocumentStore } from '../../stores/documentStore';
import { useWindowStore } from '../../stores/windowStore';
import { getEditorCapabilities } from '../../core/editor/editorRegistry';
import { getBaseline } from '../editor-md/serialize';
import {
  applyDocumentContentAsChange,
  clearDocumentHistory,
  initializeDocumentHistory,
} from '../history/documentHistory';
import { showToast } from '../../stores/toastStore';
import { flushPendingSourceSnapshot, flushPendingVisualSnapshot } from '../editor-md/visualSnapshot';
import { cancelAutoSave, drainDocumentWrites, getSessionGeneration } from '../session/documentSession';
import { resolveEditorKind } from '../editor-host/editorLoaders';

/**
 * 将已读取的磁盘载荷同步应用到当前文档会话（编辑器内核、镜像、基线、历史与标签状态）。
 * 供手动「重新加载」与开启设置后的「外部修改自动重新加载」共用同一条提交链。
 */
export function applyReloadedDocumentPayload(
  docKey: string,
  payload: DocumentPayload,
  options?: { silent?: boolean },
): boolean {
  const silent = options?.silent ?? false;
  const store = useDocumentStore.getState();
  const doc = store.getDocument(docKey);
  if (!doc) return false;
  // 先物化 J2 暂存（未物化输入不落历史孤儿）
  flushPendingSourceSnapshot(docKey);
  flushPendingVisualSnapshot(docKey);
  // 应用磁盘内容：store 镜像 + 基线 + 历史；可编辑格式必须返回字符串正文。
  const diskContent = payload.content;
  // 图片、Office 等只读查看器本来就没有文本正文，改后缀时仍应能切换过去。
  const contentless = payload.kind === 'image' || payload.kind === 'preview' || payload.kind === 'unsupported';
  if (diskContent == null && !contentless) {
    if (!silent) showToast('读取到的文件内容为空引用，冲突状态保留', 'error');
    return false;
  }
  // 若部分测试替身省略元信息字段，保留当前文档属性兜底
  const resolvedPayload: DocumentPayload = {
    key: docKey,
    displayName: payload.displayName ?? doc.displayName,
    dirPath: payload.dirPath ?? doc.dirPath,
    kind: payload.kind ?? doc.kind,
    language: payload.language ?? doc.language,
    content: payload.content,
    encoding: payload.encoding ?? doc.encoding,
    eol: payload.eol ?? doc.eol,
    size: payload.size ?? doc.size,
    mtime: payload.mtime ?? doc.mtime,
    readonly: payload.readonly ?? doc.readonly,
  };
  // 先把正文应用到已挂载内核，成功后再提交基线；仅改 store 会留下旧 CodeMirror /
  // TipTap / 画板内容，并在下一次输入或卸载时把旧内容写回。
  const capabilities = getEditorCapabilities(docKey);
  const typeChanged = doc.kind !== resolvedPayload.kind || doc.language !== resolvedPayload.language;
  const editorChanged = resolveEditorKind(doc) !== resolveEditorKind(resolvedPayload);
  if (editorChanged) {
    // 新格式不能交给旧编辑器解析；新宿主从镜像初始化，旧格式历史不跨解析器复用。
    clearDocumentHistory(docKey);
    if (diskContent != null) initializeDocumentHistory(docKey, diskContent, 'code');
  } else if (capabilities && diskContent != null) {
    const applied = capabilities.replaceContent
      ? capabilities.replaceContent(diskContent)
      // 冲突弹窗关闭前不能与其焦点约束竞争；同步拉取或自动重载也不应抢焦点。
      : applyDocumentContentAsChange(docKey, diskContent, { externalReload: true });
    if (!applied) {
      if (!silent) showToast('编辑器尚未就绪，当前内容和冲突保护已保留，请稍后重试', 'warning');
      return false;
    }
  } else if (diskContent != null) {
    // 后台已回收的文档下次挂载直接读取新镜像，不保留旧正文的时间线。
    initializeDocumentHistory(docKey, diskContent, 'code');
  }
  // 同步外部版本的编码、行尾和权限，避免后续保存仍使用旧文件属性。
  store.upsertFromPayload(resolvedPayload);
  if (diskContent != null) {
    store.updateBaseline(docKey, diskContent, resolvedPayload.mtime, resolvedPayload.size);
    getBaseline(docKey).updateBaseline(diskContent);
  }
  // 宿主按标签类型选择编辑器；新格式使用默认视图，普通正文重载保留当前模式。
  useWindowStore.setState((state) => ({
    tabs: state.tabs.map((tab) => (tab.key === docKey
      ? {
          ...tab,
          kind: resolvedPayload.kind,
          language: resolvedPayload.language,
          viewMode: typeChanged ? null : tab.viewMode,
          isDetached: false,
        }
      : tab)),
  }));
  store.setDirty(docKey, false);
  useWindowStore.getState().setTabDirty(docKey, false);
  // 若替换内容期间内核监听触发了防抖自动保存，对齐基线后一并取消
  cancelAutoSave(docKey);
  // 解除冲突（文档与标签双侧）
  store.setExternalStatus(docKey, 'clean');
  useWindowStore.getState().setTabExternalStatus(docKey, 'clean');
  if (!silent) showToast('已从磁盘重新加载', 'success');
  return true;
}

/**
 * 🔴 R3-10：重新加载——确认并应用磁盘内容到当前会话。
 * 读盘成功：经当前内核的替换能力或历史适配器呈现新正文，再对齐镜像与磁盘基线；
 * 无实例时更新镜像供下次挂载重建，全部成功后才解除冲突；
 * 读盘失败（外部删除/权限）：保持冲突状态，提示可重试。
 */
export async function reloadFromDisk(docKey: string, options?: { silent?: boolean }): Promise<boolean> {
  // 多端同步拉取远端改动后自动重新加载：结果已由同步提示统一展示，这里不再单独弹提示
  const silent = options?.silent ?? false;
  // 文件关闭重开或迁移后，旧读盘结果不能改写新会话；自身排队保存必须先排空。
  const generation = getSessionGeneration(docKey);
  const originalDoc = useDocumentStore.getState().getDocument(docKey);
  if (!originalDoc) return false;
  try {
    await drainDocumentWrites(docKey);
    if (getSessionGeneration(docKey) !== generation) return false;
    const payload = await ipc.readDocument(docKey);
    if (getSessionGeneration(docKey) !== generation) return false;
    return applyReloadedDocumentPayload(docKey, payload, { silent });
  } catch (e) {
    console.error('重新加载失败:', e);
    if (!silent) showToast('重新加载失败（文件可能已被删除或无法访问），冲突状态保留', 'error');
    return false;
  }
}

/**
 * 🔴 R3-10：覆盖磁盘文件——受保护保存当前权威内容。
 * flush 权威内容（编辑器内核/J2 暂存/镜像逐级回退）→ 每文档写队列落盘 →
 * 基线对齐 → 解除冲突。写盘失败：保持冲突状态（不解除自动保存保护），可重试。
 */
export async function overwriteFromEditor(docKey: string): Promise<boolean> {
  const store = useDocumentStore.getState();
  const doc = store.getDocument(docKey);
  if (!doc) return false;
  // 权威内容：能力 flush（含 J2 暂存物化）→ 镜像
  const capabilities = getEditorCapabilities(docKey);
  let content: string | null = null;
  if (capabilities) {
    const captured = await capabilities.flush('save');
    content = captured?.content ?? null;
  }
  if (content === null) {
    flushPendingSourceSnapshot(docKey);
    content = flushPendingVisualSnapshot(docKey)
      ?? store.getDocument(docKey)?.content
      ?? null;
  }
  if (content === null) {
    showToast('无法获取文档正文，覆盖已取消（冲突状态保留）', 'warning');
    return false;
  }

  try {
    // 受保护保存：写队列内落盘（基线更新为实际写入内容）
    const result = await ipc.writeDocument(docKey, content, doc.encoding, doc.eol);
    if (!result.ok) {
      showToast('覆盖磁盘失败，冲突状态保留，可重试', 'error');
      return false;
    }
    store.updateBaseline(docKey, content, result.mtime, result.size);
    getBaseline(docKey).updateBaseline(content);
    store.setDirty(docKey, false);
    useWindowStore.getState().setTabDirty(docKey, false);
    // 解除冲突（文档与标签双侧）
    store.setExternalStatus(docKey, 'clean');
    useWindowStore.getState().setTabExternalStatus(docKey, 'clean');
    showToast('已用当前内容覆盖磁盘文件', 'success');
    return true;
  } catch (e) {
    console.error('覆盖磁盘失败:', e);
    showToast('覆盖磁盘失败，冲突状态保留，可重试', 'error');
    return false;
  }
}
