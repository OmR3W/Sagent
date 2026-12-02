import React, { useEffect, useState } from 'react';
import type { TestFile, TestItem, TestResult } from '../types';
import { baseName, dirName, pathKey, samePath } from '../paths';
import { t } from '../i18n';

interface Props {
  /** Çalışma alanının kökleri (ilki ana klasör). */
  roots: string[];
  /** Sekme görünürken keşif yapılır ve dosya değişikliklerinde tazelenir. */
  visible: boolean;
  onOpen: (path: string, line: number) => void;
  /** vitest/jest: sonuç okunmaz, komut terminalde çalışır (npx --no: projede kurulu değilse indirmez). */
  runInTerminal: (cmd: string) => void;
}

type Status = TestResult['status'] | 'run';
const keyOf = (file: string, path: string[]) => [pathKey(file), ...path].join('\0');
const ICON: Record<Status, string> = { pass: '✓', fail: '✕', skip: '○', run: '◌' };
const LABEL: Record<Status, string> = { pass: t('geçti'), fail: t('kaldı'), skip: t('atlandı'), run: t('çalışıyor') };
/** -t için düzenli ifade; tırnak yerine "." (kabuktan bağımsız tek tırnakla verilir). */
const pattern = (path: string[]) =>
  `'^${path
    .join(' ')
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/'/g, '.')}'`;

