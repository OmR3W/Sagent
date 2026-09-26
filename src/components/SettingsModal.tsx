import React, { useState, useEffect } from 'react';
import type { SagentSettings } from '../types';

interface SettingsModalProps {
  settings: SagentSettings;
  onUpdate: <K extends keyof SagentSettings>(key: K, value: SagentSettings[K]) => void;
  onClose: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({ settings, onUpdate, onClose }) => {
  const [localModels, setLocalModels] = useState<{ id: string }[]>([]);

  useEffect(() => {
    if (settings.apiProvider === 'local' || settings.apiProvider === 'ollama') {
      window.sagentAPI.getLocalModels().then((m: any) => {
        if (m) setLocalModels(m);
      }).catch(console.error);
    }
  }, [settings.apiProvider]);

  return (
    <div className="settings-overlay">
      <div className="settings-modal">
        <div className="settings-header">
          <h3>API Ayarları</h3>
          <button onClick={onClose} className="settings-close-btn">✕</button>
        </div>
        
        <div className="settings-group">
          <label>Sağlayıcı (Provider)</label>
          <select 
            className="settings-input"
            value={settings.apiProvider} 
            onChange={(e) => onUpdate('apiProvider', e.target.value as any)}
          >
            <option value="local">Yerel LM Studio (localhost:1234)</option>
            <option value="ollama">Ollama (localhost:11434)</option>
            <option value="openai">OpenAI (ChatGPT)</option>
            <option value="gemini">Google Gemini</option>
            <option value="anthropic">Anthropic (Claude)</option>
            <option value="custom_openai">Özel (OpenAI Uyumlu - Örn: Groq, DeepSeek)</option>
          </select>
        </div>

        {(settings.apiProvider === 'local' || settings.apiProvider === 'ollama') && (
          <div className="settings-group">
            <label>Yerel Port (Varsayılan: {settings.apiProvider === 'ollama' ? '11434' : '1234'})</label>
            <input 
              type="number"
              className="settings-input"
              value={settings.localPort || (settings.apiProvider === 'ollama' ? 11434 : 1234)} 
              onChange={(e) => onUpdate('localPort', parseInt(e.target.value))}
            />
          </div>
        )}

        {settings.apiProvider === 'custom_openai' && (
          <div className="settings-group">
            <label>API Base URL</label>
            <input 
              type="text"
              className="settings-input"
              value={settings.apiBaseUrl} 
              onChange={(e) => onUpdate('apiBaseUrl', e.target.value)}
              placeholder="https://api.groq.com/openai/v1/chat/completions"
            />
          </div>
        )}

        {settings.apiProvider !== 'local' && settings.apiProvider !== 'ollama' && (
          <div className="settings-group">
            <label>API Key</label>
            <input 
              type="password"
              className="settings-input"
              value={settings.apiKey} 
              onChange={(e) => onUpdate('apiKey', e.target.value)}
              placeholder="sk-..."
            />
          </div>
        )}

        <div className="settings-group">
          <label>Model</label>
          <input 
            list="modelList"
            className="settings-input"
            value={settings.apiModel} 
            onChange={(e) => onUpdate('apiModel', e.target.value)}
            placeholder="Model adı yazın veya listeden seçin..."
          />
          <datalist id="modelList">
            {localModels.map(m => <option key={m.id} value={m.id} />)}
            {settings.apiProvider === 'openai' && (
              <><option value="gpt-4o" /><option value="gpt-4o-mini" /></>
            )}
            {settings.apiProvider === 'gemini' && (
              <><option value="gemini-2.5-flash" /><option value="gemini-1.5-pro-latest" /></>
            )}
            {settings.apiProvider === 'anthropic' && (
              <><option value="claude-3-5-sonnet-20241022" /><option value="claude-3-haiku-20240307" /></>
            )}
          </datalist>
        </div>

        <div className="settings-group">
          <label>Temperature (Yaratıcılık - Önerilen: 0.3)</label>
          <input 
            type="range"
            min="0" max="1" step="0.1"
            className="settings-slider"
            value={settings.temperature ?? 0.3} 
            onChange={(e) => onUpdate('temperature', parseFloat(e.target.value))}
          />
          <span className="settings-slider-val">{settings.temperature ?? 0.3}</span>
        </div>

        <div className="settings-checkbox-group">
          <label>
            <input 
              type="checkbox" 
              checked={settings.notificationsEnabled} 
              onChange={(e) => onUpdate('notificationsEnabled', e.target.checked)} 
            />
            İşlem bittiğinde bildirim gönder
          </label>
        </div>

        <div className="settings-checkbox-group">
          <label>
            <input 
              type="checkbox" 
              checked={settings.autoDevServer ?? true} 
              onChange={(e) => onUpdate('autoDevServer', e.target.checked)} 
            />
            Projelerde otomatik "npm run dev" başlatmayı dene
          </label>
        </div>

        <div className="settings-checkbox-group">
          <label>
            <input 
              type="checkbox" 
              checked={settings.autoGitCommit ?? false} 
              onChange={(e) => onUpdate('autoGitCommit', e.target.checked)} 
            />
            Her dosya değişikliğinden sonra otomatik git commit at
          </label>
        </div>

        {settings.apiProvider !== 'anthropic' && (
          <div className="settings-checkbox-group">
            <label>
              <input
                type="checkbox"
                checked={settings.useNativeTools ?? false}
                onChange={(e) => onUpdate('useNativeTools', e.target.checked)}
              />
              Native Function-Calling kullan (XML yerine) — {settings.apiProvider === 'local' ? 'LM Studio' : 'bu sağlayıcı'} destekliyor
            </label>
          </div>
        )}

        <div className="settings-group">
          <label>Reasoning (Düşünce Süreci)</label>
          <select
            className="settings-input"
            value={settings.reasoningMode ?? 'low'}
            onChange={(e) => onUpdate('reasoningMode', e.target.value as any)}
          >
            <option value="off">Kapalı — direkt cevap (daha hızlı, ama bazı görevlerde daha zayıf)</option>
            <option value="low">Düşük (varsayılan)</option>
            <option value="medium">Orta</option>
            <option value="high">Yüksek — daha yavaş, daha derin düşünür</option>
          </select>
          <span className="settings-hint">
            Not: Bu, modele bir rica — garantili bir API kontrolü değil. Bazı modeller/sürümler
            görmezden gelebilir.
          </span>
        </div>

        <div className="settings-footer">
          <button onClick={onClose} className="settings-save-btn">Kapat</button>
        </div>
      </div>
    </div>
  );
};
