import { useEffect, useRef, useState } from 'react';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import { Sidebar } from './components/Sidebar';
import { ChatArea } from './components/ChatArea';
import { ChatInput } from './components/ChatInput';
import { SettingsModal } from './components/SettingsModal';
import { PreviewCanvas } from './components/PreviewCanvas';
import { Editor, type EditorHandle } from './components/Editor';
import { TerminalPanel, type TerminalHandle } from './components/TerminalPanel';
import { QuickOpen } from './components/QuickOpen';

import { useSettings } from './hooks/useSettings';
import { useSession } from './hooks/useSession';
import { useProject } from './hooks/useProject';
import { useChat } from './hooks/useChat';
import type { IdeContext } from './types';
import { baseName } from './paths';

type Layout = { sidebar: number; chat: number; terminal: number };
const LAYOUT_KEY = 'sagent.layout';
const LIMITS: Record<keyof Layout, [number, number]> = { sidebar: [160, 600], chat: [300, 1000], terminal: [80, 2000] };

function loadLayout(): Layout {
  const def = { sidebar: 260, chat: 440, terminal: 260 };
  try { return { ...def, ...JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? '{}') }; } catch { return def; }
}

/** Sürüklenebilir panel ayırıcı; onDrag piksel farkını verir. */
const Splitter: React.FC<{ axis: 'x' | 'y'; onDrag: (delta: number) => void }> = ({ axis, onDrag }) => (
  <div
    className={`splitter splitter--${axis}`}
    onPointerDown={e => {
      const el = e.currentTarget;
      el.setPointerCapture(e.pointerId);
      let last = axis === 'x' ? e.clientX : e.clientY;
      const move = (ev: PointerEvent) => {
        const cur = axis === 'x' ? ev.clientX : ev.clientY;
        onDrag(cur - last);
        last = cur;
      };
      el.addEventListener('pointermove', move);
      el.addEventListener('lostpointercapture', () => el.removeEventListener('pointermove', move), { once: true });
    }}
  />
);

