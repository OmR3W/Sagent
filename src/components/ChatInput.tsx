import React, { useRef, useState, useMemo, useEffect } from 'react';
import type { AcpAgentInfo, ChatRef, IdeContext, Message, PermissionMode, PickedElement, SessionSummary } from '../types';
import { MODES, type Btw, type Usage } from '../hooks/useChat';
import { Markdown } from './MessageBubble';
import { baseName, dirName, ideLabel, joinPath, rankFiles, samePath } from '../paths';
import { fold } from '../text';

interface ChatInputProps {
  input: string;
  onInputChange: (val: string) => void;
  onSend: () => void;
  onStop: () => void;
  running: boolean;
  isConnected: boolean;
  contextFiles: string[];
  onToggleContextFile: (path: string) => void;
  attachedImage: string | null;
  /** Tarayıcıda seçilen öğe (tasarım modu). */
  element?: PickedElement | null;
  onDismissElement?: () => void;
  /** "#" ile başlayan giriş: not seçilen hafıza dosyasına eklenir. */
  onNote: (target: NoteTarget) => void;
  onImageAttach: (img: string | null) => void;
  root: string | null;
  /** Mesajla birlikte gidecek editör bağlamı; null = gönderilmez. */
  ide: IdeContext | null;
  onDismissIde: () => void;
  mode: PermissionMode;
  onModeChange: (m: PermissionMode) => void;
  /** Sohbeti yürüten ajan: '' = Sagent, yoksa ACP ajanı. */
  agents: AcpAgentInfo[];
  agent: string;
  onAgentChange: (id: string) => void;
  onCycleMode: () => void;
  usage: Usage | null;
  /** Ajan çalışırken yazılıp sıraya giren mesajlar. */
  queued: Message[];
  btw: Btw | null;
  onCloseBtw: () => void;
  /** @ menüsündeki geçmiş sohbetler (açık olan hariç). */
  sessions: SessionSummary[];
  contextChats: ChatRef[];
  onToggleContextChat: (c: ChatRef) => void;
  /** Esc Esc (boştayken): zaman çizelgesi. */
  onTimeline: () => void;
}

interface McpResourceRef { server: string; uri: string; name: string; description?: string }
type AtItem = { file: string } | { chat: SessionSummary } | { resource: McpResourceRef };
const atKey = (it: AtItem) => ('chat' in it ? it.chat.id : 'resource' in it ? `${it.resource.server}:${it.resource.uri}` : it.file);

interface Command { name: string; description: string; hint?: string }
const BUILTIN: Command[] = [
  { name: 'clear', description: 'Sohbeti temizle' },
  { name: 'compact', description: 'Konuşmayı özetle', hint: '[odak]' },
  { name: 'goal', description: 'Hedef sağlanana kadar çalış (`komut` 0 ile bitene kadar ya da model onaylayana kadar); clear kaldırır', hint: '<hedef> | clear' },
  { name: 'init', description: 'Kod tabanını incele, CLAUDE.md yaz (varsa iyileştir)', hint: '[ek istek]' },
  { name: 'memory', description: 'Hafıza dosyasını editörde aç', hint: '[proje|yerel|kullanıcı|oto]' },
  { name: 'model', description: 'Modeli değiştir (adın bir kısmı yeter) ya da yüklü modelleri listele', hint: '[ad]' },
  { name: 'context', description: 'Bağlamın neyle dolduğunu göster (talimatlar, araçlar, hafıza, mesajlar)' },
  { name: 'export', description: 'Sohbeti Markdown dosyasına kaydet', hint: '[dosya.md]' },
  { name: 'output-style', description: 'Yanıt stilini seç (Explanatory, Learning ya da kendi stilin)', hint: '[ad]' },
  { name: 'review', description: 'Değişiklikleri incele: commit edilmemişler (yoksa son commit) ya da bir dal / a..b aralığı', hint: '[dal|a..b] [odak]' },
  { name: 'best-of-n', description: "Aynı görevi N ayrı worktree'de paralel dene; sonuçları karşılaştırıp birini projeye al", hint: '<N> <görev>' },
  { name: 'tasks', description: 'Arka plan komutları, alt ajanlar ve zamanlanmış istemler; listele ya da durdur', hint: '[stop <id>]' },
  { name: 'loop', description: 'İstemi şimdi ve sonra aralıkla tekrar çalıştır (varsayılan 10m)', hint: '[5m|2h|1d] <istem>' },
  { name: 'btw', description: 'Yan soru: konuşmaya eklenmez, araç kullanmaz; ajan çalışırken de sorulur', hint: '<soru>' },
  { name: 'permissions', description: 'İzin kurallarını düzenle (izin ver / sor / engelle)' },
  { name: 'mcp', description: 'MCP sunucuları: durum, onay, giriş/çıkış' },
  { name: 'agents', description: 'Alt ajanlar (.claude/agents) ve dış ajanlar (Claude Code, Codex, Gemini CLI…)' },
  { name: 'plugin', description: "Plugin'leri ve pazar yerlerini yönet (Claude Code ile ortak)" },
];

