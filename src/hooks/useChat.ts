import { useState, useRef, useEffect } from 'react';
import type { AgentEvent, IdeContext, Message, PermissionDecision, PermissionMode, PermissionRequest } from '../types';

export const MODES: { value: PermissionMode; label: string; hint: string }[] = [
  { value: 'default', label: 'Varsayılan', hint: 'Düzenleme ve komutlarda onay ister' },
  { value: 'acceptEdits', label: 'Düzenlemeleri kabul et', hint: 'Proje içindeki dosya düzenlemeleri onaysız; komutlar onaylı' },
  { value: 'plan', label: 'Plan', hint: 'Sadece araştırır ve plan sunar, hiçbir şeyi değiştirmez' },
  { value: 'bypass', label: 'Tümüne izin ver', hint: 'Hiçbir şey için onay istemez. Dikkatli kullan' },
];

export interface Usage { promptTokens: number; contextTokens: number }
export interface Notice { kind: 'error' | 'info'; text: string }

interface Options {
  currentPath: string | null;
  contextFiles: string[];
  clearContextFiles: () => void;
  mode: PermissionMode;
  onModeChange: (m: PermissionMode) => void;
  saveSession: (id: string, messages: Message[]) => void;
  /** Gönderim anındaki editör bağlamı (açık dosya / seçim). */
  getIdeContext: () => IdeContext | null;
}

const EMPTY = { text: '', reasoning: '' };

