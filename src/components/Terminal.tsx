import React from 'react';

interface TerminalProps {
  logs: string[];
  input: string;
  onInputChange: (val: string) => void;
  onSubmit: () => void;
  onClear: () => void;
  endRef: React.RefObject<HTMLDivElement>;
  currentPath: string | null;
}

export const Terminal: React.FC<TerminalProps> = ({
  logs, input, onInputChange, onSubmit, onClear, endRef, currentPath
}) => {
  return (
    <div className="terminal-panel">
      <div className="terminal-header">
        <span>TERMINAL - {currentPath || 'Klasör Yok'}</span>
        <button onClick={onClear} className="terminal-clear-btn">Temizle</button>
      </div>
      
      <div className="terminal-output">
        {logs.map((log, idx) => (
          <div key={idx} className={log.startsWith('>') || log.startsWith('\n>') ? 'terminal-cmd' : 'terminal-text'}>
            {log}
          </div>
        ))}
        <div ref={endRef} />
      </div>

      <div className="terminal-input-wrapper">
        <span className="terminal-prompt">$</span>
        <input 
          className="terminal-input"
          value={input}
          onChange={e => onInputChange(e.target.value)}
          onKeyDown={e => { if(e.key === 'Enter') onSubmit(); }}
          placeholder="Komut yaz ve Enter'a bas..."
        />
      </div>
    </div>
  );
};
