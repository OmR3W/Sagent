import React, { useRef } from 'react';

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
}

export const ChatInput: React.FC<ChatInputProps> = ({
  input, onInputChange, onSend, onStop, loading, isConnected,
  activeFile, contextFiles, attachedImage, onImageAttach
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (ev) => onImageAttach(ev.target?.result as string);
      reader.readAsDataURL(file);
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
        <textarea 
          className="chat-textarea"
          value={input}
          onChange={(e) => onInputChange(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); onSend(); } }}
          placeholder={isConnected ? (activeFile ? 'Odak: ' + activeFile.split('\\').pop() + ' - Dosya hakkında soru sor...' : "Herhangi bir şey sor...") : "API bağlantısı bekleniyor..."}
          disabled={loading || !isConnected}
        />
        <div className="chat-input-actions">
          <div className="chat-input-tools">
            <input type="file" accept="image/*" ref={fileInputRef} onChange={handleImageUpload} style={{ display: 'none' }} id="image-upload" />
            <label htmlFor="image-upload" className="chat-attach-btn" title="Resim Ekle">📎</label>
            <span className="chat-context-badge">
              {contextFiles.length > 0 ? `📝 Context: ${contextFiles.length} dosya` : '📌 Context Yok'}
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
