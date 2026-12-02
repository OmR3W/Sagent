// Hata ayıklayıcı: JS/TS için Node inspector protokolü (CDP), Python/Go/C++ için DAP adaptörleri (dap.ts). Node 24 TS tiplerini boşlukla sildiği için satırlar birebir tutar.
// electron'suz: debug.check.ts düz node ile çalışır.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DebugConfig, DebugEvent, DebugFrame, DebugVar } from '../src/types.ts';
import { which } from './agent/lsp.ts';
import { DAP_TYPES, dapStart, FILE_KINDS, type DapSession } from './dap.ts';
import { killTree } from './agent/tools.ts';
import { t } from './i18n.ts';

// ponytail: tek oturum.
// ponytail: alt süreçler (npm script, child_process) ve kaynak haritaları (derlenmiş TS/bundle) izlenmez.

let emit: (ev: DebugEvent) => void = () => {};
export const setDebugListener = (f: typeof emit) => {
  emit = f;
};

interface Session {
  ws: WebSocket;
  proc: ChildProcess | null;
  seq: number;
  pending: Map<number, { res: (v: any) => void; rej: (e: Error) => void }>;
  /** dosya → inspector'daki kesme noktası kimlikleri */
  bps: Map<string, string[]>;
  /** kesme noktası güncellemeleri sırayla (aynı dosyaya art arda tıklama) */
  q: Promise<void>;
  frames: any[];
  /** scriptId → url (çerçevelerin url alanı artık boş gelebiliyor) */
  scripts: Map<string, string>;
  /** --inspect-brk'nin ilk duraklaması: stopOnEntry değilse geçilir */
  entry: boolean;
  stopOnEntry: boolean;
}
let cur: Session | null = null;
let dap: DapSession | null = null;

function send(s: Session, method: string, params: object = {}): Promise<any> {
  if (s.ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error(t('Oturum kapalı')));
  const id = ++s.seq;
  s.ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => s.pending.set(id, { res, rej }));
}

/** JSONC: yorumları ve sondaki virgülleri atar (dizgilere dokunmadan). */
export function parseJsonc(text: string): any {
  return JSON.parse(
    text.replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_m, s) => s ?? '').replace(/("(?:[^"\\]|\\.)*")|,(\s*[}\]])/g, (_m, s, t) => s ?? t),
  );
}

/** .vscode/launch.json'daki node/python/go/c++ yapılandırmaları + "Geçerli dosya". */
export function debugConfigs(root: string): { configs: DebugConfig[]; error?: string } {
  const current: DebugConfig = { name: t('Geçerli dosya'), request: 'launch', program: '${file}' };
  const f = path.join(root, '.vscode', 'launch.json');
  if (!fs.existsSync(f)) return { configs: [current] };
  try {
    const list = (parseJsonc(fs.readFileSync(f, 'utf8')).configurations ?? []) as any[];
    const ok = list.filter(
      c => (/^(pwa-)?node$/.test(c?.type) || DAP_TYPES[c?.type]) && (c.request === 'launch' || c.request === 'attach') && typeof c.name === 'string',
    );
    return { configs: [...ok, current] };
  } catch (e) {
    return { configs: [current], error: t('launch.json okunamadı: {0}', (e as Error).message) };
  }
}

/** ${workspaceFolder}, ${file}, ${env:X} … değişkenlerini doldurur. */
function resolveConfig(cfg: DebugConfig, root: string, file?: string): DebugConfig {
  const vars: Record<string, string> = {
    workspaceFolder: root,
    workspaceRoot: root,
    cwd: root,
    file: file ?? '',
    fileDirname: file ? path.dirname(file) : '',
    fileBasename: file ? path.basename(file) : '',
    relativeFile: file ? path.relative(root, file) : '',
  };
  return JSON.parse(JSON.stringify(cfg), (_k, v) =>
    typeof v !== 'string' ? v : v.replace(/\$\{(\w+)(?::([^}]*))?\}/g, (m, k, a) => (k === 'env' ? (process.env[a] ?? '') : (vars[k] ?? m))),
  );
}

