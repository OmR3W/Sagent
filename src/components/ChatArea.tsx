import React, { useRef, useEffect, useState, useMemo } from 'react';
import type { Message, PermissionDecision, PermissionRequest } from '../types';
import type { Notice } from '../hooks/useChat';
import { fold } from '../text';
import { MessageBubble } from './MessageBubble';
import { PermissionCard } from './PermissionCard';
import { ToolDetail } from './ToolBlock';
import { agentEdits } from './ChangesPane';
import { relPath } from '../paths';

/** Özet: yalnız konuşma (adımlar gizli); Normal: adımlar kapalı; Ayrıntılı: araç çıktıları açık. */
export type ChatView = 'ozet' | 'normal' | 'detay';

interface Props {
  messages: Message[];
  running: boolean;
  streaming: { text: string; reasoning: string };
  status: string;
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
  view: ChatView;
  /** Ajanın çalıştığı klasör (göreli yol göstermek için). */
  root: string | null;
  /** Sohbet aramasından gelindi: index'teki mesaja kaydır, sorguyu vurgula (n her açılışta değişir). */
  focus?: { index: number; query: string; n: number } | null;
}

const StatusLine: React.FC<{ text: string }> = ({ text }) => {
  const [t0] = useState(() => Date.now());
  const [, tick] = useState(0);
  useEffect(() => {
    const iv = setInterval(() => tick(n => n + 1), 1000);
    return () => clearInterval(iv);
  }, []);
  return (
    <div className="status-line">
      <span className="status-spinner">✻</span> {text} <span className="status-hint">({Math.floor((Date.now() - t0) / 1000)} sn · esc ile durdur)</span>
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
        <MessageBubble msg={m} results={results} running={p.running} {...handlers} />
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
  const statusText = p.status || (streaming.reasoning && !streaming.text ? 'Düşünüyor…' : streaming.text ? 'Yazıyor…' : 'Çalışıyor…');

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
        <ToolDetail value={p.view === 'detay'}>{list}</ToolDetail>
        {changed.length > 0 && (
          <div className="chg">
            <div className="chh">
              <b>Bu turda {changed.length} dosya değişti</b>
              <span className="sp" />
              <button className="b xs" onClick={p.onReview}>İncele</button>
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
        {running && !p.permission && <StatusLine text={statusText} />}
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
