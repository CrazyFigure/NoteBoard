// NoteBoard 最近打开居中弹窗
// 支持单选/多选、当前窗口打开与新窗口打开、10→20→50→100 梯次展开、自动排除正在打开的文件并置灰失效文件

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Clock, ExternalLink, FolderOpen, Loader2, X } from 'lucide-react';
import * as ipc from '../../core/ipc/commands';
import { IS_MOBILE_UI, IS_NATIVE_MOBILE } from '../../core/platform';
import { setShortcutsSuspended } from '../../core/shortcuts';
import { Tooltip } from '../../components/Tooltip';
import { useWindowStore } from '../../stores/windowStore';
import { showToast } from '../../stores/toastStore';
import { getExplorerFileIcon } from '../explorer/fileIcons';
import { pathKey } from '../explorer/pathUtils';
import { openDocument } from '../editor-code/orchestration/openDocument';
import { formatRelative } from '../sync/syncFormat';
import { useMobileStore } from '../../mobile/mobileStore';
import { useRecentFilesStore } from './recentFilesStore';
import {
  MAX_RECENT_VISIBLE,
  collectLocalOpenPathKeys,
  filterOpenRecentFiles,
  hasMoreRecent,
  nextTierIndex,
  normalizeRecentFiles,
  tierLimit,
  type RecentFileItem,
} from './recentUtils';
import './recentFiles.css';

// 受控并发探测存在性，避免一次展开 100 条时瞬间发出过多 IPC / HTTP 请求
const MAX_EXISTENCE_CHECKS = 6;

interface ExistenceJob {
  paths: string[];
  cursor: number;
  remaining: number;
  results: Record<string, boolean>;
}

export function RecentFilesModal() {
  const modalOpen = useRecentFilesStore((s) => s.modalOpen);
  const closeRecentModal = useRecentFilesStore((s) => s.closeRecentModal);
  if (!modalOpen) return null;
  return <RecentFilesDialog onClose={closeRecentModal} />;
}

