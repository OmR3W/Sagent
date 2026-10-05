import { useEffect, useRef, useState } from 'react';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import { Sidebar, type SideTab } from './components/Sidebar';
import { ChatArea } from './components/ChatArea';
import { ChatInput } from './components/ChatInput';
import { Timeline } from './components/Timeline';
import { BestOfPanel } from './components/BestOfPanel';
import { SettingsModal } from './components/SettingsModal';
import { ElicitDialog } from './components/ElicitDialog';
import { BrowserPanel } from './components/BrowserPanel';
import { Editor, type EditorHandle } from './components/Editor';
import { TerminalPanel, type TerminalHandle } from './components/TerminalPanel';
import { QuickOpen } from './components/QuickOpen';
import { ProblemsPanel } from './components/ProblemsPanel';
import { DebugPanel } from './components/DebugPanel';
import { useDebug, type DebugCmd } from './hooks/useDebug';
import { countProblems, useProblems } from './hooks/useProblems';
import { SearchPanel } from './components/SearchPanel';
import { GitPanel } from './components/GitPanel';
import { DiffView, type DiffSpec } from './components/DiffView';
import { useGit } from './hooks/useGit';
import type { monaco } from './monaco';

import { useSettings } from './hooks/useSettings';
import { useSession } from './hooks/useSession';
import { useProject } from './hooks/useProject';
import { useChat } from './hooks/useChat';
import type { AcpAgentInfo, Checkpoint, IdeContext } from './types';
import { baseName } from './paths';

