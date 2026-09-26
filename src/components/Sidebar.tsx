import React from 'react';
import type { SessionSummary } from '../types';
import { baseName } from '../paths';
import { FileTree } from './FileTree';

export type SideTab = 'files' | 'search' | 'git' | 'chat';

interface SidebarProps {
  tab: SideTab;
  onTab: (tab: SideTab) => void;
  /** Ara ve Git panelleri: gizliyken de bağlı kalır (sonuçlar, commit mesajı kaybolmasın). */
  search: React.ReactNode;
  git: React.ReactNode;
  gitCount: number;
  sessions: SessionSummary[];
  currentSessionId: string | null;
  /** Çalışan (run) ya da onay bekleyen (ask) sohbetler. */
  busy: Record<string, 'run' | 'ask'>;
  root: string | null;
  activeFile: string | null;
  contextFiles: string[];
  onSelectSession: (id: string) => void;
  onDeleteSession: (id: string) => void;
  onSelectFolder: () => void;
  onOpenFile: (path: string) => void;
  onToggleContext: (path: string) => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  tab, onTab, search, git, gitCount, sessions, currentSessionId, busy, root, activeFile, contextFiles,
  onSelectSession, onDeleteSession, onSelectFolder, onOpenFile, onToggleContext,
}) => {
  const tabs: [SideTab, string, string][] = [['files', 'Gezgin', 'Ctrl+Shift+E'], ['search', 'Ara', 'Ctrl+Shift+F'], ['git', 'Git', 'Ctrl+Shift+G'], ['chat', 'Sohbetler', '']];

  return (
    <div className="sidebar">
      <div className="sidebar-tabs">
        {tabs.map(([k, label, key]) => (
          <button key={k} className={`sidebar-tab ${tab === k ? 'sidebar-tab--active' : ''}`} onClick={() => onTab(k)} title={key}>
            {label}{k === 'git' && gitCount > 0 && <span className="sidebar-badge">{gitCount}</span>}
          </button>
        ))}
      </div>

      <div className="sidebar-content">
        {root ? (
          // Gizlenince de bağlı: ağacın açık klasörleri sekme değişince kaybolmasın.
          <div style={{ display: tab === 'files' ? 'contents' : 'none' }}>
            <div className="sidebar-project">
              <span className="sidebar-project-name" title={root}>{baseName(root)}</span>
              <button className="sidebar-icon-btn" onClick={onSelectFolder} title="Başka klasör aç">⇄</button>
            </div>
            <FileTree root={root} activeFile={activeFile} contextFiles={contextFiles} onOpen={onOpenFile} onToggleContext={onToggleContext} />
          </div>
        ) : tab !== 'chat' && <button className="sidebar-btn-primary" onClick={onSelectFolder}>Proje klasörü aç</button>}

        {root && <div className="sidebar-pane" hidden={tab !== 'search'}>{search}</div>}
        {root && <div className="sidebar-pane" hidden={tab !== 'git'}>{git}</div>}

        {tab === 'chat' && (
          <div className="session-list">
            {sessions.map(s => (
              <div key={s.id} className={`session-item ${currentSessionId === s.id ? 'session-item--active' : ''}`}>
                <div className="session-title" onClick={() => onSelectSession(s.id)}>
                  {busy[s.id] && <span className={`session-busy session-busy--${busy[s.id]}`} title={busy[s.id] === 'ask' ? 'Onay bekliyor' : 'Çalışıyor'} />}
                  {s.title}
                  <span className="session-tokens">{s.totalTokens ? `~${s.totalTokens} t` : ''}</span>
                </div>
                <button className="session-delete" onClick={() => onDeleteSession(s.id)}>✕</button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
