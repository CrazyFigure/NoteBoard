// 更新中心「更新日志」页签：应用分版本日志 + 已检测到的插件日志。
// 应用检查未完成或失败时回退到内置最近版本日志，避免页签空白。

import { useShallow } from 'zustand/react/shallow';
import { PLUGIN_TASK_PREFIX, useUpdateStore } from '../../stores/updateStore';
import { UpdateReleaseNotes } from '../UpdateReleaseNotes';
import { ReleaseNotes } from '../settings/ReleaseNotes';
import { pluginHistory } from '../../features/plugins/pluginChangelog';

export function ChangelogPanel({ onOpenUrl }: { onOpenUrl: (url: string) => void }) {
  const { updateResult, pluginUpdates } = useUpdateStore(useShallow((state) => ({
    updateResult: state.updateResult,
    pluginUpdates: state.pluginUpdates,
  })));
  const notes = updateResult?.releaseNotes ?? [];

  return (
    <div className="nb-uc-panel">
      {notes.length > 0 ? (
        <UpdateReleaseNotes
          key={updateResult?.latestVersion}
          notes={notes}
          truncated={Boolean(updateResult?.releaseNotesTruncated)}
          onOpenUrl={onOpenUrl}
        />
      ) : (
        // 没有远程日志（未检查完成或检查失败）时展示内置最近版本记录
        <ReleaseNotes />
      )}

      {pluginUpdates.length > 0 && (
        <section className="nb-uc-section">
          <h3 className="nb-uc-section-title">插件更新日志</h3>
          {pluginUpdates.map((item) => (
            <details className="nb-uc-changelog" key={`${PLUGIN_TASK_PREFIX}${item.id}`}>
              <summary>{item.name} · v{item.latestVersion}</summary>
              <ol>
                {pluginHistory(item.id, { version: item.latestVersion, changelog: item.changelog }).map((entry) => (
                  <li key={entry.version}>
                    <div className="nb-uc-changelog-version">
                      v{entry.version}
                      {entry.date && <span>{entry.date}</span>}
                    </div>
                    <p>{entry.changelog}</p>
                  </li>
                ))}
              </ol>
            </details>
          ))}
        </section>
      )}
    </div>
  );
}