type Panel = 'terminal' | 'problems' | 'debug';
const lineAt = (line: number) => ({ startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: 1 });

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
  /** Alt panel: terminal, Sorunlar ya da hata ayıklama. */
  const [panel, setPanel] = useState<Panel | null>(null);
  const [showPreview, setShowPreview] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [sideTab, setSideTab] = useState<SideTab>('files');
  const [searchFocus, setSearchFocus] = useState(0);
  const [diff, setDiff] = useState<DiffSpec | null>(null);
  const [focusMsg, setFocusMsg] = useState<{ index: number; query: string; n: number } | null>(null);
  /** Zaman çizelgesi: false = kapalı, null = yükleniyor. */
  const [timeline, setTimeline] = useState<Checkpoint[] | null | false>(false);
  const problems = useProblems(project.root);
  const counts = countProblems(problems);
  const git = useGit(project.root);
  const gitChanges = new Set(git.status?.files.map(f => f.path)).size;

  const debug = useDebug(project.root, f => { setPanel('debug'); openFile(f.file!, lineAt(f.line)); });
  const debugRef = useRef({ debug, activeFile });
  debugRef.current = { debug, activeFile };

  const togglePanel = (p: Panel) => setPanel(cur => (cur === p ? null : p));
  const showSide = (t: SideTab) => {
    setSideTab(t);
    if (t === 'search') setSearchFocus(n => n + 1);
  };

  const mode = settings.permissionMode ?? 'default';
  /** Sohbet ajanı seçicisi için ACP ajanları (özel ajanlar değişince yenilenir). */
  const [agents, setAgents] = useState<AcpAgentInfo[]>([]);
  useEffect(() => { window.sagentAPI.acpAgents().then((r: { agents: AcpAgentInfo[] }) => setAgents(r.agents)); }, [settings.acpAgents]);
  const [settingsSection, setSettingsSection] = useState<string>();
  const chat = useChat({
    currentPath: project.root,
    contextFiles: project.contextFiles,
    clearContextFiles: project.clearContextFiles,
    mode,
    onModeChange: m => updateSetting('permissionMode', m),
    saveSession,
    deleteSession,
    getIdeContext: () => (ide ? editorRef.current?.context() ?? null : null),
    openSettings: section => { setSettingsSection(section); setShowSettings(true); },
    openFile: p => openFile(p),
    model: settings.apiModel,
    localModels: settings.apiProvider === 'local' || settings.apiProvider === 'ollama',
    onModelChange: m => updateSetting('apiModel', m),
  });

  useEffect(() => {
    try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout)); } catch { /* depolama kapalı */ }
  }, [layout]);

  /** Başka sohbetlerde çalışan ajanların durumu. */
  const background = Object.entries(chat.busy).filter(([id]) => id !== chat.chatId).map(([, s]) => s);

  useEffect(() => setTimeline(false), [chat.chatId]);
  const openSession = async (id: string) => {
    const s = await loadSession(id);
    if (s) chat.loadChat(id, s.messages, s.worktree, s.goal);
  };
  const openTimeline = () => {
    setTimeline(null);
    chat.checkpoints().then(f => setTimeline(t => (t === false ? t : f))); // bu arada kapandıysa açma
  };
  const closeTimeline = () => {
    setTimeline(false);
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.chat-textarea')?.focus());
  };

  const resize = (key: keyof Layout, delta: number) =>
    setLayout(l => ({ ...l, [key]: Math.min(LIMITS[key][1], Math.max(LIMITS[key][0], l[key] + delta)) }));

  // Uygulama kısayolları editör ve terminalden önce yakalanır.
  const rootRef = useRef(project.root);
  rootRef.current = project.root;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Hata ayıklama: F5 başlat/devam, Shift+F5 durdur, Ctrl+Shift+F5 yeniden, F6 duraklat, F10/F11/Shift+F11 adımlar
      if (/^F(5|6|10|11)$/.test(e.key) && !e.altKey && !e.metaKey) {
        const { debug: d, activeFile: file } = debugRef.current;
        const start = () => { setPanel('debug'); void d.start(file); };
        const on = (cmd: DebugCmd, when: boolean) => (when ? () => d.command(cmd) : null);
        const idle = d.status === 'idle', paused = d.status === 'paused';
        const acts: Record<string, (() => void) | null> = {
          F5: idle ? start : on('continue', paused), 'Shift+F5': on('stop', !idle), 'Ctrl+Shift+F5': idle ? null : start,
          F6: on('pause', d.status === 'running'), F10: on('stepOver', paused), F11: on('stepInto', paused), 'Shift+F11': on('stepOut', paused),
        };
        const act = acts[`${e.ctrlKey ? 'Ctrl+' : ''}${e.shiftKey ? 'Shift+' : ''}${e.key}`];
        if (!act) return;
        act();
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (!e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.shiftKey) {
        if (e.code === 'KeyF') showSide('search');
        else if (e.code === 'KeyG') showSide('git');
        else if (e.code === 'KeyE') showSide('files');
        else if (e.code === 'KeyM') togglePanel('problems');
        else if (e.code === 'KeyD') togglePanel('debug');
        else return;
      } else if (e.code === 'KeyP' && rootRef.current) setQuickOpen(true);
      else if (e.code === 'Backquote' || e.code === 'KeyJ') togglePanel('terminal');
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const openFile = (p: string, at?: monaco.IRange) => {
    setShowPreview(false);
    setDiff(null);
    editorRef.current?.open(p, at);
  };

  const handleApplyCode = (code: string) => {
    if (editorRef.current?.applyCode(code)) setShowPreview(false);
    else chat.setNotice({ kind: 'info', text: 'Önce editörde bir dosya aç; kod onun yerine yazılır (Ctrl+Z ile geri alınır).' });
  };

  const runInTerminal = (cmd: string) => {
    setPanel('terminal');
    terminalRef.current?.run(cmd);
  };

  // Tarayıcı ilk açılışta kurulur, sonra kapatılsa da sayfası (ve ajanın erişimi) kalır.
  const [browserMounted, setBrowserMounted] = useState(false);
  if (showPreview && !browserMounted) setBrowserMounted(true);
  useEffect(() => window.sagentAPI.on('browser-show', () => setShowPreview(true)), []);

  return (
    <div className="app-container">
      <div className="app-main">
        <div className="sidebar-wrap" style={{ width: layout.sidebar }}>
          <Sidebar
            tab={sideTab}
            onTab={showSide}
            gitCount={gitChanges}
            search={project.root && (
              <SearchPanel
                root={project.root}
                focusKey={searchFocus}
                onOpen={openFile}
                transform={(p, fn) => editorRef.current?.transform(p, fn) ?? Promise.resolve('Editör hazır değil.')}
              />
            )}
            git={project.root && <GitPanel root={project.root} git={git} onOpen={p => openFile(p)} onDiff={setDiff} />}
            sessions={sessions}
            currentSessionId={chat.chatId}
            busy={chat.busy}
            root={project.root}
            activeFile={activeFile}
            contextFiles={project.contextFiles}
            onSelectSession={openSession}
            onOpenHit={async (id, index, query) => {
              const s = await loadSession(id);
              if (!s) return;
              chat.loadChat(id, s.messages, s.worktree, s.goal);
              setFocusMsg({ index, query, n: Date.now() });
            }}
            onDeleteSession={async id => {
              const s = await loadSession(id);
              chat.discard(id);
              if (s?.worktree && window.confirm(`Bu sohbetin worktree'si (${s.worktree.branch}) de silinsin mi?

Projeye birleştirilmemiş değişiklikler kaybolur.`)) await window.sagentAPI.worktreeRemove(s.worktree);
              await deleteSession(id);
            }}
            onSelectFolder={project.selectFolder}
            onOpenFile={openFile}
            onToggleContext={project.toggleContextFile}
          />
        </div>
        <Splitter axis="x" onDrag={d => resize('sidebar', d)} />

        <div className="workbench">
          <div className="workbench-editor" style={{ display: showPreview || diff ? 'none' : 'flex' }}>
            <Editor
              ref={editorRef}
              root={project.root}
              onContextChange={c => { setActiveFile(c?.path ?? null); setIde(c); }}
              onError={text => chat.setNotice({ kind: 'error', text })}
              trackChanges={chat.projectRunning}
              autocomplete={settings.autocomplete ?? true}
              formatOnSave={settings.formatOnSave ?? false}
              nextEdit={settings.nextEdit ?? false}
              breakpoints={debug.breakpoints}
              pausedAt={debug.pausedAt}
              onBreakpoints={debug.setBreakpoints}
            />
          </div>
          {browserMounted && <BrowserPanel visible={showPreview} onClose={() => setShowPreview(false)} onPick={chat.setElement} />}
          {diff && !showPreview && <DiffView spec={diff} onOpen={() => openFile(diff.path)} onClose={() => setDiff(null)} />}
          {panel && <Splitter axis="y" onDrag={d => resize('terminal', -d)} />}
          <TerminalPanel ref={terminalRef} root={project.root} visible={panel === 'terminal'} height={layout.terminal} onHide={() => setPanel(null)} />
          {panel === 'problems' && (
            <ProblemsPanel root={project.root} problems={problems} height={layout.terminal} onOpen={openFile} onHide={() => setPanel(null)} />
          )}
          {panel === 'debug' && (
            <DebugPanel debug={debug} root={project.root} activeFile={activeFile} height={layout.terminal} onOpen={(p, line) => openFile(p, lineAt(line))} onHide={() => setPanel(null)} />
          )}
        </div>

        <Splitter axis="x" onDrag={d => resize('chat', -d)} />
        <div className="chat-panel" style={{ width: layout.chat }}>
          <div className="chat-panel-header">
            <span>Ajan</span>
            {chat.worktree && <span className="chat-worktree" title={chat.worktree.path}>⎇ {chat.worktree.branch}</span>}
            {background.length > 0 && (
              <button className="chat-background" onClick={() => showSide('chat')} title="Başka sohbetlerde çalışan ajanlar (Sohbetler sekmesinden geç)">
                ● {background.length} arka planda{background.includes('ask') ? ' · onay bekliyor' : ''}
              </button>
            )}
            <span className="statusbar-spacer" />
            {chat.worktree && !chat.running && (
              <>
                <button className="chat-panel-new" onClick={chat.mergeWorktree} title="Worktree'deki değişiklikleri projeye al (hazırlanmış/staged olarak)">Birleştir</button>
                <button className="chat-panel-new" onClick={chat.removeWorktree} title="Worktree'yi ve dalını sil">Sil</button>
              </>
            )}
            <button className="chat-panel-new" onClick={chat.newWorktreeChat} title="Projenin ayrı bir kopyasında (git worktree) yeni sohbet: aynı anda çalışan ajanlar birbirinin dosyasına dokunmaz">+ Worktree</button>
            <button className="chat-panel-new" onClick={openTimeline} title="Zaman çizelgesi: önceki mesaja git, oradan dallan ya da geri al (Esc Esc)" aria-label="Zaman çizelgesi">⟲</button>
            <button className="chat-panel-new" onClick={() => chat.loadChat(null, [])} title="Yeni sohbet">+ Yeni sohbet</button>
          </div>
          {timeline !== false && (
            <Timeline
              messages={chat.messages}
              files={timeline}
              running={chat.running}
              onGo={index => { closeTimeline(); setFocusMsg({ index, query: '', n: Date.now() }); }}
              onFork={id => { closeTimeline(); chat.fork(id); }}
              onRewind={(id, how) => { closeTimeline(); chat.rewind(id, how); }}
              onClose={closeTimeline}
            />
          )}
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
            onFork={chat.fork}
            onApplyCode={handleApplyCode}
            onRunCommand={runInTerminal}
            focus={focusMsg}
          />
          {chat.bestOf.map(g => (
            <BestOfPanel key={g.id} group={g} busy={chat.busy} current={chat.chatId} onOpen={openSession} onPick={aid => chat.pickBest(g.id, aid)} onCancel={() => chat.cancelBestOf(g.id)} />
          ))}
          {chat.goal && (
            <div className="chat-goal" title={chat.goal.text}>
              <span>🎯</span>
              <span className="chat-goal-text">{chat.goal.text}</span>
              <span className="chat-goal-check">{chat.goal.check ? `denetim: ${chat.goal.check}` : 'model denetler'}</span>
              <button onClick={chat.clearGoal} disabled={chat.running} title={chat.running ? 'Önce ajanı durdur' : 'Hedefi kaldır'} aria-label="Hedefi kaldır">✕</button>
            </div>
          )}
          <ChatInput
            input={chat.input}
            onInputChange={chat.setInput}
            onSend={chat.send}
            onStop={chat.stop}
            running={chat.running}
            isConnected={isConnected || !!settings.chatAgent}
            contextFiles={project.contextFiles}
            onToggleContextFile={project.toggleContextFile}
            attachedImage={chat.attachedImage}
            onImageAttach={chat.setAttachedImage}
            root={project.root}
            ide={ide}
            onDismissIde={() => setIde(null)}
            element={chat.element}
            onNote={chat.saveNote}
            onDismissElement={() => chat.setElement(null)}
            mode={mode}
            onModeChange={m => updateSetting('permissionMode', m)}
            onCycleMode={chat.cycleMode}
            agents={agents}
            agent={settings.chatAgent ?? ''}
            onAgentChange={id => updateSetting('chatAgent', id)}
            queued={chat.queued}
            usage={chat.usage}
            btw={chat.btw}
            onCloseBtw={chat.closeBtw}
            sessions={sessions.filter(s => s.id !== chat.chatId)}
            contextChats={chat.contextChats}
            onToggleContextChat={chat.toggleContextChat}
            onTimeline={openTimeline}
          />
        </div>
      </div>

      <div className="statusbar">
        <button className="statusbar-item" onClick={project.selectFolder} title={project.root ?? 'Proje klasörü aç'}>
          ▣ {project.root ? baseName(project.root) : 'Klasör aç'}
        </button>
        {git.status && (
          <button className="statusbar-item" onClick={() => showSide('git')} title={`Git: ${git.status.branch}${git.status.upstream ? ` ↔ ${git.status.upstream}` : ''} (Ctrl+Shift+G)`}>
            ⎇ {git.status.branch}{git.status.ahead ? ` ↑${git.status.ahead}` : ''}{git.status.behind ? ` ↓${git.status.behind}` : ''}
          </button>
        )}
        <button className={`statusbar-item ${panel === 'problems' ? 'statusbar-item--on' : ''}`} onClick={() => togglePanel('problems')} title="Sorunlar (Ctrl+Shift+M)">
          <span className={counts.errors ? 'statusbar-errors' : ''}>⊗ {counts.errors}</span>
          <span className={counts.warnings ? 'statusbar-warnings' : ''}>⚠ {counts.warnings}</span>
        </button>
        <button className={`statusbar-item ${panel === 'debug' ? 'statusbar-item--on' : ''} ${debug.status === 'paused' ? 'statusbar-debug--paused' : ''}`} onClick={() => togglePanel('debug')} title="Hata ayıklama (Ctrl+Shift+D) · F5 başlat, F9 kesme noktası">
          {debug.status === 'idle' ? '▷ Hata ayıkla' : debug.status === 'paused' ? '⏸ Duraklatıldı' : '● Hata ayıklanıyor'}
        </button>
        <span className="statusbar-spacer" />
        <button className={`statusbar-item ${panel === 'terminal' ? 'statusbar-item--on' : ''}`} onClick={() => togglePanel('terminal')} title="Ctrl+` / Ctrl+J">
          Terminal
        </button>
        <button className={`statusbar-item ${showPreview ? 'statusbar-item--on' : ''}`} onClick={() => setShowPreview(p => !p)}>
          Tarayıcı
        </button>
        <button className={`statusbar-item statusbar-model ${isConnected || settings.chatAgent ? '' : 'statusbar-model--off'}`} onClick={() => setShowSettings(true)} title="Model ayarları">
          <span className="status-dot" /> {settings.chatAgent ? agents.find(a => a.id === settings.chatAgent)?.name ?? settings.chatAgent : isConnected ? modelName : 'Model bağlı değil'}
        </button>
      </div>

      {quickOpen && project.root && <QuickOpen root={project.root} onOpen={openFile} onClose={() => setQuickOpen(false)} />}

      {showSettings && (
        <SettingsModal
          settings={settings}
          onUpdate={updateSetting}
          onClose={() => { setShowSettings(false); setSettingsSection(undefined); }}
          root={project.root}
          section={settingsSection}
          onRunInTerminal={cmd => { setShowSettings(false); setSettingsSection(undefined); runInTerminal(cmd); }}
          onOpenFile={p => { setShowSettings(false); setSettingsSection(undefined); openFile(p); }}
        />
      )}
      <ElicitDialog />
    </div>
  );
}

export default App;
