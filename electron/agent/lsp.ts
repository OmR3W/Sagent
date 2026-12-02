// Dil sunucusu (LSP) istemcisi: ajan dosya düzenleyince tanılar sonuca eklenir, `lsp` aracı tanım/referans/hover/sembol
// sorar, editör hataları çizgiyle gösterir. Yapılandırma Claude Code'un .lsp.json biçiminde: { ad: { command, args, extensionToLanguage } }.
// Tanılar sunucu destekliyorsa istekle (LSP 3.17 pull), değilse yayınla (push) alınır.
// ponytail: sadece stdio; tanılar sadece açılan dosyalar için (düzenleme başka dosyada kırdığını göstermez); push'ta "tamamlandı"
// sinyali olmadığından son yayından sonra 500 ms sessizlik beklenir.
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { decode, isInside, killTree, toPosix } from './tools.ts';
import { t } from '../i18n.ts';

export interface LspServerConfig {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  /** ".ts": "typescript" — dosyanın hangi sunucuya gideceğini ve languageId'yi belirler. */
  extensionToLanguage: Record<string, string>;
  initializationOptions?: unknown;
  /** workspace/configuration isteklerine verilen ayarlar. */
  settings?: Record<string, unknown>;
}

/** Satır içi ipuçları yalnız sabit argümanlarda parametre adı (VS Code'da hepsi kapalı, hepsi açık gürültülü); referans sayısı merceği. */
const TS_SETTINGS = { inlayHints: { includeInlayParameterNameHints: 'literals' }, referencesCodeLens: { enabled: true } };

export const DEFAULT_SERVERS: Record<string, LspServerConfig> = {
  typescript: {
    command: 'typescript-language-server',
    args: ['--stdio'],
    settings: { typescript: TS_SETTINGS, javascript: TS_SETTINGS },
    extensionToLanguage: {
      '.ts': 'typescript',
      '.mts': 'typescript',
      '.cts': 'typescript',
      '.tsx': 'typescriptreact',
      '.js': 'javascript',
      '.mjs': 'javascript',
      '.cjs': 'javascript',
      '.jsx': 'javascriptreact',
    },
  },
  // TypeScript 7 kendi sunucusunu getiriyor; typescript-language-server projede TS <= 6 ister. Hangisi çalışırsa.
  'typescript-native': {
    command: 'tsc',
    args: ['--lsp', '--stdio'],
    extensionToLanguage: {
      '.ts': 'typescript',
      '.mts': 'typescript',
      '.cts': 'typescript',
      '.tsx': 'typescriptreact',
      '.js': 'javascript',
      '.mjs': 'javascript',
      '.cjs': 'javascript',
      '.jsx': 'javascriptreact',
    },
  },
  python: { command: 'pyright-langserver', args: ['--stdio'], extensionToLanguage: { '.py': 'python', '.pyi': 'python' } },
  go: { command: 'gopls', extensionToLanguage: { '.go': 'go' } },
  rust: { command: 'rust-analyzer', extensionToLanguage: { '.rs': 'rust' } },
  clangd: { command: 'clangd', extensionToLanguage: { '.c': 'c', '.h': 'c', '.cc': 'cpp', '.cpp': 'cpp', '.cxx': 'cpp', '.hpp': 'cpp', '.hh': 'cpp' } },
};

const INSTALL = (): Record<string, string> => ({
  typescript: 'npm i -g typescript-language-server',
  'typescript-native': 'npm i -g typescript (7+)',
  python: 'npm i -g pyright',
  go: 'go install golang.org/x/tools/gopls@latest',
  rust: 'rustup component add rust-analyzer',
  clangd: t('LLVM (clangd) kur'),
});

export interface Diag {
  range: { start: { line: number; character: number }; end: { line: number; character: number } };
  severity?: number;
  message: string;
  source?: string;
  code?: string | number;
}

/**
 * Varsayılanlar + plugin sunucuları (varsayılanla aynı komutu çalıştıranlar tekrar eklenmez) + kullanıcı yapılandırması:
 * aynı ad ezer, "disabled": true kapatır.
 */
