import { useState, useRef, useEffect, useReducer } from 'react';
import { cutTitle } from './useSession';
import type {
  AgentEvent,
  ChatRef,
  Checkpoint,
  Goal,
  IdeContext,
  Message,
  PermissionDecision,
  PermissionMode,
  PermissionRequest,
  PickedElement,
  Worktree,
} from '../types';

import { t } from '../i18n';

export const MODES: { value: PermissionMode; label: string; hint: string }[] = [
  { value: 'default', label: t('Onay iste'), hint: t('Düzenleme ve komutlarda onay ister') },
  { value: 'acceptEdits', label: t('Düzenlemeleri kabul et'), hint: t('Proje içindeki dosya düzenlemeleri onaysız; komutlar onaylı') },
  { value: 'auto', label: t('Otomatik'), hint: t('Güvenli görünen işler onaysız; silme, ağ, git push, paket kurma, proje dışı ve gizli dosyalar onaylı') },
  { value: 'plan', label: 'Plan', hint: t('Sadece araştırır ve plan sunar, hiçbir şeyi değiştirmez') },
  { value: 'bypass', label: t('Tümüne izin ver'), hint: t('Hiçbir şey için onay istemez. Dikkatli kullan') },
];

export interface Usage {
  promptTokens?: number;
  cachedTokens?: number;
  contextTokens: number;
  ttftMs?: number;
  outputTokens?: number;
  tps?: number;
}
export type Gen = Omit<Extract<AgentEvent, { type: 'progress' }>, 'type'>;
export interface Notice {
  kind: 'error' | 'info';
  text: string;
}
/** /btw: konuşmaya eklenmeyen, araçsız yan soru. */
export interface Btw {
  id: string;
  question: string;
  text: string;
  done: boolean;
  error?: string;
}
/** /best-of-n: aynı görev N ayrı worktree'de; biri seçilip projeye alınır. */
export interface Attempt {
  id: string;
  worktree: Worktree;
  state: 'run' | 'done' | 'error';
  stat?: string;
  reply?: string;
}
export interface BestOf {
  id: string;
  prompt: string;
  origin: string;
  attempts: Attempt[];
}
/** Geri alma: konuşma + kod, yalnız konuşma ya da yalnız kod. */
export type RewindMode = 'both' | 'conversation' | 'code';
const REWIND_ASK: Record<RewindMode, string> = {
  both: t(
    'Bu mesaja geri dönülsün mü?\n\nSonraki konuşma silinir ve ajanın bu mesajdan sonra dosyalarda yaptığı değişiklikler geri alınır (komutlarla yapılanlar hariç).',
  ),
  conversation: t('Konuşma bu mesaja geri alınsın mı?\n\nSonraki konuşma silinir; dosyalar olduğu gibi kalır.'),
  code: t(
    'Kod bu mesajdan önceki haline döndürülsün mü?\n\nAjanın bu mesajdan sonra dosyalarda yaptığı değişiklikler geri alınır (komutlarla yapılanlar hariç); konuşma kalır.',
  ),
};

interface Options {
  currentPath: string | null;
  contextFiles: string[];
  clearContextFiles: () => void;
  mode: PermissionMode;
  onModeChange: (m: PermissionMode) => void;
  saveSession: (id: string, messages: Message[], worktree?: Worktree, title?: string, goal?: Goal, project?: string | null) => void;
  deleteSession: (id: string) => void;
  /** Gönderim anındaki editör bağlamı (açık dosya / seçim). */
  getIdeContext: () => IdeContext | null;
  /** /permissions, /plugin: Ayarlar'ı o bölümde (öğe id'si) açar. */
  openSettings: (section: string) => void;
  /** /memory: dosyayı editörde açar. */
  openFile: (path: string) => void;
  /** /model: seçili model; yerel sağlayıcıda ad yüklü modellerle eşleştirilir. */
  model: string;
  localModels: boolean;
  onModelChange: (model: string) => void;
}

const EMPTY = { text: '', reasoning: '' };

/** Bir sohbetin durumu. Arka planda çalışan sohbetler de olaylarla güncellenir; geçince kaldığı yerden görünür. */
interface View {
  messages: Message[];
  running: boolean;
  streaming: typeof EMPTY;
  status: string;
  /** Süren model isteği: istem işleniyor ya da token üretiliyor. */
  gen: Gen | null;
  /** Ajandan son olay (token, çıktı, durum) geldiği an: uzun sessizlik arayüzde uyarı olur. */
  beat: number;
  /** Çalışan araç çağrılarının canlı çıktısı (çağrı kimliği → son kısım). */
  live: Record<string, string>;
  /** Bekleyen onaylar (paralel alt ajanlar aynı anda sorabilir); ilki gösterilir. */
  asks: PermissionRequest[];
  notice: Notice | null;
  usage: Usage | null;
  /** Ajan çalışırken yazılıp henüz konuşmaya eklenmemiş mesajlar. */
  queued: Message[];
  /** Varsa sohbet projenin ayrı bir kopyasında (git worktree) çalışır. */
  worktree?: Worktree;
  btw: Btw | null;
  /** Yeni açılmış, henüz mesaj gönderilmemiş worktree sohbeti: boş bırakılırsa worktree silinir. */
  fresh?: boolean;
  /** Kaydedilince kullanılacak başlık (dal, best-of-n denemesi). */
  title?: string;
  /** /goal: her çalıştırmada ajana verilir; sağlanınca kalkar. */
  goal?: Goal;
  /** Ajan çalışırken gelen uyandırmalar (arka plan görevi bitti…): bitince sırayla başlar. */
  wakes?: Wake[];
}
type Wake = Extract<AgentEvent, { type: 'wake' }>;
const blank = (messages: Message[] = [], worktree?: Worktree): View => ({
  messages,
  running: false,
  streaming: EMPTY,
  status: '',
  gen: null,
  beat: 0,
  live: {},
  asks: [],
  notice: null,
  usage: null,
  queued: [],
  worktree,
  btw: null,
});