export const TestPanel: React.FC<Props> = ({ roots, visible, onOpen, runInTerminal }) => {
  const [files, setFiles] = useState<TestFile[] | null>(null);
  const [results, setResults] = useState<Map<string, TestResult>>(new Map());
  /** Çalışan kapsam: dosya + ad öneki. */
  const [running, setRunning] = useState<{ file: string; scope: string[] }[]>([]);
  const [error, setError] = useState('');
  const [output, setOutput] = useState('');
  const [showOutput, setShowOutput] = useState(false);
  const [closed, setClosed] = useState(new Set<string>());
  const [scan, setScan] = useState(0);
  const rootsKey = roots.join('\n');

  useEffect(() => {
    if (!visible || !roots.length) return;
    let live = true;
    Promise.all(roots.map(r => window.sagentAPI.discoverTests(r) as Promise<TestFile[]>)).then(fs => {
      if (live) setFiles(fs.flat());
    });
    return () => {
      live = false;
    };
  }, [rootsKey, visible, scan]);
  // Dosyalar değişince yeniden tara (yazmayı bitirince)
  useEffect(() => {
    if (!visible) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const off = window.sagentAPI.on('fs-changed', () => {
      clearTimeout(t);
      t = setTimeout(() => setScan(n => n + 1), 800);
    });
    return () => {
      clearTimeout(t);
      off();
    };
  }, [visible]);

  const statusOf = (file: string, path: string[], item?: TestItem): Status | undefined => {
    if (running.some(r => samePath(r.file, file) && r.scope.every((s, i) => path[i] === s))) return 'run';
    if (!item?.children) return results.get(keyOf(file, path))?.status;
    const kids = item.children.map(c => statusOf(file, [...path, c.name], c));
    return kids.includes('run')
      ? 'run'
      : kids.includes('fail')
        ? 'fail'
        : kids.length && kids.every(k => k === 'skip')
          ? 'skip'
          : kids.some(k => !k)
            ? undefined
            : kids.includes('pass')
              ? 'pass'
              : undefined;
  };

  const run = async (targets: TestFile[], scope: string[] = []) => {
    if (running.length) return;
    setError('');
    const term = targets.filter(f => f.runner === 'vitest' || f.runner === 'jest');
    for (const cwd of new Set(term.map(f => f.cwd))) {
      const fs = term.filter(f => f.cwd === cwd),
        runner = fs[0].runner;
      const rels = fs.map(f => `'${f.path.slice(cwd.length + 1).replace(/\\/g, '/')}'`).join(' ');
      runInTerminal(`cd '${cwd}'; npx --no ${runner === 'vitest' ? 'vitest run' : 'jest'} ${rels}${scope.length ? ` -t ${pattern(scope)}` : ''}`);
    }
    const groups = new Map<string, TestFile[]>();
    for (const f of targets)
      if (f.runner === 'node' || f.runner === 'pytest') groups.set(`${f.root}\0${f.runner}`, [...(groups.get(`${f.root}\0${f.runner}`) ?? []), f]);
    if (!groups.size) return;
    const all = [...groups.values()].flat();
    setRunning(all.map(f => ({ file: f.path, scope })));
    setResults(m => {
      // kapsamdaki eski sonuçlar silinir: koşuda görünmeyen test durumsuz kalır
      const n = new Map(m);
      for (const [k, r] of m) if (all.some(f => samePath(f.path, r.file)) && scope.every((s, i) => r.path[i] === s)) n.delete(k);
      return n;
    });
    const out: string[] = [],
      errs: string[] = [];
    for (const fs of groups.values()) {
      const r: { results: TestResult[]; output: string; error?: string } = await window.sagentAPI.runTests({
        root: fs[0].root,
        runner: fs[0].runner,
        files: fs.map(f => f.path),
        scope,
      });
      out.push(r.output);
      if (r.error) errs.push(r.error);
      setResults(m => {
        const n = new Map(m);
        for (const x of r.results) n.set(keyOf(x.file, x.path), x);
        return n;
      });
    }
    setOutput(out.join('\n'));
    setError(errs.join(' · '));
    setRunning([]);
  };

  const toggle = (k: string) =>
    setClosed(c => {
      const n = new Set(c);
      if (!n.delete(k)) n.add(k);
      return n;
    });
  const icon = (s?: Status) => (
    <span className={`test-st test-st--${s ?? 'none'}`} title={s ? LABEL[s] : t('çalıştırılmadı')}>
      {s ? ICON[s] : '·'}
    </span>
  );
  const play = (label: string, act: () => void) => (
    <button
      className="test-run"
      title={label}
      aria-label={label}
      disabled={!!running.length}
      onClick={e => {
        e.stopPropagation();
        act();
      }}
    >
      ▶
    </button>
  );

  const node = (f: TestFile, item: TestItem, path: string[], depth: number): React.ReactNode => {
    const p = [...path, item.name],
      k = keyOf(f.path, p),
      s = statusOf(f.path, p, item),
      res = item.children ? undefined : results.get(k);
    return (
      <div key={k}>
        <div className="test-row" style={{ paddingLeft: 8 + depth * 12 }} onClick={() => onOpen(f.path, item.line)} title={`${f.rel}:${item.line}`}>
          {item.children ? (
            <span
              className="search-caret"
              onClick={e => {
                e.stopPropagation();
                toggle(k);
              }}
            >
              {closed.has(k) ? '▸' : '▾'}
            </span>
          ) : (
            <span className="search-caret" />
          )}
          {icon(s)}
          <span className="test-name">{item.name}</span>
          {res && res.ms > 0 && (
            <span className="test-ms">
              {res.ms} {t('ms')}
            </span>
          )}
          {play(t('{0} çalıştır', item.name), () => run([f], p))}
        </div>
        {res?.status === 'fail' && res.message && (
          <pre className="test-msg" style={{ marginLeft: 30 + depth * 12 }}>
            {res.message}
          </pre>
        )}
        {item.children && !closed.has(k) && item.children.map(c => node(f, c, p, depth + 1))}
      </div>
    );
  };

  const counts = { pass: 0, fail: 0, skip: 0 };
  for (const r of results.values()) counts[r.status]++;
  const multi = roots.length > 1;

  return (
    <div className="search-panel test-panel">
      <div className="test-bar">
        <span className="search-summary">
          {files === null ? t('Taranıyor…') : t('{0} test dosyası', files.length)}
          {counts.pass + counts.fail + counts.skip > 0 && (
            <>
              {' '}
              ·{' '}
              <span className="test-st--pass">
                {counts.pass} {t('geçti')}
              </span>
              {counts.fail > 0 && (
                <>
                  {' '}
                  ·{' '}
                  <span className="test-st--fail">
                    {counts.fail} {t('kaldı')}
                  </span>
                </>
              )}
              {counts.skip > 0 && t(' · {0} atlandı', counts.skip)}
            </>
          )}
        </span>
        {running.length ? (
          <button className="ib" title={t('Durdur')} aria-label={t('Testleri durdur')} onClick={() => window.sagentAPI.stopTests()}>
            ■
          </button>
        ) : (
          <button
            className="ib"
            title={t('Tümünü çalıştır')}
            aria-label={t('Tüm testleri çalıştır')}
            disabled={!files?.length}
            onClick={() => run(files ?? [])}
          >
            ▶
          </button>
        )}
        <button className="ib" title={t('Yeniden tara')} aria-label={t('Testleri yeniden tara')} onClick={() => setScan(n => n + 1)}>
          ↻
        </button>
        <button
          className="ib"
          title={t('Son çalıştırmanın çıktısı')}
          aria-label={t('Çıktıyı göster')}
          aria-pressed={showOutput}
          disabled={!output}
          onClick={() => setShowOutput(o => !o)}
        >
          ≡
        </button>
      </div>
      {error && <div className="search-summary search-error">{error}</div>}
      {showOutput && output && <pre className="test-msg test-out">{output}</pre>}
      <div className="search-results">
        {files?.length === 0 && <p className="lempty">{t('Test bulunamadı. *.test.js, *.spec.ts, test_*.py gibi dosyalar taranır.')}</p>}
        {files?.map(f => {
          const s = statusOf(f.path, [], { name: '', line: 1, children: f.items }),
            open = !closed.has(f.path);
          const rootName = multi ? roots.find(r => samePath(r, f.root)) : undefined;
          return (
            <div key={f.path}>
              <div className="search-file" onClick={() => toggle(f.path)} title={`${f.rel} · ${f.runner === 'node' ? t('node:test') : f.runner}`}>
                <span className="search-caret">{open ? '▾' : '▸'}</span>
                {icon(s)}
                <span className="search-file-name">{baseName(f.rel)}</span>
                <span className="search-file-dir">
                  {rootName ? `${baseName(rootName)}/` : ''}
                  {dirName(f.rel)}
                </span>
                {f.runner !== 'node' && <span className="search-count">{f.runner}</span>}
                {play(t('{0} dosyasını çalıştır', baseName(f.rel)), () => run([f]))}
              </div>
              {open && f.items.map(i => node(f, i, [], 1))}
            </div>
          );
        })}
      </div>
    </div>
  );
};
