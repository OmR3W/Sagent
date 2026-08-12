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
  const { files, currentPath, activeFile, contextFiles, toggleContextFile, handleSelectFolder, handleFileClick, navigateUp, navigateInto } = useFileExplorer();
  const { terminalLogs, terminalInput, setTerminalInput, isTerminalOpen, setIsTerminalOpen, terminalEndRef, addLog, clearLogs, runShellCommand, handleTerminalSubmit } = useTerminal(currentPath);
  const { sessions, currentSessionId, saveCurrentSession, handleSelectSession, handleNewChat, handleDeleteSession } = useSession();

  const {
    messages, setMessages, input, setInput, attachedImage, setAttachedImage,
    loading, loadingText, handleSend, handleStopStream
  } = useChat(
    settings, isConnected, currentPath, contextFiles, terminalLogs,
    runShellCommand, saveCurrentSession, addLog
  );

  const [showPreview, setShowPreview] = useState(false);

  // Apply code snippet to the active file
  const handleApplyCode = async (code: string) => {
    if (!activeFile) {
      alert("Lütfen önce soldan bir dosya seçin.");
      return;
    }
    const res = await window.sagentAPI.writeFile(activeFile, code);
    if (res.error) alert(`Hata: ${res.error}`);
    else alert("Kod başarıyla dosyaya yazıldı.");
  };

  const onSelectSessionWrapper = async (id: string) => {
    const msgs = await handleSelectSession(id);
    if (msgs) setMessages(msgs);
  };

  const onNewChatWrapper = () => {
    const msgs = handleNewChat();
    setMessages(msgs);
  };

  return (
    <div className="app-container">
      <Sidebar 
        sessions={sessions}
        currentSessionId={currentSessionId}
        files={files}
        currentPath={currentPath}
        activeFile={activeFile}
        contextFiles={contextFiles}
        onSelectSession={onSelectSessionWrapper}
        onDeleteSession={async (id) => {
          const isCurrent = await handleDeleteSession(id);
          if (isCurrent) setMessages(handleNewChat());
        }}
        onNewChat={onNewChatWrapper}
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
            <button className={`btn-toggle ${showPreview ? 'btn-toggle--active' : ''}`} onClick={() => setShowPreview(!showPreview)}>
              Canvas {showPreview ? 'Açık' : 'Kapalı'}
            </button>
            
            <label className={`auto-approve-toggle ${settings.autoApprove ? 'auto-approve-toggle--active' : ''}`}>
              <input type="checkbox" checked={settings.autoApprove} onChange={e => updateSetting('autoApprove', e.target.checked)} />
              Oto-İzin
            </label>

            <button className={`btn-toggle ${isTerminalOpen ? 'btn-toggle--active' : ''}`} onClick={() => setIsTerminalOpen(!isTerminalOpen)}>
              Terminal {isTerminalOpen ? 'Kapat' : 'Aç'}
            </button>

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
              messages={messages} 
              loading={loading} 
              loadingText={loadingText} 
              isTerminalOpen={isTerminalOpen}
              onApplyCode={handleApplyCode}
              onRunCommand={cmd => { setTerminalInput(cmd); setIsTerminalOpen(true); }}
            />
            
            <ChatInput 
              input={input}
              onInputChange={setInput}
              onSend={handleSend}
              onStop={handleStopStream}
              loading={loading}
              isConnected={isConnected}
              activeFile={activeFile}
              contextFiles={contextFiles}
              attachedImage={attachedImage}
              onImageAttach={setAttachedImage}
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
        />
      )}
    </div>
  );
}

export default App;