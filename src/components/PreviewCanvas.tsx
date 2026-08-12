import React, { useState } from 'react';

interface PreviewCanvasProps {
  onClose: () => void;
}

export const PreviewCanvas: React.FC<PreviewCanvasProps> = ({ onClose }) => {
  const [url, setUrl] = useState('http://localhost:5173');

  return (
    <div className="preview-canvas">
      <div className="preview-header">
        <div className="preview-url-bar">
          <span className="preview-title">🔴 Canvas</span>
          <input 
            className="preview-input"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="URL girin (örn: http://localhost:3000)"
          />
        </div>
        <button onClick={onClose} className="preview-close-btn">✕</button>
      </div>
      <iframe 
        src={url}
        className="preview-iframe"
        title="Preview Canvas"
      />
    </div>
  );
};
