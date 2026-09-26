import React, { useRef, useState, useMemo } from 'react';
import type { FileItem } from '../types';

interface ChatInputProps {
  input: string;
  onInputChange: (val: string) => void;
  onSend: () => void;
  onStop: () => void;
  loading: boolean;
  isConnected: boolean;
  activeFile: string | null;
  contextFiles: string[];
  attachedImage: string | null;
  onImageAttach: (img: string | null) => void;
  files?: FileItem[];
  currentPath?: string | null;
  onAddContextFile?: (path: string) => void;
}

export const ChatInput: React.FC<ChatInputProps> = ({
  input, onInputChange, onSend, onStop, loading, isConnected,
  activeFile, contextFiles, attachedImage, onImageAttach,
  files = [], currentPath = null, onAddContextFile
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // @ mention autocomplete state
  const [atQuery, setAtQuery] = useState<string | null>(null); // null = kapalı
  const [atStartIndex, setAtStartIndex] = useState<number>(-1);
  const [selectedIndex, setSelectedIndex] = useState(0);

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (ev) => onImageAttach(ev.target?.result as string);
      reader.readAsDataURL(file);
    }
  };

  const onlyFiles = useMemo(() => files.filter(f => !f.isDirectory), [files]);

  const atMatches = useMemo(() => {
    if (atQuery === null) return [];
    const q = atQuery.toLowerCase();
    return onlyFiles
      .filter(f => f.name.toLowerCase().includes(q))
      .slice(0, 8);
  }, [atQuery, onlyFiles]);

  const closeAtMenu = () => {
    setAtQuery(null);
    setAtStartIndex(-1);
    setSelectedIndex(0);
  };

  const handleTextChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    onInputChange(val);

    const cursor = e.target.selectionStart ?? val.length;
    // İmlecin hemen solundan geriye doğru, boşluğa/satır başına çarpana kadar "@sorgu" ara
    const uptoCursor = val.slice(0, cursor);
    const atIdx = uptoCursor.lastIndexOf('@');
    if (atIdx === -1) { closeAtMenu(); return; }

    const between = uptoCursor.slice(atIdx + 1);
    if (/\s/.test(between)) { closeAtMenu(); return; } // @ ile imleç arasında boşluk varsa artık mention değil

    setAtQuery(between);
    setAtStartIndex(atIdx);
    setSelectedIndex(0);
  };

  const pickFile = (file: FileItem) => {
    if (atStartIndex === -1 || !currentPath) return;
    const fullPath = currentPath + '\\' + file.name;
    onAddContextFile?.(fullPath);

    // "@sorgu" kısmını input'tan temizle
    const cursor = textareaRef.current?.selectionStart ?? input.length;
    const before = input.slice(0, atStartIndex);
    const after = input.slice(cursor);
    onInputChange(before + after);
    closeAtMenu();

    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      const pos = before.length;
      textareaRef.current?.setSelectionRange(pos, pos);
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (atQuery !== null && atMatches.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex(i => (i + 1) % atMatches.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex(i => (i - 1 + atMatches.length) % atMatches.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        pickFile(atMatches[selectedIndex]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        closeAtMenu();
        return;
      }
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      onSend();
    }
  };

  return (
    <div className="chat-input-container">
      <div className="chat-input-box">
        {attachedImage && (
          <div className="chat-attachment-preview">
            <img src={attachedImage} alt="Attachment" />
            <button onClick={() => onImageAttach(null)}>✕</button>
          </div>
        )}

        {atQuery !== null && atMatches.length > 0 && (
          <div className="chat-mention-menu">
            {atMatches.map((f, i) => (
              <div
                key={f.name}
                className={`chat-mention-item ${i === selectedIndex ? 'chat-mention-item--active' : ''}`}
                onMouseDown={(e) => { e.preventDefault(); pickFile(f); }}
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
          placeholder={isConnected ? (activeFile ? 'Odak: ' + activeFile.split('\\').pop() + ' - Dosya hakkında soru sor...' : "Herhangi bir şey sor... (dosya eklemek için @)") : "API bağlantısı bekleniyor..."}
          disabled={loading || !isConnected}
        />
        <div className="chat-input-actions">
          <div className="chat-input-tools">
            <input type="file" accept="image/*" ref={fileInputRef} onChange={handleImageUpload} style={{ display: 'none' }} id="image-upload" />
            <label htmlFor="image-upload" className="chat-attach-btn" title="Resim Ekle">📎</label>
            <span className="chat-context-badge">
              {contextFiles.length > 0 ? `📝 Context: ${contextFiles.length} dosya` : '📌 Context Yok (@ ile ekle)'}
            </span>
          </div>
          
          {loading ? (
            <button className="chat-stop-btn" onClick={onStop}>Durdur</button>
          ) : (
            <button 
              className="chat-send-btn" 
              onClick={onSend} 
              disabled={(!input.trim() && !attachedImage) || !isConnected}
            >
              Gönder
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
