// Ajanın araçları. Model tarafına giden metinler İngilizce (modeller en iyi onu takip ediyor),
// arayüz için olan özetler (meta.summary) Türkçe.
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync, execFileSync, type ChildProcess } from 'node:child_process';
import { sandboxed } from '../sandbox.ts';
import ignoreLib from 'ignore';
import type { PermissionDecision, PermissionMode, PermissionRequest, Todo, ToolCall, ToolMeta, UserQuestion } from '../../src/types.ts';
import type { ToolDef } from './llm.ts';
import { splitLeadingCd, andToPowerShell } from '../shell.ts';
import { mcpTool, mcpToolDefs } from './mcp.ts';
import { skillPrompt, type AgentDef, type Skill } from './skills.ts';
import type { InstructionRule } from './memory.ts';
import type { LspAccess } from './lsp.ts';
import { refresh as semanticRefresh, search as semanticSearch, type SemanticConfig } from './semantic.ts';
import { CRON_TTL, fmtTime, nextRun, parseCron, type CronJob } from './cron.ts';
import { t } from '../i18n.ts';

export type Shell = 'bash' | 'powershell';

export interface ChatState {
  root: string;
  /** Ek çalışma klasörleri (çok köklü çalışma alanı, --add-dir): izinlerde kök gibi proje içi sayılır. */
  dirs?: string[];
  /** Ajan komutları kum havuzunda (Windows, ayar): yalnız çalışma alanına yazabilir. */
  sandbox?: boolean;
  /** root projenin git worktree'siyse asıl proje klasörü. */
  project?: string;
  /** sagent -p: izleyen kullanıcı yok, soru sorulamaz, onay gerekenler reddedilir. */
  headless?: boolean;
  /** bash aracının kalıcı çalışma dizini (sadece baştaki `cd` değiştirir). */
  cwd: string;
  /** Okunan dosyalar → okunduğu andaki mtime. Düzenlemeden önce okunmuş ve o arada değişmemiş olmalı. */
  reads: Map<string, number>;
  /** Kullanıcı mesajı başına dosyaların ilk hali (null = dosya yoktu). Geri alma bunlarla yapılır. */
  checkpoints: { messageId: string; files: Map<string, Buffer | null> }[];
  /** "Oturum boyunca izin ver" ile açılan anahtarlar (komut öneki, fetch:host…). */
  allow: Set<string>;
  todos: Todo[];
  /** Sistem prompt'unun sohbet boyunca sabit kalan kısmı (KV önbelleği bozulmasın). */
  env?: string;
  /** Otomatik hafıza dizini (env ile birlikte belirlenir); okuma/yazma sormadan yapılır. */
  memoryDir?: string;
  /** .claude/rules kuralları (env ile birlikte yüklenir); paths: olanlar dosyaya dokunulunca eklenir. */
  rules?: InstructionRule[];
  /** Sohbet başında bulunan skill'ler (env ile birlikte sabit kalır). */
  skills?: Skill[];
  /** Alt ajan türleri (yerleşik + .claude/agents); skill'ler gibi sohbet başında yüklenir. */
  agents?: AgentDef[];
  /** Token başına karakter; sunucunun bildirdiği prompt token sayısıyla kalibre edilir. */
  cpt: number;
  /** Son istemin tahmini token'ı: öneki sunucu önbelleğinde sayılır, sonraki istemde yalnız fark işlenir. */
  lastPrompt?: number;
  /** Biten ama modele henüz bildirilmemiş arka plan görevleri (alt ajan kopyalarıyla ortak dizi). */
  finished: string[];
  /** Arka plan görevi bitince (main: ajan boştaysa sohbeti uyandırır). */
  onTaskDone?: () => void;
  /** Zamanlanmış istemler (/loop, cron_create); main her dakika denetler, uygulama kapanınca biter. */
  crons: CronJob[];
  /** Tanımları bağlama sığmadığı için yalnız adı gönderilen MCP araçları (her tur turnSetup belirler). */
  mcpDeferred?: ToolDef[];
  /** tool_search ile ya da doğrudan çağrılarak yüklenmiş ertelenmiş araçlar: sonraki turlarda tam tanımıyla gider. */
  mcpLoaded?: Set<string>;
}

export function newChat(root: string): ChatState {
  return { root, cwd: root, reads: new Map(), checkpoints: [], allow: new Set(), todos: [], cpt: 3.5, finished: [], crons: [] };
}

export type PermKind = 'read' | 'edit' | 'bash' | 'fetch' | 'plan' | 'mcp' | 'question';
export interface PermAsk {
  kind: PermKind;
  /** "Oturum boyunca" izninin anahtarı; yoksa o seçenek sunulmaz. */
  key?: string;
  /** edit/read: mutlak yol. */
  path?: string;
  request: Omit<PermissionRequest, 'id' | 'alwaysLabel'>;
  /** mcp: sunucu salt okunur dedi (readOnlyHint). */
  readOnly?: boolean;
}

export interface ToolContext {
  chat: ChatState;
  shell: Shell;
  timeoutSec: number;
  signal: AbortSignal;
  /** Araç sonucunun karakter sınırı (context'e göre). */
  resultCap: number;
  permit: (ask: PermAsk) => Promise<PermissionDecision>;
  setMode: (m: PermissionMode) => void;
  /** Dil sunucuları: düzenleme sonrası tanılar ve `lsp` aracı. Yoksa kapalı. */
  lsp?: LspAccess;
  /** agent aracı: alt ajanı çalıştırıp son raporunu döndürür (background: hemen görev kimliği döner). Alt ajanlarda yok (iç içe ajan yok). */
  subagent?: (type: string, prompt: string, description: string, background: boolean) => Promise<ToolResult>;
  /** Gömülü tarayıcı (Electron main); yoksa browser aracı hata döner. */
  browser?: BrowserAccess;
  /** Model görsel görebilir (ayar): read_file görselleri modele gönderir. */
  vision?: boolean;
  /** web_search arka ucu (ayar); yoksa DuckDuckGo. */
  search?: SearchConfig;
  /** codebase_search: yerel embedding sunucusu ve indeks klasoru; yoksa arac sunulmaz. */
  semantic?: SemanticConfig;
  /** Bu çağrının canlı çıktısı (bash): arayüz komut sürerken son satırları gösterir. */
  onOutput?: (text: string) => void;
}

export interface SearchConfig {
  provider?: 'duckduckgo' | 'searxng' | 'brave';
  url?: string;
  key?: string;
}

/** browser aracının eylemlerini çalıştıran taraf (electron/browser.ts). cap: sonuç metninin karakter sınırı. */
export interface BrowserAccess {
  vision: boolean;
  run(args: Record<string, any>, signal: AbortSignal, cap: number): Promise<{ text: string; image?: string; isError?: boolean; summary?: string }>;
}

export interface ToolResult {
  content: string;
  meta?: ToolMeta;
  /** data: URL görseller (tarayıcı ekran görüntüsü); modele araç sonucuyla gider. */
  images?: string[];
  /** Kullanıcı gerekçe yazmadan reddetti: çalışma durur. */
  rejected?: boolean;
}

const err = (content: string, summary?: string): ToolResult => ({ content: `Error: ${content}`, meta: { isError: true, summary } });

function denied(d: PermissionDecision): ToolResult {
  return d.feedback
    ? { content: `The user rejected this action and said: ${d.feedback}`, meta: { isError: true, summary: 'Reddedildi' } }
    : { content: 'The user rejected this action. Stop and wait for their instructions.', meta: { isError: true, summary: 'Reddedildi' }, rejected: true };
}

// ---------- Yardımcılar ----------

export const toPosix = (p: string) => p.split(path.sep).join('/');
export const isLocalHost = (host: string) => /^(localhost|127(\.\d+){3}|\[::1\]|::1|0\.0\.0\.0)$/i.test(host) || host.endsWith('.localhost');
export const isInside = (root: string, abs: string) => {
  const r = path.relative(root, abs);
  return !r.startsWith('..') && !path.isAbsolute(r);
};
/** Kökte ya da ek çalışma klasörlerinden birinde mi? */
/** Kum havuzu açıksa komutların yazabileceği klasörler. */
export const sandboxDirs = (chat: ChatState) => (chat.sandbox ? [chat.root, ...(chat.dirs ?? [])] : undefined);
export const inWorkspace = (chat: ChatState, abs: string) => [chat.root, ...(chat.dirs ?? [])].some(r => isInside(r, abs));
const relOf = (ctx: ToolContext, abs: string) => (isInside(ctx.chat.root, abs) ? toPosix(path.relative(ctx.chat.root, abs)) || '.' : abs);

/** Git Bash'in /c/Users/... biçimini de kabul eder. */
export function resolvePath(ctx: ToolContext, p: string): string {
  let s = String(p).trim();
  if (process.platform === 'win32') s = s.replace(/^\/([a-zA-Z])(\/|$)/, '$1:/');
  return path.resolve(ctx.chat.root, s);
}

// ---------- Görsel / PDF / notebook ----------

const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
};
const MAX_IMAGE = 5 * 1024 * 1024;

/** "3" ya da "1-5" → [ilk, son] (1 tabanlı, dahil). */
export function pageRange(spec: unknown, total: number): [number, number] | null {
  const m = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(String(spec ?? ''));
  if (!m) return null;
  const a = Number(m[1]),
    b = Math.min(total, Number(m[2] ?? m[1]));
  return a >= 1 && a <= b ? [a, b] : null;
}

async function readPdf(buf: Buffer, pages: unknown, cap: number): Promise<ToolResult> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: new Uint8Array(buf), useSystemFonts: false, verbosity: 0 });
  try {
    const doc = await task.promise;
    const total = doc.numPages;
    const range = pages === undefined || pages === '' ? ([1, Math.min(total, 10)] as [number, number]) : pageRange(pages, total);
    if (!range) return err(`pages must look like "3" or "1-5" within 1-${total}.`);
    if (range[1] - range[0] >= 20) return err('Read at most 20 pages per call.');
    const parts: string[] = [];
    for (let n = range[0]; n <= range[1]; n++) {
      const page = await doc.getPage(n);
      const tc = await page.getTextContent();
      let text = '';
      for (const it of tc.items as { str?: string; hasEOL?: boolean }[]) text += (it.str ?? '') + (it.hasEOL ? '\n' : '');
      parts.push(`--- Page ${n} ---\n${text.trim() || '(no text on this page; it may be a scanned image)'}`);
    }
    let content = clipMiddle(parts.join('\n\n'), cap);
    if (range[1] < total)
      content += `\n\n[Showing pages ${range[0]}-${range[1]} of ${total}. Use pages="${range[1] + 1}-${Math.min(total, range[1] + 10)}" to read more.]`;
    return { content, meta: { summary: `${range[1] - range[0] + 1} sayfa / ${total}` } };
  } finally {
    await task.destroy();
  }
}

const cellSource = (s: unknown) => (Array.isArray(s) ? s.join('') : String(s ?? ''));
const toCellSource = (s: string) => s.split(/(?<=\n)/);