export function useChat({ currentPath, contextFiles, clearContextFiles, mode, onModeChange, saveSession, getIdeContext }: Options) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [attachedImage, setAttachedImage] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [streaming, setStreaming] = useState(EMPTY);
  const [status, setStatus] = useState('');
  const [permission, setPermission] = useState<PermissionRequest | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [chatId, setChatId] = useState<string>(() => crypto.randomUUID());
  /** Ajan çalışırken yazılıp henüz konuşmaya eklenmemiş mesajlar. */
  const [queued, setQueued] = useState<Message[]>([]);

  const chatIdRef = useRef<string>(chatId);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const modeChangeRef = useRef(onModeChange);
  modeChangeRef.current = onModeChange;

  const notify = (body: string) => {
    if (!document.hasFocus()) window.sagentAPI.showNotification('Sagent', body);
  };

  useEffect(() => {
    window.sagentAPI.onAgentEvent((id: string | null, ev: AgentEvent) => {
      if (ev.type === 'mode') { modeChangeRef.current(ev.mode); return; }
      if (id !== chatIdRef.current) return;
      switch (ev.type) {
        case 'messages':
          setMessages(ev.messages); setStreaming(EMPTY);
          setQueued(q => q.filter(x => !ev.messages.some(m => m.id === x.id)));
          break;
        case 'turn_start': setStreaming(EMPTY); setStatus(''); break;
        case 'text': setStreaming(s => ({ ...s, text: s.text + ev.delta })); break;
        case 'reasoning': setStreaming(s => ({ ...s, reasoning: s.reasoning + ev.delta })); break;
        case 'status': setStatus(ev.text); break;
        case 'permission': setPermission(ev.request); notify(`Onay bekleniyor: ${ev.request.title}`); break;
        case 'usage': setUsage({ promptTokens: ev.promptTokens, contextTokens: ev.contextTokens }); break;
        case 'error': setNotice({ kind: 'error', text: ev.message }); break;
        case 'info': setNotice({ kind: 'info', text: ev.message }); break;
      }
    });
    return () => window.sagentAPI.offAgentEvent();
  }, []);

  const finish = () => {
    setRunning(false);
    setStreaming(EMPTY);
    setStatus('');
    setPermission(null);
    setQueued([]);
  };

  /** Başka bir sohbete geç (null = yeni sohbet). Çalışan ajan durdurulur. */
  const loadChat = (id: string | null, msgs: Message[]) => {
    if (running) window.sagentAPI.agentStop();
    const next = id ?? crypto.randomUUID();
    chatIdRef.current = next;
    setChatId(next);
    setMessages(msgs);
    setUsage(null);
    setNotice(null);
    finish();
  };

  const compact = async (focus: string) => {
    const id = chatIdRef.current;
    if (!currentPath || !messagesRef.current.length) return;
    setRunning(true);
    setStatus('Konuşma özetleniyor…');
    const res = await window.sagentAPI.agentCompact(id, currentPath, messagesRef.current, focus || undefined);
    if (id !== chatIdRef.current) return;
    finish();
    if (res.error) setNotice({ kind: 'error', text: res.error });
    else {
      setMessages(res.messages);
      saveSession(id, res.messages);
      setNotice({ kind: 'info', text: 'Konuşma özetlendi; model bundan sonra özeti ve yeni mesajları görecek.' });
    }
  };

  const send = async () => {
    const text = input.trim();
    if (!text && !attachedImage) return;
    if (running && /^\/[\w:-]+(\s|$)/.test(text)) { setNotice({ kind: 'info', text: 'Komutlar ajan çalışırken kullanılamaz; bitmesini bekle ya da durdur.' }); return; }
    if (text === '/clear') { setInput(''); loadChat(null, []); return; }
    if (text === '/compact' || text.startsWith('/compact ')) { setInput(''); compact(text.slice(8).trim()); return; }
    if (!currentPath) { setNotice({ kind: 'error', text: 'Önce soldan bir proje klasörü seç.' }); return; }

    const userMessage: Message = {
      id: crypto.randomUUID(),
      role: 'user',
      content: text,
      images: attachedImage ? [attachedImage] : undefined,
      attachedFiles: contextFiles.length ? [...contextFiles] : undefined,
      ide: getIdeContext() ?? undefined,
    };
    const id = chatIdRef.current;
    const history = messagesRef.current;
    setInput('');
    setAttachedImage(null);
    clearContextFiles();
    setNotice(null);
    if (running) { // sıraya: ajan bir sonraki tur arasında görür
      setQueued(q => [...q, userMessage]);
      if (!(await window.sagentAPI.agentQueue(id, currentPath, userMessage))) {
        setQueued(q => q.filter(m => m !== userMessage));
        setInput(text);
      }
      return;
    }
    setMessages([...history, userMessage]);
    setRunning(true);
    try {
      const res = await window.sagentAPI.agentRun({ chatId: id, root: currentPath, messages: history, userMessage });
      saveSession(id, res.messages);
      if (id === chatIdRef.current) setMessages(res.messages);
      // Eklenemeden kalan sıradaki mesajlar (durdurma vb.) giriş kutusuna döner.
      if (id === chatIdRef.current && res.queued?.length) setInput(i => [...res.queued.map((m: Message) => m.content), i].filter(Boolean).join('\n\n'));
      notify('Görev tamamlandı.');
    } catch (e) {
      if (id === chatIdRef.current) setNotice({ kind: 'error', text: String(e) });
    } finally {
      if (id === chatIdRef.current) finish();
    }
  };

  const stop = () => window.sagentAPI.agentStop();

  const respond = (decision: PermissionDecision) => {
    if (!permission) return;
    window.sagentAPI.agentPermission(permission.id, decision);
    setPermission(null);
    setQueued([]);
  };

  const cycleMode = () => {
    const order: PermissionMode[] = ['default', 'acceptEdits', 'plan'];
    onModeChange(order[(order.indexOf(mode) + 1) % order.length]);
  };

  /** Bu mesaja geri dön: sonrası silinir, ajanın o andan sonraki dosya değişiklikleri geri alınır. */
  const rewind = async (messageId: string) => {
    if (running) return;
    const idx = messages.findIndex(m => m.id === messageId);
    if (idx < 0) return;
    if (!window.confirm('Bu mesaja geri dönülsün mü?\n\nSonraki konuşma silinir ve ajanın bu mesajdan sonra dosyalarda yaptığı değişiklikler geri alınır (komutlarla yapılanlar hariç).')) return;
    const { restored } = await window.sagentAPI.agentRewind(chatIdRef.current, messageId);
    const next = messages.slice(0, idx);
    setMessages(next);
    setInput(messages[idx].content);
    saveSession(chatIdRef.current, next);
    setNotice({
      kind: 'info',
      text: restored.length ? `Geri alınan dosyalar: ${restored.join(', ')}` : 'Geri alınacak dosya değişikliği bulunamadı.',
    });
  };

  return {
    chatId, messages, input, setInput, attachedImage, setAttachedImage,
    running, streaming, status, permission, notice, setNotice, usage, queued,
    send, stop, respond, rewind, cycleMode, loadChat,
  };
}
