// Test gezgini: test dosyalarını ve testleri kaynaktan bulur (çalıştırmadan), node:test ve pytest ile çalıştırıp
// JUnit XML sonucunu teste eşler. vitest/jest projeleri bulunur; çalıştırma terminalde yapılır (sonuç okunmaz).
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { which } from './agent/lsp.ts';
import { killTree } from './agent/tools.ts';
import type { TestFile, TestItem, TestResult, TestRunner } from '../src/types.ts';
import { t } from './i18n.ts';

const JS_TEST = /(\.(test|spec)|[-_]test)\.[cm]?[jt]sx?$|(^|[\\/])test-[^\\/]*\.[cm]?[jt]sx?$/;
const PY_TEST = /(^|[\\/])(test_[^\\/]*|[^\\/]*_test)\.py$/;
const JS_CALL = /^(\s*)(describe|suite|it|test)(?:\.(?:only|skip|todo))?\s*\(\s*(['"`])((?:\\.|(?!\3).)*)\3/;
const PY_DEF = /^(\s*)(?:(class)\s+(\w+)\s*(?:\(([^)]*)\))?\s*:|(?:async\s+)?def\s+(test\w*)\s*\()/;

/** Satır girintisine göre iç içe ağaç; yalnız testi olan gruplar kalır. */
function nest(flat: { indent: number; item: TestItem }[]): TestItem[] {
  const top: TestItem[] = [],
    stack: { indent: number; item: TestItem }[] = [];
  for (const f of flat) {
    while (stack.length && stack.at(-1)!.indent >= f.indent) stack.pop();
    (stack.at(-1)?.item.children ?? top).push(f.item);
    if (f.item.children) stack.push(f);
  }
  const prune = (xs: TestItem[]): TestItem[] => xs.filter(x => !x.children || (x.children = prune(x.children)).length);
  return prune(top);
}

// ponytail: girintiye bakan ayrıştırıcı; tek satıra sıkışmış describe/it ya da dinamik adlı (each, ${}) testler görünmez
export function parseTests(text: string, py: boolean): TestItem[] {
  const flat: { indent: number; item: TestItem }[] = [];
  text.split(/\r?\n/).forEach((l, i) => {
    if (py) {
      const m = PY_DEF.exec(l);
      if (!m) return;
      if (m[2]) {
        // pytest Test* sınıflarını ve unittest.TestCase alt sınıflarını toplar
        if (/^Test/.test(m[3]) || /TestCase\b/.test(m[4] ?? '')) flat.push({ indent: m[1].length, item: { name: m[3], line: i + 1, children: [] } });
        else flat.push({ indent: m[1].length, item: { name: '', line: 0, children: [] } }); // test olmayan sınıf: içindekiler sayılmaz
      } else if (!m[1].length || flat.some(f => f.item.children && f.indent < m[1].length))
        flat.push({ indent: m[1].length, item: { name: m[5], line: i + 1 } });
      return;
    }
    const m = JS_CALL.exec(l);
    if (!m || m[4].includes('${')) return;
    const suite = m[2] === 'describe' || m[2] === 'suite';
    flat.push({ indent: m[1].length, item: suite ? { name: m[4], line: i + 1, children: [] } : { name: m[4], line: i + 1 } });
  });
  const items = nest(flat);
  // test sınıfı olmayan sınıfın içinde kalanlar (adı boş grup) pytest'in toplamadıklarıdır
  return py ? items.filter(x => x.name) : items;
}

/** En yakın package.json'a bakarak çalıştırıcı (vitest, jest ya da node:test) ve onun klasörü. */
function jsRunner(root: string, file: string, text: string): { runner: TestRunner; cwd: string } {
  for (let d = path.dirname(file); ; d = path.dirname(d)) {
    try {
      const p = JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8'));
      const deps = { ...p.dependencies, ...p.devDependencies };
      const runner = /['"]node:test['"]/.test(text) ? 'node' : deps.vitest ? 'vitest' : deps.jest || p.jest ? 'jest' : 'node';
      return { runner, cwd: d };
    } catch {
      /* yok ya da bozuk: üst klasöre */
    }
    if (!path.relative(root, d) || path.dirname(d) === d) return { runner: 'node', cwd: root };
  }
}

/** rels: projenin dosya listesi (köke göreli). */
export async function discoverTests(root: string, rels: string[]): Promise<TestFile[]> {
  const out: TestFile[] = [];
  for (const rel of rels) {
    const py = PY_TEST.test(rel);
    if (!py && !JS_TEST.test(rel)) continue;
    const abs = path.join(root, rel);
    const text = await fs.promises.readFile(abs, 'utf8').catch(() => '');
    const items = parseTests(text, py);
    if (items.length)
      out.push({ path: abs, rel: rel.replace(/\\/g, '/'), root, ...(py ? { runner: 'pytest' as const, cwd: root } : jsRunner(root, abs, text)), items });
  }
  return out;
}

// ---------- Çalıştırma ----------

const unxml = (s: string) =>
  s.replace(/&(lt|gt|quot|apos|amp|#(\d+)|#x([0-9a-f]+));/gi, (_, n, d, h) =>
    d
      ? String.fromCodePoint(+d)
      : h
        ? String.fromCodePoint(parseInt(h, 16))
        : ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' } as Record<string, string>)[n.toLowerCase()],
  );
const attrs = (s: string) => Object.fromEntries([...s.matchAll(/(\w+)="([^"]*)"/g)].map(m => [m[1], unxml(m[2])]));

interface Case {
  suites: string[];
  name: string;
  classname?: string;
  file?: string;
  status: TestResult['status'];
  message?: string;
  detail?: string;
  ms: number;
}

/** JUnit XML'i okur. node:test describe'ları iç içe testsuite yazar; pytest tek testsuite ve classname. */
export function parseJUnit(xml: string): Case[] {
  const cases: Case[] = [],
    suites: string[] = [];
  let cur: Case | null = null;
  const re = /<(\/?)(testsuite|testcase|failure|error|skipped)\b([^>]*?)(\/?)>([^<]*)/g;
  for (const m of xml.matchAll(re)) {
    const [, close, tag, a, self, after] = m;
    if (tag === 'testsuite') {
      if (close) suites.pop();
      else if (!self) suites.push(attrs(a).name ?? '');
    } else if (tag === 'testcase') {
      if (close) {
        cur = null;
        continue;
      }
      const at = attrs(a);
      cur = { suites: [...suites], name: at.name ?? '', classname: at.classname, file: at.file, status: 'pass', ms: Math.round(Number(at.time ?? 0) * 1000) };
      cases.push(cur);
      if (self) cur = null;
    } else if (cur && !close) {
      cur.status = tag === 'skipped' ? 'skip' : 'fail';
      const msg = attrs(a).message;
      const body = self ? '' : unxml(xml.slice(m.index! + m[0].length - after.length, xml.indexOf(`</${tag}>`, m.index))).trim();
      if (tag !== 'skipped') {
        cur.message = msg?.replace(/\r/g, '');
        cur.detail = body.replace(/\r/g, '');
      }
    }
  }
  return cases;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function python(root: string): string | null {
  for (const v of ['.venv', 'venv', 'env']) {
    const p = path.join(root, v, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    if (fs.existsSync(p)) return p;
  }
  return which('python') ?? which('python3') ?? which('py');
}

let running: ChildProcess | null = null;
export const stopTests = () => {
  if (running) killTree(running);
};

export interface RunRequest {
  root: string;
  runner: 'node' | 'pytest';
  files: string[];
  scope?: string[];
}
export interface RunResult {
  results: TestResult[];
  output: string;
  error?: string;
}

/** files: tam yollar; scope: tek dosyada bir grup ya da test (ad zinciri). */
export async function runTests(req: RunRequest): Promise<RunResult> {
  stopTests();
  const xml = path.join(os.tmpdir(), `sagent-tests-${process.pid}-${Date.now()}.xml`);
  const rel = (f: string) => path.relative(req.root, f).replace(/\\/g, '/');
  let exe: string | null, args: string[];
  if (req.runner === 'node') {
    exe = which('node');
    args = [
      '--test',
      '--test-reporter=spec',
      '--test-reporter-destination=stdout',
      '--test-reporter=junit',
      `--test-reporter-destination=${xml}`,
      ...(req.scope?.length ? [`--test-name-pattern=^${escapeRe(req.scope.join(' '))}( |$)`] : []),
      ...req.files,
    ];
  } else {
    exe = python(req.root);
    const ids = req.files.map(f => [rel(f), ...(req.scope ?? [])].join('::'));
    args = ['-m', 'pytest', `--junitxml=${xml}`, '--rootdir=.', '-q', ...ids];
  }
  if (!exe) return { results: [], output: '', error: req.runner === 'node' ? t('Node bulunamadı (PATH).') : t('Python bulunamadı (PATH ya da proje .venv).') };

  let output = '';
  const code = await new Promise<number | null>(resolve => {
    const p = (running = spawn(exe!, args, {
      cwd: req.root,
      windowsHide: true,
      env: { ...process.env, NODE_TEST_CONTEXT: undefined, NO_COLOR: '1', FORCE_COLOR: '0', PYTHONIOENCODING: 'utf-8' },
    }));
    const add = (c: Buffer) => {
      if (output.length < 400_000) output += c.toString('utf8');
    };
    p.stdout?.on('data', add);
    p.stderr?.on('data', add);
    p.on('error', e => {
      output += e.message;
      resolve(null);
    });
    p.on('close', c => {
      if (running === p) running = null;
      resolve(c);
    });
  });
  const text = await fs.promises.readFile(xml, 'utf8').catch(() => '');
  fs.promises.rm(xml, { force: true }).catch(() => {});
  const cases = parseJUnit(text);
  if (!cases.length) {
    const why =
      code === null
        ? t('Durduruldu ya da başlatılamadı.')
        : req.runner === 'pytest' && code === 5
          ? t('Test bulunamadı.')
          : req.runner === 'pytest' && /No module named pytest/.test(output)
            ? t('pytest kurulu değil: pip install pytest')
            : t('Testler çalışmadı (çıkış kodu {0}).', code);
    return { results: [], output, error: why };
  }

  const results: TestResult[] = [];
  if (req.runner === 'node') {
    // gövde util.inspect dökümü; ileti + testin kendi dosyasındaki ilk satır yeter
    const where = (c: Case) => c.detail?.match(/^\s*at .*?\(?((?:[a-zA-Z]:)?[^():]+:\d+:\d+)\)?$/m)?.[1];
    for (const c of cases) {
      const at = where(c) && path.relative(req.root, where(c)!),
        message = c.status === 'fail' ? `${c.message ?? c.detail ?? ''}${at ? `\n    ${at}` : ''}`.slice(0, 4000) : undefined;
      if (c.file) results.push({ file: path.resolve(c.file), path: [...c.suites, c.name], status: c.status, message, ms: c.ms });
    }
  } else {
    // classname = modül yolu + sınıflar; parametreli testler (test_x[1]) tek satırda, en kötü sonuçla
    const mods = req.files.map(f => ({ f, mod: rel(f).replace(/\.py$/, '').replace(/\//g, '.') }));
    const rank = { fail: 3, pass: 2, skip: 1 } as const;
    for (const c of cases) if (c.status === 'fail') c.message = [c.message, c.detail].filter(Boolean).join('\n\n').slice(0, 4000); // traceback: E satırları ve dosya:satır
    for (const c of cases) {
      const hit = mods.find(m => c.classname === m.mod || c.classname?.startsWith(m.mod + '.'));
      if (!hit) continue;
      const p = [
        ...c
          .classname!.slice(hit.mod.length + 1)
          .split('.')
          .filter(Boolean),
        c.name.replace(/\[.*$/s, ''),
      ];
      const prev = results.find(r => r.file === hit.f && r.path.join('\0') === p.join('\0'));
      if (!prev) results.push({ file: hit.f, path: p, status: c.status, message: c.message, ms: c.ms });
      else {
        prev.ms += c.ms;
        if (rank[c.status] > rank[prev.status]) {
          prev.status = c.status;
          prev.message = c.message;
        }
      }
    }
  }
  return { results, output };
}
