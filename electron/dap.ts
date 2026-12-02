// DAP (Debug Adapter Protocol) istemcisi: Python (debugpy), Go (dlv dap), C/C++ (lldb-dap ya da gdb 14+ -i=dap).
// Adaptör launch.json yapılandırmasını olduğu gibi alır (VS Code gibi); electron'suz, debug.check.ts düz node ile çalışır.
import { spawn } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import type { DebugConfig, DebugEvent, DebugFrame, DebugVar } from '../src/types.ts';
import { which } from './agent/lsp.ts';
import { killTree } from './agent/tools.ts';
import { t } from './i18n.ts';

// ponytail: tek iş parçacığı görünümü (son duran thread), preLaunchTask (derleme) yok, Go "remote" bağlanma yok.

export type DapKind = 'python' | 'go' | 'cpp';
/** launch.json "type" → adaptör ailesi */
export const DAP_TYPES: Record<string, DapKind> = { python: 'python', debugpy: 'python', go: 'go', lldb: 'cpp', 'lldb-dap': 'cpp', cppdbg: 'cpp', gdb: 'cpp' };
/** "Geçerli dosya" için uzantı → aile */
export const FILE_KINDS: Record<string, DapKind> = { '.py': 'python', '.go': 'go' };

const HINT = (): Record<DapKind, string> => ({
  python: t('Python hata ayıklayıcısı gerekli: pip install debugpy (başka yorumlayıcı için launch.json\'da "python" ver).'),
  go: t('Delve gerekli: go install github.com/go-delve/delve/cmd/dlv@latest (ya da launch.json\'da "debugAdapterPath").'),
  cpp: t('lldb-dap (LLVM) ya da gdb 14+ gerekli; PATH\'te değilse launch.json\'da "debugAdapterPath" ver.'),
});

interface Adapter {
  cmd: string;
  args: string[];
  tcp: boolean;
}

/** Adaptör komutu: launch.json'daki debugAdapterPath/debugAdapterArgs önce, sonra PATH. */
function adapter(kind: DapKind, c: DebugConfig): Adapter | { error: string } {
  const exe = process.platform === 'win32' ? '.exe' : '';
  const found = c.debugAdapterPath
    ? which(c.debugAdapterPath)
    : kind === 'python'
      ? (which(c.python ?? 'python') ?? (c.python ? null : (which('python3') ?? which('py'))))
      : kind === 'go'
        ? (which('dlv') ?? which(path.join(process.env.GOPATH ?? path.join(os.homedir(), 'go'), 'bin', `dlv${exe}`)))
        : (which('lldb-dap') ?? which('lldb-vscode') ?? which('gdb'));
  if (!found)
    return {
      error: t('{0} bulunamadı. {1}', c.debugAdapterPath ?? c.python ?? { python: 'Python', go: 'dlv', cpp: t('Hata ayıklayıcı') }[kind], HINT()[kind]),
    };
  const args =
    c.debugAdapterArgs ??
    (kind === 'python' ? ['-m', 'debugpy.adapter'] : kind === 'go' ? ['dap', '--listen=127.0.0.1:0'] : /gdb/i.test(path.basename(found)) ? ['-i=dap'] : []);
  return { cmd: found, args, tcp: kind === 'go' };
}

/** Adaptöre giden launch/attach argümanları: yapılandırmanın tamamı + mutlak yollar + aile varsayılanları. */
function launchArgs(kind: DapKind, c: DebugConfig, cwd: string): Record<string, unknown> {
  const a: Record<string, unknown> = { ...c, cwd };
  if (c.request !== 'launch' || !c.program) return a;
  let program = path.resolve(cwd, c.program);
  if (kind === 'python') Object.assign(a, { console: 'internalConsole', justMyCode: c.justMyCode ?? true });
  if (kind === 'go') {
    const test = /_test\.go$/i.test(program);
    if (/\.go$/i.test(program)) program = path.dirname(program); // paket olarak derlenir (aynı klasördeki diğer dosyalar da)
    a.mode = !c.mode || c.mode === 'auto' ? (test ? 'test' : 'debug') : c.mode;
  }
  if (kind === 'cpp') a.stopAtBeginningOfMainSubprogram = !!c.stopOnEntry; // gdb'nin adı
  a.program = program;
  return a;
}

const REASON = (): Record<string, string> => ({
  breakpoint: t('kesme noktası'),
  step: t('adım'),
  exception: t('istisna'),
  pause: t('duraklatıldı'),
  entry: t('giriş'),
  'function breakpoint': t('fonksiyon kesme noktası'),
});
const STEP = { continue: 'continue', pause: 'pause', stepOver: 'next', stepInto: 'stepIn', stepOut: 'stepOut' } as const;

