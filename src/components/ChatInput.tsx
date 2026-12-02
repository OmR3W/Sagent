import React, { useRef, useState, useMemo, useEffect } from 'react';
import type { AcpAgentInfo, ChatRef, IdeContext, Message, PermissionMode, PickedElement, SessionSummary } from '../types';
import { MODES, type Btw, type Usage } from '../hooks/useChat';
import { Markdown } from './MessageBubble';
import { baseName, dirName, ideLabel, joinPath, rankFiles, samePath } from '../paths';
import { fold } from '../text';
import { listWorkspaceFiles } from '../hooks/useProject';
import { t } from '../i18n';

interface ChatInputProps {
  input: string;
  onInputChange: (val: string) => void;
  onSend: () => void;
  /** Verilirse model bağlı değilken alt çubukta "AI'ı başlat" çıkar (Ollama'yı açıp modeli yükler); hata metni döner. */
  onStartAi?: () => Promise<string | undefined>;
  /** Verilirse model bağlıyken "AI'ı durdur" çıkar (Ollama'yı kapatır). */
  onStopAi?: () => Promise<void>;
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
  /** Çalışma alanına eklenen ek klasörler (@ ile dosyaları da önerilir). */
  extraRoots?: string[];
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
  /** Durum satırında gösterilen model; null = bağlantı yok. */
  model: string | null;
  onSettings: () => void;
}

interface McpResourceRef {
  server: string;
  uri: string;
  name: string;
  description?: string;
}
type AtItem = { file: string } | { chat: SessionSummary } | { resource: McpResourceRef };
const atKey = (it: AtItem) => ('chat' in it ? it.chat.id : 'resource' in it ? `${it.resource.server}:${it.resource.uri}` : it.file);

interface Command {
  name: string;
  description: string;
  hint?: string;
}
export const BUILTIN: Command[] = [
  { name: 'clear', description: t('Sohbeti temizle') },
  { name: 'compact', description: t('Konuşmayı özetle'), hint: '[odak]' },
  {
    name: 'goal',
    description: t('Hedef sağlanana kadar çalış (`komut` 0 ile bitene kadar ya da model onaylayana kadar); clear kaldırır'),
    hint: t('<hedef> | clear'),
  },
  { name: 'init', description: t('Kod tabanını incele, CLAUDE.md yaz (varsa iyileştir)'), hint: '[ek istek]' },
  {
    name: 'spec',
    description: t('Spec odaklı geliştirme: gereksinimler → tasarım → görevler (.sagent/specs), sonra görevleri sırayla uygula; her /spec bir sonraki adım'),
    hint: t('<özellik> | [ad] [all]'),
  },
  { name: 'memory', description: t('Hafıza dosyasını editörde aç'), hint: t('[proje|yerel|kullanıcı|oto]') },
  { name: 'model', description: t('Modeli değiştir (adın bir kısmı yeter) ya da yüklü modelleri listele'), hint: t('[ad]') },
  { name: 'context', description: t('Bağlamın neyle dolduğunu göster (talimatlar, araçlar, hafıza, mesajlar)') },
  { name: 'export', description: t('Sohbeti Markdown dosyasına kaydet'), hint: t('[dosya.md]') },
  { name: 'output-style', description: t('Yanıt stilini seç (Explanatory, Learning ya da kendi stilin)'), hint: t('[ad]') },
  { name: 'review', description: t('Değişiklikleri incele: commit edilmemişler (yoksa son commit) ya da bir dal / a..b aralığı'), hint: '[dal|a..b] [odak]' },
  { name: 'best-of-n', description: t("Aynı görevi N ayrı worktree'de paralel dene; sonuçları karşılaştırıp birini projeye al"), hint: t('<N> <görev>') },
  { name: 'tasks', description: t('Arka plan komutları, alt ajanlar ve zamanlanmış istemler; listele ya da durdur'), hint: '[stop <id>]' },
  { name: 'loop', description: t('İstemi şimdi ve sonra aralıkla tekrar çalıştır (varsayılan 10m)'), hint: '[5m|2h|1d] <istem>' },
  { name: 'btw', description: t('Yan soru: konuşmaya eklenmez, araç kullanmaz; ajan çalışırken de sorulur'), hint: t('<soru>') },
  { name: 'permissions', description: t('İzin kurallarını düzenle (izin ver / sor / engelle)') },
  { name: 'mcp', description: t('MCP sunucuları: durum, onay, giriş/çıkış') },
  { name: 'agents', description: t('Alt ajanlar (.claude/agents) ve dış ajanlar (Claude Code, Codex, Gemini CLI…)') },
  { name: 'plugin', description: t("Plugin'leri ve pazar yerlerini yönet (Claude Code ile ortak)") },
];

