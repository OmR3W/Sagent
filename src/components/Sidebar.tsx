import React, { useEffect, useState } from 'react';
import type { SessionHit, SessionSummary } from '../types';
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
  /** Arama sonucu: sohbeti açar, index'teki mesaja gider (-1 = yalnız başlık eşleşti). */
  onOpenHit: (id: string, index: number, query: string) => void;
  onSelectFolder: () => void;
  onOpenFile: (path: string) => void;
  onToggleContext: (path: string) => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  tab, onTab, search, git, gitCount, sessions, currentSessionId, busy, root, activeFile, contextFiles,
  onSelectSession, onDeleteSession, onOpenHit, onSelectFolder, onOpenFile, onToggleContext,
}) => {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SessionHit[] | null>(null);
  // Yazmayı bitirince ara; oturumlar değişince (kayıt, silme) sonuçlar tazelenir.
  useEffect(() => {
    if (!query.trim()) { setResults(null); return; }
    let live = true;
    const t = setTimeout(() => window.sagentAPI.searchSessions(query).then((r: SessionHit[]) => { if (live) setResults(r); }), 200);
    return () => { live = false; clearTimeout(t); };
  }, [query, sessions]);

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
          <input
            className="session-search"
            type="search"
            placeholder="Sohbetlerde ara…"
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={e => { if (e.key === 'Escape' && query) { e.preventDefault(); setQuery(''); } }}
          />
        )}
        {tab === 'chat' && results && (
          <div className="session-list">
            {!results.length && <div className="session-empty">Eşleşen sohbet yok.</div>}
            {results.map(r => (
              <div key={r.id} className="session-result">
                <div className={`session-item ${currentSessionId === r.id ? 'session-item--active' : ''}`} onClick={() => onOpenHit(r.id, r.hits[0]?.index ?? -1, query)}>
                  <div className="session-title">{r.title}</div>
                  {r.count > 0 && <span className="session-tokens">{r.count} mesaj</span>}
                </div>
                {r.hits.map(h => (
                  <div key={h.index} className="session-hit" onClick={() => onOpenHit(r.id, h.index, query)}>
                    {h.before}<mark>{h.match}</mark>{h.after}
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}
        {tab === 'chat' && !results && (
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
