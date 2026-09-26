import { useState } from 'react';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import { Sidebar } from './components/Sidebar';
import { ChatArea } from './components/ChatArea';
import { ChatInput } from './components/ChatInput';
import { Terminal } from './components/Terminal';
import { SettingsModal } from './components/SettingsModal';
import { PreviewCanvas } from './components/PreviewCanvas';
import { FileViewer } from './components/FileViewer';

import { useSettings } from './hooks/useSettings';
import { useSession } from './hooks/useSession';
import { useFileExplorer } from './hooks/useFileExplorer';
import { useTerminal } from './hooks/useTerminal';
import { useChat } from './hooks/useChat';

function App() {
  const { settings, isConnected, modelName, showSettings, setShowSettings, updateSetting } = useSettings();
  const { files, currentPath, activeFile, contextFiles, toggleContextFile, clearContextFiles, handleSelectFolder, handleFileClick, navigateUp, navigateInto } = useFileExplorer();
  const { terminalLogs, terminalInput, setTerminalInput, isTerminalOpen, setIsTerminalOpen, terminalEndRef, clearLogs, handleTerminalSubmit } = useTerminal(currentPath);
  const { sessions, saveSession, loadSession, deleteSession } = useSession();

  const chat = useChat({
    currentPath, contextFiles, clearContextFiles,
    mode: settings.permissionMode ?? 'default',
    onModeChange: m => updateSetting('permissionMode', m),
    saveSession,
  });

  const [showPreview, setShowPreview] = useState(false);

  const handleApplyCode = async (code: string) => {
    if (!activeFile) { alert('Önce soldan bir dosya seç.'); return; }
    if (!window.confirm(`Bu kod ${activeFile} dosyasının tüm içeriğinin yerine yazılsın mı?`)) return;
    const res = await window.sagentAPI.writeFile(activeFile, code);
    if (res.error) alert(`Hata: ${res.error}`);
  };

  return (
    <div className="app-container">
      <Sidebar 
        sessions={sessions}
        currentSessionId={chat.chatId}
        files={files}
        currentPath={currentPath}
        activeFile={activeFile}
        contextFiles={contextFiles}
        onSelectSession={async id => {
          const msgs = await loadSession(id);
          if (msgs) chat.loadChat(id, msgs);
        }}
        onDeleteSession={async id => {
          await deleteSession(id);
          if (id === chat.chatId) chat.loadChat(null, []);
        }}
        onNewChat={() => chat.loadChat(null, [])}
        onSelectFolder={handleSelectFolder}
        onFileClick={handleFileClick}
        onToggleContext={toggleContextFile}
        onNavigateUp={navigateUp}
        onNavigateInto={navigateInto}
      />

      <div className="main-content">
        <div className="header">
          <div className="header-title">
            <span style={{ fontSize: '24px' }}>⚙️</span> Sagent
          </div>
          <div className="header-actions">
            <div className="header-group">
              <button className={`btn-toggle ${showPreview ? 'btn-toggle--active' : ''}`} onClick={() => setShowPreview(!showPreview)}>
                Canvas {showPreview ? 'Açık' : 'Kapalı'}
              </button>

              <button className={`btn-toggle ${isTerminalOpen ? 'btn-toggle--active' : ''}`} onClick={() => setIsTerminalOpen(!isTerminalOpen)}>
                Terminal {isTerminalOpen ? 'Kapat' : 'Aç'}
              </button>
            </div>

            <div className="header-divider" />

            <div className={`status-badge ${isConnected ? 'status-badge--connected' : 'status-badge--disconnected'}`} onClick={() => setShowSettings(true)}>
              <div className="status-dot"></div>
              {isConnected ? modelName : 'Bağlantı Koptu'}
              <span>⚙️</span>
            </div>
          </div>
        </div>

        <div className="chat-and-viewer-container">
          <div className="chat-section">
            <ChatArea
              messages={chat.messages}
              running={chat.running}
              streaming={chat.streaming}
              status={chat.status}
              permission={chat.permission}
              notice={chat.notice}
              onDismissNotice={() => chat.setNotice(null)}
              onRespond={chat.respond}
              onRewind={chat.rewind}
              onApplyCode={handleApplyCode}
              onRunCommand={cmd => { setTerminalInput(cmd); setIsTerminalOpen(true); }}
              isTerminalOpen={isTerminalOpen}
            />
            
            <ChatInput
              input={chat.input}
              onInputChange={chat.setInput}
              onSend={chat.send}
              onStop={chat.stop}
              running={chat.running}
              isConnected={isConnected}
              contextFiles={contextFiles}
              onToggleContextFile={toggleContextFile}
              attachedImage={chat.attachedImage}
              onImageAttach={chat.setAttachedImage}
              files={files}
              currentPath={currentPath}
              mode={settings.permissionMode ?? 'default'}
              onModeChange={m => updateSetting('permissionMode', m)}
              onCycleMode={chat.cycleMode}
              usage={chat.usage}
            />

            {isTerminalOpen && (
              <Terminal 
                logs={terminalLogs}
                input={terminalInput}
                onInputChange={setTerminalInput}
                onSubmit={handleTerminalSubmit}
                onClear={clearLogs}
                endRef={terminalEndRef as React.RefObject<HTMLDivElement>}
                currentPath={currentPath}
              />
            )}
          </div>

          <div className="viewer-section">
            {showPreview ? (
              <PreviewCanvas onClose={() => setShowPreview(false)} />
            ) : (
              <FileViewer filePath={activeFile} />
            )}
          </div>
        </div>
      </div>

      {showSettings && (
        <SettingsModal 
          settings={settings} 
          onUpdate={updateSetting} 
          onClose={() => setShowSettings(false)} 
          root={currentPath}
        />
      )}
    </div>
  );
}

export default App;