type NoteTarget = 'project' | 'local' | 'user';
const NOTE_TARGETS: { target: NoteTarget; label: string; hint: string }[] = [
  { target: 'project', label: t('Proje hafızası'), hint: t('CLAUDE.md · depoya girer, ekiple paylaşılır') },
  { target: 'local', label: t('Yerel proje hafızası'), hint: t('CLAUDE.local.md · yalnız sende') },
  { target: 'user', label: t('Kullanıcı hafızası'), hint: t('~/.claude/CLAUDE.md · tüm projeler') },
];

export const ChatInput: React.FC<ChatInputProps> = ({
  input,
  onInputChange,
  onSend,
  onStop,
  running,
  isConnected,
  contextFiles,
  onToggleContextFile,
  attachedImage,
  onImageAttach,
  element,
  onDismissElement,
  onNote,
  root,
  extraRoots,
  ide,
  onDismissIde,
  mode,
  onModeChange,
  onCycleMode,
  agents,
  agent,
  onAgentChange,
  usage,
  queued,
  btw,
  onCloseBtw,
  sessions,
  contextChats,
  onToggleContextChat,
  onTimeline,
  model,
  onSettings,
  onStartAi,
  onStopAi,
}) => {
  const [startAi, setStartAi] = useState<{ busy?: boolean; error?: string }>({});
  // Başlat/durdur düğmesi bağlantı yoklaması değişikliği görene kadar meşgul kalır.
  useEffect(() => setStartAi({}), [model]);
  const [projectFiles, setProjectFiles] = useState<Map<string, string>>(new Map());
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
  // MCP prompt argümanı önerileri (sunucunun completion/complete yanıtı): from = tamamlanan kelimenin başı.
  const [argHints, setArgHints] = useState<{ from: number; values: string[] } | null>(null);
  const argReq = useRef(0);

  // Esc: önce açık /btw yanıtını kapatır, yoksa çalışan ajanı her yerden durdurur (menüler kendi Esc'lerini preventDefault ile yutar).
  // Boştayken sohbet panelinde iki kez Esc: zaman çizelgesi.
  const lastEsc = useRef(0);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (btw) onCloseBtw();
      else if (running) onStop();
      else if (e.target === document.body || (e.target as Element).closest?.('.center')) {
        if (Date.now() - lastEsc.current < 500) {
          lastEsc.current = 0;
          onTimeline();
        } else lastEsc.current = Date.now();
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
    return [
      ...rankFiles([...projectFiles.keys()], atQuery, 8).map(file => ({ file })),
      ...resources.map(resource => ({ resource })),
      ...chats.map(chat => ({ chat })),
    ];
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
    const arg = /^\/(mcp__\S+) (.*)$/.exec(uptoCursor);
    const req = ++argReq.current;
    if (arg && skills.some(c => c.name === arg[1])) {
      const words = arg[2].split(/\s+/);
      window.sagentAPI.mcpComplete(arg[1], words).then((values: string[]) => {
        if (req !== argReq.current) return;
        setArgHints(values.length ? { from: uptoCursor.length - words.at(-1)!.length, values } : null);
        setSelectedIndex(0);
      });
    } else setArgHints(null);
    const atIdx = uptoCursor.lastIndexOf('@');
    const between = uptoCursor.slice(atIdx + 1);
    if (atIdx === -1 || /\s/.test(between)) {
      closeAtMenu();
      return;
    }
    if (atQuery === null) {
      if (root) listWorkspaceFiles([root, ...(extraRoots ?? [])]).then(setProjectFiles);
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
      const fullPath = projectFiles.get(item.file) ?? joinPath(root, item.file);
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

  const pickArg = (value: string) => {
    if (!argHints) return;
    const cursor = textareaRef.current?.selectionStart ?? input.length;
    const before = `${input.slice(0, argHints.from)}${value} `;
    onInputChange(before + input.slice(cursor));
    argReq.current++;
    setArgHints(null);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(before.length, before.length);
    });
  };
  const argValues = argHints?.values ?? [];

  const noteTargets = /^#(?!#)\s*\S/.test(input) && !slashMatches.length && !atItems.length ? NOTE_TARGETS.filter(t => root || t.target === 'user') : [];
  const menuSize = slashMatches.length || atItems.length || argValues.length || noteTargets.length;

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (menuSize > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex(i => (i + 1) % menuSize);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex(i => (i - 1 + menuSize) % menuSize);
        return;
      }
      // Tam yazılmış komutta Enter doğrudan gönderir; Tab her zaman tamamlar.
      const typed = e.key === 'Enter' && slashMatches.some(c => c.name === slashQuery);
      if ((e.key === 'Enter' || e.key === 'Tab') && !typed) {
        e.preventDefault();
        if (noteTargets.length) {
          if (e.key === 'Enter' && !e.shiftKey) onNote(noteTargets[selectedIndex % noteTargets.length].target);
        } else if (slashMatches.length) pickCommand(slashMatches[selectedIndex]);
        else if (argValues.length) pickArg(argValues[selectedIndex]);
        else pickAt(atItems[selectedIndex]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        closeAtMenu();
        setSlashQuery(null);
        argReq.current++;
        setArgHints(null);
        return;
      }
    }
    if (e.key === 'Tab' && e.shiftKey) {
      e.preventDefault();
      onCycleMode();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      setSlashQuery(null); // tam yazılmış komut: menü giriş kutusu boşalınca açık kalmasın
      closeAtMenu();
      onSend(); // çalışırken sıraya girer
    }
  };

  const pct = usage?.promptTokens && usage.contextTokens ? Math.round((usage.promptTokens / usage.contextTokens) * 100) : null;
  const ttft = usage?.ttftMs !== undefined ? t('{0} sn', (usage.ttftMs / 1000).toFixed(1)) : null;
  const usageTitle = [
    pct !== null && t('Bağlam: {0} / {1} token', usage!.promptTokens!.toLocaleString(), usage!.contextTokens.toLocaleString()),
    ttft && t('İlk token: {0}. Konuşmanın başı değişmedikçe sunucu önceki hesabı (KV önbelleği) kullanır ve bu süre kısa kalır.', ttft),
    usage?.cachedTokens !== undefined && t('Önbellekten: {0} token', usage.cachedTokens.toLocaleString()),
    usage?.tps && t('Son yanıt: {0} token, {1} token/sn (düşünme dahil, ilk tokenden sonra)', usage.outputTokens?.toLocaleString(), usage.tps.toFixed(1)),
  ]
    .filter(Boolean)
    .join('\n');

  const item = (key: string, i: number, active: boolean, pick: () => void, body: React.ReactNode, el?: (el: HTMLButtonElement | null) => void) => (
    <button
      key={key}
      type="button"
      className={active ? 'sel' : ''}
      ref={el}
      onMouseDown={e => {
        e.preventDefault();
        pick();
      }}
      onMouseEnter={() => setSelectedIndex(i)}
    >
      {body}
    </button>
  );

  return (
    <div className="dock">
      <div className="composer">
        {atItems.length > 0 && (
          <div className="menu" role="listbox">
            {atItems.map((it, i) =>
              item(
                atKey(it),
                i,
                i === selectedIndex,
                () => pickAt(it),
                'chat' in it ? (
                  <>
                    {it.chat.title}
                    <span>
                      {t('geçmiş sohbet ·')} {new Date(it.chat.updatedAt).toLocaleDateString()}
                    </span>
                  </>
                ) : 'resource' in it ? (
                  <>
                    {it.resource.name}
                    <span title={it.resource.description}>
                      {it.resource.server}:{it.resource.uri}
                    </span>
                  </>
                ) : (
                  <>
                    {baseName(it.file)}
                    <span>{dirName(it.file)}</span>
                  </>
                ),
                i === selectedIndex ? el => el?.scrollIntoView({ block: 'nearest' }) : undefined,
              ),
            )}
          </div>
        )}
        {slashMatches.length > 0 && (
          <div className="menu" role="listbox">
            {slashMatches.map((c, i) =>
              item(
                c.name,
                i,
                i === selectedIndex,
                () => pickCommand(c),
                <>
                  /{c.name}
                  <span>
                    {c.hint ? `${c.hint} · ` : ''}
                    {c.description}
                  </span>
                </>,
              ),
            )}
          </div>
        )}
        {argValues.length > 0 && (
          <div className="menu" role="listbox">
            {argValues.map((v, i) =>
              item(v, i, i === selectedIndex, () => pickArg(v), <>{v}</>, i === selectedIndex ? el => el?.scrollIntoView({ block: 'nearest' }) : undefined),
            )}
          </div>
        )}
        {noteTargets.length > 0 && (
          <div className="menu" role="listbox">
            <div className="mh">{t('Notu hangi hafızaya ekleyeyim?')}</div>
            {noteTargets.map((t, i) =>
              item(
                t.target,
                i,
                i === selectedIndex % noteTargets.length,
                () => onNote(t.target),
                <>
                  {t.label}
                  <span>{t.hint}</span>
                </>,
              ),
            )}
          </div>
        )}

        {btw && (
          <div className="btw">
            <div className="qh">
              <span className="tt" title={btw.question}>
                {t('/btw')} {btw.question}
              </span>
              <button className="tx" onClick={onCloseBtw} title={t('Kapat (Esc)')} aria-label={t('Kapat')}>
                ✕
              </button>
            </div>
            <div className="btw-body">
              {btw.error ? (
                <span className="r">{btw.error}</span>
              ) : btw.text ? (
                <Markdown>{btw.text}</Markdown>
              ) : (
                <span className="status-line">
                  <span className="status-spinner">✻</span> {t('Yanıtlanıyor…')}
                </span>
              )}
            </div>
            {btw.done && !btw.error && <div className="qh">{t('Konuşmaya eklenmedi · Esc ile kapat')}</div>}
          </div>
        )}

        {queued.length > 0 && (
          <div className="queue">
            <div className="qh">{t('Sırada · ajan bir sonraki adımda görecek')}</div>
            {queued.map((m, i) => (
              <div key={m.id} className="qi">
                <span className="qn">{i + 1}</span>
                <span className="qt">{m.content}</span>
              </div>
            ))}
          </div>
        )}

        {(attachedImage || contextFiles.length > 0 || contextChats.length > 0 || ide || element) && (
          <div className="attach">
            {attachedImage && (
              <span className="chip">
                <img src={attachedImage} alt={t('Ek görsel')} className="thumb" />
                {t('görsel')}
                <button className="x" onClick={() => onImageAttach(null)} aria-label={t('Görseli kaldır')}>
                  ×
                </button>
              </span>
            )}
            {element && (
              <span className="chip" title={t('{0}\n{1}\nMesajla birlikte seçilen öğe olarak gider', element.url, element.selector)}>
                ◎ {element.selector.split(' > ').pop()}
                <button className="x" onClick={onDismissElement} title={t('Bu mesajda gönderme')} aria-label={t('Öğeyi kaldır')}>
                  ×
                </button>
              </span>
            )}
            {ide && (
              <span className="chip run" title={t('{0}\nMesajla birlikte editör bağlamı olarak gider', ide.path)}>
                {ideLabel(ide)}
                <button className="x" onClick={onDismissIde} title={t('Bu mesajda gönderme')} aria-label={t('Editör bağlamını kaldır')}>
                  ×
                </button>
              </span>
            )}
            {contextFiles.map(f => (
              <span key={f} className="chip" title={f}>
                @{baseName(f)}
                <button className="x" onClick={() => onToggleContextFile(f)} aria-label={t('{0} kaldır', baseName(f))}>
                  ×
                </button>
              </span>
            ))}
            {contextChats.map(c => (
              <span key={c.id} className="chip" title={t('Geçmiş sohbet: {0}\nİçeriği mesajla birlikte modele gider', c.title)}>
                {c.title}
                <button className="x" onClick={() => onToggleContextChat(c)} aria-label={t('{0} kaldır', c.title)}>
                  ×
                </button>
              </span>
            ))}
          </div>
        )}

        <textarea
          ref={textareaRef}
          rows={2}
          value={input}
          onChange={handleTextChange}
          onKeyDown={handleKeyDown}
          aria-label={t('Mesaj')}
          placeholder={
            !isConnected
              ? t('Model bağlı değil. Aşağıdan sağlayıcıyı seç.')
              : running
                ? t('Ajan çalışıyor. Yazdığın mesaj sıraya girer, Esc durdurur.')
                : t('Ne yapılsın? @ ile dosya, / ile komut ekle')
          }
        />
        <div className="crow">
          <input type="file" accept="image/*" ref={fileInputRef} onChange={handleImageUpload} hidden id="image-upload" />
          <button type="button" className="ib" onClick={() => fileInputRef.current?.click()} title={t('Görsel ekle')} aria-label={t('Görsel ekle')}>
            <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
              <path d="M8 3v10M3 8h10" />
            </svg>
          </button>
          <select
            className={`gsel mode--${mode}`}
            value={mode}
            onChange={e => onModeChange(e.target.value as PermissionMode)}
            aria-label={t('İzin modu')}
            title={t('{0} (Shift+Tab ile değiştir)', MODES.find(m => m.value === mode)?.hint)}
          >
            {MODES.map(m => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
          <select
            className="gsel"
            value={agent}
            onChange={e => onAgentChange(e.target.value)}
            aria-label={t('Ajan')}
            title={t('Sohbeti yürüten ajan (Ayarlar → Ajanlar: giriş ve özel ajanlar)')}
          >
            <option value="">{t('Sagent')}</option>
            {agent && !agents.some(a => a.id === agent) && <option value={agent}>{agent}</option>}
            {agents.map(a => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          {running ? (
            <button type="button" className="b pri" onClick={onStop} title={t('Ajanı durdur (Esc)')}>
              {t('Durdur')}
            </button>
          ) : (
            <button type="button" className="b pri" onClick={onSend} disabled={!input.trim() && !attachedImage}>
              {t('Gönder')}
            </button>
          )}
        </div>
      </div>
      <div className="status">
        <button className={`link ${model ? '' : 'r'}`} onClick={onSettings} title={t('Model ve sağlayıcı ayarları')}>
          {model ?? t('Model bağlı değil')}
        </button>
        {!model && onStartAi && (
          <button
            className="link"
            disabled={startAi.busy}
            title={t("Ollama'yı arka planda açar ve modeli yükler")}
            onClick={async () => {
              setStartAi({ busy: true });
              const error = await onStartAi();
              setStartAi(error ? { error } : { busy: true });
            }}
          >
            {startAi.busy ? t('Başlatılıyor…') : t("▶ AI'ı başlat")}
          </button>
        )}
        {model && onStopAi && (
          <button
            className="link"
            disabled={startAi.busy || running}
            title={running ? t('Önce ajanı durdur') : t("Ollama'yı kapatır, bellek boşalır")}
            onClick={async () => {
              setStartAi({ busy: true });
              await onStopAi();
            }}
          >
            {startAi.busy ? t('Durduruluyor…') : t("■ AI'ı durdur")}
          </button>
        )}
        {!model && startAi.error && (
          <span className="r" title={startAi.error}>
            {startAi.error}
          </span>
        )}
        {pct !== null && (
          <span className={pct >= 80 ? 'w' : ''} title={usageTitle}>
            {t('Bağlam')}{' '}
            <span className="meter">
              <i style={{ width: `${Math.min(pct, 100)}%` }} />
            </span>{' '}
            %{pct}
          </span>
        )}
        {ttft && (
          <span title={usageTitle}>
            {t('İlk token')} {ttft}
          </span>
        )}
        {usage?.tps && (
          <span title={usageTitle}>
            {usage.tps.toFixed(1)} {t('tok/s')}
          </span>
        )}
      </div>
    </div>
  );
};
