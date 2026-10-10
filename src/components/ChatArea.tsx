import React, { useRef, useEffect, useState, useMemo } from 'react';
import type { Message, PermissionDecision, PermissionRequest } from '../types';
import type { Gen, Notice } from '../hooks/useChat';
import { fold } from '../text';
import { MessageBubble } from './MessageBubble';
import { PermissionCard } from './PermissionCard';
import { LiveOutput, ToolDetail, toolLabel, useSeconds } from './ToolBlock';
import { agentEdits } from './ChangesPane';
import { latestTodos } from './PlanPane';
import { relPath } from '../paths';

/** Özet: yalnız konuşma (adımlar gizli); Normal: adımlar kapalı; Ayrıntılı: araç çıktıları açık. */
export type ChatView = 'ozet' | 'normal' | 'detay';

interface Props {
  messages: Message[];
  running: boolean;
  streaming: { text: string; reasoning: string };
  status: string;
  gen: Gen | null;
  beat: number;
  live: Record<string, string>;
  permission: PermissionRequest | null;
  notice: Notice | null;
  onDismissNotice: () => void;
  onRespond: (d: PermissionDecision) => void;
  onRewind: (id: string) => void;
  onFork: (id: string) => void;
  onApplyCode: (code: string) => void;
  onRunCommand: (cmd: string) => void;
  onOpenFile: (path: string) => void;
  /** Son turda değişen dosyalar kartındaki "İncele": Değişiklikler panelini açar. */
  onReview: () => void;
  /** "Editörde incele": bu turda değişen dosyaları editörde satır içi farkla gezer. */
  onReviewInline: (paths: string[]) => void;
  view: ChatView;
  /** Ajanın çalıştığı klasör (göreli yol göstermek için). */
  root: string | null;
  /** Sohbet aramasından gelindi: index'teki mesaja kaydır, sorguyu vurgula (n her açılışta değişir). */
  focus?: { index: number; query: string; n: number } | null;
}

const QUIET_SEC = 20;
const kTok = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

