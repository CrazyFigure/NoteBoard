import { getEditorCapabilities } from '../../core/editor/editorRegistry';
import { emit, off, on, type AppEvents } from '../../core/emitter';
import { pathExists } from '../../core/ipc/commands';
import { NAVIGATION_SHORTCUTS } from '../../core/navigationShortcuts';
import { USES_COMMAND_KEY } from '../../core/platform';
import { registerShortcut } from '../../core/shortcuts';
import { useLayoutStore } from '../../stores/layoutStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useWindowStore, type Tab } from '../../stores/windowStore';
import { openDocument } from '../editor-code/orchestration/openDocument';
import { clearViewState, saveViewState } from './editorSuspension';

type Selection = { anchor: number; head: number };
type Snapshot = { kind: string; selection?: Selection | null; mode?: 'source' | 'visual'; layoutMode?: string };
type Location = { key: string; path: string | null; view?: Snapshot };

// 仅保存窗口内最近的位置，关闭标签仍可按路径找回，不持有编辑器或正文。
const HISTORY_LIMIT = 200;

/** 离开标签时记录真实视图；同文件移动只保存坐标，避免每次遍历折叠区间。 */
function capture(tab: Tab, before?: Selection): Location {
  const view = before
    ? { kind: tab.kind, mode: tab.viewMode ?? undefined, selection: before }
    : getEditorCapabilities(tab.key)?.captureViewState?.() as Snapshot | undefined;
  return { key: tab.key, path: tab.path, view };
}

function samePosition(a: Location | undefined, b: Location): boolean {
  return a?.key === b.key && a.view?.mode === b.view?.mode
    && a.view?.selection?.anchor === b.view?.selection?.anchor
    && a.view?.selection?.head === b.view?.selection?.head;
}

/** 顶部标签按拖动后的实际排列循环，从主页向左进入末项、向右进入首项。 */
function switchTab(step: number): void {
  const { tabs, activeKey, activateTab } = useWindowStore.getState();
  if (!tabs.length) return;
  const current = tabs.findIndex((tab) => tab.key === activeKey);
  const index = current < 0 && step < 0 ? tabs.length - 1 : (current + step + tabs.length) % tabs.length;
  const key = tabs[index].key;
  const previousFocus = document.activeElement;
  activateTab(key);
  // 等待保活实例重新可见，确保键盘切换后能直接编辑。
  requestAnimationFrame(() => {
    if (useWindowStore.getState().activeKey === key
      && (document.activeElement === previousFocus || document.activeElement === document.body)) {
      getEditorCapabilities(key)?.focus?.();
    }
  });
}

/** 懒加载、保活和 Markdown 模式切换的就绪时机不同，等待目标内核且不抢回其他标签的焦点。 */
async function restoreCursor({ key, view }: Location, cancelled: () => boolean): Promise<void> {
  if (!view?.selection || view.layoutMode === 'preview') return;
  const { anchor, head } = view.selection;
  // 慢文档最多等待五秒，避免加载失败后永久锁住导航。
  const deadline = performance.now() + 5000;
  let requested = false;
  do {
    await new Promise(requestAnimationFrame);
    if (cancelled() || useWindowStore.getState().activeKey !== key) return;
    const editor = getEditorCapabilities(key);
    if (!editor) continue;
    if (!editor.restoreSelection) return;
    if (view.mode && useWindowStore.getState().getTab(key)?.viewMode !== view.mode) {
      if (!requested) emit('toggle-md-view-mode', { key, mode: view.mode });
      requested = true;
      continue;
    }
    if (editor.restoreSelection?.(anchor, head)) return;
  } while (performance.now() < deadline);
}

/** 两个栈只在成功跳转后交换当前位置。手动移动或切换标签会开启新的分支。 */
export function startCursorNavigation(): () => void {
  const back: Location[] = [];
  const forward: Location[] = [];
  let replaying = false;
  let disposed = false;

  const remember = (position: Location) => {
    if (replaying) return;
    if (!samePosition(back.at(-1), position)) back.push(position);
    if (back.length > HISTORY_LIMIT) back.shift();
    forward.length = 0;
  };
  const moved = ({ key, anchor, head }: AppEvents['cursor-moved']) => {
    const tab = useWindowStore.getState().activeTab();
    if (tab?.key === key) remember(capture(tab, { anchor, head }));
  };
  on('cursor-moved', moved);
  const unsubscribe = useWindowStore.subscribe((state, previous) => {
    if (replaying || state.activeKey === previous.activeKey) return;
    // 关闭操作会同时移除标签，从变更前的列表保留原路径。
    const tab = previous.tabs.find((item) => item.key === previous.activeKey);
    if (tab) remember(capture(tab));
  });

  async function navigate(from: Location[], to: Location[]) {
    if (replaying || !from.length) return;
    const active = useWindowStore.getState().activeTab();
    const origin = active && capture(active);
    replaying = true;
    try {
      const missing = new Set<string>();
      while (from.length && !disposed) {
        const target = from.pop()!;
        const { key, path, view } = target;
        if (missing.has(key) || samePosition(origin ?? undefined, target)) continue;
        // 已关闭的临时文档无可重开的路径；磁盘文件即使仍有标签也要跳过已删除项。
        if (path) {
          // 检查失败时保留记录，下次仍可重试。
          const stat = await pathExists(path).catch((error) => {
            from.push(target);
            throw error;
          });
          if (!stat.exists || stat.isDir) {
            missing.add(key);
            continue;
          }
        }
        if (disposed || useWindowStore.getState().activeKey !== (origin?.key ?? null)) return;
        const store = useWindowStore.getState();
        const tab = store.getTab(key);
        if (tab?.isDetached || (!tab && !path)) continue;
        // 非文本编辑器在挂载时消费自己的视图快照，保活的实例沿用现场。
        const pendingView = view && (!view.selection || view.layoutMode === 'preview') && !getEditorCapabilities(key);
        if (pendingView) saveViewState(key, view);
        if (tab) store.activateTab(key);
        else if (path) await openDocument(path);
        if (useWindowStore.getState().activeKey !== key) {
          if (pendingView) clearViewState(key);
          continue;
        }
        if (origin) to.push(origin);
        await restoreCursor(target, () => disposed);
        break;
      }
    } finally {
      replaying = false;
    }
  }

  const unregister = NAVIGATION_SHORTCUTS.map(({ id, key, label }) => registerShortcut({
    key, description: label, scope: 'global',
    exclusiveWhen: (event) => !event.isComposing && (!USES_COMMAND_KEY || (event.metaKey && !event.ctrlKey))
      && !useLayoutStore.getState().settingsModalVisible
      && !useSettingsStore.getState().settings.layout.disabledNavigationShortcuts?.includes(id)
      // 多维表格的隐藏剪贴板代理代表网格选区，仅放行标签切换，真实输入框和弹窗仍保留按键。
      && !(event.target instanceof Element && event.target.closest(
        id === 'previousTab' || id === 'nextTab'
          ? 'input, textarea:not([data-bitable-clipboard-proxy]), [role="dialog"]'
          : 'input, textarea, [role="dialog"]',
      )),
    action: () => {
      if (id === 'previousTab' || id === 'nextTab') switchTab(id === 'previousTab' ? -1 : 1);
      else void navigate(id === 'cursorBack' ? back : forward, id === 'cursorBack' ? forward : back)
        .catch((error) => console.warn('光标导航失败', error));
    },
  }));

  return () => {
    disposed = true;
    unsubscribe();
    off('cursor-moved', moved);
    unregister.forEach((remove) => remove());
  };
}
