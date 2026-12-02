import React, { useEffect, useMemo, useRef, useState } from 'react';
import '@fontsource-variable/geologica';
import { Sidebar, type SideTab } from './components/Sidebar';
import { ChatArea, type ChatView } from './components/ChatArea';
import { ChatInput, BUILTIN } from './components/ChatInput';
import { Timeline } from './components/Timeline';
import { BestOfPanel } from './components/BestOfPanel';
import { SettingsModal, SETTINGS_TABS } from './components/SettingsModal';
import { ElicitDialog } from './components/ElicitDialog';
import { BrowserPanel } from './components/BrowserPanel';
import { Editor, type EditorHandle } from './components/Editor';
import { TerminalPanel, type TerminalHandle } from './components/TerminalPanel';
import { QuickOpen, type PaletteCommand } from './components/QuickOpen';
import { ProblemsPanel } from './components/ProblemsPanel';
import { DebugPanel } from './components/DebugPanel';
import { ChangesPane } from './components/ChangesPane';
import { PlanPane } from './components/PlanPane';
import { latestTodos } from './todos';
import { useDebug, type DebugCmd } from './hooks/useDebug';
import { countProblems, useProblems } from './hooks/useProblems';
import { SearchPanel } from './components/SearchPanel';
import { GitPanel } from './components/GitPanel';
import { TestPanel } from './components/TestPanel';
import { DiffView, type DiffSpec } from './components/DiffView';
import { useGit } from './hooks/useGit';
import type { monaco } from './monaco';

import { useSettings } from './hooks/useSettings';
import { useSession } from './hooks/useSession';
import { useProject } from './hooks/useProject';
import { MODES, useChat } from './hooks/useChat';
import type { AcpAgentInfo, Checkpoint, IdeContext } from './types';
import { baseName, isAbs, joinPath, pathKey, samePath } from './paths';
import { ZOOM_KEYS, zoomStep } from './theme';
import { t } from './i18n';

type Panel = 'terminal' | 'problems' | 'debug';
type PaneTab = 'changes' | 'plan' | 'panel' | 'browser' | 'diff' | 'editor';
const VIEW_LABEL: Record<ChatView, string> = { ozet: t('Özet'), normal: 'Normal', detay: t('Ayrıntılı') };
const lineAt = (line: number) => ({ startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: 1 });

/** Genişlikler (px): kenar çubuğu, sohbet düzeninde sağ panel, editör düzeninde sohbet sütunu, alt panel yüksekliği. */
type Layout = { side: number; pane: number; center: number; bottom: number };
const LIMITS: Record<keyof Layout, [number, number]> = { side: [200, 480], pane: [320, 1400], center: [320, 900], bottom: [100, 1200] };

const load = <T,>(key: string, def: T): T => {
  try {
    const v = localStorage.getItem(key);
    return v ? (typeof def === 'object' ? { ...def, ...JSON.parse(v) } : JSON.parse(v)) : def;
  } catch {
    return def;
  }
};
const keep = (key: string, v: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* depolama kapalı */
  }
};

