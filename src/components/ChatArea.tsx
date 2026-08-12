import React, { useRef, useEffect, useState } from 'react';
import type { Message } from '../types';
import { MessageBubble } from './MessageBubble';

interface ChatAreaProps {
  messages: Message[];
  loading: boolean;
  loadingText: string;
  isTerminalOpen: boolean;
  onApplyCode?: (code: string) => void;
  onRunCommand?: (cmd: string) => void;
}

export const ChatArea: React.FC<ChatAreaProps> = ({
  messages, loading, loadingText, isTerminalOpen, onApplyCode, onRunCommand
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const [showScrollButton, setShowScrollButton] = useState(false);

  const handleScroll = () => {
    if (containerRef.current) {
      const { scrollTop, scrollHeight, clientHeight } = containerRef.current;
      setShowScrollButton(scrollHeight - scrollTop - clientHeight > 100);
    }
  };

  useEffect(() => {
    if (containerRef.current) {
      const { scrollTop, scrollHeight, clientHeight } = containerRef.current;
      const isNearBottom = scrollHeight - scrollTop - clientHeight < 150;
      if (isNearBottom) {
        endRef.current?.scrollIntoView({ behavior: 'auto' });
      }
    }
  }, [messages, loading]);

  // Group multiple AI turns and System tool responses into a single visual message bubble
  const groupedMessages: Message[] = [];
  
  messages.forEach(m => {
    if (m.role === 'user') {
      groupedMessages.push({ ...m });
    } else {
      if (groupedMessages.length === 0 || groupedMessages[groupedMessages.length - 1].role === 'user') {
        // Start a new group
        groupedMessages.push({ ...m });
      } else {
        // Append to the last assistant group
        const last = groupedMessages[groupedMessages.length - 1];
        
        if (m.reasoning) {
          last.reasoning = (last.reasoning ? last.reasoning + '\n\n' : '') + m.reasoning;
        }
        
        if (m.content) {
          let contentToAdd = m.content;
          if (m.role === 'system') {
            const systemTitle = contentToAdd.split('\n')[0].replace('[SİSTEM OTOMATİK MESAJI] -', '').replace('[SİSTEM UYARISI]', '').trim() || 'Sistem Logu';
            contentToAdd = `\n\n**[⚙️ ${systemTitle}]**\n\`\`\`bash\n${m.content}\n\`\`\``;
          } else {
            contentToAdd = `\n\n${m.content}`;
          }
          last.content = (last.content || '') + contentToAdd;
        }
      }
    }
  });

  return (
    <div className="chat-area" ref={containerRef} onScroll={handleScroll}>
      <div className="chat-message-list">
        {groupedMessages.map((msg, i) => (
          <MessageBubble 
            key={i} 
            msg={msg} 
            onApplyCode={onApplyCode}
            onRunCommand={onRunCommand}
          />
        ))}
        {loading && (
          <div className="chat-loading-indicator">
            <div className="thinking-badge">
              <span>✨</span> {loadingText}
            </div>
          </div>
        )}
        <div ref={endRef} />
      </div>

      {showScrollButton && (
        <button
          className="scroll-bottom-btn"
          style={{ bottom: isTerminalOpen ? '320px' : '100px' }}
          onClick={() => endRef.current?.scrollIntoView({ behavior: 'smooth' })}
          title="En aşağı kaydır"
        >
          ↓
        </button>
      )}
    </div>
  );
};