export function lspServers(custom = '', plugins: Record<string, any> = {}): { servers: Record<string, LspServerConfig>; error?: string } {
  const base = { ...DEFAULT_SERVERS };
  for (const [name, c] of Object.entries(plugins)) {
    if (typeof c?.command !== 'string' || !c.extensionToLanguage || typeof c.extensionToLanguage !== 'object') continue;
    if (!Object.values(base).some(d => d.command === c.command)) base[name] = c;
  }
  if (!custom.trim()) return { servers: base };
  try {
    const j = JSON.parse(custom);
    if (!j || typeof j !== 'object' || Array.isArray(j))
      throw new Error(t('{ "ad": { "command": …, "extensionToLanguage": { ".uzantı": "dil" } } } biçiminde bir nesne olmalı'));
    const servers = { ...base };
    for (const [name, c] of Object.entries(j as Record<string, any>)) {
      if (c?.disabled === true) {
        delete servers[name];
        continue;
      }
      if (typeof c?.command !== 'string' || !c.extensionToLanguage || typeof c.extensionToLanguage !== 'object')
        throw new Error(t('{0}: "command" ve "extensionToLanguage" gerekli', name));
      servers[name] = c;
    }
    return { servers };
  } catch (e) {
    return { servers: base, error: t('LSP yapılandırması okunamadı: {0}', (e as Error).message) };
  }
}

/** PATH'te komutu arar (Windows'ta PATHEXT ile: .cmd/.exe). */
export function which(cmd: string): string | null {
  if (path.isAbsolute(cmd)) return fs.existsSync(cmd) ? cmd : null;
  const exts = process.platform === 'win32' && !path.extname(cmd) ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';') : [''];
  for (const dir of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    for (const e of exts) {
      const f = path.join(dir, cmd + e);
      if (fs.existsSync(f)) return f;
    }
  }
  return null;
}