/** Dosya yolunu hem file:// URL'siyle hem düz yolla eşleyen ifade (Windows'ta harf büyüklüğü fark etmez; V8 bayrak almaz). */
export function urlRegex(file: string): string {
  const ci = process.platform === 'win32';
  const ch = (c: string) => {
    if (/[A-Za-z]/.test(c)) return ci ? `[${c.toLowerCase()}${c.toUpperCase()}]` : c;
    const esc = c.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&'),
      enc = encodeURIComponent(c);
    // encodeURIComponent'in dokunmadığı işaretleri (~ ! ' ( ) *) pathToFileURL yine de kodlayabilir: ikisini de kabul et.
    if (enc === c) return /\w/.test(c) ? esc : `(?:${esc}|%${c.charCodeAt(0).toString(16).toUpperCase()})`;
    return `(?:${esc}|${enc})`;
  };
  return (
    '^(?:file:///?)?' +
    path
      .resolve(file)
      .split(/[\\/]/)
      .map(seg => [...seg].map(ch).join(''))
      .join('[\\\\/]') +
    '$'
  );
}

const toFile = (url: string) => {
  try {
    return url.startsWith('file:') ? fileURLToPath(url) : path.isAbsolute(url) ? url : null;
  } catch {
    return null;
  }
};

function preview(p: any): string {
  const arr = p.subtype === 'array' || p.subtype === 'typedarray';
  const items = (p.properties ?? []).map((q: any) => {
    const v = q.type === 'string' ? JSON.stringify(q.value) : (q.value ?? q.type);
    return arr ? v : `${q.name}: ${v}`;
  });
  const body = items.join(', ') + (p.overflow ? ', …' : '');
  return arr ? `[${body}]` : `${p.description === 'Object' ? '' : `${p.description} `}{${body}}`;
}

function show(v: any): string {
  if (v.type === 'string') return JSON.stringify(v.value);
  if (v.type === 'undefined') return 'undefined';
  if (v.unserializableValue) return v.unserializableValue;
  if (v.type === 'function') return `ƒ ${String(v.description).split('\n')[0].slice(0, 80)}`;
  if (v.type === 'object' && v.subtype !== 'null' && v.preview) return preview(v.preview);
  return v.description ?? String(v.value);
}

const toVar = (name: string, v: any): DebugVar => ({ name, value: show(v), ref: v.type === 'object' && v.subtype !== 'null' ? v.objectId : undefined });

const SCOPE = (): Record<string, string> => ({
  local: t('Yerel'),
  closure: t('Kapanış'),
  block: t('Blok'),
  script: t('Betik'),
  module: t('Modül'),
  catch: 'Catch',
  with: 'With',
  eval: 'Eval',
});
const REASON = (): Record<string, string> => ({
  other: t('kesme noktası'),
  exception: t('istisna'),
  promiseRejection: t('reddedilen promise'),
  'Break on start': t('giriş'),
});

function paused(s: Session, p: any) {
  if (s.entry) {
    s.entry = false;
    if (!s.stopOnEntry && !p.hitBreakpoints?.length) {
      void send(s, 'Debugger.resume').catch(() => {});
      return;
    }
  }
  s.frames = p.callFrames;
  const frames: DebugFrame[] = p.callFrames.map((f: any, i: number) => ({
    id: String(i),
    name: f.functionName || '(anonim)',
    file: toFile(f.url || s.scripts.get(f.location.scriptId) || ''),
    line: f.location.lineNumber + 1,
    column: (f.location.columnNumber ?? 0) + 1,
    scopes: f.scopeChain
      .filter((sc: any) => sc.type !== 'global')
      .map((sc: any) => ({ name: SCOPE()[sc.type] ?? sc.type, value: '', ref: sc.object.objectId })),
  }));
  emit({ type: 'paused', reason: REASON()[p.reason] ?? p.reason, frames });
}

function onMessage(s: Session, m: any) {
  if (m.id) {
    const p = s.pending.get(m.id);
    s.pending.delete(m.id);
    if (m.error) p?.rej(new Error(m.error.message));
    else p?.res(m.result);
  } else if (m.method === 'Debugger.scriptParsed') s.scripts.set(m.params.scriptId, m.params.url);
  else if (m.method === 'Debugger.paused') paused(s, m.params);
  else if (m.method === 'Debugger.resumed') {
    s.frames = [];
    emit({ type: 'resumed' });
  }
  // bağlanınca (attach) programın çıktısı yok: console.* çağrılarını gösterir
  else if (m.method === 'Runtime.consoleAPICalled' && !s.proc) emit({ type: 'output', category: 'console', text: `${m.params.args.map(show).join(' ')}\n` });
}