function readNotebook(raw: string, cap: number, vision: boolean): ToolResult {
  let nb: any;
  try {
    nb = JSON.parse(raw);
  } catch {
    return err('This .ipynb file is not valid JSON.');
  }
  if (!Array.isArray(nb?.cells)) return err('This .ipynb file has no cells list.');
  const lang = nb.metadata?.language_info?.name ?? nb.metadata?.kernelspec?.language ?? '';
  const images: string[] = [];
  const cells = nb.cells.map((c: any, i: number) => {
    const outs = (c.outputs ?? [])
      .map((o: any) => {
        if (o.output_type === 'stream') return cellSource(o.text);
        if (o.output_type === 'error') return `${o.ename}: ${o.evalue}`;
        const png = o.data?.['image/png'];
        if (png && vision && images.length < 3) images.push(`data:image/png;base64,${cellSource(png).replace(/\s/g, '')}`);
        return o.data?.['text/plain'] ? cellSource(o.data['text/plain']) : png ? '[image output]' : '';
      })
      .filter(Boolean)
      .join('\n');
    return `<cell id="${c.id ?? i}" type="${c.cell_type}">\n${cellSource(c.source)}\n</cell>${outs ? `\n<outputs>\n${clipMiddle(outs, 2000)}\n</outputs>` : ''}`;
  });
  return {
    content: clipMiddle(
      `Jupyter notebook${lang ? ` (${lang})` : ''}, ${cells.length} cells. Edit cells with notebook_edit using the cell id.\n\n${cells.join('\n\n')}`,
      cap,
    ),
    meta: { summary: t('{0} hücre', cells.length) },
    images: images.length ? images : undefined,
  };
}

/** Proje içi okumalar da buradan geçer: izin kuralları (deny/ask) uygulanabilsin. */
async function allowRead(ctx: ToolContext, abs: string): Promise<ToolResult | null> {
  const inside = inWorkspace(ctx.chat, abs);
  const d = await ctx.permit({
    kind: 'read',
    key: inside ? undefined : 'read-outside',
    path: abs,
    request: { tool: 'read', title: `${inside ? 'Oku' : t('Proje dışını oku')}: ${abs}` },
  });
  return d.allow ? null : denied(d);
}

type Enc = 'utf8' | 'utf8bom' | 'utf16le';
export function decode(buf: Buffer): { text: string; enc: Enc } {
  if (buf[0] === 0xff && buf[1] === 0xfe) return { text: buf.toString('utf16le').slice(1), enc: 'utf16le' };
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return { text: buf.toString('utf8').slice(1), enc: 'utf8bom' };
  return { text: buf.toString('utf8'), enc: 'utf8' };
}
export const encode = (text: string, enc: Enc) =>
  enc === 'utf16le' ? Buffer.from('﻿' + text, 'utf16le') : Buffer.from((enc === 'utf8bom' ? '﻿' : '') + text, 'utf8');
export const isBinary = (buf: Buffer) => !(buf[0] === 0xff && buf[1] === 0xfe) && buf.subarray(0, 8000).includes(0);

/** Uzun çıktının başını ve (daha önemli olan) sonunu tutar. */
export function clipMiddle(s: string, cap: number): string {
  if (s.length <= cap) return s;
  const head = Math.floor(cap * 0.2);
  return `${s.slice(0, head)}\n… [${s.length - cap} characters omitted] …\n${s.slice(s.length - (cap - head))}`;
}

const numbered = (lines: string[], from: number) =>
  lines.map((l, i) => `${from + i}\t${l.length > 2000 ? l.slice(0, 2000) + '… [line truncated]' : l}`).join('\n');

function checkpoint(ctx: ToolContext, abs: string, original: Buffer | null) {
  const cp = ctx.chat.checkpoints[ctx.chat.checkpoints.length - 1];
  if (cp && !cp.files.has(abs)) cp.files.set(abs, original);
}

async function writeTracked(ctx: ToolContext, abs: string, data: Buffer) {
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, data);
  ctx.chat.reads.set(abs, (await fs.stat(abs)).mtimeMs);
}

/** Dosyanın okunduktan sonra değişmediğini doğrular. */
async function staleCheck(ctx: ToolContext, abs: string, p: string): Promise<ToolResult | null> {
  const readAt = ctx.chat.reads.get(abs);
  if (readAt === undefined) return err(`You must read ${p} with read_file before modifying it.`, t('Önce okunmalı'));
  if ((await fs.stat(abs)).mtimeMs !== readAt) {
    ctx.chat.reads.delete(abs);
    return err(`${p} was modified since you last read it. Read it again before editing.`, t('Dosya değişmiş'));
  }
  return null;
}

/** .gitignore eşleyicisi. Alt klasörlerdeki .gitignore'lar da (git gibi, kendi klasörlerine göre) ilk sorulduklarında okunur. */
// ponytail: alt .gitignore'daki "!" üst klasörün kuralını geri almaz; gerekirse tek ignore örneğinde birleştir.
async function loadIgnore(root: string) {
  const base = ignoreLib().add(['node_modules', '.git']);
  const cache = new Map<string, ReturnType<typeof ignoreLib> | null>();
  const rulesOf = (dir: string) => {
    let ig = cache.get(dir);
    if (ig === undefined) {
      try {
        ig = ignoreLib().add(fsSync.readFileSync(path.join(dir, '.gitignore'), 'utf8'));
      } catch {
        ig = null;
      }
      cache.set(dir, ig);
    }
    return ig;
  };
  return (abs: string, dir = false) => {
    if (!isInside(root, abs) || abs === root) return false;
    const suffix = dir ? '/' : '';
    const parts = path.relative(root, abs).split(path.sep);
    if (base.ignores(parts.join('/') + suffix)) return true;
    for (let i = 0; i < parts.length; i++) {
      if (rulesOf(path.join(root, ...parts.slice(0, i)))?.ignores(parts.slice(i).join('/') + suffix)) return true;
    }
    return false;
  };
}

/** Hızlı açma ve @ menüsü için proje dosyaları (göreli, / ayraçlı). .gitignore'daki klasörlere girilmez. */
export async function listProjectFiles(root: string, cap = 20_000): Promise<string[]> {
  const ignored = await loadIgnore(root);
  const out: string[] = [];
  // fs.glob nokta dosyalarını (.env, .github) atlıyor; elle yürü.
  const walk = async (dir: string) => {
    for (const d of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (out.length >= cap) return;
      const abs = path.join(dir, d.name);
      if (ignored(abs, d.isDirectory())) continue;
      if (d.isDirectory()) await walk(abs);
      else if (d.isFile()) out.push(toPosix(path.relative(root, abs)));
    }
  };
  await walk(root);
  return out;
}

// ---------- Kabuk ----------

let gitBash: string | null | undefined;
export function findGitBash(): string | null {
  if (gitBash !== undefined) return gitBash;
  if (process.platform !== 'win32') return (gitBash = '/bin/bash');
  const dirs = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')]
    .filter(Boolean)
    .map(d => path.join(d!, 'Git'));
  try {
    // scoop vb.: PATH'teki git.exe'nin yanındaki kurulum
    const git = execFileSync('where', ['git'], { encoding: 'utf8', windowsHide: true }).split(/\r?\n/)[0].trim();
    if (git) dirs.push(path.resolve(path.dirname(git), '..'));
  } catch {
    /* git yok */
  }
  // System32\bash.exe WSL'dir; sadece Git kurulumunun bash'i.
  return (gitBash = dirs.map(d => path.join(d, 'bin', 'bash.exe')).find(f => fsSync.existsSync(f)) ?? null);
}

export function resolveShell(setting?: string): Shell {
  if (process.platform !== 'win32') return 'bash';
  if (setting === 'powershell') return 'powershell';
  return findGitBash() ? 'bash' : 'powershell';
}

export const shellLabel = (s: Shell) =>
  s === 'powershell'
    ? 'Windows PowerShell 5.1 (PowerShell syntax; `&&` works)'
    : process.platform === 'win32'
      ? 'Git Bash (POSIX syntax, forward slashes)'
      : 'bash';

