// NoteBoard 全局 Toast 悬浮提示层
// 渲染来自 toastStore 的轻量通知

import { useToastStore } from '../stores/toastStore';
import { AlertCircle, AlertTriangle, CheckCircle, Info, Loader2, X } from 'lucide-react';
import { Tooltip } from './Tooltip';

export function ToastContainer() {
  const { toasts, removeToast } = useToastStore();

  if (toasts.length === 0) return null;

  return (
    // 全局 Toast 容器：定位在顶部同一高度的水平居中位置，避免遮挡右上角搜索与替换栏
    <div
      style={{
        position: 'fixed',
        top: 'var(--nb-toast-top, 48px)',
        left: '50%',
        transform: 'translateX(-50%)',
        // 需高于大图预览（100006）、多维表格长文本弹层（100002）与全局输入弹窗（100010），
        // 否则在这些浮层中复制图片等操作的结果提示会被遮住
        zIndex: 100020,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 8,
        pointerEvents: 'none',
        maxWidth: 'calc(100vw - 48px)',
      }}
    >
      {toasts.map((toast) => {
        const isWarning = toast.type === 'warning';
        const isError = toast.type === 'error';
        const isSuccess = toast.type === 'success';
        // 加载提示随任务结束移除，等待期间允许操作提示下方的界面。
        const isLoading = toast.type === 'loading';

        const icon = isLoading ? (
          <Loader2 size={16} className="nb-prompt-spin" color="var(--editor-accent, #3b82f6)" style={{ flexShrink: 0 }} aria-hidden="true" />
        ) : isError ? (
          <AlertCircle size={16} color="var(--error-500, #ef4444)" style={{ flexShrink: 0 }} />
        ) : isWarning ? (
          <AlertTriangle size={16} color="var(--warning-600, #f59e0b)" style={{ flexShrink: 0 }} />
        ) : isSuccess ? (
          <CheckCircle size={16} color="var(--success-600, #10b981)" style={{ flexShrink: 0 }} />
        ) : (
          <Info size={16} color="var(--editor-accent, #3b82f6)" style={{ flexShrink: 0 }} />
        );

        return (
          <div
            key={toast.id}
            style={{
              pointerEvents: isLoading ? 'none' : 'auto',
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '10px 14px',
              borderRadius: 8,
              background: 'var(--editor-surface)',
              border: `1px solid ${
                isWarning
                  ? 'var(--warning-600, #f59e0b)'
                  : isError
                  ? 'var(--error-500, #ef4444)'
                  : 'var(--editor-border)'
              }`,
              boxShadow: 'var(--shadow-lg, 0 10px 15px -3px rgba(0, 0, 0, 0.1), 0 4px 6px -4px rgba(0, 0, 0, 0.1))',
              color: 'var(--editor-text)',
              fontSize: 13,
              lineHeight: 1.4,
              animation: 'nb-toast-in 0.2s ease-out',
            }}
          >
            {icon}
            <span role={isLoading ? 'status' : undefined} style={{ flex: 1 }}>{toast.message}</span>
            {/* 关闭提示按钮，带 Hover 与 Active 反馈 */}
            {!isLoading && <Tooltip content="关闭提示" side="top" sideOffset={4}>
              <button
                type="button"
                onClick={() => removeToast(toast.id)}
                style={{
                  background: 'none',
                  border: 'none',
                  cursor: 'pointer',
                  color: 'var(--editor-text-muted)',
                  padding: 2,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderRadius: 4,
                  transition: 'all var(--transition-fast)',
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.color = 'var(--editor-text)';
                  e.currentTarget.style.background = 'var(--toolbar-hover)';
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.color = 'var(--editor-text-muted)';
                  e.currentTarget.style.background = 'transparent';
                }}
                onMouseDown={(e) => {
                  e.currentTarget.style.background = 'var(--toolbar-active)';
                  e.currentTarget.style.transform = 'scale(0.92)';
                }}
                onMouseUp={(e) => {
                  e.currentTarget.style.background = 'var(--toolbar-hover)';
                  e.currentTarget.style.transform = 'scale(1)';
                }}
                aria-label="关闭提示"
              >
                <X size={14} />
              </button>
            </Tooltip>}
          </div>
        );
      })}
    </div>
  );
}