function setBps(s: Session, file: string, lines: number[]) {
  s.q = s.q.then(async () => {
    for (const id of s.bps.get(file) ?? []) await send(s, 'Debugger.removeBreakpoint', { breakpointId: id }).catch(() => {});
    const ids: string[] = [];
    for (const line of new Set(lines)) {
      const r = await send(s, 'Debugger.setBreakpointByUrl', { lineNumber: line - 1, urlRegex: urlRegex(file) }).catch(() => null);
      if (r) ids.push(r.breakpointId);
    }
    s.bps.set(file, ids);
  });
  return s.q;
}

function end(s: Session, code: number | null) {
  if (cur !== s) return;
  cur = null;
  s.ws.close();
  emit({ type: 'terminated', code });
}

const NOISE = /^(?:Debugger listening on|For help, see: https:\/\/nodejs\.org|Debugger attached\.|Waiting for the debugger to disconnect).*\r?\n?/gm;

/** Programı --inspect-brk ile başlatır; inspector adresini stderr'den okur, gerisini konsola geçirir. */
function launch(exe: string, argv: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<{ proc: ChildProcess; url: string }> {
  const proc = spawn(exe, argv, { cwd, env, windowsHide: true, detached: process.platform !== 'win32' });
  proc.on('exit', code => {
    if (cur?.proc === proc) end(cur, code);
  });
  return new Promise((res, rej) => {
    let err = '';
    const timer = setTimeout(() => {
      killTree(proc);
      rej(new Error(t('Node inspector 10 sn içinde açılmadı.')));
    }, 10_000);
    proc.on('error', e => {
      clearTimeout(timer);
      rej(new Error(t('{0} çalıştırılamadı: {1}', exe, e.message)));
    });
    proc.on('exit', code => {
      clearTimeout(timer);
      rej(new Error(t('Program başlamadan çıktı (kod {0}).\n{1}', code, err).trim()));
    });
    proc.stdout!.on('data', d => emit({ type: 'output', text: d.toString(), category: 'stdout' }));
    proc.stderr!.on('data', d => {
      const text: string = d.toString();
      const m = /Debugger listening on (ws:\/\/\S+)/.exec(text);
      if (m) {
        clearTimeout(timer);
        res({ proc, url: m[1] });
      }
      // program bitti ama inspector bağlı: bağlantıyı kapat ki süreç çıksın
      if (/Waiting for the debugger to disconnect/.test(text) && cur?.proc === proc) cur.ws.close();
      const rest = text.replace(NOISE, '');
      if (err.length < 4000) err += rest;
      if (rest) emit({ type: 'output', text: rest, category: 'stderr' });
    });
  });
}

export async function debugStart(
  root: string,
  config: DebugConfig,
  breakpoints: Record<string, number[]>,
  file?: string,
): Promise<{ ok: true } | { error: string }> {
  debugStop();
  const c = resolveConfig(config, root, file);
  const cwd = c.cwd ? path.resolve(root, c.cwd) : root;
  const kind = c.type ? DAP_TYPES[c.type] : c.request === 'launch' && c.program ? FILE_KINDS[path.extname(c.program).toLowerCase()] : undefined;
  if (kind) {
    // biten oturum dap'ta kalabilir: istekleri "Adaptör kapalı" ile düşer, sonraki başlatma/durdurma temizler
    const s = await dapStart(kind, c, cwd, breakpoints, ev => emit(ev));
    if ('error' in s) return s;
    dap = s;
    return { ok: true };
  }
  let url: string,
    proc: ChildProcess | null = null;
  if (c.request === 'attach') {
    const at = `${c.address ?? '127.0.0.1'}:${c.port ?? 9229}`;
    try {
      const u = ((await (await fetch(`http://${at}/json/list`)).json()) as { webSocketDebuggerUrl?: string }[])[0]?.webSocketDebuggerUrl;
      if (!u) throw new Error(t('hedef yok'));
      url = u;
    } catch (e) {
      return { error: t('{0} adresine bağlanılamadı ({1}). Süreç --inspect ile mi başlatıldı?', at, (e as Error).message) };
    }
  } else {
    if (!c.program) return { error: t('Çalıştırılacak dosya yok: bir JS/TS dosyası aç ya da launch.json\'da "program" ver.') };
    const program = path.resolve(cwd, c.program);
    if (!c.runtimeExecutable && !/\.[mc]?[jt]s$/i.test(program))
      return {
        error: t(
          '{0} için hata ayıklayıcı yok: JS/TS, Python ve Go dosyaları doğrudan çalışır; C/C++ için launch.json\'da derlenmiş "program" ver.',
          path.basename(program),
        ),
      };
    const node = which(c.runtimeExecutable ?? 'node');
    if (!node && c.runtimeExecutable) return { error: t('{0} bulunamadı.', c.runtimeExecutable) };
    // PATH'te node yoksa Electron'un kendi Node'u
    const env = { ...process.env, ...c.env, ...(node ? {} : { ELECTRON_RUN_AS_NODE: '1' }) };
    try {
      ({ proc, url } = await launch(node ?? process.execPath, ['--inspect-brk=127.0.0.1:0', ...(c.runtimeArgs ?? []), program, ...(c.args ?? [])], cwd, env));
    } catch (e) {
      return { error: (e as Error).message };
    }
  }
  const ws = new WebSocket(url);
  const s: Session = {
    ws,
    proc,
    seq: 0,
    pending: new Map(),
    bps: new Map(),
    q: Promise.resolve(),
    frames: [],
    scripts: new Map(),
    entry: !!proc,
    stopOnEntry: !!c.stopOnEntry,
  };
  cur = s;
  try {
    await new Promise((res, rej) => {
      ws.onopen = res;
      ws.onerror = () => rej(new Error(t('Inspector bağlantısı kurulamadı.')));
    });
  } catch (e) {
    debugStop();
    return { error: (e as Error).message };
  }
  ws.onmessage = e => onMessage(s, JSON.parse(String(e.data)));
  ws.onclose = () => {
    for (const p of s.pending.values()) p.rej(new Error(t('Oturum kapandı')));
    s.pending.clear();
    if (!s.proc) end(s, null);
  };
  try {
    await send(s, 'Runtime.enable');
    await send(s, 'Debugger.enable');
    for (const [f, lines] of Object.entries(breakpoints)) await setBps(s, f, lines);
    await send(s, 'Runtime.runIfWaitingForDebugger');
  } catch (e) {
    debugStop();
    return { error: (e as Error).message };
  }
  return { ok: true };
}

/** Oturumu bitirir: başlatılan süreç öldürülür; bağlanılan süreç kaldığı yerden devam eder. */
export function debugStop() {
  const d = dap;
  dap = null;
  d?.stop();
  const s = cur;
  if (!s) return;
  cur = null;
  if (s.proc) killTree(s.proc);
  s.ws.close();
  emit({ type: 'terminated' });
}

const CMD = { continue: 'Debugger.resume', pause: 'Debugger.pause', stepOver: 'Debugger.stepOver', stepInto: 'Debugger.stepInto', stepOut: 'Debugger.stepOut' };
export type DebugCommand = keyof typeof CMD | 'stop';

export async function debugCommand(cmd: DebugCommand) {
  if (cmd === 'stop') return debugStop();
  if (dap) return dap.command(cmd);
  if (cur && CMD[cmd]) await send(cur, CMD[cmd]).catch(() => {});
}

export async function debugSetBreakpoints(file: string, lines: number[]) {
  if (dap) await dap.setBps(file, lines);
  else if (cur) await setBps(cur, file, lines);
}

export async function debugVariables(ref: string): Promise<DebugVar[]> {
  if (dap) return dap.variables(ref);
  if (!cur) return [];
  const r = await send(cur, 'Runtime.getProperties', { objectId: ref, ownProperties: true, generatePreview: true }).catch(() => null);
  if (!r) return [];
  const props = [...r.result, ...(r.internalProperties ?? []).filter((p: any) => p.name === '[[Entries]]')];
  // ponytail: büyük dizilerin ilk 1000 öğesi; sayfalama gerekirse eklenir
  return props
    .filter((p: any) => p.name !== '__proto__')
    .slice(0, 1000)
    .map((p: any): DebugVar => (p.value ? toVar(p.name, p.value) : { name: p.name, value: p.get ? '(get)' : 'undefined' }));
}

/** Duraklamışken seçili çerçevede, çalışırken genel bağlamda değerlendirir. */
export async function debugEvaluate(expression: string, frameId?: string): Promise<DebugVar | { error: string }> {
  if (dap) return dap.evaluate(expression, frameId);
  if (!cur) return { error: t('Hata ayıklama oturumu yok.') };
  const f = frameId !== undefined ? cur.frames[Number(frameId)] : undefined;
  try {
    const r = f
      ? await send(cur, 'Debugger.evaluateOnCallFrame', { callFrameId: f.callFrameId, expression, generatePreview: true })
      : await send(cur, 'Runtime.evaluate', { expression, generatePreview: true, replMode: true });
    if (r.exceptionDetails) return { error: String(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text).split('\n')[0] };
    return toVar(expression, r.result);
  } catch (e) {
    return { error: (e as Error).message };
  }
}
