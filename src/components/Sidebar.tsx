import React from 'react';
import type { SessionSummary } from '../types';
import { baseName } from '../paths';
import { FileTree } from './FileTree';

interface SidebarProps {
  sessions: SessionSummary[];
  currentSessionId: string | null;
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
  sessions, currentSessionId, root, activeFile, contextFiles,
  onSelectSession, onDeleteSession, onSelectFolder, onOpenFile, onToggleContext,
}) => {
  const [activeTab, setActiveTab] = React.useState<'files' | 'chat'>('files');

  return (
    <div className="sidebar">
      <div className="sidebar-tabs">
        <button className={`sidebar-tab ${activeTab === 'files' ? 'sidebar-tab--active' : ''}`} onClick={() => setActiveTab('files')}>Gezgin</button>
        <button className={`sidebar-tab ${activeTab === 'chat' ? 'sidebar-tab--active' : ''}`} onClick={() => setActiveTab('chat')}>Sohbetler</button>
      </div>

      <div className="sidebar-content">
        {activeTab === 'files' && (root ? (
          <>
            <div className="sidebar-project">
              <span className="sidebar-project-name" title={root}>{baseName(root)}</span>
              <button className="sidebar-icon-btn" onClick={onSelectFolder} title="Başka klasör aç">⇄</button>
            </div>
            <FileTree root={root} activeFile={activeFile} contextFiles={contextFiles} onOpen={onOpenFile} onToggleContext={onToggleContext} />
          </>
        ) : (
          <button className="sidebar-btn-primary" onClick={onSelectFolder}>Proje klasörü aç</button>
        ))}

        {activeTab === 'chat' && (
          <div className="session-list">
            {sessions.map(s => (
              <div key={s.id} className={`session-item ${currentSessionId === s.id ? 'session-item--active' : ''}`}>
                <div className="session-title" onClick={() => onSelectSession(s.id)}>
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
