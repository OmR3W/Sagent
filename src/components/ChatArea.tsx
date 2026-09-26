import React, { useRef, useEffect, useState, useMemo } from 'react';
import type { Message, PermissionDecision, PermissionRequest } from '../types';
import type { Notice } from '../hooks/useChat';
import { MessageBubble } from './MessageBubble';
import { PermissionCard } from './PermissionCard';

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
  onApplyCode: (code: string) => void;
  onRunCommand: (cmd: string) => void;
  isTerminalOpen: boolean;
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
      onApplyCode: (c: string) => cb.current.onApplyCode(c),
      onRunCommand: (c: string) => cb.current.onRunCommand(c),
    };
    return p.messages
      .filter(m => !(m.role === 'tool' && m.toolCallId))
      .map((m, i) => <MessageBubble key={m.id ?? i} msg={m} results={results} running={p.running} {...handlers} />);
  }, [p.messages, p.running]);

  const nearBottom = () => {
    const el = containerRef.current;
    return !el || el.scrollHeight - el.scrollTop - el.clientHeight < 150;
  };

  useEffect(() => {
    if (nearBottom()) endRef.current?.scrollIntoView({ behavior: 'auto' });
  }, [p.messages, p.streaming, p.permission, p.status, p.notice]);

  const { streaming, running } = p;
  const statusText = p.status || (streaming.reasoning && !streaming.text ? 'Düşünüyor…' : streaming.text ? 'Yazıyor…' : 'Çalışıyor…');

  return (
    <div className="chat-area" ref={containerRef} onScroll={() => setShowScrollButton(!nearBottom())}>
      <div className="chat-message-list">
        {!p.messages.length && !running && (
          <div className="chat-empty">
            <div className="chat-empty-title">Sagent</div>
            <div>Projende ne yapmak istediğini yaz. Dosya eklemek için <b>@</b>, konuşmayı özetlemek için <b>/compact</b>, temizlemek için <b>/clear</b>.</div>
            <div className="chat-empty-hint">Shift+Tab ile izin modunu değiştir · Esc ile durdur</div>
          </div>
        )}
        {list}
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
          style={{ bottom: p.isTerminalOpen ? '320px' : '100px' }}
          onClick={() => endRef.current?.scrollIntoView({ behavior: 'smooth' })}
          title="En aşağı kaydır"
        >
          ↓
        </button>
      )}
    </div>
  );
};
