import React from 'react';
import type { monaco } from '../monaco';
import type { Problems } from '../hooks/useProblems';
import { baseName, dirName, relPath } from '../paths';
import { t } from '../i18n';

const ICON = ['', '⊗', '⚠', 'ⓘ'];

interface Props {
  root: string | null;
  problems: Problems;
  /** Terminal / Sorunlar / Hata ayıklama seçici. */
  switcher: React.ReactNode;
  onOpen: (path: string, at: monaco.IRange) => void;
  onHide: () => void;
}

export const ProblemsPanel: React.FC<Props> = ({ root, problems, switcher, onOpen, onHide }) => {
  const files = [...problems.values()].sort((a, b) => a.path.localeCompare(b.path));
  return (
    <div className="terminal-panel" style={{ display: 'flex' }}>
      <div className="terminal-tabs">
        {switcher}
        <span className="terminal-spacer" />
        <button className="terminal-action" onClick={onHide} title={t('Paneli gizle (Ctrl+Shift+M)')} aria-label={t('Paneli gizle')}>
          ✕
        </button>
      </div>
      <div className="problems">
        {!files.length && <div className="problems-empty">{t('Sorun yok. Dil sunucusu açık dosyaları denetler.')}</div>}
        {files.map(f => (
          <div key={f.path}>
            <div className="problems-file" title={f.path}>
              <span>{baseName(f.path)}</span>
              <span className="problems-dir">{dirName(relPath(root, f.path))}</span>
              <span className="problems-count">{f.diags.length}</span>
            </div>
            {[...f.diags]
              .sort((a, b) => (a.severity ?? 1) - (b.severity ?? 1) || a.range.start.line - b.range.start.line)
              .map((d, i) => (
                <div
                  key={i}
                  className="problems-row"
                  title={d.message}
                  onClick={() =>
                    onOpen(f.path, {
                      startLineNumber: d.range.start.line + 1,
                      startColumn: d.range.start.character + 1,
                      endLineNumber: d.range.end.line + 1,
                      endColumn: d.range.end.character + 1,
                    })
                  }
                >
                  <span className={`problems-sev problems-sev--${d.severity ?? 1}`}>{ICON[d.severity ?? 1]}</span>
                  <span className="problems-msg">{d.message}</span>
                  <span className="problems-src">
                    {d.source}
                    {d.code !== undefined ? `(${d.code})` : ''} [{d.range.start.line + 1}, {d.range.start.character + 1}]
                  </span>
                </div>
              ))}
          </div>
        ))}
      </div>
    </div>
  );
};