/** sandbox: verilirse komut kum havuzunda, yalnız bu klasörlere yazabilir (Windows). */
export function spawnShell(
  command: string,
  cwd: string,
  shell: Shell,
  stdin: 'ignore' | 'pipe',
  extraEnv: Record<string, string> = {},
  sandbox?: string[],
): ChildProcess {
  const env: NodeJS.ProcessEnv = { ...process.env, CI: 'true', GIT_TERMINAL_PROMPT: '0', PAGER: 'cat', GIT_PAGER: 'cat', NO_COLOR: '1', ...extraEnv };
  const script = () => `[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ProgressPreference='SilentlyContinue'; ${andToPowerShell(command)}`;
  let run =
    shell === 'powershell'
      ? { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script(), 'utf16le').toString('base64')], env }
      : { file: findGitBash() ?? 'bash', args: ['-c', command], env };
  if (sandbox) run = sandboxed(run.file, run.args, env, sandbox);
  return spawn(run.file, run.args, { cwd, env: run.env, stdio: [stdin, 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' });
}

let quitting = false;

export function killTree(proc: ChildProcess) {
  if (proc.exitCode !== null || proc.signalCode !== null || !proc.pid) return;
  const args = ['/pid', String(proc.pid), '/T', '/F'];
  // Uygulama kapanırken asenkron taskkill, Electron çıkmadan bitmiyor ve süreç ağacı yetim kalıyordu.
  if (process.platform === 'win32') {
    if (quitting) spawnSync('taskkill', args, { windowsHide: true, timeout: 5000 });
    else spawn('taskkill', args, { windowsHide: true }).on('error', () => {});
  } else
    try {
      process.kill(-proc.pid, 'SIGKILL');
    } catch {
      proc.kill('SIGKILL');
    }
}

const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');

/** Baştaki `cd`yi kalıcı dizine uygular. */
function applyCd(command: string, cwd: string): { cwd: string; rest: string } | { error: string } {
  const { cd, rest } = splitLeadingCd(command);
  if (!cd) return { cwd, rest };
  const target = path.resolve(cwd, process.platform === 'win32' ? cd.replace(/^\/([a-zA-Z])(\/|$)/, '$1:/') : cd);
  if (!fsSync.existsSync(target) || !fsSync.statSync(target).isDirectory()) return { error: `Directory not found: ${target}` };
  return { cwd: target, rest };
}

export interface CommandResult {
  output: string;
  code: number | null;
  timedOut: boolean;
  aborted: boolean;
  cwd: string;
}

/** Komutu çalıştırıp bitmesini bekler. Hem ajan hem kullanıcının terminal paneli kullanır. */
export async function runCommand(
  command: string,
  cwd: string,
  shell: Shell,
  timeoutSec: number,
  signal?: AbortSignal,
  onOutput?: (text: string) => void,
  sandbox?: string[],
): Promise<CommandResult> {
  const prep = applyCd(command, cwd);
  if ('error' in prep) return { output: prep.error, code: 1, timedOut: false, aborted: false, cwd };
  if (!prep.rest) return { output: '', code: 0, timedOut: false, aborted: false, cwd: prep.cwd };
  let proc: ChildProcess;
  try {
    proc = spawnShell(prep.rest, prep.cwd, shell, 'ignore', {}, sandbox);
  } catch (e) {
    return { output: String((e as Error).message), code: 1, timedOut: false, aborted: false, cwd: prep.cwd };
  }
  let out = '',
    timedOut = false,
    aborted = false;
  const onData = (d: string) => {
    out += d;
    if (out.length > 4_000_000) out = clipMiddle(out, 1_000_000);
    onOutput?.(stripAnsi(d));
  };
  proc.stdout!.setEncoding('utf8').on('data', onData);
  proc.stderr!.setEncoding('utf8').on('data', onData);
  const timer = setTimeout(() => {
    timedOut = true;
    killTree(proc);
  }, timeoutSec * 1000);
  const onAbort = () => {
    aborted = true;
    killTree(proc);
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  const code = await new Promise<number | null>(res => {
    proc.on('error', e => {
      out += String(e);
      res(1);
    });
    proc.on('close', c => res(c));
  });
  clearTimeout(timer);
  signal?.removeEventListener('abort', onAbort);
  return { output: stripAnsi(out), code, timedOut, aborted, cwd: prep.cwd };
}

// Arka plan süreçleri (dev server, watcher). Sohbetten bağımsız, uygulama kapanınca öldürülür.
interface Bg {
  proc: ChildProcess;
  out: string;
  dropped: number;
  read: number;
  code: number | null;
  command: string;
  chat: ChatState;
}
const background = new Map<string, Bg>();
// Arka plan alt ajanları; bash_output / kill_shell bunları da tanır.
interface AgentTask {
  name: string;
  description: string;
  controller: AbortController;
  done: Promise<void>;
  result?: ToolResult;
  chat: ChatState;
}
const agentTasks = new Map<string, AgentTask>();
let bgSeq = 0;
const BG_KEEP = 200_000;

/** Uygulama kapanışı: arka plan süreçlerini ve alt ajanları durdurur; bundan sonraki her killTree (iptal, LSP, debug) bitene kadar bekler. */
export function killAllBackground() {
  quitting = true;
  for (const b of background.values()) killTree(b.proc);
  background.clear();
  for (const t of agentTasks.values()) t.controller.abort();
  agentTasks.clear();
}

/** Görev bitti: model bir sonraki turda (ya da ajan boşsa uyandırılınca) haber alır. */
function taskDone(chat: ChatState, id: string) {
  chat.finished.push(id);
  chat.onTaskDone?.();
}
/** Sonucu modele zaten gösterildi (bash_output, kill_shell): ayrıca bildirilmez. */
const reported = (chat: ChatState, id: string) => {
  const i = chat.finished.indexOf(id);
  if (i >= 0) chat.finished.splice(i, 1);
};

/** Alt ajanı arka planda başlatır; bitince sonucu sohbete bildirilir. run'a görevin kendi sinyali verilir. */
export function startAgentTask(chat: ChatState, name: string, description: string, run: (signal: AbortSignal) => Promise<ToolResult>): string {
  const id = `agent_${++bgSeq}`;
  const controller = new AbortController();
  const t: AgentTask = { name, description, controller, chat, done: Promise.resolve() };
  agentTasks.set(id, t);
  t.done = run(controller.signal)
    .catch(e => err(controller.signal.aborted ? 'Stopped.' : String((e as Error)?.message ?? e)))
    .then(r => {
      t.result = r;
      if (agentTasks.get(id) === t) taskDone(chat, id);
    });
  return id;
}

/** Bitmiş ama bildirilmemiş görevlerin modele gidecek notları (verildikten sonra listeden düşer). */
export function finishedNotes(chat: ChatState, cap: number): string[] {
  return chat.finished.splice(0).flatMap(id => {
    const b = background.get(id),
      t = agentTasks.get(id);
    if (b)
      return [
        `[Background task finished] Background command ${id} (\`${clipMiddle(b.command, 300)}\`) exited with code ${b.code}. Unread output:\n${clipMiddle(takeUnread(b), cap) || '(none)'}`,
      ];
    if (t?.result)
      return [
        `[Background task finished] Subagent ${id} (${t.name}: ${t.description}) ${t.result.meta?.isError ? 'failed' : 'finished'}. Its report:\n${clipMiddle(t.result.content, cap)}`,
      ];
    return [];
  });
}

/** Sohbetin arka plan görevleri ve zamanlanmış istemleri (/tasks). */
export function listTasks(chat: ChatState): { id: string; kind: 'bash' | 'agent' | 'cron'; label: string; running: boolean }[] {
  return [
    ...[...background].filter(([, b]) => b.chat === chat).map(([id, b]) => ({ id, kind: 'bash' as const, label: b.command, running: b.code === null })),
    ...[...agentTasks]
      .filter(([, t]) => t.chat === chat)
      .map(([id, t]) => ({ id, kind: 'agent' as const, label: `${t.name}: ${t.description}`, running: !t.result })),
    ...chat.crons.map(j => ({ id: j.id, kind: 'cron' as const, label: `${j.cron}${j.recurring ? '' : t(' (bir kez)')} · ${j.prompt}`, running: true })),
  ];
}

/** Arka plan komutunu ya da alt ajanı durdurur, zamanlanmış istemi siler; yoksa false. */
export function stopTask(chat: ChatState, id: string): boolean {
  const b = background.get(id),
    t = agentTasks.get(id),
    j = chat.crons.findIndex(c => c.id === id);
  if (b) {
    killTree(b.proc);
    background.delete(id);
    reported(b.chat, id);
  }
  if (t) {
    t.controller.abort();
    agentTasks.delete(id);
    reported(t.chat, id);
  }
  if (j >= 0) chat.crons.splice(j, 1);
  return !!(b || t || j >= 0);
}

/** Zamanlanmış istem ekler; geçersiz ya da hiç tutmayan ifadede hata metni döner. */
export function addCron(chat: ChatState, cron: string, prompt: string, recurring: boolean): CronJob | string {
  const c = parseCron(cron);
  if (!c) return `Invalid cron expression "${cron}". Use 5 fields: minute hour day-of-month month day-of-week, e.g. "*/10 * * * *".`;
  if (!nextRun(c, new Date())) return `The cron expression "${cron}" never matches within a year.`;
  if (!prompt.trim()) return 'The prompt is empty.';
  const job: CronJob = {
    id: `cron_${++bgSeq}`,
    cron: cron.trim().split(/\s+/).join(' '),
    prompt: prompt.trim(),
    recurring,
    created: Date.now(),
    last: Math.floor(Date.now() / 60_000),
  }; // eklendiği dakika tetiklenmez (/loop ilk çalıştırmayı zaten yapar)
  chat.crons.push(job);
  return job;
}

const cronLine = (j: CronJob) =>
  `${j.id}: "${j.cron}" ${j.recurring ? `recurring (expires ${fmtTime(new Date(j.created + CRON_TTL))})` : 'once'}, next run ${fmtTime(nextRun(parseCron(j.cron)!, new Date())!)} → ${clipMiddle(j.prompt, 200)}`;

function takeUnread(b: Bg): string {
  const text = stripAnsi(b.out.slice(Math.max(0, b.read - b.dropped)));
  b.read = b.dropped + b.out.length;
  return text;
}

/** `ms` boyunca, süreç bitene ya da okunmamış çıktı `re` ile eşleşene kadar bekleyip okunmamış kısmı döner. */
// ponytail: her yeni parçada okunmamış çıktının tamamı yeniden taranır (en çok BG_KEEP*1.5 karakter).
async function readBg(b: Bg, ms: number, signal: AbortSignal, re?: RegExp): Promise<string> {
  const unread = () => stripAnsi(b.out.slice(Math.max(0, b.read - b.dropped)));
  if (b.code === null && !signal.aborted && !re?.test(unread())) {
    await new Promise<void>(res => {
      const onData = () => {
        if (re?.test(unread())) done();
      };
      const done = () => {
        clearTimeout(t);
        b.proc.off('close', done);
        b.proc.stdout?.off('data', onData);
        b.proc.stderr?.off('data', onData);
        signal.removeEventListener('abort', done);
        res();
      };
      const t = setTimeout(done, ms);
      b.proc.once('close', done);
      if (re) {
        b.proc.stdout?.on('data', onData);
        b.proc.stderr?.on('data', onData);
      } // Bg'nin kendi dinleyicisinden sonra: b.out güncel
      signal.addEventListener('abort', done, { once: true });
    });
  }
  return takeUnread(b);
}

const bgStatus = (b: Bg) => (b.code === null ? 'Status: running' : `Status: exited with code ${b.code}`);

// ---------- HTML → metin ----------

const decodeEntities = (s: string) =>
  s
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, '&');

export function htmlToText(html: string, base?: string): string {
  return decodeEntities(
    html
      .replace(/<(script|style|noscript|svg|head|template)\b[\s\S]*?<\/\1>/gi, '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<a\b[^>]*href="([^"#][^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href: string, inner: string) => {
        const text = inner.replace(/<[^>]+>/g, '').trim();
        let url = href;
        try {
          url = new URL(decodeEntities(href), base).href;
        } catch {
          /* göreli kalsın */
        }
        return text ? `${text} (${url})` : '';
      })
      .replace(/<li\b[^>]*>/gi, '\n- ')
      .replace(/<(br|\/p|\/div|\/h[1-6]|\/tr|\/li|\/section|\/article|\/header|\/footer|\/pre)\b[^>]*>/gi, '\n')
      .replace(/<h([1-6])\b[^>]*>/gi, (_, n) => `\n${'#'.repeat(Number(n))} `)
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

// ---------- Araçlar ----------

interface Tool {
  def: ToolDef;
  /** Plan modunda kapalı. */
  mutating?: boolean;
  run: (args: Record<string, any>, ctx: ToolContext) => Promise<ToolResult>;
}

const str = (description: string) => ({ type: 'string', description });
const int = (description: string) => ({ type: 'integer', description });
const bool = (description: string) => ({ type: 'boolean', description });
const obj = (properties: Record<string, unknown>, required: string[]) => ({ type: 'object', properties, required });

const TOOLS: Record<string, Tool> = {
  read_file: {
    def: {
      name: 'read_file',
      description:
        'Read a file. Text files return lines as `N<TAB>content` where N is the line number; up to 2000 lines, use offset/limit for longer files. Also reads PDFs (text, up to 20 pages per call via pages, e.g. "1-5"), Jupyter notebooks (.ipynb: cells with their outputs) and images (png/jpg/gif/webp, shown to you when image input is on). Always read a file before editing it.',
      parameters: obj(
        {
          path: str('File path, relative to the project root or absolute'),
          offset: int('1-based line number to start from'),
          limit: int('Number of lines to read'),
          pages: str('PDF only: page range like "3" or "1-5"'),
        },
        ['path'],
      ),
    },
    async run(a, ctx) {
      const abs = resolvePath(ctx, a.path);
      const blocked = await allowRead(ctx, abs);
      if (blocked) return blocked;
      const st = await fs.stat(abs).catch(() => null);
      if (!st) return err(`File not found: ${a.path}`, t('Bulunamadı'));
      if (st.isDirectory()) return err(`${a.path} is a directory. Use glob to list its files.`);
      const ext = path.extname(abs).toLowerCase();
      const mime = IMAGE_TYPES[ext];
      if (mime) {
        if (!ctx.vision)
          return err(`${a.path} is an image, and image input is off (Settings → vision). Ask the user to describe it or turn it on.`, t('Görsel (kapalı)'));
        if (st.size > MAX_IMAGE) return err(`${a.path} is larger than 5 MB.`, t('Görsel çok büyük'));
        return {
          content: `Image ${relOf(ctx, abs)} (${Math.round(st.size / 1024)} KB) is attached.`,
          images: [`data:${mime};base64,${(await fs.readFile(abs)).toString('base64')}`],
          meta: { summary: t('Görsel') },
        };
      }
      const buf = await fs.readFile(abs);
      if (ext === '.pdf') return readPdf(buf, a.pages, ctx.resultCap).catch(e => err(`Could not read the PDF: ${e?.message ?? e}`, t('PDF okunamadı')));
      if (isBinary(buf)) return err(`${a.path} is a binary file.`, t('İkili dosya'));
      ctx.chat.reads.set(abs, st.mtimeMs);
      if (ext === '.ipynb') return readNotebook(decode(buf).text, ctx.resultCap, !!ctx.vision);
      const lines = decode(buf).text.split(/\r?\n/);
      if (lines.length === 1 && !lines[0]) return { content: '(file is empty)', meta: { summary: t('Boş dosya') } };
      const from = Math.max(1, Number(a.offset) || 1);
      const slice = lines.slice(from - 1, from - 1 + Math.max(1, Number(a.limit) || 2000));
      if (!slice.length) return err(`offset ${from} is past the end of the file (${lines.length} lines).`);
      let text = numbered(slice, from),
        shown = slice.length;
      if (text.length > ctx.resultCap) {
        text = text.slice(0, text.lastIndexOf('\n', ctx.resultCap));
        shown = text.split('\n').length;
      }
      const last = from + shown - 1;
      if (last < lines.length) text += `\n\n[Showing lines ${from}-${last} of ${lines.length}. Use offset=${last + 1} to read more.]`;
      return { content: text, meta: { summary: t('{0} satır{1}', shown, last < lines.length || from > 1 ? ` (${from}-${last} / ${lines.length})` : '') } };
    },
  },

  edit_file: {
    mutating: true,
    def: {
      name: 'edit_file',
      description:
        'Replace an exact string in a file. old_string must match the file exactly, including whitespace and indentation, without the line-number prefix from read_file. It must be unique in the file unless replace_all is true, so include a few surrounding lines. Read the file first.',
      parameters: obj(
        {
          path: str('File path'),
          old_string: str('Exact text to replace'),
          new_string: str('Replacement text'),
          replace_all: bool('Replace every occurrence (default false)'),
        },
        ['path', 'old_string', 'new_string'],
      ),
    },
    async run(a, ctx) {
      const abs = resolvePath(ctx, a.path);
      if (!fsSync.existsSync(abs)) return err(`File not found: ${a.path}. Use write_file to create new files.`, t('Bulunamadı'));
      const stale = await staleCheck(ctx, abs, a.path);
      if (stale) return stale;
      const buf = await fs.readFile(abs);
      const { text: raw, enc } = decode(buf);
      const result = applyEdit(raw, String(a.old_string), String(a.new_string), !!a.replace_all);
      if ('error' in result) return err(result.error, t('Eşleşme yok'));
      const rel = relOf(ctx, abs);
      const diff = { path: rel, startLine: result.startLine, removed: result.removed, added: result.added };
      const d = await ctx.permit({ kind: 'edit', path: abs, request: { tool: 'edit_file', title: t('Düzenle: {0}', rel), diff } });
      if (!d.allow) return denied(d);
      checkpoint(ctx, abs, buf);
      await writeTracked(ctx, abs, encode(result.text, enc));
      const lines = result.text.split(/\r?\n/);
      const from = Math.max(1, result.startLine - 3);
      const snippet = numbered(lines.slice(from - 1, result.startLine - 1 + result.added.length + 3), from);
      const count = result.count > 1 ? ` (${result.count} occurrences)` : '';
      const diags = (await ctx.lsp?.diagnose(abs, result.text, ctx.signal)) ?? '';
      return {
        content: `Edited ${rel}${count}. Snippet of the result:\n${clipMiddle(snippet, ctx.resultCap)}${diags && `\n\n${diags}`}`,
        meta: { summary: t('+{0} -{1} satır{2}', result.added.length, result.removed.length, result.count > 1 ? `, ${result.count} yer` : ''), diff },
      };
    },
  },

  write_file: {
    mutating: true,
    def: {
      name: 'write_file',
      description:
        'Create a file or completely overwrite one. Parent directories are created automatically. Prefer edit_file for changing existing files; an existing file must be read first.',
      parameters: obj({ path: str('File path'), content: str('Full file content') }, ['path', 'content']),
    },
    async run(a, ctx) {
      const abs = resolvePath(ctx, a.path);
      const st = await fs.stat(abs).catch(() => null);
      if (st?.isDirectory()) return err(`${a.path} is a directory.`);
      let before: Buffer | null = null,
        old: { text: string; enc: Enc } | null = null;
      if (st) {
        const stale = await staleCheck(ctx, abs, a.path);
        if (stale) return stale;
        before = await fs.readFile(abs);
        old = decode(before);
      }
      let content = String(a.content).replace(/\r\n/g, '\n');
      if (old?.text.includes('\r\n')) content = content.replace(/\n/g, '\r\n');
      const rel = relOf(ctx, abs);
      const d = await ctx.permit({
        kind: 'edit',
        path: abs,
        request: {
          tool: 'write_file',
          title: `${st ? t('Üzerine yaz') : t('Oluştur')}: ${rel}`,
          path: rel,
          before: old?.text.replace(/\r\n/g, '\n') ?? '',
          after: content.replace(/\r\n/g, '\n'),
        },
      });
      if (!d.allow) return denied(d);
      checkpoint(ctx, abs, before);
      await writeTracked(ctx, abs, encode(content, old?.enc ?? 'utf8'));
      const n = content.split('\n').length;
      const diags = (await ctx.lsp?.diagnose(abs, content, ctx.signal)) ?? '';
      return {
        content: `${st ? 'Overwrote' : 'Created'} ${rel} (${n} lines).${diags && `\n\n${diags}`}`,
        meta: { summary: t('{0} satır {1}', n, st ? t('yazıldı') : t('oluşturuldu')) },
      };
    },
  },

  notebook_edit: {
    mutating: true,
    def: {
      name: 'notebook_edit',
      description:
        'Edit a Jupyter notebook (.ipynb) cell: replace its source, insert a new cell after it, or delete it. Get cell ids from read_file first. Replacing a code cell clears its outputs.',
      parameters: obj(
        {
          path: str('Notebook path'),
          cell_id: str('Cell id from read_file. For insert: the new cell goes after this one (omit to insert at the start).'),
          new_source: str('New cell source (not needed for delete)'),
          cell_type: { type: 'string', enum: ['code', 'markdown'], description: 'Cell type (required for insert; changes the type on replace)' },
          edit_mode: { type: 'string', enum: ['replace', 'insert', 'delete'], description: 'Default replace' },
        },
        ['path'],
      ),
    },
    async run(a, ctx) {
      const abs = resolvePath(ctx, a.path);
      if (path.extname(abs).toLowerCase() !== '.ipynb') return err('notebook_edit only edits .ipynb files; use edit_file for other files.');
      if (!fsSync.existsSync(abs)) return err(`File not found: ${a.path}`, t('Bulunamadı'));
      const stale = await staleCheck(ctx, abs, a.path);
      if (stale) return stale;
      const buf = await fs.readFile(abs);
      const { text: raw, enc } = decode(buf);
      let nb: any;
      try {
        nb = JSON.parse(raw);
      } catch {
        return err('This .ipynb file is not valid JSON.');
      }
      const cells: any[] = nb.cells ?? [];
      const mode = ['insert', 'delete'].includes(a.edit_mode) ? (a.edit_mode as 'insert' | 'delete') : 'replace';
      const id = a.cell_id === undefined || a.cell_id === null ? '' : String(a.cell_id);
      const at = id ? cells.findIndex((c, i) => (c.id ?? String(i)) === id) : -1;
      if ((mode !== 'insert' || id) && at < 0) return err(`Cell "${id}" not found. Cell ids: ${cells.map((c, i) => c.id ?? i).join(', ')}`, t('Hücre yok'));
      const source = String(a.new_source ?? '');
      const type = a.cell_type === 'markdown' ? 'markdown' : a.cell_type === 'code' ? 'code' : undefined;
      const before = mode === 'insert' ? '' : cellSource(cells[at].source);
      const rel = relOf(ctx, abs);
      const label = mode === 'insert' ? t('yeni hücre') : t('hücre {0}', id);
      const d = await ctx.permit({
        kind: 'edit',
        path: abs,
        request: {
          tool: 'notebook_edit',
          title: t('Notebook {0}: {1} ({2})', mode === 'delete' ? t('sil') : t('düzenle'), rel, label),
          before,
          after: mode === 'delete' ? '' : source,
        },
      });
      if (!d.allow) return denied(d);
      if (mode === 'delete') cells.splice(at, 1);
      else if (mode === 'insert') {
        const t = type ?? 'code';
        const cell: any = {
          cell_type: t,
          ...(nb.nbformat > 4 || (nb.nbformat === 4 && nb.nbformat_minor >= 5) ? { id: crypto.randomUUID().slice(0, 8) } : {}),
          metadata: {},
          source: toCellSource(source),
        };
        if (t === 'code') Object.assign(cell, { execution_count: null, outputs: [] });
        cells.splice(at + 1, 0, cell);
      } else {
        const c = cells[at];
        c.source = toCellSource(source);
        if (type) c.cell_type = type;
        if (c.cell_type === 'code') Object.assign(c, { execution_count: null, outputs: [] });
        else {
          delete c.outputs;
          delete c.execution_count;
        }
      }
      nb.cells = cells;
      const indent = /^\{\r?\n( +)"/.exec(raw)?.[1].length ?? 1;
      let out = JSON.stringify(nb, null, indent) + (/\n$/.test(raw) ? '\n' : '');
      if (raw.includes('\r\n')) out = out.replace(/\n/g, '\r\n');
      checkpoint(ctx, abs, buf);
      await writeTracked(ctx, abs, encode(out, enc));
      return {
        content: `${mode === 'delete' ? 'Deleted' : mode === 'insert' ? 'Inserted' : 'Replaced'} ${mode === 'insert' ? 'a new cell' : `cell ${id}`} in ${rel}. It now has ${cells.length} cells.`,
        meta: { summary: mode === 'delete' ? t('Hücre silindi') : mode === 'insert' ? t('Hücre eklendi') : t('Hücre değişti') },
      };
    },
  },

  lsp: {
    def: {
      name: 'lsp',
      description:
        'Ask the language server about code: definition (where a symbol is defined), references (every place it is used), hover (its type and docs), document_symbols (outline of a file) or workspace_symbols (find a class/function by name across the project). More precise than grep for navigating code. For definition/references/hover give the line number and the symbol name exactly as written on that line.',
      parameters: obj(
        {
          operation: { type: 'string', enum: ['definition', 'references', 'hover', 'document_symbols', 'workspace_symbols'] },
          path: str('File path. For workspace_symbols, any file of that language (it selects the language server).'),
          line: int('1-based line number of the symbol (definition, references, hover)'),
          symbol: str('The symbol name on that line (definition, references, hover), or the search text for workspace_symbols'),
        },
        ['operation', 'path'],
      ),
    },
    async run(a, ctx) {
      if (!ctx.lsp) return err('Language servers are turned off.');
      const abs = resolvePath(ctx, a.path);
      if (!fsSync.existsSync(abs)) return err(`File not found: ${a.path}`, t('Bulunamadı'));
      const blocked = await allowRead(ctx, abs);
      if (blocked) return blocked;
      const r = await ctx.lsp.query(String(a.operation), abs, Number(a.line) || 0, String(a.symbol ?? '').trim(), ctx.signal);
      return { content: clipMiddle(r.text, ctx.resultCap), meta: { isError: r.isError || undefined, summary: r.summary } };
    },
  },

  glob: {
    def: {
      name: 'glob',
      description: 'Find files by glob pattern, e.g. `**/*.ts` or `src/**/*.css`. Respects .gitignore. Results are sorted by modification time, newest first.',
      parameters: obj({ pattern: str('Glob pattern'), path: str('Directory to search in (default: project root)') }, ['pattern']),
    },
    async run(a, ctx) {
      const base = a.path ? resolvePath(ctx, a.path) : ctx.chat.root;
      const blocked = await allowRead(ctx, base);
      if (blocked) return blocked;
      const ignored = await loadIgnore(ctx.chat.root);
      const pattern = String(a.pattern).replace(/\\/g, '/').replace(/^\.\//, '');
      const find = async (pat: string) => {
        const found: { abs: string; mtime: number }[] = [];
        for await (const f of fs.glob(pat, { cwd: base, exclude: (x: string) => /^(node_modules|\.git)$/.test(path.basename(x)) })) {
          const abs = path.resolve(base, f);
          if (ignored(abs)) continue;
          const st = await fs.stat(abs).catch(() => null);
          if (st?.isFile()) found.push({ abs, mtime: st.mtimeMs });
          if (found.length >= 5000) break;
        }
        return found;
      };
      let found = await find(pattern);
      if (!found.length && !pattern.includes('/')) found = await find(`**/${pattern}`);
      if (!found.length) return { content: 'No files found.', meta: { summary: t('Sonuç yok') } };
      found.sort((x, y) => y.mtime - x.mtime);
      const list = found
        .slice(0, 100)
        .map(f => relOf(ctx, f.abs))
        .join('\n');
      const more = found.length > 100 ? `\n\n[${found.length} files matched; showing the 100 most recent. Use a more specific pattern.]` : '';
      return { content: clipMiddle(list + more, ctx.resultCap), meta: { summary: t('{0} dosya', found.length) } };
    },
  },

  grep: {
    def: {
      name: 'grep',
      description:
        'Search file contents with a regular expression (JavaScript syntax). Respects .gitignore and skips binary files. Use output_mode "content" to see matching lines with line numbers.',
      parameters: obj(
        {
          pattern: str('Regular expression'),
          path: str('File or directory to search (default: project root)'),
          glob: str('Only search files matching this glob, e.g. `*.ts` or `src/**/*.tsx`'),
          output_mode: { type: 'string', enum: ['files_with_matches', 'content', 'count'], description: 'Default: files_with_matches' },
          case_insensitive: bool('Case-insensitive search'),
        },
        ['pattern'],
      ),
    },
    async run(a, ctx) {
      let re: RegExp;
      try {
        re = new RegExp(a.pattern, a.case_insensitive ? 'i' : '');
      } catch (e) {
        return err(`Invalid regex: ${(e as Error).message}`);
      }
      const base = a.path ? resolvePath(ctx, a.path) : ctx.chat.root;
      const blocked = await allowRead(ctx, base);
      if (blocked) return blocked;
      const st = await fs.stat(base).catch(() => null);
      if (!st) return err(`Path not found: ${a.path}`);
      const ignored = await loadIgnore(ctx.chat.root);
      const g = a.glob ? String(a.glob).replace(/\\/g, '/') : '';
      const mode = a.output_mode === 'content' || a.output_mode === 'count' ? a.output_mode : 'files_with_matches';
      const out: string[] = [];
      let files = 0,
        matches = 0,
        visited = 0,
        chars = 0;

      // ponytail: saf JS tarama; büyük depolarda yavaşlarsa ripgrep'e geç.
      const searchFile = async (abs: string) => {
        const rel = relOf(ctx, abs);
        if (g && !path.matchesGlob(g.includes('/') ? rel : path.basename(abs), g)) return;
        const fst = await fs.stat(abs).catch(() => null);
        if (!fst || fst.size > 2_000_000) return;
        const buf = await fs.readFile(abs).catch(() => null);
        if (!buf || isBinary(buf)) return;
        const lines = decode(buf).text.split(/\r?\n/);
        let n = 0;
        for (let i = 0; i < lines.length; i++) {
          if (!re.test(lines[i])) continue;
          n++;
          if (mode === 'content') {
            const line = `${rel}:${i + 1}:${lines[i].length > 300 ? lines[i].slice(0, 300) + '…' : lines[i]}`;
            out.push(line);
            chars += line.length;
          }
        }
        if (!n) return;
        files++;
        matches += n;
        if (mode === 'files_with_matches') out.push(rel);
        else if (mode === 'count') out.push(`${rel}:${n}`);
      };
      const walk = async (dir: string) => {
        const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
        for (const e of entries) {
          if (chars > ctx.resultCap * 2 || ++visited > 50_000) return;
          const abs = path.join(dir, e.name);
          if (e.name === 'node_modules' || e.name === '.git' || ignored(abs)) continue;
          if (e.isDirectory()) await walk(abs);
          else if (e.isFile()) await searchFile(abs);
        }
      };
      if (st.isDirectory()) await walk(base);
      else await searchFile(base);

      if (!out.length) return { content: 'No matches found.', meta: { summary: t('Sonuç yok') } };
      const summary = mode === 'files_with_matches' ? t('{0} dosya', files) : t('{0} eşleşme, {1} dosya', matches, files);
      return { content: clipMiddle(out.join('\n'), ctx.resultCap), meta: { summary } };
    },
  },

  bash: {
    def: {
      name: 'bash',
      description:
        'Run a command in {shell}. Use it for builds, tests, git, package managers and scripts, not for reading, searching or editing files (use the dedicated tools). A leading `cd dir` persists for later calls. Commands are non-interactive (stdin is closed). Use run_in_background for dev servers, watchers and anything that does not exit.',
      parameters: obj(
        {
          command: str('The command to run'),
          timeout: int('Timeout in seconds (default {timeout}, max 600)'),
          run_in_background: bool('Start without waiting for it to finish; read output with bash_output. You are told automatically when it exits.'),
        },
        ['command'],
      ),
    },
    async run(a, ctx) {
      const command = String(a.command).trim();
      if (!command) return err('Empty command.');
      const d = await ctx.permit({
        kind: 'bash',
        key: bashKey(command) ?? undefined,
        request: { tool: 'bash', title: a.run_in_background ? 'Komut (arka planda)' : 'Komut', command },
      });
      if (!d.allow) return denied(d);

      if (a.run_in_background) {
        const prep = applyCd(command, ctx.chat.cwd);
        if ('error' in prep) return err(prep.error);
        ctx.chat.cwd = prep.cwd;
        if (!prep.rest) return { content: `Working directory is now ${prep.cwd}` };
        const id = `bash_${++bgSeq}`;
        let proc: ChildProcess;
        try {
          proc = spawnShell(prep.rest, prep.cwd, ctx.shell, 'pipe', {}, sandboxDirs(ctx.chat));
        } catch (e) {
          return err((e as Error).message);
        }
        const b: Bg = { proc, out: '', dropped: 0, read: 0, code: null, command: prep.rest, chat: ctx.chat };
        const onData = (s: string) => {
          b.out += s;
          if (b.out.length > BG_KEEP * 1.5) {
            b.dropped += b.out.length - BG_KEEP;
            b.out = b.out.slice(-BG_KEEP);
          }
        };
        proc.stdout!.setEncoding('utf8').on('data', onData);
        proc.stderr!.setEncoding('utf8').on('data', onData);
        proc.on('error', e => {
          onData(String(e));
          b.code ??= 1;
        });
        proc.on('close', c => {
          b.code = c ?? -1;
          if (background.get(id) === b) taskDone(b.chat, id); // kill_shell ile durdurulan bildirilmez
        });
        background.set(id, b);
        const first = await readBg(b, 3000, ctx.signal);
        if (b.code !== null) reported(b.chat, id);
        return {
          content: `Started in background with id ${id}. ${bgStatus(b)}\nOutput so far:\n${clipMiddle(first, ctx.resultCap) || '(none)'}`,
          meta: { summary: `${id} ${b.code === null ? t('çalışıyor') : t('bitti (kod {0})', b.code)}`, isError: !!b.code },
        };
      }

      const timeout = Math.min(600, Math.max(1, Number(a.timeout) || ctx.timeoutSec));
      const r = await runCommand(command, ctx.chat.cwd, ctx.shell, timeout, ctx.signal, ctx.onOutput, sandboxDirs(ctx.chat));
      ctx.chat.cwd = r.cwd;
      let content = clipMiddle(r.output.trimEnd(), ctx.resultCap) || '(no output)';
      if (r.timedOut) content += `\n[Timed out after ${timeout}s; the process was killed. Use run_in_background for long-running commands.]`;
      else if (r.aborted) content += '\n[Interrupted by the user.]';
      else if (r.code) content += `\n[Exit code: ${r.code}]`;
      const n = r.output.trim() ? r.output.trimEnd().split('\n').length : 0;
      const summary = r.timedOut
        ? t('{0} sn zaman aşımı', timeout)
        : r.aborted
          ? 'Durduruldu'
          : r.code
            ? t('çıkış kodu {0}', r.code)
            : n
              ? t('{0} satır çıktı', n)
              : t('çıktı yok');
      return { content, meta: { summary, isError: r.timedOut || !!r.code } };
    },
  },

  bash_output: {
    def: {
      name: 'bash_output',
      description:
        'Get new output from a background command since the last check. Optionally send a line to its stdin first. To wait for a server to be ready or a build/test to finish, pass wait_for and/or timeout instead of running sleep. For a background subagent id (agent_N) it returns its status, or its report once finished; pass timeout to wait for it.',
      parameters: obj(
        {
          id: str('Background command or subagent id, e.g. bash_1 or agent_2'),
          stdin: str('Line to write to stdin'),
          wait_for: str('Regular expression (case-insensitive): wait until new output matches it, e.g. "ready|listening on|error"'),
          timeout: int('Seconds to wait for wait_for or, without it, for the command to exit (default {timeout}, max 600)'),
        },
        ['id'],
      ),
    },
    async run(a, ctx) {
      const id = String(a.id),
        b = background.get(id),
        task = agentTasks.get(id);
      if (task) {
        const wait = a.timeout !== undefined ? Math.min(600, Math.max(1, Number(a.timeout) || ctx.timeoutSec)) : 0;
        if (!task.result && wait) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const stop = new Promise<void>(res => {
            timer = setTimeout(res, wait * 1000);
            ctx.signal.addEventListener('abort', () => res(), { once: true });
          });
          await Promise.race([task.done, stop]);
          clearTimeout(timer);
        }
        if (!task.result)
          return {
            content: `Status: running (subagent ${task.name}: ${task.description})${wait ? ` after waiting ${wait}s` : ''}. Its report will be delivered to you automatically when it finishes.`,
            meta: { summary: t('alt ajan çalışıyor') },
          };
        reported(task.chat, id);
        return {
          content: `Status: ${task.result.meta?.isError ? 'failed' : 'finished'}.\n${clipMiddle(task.result.content, ctx.resultCap)}`,
          meta: { summary: task.result.meta?.summary ?? 'bitti', isError: task.result.meta?.isError },
        };
      }
      if (!b) return err(`No background task with id ${id}. Known: ${[...background.keys(), ...agentTasks.keys()].join(', ') || 'none'}`);
      let re: RegExp | undefined;
      if (a.wait_for) {
        try {
          re = new RegExp(String(a.wait_for), 'im');
        } catch (e) {
          return err(`wait_for is not a valid regular expression: ${(e as Error).message}`);
        }
      }
      const wait = re || a.timeout !== undefined ? Math.min(600, Math.max(1, Number(a.timeout) || ctx.timeoutSec)) : 0;
      if (a.stdin !== undefined && b.code === null) b.proc.stdin?.write(`${a.stdin}\n`);
      const text = await readBg(b, wait ? wait * 1000 : a.stdin !== undefined ? 1500 : 300, ctx.signal, re);
      if (b.code !== null) reported(b.chat, id);
      const matched = !!re?.test(text);
      const note = matched
        ? `Matched /${a.wait_for}/.`
        : wait && b.code === null
          ? `Still running after waiting ${wait}s${re ? ` (no match for /${a.wait_for}/)` : ''}.`
          : '';
      return {
        content: `${bgStatus(b)}${note ? ` ${note}` : ''}\n${clipMiddle(text, ctx.resultCap) || '(no new output)'}`,
        meta: { summary: matched ? t('eşleşti') : b.code !== null ? t('bitti (kod {0})', b.code) : wait ? t('{0} sn doldu, çalışıyor', wait) : t('çalışıyor') },
      };
    },
  },

  kill_shell: {
    def: {
      name: 'kill_shell',
      description: 'Stop a background command or background subagent.',
      parameters: obj({ id: str('Background command or subagent id') }, ['id']),
    },
    async run(a, ctx) {
      if (!stopTask(ctx.chat, String(a.id))) return err(`No background task with id ${a.id}.`);
      return { content: `Stopped ${a.id}.`, meta: { summary: 'Durduruldu' } };
    },
  },

  todo_write: {
    def: {
      name: 'todo_write',
      description:
        'Create or update the task list for the current work. Use it for tasks with 3 or more steps. Keep exactly one item in_progress while working and mark items completed as soon as they are done. Always send the full list.',
      parameters: obj(
        {
          todos: {
            type: 'array',
            items: obj({ content: str('Task description'), status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] } }, ['content', 'status']),
          },
        },
        ['todos'],
      ),
    },
    async run(a, ctx) {
      const list = typeof a.todos === 'string' ? JSON.parse(a.todos) : a.todos;
      if (!Array.isArray(list)) return err('todos must be an array.');
      const todos: Todo[] = list
        .map((t: any) => ({
          content: String(t?.content ?? t?.task ?? ''),
          status: ['pending', 'in_progress', 'completed'].includes(t?.status) ? t.status : 'pending',
        }))
        .filter((t: Todo) => t.content);
      ctx.chat.todos = todos;
      const done = todos.filter(t => t.status === 'completed').length;
      return { content: 'Todo list updated. Keep it current as you work.', meta: { summary: t('{0}/{1} tamamlandı', done, todos.length), todos } };
    },
  },

  web_fetch: {
    def: {
      name: 'web_fetch',
      description: 'Fetch a web page or text resource by URL and return it as plain text.',
      parameters: obj({ url: str('Full http(s) URL') }, ['url']),
    },
    async run(a, ctx) {
      let url: URL;
      try {
        url = new URL(String(a.url));
      } catch {
        return err('Invalid URL.');
      }
      if (!/^https?:$/.test(url.protocol)) return err('Only http and https URLs are supported.');
      const d = await ctx.permit({
        kind: 'fetch',
        key: `fetch:${url.hostname}`,
        request: { tool: 'web_fetch', title: t('Web sayfası: {0}', url.hostname), url: url.href },
      });
      if (!d.allow) return denied(d);
      const res = await fetch(url, {
        headers: { 'User-Agent': UA, Accept: 'text/html,text/plain,application/json;q=0.9,*/*;q=0.5' },
        signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(20_000)]),
      });
      const type = res.headers.get('content-type') ?? '';
      if (!/text|json|xml|javascript/.test(type)) return err(`Unsupported content type: ${type || 'unknown'}`);
      const body = await res.text();
      const text = /html/.test(type) ? htmlToText(body, res.url) : body;
      const head = res.ok ? '' : `[HTTP ${res.status}]\n`;
      return {
        content: head + clipMiddle(text, ctx.resultCap),
        meta: { summary: `${res.status}, ${Math.round(text.length / 1000)} KB metin`, isError: !res.ok },
      };
    },
  },

  browser: {
    mutating: true, // tıklama/yazma sayfada iş yapabilir (form gönderme)
    def: {
      name: 'browser',
      description: `Control the built-in browser panel (the user sees it), e.g. to check a web UI on the dev server you started, or to show an HTML file you wrote (simulation, animation, game, chart, visual demo). Actions:
- open: load url, or a project file given as path (live preview: no server needed, ES modules/fetch/relative files work, the panel reloads by itself when files in that folder change), and return a snapshot
- snapshot: URL, title, numbered interactive elements and the visible page text
- click: click element ref from the latest snapshot
- type: replace the value of element ref with text; submit=true presses Enter
- console: console messages and load errors since the last check
- eval: run JavaScript in the page and return the value of the last expression (promises are awaited)
{screenshot}click and type return the new snapshot. Refs change when the page changes; take a new snapshot if a ref is not found.`,
      parameters: obj(
        {
          action: { type: 'string', enum: ['open', 'snapshot', 'click', 'type', 'console', 'eval', 'screenshot'], description: 'What to do' },
          url: str('open: full http(s) URL, e.g. http://localhost:5173'),
          path: str('open: an HTML (or SVG) file in the workspace to preview instead of url, e.g. sim/index.html'),
          ref: int('click/type: element number from the snapshot'),
          text: str('type: text to enter'),
          submit: bool('type: press Enter after typing'),
          script: str('eval: JavaScript to run in the page'),
        },
        ['action'],
      ),
    },
    async run(a, ctx) {
      if (!ctx.browser) return err('The browser is not available here.');
      if (a.action === 'open' && a.path) {
        const abs = resolvePath(ctx, a.path);
        if (!inWorkspace(ctx.chat, abs)) return err(`${a.path} is outside the workspace; only workspace files can be previewed.`);
        if (!fsSync.existsSync(abs)) return err(`${a.path} does not exist. Write the file first.`);
        a = { ...a, path: abs, url: undefined };
      } else if (a.action === 'open') {
        let url: URL;
        try {
          url = new URL(String(a.url));
        } catch {
          return err('open needs a full http(s) URL.');
        }
        if (!/^https?:$/.test(url.protocol)) return err('Only http and https URLs are supported.');
        // ponytail: izin yalnız open'da; sayfadaki bağlantıyla başka siteye geçilirse sorulmaz.
        if (!isLocalHost(url.hostname)) {
          const d = await ctx.permit({
            kind: 'fetch',
            key: `fetch:${url.hostname}`,
            request: { tool: 'browser', title: t('Tarayıcı: {0}', url.hostname), url: url.href },
          });
          if (!d.allow) return denied(d);
        }
      }
      const r = await ctx.browser.run(a, ctx.signal, ctx.resultCap);
      return { content: r.isError ? `Error: ${r.text}` : r.text, images: r.image ? [r.image] : undefined, meta: { isError: r.isError, summary: r.summary } };
    },
  },

  codebase_search: {
    def: {
      name: 'codebase_search',
      description: `Semantic code search: finds code by meaning rather than exact text, across the project and workspace folders.
Use it when you don't know the exact names, e.g. "where are user sessions persisted?" or "retry logic for HTTP requests". Use grep for exact strings or symbol names.
Returns the best-matching file regions with line ranges and their code. The index updates itself; the first search in a large project can take a while.`,
      parameters: obj({ query: str('What the code does, in natural language'), max_results: int('Number of regions to return (default 6, max 15)') }, [
        'query',
      ]),
    },
    async run(a, ctx) {
      if (!ctx.semantic) return err('Semantic search is not configured (Settings → Agent → embedding model).');
      const roots = [ctx.chat.root, ...(ctx.chat.dirs ?? [])];
      for (const r of roots) {
        const blocked = await allowRead(ctx, r);
        if (blocked) return blocked;
      }
      const indexes = [];
      for (const root of roots) {
        const idx = await semanticRefresh(
          ctx.semantic,
          root,
          await listProjectFiles(root),
          (d, total) => ctx.onOutput?.(t('İndeksleniyor ({0}): {1}/{2} parça', path.basename(root), d, total)),
          ctx.signal,
        );
        indexes.push({ root, idx });
      }
      const k = Math.min(15, Math.max(1, Number(a.max_results) || 6));
      const hits = await semanticSearch(ctx.semantic, indexes, String(a.query), k, ctx.signal);
      if (!hits.length) return { content: 'No indexed code found.', meta: { summary: t('Sonuç yok') } };
      const parts = await Promise.all(
        hits.map(async h => {
          const abs = path.join(h.root, h.path);
          const lines = (await fs.readFile(abs, 'utf-8').catch(() => '')).split(/\r?\n/).slice(h.start - 1, h.end);
          return `${relOf(ctx, abs)}:${h.start}-${h.end} (score ${h.score.toFixed(2)})\n${lines.map((l, i) => `${h.start + i}\t${l}`).join('\n')}`;
        }),
      );
      return { content: parts.join('\n\n'), meta: { summary: t('{0} bölge', hits.length) } };
    },
  },
  web_search: {
    def: {
      name: 'web_search',
      description: 'Search the web and return the top results (title, URL, snippet). Use web_fetch to read a result.',
      parameters: obj({ query: str('Search query') }, ['query']),
    },
    async run(a, ctx) {
      const results = await webSearch(String(a.query), ctx.search ?? {}, AbortSignal.any([ctx.signal, AbortSignal.timeout(15_000)]));
      if (!results.length) return { content: 'No results (the search engine may have rate-limited the request).', meta: { summary: t('Sonuç yok') } };
      return {
        content: results.map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}\n   ${r.snippet}`).join('\n\n'),
        meta: { summary: t('{0} sonuç', results.length) },
      };
    },
  },

  skill: {
    def: {
      name: 'skill',
      description:
        'Load a skill listed under "# Skills" in the system prompt and get its instructions. Call it as soon as a skill matches the task, then follow the instructions it returns.',
      parameters: obj({ name: str('Skill name'), arguments: str('Arguments for the skill, if any') }, ['name']),
    },
    async run(a, ctx) {
      const name = String(a.name).replace(/^\//, '');
      const skills = ctx.chat.skills?.filter(s => s.model) ?? [];
      const s = skills.find(s => s.name === name);
      if (!s) return err(`Unknown skill "${name}". Available skills: ${skills.map(s => s.name).join(', ') || 'none'}`);
      return { content: await skillText(s, String(a.arguments ?? '').trim(), ctx), meta: { summary: s.name } };
    },
  },

  cron_create: {
    def: {
      name: 'cron_create',
      description:
        'Schedule a prompt to run in this chat later or repeatedly, e.g. check a build every 10 minutes or remind the user at a set time. The prompt runs as if the user sent it, only when the chat is idle (if you are busy, it waits until your turn ends). Uses a 5-field cron expression in the user local time zone: minute hour day-of-month month day-of-week. Examples: "*/10 * * * *" every 10 minutes, "30 14 * * *" daily at 14:30, "0 9 * * 1-5" weekdays at 9:00, "15 16 5 10 *" once on Oct 5 at 16:15 (with recurring: false). For a relative time like "in 5 minutes", call cron_list first to get the current local time. Recurring jobs expire after 7 days; all jobs end when the app closes.',
      parameters: obj(
        {
          cron: str('5-field cron expression in local time'),
          prompt: str('The prompt to run at each fire time; write it as the user would, self-contained'),
          recurring: bool('Repeat on every match (default true); false fires once at the next match and deletes the job'),
        },
        ['cron', 'prompt'],
      ),
    },
    async run(a, ctx) {
      const job = addCron(ctx.chat, String(a.cron ?? ''), String(a.prompt ?? ''), a.recurring !== false);
      if (typeof job === 'string') return err(job);
      return { content: `Scheduled ${cronLine(job)}`, meta: { summary: `${job.id} · ${job.cron}` } };
    },
  },

  cron_list: {
    def: { name: 'cron_list', description: 'List the scheduled prompts in this chat and show the current local time.', parameters: obj({}, []) },
    async run(_a, ctx) {
      const jobs = ctx.chat.crons;
      return {
        content: `Current local time: ${fmtTime(new Date())}.\n${jobs.length ? jobs.map(cronLine).join('\n') : 'No scheduled prompts.'}`,
        meta: { summary: t('{0} zamanlanmış', jobs.length) },
      };
    },
  },

  cron_delete: {
    def: {
      name: 'cron_delete',
      description: 'Delete a scheduled prompt by id.',
      parameters: obj({ id: str('Job id from cron_create or cron_list, e.g. cron_3') }, ['id']),
    },
    async run(a, ctx) {
      const i = ctx.chat.crons.findIndex(j => j.id === String(a.id));
      if (i < 0) return err(`No scheduled prompt with id ${a.id}. Existing: ${ctx.chat.crons.map(j => j.id).join(', ') || 'none'}`);
      ctx.chat.crons.splice(i, 1);
      return { content: `Deleted ${a.id}.`, meta: { summary: 'Silindi' } };
    },
  },

  agent: {
    def: {
      name: 'agent',
      description:
        'Launch a subagent that works on a self-contained task with its own fresh context and returns only its final report: broad codebase searches, research, or multi-step work whose details you do not need to keep. For independent tasks, call agent several times in the same response: they run in parallel. The subagent does not see this conversation, so give it the full task and say exactly what to report back. Available agents:\n{agents}',
      parameters: obj(
        {
          description: str('Short (3-5 word) description of the task'),
          prompt: str('The complete task for the subagent'),
          subagent_type: str('Agent name from the list (default: general-purpose)'),
          run_in_background: bool(
            'Return immediately and keep working; its report is delivered to you automatically when it finishes (do not poll). Use for long tasks you do not need the result of right away.',
          ),
        },
        ['description', 'prompt'],
      ),
    },
    async run(a, ctx) {
      if (!ctx.subagent) return err('Subagents cannot launch other subagents.');
      return ctx.subagent(String(a.subagent_type || 'general-purpose'), String(a.prompt), String(a.description), !!a.run_in_background);
    },
  },

  ask_user: {
    def: {
      name: 'ask_user',
      description:
        'Ask the user 1-4 multiple-choice questions and wait for the answers. Use it when you need a decision only the user can make (requirements, preferences, a choice between approaches) and the code cannot tell you. Do not use it to ask permission for an action (tools ask for that themselves) or for plan approval (use exit_plan_mode). The user can always type their own answer instead of picking an option.',
      parameters: obj(
        {
          questions: {
            type: 'array',
            minItems: 1,
            maxItems: 4,
            items: obj(
              {
                question: str('The full question, ending with a question mark'),
                header: str('Very short label, at most 12 characters'),
                options: {
                  type: 'array',
                  minItems: 2,
                  maxItems: 4,
                  items: obj({ label: str('Option text, 1-5 words'), description: str('What choosing it means') }, ['label']),
                },
                multi_select: bool('Allow choosing several options (default false)'),
              },
              ['question', 'options'],
            ),
          },
        },
        ['questions'],
      ),
    },
    async run(a, ctx) {
      const qs = userQuestions(a.questions);
      if (!qs) return err('questions must be a list of 1-4 questions, each with a question and 2-4 options.');
      const d = await ctx.permit({
        kind: 'question',
        request: { tool: 'ask_user', title: qs.length > 1 ? t('Ajanın soruları') : t('Ajanın sorusu'), questions: qs },
      });
      if (!d.allow || d.answers?.length !== qs.length) {
        return {
          content: `The user did not answer${d.feedback ? ` and said: ${d.feedback}` : ''}. Do not ask the same questions again; continue with your best judgment or explain what you need.`,
          meta: { summary: t('Cevaplanmadı') },
        };
      }
      return {
        content: `The user answered: ${qs.map((q, i) => `"${q.question}" = "${d.answers![i]}"`).join(', ')}. Continue with these answers in mind.`,
        meta: { summary: d.answers.join(' · ') },
      };
    },
  },

  exit_plan_mode: {
    def: {
      name: 'exit_plan_mode',
      description:
        'Present your implementation plan to the user for approval and leave plan mode. Call it once your research is done. The plan should be concise markdown: the concrete steps and the files to change.',
      parameters: obj({ plan: str('The plan, in markdown') }, ['plan']),
    },
    async run(a, ctx) {
      const d = await ctx.permit({ kind: 'plan', request: { tool: 'exit_plan_mode', title: t('Plan onayı'), plan: String(a.plan) } });
      if (!d.allow) {
        return d.feedback
          ? {
              content: `The user wants changes to the plan: ${d.feedback}\nRevise the plan and call exit_plan_mode again.`,
              meta: { summary: t('Değişiklik istendi') },
            }
          : denied(d);
      }
      ctx.setMode(d.mode ?? 'default');
      return {
        content: 'The user approved the plan. Plan mode is off; start implementing it now, keeping the todo list current.',
        meta: { summary: t('Onaylandı') },
      };
    },
  },
};

/** ask_user girdisi: küçük modeller listeyi metin olarak ya da seçenekleri düz metin dizisi olarak gönderebilir. */
export function userQuestions(raw: unknown): UserQuestion[] | null {
  let list = raw;
  if (typeof list === 'string') {
    try {
      list = JSON.parse(list);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(list) || !list.length || list.length > 4) return null;
  const qs: UserQuestion[] = [];
  for (const q of list) {
    const options = (Array.isArray(q?.options) ? q.options : [])
      .map((o: any) =>
        typeof o === 'string' ? { label: o } : { label: String(o?.label ?? ''), description: o?.description ? String(o.description) : undefined },
      )
      .filter((o: { label: string }) => o.label.trim());
    if (typeof q?.question !== 'string' || !q.question.trim() || options.length < 2) return null;
    qs.push({
      question: q.question.trim(),
      header: q.header ? String(q.header).slice(0, 20) : undefined,
      options: options.slice(0, 4),
      multiSelect: !!(q.multi_select ?? q.multiSelect),
    });
  }
  return qs;
}

type SearchHit = { title: string; url: string; snippet: string };

/** Seçili arka uçla arar. SearXNG ve Brave JSON döner; hata durumunda nedeni modele söylenir. */
export async function webSearch(q: string, s: SearchConfig, signal: AbortSignal): Promise<SearchHit[]> {
  const qs = encodeURIComponent(q);
  if (s.provider === 'searxng') {
    if (!s.url?.trim()) throw new Error('SearXNG address is not set (Settings → Agent).');
    const res = await fetch(`${s.url.trim().replace(/\/+$/, '')}/search?q=${qs}&format=json`, { signal });
    if (!res.ok) throw new Error(`SearXNG HTTP ${res.status} (is the json format enabled in settings.yml?)`);
    const j = (await res.json()) as { results?: { title?: string; url?: string; content?: string }[] };
    return (j.results ?? []).slice(0, 6).map(r => ({ title: r.title ?? '', url: r.url ?? '', snippet: r.content ?? '' }));
  }
  if (s.provider === 'brave') {
    if (!s.key?.trim()) throw new Error('Brave Search API key is not set (Settings → Agent).');
    const res = await fetch(`https://api.search.brave.com/res/v1/web/search?q=${qs}&count=6`, {
      headers: { Accept: 'application/json', 'X-Subscription-Token': s.key.trim() },
      signal,
    });
    if (!res.ok) throw new Error(`Brave Search HTTP ${res.status}`);
    const j = (await res.json()) as { web?: { results?: { title?: string; url?: string; description?: string }[] } };
    const clean = (t = '') => decodeEntities(t.replace(/<[^>]+>/g, ''));
    return (j.web?.results ?? []).slice(0, 6).map(r => ({ title: clean(r.title), url: r.url ?? '', snippet: clean(r.description) }));
  }
  const res = await fetch(`https://html.duckduckgo.com/html/?q=${qs}`, { headers: { 'User-Agent': UA }, signal });
  return parseDuckDuckGo(await res.text());
}

