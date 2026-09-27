import React, { useEffect, useState } from 'react';

type Kind = 'allow' | 'ask' | 'deny';
type Scope = 'local' | 'project' | 'user';
interface RuleFile { scope: Scope; file: string; allow: string[]; ask: string[]; deny: string[]; error?: string }

const KINDS: [Kind, string][] = [['allow', 'İzin ver'], ['ask', 'Sor'], ['deny', 'Engelle']];
const SCOPES: Record<Scope, string> = { local: 'proje (yerel)', project: 'proje (paylaşılan)', user: 'kullanıcı' };

/** Ayarlar → İzin kuralları (Claude Code /permissions): .claude/settings*.json içindeki "permissions". */
export const PermissionSettings: React.FC<{ root: string | null }> = ({ root }) => {
  const [files, setFiles] = useState<RuleFile[]>([]);
  const [kind, setKind] = useState<Kind>('allow');
  const [scope, setScope] = useState<Scope>(root ? 'local' : 'user');
  const [text, setText] = useState('');
  const [error, setError] = useState('');

  useEffect(() => { window.sagentAPI.permissionsGet(root).then(setFiles); }, [root]);

  const edit = async (s: Scope, k: Kind, t: string, add: boolean) => {
    const r: { error?: string } = await window.sagentAPI.permissionsEdit(root, s, k, t, add);
    setError(r.error ?? '');
    if (r.error) return;
    if (add) setText('');
    setFiles(await window.sagentAPI.permissionsGet(root));
  };
  const rows = files.flatMap(f => f[kind].map(t => ({ f, t })));
  const add = () => text.trim() && edit(scope, kind, text, true);

  return (
    <>
      <div className="perm-tabs">
        {KINDS.map(([k, label]) => (
          <button key={k} className={`perm-tab ${k === kind ? 'perm-tab--on' : ''}`} onClick={() => setKind(k)}>
            {label} ({files.reduce((n, f) => n + f[k].length, 0)})
          </button>
        ))}
      </div>
      {rows.map(({ f, t }) => (
        <div key={`${f.scope}:${t}`} className="perm-rule">
          <code>{t}</code>
          <span className="mcp-scope" title={f.file}>{SCOPES[f.scope]}</span>
          <button className="terminal-action" title="Kaldır" onClick={() => edit(f.scope, kind, t, false)}>×</button>
        </div>
      ))}
      {!rows.length && <span className="settings-hint">Bu listede kural yok.</span>}
      {files.filter(f => f.error).map(f => <pre key={f.scope} className="mcp-error">{f.file}: {f.error}</pre>)}
      <div className="perm-add">
        <input
          className="settings-input"
          value={text}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') add(); }}
          placeholder="örn. Bash(npm run test:*)"
        />
        <select className="settings-input" value={scope} onChange={e => setScope(e.target.value as Scope)}>
          {(root ? ['local', 'project', 'user'] as const : ['user'] as const).map(s => <option key={s} value={s}>{SCOPES[s]}</option>)}
        </select>
        <button className="perm-btn perm-btn--primary" disabled={!text.trim()} onClick={add}>Ekle</button>
      </div>
      {error && <pre className="mcp-error">{error}</pre>}
      <span className="settings-hint">
        Biçim: Bash(npm run test:*), Read(./.env), Edit(/src/**), WebFetch(domain:github.com), mcp__sunucu. Öncelik: engelle &gt; sor &gt; izin ver. Proje (yerel) = .claude/settings.local.json (git'e girmez; "bir daha sorma" cevapları buraya yazılır),
        proje (paylaşılan) = .claude/settings.json, kullanıcı = ~/.claude/settings.json. Claude Code ile aynı dosyalar ve biçim.
      </span>
    </>
  );
};
