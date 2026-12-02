import React, { useEffect, useRef, useState } from 'react';
import type { PickedElement } from '../types';
import { t } from '../i18n';

interface BrowserPanelProps {
  visible: boolean;
  onClose: () => void;
  /** Tasarım modu: sayfada tıklanan öğe. */
  onPick: (el: PickedElement) => void;
}

/** Gömülü tarayıcı: ajan da main'den aynı <webview>'ı sürer (browser aracı). Gizliyken boyutu korunur ki ajan sayfayı okuyabilsin. */
export const BrowserPanel: React.FC<BrowserPanelProps> = ({ visible, onClose, onPick }) => {
  const view = useRef<any>(null); // Electron.WebviewTag
  const [url, setUrl] = useState('');
  const [picking, setPicking] = useState(false);

  useEffect(() => {
    const w = view.current;
    const sync = () => {
      const u = w.getURL();
      setUrl(u === 'about:blank' ? '' : u);
    };
    w.addEventListener('did-navigate', sync);
    w.addEventListener('did-navigate-in-page', sync);
    return () => {
      w.removeEventListener('did-navigate', sync);
      w.removeEventListener('did-navigate-in-page', sync);
    };
  }, []);

  const go = () => {
    const u = url.trim();
    if (/^([a-z]:[\\/]|\/|\\\\)/i.test(u))
      void window.sagentAPI.browserPreview(u); // diskteki dosya: canlı önizleme
    else if (u) view.current.loadURL(/^[a-z][\w+.-]*:\/\//i.test(u) ? u : `http://${u}`).catch(() => {}); // hata sayfası/konsolda görünür
  };

  const pick = async () => {
    if (picking) {
      window.sagentAPI.browserPickCancel();
      return;
    }
    setPicking(true);
    try {
      const el = await window.sagentAPI.browserPick();
      if (el) onPick(el);
    } finally {
      setPicking(false);
    }
  };

  return (
    <div className={`preview-canvas${visible ? '' : ' preview-canvas--hidden'}`}>
      <div className="preview-header">
        <div className="preview-url-bar">
          <button className="preview-close-btn" onClick={() => view.current.goBack()} title={t('Geri')}>
            ←
          </button>
          <button className="preview-close-btn" onClick={() => view.current.reload()} title={t('Yenile')}>
            ⟳
          </button>
          <input
            className="preview-input"
            value={url}
            onChange={e => setUrl(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') go();
            }}
            placeholder={t('URL ya da dosya yolu (örn: http://localhost:3000)')}
          />
          <button className="preview-close-btn" onClick={pick} title={t('Sayfada tıkladığın öğe sohbete eklenir (Esc iptal)')}>
            {picking ? t('Seçiliyor… (Esc)') : t('◎ Öğe seç')}
          </button>
        </div>
        <button onClick={onClose} className="preview-close-btn" title={t('Kapat')}>
          ✕
        </button>
      </div>
      <webview ref={view} src="about:blank" partition="persist:sagent-browser" className="preview-iframe" />
    </div>
  );
};