/** Çalışırken: ne yapıldığı, toplam süre, üretilen token ve hız; uzun sessizlik ayrıca belirtilir (donma mı, iş mi ayırt edilsin). */
const StatusLine: React.FC<{ text: string; gen: Gen | null; beat: number; step: string | null }> = ({ text, gen, beat, step }) => {
  const secs = useSeconds();
  const quiet = Math.floor((Date.now() - Math.max(beat, Date.now() - secs * 1000)) / 1000);
  const tokens = gen?.phase === 'gen' && gen.tokens > 0 ? ` · ↓ ${kTok(gen.tokens)} token${gen.tps ? ` · ${gen.tps.toFixed(1)} tok/s` : ''}`
    : gen?.phase === 'prefill' && gen.pct !== undefined ? ` · istem ${gen.est ? '~' : ''}%${gen.pct} işlendi` : '';
  return (
    <div className="status-line">
      <span className="status-spinner">✻</span> {text}{' '}
      <span className="status-hint" title={gen?.est ? 'Tahmin: önceki isteklerde ölçülen istem işleme hızından' : undefined}>({secs} sn{tokens} · esc ile durdur)</span>
      {quiet >= QUIET_SEC && <span className="status-quiet" title="Ajandan bu süredir yeni token ya da çıktı gelmedi. Uzun istem işleme ve sessiz komutlarda normaldir; çok uzarsa Esc ile durdurabilirsin."> · {quiet} sn'dir yeni çıktı yok</span>}
      {step && <div className="status-step">◐ {step}</div>}
    </div>
  );
};

export const ChatArea: React.FC<Props> = (p) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const [showScrollButton, setShowScrollButton] = useState(false);

  // Akış sırasında her delta'da tüm transkripti yeniden çizmemek için liste sadece mesajlar
  // değişince yeniden kurulur; geri çağrılar ref üzerinden her zaman güncel olanı çağırır.
  const cb = useRef(p);
  cb.current = p;
  const list = useMemo(() => {
    const results = new Map<string, Message>();
    const legacy = p.messages.some(m => m.role === 'system');
    for (const m of p.messages) if (m.role === 'tool' && m.toolCallId) results.set(m.toolCallId, m);
    const handlers = {
      onRewind: (id: string) => cb.current.onRewind(id),
      onFork: (id: string) => cb.current.onFork(id),
      onApplyCode: (c: string) => cb.current.onApplyCode(c),
      onRunCommand: (c: string) => cb.current.onRunCommand(c),
    };
    // data-msg: konuşmadaki sıra (arama sonucu buraya kaydırır); display: contents düzeni değiştirmez.
    return p.messages.map((m, i) => (m.role === 'tool' && m.toolCallId ? null : (
      <div key={m.id ?? i} data-msg={i} className="message-slot">
        <MessageBubble msg={m} results={results} running={p.running} legacy={legacy} {...handlers} />
      </div>
    )));
  }, [p.messages, p.running]);

  const nearBottom = () => {
    const el = containerRef.current;
    return !el || el.scrollHeight - el.scrollTop - el.clientHeight < 150;
  };

  useEffect(() => {
    if (nearBottom()) endRef.current?.scrollIntoView({ behavior: 'auto' });
  }, [p.messages, p.streaming, p.permission, p.status, p.notice]);

  // Otomatik en alta kaydırmadan sonra çalışır (aynı işlemede, sonra tanımlı).
  useEffect(() => {
    const f = p.focus;
    CSS.highlights.delete('chat-search');
    const row = f && f.index >= 0 ? containerRef.current?.querySelector(`[data-msg="${f.index}"] > *`) : null;
    if (!f || !(row instanceof HTMLElement)) return;
    if (row instanceof HTMLDetailsElement) row.open = true; // özet
    const q = fold(f.query.trim()), ranges: Range[] = [];
    const walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n && q; n = walk.nextNode()) {
      const t = fold(n.textContent ?? '');
      for (let i = t.indexOf(q); i >= 0; i = t.indexOf(q, i + q.length)) {
        const r = new Range();
        r.setStart(n, i);
        r.setEnd(n, i + q.length);
        ranges.push(r);
      }
    }
    if (ranges.length) CSS.highlights.set('chat-search', new Highlight(...ranges));
    (ranges[0]?.startContainer.parentElement ?? row).scrollIntoView({ block: 'center' });
    row.classList.add('message-flash');
    const t = setTimeout(() => row.classList.remove('message-flash'), 1600);
    return () => clearTimeout(t);
  }, [p.focus]);

  const { streaming, running } = p;
  const changed = !running && p.root ? agentEdits(p.messages, p.root, true) : [];
  // Sonucu henüz gelmemiş araç çağrısı (son asistan mesajında): durum satırı onu söyler.
  const lastCalls = running ? p.messages.findLast(m => m.role === 'assistant')?.toolCalls : undefined;
  const runningCall = lastCalls?.find(c => !p.messages.some(m => m.role === 'tool' && m.toolCallId === c.id));
  const [verb, arg] = runningCall ? toolLabel(runningCall) : [];
  const statusText = p.status
    || (verb ? `${verb}${arg ? ` (${arg})` : ''} çalışıyor…`
      : p.gen?.phase === 'prefill' && !streaming.reasoning && !streaming.text ? `İstem işleniyor (~${kTok(p.gen.tokens)} token)…`
      : streaming.reasoning && !streaming.text ? 'Düşünüyor…' : streaming.text ? 'Yazıyor…' : 'Çalışıyor…');
  const todos = running ? latestTodos(p.messages) : null;
  const nowIdx = todos?.findIndex(t => t.status === 'in_progress') ?? -1;
  const step = todos && nowIdx >= 0 ? `${nowIdx + 1}/${todos.length} ${todos[nowIdx].content}` : null;

  return (
    <div className={`chat-area chat-area--${p.view}`} ref={containerRef} onScroll={() => setShowScrollButton(!nearBottom())}>
      <div className="chat-message-list">
        {!p.messages.length && !running && (
          <div className="chat-empty">
            <div className="chat-empty-title">Sagent</div>
            <div>Projende ne yapmak istediğini yaz. Dosya eklemek için <b>@</b>, konuşmayı özetlemek için <b>/compact</b>, temizlemek için <b>/clear</b>.</div>
            <div className="chat-empty-hint">Shift+Tab ile izin modunu değiştir · Esc ile durdur · Esc Esc zaman çizelgesi</div>
          </div>
        )}
        <LiveOutput value={p.live}><ToolDetail value={p.view === 'detay'}>{list}</ToolDetail></LiveOutput>
        {changed.length > 0 && (
          <div className="chg">
            <div className="chh">
              <b>Bu turda {changed.length} dosya değişti</b>
              <span className="sp" />
              <button className="b xs ghost" onClick={p.onReview} title="Git farkı: Değişiklikler paneli">Değişiklikler</button>
              <button className="b xs" onClick={() => p.onReviewInline(changed)} title="Her dosyayı editörde parça parça kabul et ya da geri al">Editörde incele</button>
            </div>
            {changed.slice(0, 8).map(f => (
              <button key={f} className="cf" onClick={() => p.onOpenFile(f)} title={f}>
                <code>{relPath(p.root, f)}</code>
                <span className="st">aç</span>
              </button>
            ))}
            {changed.length > 8 && <button className="cf" onClick={p.onReview}><code>{changed.length - 8} dosya daha</code></button>}
          </div>
        )}
        {running && (streaming.reasoning || streaming.text) && (
          <div className="message-row message-row--assistant">
            {streaming.reasoning && (
              <details className="sagent-reasoning" open={!streaming.text}>
                <summary>✻ Düşünce</summary>
                <div className="sagent-reasoning-content">{streaming.reasoning}</div>
              </details>
            )}
            {streaming.text && <pre className="streaming-raw-text">{streaming.text}</pre>}
          </div>
        )}
        {p.permission && <PermissionCard key={p.permission.id} request={p.permission} onRespond={p.onRespond} />}
        {running && !p.permission && <StatusLine text={statusText} gen={p.gen} beat={p.beat} step={step} />}
        {p.notice && (
          <div className={`chat-notice chat-notice--${p.notice.kind}`}>
            <span>{p.notice.text}</span>
            <button onClick={p.onDismissNotice} title="Kapat">✕</button>
          </div>
        )}
        <div ref={endRef} />
      </div>

      {showScrollButton && (
        <button
          className="scroll-bottom-btn"
          onClick={() => endRef.current?.scrollIntoView({ behavior: 'smooth' })}
          title="En aşağı kaydır"
        >
          ↓
        </button>
      )}
    </div>
  );
};