export interface DapSession {
  command(cmd: keyof typeof STEP): Promise<void>;
  setBps(file: string, lines: number[]): Promise<void>;
  variables(ref: string): Promise<DebugVar[]>;
  evaluate(expression: string, frameId?: string): Promise<DebugVar | { error: string }>;
  stop(): void;
}

const toVar = (name: string, value: string, ref: number | undefined): DebugVar => ({ name, value, ref: ref ? String(ref) : undefined });

export async function dapStart(
  kind: DapKind,
  c: DebugConfig,
  cwd: string,
  breakpoints: Record<string, number[]>,
  emit: (ev: DebugEvent) => void,
): Promise<DapSession | { error: string }> {
  const a = adapter(kind, c);
  if ('error' in a) return a;
  const proc = spawn(a.cmd, a.args, { cwd, env: { ...process.env, ...c.env }, windowsHide: true, detached: process.platform !== 'win32' });
  // live: olaylar akar (launch gönderildi); ready: başlatma bitti, "terminated" artık gösterilir
  let live = false,
    ready = false,
    ended = false,
    code: number | null = null,
    thread: number | undefined,
    seq = 0,
    stderr = '';
  const pending = new Map<number, { res: (v: any) => void; rej: (e: Error) => void }>();
  const out = (ev: DebugEvent) => {
    if (live && !ended) emit(ev);
  };
  let sock: net.Socket | undefined;

  const early = new Promise<never>((_, rej) => {
    proc.on('error', e => rej(new Error(t('{0} çalıştırılamadı: {1}', a.cmd, e.message))));
    proc.on('exit', ec =>
      rej(new Error(t('{0} başlamadan çıktı (kod {1}).\n{2}\n{3}', path.basename(a.cmd), ec, stderr.trim(), HINT()[kind]).replace(/\n+/g, '\n'))),
    );
  });
  early.catch(() => {});
  proc.stdin!.on('error', () => {});
  proc.stderr!.on('data', d => {
    if (stderr.length < 4000) stderr += d;
    out({ type: 'output', text: String(d), category: 'stderr' });
  });

  let reader: Readable = proc.stdout!,
    writer: Writable = proc.stdin!;
  const fail = (e: unknown) => {
    ended = true;
    killTree(proc);
    sock?.destroy();
    return { error: (e as Error).message };
  };
  const timeout = (ms: number, what: string) =>
    new Promise<never>((_, rej) => setTimeout(() => rej(new Error(t('{0} {1} sn içinde yanıt vermedi.', what, ms / 1000))), ms).unref());

  if (a.tcp) {
    // dlv dap: "DAP server listening at: 127.0.0.1:PORT"; programın çıktısı dlv'nin stdout'undan gelir
    try {
      const port = await Promise.race([
        early,
        timeout(10_000, path.basename(a.cmd)),
        new Promise<number>(res => {
          let head = '';
          proc.stdout!.on('data', d => {
            if (sock) return out({ type: 'output', text: String(d), category: 'stdout' });
            const m = /listening at:?\s*\S*?:(\d+)/i.exec((head += d));
            if (m) res(Number(m[1]));
          });
        }),
      ]);
      sock = net.connect(port, '127.0.0.1');
      await Promise.race([early, new Promise((res, rej) => sock!.once('connect', res).once('error', rej))]);
      sock.on('error', () => {});
      reader = writer = sock;
    } catch (e) {
      return fail(e);
    }
  }

  const write = (m: object) => {
    const body = JSON.stringify(m);
    writer.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  };
  const req = (command: string, args?: object) =>
    new Promise<any>((res, rej) => {
      if (proc.exitCode !== null) return rej(new Error(t('Adaptör kapalı')));
      pending.set(++seq, { res, rej });
      write({ seq, type: 'request', command, arguments: args });
    });

  let onInit = () => {};
  const initialized = new Promise<void>(res => (onInit = res));

  const stopped = async (b: any) => {
    thread = b.threadId ?? thread ?? (await req('threads')).threads?.[0]?.id;
    const st = await req('stackTrace', { threadId: thread, startFrame: 0, levels: 50 });
    const frames: DebugFrame[] = await Promise.all(
      (st.stackFrames ?? []).map(async (f: any) => ({
        id: String(f.id),
        name: f.name,
        file: f.source?.path ?? null,
        line: f.line,
        column: f.column,
        scopes: f.source?.path
          ? ((await req('scopes', { frameId: f.id }).catch(() => null))?.scopes ?? []).map((s: any) => toVar(s.name, '', s.variablesReference))
          : [],
      })),
    );
    out({ type: 'paused', reason: REASON()[b.reason] ?? b.description ?? b.reason, frames });
  };

  const end = () => {
    if (ended) return;
    ended = true;
    if (ready) emit({ type: 'terminated', code });
    void Promise.race([req('disconnect', { terminateDebuggee: c.request === 'launch' }), new Promise(r => setTimeout(r, 1500))])
      .catch(() => {})
      .finally(() => {
        killTree(proc);
        sock?.destroy();
      });
  };
  proc.on('exit', () => {
    for (const p of pending.values()) p.rej(new Error(t('Adaptör kapandı')));
    pending.clear();
    end();
  });

  let buf = Buffer.alloc(0);
  reader.on('data', (d: Buffer) => {
    buf = Buffer.concat([buf, d]);
    for (let h; (h = buf.indexOf('\r\n\r\n')) >= 0;) {
      const len = Number(/Content-Length:\s*(\d+)/i.exec(buf.subarray(0, h).toString())?.[1] ?? -1);
      if (len < 0) {
        buf = buf.subarray(h + 4);
        continue;
      }
      if (buf.length < h + 4 + len) break;
      const m = JSON.parse(buf.subarray(h + 4, h + 4 + len).toString('utf8'));
      buf = buf.subarray(h + 4 + len);
      if (m.type === 'response') {
        const p = pending.get(m.request_seq);
        pending.delete(m.request_seq);
        const err = m.body?.error;
        if (m.success) p?.res(m.body ?? {});
        else p?.rej(new Error(err?.format?.replace(/\{(\w+)\}/g, (x: string, k: string) => err.variables?.[k] ?? x) ?? m.message ?? m.command));
      } else if (m.type === 'request') {
        // runInTerminal vb. ters istekler: desteklemiyoruz, adaptör kendi yoluna döner
        write({ seq: ++seq, type: 'response', request_seq: m.seq, command: m.command, success: false, message: 'desteklenmiyor' });
      } else if (m.event === 'initialized') onInit();
      else if (m.event === 'stopped') void stopped(m.body ?? {}).catch(e => out({ type: 'output', text: `${e.message}\n`, category: 'stderr' }));
      else if (m.event === 'continued') out({ type: 'resumed' });
      else if (m.event === 'output' && m.body.category !== 'telemetry')
        out({ type: 'output', text: m.body.output, category: m.body.category === 'stdout' || m.body.category === 'stderr' ? m.body.category : 'console' });
      else if (m.event === 'exited') code = m.body.exitCode;
      else if (m.event === 'terminated') end();
    }
  });

  const setBps = async (file: string, lines: number[]) => {
    await req('setBreakpoints', { source: { path: file, name: path.basename(file) }, breakpoints: [...new Set(lines)].map(line => ({ line })) }).catch(
      () => {},
    );
  };

  try {
    const caps = await Promise.race([
      early,
      timeout(10_000, path.basename(a.cmd)),
      req('initialize', {
        clientID: 'sagent',
        clientName: 'Sagent',
        adapterID: kind,
        locale: 'tr',
        pathFormat: 'path',
        linesStartAt1: true,
        columnsStartAt1: true,
        supportsVariableType: true,
      }),
    ]);
    // debugpy launch'a configurationDone'dan sonra yanıt verir: beklemeden yapılandırmaya geç, hatası yarışta yakalanır
    const launched = req(c.request, launchArgs(kind, c, cwd));
    launched.catch(() => {});
    live = true;
    await Promise.race([early, launched.then(() => initialized), initialized]);
    for (const [f, lines] of Object.entries(breakpoints)) await setBps(f, lines);
    if (caps.supportsConfigurationDoneRequest) await req('configurationDone');
    await Promise.race([early, launched]);
  } catch (e) {
    return fail(e);
  }
  ready = true;
  if (ended) setTimeout(() => emit({ type: 'terminated', code })); // başlarken bitti (çok kısa program)

  return {
    setBps,
    async command(cmd) {
      thread ??= (await req('threads').catch(() => null))?.threads?.[0]?.id;
      if (cmd !== 'pause') out({ type: 'resumed' }); // önce: adımın "stopped" olayı yanıttan önce gelebilir
      await req(STEP[cmd], { threadId: thread }).catch(e => out({ type: 'output', text: `${e.message}\n`, category: 'stderr' }));
    },
    async variables(ref) {
      const r = await req('variables', { variablesReference: Number(ref) }).catch(() => null);
      // ponytail: ilk 1000 değişken; sayfalama (start/count) gerekirse eklenir
      return (r?.variables ?? []).slice(0, 1000).map((v: any) => toVar(v.name, v.value, v.variablesReference));
    },
    async evaluate(expression, frameId) {
      try {
        const r = await req('evaluate', { expression, frameId: frameId === undefined ? undefined : Number(frameId), context: 'repl' });
        return toVar(expression, r.result, r.variablesReference);
      } catch (e) {
        return { error: (e as Error).message };
      }
    },
    stop: end,
  };
}
