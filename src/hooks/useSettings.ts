import { useState, useEffect } from 'react';
import type { SagentSettings, ConnectionStatus } from '../types';
import { DEFAULT_SETTINGS } from '../types';
import { t } from '../i18n';

export function useSettings() {
  const [settings, setSettingsState] = useState<SagentSettings>(DEFAULT_SETTINGS);
  const [isConnected, setIsConnected] = useState(false);
  const [modelName, setModelName] = useState(t('Bağlanıyor...'));
  const [showSettings, setShowSettings] = useState(false);

  // Load initial settings
  useEffect(() => {
    (async () => {
      try {
        const s = await window.sagentAPI.getSettings();
        if (s) setSettingsState(prev => ({ ...prev, ...s }));
      } catch (e) {
        console.error('Settings load error:', e);
      }
    })();
  }, []);

  // Connection check polling
  useEffect(() => {
    const checkConn = async () => {
      try {
        const result: ConnectionStatus = await window.sagentAPI.checkConnection();
        setIsConnected(result.connected);
        setModelName(result.model || t('Model Bulunamadı'));
      } catch {
        setIsConnected(false);
        setModelName(t('Bağlantı Yok'));
      }
    };
    checkConn();
    const interval = setInterval(checkConn, 5000);
    return () => clearInterval(interval);
  }, []);

  const updateSetting = <K extends keyof SagentSettings>(key: K, value: SagentSettings[K]) => {
    setSettingsState(prev => ({ ...prev, [key]: value }));
    window.sagentAPI.setSetting(key, value);
  };

  return {
    settings,
    isConnected,
    modelName,
    showSettings,
    setShowSettings,
    updateSetting,
  };
}