/** which() ile bulunan programı başlatır. Node .cmd/.bat'ı kabuksuz başlatmıyor; onlar kabukta tek komut satırı olarak. */
export function spawnExe(exe: string, args: string[], opts: SpawnOptions): ChildProcess {
  return /\.(cmd|bat)$/i.test(exe)
    ? spawn([exe, ...args].map(a => (/[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a)).join(' '), { ...opts, shell: true })
    : spawn(exe, args, opts);
}

const norm = (p: string) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
const uriPath = (uri: string) => {
  try {
    return fileURLToPath(uri);
  } catch {
    return null;
  }
};

let onDiagnostics: (file: string, diags: Diag[]) => void = () => {};
export const setDiagnosticsListener = (f: typeof onDiagnostics) => {
  onDiagnostics = f;
};
/** Sunucunun istediği çok dosyalı düzenleme (ör. kod aksiyonu komutu sonrası); editör uygular. */
let onApplyEdit: (edit: unknown) => void = () => {};
export const setApplyEditListener = (f: typeof onApplyEdit) => {
  onApplyEdit = f;
};

class Client {
  private proc: ChildProcess;
  private buf = Buffer.alloc(0);
  private seq = 0;
  private pending = new Map<number, { res: (v: any) => void; rej: (e: Error) => void }>();
  private docs = new Map<string, { uri: string; version: number }>();
  /** norm(yol) → son tanılar ve kaçıncı yayın olduğu. */
  readonly diags = new Map<string, { list: Diag[]; n: number }>();
  private stderr = '';
  dead: string | null = null;
  diedAt = 0;
  readonly ready: Promise<void>;
  readonly name: string;
  readonly cfg: LspServerConfig;
  readonly root: string;

  constructor(name: string, cfg: LspServerConfig, exe: string, root: string) {
    this.name = name;
    this.cfg = cfg;
    this.root = root;
    const args = cfg.args ?? [],
      opts = { cwd: root, windowsHide: true, env: { ...process.env, ...cfg.env } };
    this.proc = spawnExe(exe, args, opts);
    this.proc.stdout!.on('data', d => this.onData(d));
    this.proc.stderr!.setEncoding('utf8').on('data', d => {
      this.stderr = (this.stderr + d).slice(-2000);
    });
    this.proc.stdin!.on('error', () => {});
    const fail = (why: string) => {
      if (this.dead) return;
      const tail = this.stderr.trim().split('\n').slice(-5).join('\n');
      this.dead = `The ${name} language server stopped (${why})${tail ? `:\n${tail}` : '.'}`;
      this.diedAt = Date.now();
      for (const p of this.pending.values()) p.rej(new Error(this.dead));
    };
    this.proc.on('error', e => fail(e.message));
    this.proc.on('exit', code => fail(`exit code ${code}`));
    const uri = pathToFileURL(root).href;
    this.ready = this.request(
      'initialize',
      {
        processId: process.pid,
        rootUri: uri,
        rootPath: root,
        workspaceFolders: [{ uri, name: path.basename(root) }],
        initializationOptions: cfg.initializationOptions,
        capabilities: {
          textDocument: {
            synchronization: { didSave: true },
            publishDiagnostics: {},
            diagnostic: {},
            hover: { contentFormat: ['markdown', 'plaintext'] },
            definition: { linkSupport: true },
            references: {},
            documentSymbol: { hierarchicalDocumentSymbolSupport: true },
            rename: {},
            formatting: {},
            signatureHelp: {
              contextSupport: true,
              signatureInformation: {
                documentationFormat: ['markdown', 'plaintext'],
                parameterInformation: { labelOffsetSupport: true },
                activeParameterSupport: true,
              },
            },
            inlayHint: {},
            codeLens: {},
            completion: {
              contextSupport: true,
              completionItem: { snippetSupport: true, documentationFormat: ['markdown', 'plaintext'], labelDetailsSupport: true },
            },
            codeAction: {
              dataSupport: true,
              resolveSupport: { properties: ['edit'] },
              codeActionLiteralSupport: {
                codeActionKind: {
                  valueSet: [
                    '',
                    'quickfix',
                    'refactor',
                    'refactor.extract',
                    'refactor.inline',
                    'refactor.rewrite',
                    'source',
                    'source.organizeImports',
                    'source.fixAll',
                  ],
                },
              },
            },
          },
          workspace: { configuration: true, workspaceFolders: true, symbol: {}, applyEdit: true, workspaceEdit: { documentChanges: true }, executeCommand: {} },
        },
      },
      60_000,
    ).then(r => {
      this.pulls = !!r?.capabilities?.diagnosticProvider;
      this.notify('initialized', {});
      if (cfg.settings) this.notify('workspace/didChangeConfiguration', { settings: cfg.settings }); // ayarları istemeyen sunucular (typescript-language-server) için
    });
    this.ready.catch(e => {
      fail((e as Error).message);
      this.kill();
    }); // başlatılamayan sunucu: sıradaki denenir
  }

  /** Sunucu tanıları istek üzerine veriyor (LSP 3.17 pull; TypeScript 7 gibi). */
  pulls = false;

  private store(file: string, list: Diag[]) {
    this.diags.set(norm(file), { list, n: (this.diags.get(norm(file))?.n ?? 0) + 1 });
    onDiagnostics(file, list);
  }

  async pull(file: string, timeoutMs = 20_000, signal?: AbortSignal): Promise<Diag[]> {
    const r = await this.request('textDocument/diagnostic', { textDocument: { uri: this.uri(file) } }, timeoutMs, signal);
    const list: Diag[] = r?.kind === 'unchanged' ? (this.diags.get(norm(file))?.list ?? []) : (r?.items ?? []);
    this.store(file, list);
    return list;
  }

  private send(msg: object) {
    if (this.dead) return;
    const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...msg }), 'utf8');
    this.proc.stdin!.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]));
  }

  notify(method: string, params: unknown) {
    this.send({ method, params });
  }

  request(method: string, params: unknown, timeoutMs = 20_000, signal?: AbortSignal): Promise<any> {
    if (this.dead) return Promise.reject(new Error(this.dead));
    const id = ++this.seq;
    return new Promise((res, rej) => {
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        this.pending.delete(id);
      };
      const cancel = (e: Error) => {
        done();
        this.notify('$/cancelRequest', { id });
        rej(e);
      };
      const abort = () => cancel(new Error('Interrupted by the user.'));
      const timer = setTimeout(() => cancel(new Error(`The ${this.name} language server did not answer ${method} in ${timeoutMs / 1000}s.`)), timeoutMs);
      signal?.addEventListener('abort', abort, { once: true });
      this.pending.set(id, {
        res: v => {
          done();
          res(v);
        },
        rej: e => {
          done();
          rej(e);
        },
      });
      this.send({ id, method, params });
    });
  }

  private onData(d: Buffer) {
    this.buf = Buffer.concat([this.buf, d]);
    for (;;) {
      const sep = this.buf.indexOf('\r\n\r\n');
      if (sep < 0) return;
      const m = /content-length: *(\d+)/i.exec(this.buf.subarray(0, sep).toString());
      if (!m) {
        this.buf = this.buf.subarray(sep + 4);
        continue;
      }
      const end = sep + 4 + Number(m[1]);
      if (this.buf.length < end) return;
      const body = this.buf.subarray(sep + 4, end).toString('utf8');
      this.buf = this.buf.subarray(end);
      try {
        this.handle(JSON.parse(body));
      } catch {
        /* bozuk mesaj */
      }
    }
  }

  private handle(msg: any) {
    if (msg.method === undefined) {
      // isteğimizin yanıtı
      const p = this.pending.get(msg.id);
      if (msg.error) p?.rej(new Error(`${this.name}: ${msg.error.message}`));
      else p?.res(msg.result ?? null);
    } else if (msg.id !== undefined) {
      // sunucudan istek: bilmediklerimize null
      const section = (s?: string) => (s ? s.split('.').reduce<any>((o, k) => o?.[k], this.cfg.settings) : this.cfg.settings) ?? null;
      const result =
        msg.method === 'workspace/configuration'
          ? (msg.params?.items ?? []).map((i: { section?: string }) => section(i.section))
          : msg.method === 'workspace/workspaceFolders'
            ? [{ uri: pathToFileURL(this.root).href, name: path.basename(this.root) }]
            : msg.method === 'workspace/applyEdit'
              ? (onApplyEdit(msg.params?.edit), { applied: true })
              : null;
      this.send({ id: msg.id, result });
    } else if (msg.method === 'textDocument/publishDiagnostics') {
      const file = uriPath(msg.params?.uri ?? '');
      if (file) this.store(file, msg.params.diagnostics ?? []);
    }
  }

  /** Dosyanın güncel metni (ilk kez: didOpen). saved: diskteki hali de bu (didSave). */
  sync(file: string, text: string, saved: boolean) {
    const k = norm(file);
    let d = this.docs.get(k);
    if (!d) {
      d = { uri: pathToFileURL(file).href, version: 1 };
      this.docs.set(k, d);
      const languageId = this.cfg.extensionToLanguage[path.extname(file).toLowerCase()];
      this.notify('textDocument/didOpen', { textDocument: { uri: d.uri, languageId, version: 1, text } });
    } else {
      d.version++;
      this.notify('textDocument/didChange', { textDocument: { uri: d.uri, version: d.version }, contentChanges: [{ text }] });
    }
    if (saved) this.notify('textDocument/didSave', { textDocument: { uri: d.uri } });
  }

  close(file: string) {
    const d = this.docs.get(norm(file));
    if (!d) return;
    this.docs.delete(norm(file));
    this.notify('textDocument/didClose', { textDocument: { uri: d.uri } });
    if (this.pulls) this.store(file, []); // kapanan dosyanın tanıları Sorunlar'da kalmasın (push sunucusu kendisi temizler)
  }

  closeAll() {
    for (const d of [...this.docs.values()]) this.close(fileURLToPath(d.uri));
  }

  isOpen = (file: string) => this.docs.has(norm(file));
  uri = (file: string) => this.docs.get(norm(file))?.uri ?? pathToFileURL(file).href;

  /** `after`. yayından sonraki ilk tanıları, ardından 500 ms sessizliği bekler (sunucular sözdizimi/anlam için ayrı yayınlayabilir). */
  async waitDiagnostics(file: string, after: number, timeoutMs: number, signal?: AbortSignal): Promise<Diag[] | null> {
    const k = norm(file),
      end = Date.now() + timeoutMs;
    let seen = after,
      quietSince = 0;
    while (Date.now() < end && !this.dead && !signal?.aborted) {
      const n = this.diags.get(k)?.n ?? 0;
      if (n !== seen) {
        seen = n;
        quietSince = Date.now();
      } else if (quietSince && Date.now() - quietSince >= 500) break;
      await new Promise(r => setTimeout(r, 50));
    }
    return seen > after ? this.diags.get(k)!.list : null;
  }

  kill() {
    killTree(this.proc);
  }
}

