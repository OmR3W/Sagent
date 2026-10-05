import React, { useEffect, useState } from 'react';
import type { AcpAgentInfo, AcpAuthMethod, SagentSettings } from '../types';

const EXAMPLE = `{
  "Benim ajanım": { "command": "my-agent", "args": ["--acp"], "env": { "API_KEY": "..." } }
}`;

interface Props {
  settings: SagentSettings;
  onUpdate: <K extends keyof SagentSettings>(key: K, value: SagentSettings[K]) => void;
  /** Terminal girişi: komutu Sagent terminaline yazar (Enter'a kullanıcı basar). */
  onRunInTerminal: (command: string) => void;
}

/** Ayarlar → Ajanlar: sohbeti yürüten ajan (Sagent ya da ACP: Claude Code, Codex, Gemini CLI…), giriş ve özel ajanlar. */
export const AgentSettings: React.FC<Props> = ({ settings, onUpdate, onRunInTerminal }) => {
  const [agents, setAgents] = useState<AcpAgentInfo[] | null>(null);
  const [error, setError] = useState('');
  const [config, setConfig] = useState(settings.acpAgents ?? '');
  const [methods, setMethods] = useState<AcpAuthMethod[] | null>(null);
  const [busy, setBusy] = useState('');
  const [authMsg, setAuthMsg] = useState('');
  const id = settings.chatAgent ?? '';
  const sel = agents?.find(a => a.id === id);

  const load = async (force = false) => {
    if (force) setBusy('Kayıt defteri indiriliyor…');
    try {
      const r = await window.sagentAPI.acpAgents(force);
      setAgents(r.agents);
      setError(r.error ?? '');
    } finally { setBusy(''); }
  };
  useEffect(() => { load(); }, [settings.acpAgents]);
  useEffect(() => { setMethods(null); setAuthMsg(''); }, [id]);

  const showMethods = async () => {
    setBusy('Ajan başlatılıyor… (ilk seferde indirilir)');
    setAuthMsg('');
    try {
      const r = await window.sagentAPI.acpAuthMethods(id);
      if (r.error) setAuthMsg(r.error);
      else { setMethods(r.methods); if (!r.methods.length) setAuthMsg('Bu ajan giriş yöntemi bildirmiyor; kendi ayarlarını (ortam değişkeni, CLI girişi) kullanır.'); }
    } finally { setBusy(''); }
  };
  const auth = async (m: AcpAuthMethod) => {
    setBusy(m.terminal ? '' : 'Giriş yapılıyor… (tarayıcı açılabilir)');
    setAuthMsg('');
    try {
      const r = await window.sagentAPI.acpAuthenticate(id, m.id);
      if (r.error) setAuthMsg(r.error);
      else if (r.command) onRunInTerminal(r.command);
      else setAuthMsg('Giriş yapıldı.');
    } finally { setBusy(''); }
  };

  return (
    <>
      <div className="settings-group">
        <label>Sohbet ajanı</label>
        <select className="settings-input" value={id} onChange={e => onUpdate('chatAgent', e.target.value)}>
          <option value="">Sagent (seçili model)</option>
          {id && !sel && <option value={id}>{id}</option>}
          {agents?.map(a => <option key={a.id} value={a.id}>{a.name}{a.version ? ` ${a.version}` : ''}</option>)}
        </select>
        <span className="settings-hint">
          {sel?.description ?? 'Dış ajanlar (ACP) kendi modelleri, araçları ve MCP sunucularıyla çalışır; Sagent onay kartlarını, dosya değişikliklerini ve geri almayı yönetir.'}
        </span>
        {id && (
          <div className="permission-actions" style={{ marginTop: 8 }}>
            <button className="perm-btn" disabled={!!busy} onClick={showMethods}>Giriş yap…</button>
            {methods?.map(m => (
              <button key={m.id} className="perm-btn perm-btn--primary" disabled={!!busy} title={m.description} onClick={() => auth(m)}>
                {m.name}{m.terminal ? ' (terminal)' : ''}
              </button>
            ))}
          </div>
        )}
        {busy && <span className="settings-hint">{busy}</span>}
        {authMsg && <pre className="mcp-error">{authMsg}</pre>}
        <button className="perm-btn" style={{ marginTop: 8, alignSelf: 'flex-start' }} disabled={!!busy} onClick={() => load(true)}>Kayıt defterini yenile</button>
        {error && <span className="settings-hint mcp-error">{error}</span>}
      </div>

      <div className="settings-group">
        <label>Özel ajanlar</label>
        <textarea
          className="settings-input mcp-config"
          value={config}
          onChange={e => setConfig(e.target.value)}
          onBlur={() => { if (config !== (settings.acpAgents ?? '')) onUpdate('acpAgents', config); }}
          placeholder={EXAMPLE}
          spellCheck={false}
        />
        <span className="settings-hint">ACP konuşan herhangi bir komut (Zed agent_servers biçimi). Kayıt defterindeki ajanlar npx/uvx ile ya da ilk kullanımda indirilerek çalışır.</span>
      </div>
    </>
  );
};
