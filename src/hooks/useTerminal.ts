import { useState, useRef, useEffect } from 'react';
import { MAX_TERMINAL_LINES } from '../types';

export function useTerminal(currentPath: string | null) {
  const [terminalLogs, setTerminalLogs] = useState<string[]>(['Sagent Terminal Başlatıldı.']);
  const [terminalInput, setTerminalInput] = useState('');
  const [isTerminalOpen, setIsTerminalOpen] = useState(false);
  const terminalEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    terminalEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [terminalLogs, isTerminalOpen]);

  const addLog = (log: string) => {
    setTerminalLogs(prev => {
      const next = [...prev, log];
      // Cap terminal logs to prevent memory leak
      if (next.length > MAX_TERMINAL_LINES) return next.slice(-MAX_TERMINAL_LINES);
      return next;
    });
  };

  const clearLogs = () => setTerminalLogs([]);

  const runShellCommand = async (cmd: string, silent: boolean = false): Promise<{
    stdout?: string; stderr?: string; error?: string; cwd?: string;
  } | null> => {
    if (!currentPath) return null;
    if (!silent) setIsTerminalOpen(true);
    addLog(`\n> ${cmd}`);
    try {
      const res = await window.sagentAPI.runCommand(cmd, currentPath);
      const output = res?.error
        ? res.error
        : ((res?.stdout || '') + '\n' + (res?.stderr || '')).trim();
      addLog(output || 'Komut başarıyla tamamlandı (çıktı yok).');
      return res;
    } catch (e) {
      addLog(`Hata: ${String(e)}`);
      return { error: String(e) };
    }
  };

  const handleTerminalSubmit = () => {
    const cmd = terminalInput;
    setTerminalInput('');
    runShellCommand(cmd);
  };

  return {
    terminalLogs,
    terminalInput,
    setTerminalInput,
    isTerminalOpen,
    setIsTerminalOpen,
    terminalEndRef,
    addLog,
    clearLogs,
    runShellCommand,
    handleTerminalSubmit,
  };
}
