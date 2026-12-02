import React, { useEffect, useState } from 'react';
import type { ElicitField, McpElicit } from '../types';
import { t } from '../i18n';

const initial = (f: ElicitField) =>
  f.kind === 'boolean' ? f.default === true : f.kind === 'multi' ? (f.default ?? []) : f.default !== undefined ? String(f.default) : '';

/** MCP sunucusunun kullanıcıya sorusu (elicitation); birden fazlaysa sırayla. Doğrulama main'de yapılır. */
export const ElicitDialog: React.FC = () => {
  const [queue, setQueue] = useState<McpElicit[]>([]);

  useEffect(() => {
    const offs = [
      window.sagentAPI.on('mcp-elicit', (x: McpElicit) => setQueue(cur => [...cur, x])),
      window.sagentAPI.on('mcp-elicit-done', (id: string) => setQueue(cur => cur.filter(x => x.id !== id))),
    ];
    window.sagentAPI.mcpElicitPending().then((l: McpElicit[]) => setQueue(cur => [...l.filter(x => !cur.some(c => c.id === x.id)), ...cur]));
    return () => offs.forEach(off => off());
  }, []);

  return queue[0] ? <ElicitForm key={queue[0].id} q={queue[0]} /> : null;
};

const ElicitForm: React.FC<{ q: McpElicit }> = ({ q }) => {
  const [values, setValues] = useState<Record<string, unknown>>(() => Object.fromEntries(('fields' in q ? q.fields : []).map(f => [f.key, initial(f)])));
  const [error, setError] = useState('');
  const set = (k: string, v: unknown) => setValues(cur => ({ ...cur, [k]: v }));
  const reply = async (action: 'accept' | 'decline' | 'cancel') => {
    const r = await window.sagentAPI.mcpElicitReply(q.id, action, action === 'accept' ? values : undefined);
    if (r.error) setError(r.error);
  };

  const input = (f: ElicitField, first: boolean) => {
    const v = values[f.key];
    if (f.kind === 'boolean') return null;
    if (f.kind === 'select') {
      return (
        <select className="settings-input" autoFocus={first} value={String(v ?? '')} onChange={e => set(f.key, e.target.value)}>
          <option value="">—</option>
          {f.options!.map(o => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      );
    }
    if (f.kind === 'multi') {
      const list = (v as string[]) ?? [];
      return f.options!.map(o => (
        <label key={o.value} className="settings-checkbox-group">
          <input
            type="checkbox"
            checked={list.includes(o.value)}
            onChange={e => set(f.key, e.target.checked ? [...list, o.value] : list.filter(x => x !== o.value))}
          />
          {o.label}
        </label>
      ));
    }
    return (
      <input
        className="settings-input"
        autoFocus={first}
        type={f.format === 'date' ? 'date' : 'text'}
        inputMode={f.kind === 'text' ? undefined : 'decimal'}
        placeholder={f.format === 'date-time' ? t('2026-01-31T09:00:00+03:00') : undefined}
        value={String(v ?? '')}
        onChange={e => set(f.key, e.target.value)}
      />
    );
  };

  return (
    <div
      className="settings-overlay"
      onKeyDown={e => {
        if (e.key === 'Escape') {
          e.preventDefault();
          reply('cancel');
        }
      }}
    >
      <form
        className="settings-modal elicit-modal"
        noValidate
        onSubmit={e => {
          e.preventDefault();
          reply('accept');
        }}
      >
        <div className="settings-header">
          <h3>
            {q.server} {t('soruyor')}
          </h3>
        </div>
        <p className="elicit-message">{q.message}</p>
        {'url' in q ? (
          <code className="mcp-target">{q.url}</code>
        ) : (
          q.fields.map((f, i) => (
            <div key={f.key} className="settings-group">
              {f.kind === 'boolean' ? (
                <label className="settings-checkbox-group">
                  <input type="checkbox" autoFocus={i === 0} checked={values[f.key] === true} onChange={e => set(f.key, e.target.checked)} />
                  {f.title}
                </label>
              ) : (
                <label>
                  {f.title}
                  {f.required ? ' *' : ''}
                </label>
              )}
              {input(f, i === 0)}
              {f.description && <span className="settings-hint">{f.description}</span>}
            </div>
          ))
        )}
        {error && <span className="settings-hint mcp-error">{error}</span>}
        <div className="permission-actions">
          <button type="submit" className="perm-btn perm-btn--primary" autoFocus={'url' in q}>
            {'url' in q ? t('Adresi aç') : t('Gönder')}
          </button>
          <button type="button" className="perm-btn" onClick={() => reply('decline')}>
            {t('Reddet')}
          </button>
          <button type="button" className="perm-btn" onClick={() => reply('cancel')}>
            {t('Vazgeç')}
          </button>
        </div>
      </form>
    </div>
  );
};