const clients = new Map<string, Client>();

/** Dosyanın sunucusu (gerekirse başlatır). Aynı uzantıya birden çok sunucu varsa sırayla: kurulu olmayan ya da
 * başlatılamayan atlanır. Hiçbiri çalışmazsa açıklama; bu dosya türüne sunucu yoksa null. */
/** Dosyayı içeren en derin çalışma alanı klasörü; iç içe eklenmiş klasör kendi sunucusunu alır. */
export const rootOf = (roots: string[], file: string) => roots.filter(r => isInside(r, file)).sort((a, b) => b.length - a.length)[0];

async function clientFor(roots: string[], file: string, servers: Record<string, LspServerConfig>): Promise<Client | string | null> {
  const root = rootOf(roots, file);
  if (!root) return null;
  const ext = path.extname(file).toLowerCase();
  const candidates = ext ? Object.entries(servers).filter(([, c]) => c.extensionToLanguage[ext]) : [];
  if (!candidates.length) return null;
  for (const [k, c] of clients)
    if (!roots.some(r => norm(r) === norm(c.root))) {
      c.kill();
      clients.delete(k);
    } // klasör çalışma alanından çıktı
  const errors: string[] = [];
  for (const [name, cfg] of candidates) {
    const key = `${norm(root)}|${name}`;
    let c = clients.get(key);
    if (c?.dead && Date.now() - c.diedAt > 60_000) {
      clients.delete(key);
      c = undefined;
    } // çöken sunucu en fazla dakikada bir yeniden denenir
    if (!c) {
      const exe = which(cfg.command);
      if (!exe) continue;
      c = new Client(name, cfg, exe, root);
      clients.set(key, c);
    }
    await c.ready.catch(() => {});
    if (!c.dead) return c;
    errors.push(c.dead);
  }
  if (errors.length) return errors.join('\n');
  return `No language server for ${ext} files is installed (${candidates.map(([n, c]) => `${c.command}${INSTALL()[n] ? `: ${INSTALL()[n]}` : ''}`).join('; ')}).`;
}

