import React, { useEffect, useMemo, useState } from 'react';
import type { PluginInfo, PluginOp, PluginsState } from '../types';
import { t } from '../i18n';

const LABELS: [keyof NonNullable<PluginInfo['summary']>, string][] = [
  ['skills', 'skill'],
  ['commands', t('komut')],
  ['agents', t('ajan')],
  ['hooks', 'hook'],
  ['mcp', 'MCP'],
  ['lsp', 'LSP'],
];
const summaryText = (s: PluginInfo['summary']) =>
  s
    ? LABELS.filter(([k]) => s[k])
        .map(([k, l]) => `${s[k]} ${l}`)
        .join(' · ') || t('boş')
    : t('okunamadı');
const SHOWN = 40;

/** Ayarlar → Plugin'ler: pazar yerleri, arama/kurulum, kurulu plugin'leri aç/kapat/kaldır. */
export const PluginSettings: React.FC<{ root: string | null }> = ({ root }) => {
  const [state, setState] = useState<PluginsState | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [source, setSource] = useState('');
  const [query, setQuery] = useState('');

  const load = () => window.sagentAPI.pluginsState(root).then(setState);
  useEffect(() => {
    window.sagentAPI.pluginsState(root).then(setState);
  }, [root]);

  const run = async (op: PluginOp, arg: string, label: string) => {
    setBusy(label);
    setError('');
    try {
      const res = await window.sagentAPI.pluginOp(root, op, arg);
      if (res.error) setError(res.error);
      else if (op === 'add-marketplace') setSource('');
      await load();
    } finally {
      setBusy('');
    }
  };

  const available = useMemo(() => {
    const q = query.trim().toLocaleLowerCase('tr');
    return (state?.marketplaces ?? [])
      .flatMap(m => m.plugins.filter(p => !p.installed).map(p => ({ ...p, id: `${p.name}@${m.name}` })))
      .filter(p => !q || `${p.name} ${p.description} ${p.category ?? ''}`.toLocaleLowerCase('tr').includes(q));
  }, [state, query]);

  if (!state) return <span className="settings-hint">{t("Plugin'ler okunuyor…")}</span>;
  return (
    <>
      {busy && <span className="settings-hint">{busy}</span>}
      {error && <pre className="mcp-error">{error}</pre>}

      {state.installed.length === 0 ? (
        <span className="settings-hint">{t('Kurulu plugin yok.')}</span>
      ) : (
        state.installed.map(p => (
          <div key={p.id} className="mcp-row plugin-installed">
            <div className="mcp-head">
              <input
                type="checkbox"
                checked={p.enabled}
                disabled={!!busy}
                title={p.enabled ? t('Kapat') : t('Aç')}
                onChange={() => run(p.enabled ? 'disable' : 'enable', p.id, p.enabled ? t('Kapatılıyor…') : t('Açılıyor…'))}
              />
              <strong>{p.name}</strong>
              <span className="mcp-scope">{p.marketplace}</span>
              <span className="mcp-state">
                {p.version} · {summaryText(p.summary)}
              </span>
              <button className="perm-btn" disabled={!!busy} onClick={() => run('install', p.id, t('{0} güncelleniyor…', p.name))}>
                {t('Güncelle')}
              </button>
              <button className="perm-btn" disabled={!!busy} onClick={() => run('uninstall', p.id, t('{0} kaldırılıyor…', p.name))}>
                {t('Kaldır')}
              </button>
            </div>
            {p.description && <span className="settings-hint">{p.description}</span>}
          </div>
        ))
      )}

      <div className="settings-group" style={{ marginTop: 16 }}>
        <label>{t('Plugin bul')}</label>
        <input className="settings-input plugin-search" value={query} onChange={e => setQuery(e.target.value)} placeholder={t('ad, açıklama ya da kategori')} />
        {available.slice(0, SHOWN).map(p => (
          <div key={p.id} className="mcp-row plugin-available">
            <div className="mcp-head">
              <strong>{p.name}</strong>
              <span className="mcp-scope">{p.id.slice(p.name.length + 1)}</span>
              {p.category && <span className="mcp-state">{p.category}</span>}
              <button className="perm-btn perm-btn--primary" disabled={!!busy} onClick={() => run('install', p.id, t('{0} kuruluyor…', p.name))}>
                {t('Kur')}
              </button>
            </div>
            {p.description && <span className="settings-hint">{p.description}</span>}
          </div>
        ))}
        <span className="settings-hint">
          {available.length > SHOWN
            ? t('{0} plugin daha var; aramayı daralt. ', available.length - SHOWN)
            : available.length
              ? ''
              : state.marketplaces.length
                ? t('Eşleşen plugin yok. ')
                : t('Önce bir pazar yeri ekle. ')}
          {t("Plugin'ler bilgisayarında komut çalıştırabilir (hook, MCP); sadece güvendiğin kaynaklardan kur.")}
        </span>
      </div>

      <div className="settings-group">
        <label>{t('Pazar yerleri')}</label>
        {state.marketplaces.map(m => (
          <div key={m.name} className="mcp-row plugin-market">
            <div className="mcp-head">
              <strong>{m.name}</strong>
              <span className="mcp-state">{m.error ?? t('{0} plugin', m.plugins.length)}</span>
              <button className="perm-btn" disabled={!!busy} onClick={() => run('update-marketplace', m.name, t('{0} güncelleniyor…', m.name))}>
                {t('Güncelle')}
              </button>
              <button className="perm-btn" disabled={!!busy} onClick={() => run('remove-marketplace', m.name, t('{0} kaldırılıyor…', m.name))}>
                {t('Kaldır')}
              </button>
            </div>
            {m.source && <code className="mcp-target">{m.source}</code>}
          </div>
        ))}
        <div className="mcp-head">
          <input
            className="settings-input plugin-source"
            value={source}
            onChange={e => setSource(e.target.value)}
            placeholder={t('sahip/depo, git adresi ya da klasör')}
            onKeyDown={e => {
              if (e.key === 'Enter' && source.trim() && !busy) run('add-marketplace', source, t('Pazar yeri ekleniyor…'));
            }}
          />
          <button
            className="perm-btn perm-btn--primary"
            disabled={!!busy || !source.trim()}
            onClick={() => run('add-marketplace', source, t('Pazar yeri ekleniyor…'))}
          >
            {t('Ekle')}
          </button>
        </div>
        <span className="settings-hint">
          {t(
            "Claude Code ile aynı depo (~/.claude/plugins): birinde kurduğun, açıp kapattığın plugin diğerinde de geçerli. Resmi pazar: anthropics/claude-plugins-official. Plugin'in komut ve skill'leri /plugin:ad olarak gelir.",
          )}
        </span>
      </div>
    </>
  );
};
