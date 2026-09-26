import React, { useMemo } from 'react';
import ReactMarkdown from 'react-markdown';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { vscDarkPlus } from 'react-syntax-highlighter/dist/esm/styles/prism';
import { ActionCard } from './ActionCard';
import type { Message } from '../types';
import { ROLE_COLORS } from '../types';

interface MessageBubbleProps {
  msg: Message;
  isStreaming?: boolean;
  onApplyCode?: (code: string) => void;
  onRunCommand?: (cmd: string) => void;
}

export const MessageBubble: React.FC<MessageBubbleProps> = ({ msg, isStreaming = false, onApplyCode, onRunCommand }) => {
  const isSystem = msg.role === 'system' || msg.content.startsWith('[SİSTEM');

  const systemMdComponents = useMemo(() => ({
    code({node: _node, inline, className, children, ...props}: any) {
      const match = /language-(\w+)/.exec(className || '');
      const codeString = String(children).replace(/\n$/, '');
      return !inline && match ? (
        <SyntaxHighlighter style={vscDarkPlus} language={match[1]} PreTag="div" customStyle={{ margin: 0, padding: '16px', fontSize: '12px', borderRadius: '6px' }} {...props}>
          {codeString}
        </SyntaxHighlighter>
      ) : (
        <code className="inline-code" {...props}>{children}</code>
      );
    }
  }), []);

  const mdComponents = useMemo(() => ({
    code({node: _node, inline, className, children, ...props}: any) {
      const match = /language-(\w+)/.exec(className || '');
      const codeString = String(children).replace(/\n$/, '');
      const isBash = match && match[1] === 'bash';
      
      const handleCopy = () => {
        navigator.clipboard.writeText(codeString);
      };

      return !inline && match ? (
        <div className="code-block-wrapper">
          <div className="code-block-header">
            <span>{match[1]}</span>
            <div className="code-block-actions">
              <button className="code-action-btn" onClick={handleCopy}>Kopyala</button>
              {isBash && onRunCommand && (
                <button className="code-action-btn" onClick={() => onRunCommand(codeString)}>Manuel Çalıştır</button>
              )}
              {!isBash && onApplyCode && (
                <button className="code-action-btn" onClick={() => onApplyCode(codeString)}>Dosyaya Uygula</button>
              )}
            </div>
          </div>
          <SyntaxHighlighter style={vscDarkPlus} language={match[1]} PreTag="div" customStyle={{ margin: 0, padding: '16px', fontSize: '13px' }} {...props}>
            {codeString}
          </SyntaxHighlighter>
        </div>
      ) : (
        <code className="inline-code" {...props}>
          {children}
        </code>
      );
    }
  }), [onApplyCode, onRunCommand]);

  return (
    <div className={`message-animate message-row ${msg.role === 'user' ? 'message-row--user' : 'message-row--assistant'}`}>
      <div className={`message-bubble ${msg.role === 'user' && !isSystem ? 'message-bubble--user' : ''} ${isSystem ? 'message-bubble--system' : ''}`}>
        
        {msg.image && (
          <img src={msg.image} alt="Uploaded" className="message-image" />
        )}

        {msg.role === 'assistant' && !msg.agentRole && (
          <div className="message-role-badge">🧠 Sagent</div>
        )}
        
        {msg.agentRole && (
          <div className="message-role-badge" style={{ color: ROLE_COLORS[msg.agentRole] || 'var(--accent)' }}>
            🤖 {msg.agentRole}
          </div>
        )}

        {msg.role === 'user' && !isSystem ? (
          <div>
            {msg.content}
            <div className="message-token-count">~{Math.ceil((msg.content?.length || 0) / 4)} Token</div>
          </div>
        ) : isSystem ? (
          <ActionCard title={msg.content.split('\n')[0].replace('[SİSTEM OTOMATİK MESAJI] -', '').replace('[SİSTEM UYARISI]', '').trim() || 'Sistem Logu'}>
            <ReactMarkdown
              components={systemMdComponents}
            >
              {msg.content}
            </ReactMarkdown>
          </ActionCard>
        ) : (
          <>
            {msg.reasoning && (
              <details className="sagent-reasoning">
                <summary>💭 Düşünce Süreci</summary>
                <div className="sagent-reasoning-content">
                  {msg.reasoning}
                </div>
              </details>
            )}
            {isStreaming ? (
              <pre className="streaming-raw-text">{msg.content}</pre>
            ) : (
              <ReactMarkdown
                components={mdComponents}
              >
                {msg.content}
              </ReactMarkdown>
            )}
            <div className="message-token-count">
              ~{Math.ceil((msg.content?.length || 0) / 4)} Token
            </div>
          </>
        )}
      </div>
    </div>
  );
};