export function closeLsp() {
  for (const c of clients.values()) c.kill();
  clients.clear();
}

/** Editör yeniden yüklendi: sunucudaki açık belgeler kaydedilmeden atılmış metinler olabilir. Hepsi kapanır;
 * editör ve ajan gerektiğinde güncel metinle yeniden açar. */
export function closeLspDocs() {
  for (const c of clients.values()) c.closeAll();
}

/** Editördeki metin (kaydedilmemiş de olabilir); null = sekme kapandı. */
export async function lspSync(roots: string[], file: string, text: string | null, servers: Record<string, LspServerConfig>) {
  if (!rootOf(roots, file)) return;
  if (text === null) {
    for (const c of clients.values()) c.close(file);
    return;
  }
  const c = await clientFor(roots, file, servers);
  if (!(c instanceof Client)) return;
  c.sync(file, text, false);
  if (c.pulls) await c.pull(file).catch(() => {});
}

/** Editörden istek (hover, tanım, yeniden adlandırma…). text: son eşitlemeden beri değişen metin. params.textDocument
 * verilirse dosyanın sunucudaki URI'siyle doldurulur. Sunucu yoksa ya da hata verirse null. */
export async function lspRequest(roots: string[], file: string, method: string, params: any, text: string | null, servers: Record<string, LspServerConfig>) {
  const c = await clientFor(roots, file, servers).catch(() => null);
  if (!(c instanceof Client)) return null;
  if (text !== null) c.sync(file, text, false);
  if (params?.textDocument) params = { ...params, textDocument: { uri: c.uri(file) } };
  return c.request(method, params, 10_000).catch(() => null);
}

export function lspStatus(cfg: { servers: Record<string, LspServerConfig>; error?: string }) {
  return {
    error: cfg.error,
    servers: Object.entries(cfg.servers).map(([name, c]) => ({
      name,
      command: [c.command, ...(c.args ?? [])].join(' '),
      found: !!which(c.command),
      install: INSTALL()[name],
      error: [...clients.values()].find(x => x.name === name && x.dead)?.dead ?? undefined,
    })),
  };
}

const SEV = ['', 'error', 'warning', 'info', 'hint'];

