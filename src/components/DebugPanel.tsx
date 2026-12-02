import React, { useEffect, useRef, useState } from 'react';
import type { DebugVar } from '../types';
import type { Debug } from '../hooks/useDebug';
import { baseName, dirName, relPath } from '../paths';
import { t } from '../i18n';

/** Açılabilen değişken satırı: çocukları ilk açılışta inspector'dan istenir. */
const VarNode: React.FC<{ v: DebugVar; depth: number; open?: boolean }> = ({ v, depth, open: initial = false }) => {
  const [open, setOpen] = useState(initial);
  const [kids, setKids] = useState<DebugVar[] | null>(null);
  useEffect(() => {
    if (open && !kids && v.ref) window.sagentAPI.debugVariables(v.ref).then(setKids);
  }, [open, kids, v.ref]);
  return (
    <>
      <div className="debug-var" style={{ paddingLeft: 8 + depth * 12 }} onClick={() => v.ref && setOpen(o => !o)} title={v.value}>
        <span className="debug-twisty">{v.ref ? (open ? '▾' : '▸') : ''}</span>
        {v.name && <span className={depth || v.value ? 'debug-name' : 'debug-scope'}>{v.name}</span>}
        {v.name && v.value && ': '}
        <span className="debug-value">{v.value}</span>
      </div>
      {open && kids?.map((k, i) => <VarNode key={i} v={k} depth={depth + 1} />)}
      {open && kids?.length === 0 && (
        <div className="debug-var debug-empty" style={{ paddingLeft: 20 + depth * 12 }}>
          {t('boş')}
        </div>
      )}
    </>
  );
};

interface Props {
  debug: Debug;
  root: string | null;
  activeFile: string | null;
  /** Terminal / Sorunlar / Hata ayıklama seçici. */
  switcher: React.ReactNode;
  onOpen: (file: string, line: number) => void;
  onHide: () => void;
}

export const DebugPanel: React.FC<Props> = ({ debug: d, root, activeFile, switcher, onOpen, onHide }) => {
  const [expr, setExpr] = useState('');
  const out = useRef<HTMLDivElement>(null);
  useEffect(() => {
    out.current?.scrollTo(0, out.current.scrollHeight);
  }, [d.output]);
  const idle = d.status === 'idle',
    paused = d.status === 'paused';
  const internal = d.frames.filter(f => !f.file).length;
  const bps = Object.entries(d.breakpoints).flatMap(([f, lines]) => lines.map(l => [f, l] as const));
  const btn = (label: string, title: string, onClick: () => void, disabled = false) => (
    <button className="terminal-action debug-btn" onClick={onClick} title={title} disabled={disabled}>
      {label}
    </button>
  );

  return (
    <div className="terminal-panel" style={{ display: 'flex' }}>
      <div className="terminal-tabs">
        {switcher}
        <select
          className="debug-config"
          value={d.config?.name ?? ''}
          onChange={e => d.setConfigName(e.target.value)}
          disabled={!idle}
          title={t('Başlatma yapılandırması (.vscode/launch.json)')}
        >
          {d.configs.map(c => (
            <option key={c.name} value={c.name}>
              {c.name}
            </option>
          ))}
        </select>
        {idle ? (
          btn('▶', t('Başlat (F5)'), () => d.start(activeFile), !root)
        ) : (
          <>
            {btn('▶', t('Devam (F5)'), () => d.command('continue'), !paused)}
            {btn('⏸', t('Duraklat (F6)'), () => d.command('pause'), paused)}
            {btn('⤼', t('Üzerinden adım (F10)'), () => d.command('stepOver'), !paused)}
            {btn('⤓', t('İçine adım (F11)'), () => d.command('stepInto'), !paused)}
            {btn('⤒', t('Dışına adım (Shift+F11)'), () => d.command('stepOut'), !paused)}
            {btn('↻', t('Yeniden başlat (Ctrl+Shift+F5)'), () => d.start(activeFile))}
            {btn('■', t('Durdur (Shift+F5)'), () => d.command('stop'))}
          </>
        )}
        <span className="terminal-spacer" />
        <button className="terminal-action" onClick={d.clearOutput} title={t('Konsolu temizle')}>
          ⌫
        </button>
        <button className="terminal-action" onClick={onHide} title={t('Paneli gizle (Ctrl+Shift+D)')} aria-label={t('Paneli gizle')}>
          ✕
        </button>
      </div>
      <div className="debug-body">
        <div className="debug-side">
          <div className="debug-head">
            {t('Çağrı yığını')}
            {paused && <span className="debug-reason"> · {d.reason}</span>}
          </div>
          {d.frames.map(
            (f, i) =>
              f.file && (
                <div
                  key={f.id}
                  className={`debug-row ${i === d.frame ? 'debug-row--on' : ''}`}
                  onClick={() => {
                    d.setFrame(i);
                    onOpen(f.file!, f.line);
                  }}
                >
                  <span className="debug-fn">{f.name}</span>
                  <span className="debug-loc">
                    {baseName(f.file)}:{f.line}
                  </span>
                </div>
              ),
          )}
          {internal > 0 && (
            <div className="debug-empty">
              +{internal} {t('iç çerçeve')}
            </div>
          )}
          {!paused && <div className="debug-empty">{idle ? t('Oturum yok.') : t('Çalışıyor…')}</div>}
          <div className="debug-head">{t('Değişkenler')}</div>
          {d.frames[d.frame]?.scopes.map((s, i) => (
            <VarNode key={`${d.pauses}-${d.frame}-${i}`} v={s} depth={0} open={i === 0} />
          ))}
          <div className="debug-head">{t('Kesme noktaları')}</div>
          {bps.map(([f, l]) => (
            <div key={`${f}:${l}`} className="debug-row" onClick={() => onOpen(f, l)} title={f}>
              <span className="debug-dot" />
              <span className="debug-fn">
                {baseName(f)}:{l}
              </span>
              <span className="debug-loc">{dirName(relPath(root, f))}</span>
              <button
                className="terminal-action"
                onClick={e => {
                  e.stopPropagation();
                  d.toggle(f, l);
                }}
                title={t('Kaldır')}
              >
                ×
              </button>
            </div>
          ))}
          {!bps.length && <div className="debug-empty">{t('Satır numarasının soluna tıkla ya da F9.')}</div>}
        </div>
        <div className="debug-console">
          <div className="debug-output" ref={out}>
            {d.output.map((o, i) =>
              o.kind === 'out' ? (
                <span key={i} className={`debug-out--${o.category}`}>
                  {o.text}
                </span>
              ) : (
                <div key={i} className="debug-eval">
                  <div className="debug-expr">› {o.expr}</div>
                  {'error' in o.result ? <div className="debug-out--stderr">{o.result.error}</div> : <VarNode v={{ ...o.result, name: '' }} depth={0} />}
                </div>
              ),
            )}
          </div>
          <input
            className="debug-input"
            placeholder={
              idle ? t('Oturum başlayınca ifade değerlendirilebilir') : paused ? t('Seçili çerçevede değerlendir (Enter)') : t('İfade değerlendir (Enter)')
            }
            value={expr}
            disabled={idle}
            onChange={e => setExpr(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && expr.trim()) {
                void d.evaluate(expr);
                setExpr('');
              }
            }}
          />
        </div>
      </div>
    </div>
  );
};