/** Sürüklenebilir ayırıcı; onDrag piksel farkını verir. */
const Splitter: React.FC<{ axis: 'x' | 'y'; className?: string; onDrag: (delta: number) => void }> = ({ axis, className = '', onDrag }) => (
  <div
    className={`splitter splitter--${axis} ${className}`}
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

// Değiştirilebilen uygulama kısayolları; tuş KeyboardEvent.code ile tutulur (klavye düzeninden bağımsız).
// term: terminal odaktayken de çalışır (diğerleri kabuğun Ctrl tuşlarına kalır).
const BINDABLE = [
  { id: 'newChat', label: t('Yeni sohbet'), def: ['Ctrl+KeyN'] },
  { id: 'mode', label: t('Sohbet ya da editör düzeni'), def: ['Ctrl+KeyE'] },
  { id: 'pane', label: t('Paneli aç ya da kapat · editörde böl'), def: ['Ctrl+Backslash'] },
  { id: 'view', label: t('Görünümü değiştir'), def: ['Ctrl+KeyO'] },
  { id: 'quickOpen', label: t('Dosya aç'), def: ['Ctrl+KeyP'], term: true },
  { id: 'palette', label: t('Komut paleti'), def: ['Ctrl+Shift+KeyP'], term: true },
  { id: 'terminal', label: 'Terminal', def: ['Ctrl+Backquote', 'Ctrl+KeyJ'], term: true },
  { id: 'search', label: t('Projede ara'), def: ['Ctrl+Shift+KeyF'], term: true },
  { id: 'git', label: 'Git', def: ['Ctrl+Shift+KeyG'], term: true },
  { id: 'files', label: t('Dosyalar'), def: ['Ctrl+Shift+KeyE'], term: true },
  { id: 'problems', label: t('Sorunlar'), def: ['Ctrl+Shift+KeyM'], term: true },
  { id: 'debug', label: t('Hata ayıklama paneli'), def: ['Ctrl+Shift+KeyD'], term: true },
  { id: 'keys', label: t('Bu liste'), def: ['Ctrl+Slash'] },
] as const;
type BindId = (typeof BINDABLE)[number]['id'];
const CODE_LABEL: Record<string, string> = {
  Backslash: '\\',
  Backquote: '`',
  Slash: '/',
  Minus: '-',
  Equal: '=',
  Comma: ',',
  Period: '.',
  Semicolon: ';',
  Quote: "'",
  BracketLeft: '[',
  BracketRight: ']',
};
const comboOf = (e: KeyboardEvent) => `${e.ctrlKey ? 'Ctrl+' : ''}${e.shiftKey ? 'Shift+' : ''}${e.code}`;
/** "Ctrl+Shift+KeyG" → "Ctrl Shift G" */
const showCombo = (c: string) =>
  c
    .split('+')
    .map(p => CODE_LABEL[p] ?? p.replace(/^(Key|Digit)/, ''))
    .join(' ');

const FIXED: [string, string][] = [
  [t('Önceki ya da sonraki sohbet'), 'Alt ↑ ↓'],
  [t('Dosyayı kaydet'), 'Ctrl S'],
  [t('Satır içi düzenle'), 'Ctrl K'],
  [t('Markdown önizleme'), 'Ctrl Shift V'],
  [t('Hata ayıklama'), 'F5 · F9'],
  [t('Yakınlaştır · uzaklaştır · sıfırla'), 'Ctrl = · Ctrl - · Ctrl 0'],
  [t('İzin modu'), 'Shift Tab'],
  [t('Ajanı durdur · zaman çizelgesi'), 'Esc · Esc Esc'],
];
const kbds = (keys: string) => keys.split(' ').map((k, i) => (k === '·' ? <span key={i}> · </span> : <kbd key={i}>{k}</kbd>));

function App() {
  const { settings, isConnected, modelName, showSettings, setShowSettings, updateSetting } = useSettings();
  const { sessions, saveSession, loadSession, deleteSession } = useSession();
  const editorRef = useRef<EditorHandle>(null);
  const terminalRef = useRef<TerminalHandle>(null);
  const project = useProject(() => editorRef.current?.closeAll() ?? true);
  const root = project.root;
  /** Çalışma alanına eklenen ek klasörler (ana klasörün ayarında saklanır); ajan da bunları okuyup düzenleyebilir. */
  const wsKey = root ? (Object.keys(settings.workspaceFolders ?? {}).find(k => samePath(k, root)) ?? root) : null;
  const extraRoots = useMemo(
    () => (wsKey ? (settings.workspaceFolders?.[wsKey] ?? []).filter(d => !samePath(d, root!)) : []),
    [settings.workspaceFolders, wsKey, root],
  );
  const roots = useMemo(() => (root ? [root, ...extraRoots] : []), [root, extraRoots]);
  useEffect(() => {
    if (roots.length) window.sagentAPI.watchRoot(roots);
  }, [roots]);
  const setExtraRoots = (dirs: string[]) => wsKey && updateSetting('workspaceFolders', { ...settings.workspaceFolders, [wsKey]: dirs });
  const addRoot = async () => {
    const dir: string | null = await window.sagentAPI.selectFolder();
    if (dir && root && !roots.some(r => samePath(r, dir))) setExtraRoots([...extraRoots, dir]);
  };

  const [activeFile, setActiveFile] = useState<string | null>(null);
  /** Sohbete gidecek editör bağlamı; kullanıcı çipi kapatırsa bağlam değişene kadar null. */
  const [ide, setIde] = useState<IdeContext | null>(null);
  const [layout, setLayout] = useState(() => load<Layout>('sagent.layout2', { side: 264, pane: 480, center: 400, bottom: 260 }));
  const [mode, setMode] = useState<'chat' | 'ide'>(() => load('sagent.mode', 'chat'));
  const [view, setView] = useState<ChatView>(() => load('sagent.view', 'normal'));
  const [paneOpen, setPaneOpen] = useState(false);
  const [paneTab, setPaneTab] = useState<PaneTab>(() => (mode === 'ide' ? 'editor' : 'changes'));
  /** Alt panelde seçili görünüm; editör düzeninde açık mı. Sohbet düzeninde "Terminal" sekmesi bunu tam boy gösterir. */
  const [bottom, setBottom] = useState<Panel>('terminal');
  const [bottomOpen, setBottomOpen] = useState(false);
  /** Hızlı açma kutusunun ilk sorgusu; null = kapalı, ">" ile başlarsa komut paleti. */
  const [quickOpen, setQuickOpen] = useState<string | null>(null);
  const [cursor, setCursor] = useState<{ line: number; col: number; lang: string } | null>(null);
  const [sideTab, setSideTab] = useState<SideTab>('chats');
  const [searchFocus, setSearchFocus] = useState(0);
  const [diff, setDiff] = useState<DiffSpec | null>(null);
  const [tabsHost, setTabsHost] = useState<HTMLElement | null>(null);
  const [focusMsg, setFocusMsg] = useState<{ index: number; query: string; n: number } | null>(null);
  /** Zaman çizelgesi: false = kapalı, null = yükleniyor. */
  const [timeline, setTimeline] = useState<Checkpoint[] | null | false>(false);
  const keysRef = useRef<HTMLDialogElement>(null);
  const problems = useProblems(root);
  const counts = countProblems(problems);
  const [gitPick, setGitPick] = useState<string | null>(null);
  const gitRoot = gitPick && roots.some(r => samePath(r, gitPick)) ? gitPick : root;
  const git = useGit(gitRoot);
  const isIde = mode === 'ide';

  useEffect(() => keep('sagent.layout2', layout), [layout]);
  useEffect(() => keep('sagent.mode', mode), [mode]);
  useEffect(() => keep('sagent.view', view), [view]);

  const debug = useDebug(root, f => {
    showPanel('debug');
    openFile(f.file!, lineAt(f.line));
  });
  const debugRef = useRef({ debug, activeFile });
  debugRef.current = { debug, activeFile };

  const showPane = (t: PaneTab) => {
    setPaneTab(t);
    setPaneOpen(true);
  };
  /** Alt panel: editör düzeninde aşağıda açılır, sohbet düzeninde sağ panelin "Terminal" sekmesinde. */
  const showPanel = (p: Panel) => {
    setBottom(p);
    if (modeRef.current === 'ide') setBottomOpen(true);
    else showPane('panel');
  };
  const togglePanel = (p: Panel) => {
    const shown = modeRef.current === 'ide' ? bottomRef.current.open : paneRef.current.open && paneRef.current.tab === 'panel';
    if (shown && bottomRef.current.p === p) {
      if (modeRef.current === 'ide') setBottomOpen(false);
      else setPaneOpen(false);
    } else showPanel(p);
  };
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const bottomRef = useRef({ p: bottom, open: bottomOpen });
  bottomRef.current = { p: bottom, open: bottomOpen };
  const paneRef = useRef({ open: paneOpen, tab: paneTab });
  paneRef.current = { open: paneOpen, tab: paneTab };

  const switchMode = (m: 'chat' | 'ide') => {
    setMode(m);
    // Editör düzeninde ana alan editördür; terminal aşağıda.
    if (m === 'ide') {
      setPaneTab('editor');
      if (paneTab === 'panel') setBottomOpen(true);
    }
  };

  const showSide = (t: SideTab) => {
    setSideTab(t);
    if (t === 'search') setSearchFocus(n => n + 1);
  };

  const permMode = settings.permissionMode ?? 'default';
  /** Sohbet ajanı seçicisi için ACP ajanları (özel ajanlar değişince yenilenir). */
  const [agents, setAgents] = useState<AcpAgentInfo[]>([]);
  useEffect(() => {
    window.sagentAPI.acpAgents().then((r: { agents: AcpAgentInfo[] }) => setAgents(r.agents));
  }, [settings.acpAgents]);
  const [settingsSection, setSettingsSection] = useState<string>();
  const chat = useChat({
    currentPath: root,
    contextFiles: project.contextFiles,
    clearContextFiles: project.clearContextFiles,
    mode: permMode,
    onModeChange: m => updateSetting('permissionMode', m),
    saveSession,
    deleteSession,
    getIdeContext: () => (ide ? (editorRef.current?.context() ?? null) : null),
    openSettings: section => {
      setSettingsSection(section);
      setShowSettings(true);
    },
    openFile: p => openFile(p),
    model: settings.apiModel,
    localModels: ['local', 'ollama', 'llamacpp'].includes(settings.apiProvider),
    onModelChange: m => updateSetting('apiModel', m),
  });

  /** Ajanın çalıştığı klasör: worktree sohbetinde kopyası. Değişiklikler paneli buna bakar. */
  const workRoot = chat.worktree?.path ?? root;
  const background = Object.entries(chat.busy)
    .filter(([id]) => id !== chat.chatId)
    .map(([, s]) => s);
  const current = sessions.find(s => s.id === chat.chatId);
  const title = current?.title ?? t('Yeni sohbet');
  const todos = latestTodos(chat.messages);
  /** Değişiklikler panelindeki incelenmemiş dosya sayısı (worktree sohbetinde kopyanınki). */
  const [unreviewed, setUnreviewed] = useState(0);

  /** Kenar çubuğundaki klasörler: eklenenler, açık klasör ve sohbeti olan klasörler. */
  const folders = [...(settings.folders ?? []), ...(root ? [root] : []), ...sessions.map(s => s.project).filter((p): p is string => !!p)].filter(
    (f, i, all) => all.findIndex(x => samePath(x, f)) === i,
  );

  useEffect(() => setTimeline(false), [chat.chatId]);

  /** Sohbet başka klasördeyse önce o klasör açılır (kaydedilmemiş dosya sorusu iptal edilirse sohbet de açılmaz). */
  const enter = (folder: string | undefined) => !folder || project.open(folder);
  const openSession = async (id: string) => {
    if (!enter(sessions.find(s => s.id === id)?.project)) return false;
    const s = await loadSession(id);
    if (s) chat.loadChat(id, s.messages, s.worktree, s.goal);
    return !!s;
  };
  const focusComposer = () => requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus());
  const addToComposer = (text: string) => {
    chat.setInput(
      chat.input.trim()
        ? `${chat.input.trimEnd()}

${text}`
        : text,
    );
    focusComposer();
  };
  const newChat = (folder?: string) => {
    if (!enter(folder)) return;
    chat.loadChat(null, []);
    focusComposer();
  };
  const addFolder = async () => {
    const dir = await project.selectFolder();
    if (dir && !(settings.folders ?? []).some(f => samePath(f, dir))) updateSetting('folders', [...(settings.folders ?? []), dir]);
  };
  const openTimeline = () => {
    setTimeline(null);
    chat.checkpoints().then(f => setTimeline(t => (t === false ? t : f))); // bu arada kapandıysa açma
  };
  const closeTimeline = () => {
    setTimeline(false);
    focusComposer();
  };

  const resize = (key: keyof Layout, delta: number) => setLayout(l => ({ ...l, [key]: Math.min(LIMITS[key][1], Math.max(LIMITS[key][0], l[key] + delta)) }));

  // Dosyalar sekmesi: açık klasördeki sohbetlerin değiştirdiği ve henüz commit edilmemiş dosyalar (pathKey → sohbet adı).
  const [marks, setMarks] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    if (sideTab !== 'files' || !root) return;
    let live = true;
    const list = sessions.filter(s => s.project && samePath(s.project, root)).slice(0, 20);
    const open = git.status ? new Set(git.status.files.map(f => pathKey(joinPath(git.status!.top, f.path)))) : null;
    Promise.all(list.map(async s => [s.title, await window.sagentAPI.agentCheckpoints(s.id, root)] as [string, Checkpoint[]])).then(rs => {
      const m = new Map<string, string>();
      for (const [t, cps] of rs)
        for (const c of cps)
          for (const f of c.files) {
            const k = pathKey(isAbs(f) ? f : joinPath(root, f)); // kökün içindekiler göreli gelir
            if (!m.has(k) && (!open || open.has(k))) m.set(k, t);
          }
      if (live) setMarks(m);
    });
    return () => {
      live = false;
    };
  }, [sideTab, root, sessions, git.status]);

  // Kullanıcının atadığı tuş varsayılanın yerine geçer; boş dize kısayolu kaldırır.
  const binds = (id: BindId) => {
    const own = settings.keybindings?.[id];
    return own === undefined ? [...BINDABLE.find(b => b.id === id)!.def] : own ? [own] : [];
  };
  const bound = (combo: string) => BINDABLE.find(b => binds(b.id).includes(combo));
  const [recording, setRecording] = useState<BindId | null>(null);
  const record = (e: React.KeyboardEvent) => {
    if (!recording) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') return setRecording(null);
    if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key) || !e.ctrlKey || e.altKey || e.metaKey) return; // Ctrl'li bir tuş beklenir
    const combo = comboOf(e.nativeEvent),
      next = { ...settings.keybindings, [recording]: combo };
    for (const b of BINDABLE) if (b.id !== recording && binds(b.id).includes(combo)) next[b.id] = ''; // aynı tuş tek eylemde kalır
    updateSetting('keybindings', next);
    setRecording(null);
  };

  // Uygulama kısayolları editör ve terminalden önce yakalanır.
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyRef.current = (e: KeyboardEvent) => {
    // Hata ayıklama: F5 başlat/devam, Shift+F5 durdur, Ctrl+Shift+F5 yeniden, F6 duraklat, F10/F11/Shift+F11 adımlar
    if (/^F(5|6|10|11)$/.test(e.key) && !e.altKey && !e.metaKey) {
      const { debug: d, activeFile: file } = debugRef.current;
      const start = () => {
        showPanel('debug');
        void d.start(file);
      };
      const on = (cmd: DebugCmd, when: boolean) => (when ? () => d.command(cmd) : null);
      const idle = d.status === 'idle',
        paused = d.status === 'paused';
      const acts: Record<string, (() => void) | null> = {
        F5: idle ? start : on('continue', paused),
        'Shift+F5': on('stop', !idle),
        'Ctrl+Shift+F5': idle ? null : start,
        F6: on('pause', d.status === 'running'),
        F10: on('stepOver', paused),
        F11: on('stepInto', paused),
        'Shift+F11': on('stepOut', paused),
      };
      const act = acts[`${e.ctrlKey ? 'Ctrl+' : ''}${e.shiftKey ? 'Shift+' : ''}${e.key}`];
      if (!act) return;
      act();
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    const t = e.target instanceof Element ? e.target : null;
    const inTerm = !!t?.closest('.xterm'),
      inCode = !!t?.closest('.monaco-editor');
    if (e.altKey && !e.ctrlKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && !inTerm && !inCode) {
      const i = sessions.findIndex(s => s.id === chat.chatId),
        next = sessions[e.key === 'ArrowUp' ? i - 1 : i + 1];
      if (next) void openSession(next.id);
    } else if (!e.ctrlKey || e.altKey || e.metaKey || recording)
      return; // kayıtta tuş pencereye gider
    else if (bound(comboOf(e))) {
      const b = bound(comboOf(e))!;
      if (inTerm && !('term' in b)) return; // kabuğun Ctrl+E/N/O tuşları terminalde kalsın
      if (b.id === 'keys' && inCode) return;
      (
        ({
          newChat: () => newChat(),
          mode: () => switchMode(isIde ? 'chat' : 'ide'),
          pane: () => (isIde || (paneOpen && paneTab === 'editor') ? editorRef.current?.toggleSplit() : setPaneOpen(o => !o)),
          view: () => setView(v => (v === 'ozet' ? 'normal' : v === 'normal' ? 'detay' : 'ozet')),
          quickOpen: () => setQuickOpen(root ? '' : '>'),
          palette: () => setQuickOpen('>'),
          terminal: () => togglePanel('terminal'),
          search: () => showSide('search'),
          git: () => showSide('git'),
          files: () => showSide('files'),
          problems: () => togglePanel('problems'),
          debug: () => togglePanel('debug'),
          keys: () => keysRef.current?.showModal(),
        }) satisfies Record<BindId, () => void>
      )[b.id]();
    } else if (e.key in ZOOM_KEYS || e.code === 'NumpadAdd' || e.code === 'NumpadSubtract' || e.code === 'Numpad0') {
      // Türkçe klavyede "=" Shift+0'dır; Shift'e bakılmaz
      const step = e.code === 'NumpadAdd' ? 1 : e.code === 'NumpadSubtract' ? -1 : e.code === 'Numpad0' ? 0 : ZOOM_KEYS[e.key];
      updateSetting('zoom', step ? zoomStep(settings.zoom ?? 0, step) : 0);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const openFile = (p: string, at?: monaco.IRange) => {
    showPane('editor');
    editorRef.current?.open(p, at);
  };

  const reviewInline = async (paths: string[]) => {
    showPane('editor');
    const n = await editorRef.current?.review(await chat.turnBase(paths));
    if (!n) chat.setNotice({ kind: 'info', text: t('Editörde incelenecek fark kalmadı (değişiklikler kabul edilmiş ya da dosyalar ikili).') });
  };

  const handleApplyCode = (code: string) => {
    if (editorRef.current?.applyCode(code)) showPane('editor');
    else chat.setNotice({ kind: 'info', text: t('Önce editörde bir dosya aç; kod onun yerine yazılır (Ctrl+Z ile geri alınır).') });
  };

  const runInTerminal = (cmd: string) => {
    showPanel('terminal');
    terminalRef.current?.run(cmd);
  };

  // Tarayıcı ilk açılışta kurulur, sonra kapatılsa da sayfası (ve ajanın erişimi) kalır.
  const [browserMounted, setBrowserMounted] = useState(false);
  if (paneTab === 'browser' && !browserMounted) setBrowserMounted(true);
  useEffect(() => window.sagentAPI.on('browser-show', () => showPane('browser')), []);

  const paneShown = isIde || paneOpen;
  const panelShown = isIde ? bottomOpen : paneShown && paneTab === 'panel';
  const tab = (t: PaneTab, label: React.ReactNode, extra?: React.ReactNode) => (
    <button className="tab" role="tab" aria-selected={paneTab === t} onClick={() => showPane(t)}>
      {label}
      {extra}
    </button>
  );
  const switcher = (
    <span className="seg seg--panel">
      {(
        [
          ['terminal', 'Terminal'],
          ['problems', t('Sorunlar') + (counts.errors + counts.warnings ? ` ${counts.errors + counts.warnings}` : '')],
          ['debug', debug.status === 'idle' ? t('Hata ayıklama') : debug.status === 'paused' ? t('Duraklatıldı') : t('Hata ayıklanıyor')],
        ] as const
      ).map(([p, label]) => (
        <button key={p} aria-pressed={bottom === p} onClick={() => setBottom(p)}>
          {label}
        </button>
      ))}
    </span>
  );
  const hidePanel = () => (isIde ? setBottomOpen(false) : setPaneOpen(false));

  const settingsAt = (section?: string) => {
    setSettingsSection(section);
    setShowSettings(true);
  };
  /** Komut paleti (Ctrl+Shift+P). Sohbet komutları giriş kutusuna yazılır; yazılı metin argüman olarak kalır (/ menüsü gibi). */
  const keyLabel = (id: BindId) => binds(id).map(c => showCombo(c).replaceAll(' ', '+'))[0];
  const commands: PaletteCommand[] = [
    { label: t('Yeni sohbet'), keys: keyLabel('newChat'), run: () => newChat() },
    { label: t("Worktree'de yeni sohbet"), run: chat.newWorktreeChat },
    { label: isIde ? t('Sohbet düzenine geç') : t('Editör düzenine geç'), keys: keyLabel('mode'), run: () => switchMode(isIde ? 'chat' : 'ide') },
    ...(!isIde ? [{ label: t('Paneli aç ya da kapat'), keys: keyLabel('pane'), run: () => setPaneOpen(o => !o) }] : []),
    {
      label: t('Editörü böl'),
      run: () => {
        showPane('editor');
        editorRef.current?.toggleSplit();
      },
    },
    ...(Object.keys(VIEW_LABEL) as ChatView[]).map(v => ({ label: t('Görünüm: {0}', VIEW_LABEL[v]), run: () => setView(v) })),
    { label: 'Terminal', keys: keyLabel('terminal'), run: () => togglePanel('terminal') },
    { label: t('Sorunlar'), keys: keyLabel('problems'), run: () => togglePanel('problems') },
    { label: t('Hata ayıklama'), keys: keyLabel('debug'), run: () => togglePanel('debug') },
    { label: t('Sohbetler'), run: () => showSide('chats') },
    { label: t('Dosyalar'), keys: keyLabel('files'), run: () => showSide('files') },
    { label: t('Projede ara'), keys: keyLabel('search'), run: () => showSide('search') },
    { label: 'Git', keys: keyLabel('git'), run: () => showSide('git') },
    { label: t('Testler'), run: () => showSide('tests') },
    { label: t('Değişiklikler'), run: () => showPane('changes') },
    { label: 'Plan', run: () => showPane('plan') },
    { label: t('Tarayıcı'), run: () => showPane('browser') },
    { label: t('Zaman çizelgesi'), keys: 'Esc Esc', run: openTimeline },
    { label: t('Klasör ekle ve aç'), run: addFolder },
    { label: t('Klavye kısayolları'), keys: keyLabel('keys'), run: () => keysRef.current?.showModal() },
    ...MODES.map(m => ({
      label: t('İzin modu: {0}', m.label),
      keys: m.value === permMode ? t('şu an') : undefined,
      run: () => updateSetting('permissionMode', m.value),
    })),
    { label: t('Ayarlar'), run: () => settingsAt() },
    ...SETTINGS_TABS.map(([id, label]) => ({ label: t('Ayarlar: {0}', label), run: () => settingsAt(id) })),
    ...BUILTIN.map(c => ({
      label: `/${c.name} · ${c.description}`,
      run: () => {
        chat.setInput(`/${c.name} ${chat.input.trimStart()}`);
        focusComposer();
      },
    })),
  ];

  return (
    <div
      className={`app ${isIde ? 'ide' : ''} ${paneShown ? '' : 'nopane'}`}
      style={{
        gridTemplateColumns: isIde ? `${layout.side}px minmax(0, 1fr) ${layout.center}px` : `${layout.side}px minmax(0, 1fr) ${paneShown ? layout.pane : 0}px`,
      }}
    >
      <header className="titlebar">
        <span className="brand">{t('Sagent')}</span>
        <button className="cmdk" onClick={() => setQuickOpen(root ? '' : '>')} title={t('Dosya aç (Ctrl+P) · komutlar (Ctrl+Shift+P)')}>
          <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" />
            <path d="m10.5 10.5 3.5 3.5" />
          </svg>
          <span className="tt">{root ? t('{0} içinde dosya aç', baseName(root)) : t('Komut ara')}</span>
          {root ? (
            <>
              <kbd>{t('Ctrl')}</kbd>
              <kbd>{t('P')}</kbd>
            </>
          ) : (
            <>
              <kbd>{t('Ctrl')}</kbd>
              <kbd>{t('Shift')}</kbd>
              <kbd>{t('P')}</kbd>
            </>
          )}
        </button>
      </header>

      <aside className="side">
        <Sidebar
          tab={sideTab}
          onTab={showSide}
          keys={{ files: keyLabel('files'), search: keyLabel('search'), git: keyLabel('git') }}
          gitCount={git.status ? new Set(git.status.files.map(f => f.path)).size : 0}
          search={
            root && (
              <SearchPanel
                roots={roots}
                focusKey={searchFocus}
                onOpen={openFile}
                transform={(p, fn) => editorRef.current?.transform(p, fn) ?? Promise.resolve(t('Editör hazır değil.'))}
              />
            )
          }
          tests={
            root && <TestPanel roots={roots} visible={sideTab === 'tests'} onOpen={(p, line) => openFile(p, lineAt(line))} runInTerminal={runInTerminal} />
          }
          git={
            gitRoot && (
              <GitPanel
                key={gitRoot}
                root={gitRoot}
                roots={roots}
                onRoot={setGitPick}
                git={git}
                onOpen={p => openFile(p)}
                onDiff={d => {
                  setDiff(d);
                  showPane('diff');
                }}
                onPrompt={addToComposer}
              />
            )
          }
          sessions={sessions}
          folders={folders}
          currentSessionId={chat.chatId}
          busy={chat.busy}
          root={root}
          activeFile={activeFile}
          contextFiles={project.contextFiles}
          marks={marks}
          gitStatus={git.status}
          onSelectSession={openSession}
          onOpenHit={async (id, index, query) => {
            if (await openSession(id)) setFocusMsg({ index, query, n: Date.now() });
          }}
          onDeleteSession={async id => {
            const s = await loadSession(id);
            chat.discard(id);
            if (
              s?.worktree &&
              window.confirm(t("Bu sohbetin worktree'si ({0}) de silinsin mi?\n\nProjeye birleştirilmemiş değişiklikler kaybolur.", s.worktree.branch))
            )
              await window.sagentAPI.worktreeRemove(s.worktree);
            await deleteSession(id);
          }}
          onNewChat={newChat}
          onNewWorktreeChat={chat.newWorktreeChat}
          onAddFolder={addFolder}
          extraRoots={extraRoots}
          onAddRoot={addRoot}
          onRemoveRoot={d => setExtraRoots(extraRoots.filter(x => x !== d))}
          onOpenFile={openFile}
          onToggleContext={project.toggleContextFile}
          onSettings={() => setShowSettings(true)}
          onShortcuts={() => keysRef.current?.showModal()}
        />
        <Splitter axis="x" className="splitter--side" onDrag={d => resize('side', d)} />
      </aside>

      <section className="center">
        <header className="bar">
          <div className="ttl">
            <h1 title={title}>{title}</h1>
            <span className="chips">
              {git.status && (
                <button
                  className="chip"
                  onClick={() => showSide('git')}
                  title={`Git: ${git.status.branch}${git.status.upstream ? ` ↔ ${git.status.upstream}` : ''} (Ctrl+Shift+G)`}
                >
                  {git.status.branch}
                  {git.status.ahead ? ` ↑${git.status.ahead}` : ''}
                  {git.status.behind ? ` ↓${git.status.behind}` : ''}
                </button>
              )}
              {chat.worktree && (
                <span className="chip run" title={chat.worktree.path}>
                  {t('worktree ·')} {chat.worktree.branch}
                </span>
              )}
              {background.length > 0 && (
                <button
                  className={`chip ${background.includes('ask') ? 'wait' : 'run'}`}
                  onClick={() => showSide('chats')}
                  title={t('Başka sohbetlerde çalışan ajanlar')}
                >
                  {background.includes('ask') ? t('onay bekleyen sohbet var') : t('{0} sohbet çalışıyor', background.length)}
                </button>
              )}
            </span>
          </div>
          {chat.worktree && !chat.running && (
            <>
              <button className="b xs" onClick={chat.mergeWorktree} title={t("Worktree'deki değişiklikleri projeye al (hazırlanmış/staged olarak)")}>
                {t('Birleştir')}
              </button>
              <button className="b xs ghost" onClick={chat.removeWorktree} title={t("Worktree'yi ve dalını sil")}>
                {t("Worktree'yi sil")}
              </button>
            </>
          )}
          <div className="seg" title={t('Sohbet ya da editör düzeni (Ctrl+E)')}>
            <button aria-pressed={!isIde} onClick={() => switchMode('chat')}>
              {t('Sohbet')}
            </button>
            <button aria-pressed={isIde} onClick={() => switchMode('ide')}>
              {t('Editör')}
            </button>
          </div>
          {!isIde && (
            <select className="gsel" value={view} onChange={e => setView(e.target.value as ChatView)} aria-label={t('Görünüm')} title={t('Görünüm (Ctrl+O)')}>
              {(Object.keys(VIEW_LABEL) as ChatView[]).map(v => (
                <option key={v} value={v}>
                  {VIEW_LABEL[v]} {t('görünüm')}
                </option>
              ))}
            </select>
          )}
          <button
            className="ib"
            onClick={openTimeline}
            title={t('Zaman çizelgesi: önceki mesaja git, oradan dallan ya da geri al (Esc Esc)')}
            aria-label={t('Zaman çizelgesi')}
          >
            <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
              <path d="M2.5 8a5.5 5.5 0 1 0 1.6-3.9M2.5 2.5v2.6h2.6M8 5v3.2l2 1.3" />
            </svg>
          </button>
          <button
            className="ib"
            aria-pressed={paneShown && paneTab === 'browser'}
            onClick={() => (paneOpen && paneTab === 'browser' && !isIde ? setPaneOpen(false) : showPane('browser'))}
            title={t('Tarayıcı paneli')}
            aria-label={t('Tarayıcı paneli')}
          >
            <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
              <circle cx="8" cy="8" r="6" />
              <path d="M2 8h12M8 2c1.8 1.7 2.6 3.7 2.6 6S9.8 12.3 8 14M8 2C6.2 3.7 5.4 5.7 5.4 8s.8 4.3 2.6 6" />
            </svg>
          </button>
          {!isIde && (
            <button className="b ghost" aria-pressed={paneOpen} onClick={() => setPaneOpen(o => !o)} title={t('Paneli aç ya da kapat (Ctrl+\\)')}>
              {t('Panel')}
              {!paneOpen && unreviewed > 0 && <span className="n">{unreviewed}</span>}
            </button>
          )}
        </header>
        {timeline !== false && (
          <Timeline
            messages={chat.messages}
            files={timeline}
            running={chat.running}
            onGo={index => {
              closeTimeline();
              setFocusMsg({ index, query: '', n: Date.now() });
            }}
            onFork={id => {
              closeTimeline();
              chat.fork(id);
            }}
            onRewind={(id, how) => {
              closeTimeline();
              chat.rewind(id, how);
            }}
            onClose={closeTimeline}
          />
        )}
        <ChatArea
          messages={chat.messages}
          running={chat.running}
          streaming={chat.streaming}
          status={chat.status}
          gen={chat.gen}
          beat={chat.beat}
          live={chat.live}
          permission={chat.permission}
          notice={chat.notice}
          view={isIde ? 'normal' : view}
          root={workRoot}
          onDismissNotice={() => chat.setNotice(null)}
          onRespond={chat.respond}
          onRewind={chat.rewind}
          onFork={chat.fork}
          onApplyCode={handleApplyCode}
          onRunCommand={runInTerminal}
          onOpenFile={openFile}
          onReview={() => showPane('changes')}
          onReviewInline={reviewInline}
          focus={focusMsg}
        />
        {chat.bestOf.map(g => (
          <BestOfPanel
            key={g.id}
            group={g}
            busy={chat.busy}
            current={chat.chatId}
            onOpen={openSession}
            onPick={aid => chat.pickBest(g.id, aid)}
            onCancel={() => chat.cancelBestOf(g.id)}
          />
        ))}
        {chat.goal && (
          <div className="chat-goal" title={chat.goal.text}>
            <span className="chat-goal-label">{t('Hedef')}</span>
            <span className="chat-goal-text">{chat.goal.text}</span>
            <span className="chat-goal-check">{chat.goal.check ? t('denetim: {0}', chat.goal.check) : t('model denetler')}</span>
            <button
              className="ib"
              onClick={chat.clearGoal}
              disabled={chat.running}
              title={chat.running ? t('Önce ajanı durdur') : t('Hedefi kaldır')}
              aria-label={t('Hedefi kaldır')}
            >
              ✕
            </button>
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
          root={root}
          extraRoots={extraRoots}
          ide={ide}
          onDismissIde={() => setIde(null)}
          element={chat.element}
          onNote={chat.saveNote}
          onDismissElement={() => chat.setElement(null)}
          mode={permMode}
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
          model={settings.chatAgent ? (agents.find(a => a.id === settings.chatAgent)?.name ?? settings.chatAgent) : isConnected ? modelName : null}
          onSettings={() => setShowSettings(true)}
          onStartAi={settings.apiProvider === 'ollama' && !settings.chatAgent ? async () => (await window.sagentAPI.startAi()).error : undefined}
          onStopAi={settings.apiProvider === 'ollama' && !settings.chatAgent ? () => window.sagentAPI.stopAi() : undefined}
        />
      </section>

      <Splitter axis="x" className="splitter--pane" onDrag={d => (isIde ? resize('center', -d) : resize('pane', -d))} />
      <aside className="pane">
        <div className="tabs" role="tablist">
          {tab('changes', t('Değişiklikler'), unreviewed > 0 && <span className="n w">{unreviewed}</span>)}
          {tab(
            'plan',
            'Plan',
            todos && (
              <span className="n">
                {todos.filter(t => t.status === 'completed').length}/{todos.length}
              </span>
            ),
          )}
          {!isIde && tab('panel', 'Terminal')}
          {tab('browser', t('Tarayıcı'))}
          {diff && (
            <span className="ftab">
              <button className="tab" role="tab" aria-selected={paneTab === 'diff'} onClick={() => showPane('diff')} title={diff.title}>
                {t('Fark ·')} {baseName(diff.path)}
              </button>
              <button
                className="tx"
                onClick={() => {
                  setDiff(null);
                  if (paneTab === 'diff') setPaneTab('changes');
                }}
                aria-label={t('Farkı kapat')}
              >
                ✕
              </button>
            </span>
          )}
          <span className="tsep" />
          <span ref={setTabsHost} className="fhost" />
          <button
            className="ib"
            onClick={() => {
              showPane('editor');
              editorRef.current?.toggleSplit();
            }}
            title={t('Editörü böl (Ctrl+\\ editör düzeninde)')}
            aria-label={t('Editörü böl')}
          >
            <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
              <path d="M8 2.5v11" />
            </svg>
          </button>
          {!isIde && (
            <button className="ib" onClick={() => setPaneOpen(false)} title={t('Paneli kapat (Ctrl+\\)')} aria-label={t('Paneli kapat')}>
              ✕
            </button>
          )}
        </div>
        <div className="pmain">
          <div className={`pview ${!isIde && paneTab === 'panel' ? 'off' : ''}`}>
            <div className="pslot" hidden={paneTab !== 'changes'}>
              <ChangesPane
                root={workRoot}
                active={paneShown && paneTab === 'changes'}
                messages={chat.messages}
                onOpen={openFile}
                onComments={addToComposer}
                onRunInTerminal={runInTerminal}
                onCount={setUnreviewed}
              />
            </div>
            <div className="pslot" hidden={paneTab !== 'plan'}>
              <PlanPane todos={todos} running={chat.running} />
            </div>
            <div className="pslot pslot--editor" hidden={paneTab !== 'editor'}>
              <Editor
                ref={editorRef}
                root={root}
                roots={roots}
                tabsHost={tabsHost}
                shown={paneShown && paneTab === 'editor'}
                onShow={() => showPane('editor')}
                onContextChange={c => {
                  setActiveFile(c?.path ?? null);
                  setIde(c);
                }}
                onCursor={setCursor}
                onError={text => chat.setNotice({ kind: 'error', text })}
                trackChanges={chat.projectRunning}
                autocomplete={settings.autocomplete ?? true}
                formatOnSave={settings.formatOnSave ?? false}
                vim={settings.vim ?? false}
                nextEdit={settings.nextEdit ?? false}
                breakpoints={debug.breakpoints}
                pausedAt={debug.pausedAt}
                onBreakpoints={debug.setBreakpoints}
              />
            </div>
            {browserMounted && <BrowserPanel visible={paneShown && paneTab === 'browser'} onClose={() => setPaneTab('changes')} onPick={chat.setElement} />}
            {diff && paneTab === 'diff' && (
              <DiffView
                spec={diff}
                onOpen={() => openFile(diff.path)}
                onClose={() => {
                  setDiff(null);
                  setPaneTab('changes');
                }}
              />
            )}
          </div>
          {isIde && bottomOpen && <Splitter axis="y" onDrag={d => resize('bottom', -d)} />}
          <div className="bottom" hidden={!panelShown} style={isIde ? { height: layout.bottom } : undefined}>
            <TerminalPanel ref={terminalRef} root={root} visible={panelShown && bottom === 'terminal'} switcher={switcher} onHide={hidePanel} />
            {bottom === 'problems' && <ProblemsPanel root={root} problems={problems} switcher={switcher} onOpen={openFile} onHide={hidePanel} />}
            {bottom === 'debug' && (
              <DebugPanel
                debug={debug}
                root={root}
                activeFile={activeFile}
                switcher={switcher}
                onOpen={(p, line) => openFile(p, lineAt(line))}
                onHide={hidePanel}
              />
            )}
          </div>
        </div>
      </aside>

      <footer className="statusbar">
        {root && (
          <button onClick={() => togglePanel('problems')} title={t('Sorunlar (Ctrl+Shift+M)')}>
            <span className={counts.errors ? 'r' : ''}>⨯ {counts.errors}</span>
            <span className={counts.warnings ? 'w' : ''}>⚠ {counts.warnings}</span>
          </button>
        )}
        {debug.status !== 'idle' && (
          <button className="run" onClick={() => showPanel('debug')}>
            {debug.status === 'paused' ? t('Duraklatıldı') : t('Hata ayıklanıyor')}
          </button>
        )}
        <span className="sp" />
        {cursor && paneShown && paneTab === 'editor' && (
          <>
            <span>
              {t('Sat')} {cursor.line}
              {t(', Süt')} {cursor.col}
            </span>
            <span>{cursor.lang}</span>
          </>
        )}
        <button onClick={() => setQuickOpen('>')} title={t('Komut paleti (Ctrl+Shift+P)')}>
          {t('Komutlar')}
        </button>
      </footer>

      {quickOpen !== null && <QuickOpen roots={roots} initial={quickOpen} commands={commands} onOpen={openFile} onClose={() => setQuickOpen(null)} />}

      <dialog
        ref={keysRef}
        className="keys"
        aria-labelledby="keys-title"
        onClick={e => {
          if (e.target === e.currentTarget) e.currentTarget.close();
        }}
        onKeyDown={record}
        onCancel={e => {
          if (recording) e.preventDefault();
        }}
        onClose={() => setRecording(null)}
      >
        <div className="dh">
          <b id="keys-title">{t('Klavye kısayolları')}</b>
          {Object.keys(settings.keybindings ?? {}).length > 0 && (
            <button className="b ghost" onClick={() => updateSetting('keybindings', {})}>
              {t('Varsayılanlar')}
            </button>
          )}
          <button className="b ghost" onClick={() => keysRef.current?.close()}>
            {t('Kapat')}
          </button>
        </div>
        <table>
          <tbody>
            {BINDABLE.map(b => (
              <tr key={b.id}>
                <td>{b.label}</td>
                <td>
                  <button
                    className={`rebind ${recording === b.id ? 'on' : ''}`}
                    title={t("Değiştirmek için tıkla, sonra Ctrl'li yeni tuşa bas (Esc vazgeçer)")}
                    onClick={() => setRecording(recording === b.id ? null : b.id)}
                  >
                    {recording === b.id ? t('Tuşa bas…') : binds(b.id).length ? kbds(binds(b.id).map(showCombo).join(' · ')) : '—'}
                  </button>
                </td>
              </tr>
            ))}
            {FIXED.map(([label, keys]) => (
              <tr key={label}>
                <td>{label}</td>
                <td>{kbds(keys)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </dialog>

      {showSettings && (
        <SettingsModal
          settings={settings}
          onUpdate={updateSetting}
          onClose={() => {
            setShowSettings(false);
            setSettingsSection(undefined);
          }}
          root={root}
          section={settingsSection}
          onRunInTerminal={cmd => {
            setShowSettings(false);
            setSettingsSection(undefined);
            runInTerminal(cmd);
          }}
          onOpenFile={p => {
            setShowSettings(false);
            setSettingsSection(undefined);
            openFile(p);
          }}
        />
      )}
      <ElicitDialog />
    </div>
  );
}

export default App;
