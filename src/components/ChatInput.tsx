import React, { useRef, useState, useMemo, useEffect } from 'react';
import type { FileItem, PermissionMode } from '../types';
import { MODES, type Usage } from '../hooks/useChat';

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
  onImageAttach: (img: string | null) => void;
  files: FileItem[];
  currentPath: string | null;
  mode: PermissionMode;
  onModeChange: (m: PermissionMode) => void;
  onCycleMode: () => void;
  usage: Usage | null;
}

export const ChatInput: React.FC<ChatInputProps> = ({
  input, onInputChange, onSend, onStop, running, isConnected,
  contextFiles, onToggleContextFile, attachedImage, onImageAttach,
  files, currentPath, mode, onModeChange, onCycleMode, usage,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // @ ile dosya ekleme menüsü
  const [atQuery, setAtQuery] = useState<string | null>(null); // null = kapalı
  const [atStartIndex, setAtStartIndex] = useState(-1);
  const [selectedIndex, setSelectedIndex] = useState(0);

  // Esc: çalışan ajanı her yerden durdur (menüler kendi Esc'lerini preventDefault ile yutar)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && running && !e.defaultPrevented) onStop();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [running, onStop]);

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = ev => onImageAttach(ev.target?.result as string);
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const atMatches = useMemo(() => {
    if (atQuery === null) return [];
    const q = atQuery.toLowerCase();
    return files.filter(f => !f.isDirectory && f.name.toLowerCase().includes(q)).slice(0, 8);
  }, [atQuery, files]);

  const closeAtMenu = () => {
    setAtQuery(null);
    setAtStartIndex(-1);
    setSelectedIndex(0);
  };

  const handleTextChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    onInputChange(val);
    const uptoCursor = val.slice(0, e.target.selectionStart ?? val.length);
    const atIdx = uptoCursor.lastIndexOf('@');
    const between = uptoCursor.slice(atIdx + 1);
    if (atIdx === -1 || /\s/.test(between)) { closeAtMenu(); return; }
    setAtQuery(between);
    setAtStartIndex(atIdx);
    setSelectedIndex(0);
  };

  const pickFile = (file: FileItem) => {
    if (atStartIndex === -1 || !currentPath) return;
    const fullPath = currentPath + '\\' + file.name;
    if (!contextFiles.includes(fullPath)) onToggleContextFile(fullPath);
    const cursor = textareaRef.current?.selectionStart ?? input.length;
    const before = input.slice(0, atStartIndex);
    onInputChange(before + input.slice(cursor));
    closeAtMenu();
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(before.length, before.length);
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (atQuery !== null && atMatches.length > 0) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setSelectedIndex(i => (i + 1) % atMatches.length); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setSelectedIndex(i => (i - 1 + atMatches.length) % atMatches.length); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pickFile(atMatches[selectedIndex]); return; }
      if (e.key === 'Escape') { e.preventDefault(); closeAtMenu(); return; }
    }
    if (e.key === 'Tab' && e.shiftKey) { e.preventDefault(); onCycleMode(); return; }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!running) onSend();
    }
  };

  const pct = usage && usage.contextTokens ? Math.round((usage.promptTokens / usage.contextTokens) * 100) : null;

  return (
    <div className="chat-input-container">
      <div className="chat-input-box">
        {attachedImage && (
          <div className="chat-attachment-preview">
            <img src={attachedImage} alt="Ek" />
            <button onClick={() => onImageAttach(null)}>✕</button>
          </div>
        )}

        {contextFiles.length > 0 && (
          <div className="message-attached">
            {contextFiles.map(f => (
              <span key={f} className="file-chip" title={f}>
                @{f.split(/[\\/]/).pop()} <button onClick={() => onToggleContextFile(f)}>✕</button>
              </span>
            ))}
          </div>
        )}

        {atQuery !== null && atMatches.length > 0 && (
          <div className="chat-mention-menu">
            {atMatches.map((f, i) => (
              <div
                key={f.name}
                className={`chat-mention-item ${i === selectedIndex ? 'chat-mention-item--active' : ''}`}
                onMouseDown={e => { e.preventDefault(); pickFile(f); }}
                onMouseEnter={() => setSelectedIndex(i)}
              >
                📄 {f.name}
              </div>
            ))}
          </div>
        )}

        <textarea
          ref={textareaRef}
          className="chat-textarea"
          value={input}
          onChange={handleTextChange}
          onKeyDown={handleKeyDown}
          placeholder={
            !isConnected ? 'Model bağlantısı bekleniyor… (Ayarlar\'dan sağlayıcıyı kontrol et)'
            : running ? 'Ajan çalışıyor… Esc ile durdur'
            : 'Ne yapalım? (@ dosya ekle · /compact · /clear)'
          }
        />
        <div className="chat-input-actions">
          <div className="chat-input-tools">
            <input type="file" accept="image/*" ref={fileInputRef} onChange={handleImageUpload} style={{ display: 'none' }} id="image-upload" />
            <label htmlFor="image-upload" className="chat-attach-btn" title="Resim ekle">📎</label>
            <select
              className={`mode-select mode-select--${mode}`}
              value={mode}
              onChange={e => onModeChange(e.target.value as PermissionMode)}
              title={`${MODES.find(m => m.value === mode)?.hint} (Shift+Tab ile değiştir)`}
            >
              {MODES.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
            </select>
            {pct !== null && (
              <span className={`context-usage ${pct >= 80 ? 'context-usage--high' : ''}`} title={`${usage!.promptTokens.toLocaleString()} / ${usage!.contextTokens.toLocaleString()} token`}>
                Bağlam %{pct}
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