type NoteTarget = 'project' | 'local' | 'user';
const NOTE_TARGETS: { target: NoteTarget; label: string; hint: string }[] = [
  { target: 'project', label: 'Proje hafızası', hint: 'CLAUDE.md · depoya girer, ekiple paylaşılır' },
  { target: 'local', label: 'Yerel proje hafızası', hint: 'CLAUDE.local.md · yalnız sende' },
  { target: 'user', label: 'Kullanıcı hafızası', hint: '~/.claude/CLAUDE.md · tüm projeler' },
];

export const ChatInput: React.FC<ChatInputProps> = ({
  input, onInputChange, onSend, onStop, running, isConnected,
  contextFiles, onToggleContextFile, attachedImage, onImageAttach, element, onDismissElement, onNote,
  root, ide, onDismissIde, mode, onModeChange, onCycleMode, agents, agent, onAgentChange, usage, queued, btw, onCloseBtw,
  sessions, contextChats, onToggleContextChat, onTimeline,
}) => {
  const [projectFiles, setProjectFiles] = useState<string[]>([]);
  const [mcpResources, setMcpResources] = useState<McpResourceRef[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // @ ile dosya ekleme menüsü
  const [atQuery, setAtQuery] = useState<string | null>(null); // null = kapalı
  const [atStartIndex, setAtStartIndex] = useState(-1);
  const [selectedIndex, setSelectedIndex] = useState(0);
  // / ile komut menüsü (yerleşikler + .claude/skills ve .claude/commands)
  const [slashQuery, setSlashQuery] = useState<string | null>(null);
  const [skills, setSkills] = useState<Command[]>([]);

  // Esc: önce açık /btw yanıtını kapatır, yoksa çalışan ajanı her yerden durdurur (menüler kendi Esc'lerini preventDefault ile yutar).
  // Boştayken sohbet panelinde iki kez Esc: zaman çizelgesi.
  const lastEsc = useRef(0);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (btw) onCloseBtw();
      else if (running) onStop();
      else if (e.target === document.body || (e.target as Element).closest?.('.chat-panel')) {
        if (Date.now() - lastEsc.current < 500) { lastEsc.current = 0; onTimeline(); } else lastEsc.current = Date.now();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [running, onStop, btw, onCloseBtw, onTimeline]);

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = ev => onImageAttach(ev.target?.result as string);
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  // @ menüsü: önce dosyalar, sonra MCP kaynakları (@sunucu:uri) ve başlığı eşleşen geçmiş sohbetler (sorgu boşken en yeni 3'ü).
  const atItems = useMemo<AtItem[]>(() => {
    if (atQuery === null) return [];
    const q = fold(atQuery);
    const chats = sessions.filter(s => fold(s.title).includes(q)).slice(0, q ? 4 : 3);
    const resources = mcpResources.filter(r => fold(`${r.server}:${r.uri} ${r.name}`).includes(q)).slice(0, q ? 6 : 3);
    return [...rankFiles(projectFiles, atQuery, 8).map(file => ({ file })), ...resources.map(resource => ({ resource })), ...chats.map(chat => ({ chat }))];
  }, [atQuery, projectFiles, mcpResources, sessions]);

  const slashMatches = useMemo(() => {
    if (slashQuery === null) return [];
    const q = slashQuery.toLowerCase();
    return [...BUILTIN, ...skills.filter(s => !BUILTIN.some(b => b.name === s.name))]
      .filter(c => c.name.toLowerCase().includes(q))
      .sort((a, b) => Number(!a.name.toLowerCase().startsWith(q)) - Number(!b.name.toLowerCase().startsWith(q)))
      .slice(0, 8);
  }, [slashQuery, skills]);

  const closeAtMenu = () => {
    setAtQuery(null);
    setAtStartIndex(-1);
    setSelectedIndex(0);
  };

  const handleTextChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    onInputChange(val);
    const uptoCursor = val.slice(0, e.target.selectionStart ?? val.length);
    const slash = /^\/(\S*)$/.exec(uptoCursor);
    if (slash) {
      if (slashQuery === null) window.sagentAPI.listSkills(root).then(setSkills);
      closeAtMenu();
      setSlashQuery(slash[1]);
      return;
    }
    setSlashQuery(null);
    const atIdx = uptoCursor.lastIndexOf('@');
    const between = uptoCursor.slice(atIdx + 1);
    if (atIdx === -1 || /\s/.test(between)) { closeAtMenu(); return; }
    if (atQuery === null) {
      if (root) window.sagentAPI.listFiles(root).then(setProjectFiles);
      window.sagentAPI.mcpResources(root).then(setMcpResources);
    }
    setAtQuery(between);
    setAtStartIndex(atIdx);
    setSelectedIndex(0);
  };

  const pickAt = (item: AtItem) => {
    if (atStartIndex === -1) return;
    const cursor = textareaRef.current?.selectionStart ?? input.length;
    // MCP kaynağı metinde kalır (Claude Code gibi); gönderilince okunup mesaja eklenir.
    const mention = 'resource' in item ? `@${item.resource.server}:${item.resource.uri} ` : '';
    if ('chat' in item) {
      if (!contextChats.some(c => c.id === item.chat.id)) onToggleContextChat({ id: item.chat.id, title: item.chat.title });
    } else if ('file' in item && root) {
      const fullPath = joinPath(root, item.file);
      if (!contextFiles.some(f => samePath(f, fullPath))) onToggleContextFile(fullPath);
    }
    const before = input.slice(0, atStartIndex) + mention;
    onInputChange(before + input.slice(cursor));
    closeAtMenu();
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(before.length, before.length);
    });
  };

  const pickCommand = (c: Command) => {
    const cursor = textareaRef.current?.selectionStart ?? input.length;
    const head = `/${c.name} `;
    onInputChange(head + input.slice(cursor).trimStart());
    setSlashQuery(null);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(head.length, head.length);
    });
  };

  const noteTargets = /^#(?!#)\s*\S/.test(input) && !slashMatches.length && !atItems.length ? NOTE_TARGETS.filter(t => root || t.target === 'user') : [];
  const menuSize = slashMatches.length || atItems.length || noteTargets.length;

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (menuSize > 0) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setSelectedIndex(i => (i + 1) % menuSize); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setSelectedIndex(i => (i - 1 + menuSize) % menuSize); return; }
      // Tam yazılmış komutta Enter doğrudan gönderir; Tab her zaman tamamlar.
      const typed = e.key === 'Enter' && slashMatches.some(c => c.name === slashQuery);
      if ((e.key === 'Enter' || e.key === 'Tab') && !typed) {
        e.preventDefault();
        if (noteTargets.length) { if (e.key === 'Enter' && !e.shiftKey) onNote(noteTargets[selectedIndex % noteTargets.length].target); }
        else if (slashMatches.length) pickCommand(slashMatches[selectedIndex]); else pickAt(atItems[selectedIndex]);
        return;
      }
      if (e.key === 'Escape') { e.preventDefault(); closeAtMenu(); setSlashQuery(null); return; }
    }
    if (e.key === 'Tab' && e.shiftKey) { e.preventDefault(); onCycleMode(); return; }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      setSlashQuery(null); // tam yazılmış komut: menü giriş kutusu boşalınca açık kalmasın
      closeAtMenu();
      onSend(); // çalışırken sıraya girer
    }
  };

  const pct = usage?.promptTokens && usage.contextTokens ? Math.round((usage.promptTokens / usage.contextTokens) * 100) : null;
  const ttft = usage?.ttftMs !== undefined ? `${(usage.ttftMs / 1000).toFixed(1)} sn` : null;
  const usageTitle = [
    pct !== null && `Bağlam: ${usage!.promptTokens!.toLocaleString()} / ${usage!.contextTokens.toLocaleString()} token`,
    ttft && `İlk token: ${ttft}. Konuşmanın başı değişmedikçe sunucu önceki hesabı (KV önbelleği) kullanır ve bu süre kısa kalır.`,
    usage?.cachedTokens !== undefined && `Önbellekten: ${usage.cachedTokens.toLocaleString()} token`,
  ].filter(Boolean).join('\n');

  return (
    <div className="chat-input-container">
      <div className="chat-input-box">
        {attachedImage && (
          <div className="chat-attachment-preview">
            <img src={attachedImage} alt="Ek" />
            <button onClick={() => onImageAttach(null)}>✕</button>
          </div>
        )}

        {(contextFiles.length > 0 || contextChats.length > 0 || ide || element) && (
          <div className="message-attached">
            {element && (
              <span className="file-chip" title={`${element.url}\n${element.selector}\nMesajla birlikte seçilen öğe olarak gider`}>
                ◎ {element.selector.split(' > ').pop()} <button onClick={onDismissElement} title="Bu mesajda gönderme">✕</button>
              </span>
            )}
            {ide && (
              <span className="file-chip file-chip--ide" title={`${ide.path}\nMesajla birlikte editör bağlamı olarak gider`}>
                ⧉ {ideLabel(ide)} <button onClick={onDismissIde} title="Bu mesajda gönderme">✕</button>
              </span>
            )}
            {contextFiles.map(f => (
              <span key={f} className="file-chip" title={f}>
                @{baseName(f)} <button onClick={() => onToggleContextFile(f)}>✕</button>
              </span>
            ))}
            {contextChats.map(c => (
              <span key={c.id} className="file-chip file-chip--chat" title={`Geçmiş sohbet: ${c.title}\nİçeriği mesajla birlikte modele gider`}>
                💬 {c.title} <button onClick={() => onToggleContextChat(c)}>✕</button>
              </span>
            ))}
          </div>
        )}

        {atItems.length > 0 && (
          <div className="chat-mention-menu">
            {atItems.map((it, i) => (
              <div
                key={atKey(it)}
                className={`chat-mention-item ${i === selectedIndex ? 'chat-mention-item--active' : ''}`}
                ref={i === selectedIndex ? el => el?.scrollIntoView({ block: 'nearest' }) : undefined}
                onMouseDown={e => { e.preventDefault(); pickAt(it); }}
                onMouseEnter={() => setSelectedIndex(i)}
              >
                {'chat' in it
                  ? <>💬 {it.chat.title} <span className="chat-mention-dir">geçmiş sohbet · {new Date(it.chat.updatedAt).toLocaleDateString()}</span></>
                  : 'resource' in it ? <>🔗 {it.resource.name} <span className="chat-mention-dir" title={it.resource.description}>{it.resource.server}:{it.resource.uri}</span></>
                  : <>{baseName(it.file)} <span className="chat-mention-dir">{dirName(it.file)}</span></>}
              </div>
            ))}
          </div>
        )}

        {slashMatches.length > 0 && (
          <div className="chat-mention-menu">
            {slashMatches.map((c, i) => (
              <div
                key={c.name}
                className={`chat-mention-item ${i === selectedIndex ? 'chat-mention-item--active' : ''}`}
                onMouseDown={e => { e.preventDefault(); pickCommand(c); }}
                onMouseEnter={() => setSelectedIndex(i)}
              >
                /{c.name} <span className="chat-mention-dir">{c.hint ? `${c.hint} · ` : ''}{c.description}</span>
              </div>
            ))}
          </div>
        )}

        {noteTargets.length > 0 && (
          <div className="chat-mention-menu">
            {noteTargets.map((t, i) => (
              <div
                key={t.target}
                className={`chat-mention-item ${i === selectedIndex % noteTargets.length ? 'chat-mention-item--active' : ''}`}
                onMouseDown={e => { e.preventDefault(); onNote(t.target); }}
                onMouseEnter={() => setSelectedIndex(i)}
              >
                # {t.label} <span className="chat-mention-dir">{t.hint}</span>
              </div>
            ))}
          </div>
        )}

        {btw && (
          <div className="chat-btw">
            <div className="chat-btw-head">
              <span className="chat-btw-q" title={btw.question}>/btw {btw.question}</span>
              <button onClick={onCloseBtw} title="Kapat (Esc)">✕</button>
            </div>
            <div className="chat-btw-body">
              {btw.error ? <span className="chat-btw-error">{btw.error}</span>
                : btw.text ? <Markdown>{btw.text}</Markdown>
                : <span className="status-line"><span className="status-spinner">✻</span> Yanıtlanıyor…</span>}
            </div>
            {btw.done && !btw.error && <div className="chat-btw-foot">Konuşmaya eklenmedi · Esc ile kapat</div>}
          </div>
        )}

        {queued.map(m => (
          <div key={m.id} className="chat-queued" title="Ajan bir sonraki adımda görecek">⏳ {m.content}</div>
        ))}

        <textarea
          ref={textareaRef}
          className="chat-textarea"
          value={input}
          onChange={handleTextChange}
          onKeyDown={handleKeyDown}
          placeholder={
            !isConnected ? 'Model bağlantısı bekleniyor… (Ayarlar\'dan sağlayıcıyı kontrol et)'
            : running ? 'Ajan çalışıyor… Yazdığın mesaj sıraya girer · Esc ile durdur'
            : "Ne yapalım? (@ dosya ekle · / komutlar ve skill'ler)"
          }
        />
        <div className="chat-input-actions">
          <div className="chat-input-tools">
            <input type="file" accept="image/*" ref={fileInputRef} onChange={handleImageUpload} style={{ display: 'none' }} id="image-upload" />
            <label htmlFor="image-upload" className="chat-attach-btn" title="Resim ekle">📎</label>
            <select className="mode-select agent-select" value={agent} onChange={e => onAgentChange(e.target.value)} title="Sohbeti yürüten ajan (Ayarlar → Ajanlar: giriş ve özel ajanlar)">
              <option value="">Sagent</option>
              {agent && !agents.some(a => a.id === agent) && <option value={agent}>{agent}</option>}
              {agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
            <select
              className={`mode-select mode-select--${mode}`}
              value={mode}
              onChange={e => onModeChange(e.target.value as PermissionMode)}
              title={`${MODES.find(m => m.value === mode)?.hint} (Shift+Tab ile değiştir)`}
            >
              {MODES.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
            </select>
            {usageTitle && (
              <span className={`context-usage ${pct !== null && pct >= 80 ? 'context-usage--high' : ''}`} title={usageTitle}>
                {pct !== null ? `Bağlam %${pct}${ttft ? ` · ${ttft}` : ''}` : `İlk token ${ttft}`}
              </span>
            )}
          </div>

          {running ? (
            <button className="chat-stop-btn" onClick={onStop}>Durdur</button>
          ) : (
            <button className="chat-send-btn" onClick={onSend} disabled={!input.trim() && !attachedImage}>Gönder</button>
          )}
        </div>
      </div>
    </div>
  );
};
