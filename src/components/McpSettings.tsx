import React, { useEffect, useState } from 'react';
import type { McpServerStatus } from '../types';

const STATE: Record<McpServerStatus['state'], [string, string]> = {
  connected: ['●', 'bağlı'],
  failed: ['●', 'bağlanamadı'],
  pending: ['○', 'onay bekliyor'],
  'needs-auth': ['○', 'giriş gerekli'],
  disabled: ['○', 'kapalı'],
};

const EXAMPLE = `{
  "mcpServers": {
    "playwright": { "command": "npx", "args": ["-y", "@playwright/mcp@latest"] },
    "context7": { "type": "http", "url": "https://mcp.context7.com/mcp" }
  }
}`;

/** Ayarlar → MCP: sunucu durumları, proje sunucusu onayı ve kullanıcı yapılandırması (mcp.json). */
export const McpSettings: React.FC<{ root: string | null }> = ({ root }) => {
  const [servers, setServers] = useState<McpServerStatus[] | null>(null);
  const [config, setConfig] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loggingIn, setLoggingIn] = useState<string | null>(null);
  const [loginError, setLoginError] = useState<Record<string, string>>({});

  const run = async (p: Promise<McpServerStatus[]>) => {
    setBusy(true);
    try { setServers(await p); } finally { setBusy(false); }
  };

  useEffect(() => {
    window.sagentAPI.mcpGetConfig().then(setConfig);
    run(window.sagentAPI.mcpStatus(root));
  }, [root]);

  /** Tarayıcıda giriş: sonuç gelene (ya da İptal'e) kadar bekler. */
  const login = async (name: string) => {
    setLoggingIn(name);
    setLoginError(e => ({ ...e, [name]: '' }));
    try {
      const res = await window.sagentAPI.mcpLogin(root, name);
      setServers(res.servers);
      if (res.error) setLoginError(e => ({ ...e, [name]: res.error }));
    } finally { setLoggingIn(null); }
  };

  const save = async () => {
    const res = await window.sagentAPI.mcpSetConfig(config);
    setError(res.error ?? '');
    if (!res.error) run(window.sagentAPI.mcpStatus(root));
  };

  return (
    <>
      {servers === null ? <span className="settings-hint">Sunucular bağlanıyor…</span>
        : servers.length === 0 ? <span className="settings-hint">Henüz MCP sunucusu yok.</span>
        : servers.map(s => (
          <div key={`${s.scope}:${s.name}`} className="mcp-row">
            <div className="mcp-head">
              <span className={`tool-dot tool-dot--${s.state === 'connected' ? 'ok' : s.state === 'failed' ? 'error' : 'running'}`}>{STATE[s.state][0]}</span>
              <strong>{s.name}</strong>
              <span className="mcp-scope">{s.scope === 'project' ? 'proje' : 'kullanıcı'}</span>
              <span className="mcp-state">{STATE[s.state][1]}{s.state === 'connected' ? ` · ${s.tools.length} araç` : ''}</span>
              {s.approvalKey && (
                <button className="perm-btn perm-btn--primary" disabled={busy} onClick={() => run(window.sagentAPI.mcpApprove(root, s.approvalKey))}>Onayla</button>
              )}
              {s.state === 'needs-auth' && loggingIn !== s.name && (
                <button className="perm-btn perm-btn--primary" disabled={busy || !!loggingIn} onClick={() => login(s.name)}>Giriş yap</button>
              )}
              {loggingIn === s.name && (
                <button className="perm-btn" onClick={() => window.sagentAPI.mcpLoginCancel()}>İptal</button>
              )}
              {s.signedIn && (
                <button className="perm-btn" disabled={busy || !!loggingIn} onClick={() => run(window.sagentAPI.mcpLogout(root, s.name))}>Çıkış yap</button>
              )}
              {(s.state === 'connected' || s.state === 'failed' || s.state === 'needs-auth') && (
                <button className="perm-btn" disabled={busy} onClick={() => run(window.sagentAPI.mcpReconnect(root, s.name))}>Yeniden bağlan</button>
              )}
            </div>
            <code className="mcp-target">{s.target}</code>
            {loggingIn === s.name && <span className="settings-hint">Tarayıcıda girişi tamamla…</span>}
            {loginError[s.name] && <pre className="mcp-error">{loginError[s.name]}</pre>}
            {s.error && !loginError[s.name] && <pre className="mcp-error">{s.error}</pre>}
            {s.tools.length > 0 && (
              <details>
                <summary className="settings-hint">Araçlar</summary>
                <span className="settings-hint">{s.tools.join(', ')}</span>
              </details>
            )}
            {s.logs && (
              <details>
                <summary className="settings-hint">Günlük ({s.logs.length})</summary>
                <pre className="mcp-error mcp-log">{s.logs.join('\n')}</pre>
              </details>
            )}
          </div>
        ))}
      {servers?.some(s => s.approvalKey) && (
        <span className="settings-hint">
          Proje sunucuları (.mcp.json) bilgisayarında komut çalıştırır. Sadece güvendiğin projelerde onayla; yapılandırma değişirse yeniden onay istenir.
        </span>
      )}

      <div className="settings-group" style={{ marginTop: 16 }}>
        <label>Kullanıcı sunucuları (mcp.json)</label>
        <textarea
          className="settings-input mcp-config"
          value={config}
          onChange={e => setConfig(e.target.value)}
          placeholder={EXAMPLE}
          spellCheck={false}
        />
        {error && <span className="settings-hint mcp-error">{error}</span>}
        <span className="settings-hint">
          Claude Code / Cursor ile aynı biçim. Projeye özel sunucular proje kökündeki .mcp.json'a yazılır. Anahtarlar için {'${ORTAM_DEGISKENI}'} kullanılabilir.
          Kullanmadığın sunucuya "disabled": true ekle; her araç modelin context'inden yer yer.
        </span>
        <button className="perm-btn perm-btn--primary" style={{ marginTop: 8 }} disabled={busy} onClick={save}>Kaydet ve bağlan</button>
      </div>
    </>
  );
};