export function parseDuckDuckGo(html: string): { title: string; url: string; snippet: string }[] {
  const results: { title: string; url: string; snippet: string }[] = [];
  const re = /<a([^>]*class="result__a"[^>]*)>([\s\S]*?)<\/a>/g;
  let m;
  while ((m = re.exec(html)) && results.length < 6) {
    const href = decodeEntities(/href="([^"]*)"/.exec(m[1])?.[1] ?? '');
    let url = href;
    try {
      url = new URL(href, 'https://duckduckgo.com').searchParams.get('uddg') ?? href;
    } catch {
      /* olduğu gibi */
    }
    if (!url || /duckduckgo\.com\/y\.js/.test(url)) continue; // reklam
    const rest = html.slice(re.lastIndex, re.lastIndex + 4000);
    const snip = /class="result__snippet"[^>]*>([\s\S]*?)<\/(a|td|div)>/.exec(rest)?.[1] ?? '';
    const clean = (s: string) =>
      decodeEntities(s.replace(/<[^>]+>/g, ''))
        .replace(/\s+/g, ' ')
        .trim();
    results.push({ title: clean(m[2]), url, snippet: clean(snip) });
  }
  return results;
}

/** edit_file'ın saf kısmı: satır sonlarını LF'ye çevirip karşılaştırır, dosyanın kendi satır sonunu korur. */
export function applyEdit(
  raw: string,
  oldStr: string,
  newStr: string,
  all: boolean,
): { text: string; startLine: number; removed: string[]; added: string[]; count: number } | { error: string } {
  const crlf = raw.includes('\r\n');
  const text = raw.replace(/\r\n/g, '\n');
  let o = oldStr.replace(/\r\n/g, '\n'),
    n = newStr.replace(/\r\n/g, '\n');
  if (!o) return { error: 'old_string is empty. Use write_file to create or overwrite a file.' };
  if (o === n) return { error: 'old_string and new_string are identical.' };
  let count = text.split(o).length - 1;
  if (!count) {
    // Model read_file'daki "12<TAB>" ön ekini de kopyalamış olabilir.
    const strip = (s: string) => s.replace(/^\s*\d+\t/gm, '');
    if (/^\s*\d+\t/m.test(o) && (count = text.split(strip(o)).length - 1)) {
      o = strip(o);
      n = strip(n);
    }
  }
  if (!count)
    return {
      error:
        'old_string was not found in the file. It must match exactly, including whitespace and indentation. Read the file again to get the current content.',
    };
  if (count > 1 && !all) return { error: `old_string matches ${count} places. Include more surrounding lines to make it unique, or set replace_all to true.` };
  const i = text.indexOf(o);
  const next = all ? text.split(o).join(n) : text.slice(0, i) + n + text.slice(i + o.length);
  // Modelin bağlam için tekrarladığı baş/son satırlar değişiklik sayılmaz (diff ve +/- sayısı yalnız gerçek farkı gösterir).
  const removed = o.split('\n'),
    added = n.split('\n');
  let pre = 0,
    suf = 0;
  while (pre < removed.length && pre < added.length && removed[pre] === added[pre]) pre++;
  while (suf < removed.length - pre && suf < added.length - pre && removed[removed.length - 1 - suf] === added[added.length - 1 - suf]) suf++;
  return {
    text: crlf ? next.replace(/\n/g, '\r\n') : next,
    startLine: text.slice(0, i).split('\n').length + pre,
    removed: removed.slice(pre, removed.length - suf),
    added: added.slice(pre, added.length - suf),
    count,
  };
}

