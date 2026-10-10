import React, { useMemo } from 'react';
import ReactMarkdown from 'react-markdown';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { vs, vscDarkPlus } from 'react-syntax-highlighter/dist/esm/styles/prism';
import { useLight } from '../theme';
import type { Message } from '../types';
import { ToolBlock } from './ToolBlock';
import { baseName, ideLabel } from '../paths';
import { legacySections, stripLegacyTags } from '../legacy';

interface MarkdownProps {
  children: string;
  onApplyCode?: (code: string) => void;
  onRunCommand?: (cmd: string) => void;
}

export const Markdown: React.FC<MarkdownProps> = ({ children, onApplyCode, onRunCommand }) => {
  const light = useLight();
  const components = useMemo(() => ({
    code({ node: _node, inline, className, children, ...props }: any) {
      const match = /language-(\w+)/.exec(className || '');
      const code = String(children).replace(/\n$/, '');
      if (inline || !match) return <code className="inline-code" {...props}>{children}</code>;
      const isShell = ['bash', 'sh', 'shell', 'powershell', 'ps1', 'cmd'].includes(match[1]);
      return (
        <div className="code-block-wrapper">
          <div className="code-block-header">
            <span>{match[1]}</span>
            <div className="code-block-actions">
              <button className="code-action-btn" onClick={() => navigator.clipboard.writeText(code)}>Kopyala</button>
              {isShell && onRunCommand && <button className="code-action-btn" onClick={() => onRunCommand(code)}>Terminalde Çalıştır</button>}
              {!isShell && onApplyCode && <button className="code-action-btn" onClick={() => onApplyCode(code)}>Açık Dosyaya Uygula</button>}
            </div>
          </div>
          <SyntaxHighlighter style={light ? vs : vscDarkPlus} language={match[1]} PreTag="div" customStyle={{ margin: 0, padding: '14px', fontSize: '13px' }} {...props}>
            {code}
          </SyntaxHighlighter>
        </div>
      );
    },
  }), [onApplyCode, onRunCommand, light]);
  return <ReactMarkdown components={components}>{children}</ReactMarkdown>;
};

interface Props {
  msg: Message;
  /** toolCallId → araç sonucu mesajı. */
  results: Map<string, Message>;
  running: boolean;
  onRewind?: (id: string) => void;
  onFork?: (id: string) => void;
  onApplyCode?: (code: string) => void;
  onRunCommand?: (cmd: string) => void;
  /** Eski sürüm oturumu: asistan metnindeki XML araç etiketleri gizlenir. */
  legacy?: boolean;
}

export const MessageBubble: React.FC<Props> = ({ msg, results, running, onRewind, onFork, onApplyCode, onRunCommand, legacy }) => {
  if (msg.summary) {
    return (
      <details className="summary-divider">
        <summary>── Önceki konuşma özetlendi{msg.meta?.summary ? ` (${msg.meta.summary})` : ''} ──</summary>
        <Markdown>{msg.content}</Markdown>
      </details>
    );
  }

  if (msg.role === 'user') {
    const images = msg.images ?? (msg.image ? [msg.image] : []);
    return (
      <div className="message-row message-row--user">
        <div className="message-bubble message-bubble--user">
          {images.map((src, k) => <img key={k} src={src} alt="Ek" className="message-image" />)}
          {msg.attachedFiles?.length || msg.attachedChats?.length || msg.ide || msg.element ? (
            <div className="message-attached">
              {msg.element && <span className="file-chip" title={`${msg.element.url}\n${msg.element.selector}`}>◎ {msg.element.selector.split(' > ').pop()}</span>}
              {msg.ide && <span className="file-chip file-chip--ide" title={msg.ide.path}>⧉ {ideLabel(msg.ide)}</span>}
              {msg.attachedFiles?.map(f => <span key={f} className="file-chip" title={f}>@{baseName(f)}</span>)}
              {msg.attachedChats?.map(c => <span key={c.id} className="file-chip file-chip--chat" title="Geçmiş sohbet">💬 {c.title}</span>)}
            </div>
          ) : null}
          {msg.auto && <div className="message-auto">{msg.auto === 'task' ? '⚙ Arka plan görevi bitti' : '⏰ Zamanlanmış istem'}</div>}
          <div className="message-text">{msg.content}</div>
          {msg.id && onRewind && !running && (
            <button className="rewind-btn" onClick={() => onRewind(msg.id!)} title="Bu mesaja geri dön (sonraki dosya değişikliklerini geri alır)">↩</button>
          )}
          {msg.id && onFork && (
            <button className="rewind-btn fork-btn" onClick={() => onFork(msg.id!)} title="Buradan dallandır (yeni sohbet; asıl sohbet ve dosyalar değişmez)">⎇</button>
          )}
        </div>
      </div>
    );
  }

  if (msg.role === 'assistant') {
    const text = legacy ? stripLegacyTags(msg.content) : msg.content;
    if (!text && !msg.reasoning && !msg.toolCalls?.length) return null;
    return (
      <div className="message-row message-row--assistant">
        {msg.reasoning && (
          <details className="sagent-reasoning">
            <summary>✻ Düşünce</summary>
            <div className="sagent-reasoning-content">{msg.reasoning}</div>
          </details>
        )}
        {text && (
          <div className="assistant-text">
            <Markdown onApplyCode={onApplyCode} onRunCommand={onRunCommand}>{text}</Markdown>
          </div>
        )}
        {msg.toolCalls?.map(c => <ToolBlock key={c.id} call={c} result={results.get(c.id)} pending={running} />)}
      </div>
    );
  }

  // Eski oturumların araç çıktıları ("[DOSYA İÇERİĞİ - yol]" bölümleri): bugünkü araç satırları gibi
  if (msg.role === 'system') {
    return (
      <div className="message-row message-row--assistant">
        {legacySections(msg.content).map((s, k) => (
          <ToolBlock key={k} call={{ id: '', name: 'legacy', args: s }} result={{ role: 'tool', content: s.body, meta: { isError: s.error } }} pending={false} />
        ))}
      </div>
    );
  }

  // Eşleşmeyen araç çıktısı
  return (
    <details className="legacy-block">
      <summary>{msg.name ?? 'Araç'}: {msg.content.split('\n')[0].slice(0, 80)}</summary>
      <pre className="tool-output">{msg.content}</pre>
    </details>
  );
};