/** Modele giden tanı özeti: hata ve uyarılar; temizse boş. */
export function formatDiagnostics(rel: string, diags: Diag[]): string {
  const list = diags.filter(d => (d.severity ?? 1) <= 2).sort((a, b) => (a.severity ?? 1) - (b.severity ?? 1) || a.range.start.line - b.range.start.line);
  if (!list.length) return '';
  const errors = list.filter(d => (d.severity ?? 1) === 1).length;
  const lines = list.slice(0, 30).map(d => {
    const code = d.code !== undefined ? ` [${[d.source, d.code].filter(Boolean).join(' ')}]` : '';
    return `  ${d.range.start.line + 1}:${d.range.start.character + 1} ${SEV[d.severity ?? 1]}: ${d.message.replace(/\s*\n\s*/g, ' ').slice(0, 300)}${code}`;
  });
  return (
    `Language server diagnostics for ${rel} (${errors} error${errors === 1 ? '' : 's'}, ${list.length - errors} warning${list.length - errors === 1 ? '' : 's'}):\n${lines.join('\n')}` +
    `${list.length > 30 ? `\n  … ${list.length - 30} more` : ''}\nFix the errors your change introduced.`
  );
}

/** Satır + sembol adı → LSP konumu. Modeller satırı bir iki kaydırabildiği için ±3 satıra da bakar. */
export function findPosition(lines: string[], line: number, symbol: string): { line: number; character: number } | string {
  if (!(line >= 1 && line <= lines.length)) return `line must be between 1 and ${lines.length}.`;
  if (!symbol) return { line: line - 1, character: Math.max(0, lines[line - 1].search(/\S/)) };
  const re = new RegExp(`(?<![\\w$])${symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w$])`);
  for (const d of [0, -1, 1, -2, 2, -3, 3]) {
    const text = lines[line - 1 + d];
    const m = text === undefined ? null : re.exec(text);
    if (m) return { line: line - 1 + d, character: m.index };
  }
  return `"${symbol}" was not found on line ${line} or the 3 lines around it. Line ${line} is: ${lines[line - 1].trim().slice(0, 200)}`;
}

const KIND = [
  '',
  'file',
  'module',
  'namespace',
  'package',
  'class',
  'method',
  'property',
  'field',
  'constructor',
  'enum',
  'interface',
  'function',
  'variable',
  'constant',
  'string',
  'number',
  'boolean',
  'array',
  'object',
  'key',
  'null',
  'enum member',
  'struct',
  'event',
  'operator',
  'type parameter',
];

type Loc = { uri: string; range: Diag['range'] };
const toLocs = (r: any): Loc[] =>
  (r ? (Array.isArray(r) ? r : [r]) : [])
    .map((l: any) => ({ uri: l.targetUri ?? l.uri, range: l.targetSelectionRange ?? l.range }))
    .filter((l: Loc) => l.uri && l.range);

export interface LspResult {
  text: string;
  summary?: string;
  isError?: boolean;
}