function RecentFilesDialog({ onClose }: { onClose: () => void }) {
  const tabs = useWindowStore((s) => s.tabs);
  const [rawFiles, setRawFiles] = useState<RecentFileItem[]>([]);
  const [remoteOpenKeys, setRemoteOpenKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tierIndex, setTierIndex] = useState(0);
  const [selectedKeys, setSelectedKeys] = useState<ReadonlySet<string>>(() => new Set());
  // key = pathKey(path), value = true 表示存在且非目录，false 表示已不存在
  const [existenceMap, setExistenceMap] = useState<Record<string, boolean>>({});
  const [opening, setOpening] = useState(false);

  const lastAnchorKeyRef = useRef<string | null>(null);
  const existenceJobRef = useRef<ExistenceJob | null>(null);
  const existenceRunningRef = useRef(0);
  const checkedPathsRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      existenceJobRef.current = null;
    };
  }, []);

  // 打开期间暂停底层编辑器快捷键，移动端注册返回键覆盖层
  useEffect(() => {
    setShortcutsSuspended(true);
    if (IS_MOBILE_UI) {
      useMobileStore.getState().pushOverlay('recent-files', onClose);
    }
    return () => {
      setShortcutsSuspended(false);
      if (IS_MOBILE_UI) {
        useMobileStore.getState().removeOverlay('recent-files');
      }
    };
  }, [onClose]);

  // 初次挂载时并行拉取最近打开列表与跨窗口已打开文档列表
  useEffect(() => {
    let cancelled = false;
    checkedPathsRef.current.clear();
    setLoading(true);
    setLoadError(null);
    setTierIndex(0);
    setSelectedKeys(new Set());
    setExistenceMap({});

    void Promise.all([
      ipc.listRecent(),
      ipc.listOpenDocuments().catch(() => [] as string[]),
    ])
      .then(([recentRes, openDocs]) => {
        if (cancelled) return;
        setRawFiles(normalizeRecentFiles(recentRes));
        const remote = new Set<string>();
        for (const p of openDocs) {
          if (typeof p === 'string' && p.trim() && !p.startsWith('untitled:')) {
            remote.add(pathKey(p));
          }
        }
        setRemoteOpenKeys(remote);
      })
      .catch((error) => {
        if (cancelled) return;
        console.error('[RecentFilesModal] 加载最近打开失败:', error);
        setLoadError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  // 合并当前窗口 Tab 与跨窗口已打开集合，实时过滤正在打开的文件
  const openPathKeys = useMemo(() => {
    const merged = collectLocalOpenPathKeys(tabs);
    for (const k of remoteOpenKeys) merged.add(k);
    return merged;
  }, [tabs, remoteOpenKeys]);

  // 排除正在打开的文件并限制总上限 100
  const availableFiles = useMemo(
    () => filterOpenRecentFiles(rawFiles, openPathKeys).slice(0, MAX_RECENT_VISIBLE),
    [rawFiles, openPathKeys],
  );

  // 当前梯次可见的文件列表（10 → 20 → 50 → 100）
  const displayedFiles = useMemo(
    () => availableFiles.slice(0, tierLimit(tierIndex)),
    [availableFiles, tierIndex],
  );

  const showMoreButton = hasMoreRecent(availableFiles.length, tierIndex);

  // 批量并发探测存在性（仅探测当前可见且尚未探测过的路径）
  const pumpExistenceChecks = useCallback(function pump() {
    const job = existenceJobRef.current;
    if (!job) return;
    while (existenceRunningRef.current < MAX_EXISTENCE_CHECKS && job.cursor < job.paths.length) {
      const targetPath = job.paths[job.cursor++];
      const key = pathKey(targetPath);
      existenceRunningRef.current += 1;
      void Promise.resolve()
        .then(() => {
          if (existenceJobRef.current === job) return ipc.pathExists(targetPath);
        })
        .then((res) => {
          if (res) job.results[key] = res.exists && !res.isDir;
        })
        .catch(() => {
          job.results[key] = false;
        })
        .finally(() => {
          existenceRunningRef.current -= 1;
          job.remaining -= 1;
          if (existenceJobRef.current === job && job.remaining === 0 && mountedRef.current) {
            const batch = job.results;
            setExistenceMap((prev) => ({ ...prev, ...batch }));
            // 若某些已选中的文件在探测中被判定为不存在，自动取消勾选
            setSelectedKeys((prev) => {
              let changed = false;
              const next = new Set(prev);
              for (const [k, exists] of Object.entries(batch)) {
                if (!exists && next.has(k)) {
                  next.delete(k);
                  changed = true;
                }
              }
              return changed ? next : prev;
            });
          }
          pump();
        });
    }
  }, []);

  useEffect(() => {
    const pendingPaths = displayedFiles
      .map((item) => item.path)
      .filter((p) => !checkedPathsRef.current.has(pathKey(p)));
    if (pendingPaths.length === 0) return;

    for (const p of pendingPaths) {
      checkedPathsRef.current.add(pathKey(p));
    }

    const job: ExistenceJob = {
      paths: pendingPaths,
      cursor: 0,
      remaining: pendingPaths.length,
      results: {},
    };
    existenceJobRef.current = job;
    pumpExistenceChecks();
    return () => {
      if (existenceJobRef.current === job) existenceJobRef.current = null;
    };
  }, [displayedFiles, pumpExistenceChecks]);

  // 当前可见且未失效的文件项（供全选与打开校验使用）
  const selectableVisibleFiles = useMemo(
    () => displayedFiles.filter((item) => existenceMap[pathKey(item.path)] !== false),
    [displayedFiles, existenceMap],
  );

  // 当前实际选中且仍有效的文件列表（按展示顺序）
  const selectedFiles = useMemo(
    () => selectableVisibleFiles.filter((item) => selectedKeys.has(pathKey(item.path))),
    [selectableVisibleFiles, selectedKeys],
  );

  const allVisibleSelected =
    selectableVisibleFiles.length > 0 && selectedFiles.length === selectableVisibleFiles.length;

  // 打开前再次核验路径是否存在，防止列表打开期间文件被外部删除或移动
  const verifyExistingPaths = useCallback(async (items: RecentFileItem[]): Promise<string[]> => {
    const valid: string[] = [];
    const missingUpdates: Record<string, boolean> = {};
    let missingCount = 0;

    for (const item of items) {
      try {
        const res = await ipc.pathExists(item.path);
        if (res.exists && !res.isDir) {
          valid.push(item.path);
        } else {
          missingUpdates[pathKey(item.path)] = false;
          missingCount += 1;
        }
      } catch {
        missingUpdates[pathKey(item.path)] = false;
        missingCount += 1;
      }
    }

    if (Object.keys(missingUpdates).length > 0 && mountedRef.current) {
      setExistenceMap((prev) => ({ ...prev, ...missingUpdates }));
      setSelectedKeys((prev) => {
        const next = new Set(prev);
        for (const k of Object.keys(missingUpdates)) next.delete(k);
        return next;
      });
    }

    if (missingCount > 0) {
      showToast(
        valid.length > 0
          ? `已跳过 ${missingCount} 个不存在的文件`
          : '所选文件已不存在或已被移动',
        'warning',
      );
    }

    return valid;
  }, []);

  // 当前窗口打开指定文件列表
  const openInCurrentWindow = useCallback(async (items: RecentFileItem[]) => {
    if (items.length === 0 || opening) return;
    setOpening(true);
    try {
      const validPaths = await verifyExistingPaths(items);
      if (validPaths.length === 0) return;
      onClose();
      let openedAny = false;
      for (const filePath of validPaths) {
        const outcome = await openDocument(filePath);
        if (outcome === 'opened' || outcome === 'focused') openedAny = true;
      }
      if (IS_MOBILE_UI && openedAny) {
        useMobileStore.getState().setPage('editor');
      }
    } catch (error) {
      showToast(`打开失败：${error instanceof Error ? error.message : String(error)}`, 'error');
    } finally {
      if (mountedRef.current) setOpening(false);
    }
  }, [onClose, opening, verifyExistingPaths]);

  // 在新窗口打开指定文件列表（原生移动端不支持多窗口）
  const openInNewWindow = useCallback(async (items: RecentFileItem[]) => {
    if (IS_NATIVE_MOBILE || items.length === 0 || opening) return;
    setOpening(true);
    try {
      const validPaths = await verifyExistingPaths(items);
      if (validPaths.length === 0) return;
      await ipc.createWindow({ type: 'open-files', paths: validPaths });
      onClose();
    } catch (error) {
      showToast(`新窗口打开失败：${error instanceof Error ? error.message : String(error)}`, 'error');
    } finally {
      if (mountedRef.current) setOpening(false);
    }
  }, [onClose, opening, verifyExistingPaths]);

  // 键盘事件：Esc 关闭，Enter 在有选中项且焦点非按钮时当前窗口打开
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key === 'Enter' && selectedFiles.length > 0 && !opening) {
        const target = e.target as HTMLElement | null;
        if (target?.closest('button, a, input, textarea, select')) return;
        e.preventDefault();
        void openInCurrentWindow(selectedFiles);
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [onClose, openInCurrentWindow, opening, selectedFiles]);

  // 切换单行选中态（支持 Shift 连续区间选择，自动跳过已不存在的条目）
  const toggleRowSelection = useCallback((item: RecentFileItem, shiftKey: boolean) => {
    const key = pathKey(item.path);
    if (existenceMap[key] === false) return;

    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (shiftKey && lastAnchorKeyRef.current) {
        const startIdx = displayedFiles.findIndex((f) => pathKey(f.path) === lastAnchorKeyRef.current);
        const endIdx = displayedFiles.findIndex((f) => pathKey(f.path) === key);
        if (startIdx >= 0 && endIdx >= 0) {
          const [from, to] = startIdx <= endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
          for (let i = from; i <= to; i += 1) {
            const k = pathKey(displayedFiles[i].path);
            if (existenceMap[k] !== false) next.add(k);
          }
          return next;
        }
      }
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    lastAnchorKeyRef.current = key;
  }, [displayedFiles, existenceMap]);

  // 全选 / 取消全选当前可见且有效的文件
  const handleToggleSelectAll = useCallback(() => {
    if (allVisibleSelected) {
      setSelectedKeys(new Set());
    } else {
      setSelectedKeys(new Set(selectableVisibleFiles.map((item) => pathKey(item.path))));
    }
  }, [allVisibleSelected, selectableVisibleFiles]);

  return (
    <div
      className="nb-recent-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="最近打开"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="nb-recent-dialog"
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶部标题栏 */}
        <div className="nb-recent-header">
          <div className="nb-recent-title">
            <Clock size={17} className="nb-recent-title-icon" />
            <span>最近打开</span>
          </div>
          <Tooltip content="关闭 (Esc)" side="bottom" sideOffset={4}>
            <button
              type="button"
              className="nb-recent-close-btn"
              aria-label="关闭"
              onClick={onClose}
            >
              <X size={16} />
            </button>
          </Tooltip>
        </div>

        {/* 文件列表区域 */}
        <div className="nb-recent-body">
          {loading ? (
            <div className="nb-recent-empty">
              <Loader2 size={24} className="nb-recent-empty-icon animate-spin" />
              <span>正在加载</span>
            </div>
          ) : loadError ? (
            <div className="nb-recent-empty">
              <Clock size={30} className="nb-recent-empty-icon" />
              <span>加载最近打开失败</span>
            </div>
          ) : displayedFiles.length === 0 ? (
            <div className="nb-recent-empty">
              <Clock size={32} className="nb-recent-empty-icon" />
              <span>暂无最近打开的文件</span>
            </div>
          ) : (
            <>
              {displayedFiles.map((item) => {
                const key = pathKey(item.path);
                const missing = existenceMap[key] === false;
                const selected = !missing && selectedKeys.has(key);
                const timeText = item.openedAt > 0 ? formatRelative(item.openedAt) : '';
                return (
                  <div
                    key={key}
                    className={`nb-recent-row${missing ? ' is-missing' : ''}`}
                    role="checkbox"
                    aria-checked={selected}
                    aria-disabled={missing}
                    tabIndex={missing ? -1 : 0}
                    data-selected={selected ? 'true' : 'false'}
                    data-missing={missing ? 'true' : 'false'}
                    onClick={(e) => {
                      if (missing) return;
                      toggleRowSelection(item, e.shiftKey);
                    }}
                    onDoubleClick={() => {
                      if (missing) return;
                      void openInCurrentWindow([item]);
                    }}
                    onKeyDown={(e) => {
                      if (missing) return;
                      if (e.key === ' ') {
                        e.preventDefault();
                        toggleRowSelection(item, e.shiftKey);
                      }
                    }}
                  >
                    <input
                      type="checkbox"
                      className="nb-recent-checkbox"
                      checked={selected}
                      disabled={missing}
                      aria-label={`选择 ${item.name}`}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => {
                        if (missing) return;
                        const shiftKey = (e.nativeEvent as MouseEvent).shiftKey === true;
                        toggleRowSelection(item, shiftKey);
                      }}
                    />

                    <span className="nb-recent-row-icon">
                      {getExplorerFileIcon(item.path, { size: 17 })}
                    </span>

                    <Tooltip
                      content={missing ? `${item.path}（文件已不存在）` : item.path}
                      side="top"
                      sideOffset={6}
                      delayDuration={100}
                      disabled={IS_MOBILE_UI}
                    >
                      <div className="nb-recent-row-info">
                        <div className="nb-recent-row-name-line">
                          <span className="nb-recent-row-name">{item.name}</span>
                          {missing && <span className="nb-recent-missing-tag">已不存在</span>}
                        </div>
                        {item.dir && <span className="nb-recent-row-dir">{item.dir}</span>}
                      </div>
                    </Tooltip>

                    <div className="nb-recent-row-tail">
                      {timeText && <span className="nb-recent-row-time">{timeText}</span>}
                      {!missing && !IS_MOBILE_UI && (
                        <div className="nb-recent-quick-actions">
                          <Tooltip content="打开" side="top" sideOffset={4} delayDuration={100}>
                            <button
                              type="button"
                              className="nb-recent-quick-btn"
                              aria-label={`打开 ${item.name}`}
                              disabled={opening}
                              onClick={(e) => {
                                e.stopPropagation();
                                void openInCurrentWindow([item]);
                              }}
                            >
                              <FolderOpen size={13} />
                            </button>
                          </Tooltip>
                          {!IS_NATIVE_MOBILE && (
                            <Tooltip content="新窗口打开" side="top" sideOffset={4} delayDuration={100}>
                              <button
                                type="button"
                                className="nb-recent-quick-btn"
                                aria-label={`新窗口打开 ${item.name}`}
                                disabled={opening}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void openInNewWindow([item]);
                                }}
                              >
                                <ExternalLink size={13} />
                              </button>
                            </Tooltip>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}

              {showMoreButton && (
                <button
                  type="button"
                  className="nb-recent-more-btn"
                  onClick={() => setTierIndex((prev) => nextTierIndex(prev))}
                >
                  <ChevronDown size={14} />
                  <span>更多</span>
                </button>
              )}
            </>
          )}
        </div>

        {/* 底部操作栏 */}
        <div className="nb-recent-footer">
          <button
            type="button"
            className="nb-recent-btn nb-recent-btn-ghost"
            disabled={selectableVisibleFiles.length === 0 || opening}
            onClick={handleToggleSelectAll}
          >
            {allVisibleSelected ? '取消全选' : '全选'}
          </button>

          <div className="nb-recent-footer-actions">
            {!IS_NATIVE_MOBILE && (
              <button
                type="button"
                className="nb-recent-btn"
                disabled={selectedFiles.length === 0 || opening}
                onClick={() => void openInNewWindow(selectedFiles)}
              >
                <ExternalLink size={14} />
                <span>新窗口打开</span>
              </button>
            )}
            <button
              type="button"
              className="nb-recent-btn nb-recent-btn-primary"
              disabled={selectedFiles.length === 0 || opening}
              onClick={() => void openInCurrentWindow(selectedFiles)}
            >
              <FolderOpen size={14} />
              <span>打开</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