function App() {
  const { settings, isConnected, modelName, showSettings, setShowSettings, updateSetting } = useSettings();
  const { sessions, saveSession, loadSession, deleteSession } = useSession();
  const editorRef = useRef<EditorHandle>(null);
  const terminalRef = useRef<TerminalHandle>(null);
  const project = useProject(() => editorRef.current?.closeAll() ?? true);

  const [activeFile, setActiveFile] = useState<string | null>(null);
  /** Sohbete gidecek editör bağlamı; kullanıcı çipi kapatırsa bağlam değişene kadar null. */
  const [ide, setIde] = useState<IdeContext | null>(null);
  const [layout, setLayout] = useState(loadLayout);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);

  const mode = settings.permissionMode ?? 'default';
  const chat = useChat({
    currentPath: project.root,
    contextFiles: project.contextFiles,
    clearContextFiles: project.clearContextFiles,
    mode,
    onModeChange: m => updateSetting('permissionMode', m),
    saveSession,
    getIdeContext: () => (ide ? editorRef.current?.context() ?? null : null),
  });

  useEffect(() => {
    try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout)); } catch { /* depolama kapalı */ }
  }, [layout]);

  const resize = (key: keyof Layout, delta: number) =>
    setLayout(l => ({ ...l, [key]: Math.min(LIMITS[key][1], Math.max(LIMITS[key][0], l[key] + delta)) }));

  // Uygulama kısayolları editör ve terminalden önce yakalanır.
  const rootRef = useRef(project.root);
  rootRef.current = project.root;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || e.shiftKey || e.metaKey) return;
      if (e.code === 'KeyP' && rootRef.current) setQuickOpen(true);
      else if (e.code === 'Backquote' || e.code === 'KeyJ') setTerminalOpen(o => !o);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const openFile = (p: string) => {
    setShowPreview(false);
    editorRef.current?.open(p);
  };

  const handleApplyCode = (code: string) => {
    if (editorRef.current?.applyCode(code)) setShowPreview(false);
    else chat.setNotice({ kind: 'info', text: 'Önce editörde bir dosya aç; kod onun yerine yazılır (Ctrl+Z ile geri alınır).' });
  };

  const runInTerminal = (cmd: string) => {
    setTerminalOpen(true);
    terminalRef.current?.run(cmd);
  };

  return (
    <div className="app-container">
      <div className="app-main">
        <div className="sidebar-wrap" style={{ width: layout.sidebar }}>
          <Sidebar
            sessions={sessions}
            currentSessionId={chat.chatId}
            root={project.root}
            activeFile={activeFile}
            contextFiles={project.contextFiles}
            onSelectSession={async id => {
              const msgs = await loadSession(id);
              if (msgs) chat.loadChat(id, msgs);
            }}
            onDeleteSession={async id => {
              await deleteSession(id);
              if (id === chat.chatId) chat.loadChat(null, []);
            }}
            onSelectFolder={project.selectFolder}
            onOpenFile={openFile}
            onToggleContext={project.toggleContextFile}
          />
        </div>
        <Splitter axis="x" onDrag={d => resize('sidebar', d)} />

        <div className="workbench">
          <div className="workbench-editor" style={{ display: showPreview ? 'none' : 'flex' }}>
            <Editor
              ref={editorRef}
              root={project.root}
              onContextChange={c => { setActiveFile(c?.path ?? null); setIde(c); }}
              onError={text => chat.setNotice({ kind: 'error', text })}
              trackChanges={chat.running}
              autocomplete={settings.autocomplete ?? true}
            />
          </div>
          {showPreview && <PreviewCanvas onClose={() => setShowPreview(false)} />}
          {terminalOpen && <Splitter axis="y" onDrag={d => resize('terminal', -d)} />}
          <TerminalPanel ref={terminalRef} root={project.root} visible={terminalOpen} height={layout.terminal} onHide={() => setTerminalOpen(false)} />
        </div>

        <Splitter axis="x" onDrag={d => resize('chat', -d)} />
        <div className="chat-panel" style={{ width: layout.chat }}>
          <div className="chat-panel-header">
            <span>Ajan</span>
            <button className="chat-panel-new" onClick={() => chat.loadChat(null, [])} title="Yeni sohbet">+ Yeni sohbet</button>
          </div>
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
            onRunCommand={runInTerminal}
          />
          <ChatInput
            input={chat.input}
            onInputChange={chat.setInput}
            onSend={chat.send}
            onStop={chat.stop}
            running={chat.running}
            isConnected={isConnected}
            contextFiles={project.contextFiles}
            onToggleContextFile={project.toggleContextFile}
            attachedImage={chat.attachedImage}
            onImageAttach={chat.setAttachedImage}
            root={project.root}
            ide={ide}
            onDismissIde={() => setIde(null)}
            mode={mode}
            onModeChange={m => updateSetting('permissionMode', m)}
            onCycleMode={chat.cycleMode}
            usage={chat.usage}
          />
        </div>
      </div>

      <div className="statusbar">
        <button className="statusbar-item" onClick={project.selectFolder} title={project.root ?? 'Proje klasörü aç'}>
          ▣ {project.root ? baseName(project.root) : 'Klasör aç'}
        </button>
        <span className="statusbar-spacer" />
        <button className={`statusbar-item ${terminalOpen ? 'statusbar-item--on' : ''}`} onClick={() => setTerminalOpen(o => !o)} title="Ctrl+` / Ctrl+J">
          Terminal
        </button>
        <button className={`statusbar-item ${showPreview ? 'statusbar-item--on' : ''}`} onClick={() => setShowPreview(p => !p)}>
          Önizleme
        </button>
        <button className={`statusbar-item statusbar-model ${isConnected ? '' : 'statusbar-model--off'}`} onClick={() => setShowSettings(true)} title="Model ayarları">
          <span className="status-dot" /> {isConnected ? modelName : 'Model bağlı değil'}
        </button>
      </div>

      {quickOpen && project.root && <QuickOpen root={project.root} onOpen={openFile} onClose={() => setQuickOpen(false)} />}

      {showSettings && (
        <SettingsModal
          settings={settings}
          onUpdate={updateSetting}
          onClose={() => setShowSettings(false)}
          root={project.root}
        />
      )}
    </div>
  );
}

export default App;
