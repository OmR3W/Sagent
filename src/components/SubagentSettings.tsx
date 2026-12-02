import React, { useEffect, useState } from 'react';
import { t } from '../i18n';

interface Subagent {
  name: string;
  description: string;
  tools?: string[];
  model?: string;
  scope?: 'project' | 'user' | 'plugin';
  file?: string;
}

const SCOPES = { project: t('Proje'), user: t('Kullanıcı'), plugin: 'Plugin' } as const;
const EMPTY = { name: '', description: '', tools: '', model: '', prompt: '' };

/** Ayarlar → Alt ajanlar (/agents): ana ajanın agent aracıyla görev verdiği uzmanlar; .claude/agents/*.md (Claude Code ile ortak). */
export const SubagentSettings: React.FC<{ root: string | null; onOpenFile: (path: string) => void }> = ({ root, onOpenFile }) => {
  const [list, setList] = useState<Subagent[]>([]);
  const [form, setForm] = useState<typeof EMPTY | null>(null);
  const [scope, setScope] = useState<'project' | 'user'>(root ? 'project' : 'user');
  const [error, setError] = useState('');

  const load = () => window.sagentAPI.subagents(root).then(setList);
  useEffect(() => {
    window.sagentAPI.subagents(root).then(setList);
  }, [root]);

  const create = async () => {
    const r = await window.sagentAPI.subagentCreate(root, scope, form);
    if (r.error) {
      setError(r.error);
      return;
    }
    setForm(null);
    setError('');
    load();
  };
  const remove = async (a: Subagent) => {
    if (!confirm(t('{0} alt ajanı çöp kutusuna taşınsın mı?', a.name))) return;
    const r = await window.sagentAPI.subagentDelete(root, a.file);
    setError(r.error ?? '');
    load();
  };
  const field = (k: keyof typeof EMPTY, placeholder: string) => (
    <input className="settings-input" placeholder={placeholder} value={form![k]} onChange={e => setForm({ ...form!, [k]: e.target.value })} />
  );

  return (
    <div className="settings-group">
      {list.map(a => (
        <div key={a.name} className="perm-rule subagent-row">
          <span title={a.description}>
            <b>{a.name}</b>
            {a.model ? ` · ${a.model}` : ''}
            {a.tools ? ` · ${a.tools.join(', ')}` : ''}
          </span>
          <span className="mcp-scope" title={a.file}>
            {a.scope ? SCOPES[a.scope] : t('Yerleşik')}
          </span>
          {a.file && (
            <button className="terminal-action" title={t('Düzenle')} onClick={() => onOpenFile(a.file!)}>
              ✎
            </button>
          )}
          {a.file && a.scope !== 'plugin' && (
            <button className="terminal-action" title={t('Sil')} onClick={() => remove(a)}>
              ×
            </button>
          )}
        </div>
      ))}
      {form ? (
        <>
          {field('name', t('ad (ör. code-reviewer)'))}
          {field('description', t('Ne zaman kullanılır (ana ajan buna bakarak seçer)'))}
          {field('tools', t('Araçlar (virgülle; boş = hepsi), ör. Read, Grep, Glob'))}
          {field('model', t('Model (boş = alt ajan modeli / ana model)'))}
          <textarea
            className="settings-input mcp-config"
            placeholder={t('Talimat: rolü, nasıl çalışacağı, raporun biçimi…')}
            value={form.prompt}
            onChange={e => setForm({ ...form, prompt: e.target.value })}
          />
          <div className="perm-add">
            <select className="settings-input" value={scope} onChange={e => setScope(e.target.value as 'project' | 'user')}>
              {root && <option value="project">{t('Proje (.claude/agents)')}</option>}
              <option value="user">{t('Kullanıcı (~/.claude/agents)')}</option>
            </select>
            <button className="perm-btn perm-btn--primary" disabled={!form.name.trim() || !form.description.trim()} onClick={create}>
              {t('Oluştur')}
            </button>
            <button
              className="perm-btn"
              onClick={() => {
                setForm(null);
                setError('');
              }}
            >
              {t('Vazgeç')}
            </button>
          </div>
        </>
      ) : (
        <button className="perm-btn" style={{ alignSelf: 'flex-start' }} onClick={() => setForm(EMPTY)}>
          {t('Yeni alt ajan…')}
        </button>
      )}
      {error && <pre className="mcp-error">{error}</pre>}
      <span className="settings-hint">
        {t('Ana ajan bunlara agent aracıyla görev verir; her biri boş bir konuşmayla, kendi talimatı ve araçlarıyla çalışıp yalnız raporunu döndürür.')}
      </span>
    </div>
  );
};