/** "Oturum boyunca izin ver" anahtarı: ilk iki kelime (npm run/exec'te üç). Birleşik komutlar her seferinde sorulur. */
export function bashKey(command: string): string | null {
  const c = command.trim();
  if (!c || /[;&|<>`\n]|\$\(/.test(c)) return null;
  const t = c.split(/\s+/);
  if (t[1]?.startsWith('-')) return c; // bayraklı komutta tamamı: "rm -rf x" onayı tüm rm'lere, "node -e …" tüm node'a yaymasın
  const n = t[1] ? (['run', 'exec', 'run-script'].includes(t[1]) && t[2] ? 3 : 2) : 1;
  return t.slice(0, n).join(' ');
}

const SKILL_CMD = /(^|\s)!`([^`\n]+)`/g;

/** Skill metni; !`komut` yer tutucuları bash izniyle çalıştırılıp çıktılarıyla değiştirilir (Claude Code gibi). */
export async function skillText(s: Skill, args: string, ctx: ToolContext): Promise<string> {
  const text = await skillPrompt(s, args);
  const outputs: string[] = [];
  for (const [, , cmd] of text.matchAll(SKILL_CMD)) {
    const d = await ctx.permit({ kind: 'bash', key: bashKey(cmd) ?? undefined, request: { tool: 'bash', title: `/${s.name} skill komutu`, command: cmd } });
    outputs.push(
      d.allow
        ? clipMiddle((await runCommand(cmd, ctx.chat.cwd, ctx.shell, ctx.timeoutSec, ctx.signal, undefined, sandboxDirs(ctx.chat))).output.trim(), 8000)
        : '[the user denied this command]',
    );
  }
  let i = 0;
  return text.replace(SKILL_CMD, (_, pre) => pre + outputs[i++]);
}

/** agents: agent aracı ve açıklamasındaki liste; verilmezse (alt ajanlarda) araç yok.
 * browser: 'vision' ekran görüntüsü eylemini de açar (model görsel anlıyorsa). */
export function toolDefs(
  shell: Shell,
  mode: PermissionMode,
  timeoutSec: number,
  skills = false,
  lsp = false,
  agents?: AgentDef[],
  browser: false | 'text' | 'vision' = false,
): ToolDef[] {
  return [
    ...Object.values(TOOLS)
      .filter(
        t =>
          (mode === 'plan' ? !t.mutating : t.def.name !== 'exit_plan_mode') &&
          (skills || t.def.name !== 'skill') &&
          (lsp || t.def.name !== 'lsp') &&
          (agents?.length || t.def.name !== 'agent') &&
          (browser || t.def.name !== 'browser'),
      )
      .map(t =>
        t.def.name === 'agent'
          ? { ...t.def, description: t.def.description.replace('{agents}', agents!.map(a => `- ${a.name}: ${a.description}`).join('\n')) }
          : t.def.name === 'browser'
            ? browserDef(t.def, browser === 'vision')
            : t.def.name !== 'bash' && t.def.name !== 'bash_output'
              ? t.def
              : {
                  ...t.def,
                  description: t.def.description.replace('{shell}', shellLabel(shell)),
                  parameters: JSON.parse(JSON.stringify(t.def.parameters).replace('{timeout}', String(timeoutSec))),
                },
      ),
    ...mcpToolDefs(mode),
  ];
}

function browserDef(def: ToolDef, vision: boolean): ToolDef {
  const p = JSON.parse(JSON.stringify(def.parameters));
  if (!vision) p.properties.action.enum = p.properties.action.enum.filter((x: string) => x !== 'screenshot');
  return {
    ...def,
    parameters: p,
    description: def.description.replace('{screenshot}', vision ? '- screenshot: image of the visible page (layout, colors, visual bugs)\n' : ''),
  };
}

/** Ertelenmiş MCP araçlarını arar ve yükler (Claude Code: ToolSearch). Açıklamadaki liste turnSetup'ta doldurulur. */
const TOOL_SEARCH: Tool = {
  def: {
    name: 'tool_search',
    description: `Load deferred MCP tools. The tools below are available but only their names are shown; their descriptions and parameters arrive when you load them. Search by keywords (e.g. "github issue"), or load exact tools with "select:name1,name2". You can also call a listed tool directly by name.
Deferred tools:
{tools}`,
    parameters: obj(
      { query: str('Keywords, or "select:<tool name>,<tool name>"'), max_results: int('Maximum tools to load for a keyword search (default 5)') },
      ['query'],
    ),
  },
  async run(a, ctx) {
    const all = ctx.chat.mcpDeferred ?? [];
    const q = String(a.query).trim();
    let hits: ToolDef[];
    if (/^select:/i.test(q)) {
      const names = q
        .slice(7)
        .split(',')
        .map(n => n.trim());
      hits = all.filter(t => names.includes(t.name));
    } else {
      const words = q
        .toLowerCase()
        .split(/[\s_]+/)
        .filter(Boolean);
      // Araç adı > açıklama > sunucu adı; sunucu adı her aracında geçtiği için en iyinin yarısına ulaşmayanlar atılır.
      const score = (t: ToolDef) => {
        const [, server = '', tool = t.name] = t.name.toLowerCase().split('__');
        return words.reduce((n, w) => n + (tool.includes(w) ? 3 : t.description.toLowerCase().includes(w) ? 2 : server.includes(w) ? 1 : 0), 0);
      };
      const ranked = all
        .map(t => [t, score(t)] as const)
        .filter(([, n]) => n > 0)
        .sort((x, y) => y[1] - x[1]);
      hits = ranked
        .filter(([, n]) => n * 2 >= ranked[0][1])
        .slice(0, Math.min(Number(a.max_results) || 5, 20))
        .map(([t]) => t);
    }
    if (!hits.length) return { content: `No deferred tool matched "${q}".`, meta: { summary: t('Eşleşme yok') } };
    const loaded = (ctx.chat.mcpLoaded ??= new Set());
    for (const t of hits) loaded.add(t.name);
    return {
      content: `Loaded ${hits.length} tool(s); call them directly from now on:\n${hits.map(t => JSON.stringify(t)).join('\n')}`,
      meta: { summary: hits.map(t => t.name).join(', ') },
    };
  },
};

export const toolSearchDef = (deferred: ToolDef[]): ToolDef => ({
  ...TOOL_SEARCH.def,
  description: TOOL_SEARCH.def.description.replace('{tools}', deferred.map(t => t.name).join('\n')),
});

/** MCP aracı: her çağrı onaylanır ("oturum boyunca" izni araç bazında); kaynak okuma araçları sormaz. */
async function runMcp(call: ToolCall, ctx: ToolContext): Promise<ToolResult> {
  const tool = mcpTool(call.name);
  if (!tool) return err(`MCP server for "${call.name}" is not connected.`);
  if (tool.ask) {
    const d = await ctx.permit({
      // Geri alınamaz diye işaretli araçta "oturum boyunca izin ver" sunulmaz.
      kind: 'mcp',
      key: tool.destructive ? undefined : call.name,
      readOnly: tool.readOnly,
      request: {
        tool: call.name,
        title: `MCP: ${tool.server} → ${tool.tool}${tool.destructive ? t(' (geri alınamaz)') : ''}`,
        command: JSON.stringify(call.args, null, 2),
      },
    });
    if (!d.allow) return denied(d);
  }
  const r = await tool.run(call.args, ctx.signal, ctx.timeoutSec);
  const vision = !!ctx.browser?.vision && r.images.length > 0;
  const text = r.images.length && !vision ? `${r.text}\n[the images were not sent: vision is off for this model]` : r.text;
  const first = r.text.trim().split('\n')[0].slice(0, 80);
  return { content: clipMiddle(text, ctx.resultCap), images: vision ? r.images : undefined, meta: { isError: r.isError || undefined, summary: first } };
}

/** Çağrı çalıştırılamıyorsa sebebi: bilinmeyen araç, bozuk JSON ya da eksik zorunlu parametre. */
export function callProblem(call: ToolCall, available: ToolDef[], deferred?: ToolDef[]): string | null {
  // Ertelenmiş araç adıyla doğrudan çağrılabilir; zorunlu parametreleri yine denetlenir.
  const def = available.find(t => t.name === call.name) ?? deferred?.find(t => t.name === call.name);
  if (!def)
    return `Tool "${call.name}" is not available${TOOLS[call.name] ? ' in the current mode' : ''}. Available tools: ${available.map(t => t.name).join(', ')}`;
  if (call.args.__invalid !== undefined) return `The arguments were not valid JSON: ${String(call.args.__invalid).slice(0, 300)}`;
  const missing = ((def.parameters as { required?: string[] }).required ?? []).filter(k => call.args[k] === undefined || call.args[k] === null);
  return missing.length ? `Missing required parameter(s): ${missing.join(', ')}` : null;
}

export async function runTool(call: ToolCall, ctx: ToolContext, available: ToolDef[]): Promise<ToolResult> {
  const tool = TOOLS[call.name] ?? (call.name === 'tool_search' ? TOOL_SEARCH : undefined);
  const problem = callProblem(call, available, ctx.chat.mcpDeferred);
  if (problem) return err(problem);
  if (!available.some(t => t.name === call.name)) (ctx.chat.mcpLoaded ??= new Set()).add(call.name);
  try {
    return tool ? await tool.run(call.args, ctx) : await runMcp(call, ctx);
  } catch (e) {
    if (ctx.signal.aborted) return err('Interrupted by the user.', 'Durduruldu');
    return err((e as Error)?.message ?? String(e));
  }
}

/** Kontrol noktaları diske: uygulama yeniden açılınca da kod geri alınabilsin. Boşsa dosya silinir. */
// ponytail: dosyaların özgün hali base64 JSON'da; çok büyük/ikili dosyalarda ayrı blob deposu gerekir.
export async function saveCheckpoints(chat: ChatState, file: string): Promise<void> {
  if (!chat.checkpoints.some(c => c.files.size)) {
    await fs.rm(file, { force: true });
    return;
  }
  const data = chat.checkpoints.map(c => ({ messageId: c.messageId, files: [...c.files].map(([abs, b]) => [abs, b?.toString('base64') ?? null]) }));
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(data));
}

export async function loadCheckpoints(chat: ChatState, file: string): Promise<void> {
  let data: { messageId: string; files: [string, string | null][] }[];
  try {
    data = JSON.parse(await fs.readFile(file, 'utf-8'));
  } catch {
    return;
  } // yok ya da bozuk
  chat.checkpoints = data.map(c => ({
    messageId: c.messageId,
    files: new Map(c.files.map(([abs, b]) => [abs, b === null ? null : Buffer.from(b, 'base64')])),
  }));
}

/** Zaman çizelgesi: kullanıcı mesajı başına (sırayla) ajanın değiştirdiği dosyalar, köke göre. */
export const checkpointFiles = (chat: ChatState): { messageId: string; files: string[] }[] =>
  chat.checkpoints.map(c => ({
    messageId: c.messageId,
    files: [...c.files.keys()].map(abs => (isInside(chat.root, abs) ? toPosix(path.relative(chat.root, abs)) : abs)),
  }));

/** Satır içi inceleme tabanı: dosyayı değiştiren son mesajdan önceki hâli (null = ajan oluşturdu); ikili ve bilinmeyen dosyalar atlanır. */
export function turnBase(chat: ChatState, paths: string[]): { path: string; text: string | null }[] {
  const norm = (p: string) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  return paths.flatMap(p => {
    const k = norm(p);
    for (const cp of chat.checkpoints.toReversed())
      for (const [abs, b] of cp.files) if (norm(abs) === k) return b && isBinary(b) ? [] : [{ path: p, text: b && decode(b).text }];
    return [];
  });
}

/** Seçilen kullanıcı mesajından itibaren yapılan dosya değişikliklerini geri alır. */
export async function rewind(chat: ChatState, messageId: string): Promise<string[]> {
  const i = chat.checkpoints.findIndex(c => c.messageId === messageId);
  if (i < 0) return [];
  const restored = new Set<string>();
  for (const cp of chat.checkpoints.slice(i).reverse()) {
    for (const [abs, original] of cp.files) {
      if (original === null) await fs.rm(abs, { force: true });
      else {
        await fs.mkdir(path.dirname(abs), { recursive: true });
        await fs.writeFile(abs, original);
      }
      chat.reads.delete(abs);
      restored.add(isInside(chat.root, abs) ? toPosix(path.relative(chat.root, abs)) : abs);
    }
  }
  chat.checkpoints.splice(i);
  return [...restored];
}
