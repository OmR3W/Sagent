import React, { useEffect, useRef, useState } from 'react';
import type { monaco } from '../monaco';
import { baseName, dirName } from '../paths';
import { replaceText, searchRegex, type SearchQuery } from '../text';
import { t } from '../i18n';

interface Match {
  line: number;
  col: number;
  len: number;
  preview: string;
  at: number;
}
interface Result {
  path: string;
  rel: string;
  matches: Match[];
}

interface Props {
  /** Çalışma alanı kökleri (ilki ana klasör). */
  roots: string[];
  /** Artınca arama kutusu odaklanır (Ctrl+Shift+F). */
  focusKey: number;
  onOpen: (path: string, at: monaco.IRange) => void;
  transform: (path: string, fn: (text: string) => string) => Promise<string | null>;
}

const Toggle: React.FC<{ on?: boolean; title: string; label: string; onClick: () => void }> = ({ on, title, label, onClick }) => (
  <button className={`search-toggle ${on ? 'search-toggle--on' : ''}`} title={title} aria-pressed={!!on} onClick={onClick}>
    {label}
  </button>
);

export const SearchPanel: React.FC<Props> = ({ roots, focusKey, onOpen, transform }) => {
  const [q, setQ] = useState<SearchQuery>({ pattern: '' });
  const [replacement, setReplacement] = useState('');
  const [filters, setFilters] = useState(false);
  const [res, setRes] = useState<{ results: Result[]; truncated?: boolean; error?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [closed, setClosed] = useState(new Set<string>());
  const [run, setRun] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const set = (patch: Partial<SearchQuery>) => setQ(x => ({ ...x, ...patch }));

  useEffect(() => {
    if (focusKey) {
      input.current?.focus();
      input.current?.select();
    }
  }, [focusKey]);

  useEffect(() => {
    if (!q.pattern) {
      setRes(null);
      setBusy(false);
      return;
    }
    let stale = false;
    const t = setTimeout(async () => {
      setBusy(true);
      const r = await window.sagentAPI.search(roots, q);
      if (stale || !r) return; // yenisi başladı
      setBusy(false);
      setRes(r);
      setClosed(new Set());
    }, 300);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [roots.join('|'), q, run]);

  const total = res?.results.reduce((n, r) => n + r.matches.length, 0) ?? 0;

  const replaceAll = async () => {
    const re = searchRegex(q);
    if (typeof re === 'string' || !res?.results.length) return;
    const files = res.results.length;
    if (
      !window.confirm(
        t('{0} dosyadaki {1}{2} eşleşme "{3}" ile değiştirilsin mi?', files, total, res.truncated ? '+' : '', replacement) +
          t('\nAçık sekmelerde Ctrl+Z ile geri alınabilir; diğer dosyalar doğrudan diske yazılır.'),
      )
    )
      return;
    setBusy(true);
    const errors: string[] = [];
    for (const r of res.results) {
      const e = await transform(r.path, text => replaceText(text, re, replacement, q.regex));
      if (e) errors.push(`${r.rel}: ${e}`);
    }
    setBusy(false);
    if (errors.length) window.alert(t('Değiştirilemeyen dosyalar:\n{0}', errors.join('\n')));
    setRun(n => n + 1);
  };

  return (
    <div className="search-panel">
      <div className="search-box">
        <input
          ref={input}
          className="search-input"
          placeholder={t('Ara')}
          value={q.pattern}
          onChange={e => set({ pattern: e.target.value })}
          onKeyDown={e => {
            if (e.key === 'Enter') setRun(n => n + 1);
          }}
          spellCheck={false}
        />
        <Toggle on={q.caseSensitive} title={t('Büyük/küçük harf duyarlı')} label={t('Aa')} onClick={() => set({ caseSensitive: !q.caseSensitive })} />
        <Toggle on={q.word} title={t('Tam kelime')} label={t('ab')} onClick={() => set({ word: !q.word })} />
        <Toggle on={q.regex} title={t('Düzenli ifade (regex)')} label=".*" onClick={() => set({ regex: !q.regex })} />
      </div>
      <div className="search-box">
        <input className="search-input" placeholder={t('Değiştir')} value={replacement} onChange={e => setReplacement(e.target.value)} spellCheck={false} />
        <button className="search-toggle" title={t('Tümünü değiştir')} disabled={!total || busy} onClick={replaceAll}>
          ⇄
        </button>
        <Toggle on={filters} title={t('Dahil / hariç tutulacak dosyalar')} label="⋯" onClick={() => setFilters(f => !f)} />
      </div>
      {filters && (
        <>
          <input
            className="search-input search-filter"
            placeholder={t('Dahil: *.ts, src')}
            value={q.include ?? ''}
            onChange={e => set({ include: e.target.value })}
          />
          <input
            className="search-input search-filter"
            placeholder={t('Hariç: dist, *.min.js')}
            value={q.exclude ?? ''}
            onChange={e => set({ exclude: e.target.value })}
          />
        </>
      )}

      <div className="search-summary">
        {busy ? (
          t('Aranıyor…')
        ) : res?.error ? (
          <span className="search-error">{res.error}</span>
        ) : res ? (
          total ? (
            t('{0}{1} sonuç · {2} dosya', total, res.truncated ? '+' : '', res.results.length)
          ) : (
            t('Sonuç yok.')
          )
        ) : (
          ''
        )}
      </div>

      <div className="search-results">
        {res?.results.map(r => (
          <div key={r.path}>
            <div
              className="search-file"
              title={r.rel}
              onClick={() =>
                setClosed(c => {
                  const n = new Set(c);
                  if (!n.delete(r.path)) n.add(r.path);
                  return n;
                })
              }
            >
              <span className="search-caret">{closed.has(r.path) ? '▸' : '▾'}</span>
              <span className="search-file-name">{baseName(r.rel)}</span>
              <span className="search-file-dir">{dirName(r.rel)}</span>
              <span className="search-count">{r.matches.length}</span>
            </div>
            {!closed.has(r.path) &&
              r.matches.map((m, i) => (
                <div
                  key={i}
                  className="search-match"
                  title={`${r.rel}:${m.line}`}
                  onClick={() => onOpen(r.path, { startLineNumber: m.line, startColumn: m.col, endLineNumber: m.line, endColumn: m.col + m.len })}
                >
                  {m.preview.slice(0, m.at)}
                  <mark className={replacement ? 'search-mark--del' : ''}>{m.preview.slice(m.at, m.at + m.len)}</mark>
                  {replacement && !q.regex && <mark className="search-mark--ins">{replacement}</mark>}
                  {m.preview.slice(m.at + m.len)}
                </div>
              ))}
          </div>
        ))}
      </div>
    </div>
  );
};