async function query(
  roots: string[],
  servers: Record<string, LspServerConfig>,
  op: string,
  file: string,
  line: number,
  symbol: string,
  signal: AbortSignal,
): Promise<LspResult> {
  const fail = (text: string): LspResult => ({ text, isError: true });
  const c = await clientFor(roots, file, servers);
  if (!c) return fail(`No language server is configured for ${path.extname(file) || 'files without an extension'}. Use grep instead.`);
  if (typeof c === 'string') return fail(c);
  const text = decode(await fs.promises.readFile(file)).text;
  if (!c.isOpen(file)) c.sync(file, text, true);
  const textDocument = { uri: c.uri(file) };
  const rel = (f: string) => (isInside(roots[0], f) ? toPosix(path.relative(roots[0], f)) : f);
  const files = new Map<string, string[]>();
  const source = (f: string, l: number) => {
    if (!files.has(f)) {
      try {
        files.set(f, decode(fs.readFileSync(f)).text.split(/\r?\n/));
      } catch {
        files.set(f, []);
      }
    }
    return files.get(f)![l]?.trim().slice(0, 160) ?? '';
  };
  const showLocs = (locs: Loc[]) =>
    locs
      .slice(0, 100)
      .map(l => {
        const f = uriPath(l.uri) ?? l.uri;
        return `${rel(f)}:${l.range.start.line + 1}:${l.range.start.character + 1}  ${source(f, l.range.start.line)}`;
      })
      .join('\n') + (locs.length > 100 ? `\n… ${locs.length - 100} more` : '');

  if (op === 'document_symbols') {
    const out: string[] = [];
    const walk = (s: any, depth: number) => {
      const r = s.selectionRange ?? s.range ?? s.location?.range;
      out.push(`${'  '.repeat(depth)}${KIND[s.kind] ?? 'symbol'} ${s.name}${r ? ` (line ${r.start.line + 1})` : ''}`);
      for (const ch of s.children ?? []) walk(ch, depth + 1);
    };
    for (const s of (await c.request('textDocument/documentSymbol', { textDocument }, 20_000, signal)) ?? []) walk(s, 0);
    return { text: out.join('\n') || 'No symbols found.', summary: `${out.length} sembol` };
  }
  if (op === 'workspace_symbols') {
    if (!symbol) return fail('symbol (the text to search for) is required for workspace_symbols.');
    const r: any[] = (await c.request('workspace/symbol', { query: symbol }, 20_000, signal)) ?? [];
    const out = r.slice(0, 50).map(s => {
      const f = uriPath(s.location?.uri ?? '') ?? s.location?.uri ?? '';
      const l = s.location?.range?.start.line;
      return `${KIND[s.kind] ?? 'symbol'} ${s.name}${s.containerName ? ` in ${s.containerName}` : ''}  ${rel(f)}${l !== undefined ? `:${l + 1}` : ''}`;
    });
    return { text: out.join('\n') + (r.length > 50 ? `\n… ${r.length - 50} more` : '') || 'No symbols found.', summary: `${r.length} sembol` };
  }
  if (!['definition', 'references', 'hover'].includes(op)) return fail(`Unknown operation "${op}".`);
  const position = findPosition(text.split(/\r?\n/), line, symbol);
  if (typeof position === 'string') return fail(position);
  if (op === 'hover') {
    const v = (await c.request('textDocument/hover', { textDocument, position }, 20_000, signal))?.contents;
    const s: string = !v ? '' : typeof v === 'string' ? v : Array.isArray(v) ? v.map(x => (typeof x === 'string' ? x : x.value)).join('\n\n') : (v.value ?? '');
    return {
      text: s.trim() || 'No information at that position.',
      summary: s
        .trim()
        .split('\n')
        .find(l => l.trim() && !l.startsWith('```'))
        ?.slice(0, 80),
    };
  }
  const locs = toLocs(
    op === 'definition'
      ? await c.request('textDocument/definition', { textDocument, position }, 20_000, signal)
      : await c.request('textDocument/references', { textDocument, position, context: { includeDeclaration: true } }, 20_000, signal),
  );
  if (!locs.length) return { text: `No ${op === 'definition' ? 'definition' : 'references'} found.`, summary: t('Sonuç yok') };
  return { text: showLocs(locs), summary: `${locs.length} ${op === 'definition' ? 'konum' : 'referans'}` };
}

/** Ajanın dil sunucusu erişimi; hiçbir sunucu kurulu değilse undefined (araç da gösterilmez). */
export interface LspAccess {
  /** Diske yazılan metni bildirir, tanıları bekler; hata/uyarı yoksa boş. */
  diagnose(file: string, text: string, signal: AbortSignal): Promise<string>;
  query(op: string, file: string, line: number, symbol: string, signal: AbortSignal): Promise<LspResult>;
}

/** roots: ilki proje (yollar ona göre gösterilir), gerisi çalışma alanına eklenen klasörler. */
export function lspAccess(roots: string[], servers: Record<string, LspServerConfig>, waitMs: number): LspAccess | undefined {
  if (!Object.values(servers).some(c => which(c.command))) return undefined;
  return {
    async diagnose(file, text, signal) {
      const c = await clientFor(roots, file, servers).catch(() => null);
      if (!(c instanceof Client)) return '';
      const before = c.diags.get(norm(file))?.n ?? 0;
      c.sync(file, text, true);
      const diags = c.pulls ? await c.pull(file, waitMs, signal).catch(() => null) : await c.waitDiagnostics(file, before, waitMs, signal);
      return diags ? formatDiagnostics(isInside(roots[0], file) ? toPosix(path.relative(roots[0], file)) : file, diags) : '';
    },
    query: (op, file, line, symbol, signal) =>
      query(roots, servers, op, file, line, symbol, signal).catch(e => ({ text: (e as Error).message, isError: true })),
  };
}