export function useChat({
  currentPath,
  contextFiles,
  clearContextFiles,
  mode,
  onModeChange,
  saveSession,
  deleteSession,
  getIdeContext,
  openSettings,
  openFile,
  model,
  localModels,
  onModelChange,
}: Options) {
  const [input, setInput] = useState('');
  const [attachedImage, setAttachedImage] = useState<string | null>(null);
  const [element, setElement] = useState<PickedElement | null>(null);
  /** "#" ile eklenen notlar: dosyaya yazıldı, bir sonraki mesajla bu sohbetin modeline de gider. */
  const notes = useRef<string[]>([]);
  /** @ ile eklenen geçmiş sohbetler (bir sonraki mesajla gider). */
  const [contextChats, setContextChats] = useState<ChatRef[]>([]);
  const toggleContextChat = (c: ChatRef) => setContextChats(cs => (cs.some(x => x.id === c.id) ? cs.filter(x => x.id !== c.id) : [...cs, c]));
  const [chatId, setChatId] = useState<string>(() => crypto.randomUUID());
  const [bestOf, setBestOf] = useState<BestOf[]>([]);
  const views = useRef(new Map<string, View>());
  const [, render] = useReducer((n: number) => n + 1, 0);
  if (!views.current.has(chatId)) views.current.set(chatId, blank());

  const chatIdRef = useRef<string>(chatId);
  const wakeRef = useRef<(id: string, ev: Wake) => Promise<void>>(async () => {});
  const modeChangeRef = useRef(onModeChange);
  modeChangeRef.current = onModeChange;

  const get = (id: string) => views.current.get(id) ?? blank();
  /** Görünen sohbet ya da çalışma/onay durumu (kenar çubuğu göstergesi) değişince yeniden çizer. */
  const patch = (id: string, fn: (v: View) => Partial<View>) => {
    const v = get(id),
      p = fn(v);
    views.current.set(id, { ...v, ...p });
    if (id === chatIdRef.current || 'running' in p || 'asks' in p) render();
  };
  const save = (id: string, msgs: Message[]) => saveSession(id, msgs, get(id).worktree, get(id).title, get(id).goal, currentPath);
  const notify = (body: string, always = false) => {
    if (always || !document.hasFocus()) window.sagentAPI.showNotification('Sagent', body);
  };

  /** Görünmeyen ve bellekte olmayan sohbet: kayıttan açılır (arka plan görevi onay istedi ya da bitti). */
  const revive = async (id: string) => {
    const s = await window.sagentAPI.getSession(id);
    if (s && !views.current.has(id)) views.current.set(id, { ...blank(s.messages, s.worktree), goal: s.goal });
    return views.current.has(id);
  };

  useEffect(() => {
    const onEvent = (id: string | null, ev: AgentEvent) => {
      if (ev.type === 'mode') {
        modeChangeRef.current(ev.mode);
        return;
      }
      if (!id) return;
      if (!views.current.has(id)) {
        if (ev.type === 'wake' || ev.type === 'permission')
          void revive(id).then(ok => {
            if (ok) onEvent(id, ev);
          });
        return;
      }
      switch (ev.type) {
        // Yeni mesaj (araçlar başladı, sonuç geldi): önceki adımın durum metni bayatlar.
        case 'messages':
          patch(id, v => ({
            messages: ev.messages,
            streaming: EMPTY,
            status: '',
            gen: null,
            beat: Date.now(),
            queued: v.queued.filter(x => !ev.messages.some(m => m.id === x.id)),
          }));
          break;
        case 'turn_start':
          patch(id, () => ({ streaming: EMPTY, status: '', gen: null, beat: Date.now() }));
          break;
        case 'text':
          patch(id, v => ({ streaming: { ...v.streaming, text: v.streaming.text + ev.delta }, beat: Date.now() }));
          break;
        case 'reasoning':
          patch(id, v => ({ streaming: { ...v.streaming, reasoning: v.streaming.reasoning + ev.delta }, beat: Date.now() }));
          break;
        case 'status':
          patch(id, () => ({ status: ev.text, beat: Date.now() }));
          break;
        case 'progress':
          patch(id, () => ({
            gen: { phase: ev.phase, tokens: ev.tokens, tps: ev.tps, pct: ev.pct, est: ev.est },
            ...(ev.phase === 'gen' || (ev.pct !== undefined && !ev.est) ? { beat: Date.now() } : {}),
          }));
          break;
        case 'tool_output':
          patch(id, v => ({ live: { ...v.live, [ev.id]: ((v.live[ev.id] ?? '') + ev.text).slice(-4000) }, beat: Date.now() }));
          break;
        case 'permission':
          patch(id, v => ({ asks: [...v.asks, ev.request] }));
          notify(t('Onay bekleniyor: {0}', ev.request.title), id !== chatIdRef.current);
          break;
        // Token sayısını bildirmeyen sunucuda son bilinen doluluk kalır; önbellek sayısı yalnız bu isteğe aittir.
        case 'usage':
          patch(id, v => ({
            usage: {
              contextTokens: ev.contextTokens,
              ttftMs: ev.ttftMs,
              cachedTokens: ev.cachedTokens,
              promptTokens: ev.promptTokens ?? v.usage?.promptTokens,
              outputTokens: ev.outputTokens,
              tps: ev.tps,
            },
          }));
          break;
        case 'btw':
          patch(id, v => (v.btw && !v.btw.done ? { btw: { ...v.btw, text: ev.text } } : {}));
          break;
        case 'error':
          patch(id, () => ({ notice: { kind: 'error', text: ev.message } }));
          break;
        case 'info':
          patch(id, () => ({ notice: { kind: 'info', text: ev.message } }));
          break;
        case 'goal_met':
          patch(id, () => ({ goal: undefined, notice: { kind: 'info', text: t('🎯 Hedef tamamlandı.') } }));
          break;
        case 'ask_cancel':
          patch(id, v => ({ asks: v.asks.filter(a => a.id !== ev.id) }));
          break;
        case 'wake':
          void wakeRef.current(id, ev);
          break;
      }
    };
    window.sagentAPI.onAgentEvent(onEvent);
    return () => window.sagentAPI.offAgentEvent();
  }, []);

  // Arka plan alt ajanının soruları çalışma bitince de kalır (görev durunca ask_cancel ile kalkar).
  const finish = (id: string) =>
    patch(id, v => ({ running: false, streaming: EMPTY, status: '', gen: null, live: {}, asks: v.asks.filter(a => a.task), queued: [] }));
  const setNotice = (notice: Notice | null) => patch(chatIdRef.current, () => ({ notice }));

  /** Başka bir sohbete geç (null = yeni sohbet). Çalışan ajan arka planda sürer. */
  const loadChat = (id: string | null, msgs: Message[], worktree?: Worktree, goal?: Goal) => {
    const prev = chatIdRef.current,
      old = get(prev);
    if (!old.running && !old.asks.length) {
      if (old.btw && !old.btw.done) window.sagentAPI.agentBtwStop(prev);
      views.current.delete(prev);
      if (old.fresh && old.worktree && !old.messages.length && prev !== id) window.sagentAPI.worktreeRemove(old.worktree); // hiç kullanılmadı
    }
    const next = id ?? crypto.randomUUID();
    if (!views.current.has(next)) views.current.set(next, { ...blank(msgs, worktree), goal });
    chatIdRef.current = next;
    setChatId(next);
    render();
  };

  /** Sohbet silindi: ajanı durdurur, sonucu kaydedilmez. */
  const discard = (id: string) => {
    window.sagentAPI.agentStop(id);
    views.current.delete(id);
    if (id === chatIdRef.current) loadChat(null, []);
  };

  /** Projenin ayrı bir kopyasında (git worktree, sagent/<id> dalı) yeni sohbet: paralel ajanlar birbirinin dosyasına dokunmaz. */
  const newWorktreeChat = async () => {
    if (!currentPath) {
      setNotice({ kind: 'error', text: t('Önce soldan bir proje klasörü seç.') });
      return;
    }
    const id = crypto.randomUUID();
    const wt = await window.sagentAPI.worktreeAdd(currentPath, id.slice(0, 8));
    if (wt.error) {
      setNotice({ kind: 'error', text: t('Worktree açılamadı: {0}', wt.error) });
      return;
    }
    loadChat(id, [], wt);
    patch(id, () => ({
      fresh: true,
      notice: {
        kind: 'info',
        text: t('Bu sohbet {0} dalındaki ayrı bir kopyada çalışır; proje klasörüne dokunmaz. Bitince "Birleştir" ile değişiklikleri projeye al.', wt.branch),
      },
    }));
  };

  const mergeWorktree = async () => {
    const id = chatIdRef.current,
      v = get(id);
    if (!v.worktree || v.running) return;
    const title =
      v.messages
        .find(m => m.role === 'user' && !m.summary)
        ?.content.split('\n')[0]
        .slice(0, 72) || 'Sagent';
    const r = await window.sagentAPI.worktreeMerge(v.worktree, title);
    patch(id, () => ({
      notice: r.error
        ? { kind: 'error', text: t('Birleştirilemedi: {0}', r.error) }
        : { kind: 'info', text: t('Değişiklikler projeye alındı ve hazırlandı (staged). Git panelinden gözden geçirip commit edebilirsin.') },
    }));
  };

  const removeWorktree = async () => {
    const id = chatIdRef.current,
      v = get(id),
      wt = v.worktree;
    if (!wt || v.running) return;
    if (!window.confirm(t("{0} worktree'si ve dalı silinsin mi?\n\nProjeye birleştirilmemiş değişiklikler kaybolur.", wt.branch))) return;
    const r = await window.sagentAPI.worktreeRemove(wt);
    if (r.error) {
      setNotice({ kind: 'error', text: t('Silinemedi: {0}', r.error) });
      return;
    }
    patch(id, () => ({ worktree: undefined, notice: { kind: 'info', text: t('Worktree silindi; bu sohbet artık proje klasöründe çalışır.') } }));
    save(id, v.messages);
  };

  const compact = async (focus: string) => {
    const id = chatIdRef.current,
      v = get(id);
    if (!currentPath || !v.messages.length) return;
    patch(id, () => ({ running: true, status: t('Konuşma özetleniyor…') }));
    const res = await window.sagentAPI.agentCompact(id, v.worktree?.path ?? currentPath, v.messages, focus || undefined);
    if (!views.current.has(id)) return;
    finish(id);
    if (res.error) patch(id, () => ({ notice: { kind: 'error', text: res.error } }));
    else {
      patch(id, () => ({
        messages: res.messages,
        notice: { kind: 'info', text: [t('Konuşma özetlendi; model bundan sonra özeti ve yeni mesajları görecek.'), ...(res.notices ?? [])].join('\n') },
      }));
      save(id, res.messages);
    }
  };

  /** Yanıt konuşmaya eklenmez; ajan çalışırken de sorulabilir. */
  const askBtw = async (question: string) => {
    const id = chatIdRef.current,
      v = get(id);
    const project = v.worktree?.project ?? currentPath;
    if (!question) {
      setNotice({ kind: 'info', text: t('Kullanım: /btw <soru> — konuşmaya eklenmeden ve araç kullanılmadan yanıtlanır.') });
      return;
    }
    if (!project) {
      setNotice({ kind: 'error', text: t('Önce soldan bir proje klasörü seç.') });
      return;
    }
    const btw: Btw = { id: crypto.randomUUID(), question, text: '', done: false };
    patch(id, () => ({ btw }));
    const res = await window.sagentAPI.agentBtw({ chatId: id, root: v.worktree?.path ?? project, project, messages: v.messages, question });
    patch(id, cur => (cur.btw?.id === btw.id ? { btw: { ...cur.btw, text: res.text ?? cur.btw.text, error: res.error, done: true } } : {}));
  };

  const closeBtw = () => {
    const id = chatIdRef.current;
    if (get(id).btw?.done === false) window.sagentAPI.agentBtwStop(id);
    patch(id, () => ({ btw: null }));
  };

  const send = async () => {
    const text = input.trim();
    if (!text && !attachedImage) return;
    if (text === '/permissions') {
      setInput('');
      openSettings('settings-permissions');
      return;
    }
    if (text === '/plugin' || text === '/plugins') {
      setInput('');
      openSettings('settings-plugins');
      return;
    }
    if (text === '/mcp') {
      setInput('');
      openSettings('settings-mcp');
      return;
    }
    if (text === '/agents') {
      setInput('');
      openSettings('settings-subagents');
      return;
    }
    const mem = /^\/memory(?:\s+(\S+))?$/.exec(text);
    if (mem) {
      const target = (
        { proje: 'project', project: 'project', yerel: 'local', local: 'local', kullanıcı: 'user', user: 'user', oto: 'auto', auto: 'auto' } as const
      )[mem[1] ?? 'project'];
      setInput('');
      if (!target) {
        setNotice({
          kind: 'info',
          text: t(
            'Kullanım: /memory [proje|yerel|kullanıcı|oto] — CLAUDE.md, CLAUDE.local.md, ~/.claude/CLAUDE.md ya da otomatik hafızanın MEMORY.md dosyasını editörde açar.',
          ),
        });
        return;
      }
      const res = await window.sagentAPI.memoryFile(get(chatIdRef.current).worktree?.path ?? currentPath, target);
      if (res.error) setNotice({ kind: 'error', text: res.error });
      else openFile(res.file);
      return;
    }
    const mdl = /^\/model(?:\s+(\S+))?$/.exec(text);
    if (mdl) {
      setInput('');
      const ids: string[] = localModels ? (await window.sagentAPI.getLocalModels()).map((m: { id: string }) => m.id) : [];
      const q = mdl[1];
      if (!q) {
        setNotice({
          kind: 'info',
          text: t(
            'Model: {0}{1}\n/model <ad> ile değiştir.',
            model || t('(seçilmedi)'),
            ids.length ? t('\nYüklü modeller:\n{0}', ids.map(i => `  ${i}`).join('\n')) : '',
          ),
        });
        return;
      }
      const hits = ids.includes(q) ? [q] : ids.filter(i => i.toLowerCase().includes(q.toLowerCase()));
      if (ids.length && hits.length !== 1) {
        setNotice({
          kind: 'error',
          text: hits.length ? t('Birden çok model eşleşti: {0}', hits.join(', ')) : t('"{0}" bulunamadı. Yüklü modeller: {1}', q, ids.join(', ')),
        });
        return;
      }
      onModelChange(hits[0] ?? q);
      setNotice({ kind: 'info', text: t('Model: {0} (sonraki mesajdan itibaren)', hits[0] ?? q) });
      return;
    }
    if (text === '/context') {
      setInput('');
      const c = get(chatIdRef.current),
        proj = c.worktree?.project ?? currentPath;
      if (!proj) {
        setNotice({ kind: 'error', text: t('Önce soldan bir proje klasörü seç.') });
        return;
      }
      const res = await window.sagentAPI.agentContext({
        chatId: chatIdRef.current,
        root: c.worktree?.path ?? proj,
        project: proj,
        messages: c.messages,
        usage: c.usage,
      });
      setNotice(res.error ? { kind: 'error', text: res.error } : { kind: 'info', text: res.text });
      return;
    }
    const sty = /^\/output-style(?:\s+(.+))?$/.exec(text);
    if (sty) {
      setInput('');
      const proj = get(chatIdRef.current).worktree?.project ?? currentPath;
      if (!sty[1]) {
        const r = await window.sagentAPI.outputStyles(proj);
        setNotice({
          kind: 'info',
          text: t(
            'Çıktı stili: {0}\n{1}\n/output-style <ad> ile değiştir; kendi stillerin: .claude/output-styles/*.md',
            r.current,
            r.styles
              .map((s: { name: string; description: string }) => `  ${s.name === r.current ? '●' : '○'} ${s.name}${s.description ? ` — ${s.description}` : ''}`)
              .join('\n'),
          ),
        });
        return;
      }
      const r = await window.sagentAPI.outputStyleSet(proj, sty[1].trim());
      setNotice(
        r.error
          ? { kind: 'error', text: r.error }
          : { kind: 'info', text: t('Çıktı stili: {0} (sonraki mesajdan itibaren{1})', r.name, proj ? '; .claude/settings.local.json' : '') },
      );
      return;
    }
    const exp = /^\/export(?:\s+([\s\S]+))?$/.exec(text);
    if (exp) {
      setInput('');
      const c = get(chatIdRef.current);
      if (!c.messages.length) {
        setNotice({ kind: 'info', text: t('Dışa aktarılacak mesaj yok.') });
        return;
      }
      const res = await window.sagentAPI.chatExport({ root: c.worktree?.path ?? currentPath, messages: c.messages, file: exp[1]?.trim() });
      if (res.error) setNotice({ kind: 'error', text: t('Dışa aktarılamadı: {0}', res.error) });
      else if (res.file) {
        openFile(res.file);
        setNotice({ kind: 'info', text: t('Sohbet kaydedildi: {0}', res.file) });
      }
      return;
    }
    if (text === '/btw' || text.startsWith('/btw ')) {
      setInput('');
      askBtw(text.slice(4).trim());
      return;
    }
    const tasks = /^\/tasks(?:\s+stop\s+(\S+))?$/.exec(text);
    if (tasks) {
      setInput('');
      const c = get(chatIdRef.current),
        root = c.worktree?.path ?? currentPath;
      if (tasks[1])
        setNotice(
          root && (await window.sagentAPI.agentTaskStop(chatIdRef.current, root, tasks[1]))
            ? { kind: 'info', text: t('{0} durduruldu.', tasks[1]) }
            : { kind: 'error', text: t('{0} diye bir görev yok.', tasks[1]) },
        );
      else {
        const list: { id: string; kind: string; label: string; running: boolean }[] = root ? await window.sagentAPI.agentTasks(chatIdRef.current, root) : [];
        setNotice({
          kind: 'info',
          text: list.length
            ? t(
                '{0}\n/tasks stop <id> ile durdur.',
                list.map(x => `${x.kind === 'cron' ? t('⏰ zamanlanmış') : x.running ? t('▶ çalışıyor') : t('■ bitti')} · ${x.id} · ${x.label}`).join('\n'),
              )
            : t('Bu sohbette arka plan görevi yok.'),
        });
      }
      return;
    }
    const id = chatIdRef.current,
      v = get(id);
    if (v.running && /^\/[\w:-]+(\s|$)/.test(text)) {
      setNotice({ kind: 'info', text: t('Komutlar ajan çalışırken kullanılamaz; bitmesini bekle ya da durdur.') });
      return;
    }
    if (text === '/clear') {
      setInput('');
      window.sagentAPI.agentEnd(id, 'clear');
      loadChat(null, []);
      return;
    }
    if (text === '/compact' || text.startsWith('/compact ')) {
      setInput('');
      compact(text.slice(8).trim());
      return;
    }
    const bo = /^\/best-of-n(?:\s+(\d+))?(?:\s+([\s\S]*))?$/.exec(text);
    if (bo) {
      setInput('');
      bestOfN(Number(bo[1]), bo[2]?.trim() ?? '');
      return;
    }
    const goal = /^\/goal(?:\s+([\s\S]*))?$/.exec(text),
      goalText = goal?.[1]?.trim() ?? '';
    if (goal && (!goalText || /^(clear|kapat|kaldır|sil)$/i.test(goalText))) {
      setInput('');
      if (goalText) clearGoal();
      else
        setNotice({
          kind: 'info',
          text: v.goal
            ? t('🎯 Hedef: {0}', v.goal.text)
            : t(
                'Kullanım: /goal <hedef> — ajan hedef sağlanana kadar sürer. `komut` yazarsan (ör. /goal `npm test` geçsin) o komut 0 ile bitince tamam sayılır; yoksa model denetler. /goal clear kaldırır.',
              ),
        });
      return;
    }
    const loop = /^\/loop(?:\s+(\d+\s*[smhd])(?=\s|$))?\s*([\s\S]*)$/i.exec(text),
      loopText = loop?.[2].trim() ?? '';
    if (loop && !loopText) {
      setInput('');
      setNotice({
        kind: 'info',
        text: t(
          'Kullanım: /loop [5m|2h|1d] <istem> — istemi şimdi ve sonra her aralıkta çalıştırır (varsayılan 10m, en çok 7 gün). /tasks listeler, /tasks stop <id> durdurur.',
        ),
      });
      return;
    }
    const project = v.worktree?.project ?? currentPath;
    if (!project) {
      setNotice({ kind: 'error', text: t('Önce soldan bir proje klasörü seç.') });
      return;
    }
    const root = v.worktree?.path ?? project;
    if (goal) patch(id, () => ({ goal: { text: goalText, check: /`([^`\n]+)`/.exec(goalText)?.[1].trim() || undefined } }));
    let loopNote: { kind: 'info'; text: string } | null = null;
    if (loop) {
      const res = await window.sagentAPI.cronLoop(id, root, loop[1]?.replace(/\s/g, '') ?? '10m', loopText);
      if (res.error) {
        setNotice({ kind: 'error', text: res.error });
        return;
      }
      loopNote = { kind: 'info', text: t('🔁 Her {0} tekrarlanacak ({1}). /tasks stop {2} ile durdur.', res.every, res.id, res.id) };
    }

    const userMessage: Message = {
      id: crypto.randomUUID(),
      role: 'user',
      content: goal ? goalText : loop ? loopText : text,
      images: attachedImage || element?.image ? [attachedImage, element?.image].filter((x): x is string => !!x) : undefined,
      element: element ? { ...element, image: undefined } : undefined,
      notes: notes.current.length ? notes.current : undefined,
      attachedFiles: contextFiles.length ? [...contextFiles] : undefined,
      attachedChats: contextChats.length ? [...contextChats] : undefined,
      ide: getIdeContext() ?? undefined,
    };
    setInput('');
    setAttachedImage(null);
    setElement(null);
    notes.current = [];
    clearContextFiles();
    setContextChats([]);
    setNotice(loopNote);
    if (v.running) {
      // sıraya: ajan bir sonraki tur arasında görür
      patch(id, q => ({ queued: [...q.queued, userMessage] }));
      if (!(await window.sagentAPI.agentQueue(id, root, userMessage))) {
        patch(id, q => ({ queued: q.queued.filter(m => m !== userMessage) }));
        setInput(text);
      }
      return;
    }
    await runChat(id, root, project, v.messages, userMessage);
  };

  /** "#" notu: girişteki metni seçilen hafıza dosyasına ekler. */
  const saveNote = async (target: 'project' | 'local' | 'user') => {
    const text = input.replace(/^#\s*/, '').trim();
    if (!text) return;
    const res = await window.sagentAPI.memoryNote(currentPath, target, text);
    if (res.error) {
      setNotice({ kind: 'error', text: t('Not eklenemedi: {0}', res.error) });
      return;
    }
    notes.current = [...notes.current, `${res.label}: ${text}`];
    setInput('');
    setNotice({ kind: 'info', text: t('Not eklendi → {0}', res.label) });
  };

  /** Ajanı bir sohbette çalıştırır (görünen sohbet olmak zorunda değil); bitince son hali kaydedilir. */
  const runChat = async (id: string, root: string, project: string, history: Message[], userMessage: Message) => {
    patch(id, () => ({ messages: [...history, userMessage], running: true, fresh: false }));
    save(id, [...history, userMessage]); // yeni sohbet de hemen listede görünsün (arka planda çalışırken geri dönülebilsin)
    try {
      const res = await window.sagentAPI.agentRun({ chatId: id, root, project, messages: history, userMessage, goal: get(id).goal });
      if (!views.current.has(id)) return; // bu arada silindi
      patch(id, () => ({ messages: res.messages }));
      save(id, res.messages);
      // Eklenemeden kalan sıradaki mesajlar (durdurma vb.) giriş kutusuna döner.
      const left = (res.queued ?? []).map((m: Message) => m.content).join('\n\n');
      if (left && id === chatIdRef.current) setInput(i => [left, i].filter(Boolean).join('\n\n'));
      else if (left) patch(id, () => ({ notice: { kind: 'info', text: t('Ajana ulaşmayan mesaj:\n{0}', left) } }));
      notify(t('Görev tamamlandı.'), id !== chatIdRef.current);
    } catch (e) {
      if (views.current.has(id)) patch(id, () => ({ notice: { kind: 'error', text: String(e) } }));
    } finally {
      if (views.current.has(id)) {
        finish(id);
        const [next, ...rest] = get(id).wakes ?? [];
        if (next) {
          patch(id, () => ({ wakes: rest }));
          void wakeRef.current(id, next);
        }
      }
    }
  };

  /** Arka plan görevi bitti (ya da zamanlanmış istem): ajan boşsa sohbet bildirimle başlar, çalışıyorsa bitince. */
  wakeRef.current = async (id: string, ev: Wake) => {
    const v = get(id);
    if (v.running) {
      // aynı zamanlanmış istem birikmesin (uzun turda dakikalık döngü)
      if (!v.wakes?.some(w => w.message.auto === 'schedule' && w.message.content === ev.message.content))
        patch(id, cur => ({ wakes: [...(cur.wakes ?? []), ev] }));
      return;
    }
    await runChat(id, ev.root, ev.project, v.messages, ev.message);
  };

  const stop = () => window.sagentAPI.agentStop(chatIdRef.current);

  const clearGoal = () => {
    const id = chatIdRef.current;
    patch(id, () => ({ goal: undefined, notice: { kind: 'info', text: t('Hedef kaldırıldı.') } }));
    if (get(id).messages.length) save(id, get(id).messages);
  };

  const respond = (decision: PermissionDecision) => {
    const id = chatIdRef.current,
      ask = get(id).asks[0];
    if (!ask) return;
    window.sagentAPI.agentPermission(ask.id, decision);
    patch(id, v => ({ asks: v.asks.filter(a => a !== ask) }));
  };

  const cycleMode = () => {
    const order: PermissionMode[] = ['default', 'acceptEdits', 'auto', 'plan'];
    onModeChange(order[(order.indexOf(mode) + 1) % order.length]);
  };

  /** Bu mesaja geri dön: konuşmada sonrası silinir ve/veya ajanın o andan sonraki dosya değişiklikleri geri alınır. */
  const rewind = async (messageId: string, how: RewindMode = 'both') => {
    const id = chatIdRef.current,
      v = get(id),
      { running, messages } = v;
    if (running) return;
    const idx = messages.findIndex(m => m.id === messageId);
    if (idx < 0) return;
    if (!window.confirm(REWIND_ASK[how])) return;
    const root = v.worktree?.path ?? currentPath;
    const restored: string[] = how !== 'conversation' && root ? (await window.sagentAPI.agentRewind(id, root, messageId)).restored : [];
    const files = restored.length ? t('Geri alınan dosyalar: {0}', restored.join(', ')) : t('Geri alınacak dosya değişikliği bulunamadı.');
    if (how === 'code') {
      patch(id, () => ({ notice: { kind: 'info', text: files } }));
      return;
    }
    const next = messages.slice(0, idx);
    setInput(messages[idx].content);
    patch(id, () => ({ messages: next, notice: { kind: 'info', text: how === 'both' ? files : t('Konuşma geri alındı; dosyalar değişmedi.') } }));
    save(id, next);
  };

  /** Bu mesajdan öncesiyle yeni sohbet; mesaj düzenlenmek üzere giriş kutusuna gelir. Asıl sohbet ve dosyalar değişmez. */
  const fork = (messageId: string) => {
    const id = chatIdRef.current,
      v = get(id);
    const idx = v.messages.findIndex(m => m.id === messageId);
    if (idx < 0) return;
    const next = crypto.randomUUID(),
      history = v.messages.slice(0, idx);
    loadChat(next, history, v.worktree);
    const first = v.messages.find(m => m.role === 'user' && !m.summary)?.content ?? t('Yeni Sohbet');
    patch(next, () => ({
      title: `↳ ${v.title ?? cutTitle(first)}`,
      notice: { kind: 'info', text: t('Yeni dal: mesajı düzenleyip gönderebilirsin. Asıl sohbet ve dosyalar değişmedi.') },
    }));
    setInput(v.messages[idx].content);
    if (history.length) save(next, history);
  };

  /** Zaman çizelgesi için ajanın mesaj başına değiştirdiği dosyalar. */
  const checkpoints = async (): Promise<Checkpoint[]> => {
    const id = chatIdRef.current,
      root = get(id).worktree?.path ?? currentPath;
    return root ? window.sagentAPI.agentCheckpoints(id, root) : [];
  };

  /** Satır içi inceleme: dosyaların ajan değiştirmeden önceki hâlleri (null = yeni dosya). */
  const turnBase = async (paths: string[]): Promise<{ path: string; text: string | null }[]> => {
    const id = chatIdRef.current,
      root = get(id).worktree?.path ?? currentPath;
    return root ? window.sagentAPI.agentTurnBase(id, root, paths) : [];
  };

  const setAttempt = (gid: string, aid: string, p: Partial<Attempt> | null) =>
    setBestOf(gs =>
      gs.map(g => (g.id !== gid ? g : { ...g, attempts: p ? g.attempts.map(a => (a.id === aid ? { ...a, ...p } : a)) : g.attempts.filter(a => a.id !== aid) })),
    );

  /** Aynı görevi N ayrı worktree'de paralel dener; bitenlerin değişiklik özeti ve son yanıtı karşılaştırılır. */
  const bestOfN = async (n: number, prompt: string) => {
    const origin = chatIdRef.current,
      project = get(origin).worktree?.project ?? currentPath;
    if (!(n >= 2 && n <= 8) || !prompt) {
      setNotice({
        kind: 'info',
        text: t("Kullanım: /best-of-n <2-8> <görev> — görev N ayrı worktree'de denenir; sonuçları karşılaştırıp birini projeye alırsın."),
      });
      return;
    }
    if (!project) {
      setNotice({ kind: 'error', text: t('Önce soldan bir proje klasörü seç.') });
      return;
    }
    const g: BestOf = { id: crypto.randomUUID(), prompt, origin, attempts: [] };
    for (let i = 1; i <= n; i++) {
      const id = crypto.randomUUID(),
        wt = await window.sagentAPI.worktreeAdd(project, id.slice(0, 8));
      if (wt.error) {
        setNotice({ kind: 'error', text: t('Worktree açılamadı: {0}', wt.error) });
        break;
      }
      views.current.set(id, { ...blank([], wt), title: `⚖ ${i}/${n} · ${cutTitle(prompt)}` });
      g.attempts.push({ id, worktree: wt, state: 'run' });
    }
    if (!g.attempts.length) return;
    setBestOf(gs => [...gs, g]);
    const attachedFiles = contextFiles.length ? [...contextFiles] : undefined;
    clearContextFiles();
    for (const a of g.attempts) {
      runChat(a.id, a.worktree.path, project, [], { id: crypto.randomUUID(), role: 'user', content: prompt, attachedFiles }).then(async () => {
        const v = views.current.get(a.id);
        if (!v) {
          setAttempt(g.id, a.id, null);
          return;
        } // sohbeti silindi
        const reply = v.messages.findLast(m => m.role === 'assistant' && m.content.trim())?.content;
        setAttempt(g.id, a.id, { state: v.notice?.kind === 'error' ? 'error' : 'done', reply, stat: await window.sagentAPI.worktreeStat(a.worktree) });
      });
    }
  };

  const dropAttempts = async (list: Attempt[]) => {
    for (const a of list) {
      discard(a.id);
      await window.sagentAPI.worktreeRemove(a.worktree);
      deleteSession(a.id);
    }
  };

  /** Seçilen deneme projeye alınır (staged), diğerlerinin worktree'si ve sohbeti silinir; seçilen sohbet proje klasöründe sürer. */
  const pickBest = async (gid: string, aid: string) => {
    const g = bestOf.find(x => x.id === gid),
      chosen = g?.attempts.find(a => a.id === aid);
    if (!g || !chosen || g.attempts.some(a => a.state === 'run')) return;
    const n = g.attempts.indexOf(chosen) + 1;
    if (
      !window.confirm(
        t(
          "{0}. deneme projeye alınsın mı?\n\nDeğişiklikler hazırlanmış (staged) olarak projeye gelir; diğer {1} denemenin worktree'si ve sohbeti silinir.",
          n,
          g.attempts.length - 1,
        ),
      )
    )
      return;
    const r = await window.sagentAPI.worktreeMerge(chosen.worktree, g.prompt.split('\n')[0].slice(0, 72));
    if (r.error) {
      setNotice({ kind: 'error', text: t('Birleştirilemedi: {0}', r.error) });
      return;
    }
    await dropAttempts(g.attempts.filter(a => a !== chosen));
    const msgs: Message[] = views.current.get(aid)?.messages ?? (await window.sagentAPI.getSession(aid))?.messages ?? [];
    await window.sagentAPI.worktreeRemove(chosen.worktree);
    if (views.current.has(aid)) patch(aid, () => ({ worktree: undefined }));
    saveSession(aid, msgs);
    setBestOf(gs => gs.filter(x => x.id !== gid));
    loadChat(aid, msgs);
    patch(aid, () => ({
      notice: {
        kind: 'info',
        text: t('{0}. deneme projeye alındı ve hazırlandı (staged); sohbet artık proje klasöründe sürer. Git panelinden gözden geçirip commit edebilirsin.', n),
      },
    }));
  };

  const cancelBestOf = async (gid: string) => {
    const g = bestOf.find(x => x.id === gid);
    if (!g || !window.confirm(t("Best-of-N iptal edilsin mi?\n\n{0} denemenin worktree'si ve sohbeti silinir.", g.attempts.length))) return;
    await dropAttempts(g.attempts);
    setBestOf(gs => gs.filter(x => x.id !== gid));
  };

  const view = get(chatId);
  /** Kenar çubuğu için: çalışan sohbetler ve onay bekleyenler. */
  const busy: Record<string, 'run' | 'ask'> = {};
  for (const [id, v] of views.current) if (v.running || v.asks.length) busy[id] = v.asks.length ? 'ask' : 'run';
  return {
    chatId,
    input,
    setInput,
    attachedImage,
    setAttachedImage,
    element,
    setElement,
    saveNote,
    setNotice,
    busy,
    contextChats,
    toggleContextChat,
    messages: view.messages,
    running: view.running,
    streaming: view.streaming,
    status: view.status,
    gen: view.gen,
    beat: view.beat,
    live: view.live,
    permission: view.asks[0] ?? null,
    notice: view.notice,
    usage: view.usage,
    queued: view.queued,
    worktree: view.worktree,
    btw: view.btw,
    closeBtw,
    /** Proje klasöründe (worktree dışında) çalışan ajan var mı: editör dosya değişikliklerini izlesin. */
    projectRunning: [...views.current.values()].some(v => v.running && !v.worktree),
    goal: view.goal,
    clearGoal,
    bestOf: bestOf.filter(g => g.origin === chatId || g.attempts.some(a => a.id === chatId)),
    pickBest,
    cancelBestOf,
    send,
    stop,
    respond,
    rewind,
    fork,
    checkpoints,
    turnBase,
    cycleMode,
    loadChat,
    discard,
    newWorktreeChat,
    mergeWorktree,
    removeWorktree,
  };
}
