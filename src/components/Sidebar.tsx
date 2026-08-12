import React from 'react';
import type { SessionSummary, FileItem } from '../types';

interface SidebarProps {
  sessions: SessionSummary[];
  currentSessionId: string | null;
  files: FileItem[];
  currentPath: string | null;
  activeFile: string | null;
  contextFiles: string[];
  onSelectSession: (id: string) => void;
  onDeleteSession: (id: string) => void;
  onNewChat: () => void;
  onSelectFolder: () => void;
  onFileClick: (name: string) => void;
  onToggleContext: (name: string) => void;
  onNavigateUp: () => void;
  onNavigateInto: (name: string) => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  sessions, currentSessionId, files, currentPath, activeFile, contextFiles,
  onSelectSession, onDeleteSession, onNewChat, onSelectFolder,
  onFileClick, onToggleContext, onNavigateUp, onNavigateInto
}) => {
  const [activeTab, setActiveTab] = React.useState<'chat' | 'files'>('chat');

  return (
    <div className="sidebar">
      <div className="sidebar-tabs">
        <button 
          className={`sidebar-tab ${activeTab === 'chat' ? 'sidebar-tab--active' : ''}`}
          onClick={() => setActiveTab('chat')}
        >Sohbetler</button>
        <button 
          className={`sidebar-tab ${activeTab === 'files' ? 'sidebar-tab--active' : ''}`}
          onClick={() => setActiveTab('files')}
        >Dosyalar</button>
      </div>

      <div className="sidebar-content">
        {activeTab === 'chat' && (
          <>
            <button className="sidebar-btn-primary" onClick={onNewChat}>+ Yeni Sohbet</button>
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
          </>
        )}

        {activeTab === 'files' && (
          <>
            <button className="sidebar-btn-primary" onClick={onSelectFolder}>
              {currentPath ? 'Klasör Değiştir' : 'Proje Klasörü Seç'}
            </button>
            {currentPath && (
              <div className="file-explorer">
                <div className="file-path" title={currentPath}>
                  {currentPath.split('\\').pop() || currentPath}
                </div>
                <div className="file-item file-item--directory" onClick={onNavigateUp}>
                  📂 .. (Üst Klasör)
                </div>
                {files.map((f, i) => {
                  const fullPath = currentPath + '\\' + f.name;
                  const isContext = contextFiles.includes(fullPath);
                  return (
                    <div 
                      key={i} 
                      className={`file-item ${f.isDirectory ? 'file-item--directory' : ''} ${activeFile === fullPath ? 'file-item--active' : ''} ${isContext ? 'file-item--context' : ''}`}
                    >
                      <span className="file-item-name" onClick={() => f.isDirectory ? onNavigateInto(f.name) : onFileClick(f.name)}>
                        {f.isDirectory ? '📁' : '📄'} {f.name}
                      </span>
                      {!f.isDirectory && (
                        <button className="file-context-btn" onClick={(e) => { e.stopPropagation(); onToggleContext(fullPath); }} title="Bağlama Ekle/Çıkar">
                          {isContext ? '★' : '☆'}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
