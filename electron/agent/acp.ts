// ACP (Agent Client Protocol): Claude Code, Codex, Gemini CLI, OpenCode… gibi dış ajanları Sagent sohbetinde çalıştırır.
// Sagent istemcidir: ajan süreci stdio'dan JSON-RPC konuşur. Oturum güncellemeleri Sagent mesajlarına, izin istekleri
// onay kartına çevrilir; dosya okuma/yazma diske gider (yazmalar kontrol noktasına girer, geri alınabilir).
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { spawn, type ChildProcess } from 'node:child_process';
import * as acp from '@agentclientprotocol/sdk';
import type { AgentEvent, EditDiff, Message, PermissionDecision, PermissionMode, PermissionRequest, ToolCall, ToolMeta } from '../../src/types.ts';
import { decode, encode, isInside, killTree, sandboxDirs, spawnShell, toPosix, type ChatState, type Shell } from './tools.ts';
import { sandboxed } from '../sandbox.ts';
import type { McpServerConfig } from './mcp.ts';
import { spawnExe, which } from './lsp.ts';
import { t } from '../i18n.ts';

export const REGISTRY_URL = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json';

/** Başlatılabilir ajan: kayıt defterinden ya da kullanıcının eklediği. */
export interface AcpAgent {
  id: string;
  name: string;
  description?: string;
  version?: string;
  cmd: string;
  args: string[];
  env?: Record<string, string>;
  /** İkili dağıtım: ilk kullanımda indirilip dir'e açılır; cmd dir'e göre. */
  download?: { url: string; sha256?: string; dir: string };
}

/** Kayıt defteri (registry.json) → bu platformda çalışabilen ajanlar. Önce npx, sonra ikili, sonra uvx. */
export function registryAgents(
  reg: any,
  installRoot: string,
  platform = `${process.platform === 'win32' ? 'windows' : process.platform}-${process.arch === 'x64' ? 'x86_64' : process.arch === 'arm64' ? 'aarch64' : process.arch}`,
): AcpAgent[] {
  const out: AcpAgent[] = [];
  for (const a of Array.isArray(reg?.agents) ? reg.agents : []) {
    if (typeof a?.id !== 'string' || !/^[\w.-]+$/.test(a.id)) continue;
    const base = { id: a.id, name: String(a.name || a.id), description: a.description, version: a.version };
    const d = a.distribution ?? {};
    const bin = d.binary?.[platform];
    if (d.npx?.package) out.push({ ...base, cmd: 'npx', args: ['-y', d.npx.package, ...(d.npx.args ?? [])], env: d.npx.env });
    else if (bin?.archive && bin.cmd) {
      const dir = path.join(installRoot, a.id, String(a.version || 'latest').replace(/[^\w.-]/g, '_'));
      out.push({ ...base, cmd: path.join(dir, bin.cmd), args: bin.args ?? [], env: bin.env, download: { url: bin.archive, sha256: bin.sha256, dir } });
    } else if (d.uvx?.package) out.push({ ...base, cmd: 'uvx', args: [d.uvx.package, ...(d.uvx.args ?? [])], env: d.uvx.env });
  }
  return out;
}

/** Ayarlar → Ajanlar: { "Ad": { "command": "...", "args": [...], "env": {...} } } (Zed agent_servers biçimi). */
export function customAgents(text: string | undefined): { agents: AcpAgent[]; error?: string } {
  if (!text?.trim()) return { agents: [] };
  let j: any;
  try {
    j = JSON.parse(text);
  } catch (e) {
    return { agents: [], error: t('Özel ajanlar okunamadı: {0}', (e as Error).message) };
  }
  if (!j || typeof j !== 'object' || Array.isArray(j))
    return { agents: [], error: t('Özel ajanlar bir nesne olmalı: { "Ad": { "command": "...", "args": [] } }') };
  const agents: AcpAgent[] = [];
  for (const [name, v] of Object.entries<any>(j)) {
    if (typeof v?.command !== 'string' || !v.command.trim()) return { agents, error: t('"{0}": command gerekli', name) };
    if (v.args !== undefined && !(Array.isArray(v.args) && v.args.every((x: unknown) => typeof x === 'string')))
      return { agents, error: t('"{0}": args metin listesi olmalı', name) };
    if (v.env !== undefined && !(v.env && typeof v.env === 'object' && Object.values(v.env).every(x => typeof x === 'string')))
      return { agents, error: t('"{0}": env metin değerli bir nesne olmalı', name) };
    agents.push({ id: `custom:${name}`, name, cmd: v.command, args: v.args ?? [], env: v.env });
  }
  return { agents };
}

// ---------- Kurulum ----------

/** Windows'ta System32'deki bsdtar (zip de açar); PATH'teki Git Bash GNU tar'ı "C:" yolunu uzak sunucu sanar. */
export const TAR = process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';

/** İkili dağıtımı indirir (sha256 varsa doğrular) ve açar; zaten kuruluysa bir şey yapmaz. */
export async function ensureInstalled(a: AcpAgent, status: (t: string) => void, signal?: AbortSignal): Promise<void> {
  const d = a.download;
  if (!d || fsSync.existsSync(a.cmd)) return;
  status(`${a.name} indiriliyor…`);
  const res = await fetch(d.url, { signal });
  if (!res.ok) throw new Error(`${a.name} indirilemedi: HTTP ${res.status} (${d.url})`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (d.sha256 && createHash('sha256').update(buf).digest('hex') !== d.sha256.toLowerCase())
    throw new Error(t('{0}: indirilen dosyanın sha256 özeti tutmuyor; kurulmadı.', a.name));
  const tmp = `${d.dir}.part`;
  await fs.rm(tmp, { recursive: true, force: true });
  await fs.mkdir(tmp, { recursive: true });
  const file = path.join(tmp, decodeURIComponent(path.basename(new URL(d.url).pathname)));
  await fs.writeFile(file, buf);
  if (/\.(zip|tar|tgz|tar\.gz|tar\.bz2|tar\.xz)$/i.test(file)) {
    status(t('{0} açılıyor…', a.name));
    // ponytail: Windows ve macOS'un tar'ı (bsdtar) zip de açar; GNU tar'lı Linux'ta zip için unzip gerekir.
    await new Promise<void>((ok, fail) => {
      const p = spawn(TAR, ['-xf', file, '-C', tmp], { windowsHide: true });
      let err = '';
      p.stderr.on('data', x => {
        err += x;
      });
      p.on('error', e => fail(new Error(t('{0} açılamadı: {1}', a.name, e.message))));
      p.on('exit', c => (c === 0 ? ok() : fail(new Error(t('{0} açılamadı (tar {1}): {2}', a.name, c, err.trim())))));
    });
    await fs.rm(file);
  } else await fs.rename(file, path.join(tmp, path.relative(d.dir, a.cmd))); // arşiv değil: doğrudan çalıştırılabilir dosya
  await fs.rm(d.dir, { recursive: true, force: true });
  await fs.rename(tmp, d.dir);
  if (process.platform !== 'win32') await fs.chmod(a.cmd, 0o755);
  if (!fsSync.existsSync(a.cmd)) throw new Error(t('{0}: arşivde {1} yok.', a.name, path.relative(d.dir, a.cmd)));
}

// ---------- Bağlantılar ----------

/** Bir koşudaki (prompt turu) olay alıcısı; oturum kimliğiyle bulunur. */
interface Turn {
  emit: (ev: AgentEvent) => void;
  ask: (req: PermissionRequest) => Promise<PermissionDecision>;
  getMode: () => PermissionMode;
  setMode: (m: PermissionMode) => void;
  signal: AbortSignal;
  onUpdate: (u: acp.SessionUpdate) => void;
  call: (id: string) => ToolCall | undefined;
}
interface Session {
  id: string;
  chat: ChatState;
  shell: Shell;
  turn?: Turn;
  modes?: acp.SessionModeState | null;
  seq: number;
}
/** Ajanın istediği komut (terminal/create). Bırakılınca (release) çıktısı tur sonuna kadar araç sonucunda gösterilmek üzere kalır. */
interface Term {
  sessionId: string;
  proc: ChildProcess;
  out: string;
  truncated: boolean;
  limit: number;
  exited: Promise<acp.TerminalExitStatus>;
  status?: acp.TerminalExitStatus;
  released?: boolean;
}
interface Conn {
  agent: AcpAgent;
  proc: ChildProcess;
  conn: acp.ClientSideConnection;
  init: acp.InitializeResponse;
  stderr: string;
  dead?: string;
  sessions: Map<string, Session>;
  terminals: Map<string, Term>;
  died: Promise<never>;
}

const conns = new Map<string, Promise<Conn>>();
/** chatId → ajan oturumu. Sohbetin kökü ya da ajanı değişirse yeni oturum açılır. */
const chatSessions = new Map<string, { agentId: string; root: string; session: Session; conn: Conn }>();

/** Sagent modu ↔ ajanın oturum modu (Claude Code adları; diğer ajanlarda eşleşen varsa). */
const MODE_ID: Record<PermissionMode, string[]> = {
  default: ['default'],
  acceptEdits: ['acceptEdits', 'auto_edit', 'autoEdit'],
  auto: ['auto', 'acceptEdits', 'auto_edit', 'autoEdit'],
  plan: ['plan'],
  bypass: ['bypassPermissions', 'yolo', 'full-access'],
};
const sagentMode = (id: string) => (Object.keys(MODE_ID) as PermissionMode[]).find(m => MODE_ID[m].includes(id));

function lineDiff(file: string, oldText: string, newText: string): EditDiff {
  const a = oldText.replace(/\r\n/g, '\n').split('\n'),
    b = newText.replace(/\r\n/g, '\n').split('\n');
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  return { path: file, startLine: s + 1, removed: oldText ? a.slice(s, a.length - e) : [], added: b.slice(s, b.length - e) };
}

const blockText = (c: acp.ContentBlock) =>
  c.type === 'text'
    ? c.text
    : c.type === 'resource_link'
      ? c.uri
      : c.type === 'resource'
        ? 'text' in c.resource
          ? c.resource.text
          : c.resource.uri
        : `[${c.type}]`;

const diffOf = (content: acp.ToolCallContent[] | null | undefined, root: string) => {
  const d = content?.find(c => c.type === 'diff');
  return d && d.type === 'diff' ? lineDiff(isInside(root, d.path) ? toPosix(path.relative(root, d.path)) : d.path, d.oldText ?? '', d.newText) : undefined;
};

class SagentClient implements acp.Client {
  c!: Conn;
  private session(id: string) {
    const s = this.c.sessions.get(id);
    if (!s) throw acp.RequestError.invalidParams(undefined, t('Bilinmeyen oturum: {0}', id));
    return s;
  }

  async requestPermission(p: acp.RequestPermissionRequest): Promise<acp.RequestPermissionResponse> {
    const s = this.session(p.sessionId),
      turn = s.turn;
    if (!turn || turn.signal.aborted) return { outcome: { outcome: 'cancelled' } };
    const pick = (...kinds: acp.PermissionOptionKind[]) => {
      for (const k of kinds) {
        const o = p.options.find(x => x.kind === k);
        if (o) return { outcome: { outcome: 'selected' as const, optionId: o.optionId } };
      }
      return { outcome: { outcome: 'cancelled' as const } };
    };
    const known = turn.call(p.toolCall.toolCallId);
    const kind = p.toolCall.kind ?? known?.args.kind;
    const mode = turn.getMode();
    if (mode === 'bypass' || ((mode === 'acceptEdits' || mode === 'auto') && kind === 'edit')) return pick('allow_once', 'allow_always');
    const raw: any = p.toolCall.rawInput ?? known?.args.input;
    const always = p.options.find(o => o.kind === 'allow_always');
    const plan =
      kind === 'switch_mode'
        ? p.toolCall.content
            ?.map(c => (c.type === 'content' ? blockText(c.content) : ''))
            .join('\n')
            .trim() || raw?.plan
        : undefined;
    const aborted = new Promise<PermissionDecision>(res => turn.signal.addEventListener('abort', () => res({ allow: false }), { once: true }));
    const d = await Promise.race([
      aborted,
      turn.ask({
        id: crypto.randomUUID(),
        tool: kind ?? 'acp',
        title: p.toolCall.title ?? known?.args.title ?? t('Ajan izin istiyor'),
        command: typeof raw?.command === 'string' ? raw.command : undefined,
        diff: diffOf(p.toolCall.content, s.chat.root),
        plan: typeof plan === 'string' && plan ? plan : undefined,
        alwaysLabel: always?.name,
      }),
    ]);
    if (turn.signal.aborted) return { outcome: { outcome: 'cancelled' } };
    return d.allow ? (d.always ? pick('allow_always', 'allow_once') : pick('allow_once', 'allow_always')) : pick('reject_once', 'reject_always');
  }

  async sessionUpdate(n: acp.SessionNotification): Promise<void> {
    const s = this.c.sessions.get(n.sessionId);
    if (!s) return;
    const u = n.update;
    if (u.sessionUpdate === 'current_mode_update' && s.modes) s.modes.currentModeId = u.currentModeId;
    s.turn?.onUpdate(u);
  }

  async readTextFile(p: acp.ReadTextFileRequest): Promise<acp.ReadTextFileResponse> {
    this.session(p.sessionId);
    if (!path.isAbsolute(p.path)) throw acp.RequestError.invalidParams(undefined, t('Yol mutlak olmalı: {0}', p.path));
    let buf: Buffer;
    try {
      buf = await fs.readFile(p.path);
    } catch {
      throw acp.RequestError.resourceNotFound(p.path);
    }
    const text = decode(buf).text;
    if (!p.line && !p.limit) return { content: text };
    const from = Math.max(0, (p.line ?? 1) - 1);
    return {
      content: text
        .split('\n')
        .slice(from, p.limit ? from + p.limit : undefined)
        .join('\n'),
    };
  }

  async writeTextFile(p: acp.WriteTextFileRequest): Promise<acp.WriteTextFileResponse> {
    const s = this.session(p.sessionId);
    if (!path.isAbsolute(p.path)) throw acp.RequestError.invalidParams(undefined, t('Yol mutlak olmalı: {0}', p.path));
    const old = await fs.readFile(p.path).catch(() => null);
    const cp = s.chat.checkpoints[s.chat.checkpoints.length - 1];
    if (cp && !cp.files.has(p.path)) cp.files.set(p.path, old);
    await fs.mkdir(path.dirname(p.path), { recursive: true });
    const enc = old ? decode(old).enc : 'utf8';
    await fs.writeFile(p.path, encode(old && decode(old).text.includes('\r\n') ? p.content.replace(/\r?\n/g, '\r\n') : p.content, enc));
    s.chat.reads.set(p.path, (await fs.stat(p.path)).mtimeMs);
    return {};
  }

  // ---- terminal/*: ajanın komutları Sagent'ta çalışır (izni ajan requestPermission ile önceden ister) ----
  async createTerminal(p: acp.CreateTerminalRequest): Promise<acp.CreateTerminalResponse> {
    const s = this.session(p.sessionId);
    const cwd = p.cwd ?? s.chat.root;
    if (!path.isAbsolute(cwd)) throw acp.RequestError.invalidParams(undefined, t('Yol mutlak olmalı: {0}', cwd));
    const env = Object.fromEntries((p.env ?? []).map(e => [e.name, e.value]));
    // Argümansız, boşluklu komut ("npm test") kabuk satırıdır: Sagent'ın kabuğunda; değilse program doğrudan.
    // Kum havuzu açıksa ajanın kendi araçlarıyla aynı kısıt (yardımcı .cmd/.bat'ı da başlatır).
    const dirs = sandboxDirs(s.chat),
      exe = which(p.command) ?? p.command;
    const opts = {
      cwd,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'] as ('ignore' | 'pipe')[],
      windowsHide: true,
      detached: process.platform !== 'win32',
    };
    const sb = dirs && sandboxed(exe, p.args ?? [], opts.env, dirs);
    const proc =
      !p.args?.length && /\s/.test(p.command.trim())
        ? spawnShell(p.command, cwd, s.shell, 'ignore', env, dirs)
        : sb
          ? spawn(sb.file, sb.args, { ...opts, env: sb.env })
          : spawnExe(exe, p.args ?? [], opts);
    const term = { sessionId: p.sessionId, proc, out: '', truncated: false, limit: p.outputByteLimit ?? 1_000_000 } as Term;
    const add = (d: string) => {
      term.out += d;
      if (Buffer.byteLength(term.out) <= term.limit) return;
      term.out = Buffer.from(term.out).subarray(-term.limit).toString().replace(/^�+/, ''); // baştan, karakter sınırında kesilir
      term.truncated = true;
    };
    proc.stdout!.setEncoding('utf8').on('data', add);
    proc.stderr!.setEncoding('utf8').on('data', add);
    term.exited = new Promise(res => {
      proc.on('error', e => {
        add(`${e.message}\n`);
        res((term.status ??= { exitCode: null, signal: null }));
      });
      proc.on('close', (exitCode, signal) => res((term.status ??= { exitCode, signal })));
    });
    const terminalId = crypto.randomUUID();
    this.c.terminals.set(terminalId, term);
    return { terminalId };
  }

  private term(p: { sessionId: string; terminalId: string }) {
    const t = this.c.terminals.get(p.terminalId);
    if (!t || t.released || t.sessionId !== p.sessionId) throw acp.RequestError.invalidParams(undefined, `Bilinmeyen terminal: ${p.terminalId}`);
    return t;
  }

  async terminalOutput(p: acp.TerminalOutputRequest): Promise<acp.TerminalOutputResponse> {
    const t = this.term(p);
    return { output: t.out, truncated: t.truncated, exitStatus: t.status ?? null };
  }

  async waitForTerminalExit(p: acp.WaitForTerminalExitRequest): Promise<acp.WaitForTerminalExitResponse> {
    return await this.term(p).exited;
  }

  async killTerminal(p: acp.KillTerminalRequest): Promise<acp.KillTerminalResponse> {
    killTree(this.term(p).proc);
    return {};
  }

  async releaseTerminal(p: acp.ReleaseTerminalRequest): Promise<acp.ReleaseTerminalResponse> {
    const t = this.term(p);
    killTree(t.proc);
    t.released = true;
    return {};
  }
}

/** Sagent'ın MCP sunucuları ajanın biçiminde; ajanın desteklemediği taşıma (http/sse) atlanır. */
export function acpMcpServers(
  list: { name: string; config: McpServerConfig }[],
  caps?: acp.McpCapabilities | null,
): { servers: acp.McpServer[]; skipped: string[] } {
  const servers: acp.McpServer[] = [],
    skipped: string[] = [];
  const pairs = (o?: Record<string, string>) => Object.entries(o ?? {}).map(([name, value]) => ({ name, value }));
  // ponytail: stdio'nun cwd'si ve OAuth girişi ACP'de yok; ajan sunucuyu kendi klasöründe başlatır, OAuth'u kendisi yapar.
  for (const { name, config: c } of list) {
    if (c.url) {
      const type = c.type === 'sse' ? 'sse' : 'http';
      if (caps?.[type]) servers.push({ type, name, url: c.url, headers: pairs(c.headers) });
      else skipped.push(name);
    } else if (c.command) servers.push({ name, command: which(c.command) ?? c.command, args: c.args ?? [], env: pairs(c.env) });
  }
  return { servers, skipped };
}

/** İstek ajan ölünce de biter; bağlantı kapandıysa süreç çıkışını kısa bekler (stderr'li hata daha açıklayıcı). */
const raceDeath = <T>(c: Conn, x: Promise<T>): Promise<T> =>
  Promise.race([c.died, x.catch(e => Promise.race([c.died, new Promise<never>((_, fail) => setTimeout(() => fail(e), 1000))]))]);

const describeExit = (c: Conn, why: string) => {
  const tail = c.stderr.trim().split('\n').slice(-6).join('\n');
  return t('{0} kapandı ({1}){2}', c.agent.name, why, tail ? `:\n${tail}` : '.');
};

/** Ajan sürecini başlatıp el sıkışır; aynı ajan sohbetler arasında tek süreçte, oturumlarla paylaşılır. */
export function connect(a: AcpAgent, status: (t: string) => void, signal?: AbortSignal): Promise<Conn> {
  const cached = conns.get(a.id);
  if (cached) return cached;
  const p = (async () => {
    await ensureInstalled(a, status, signal);
    const exe = which(a.cmd);
    if (!exe) {
      const hint = a.cmd === 'npx' ? t(' Node.js kur (npx onunla gelir).') : a.cmd === 'uvx' ? t(' uv kur: https://docs.astral.sh/uv/') : '';
      throw new Error(t('{0}: "{1}" bulunamadı.{2}', a.name, a.cmd, hint));
    }
    status(t('{0} başlatılıyor…{1}', a.name, a.cmd === 'npx' || a.cmd === 'uvx' ? ' (ilk seferde paket indirilir)' : ''));
    const proc = spawnExe(exe, a.args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, ...a.env } });
    const client = new SagentClient();
    const conn = new acp.ClientSideConnection(
      () => client,
      acp.ndJsonStream(Writable.toWeb(proc.stdin!), Readable.toWeb(proc.stdout!) as ReadableStream<Uint8Array>),
    );
    const c = (client.c = { agent: a, proc, conn, stderr: '', sessions: new Map(), terminals: new Map() } as unknown as Conn);
    proc.stderr!.setEncoding('utf8').on('data', d => {
      c.stderr = (c.stderr + d).slice(-4000);
    });
    proc.stdin!.on('error', () => {});
    c.died = new Promise<never>((_, fail) => {
      const bye = (why: string) => {
        c.dead ??= describeExit(c, why);
        for (const t of c.terminals.values()) killTree(t.proc);
        if (conns.get(a.id) === p) conns.delete(a.id);
        for (const [k, v] of chatSessions) if (v.conn === c) chatSessions.delete(k);
        fail(new Error(c.dead));
      };
      proc.on('error', e => bye(e.message));
      proc.on('exit', code => bye(t('çıkış kodu {0}', code)));
    });
    c.died.catch(() => {});
    try {
      c.init = await raceDeath(
        c,
        conn.initialize({
          protocolVersion: acp.PROTOCOL_VERSION,
          clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: true, auth: { terminal: true } },
          clientInfo: { name: 'sagent', title: 'Sagent', version: '0.1.0' },
        }),
      );
    } catch (e) {
      killTree(proc);
      throw e;
    }
    return c;
  })();
  conns.set(a.id, p);
  p.catch(() => {
    if (conns.get(a.id) === p) conns.delete(a.id);
  });
  return p;
}

export interface AuthMethodInfo {
  id: string;
  name: string;
  description?: string;
  terminal?: { cmd: string; args: string[]; env: Record<string, string> };
}

/** Ajanın sunduğu giriş yöntemleri; terminal yöntemleri kullanıcının terminalinde çalışacak komutla. */
export function authMethods(c: Conn): AuthMethodInfo[] {
  return (c.init.authMethods ?? []).map((m: any) => {
    const legacy = m._meta?.['terminal-auth'];
    const terminal =
      m.type === 'terminal'
        ? { cmd: c.agent.cmd, args: [...c.agent.args, ...(m.args ?? [])], env: { ...c.agent.env, ...m.env } }
        : legacy?.command
          ? { cmd: String(legacy.command), args: (legacy.args ?? []).map(String), env: { ...legacy.env } }
          : undefined;
    return { id: m.id, name: m.name, description: m.description ?? undefined, terminal };
  });
}

export async function authenticate(c: Conn, methodId: string): Promise<void> {
  await raceDeath(c, c.conn.authenticate({ methodId }));
}

const AUTH_REQUIRED = -32000;
export class AcpAuthError extends Error {}

/** Uygulama kapanırken / ajan değişince: süreçleri kapatır. */
export async function closeAcp(agentId?: string): Promise<void> {
  for (const [id, p] of conns) {
    if (agentId && id !== agentId) continue;
    conns.delete(id);
    const c = await p.catch(() => null);
    if (c) killTree(c.proc);
  }
}

// ---------- Koşu ----------

export interface AcpRunOptions {
  agent: AcpAgent;
  chatId: string;
  chat: ChatState;
  transcript: Message[];
  userMessage: Message;
  /** Yeni oturumda ajanın görmediği önceki konuşma (metin); yoksa boş. */
  history: (messages: Message[]) => string;
  signal: AbortSignal;
  emit: (ev: AgentEvent) => void;
  ask: (req: PermissionRequest) => Promise<PermissionDecision>;
  getMode: () => PermissionMode;
  setMode: (m: PermissionMode) => void;
  /** Çalışırken yazılan mesajlar: tur bitince ajana sırayla gider. */
  drain: () => Message[];
  /** Ajanın terminal/create ile istediği kabuk satırları bu kabukta. */
  shell: Shell;
  /** Sagent'ın açık MCP sunucuları: yeni oturumda ajana verilir. */
  mcpServers?: { name: string; config: McpServerConfig }[];
}

const textOf = (m: Message) => (m.attached ? `${m.content}\n\n${m.attached}` : m.content) || '';

export async function runAcp(o: AcpRunOptions): Promise<Message[]> {
  const authError = (e: any) =>
    e?.code === AUTH_REQUIRED
      ? new AcpAuthError(t('{0} giriş istiyor: Ayarlar → Ajanlar → Giriş yap{1}', o.agent.name, e.message && !/auth/i.test(e.message) ? ` (${e.message})` : ''))
      : e;
  const status = (text: string) => o.emit({ type: 'status', text });
  const c = await connect(o.agent, status, o.signal);
  const out: Message[] = [];
  const all = () => [...o.transcript, o.userMessage, ...out];

  let entry = chatSessions.get(o.chatId);
  if (!entry || entry.agentId !== o.agent.id || entry.root !== o.chat.root || entry.conn !== c) {
    status(t('{0} oturumu açılıyor…', o.agent.name));
    let r: acp.NewSessionResponse;
    // ponytail: sunucular oturum açılırken verilir; sohbet ortasında MCP ayarı değişirse yeni sohbette geçerli olur.
    const { servers, skipped } = acpMcpServers(o.mcpServers ?? [], c.init.agentCapabilities?.mcpCapabilities);
    if (skipped.length) o.emit({ type: 'info', message: `${o.agent.name} HTTP/SSE MCP sunucusu desteklemiyor; verilmedi: ${skipped.join(', ')}` });
    try {
      r = await raceDeath(c, c.conn.newSession({ cwd: o.chat.root, mcpServers: servers }));
    } catch (e) {
      throw authError(e);
    }
    const session: Session = { id: r.sessionId, chat: o.chat, shell: o.shell, modes: r.modes, seq: 0 };
    c.sessions.set(r.sessionId, session);
    entry = { agentId: o.agent.id, root: o.chat.root, session, conn: c };
    chatSessions.set(o.chatId, entry);
  }
  const s = entry.session;
  s.chat = o.chat;
  s.shell = o.shell;
  const fresh = s.seq++ === 0;

  // Sagent modu ajanın oturum moduna (destekliyorsa)
  const want = MODE_ID[o.getMode()].find(id => s.modes?.availableModes.some(m => m.id === id));
  if (want && s.modes && s.modes.currentModeId !== want) {
    await raceDeath(c, c.conn.setSessionMode({ sessionId: s.id, modeId: want })).then(
      () => {
        s.modes!.currentModeId = want;
      },
      () => {},
    );
  }

  // ---- güncellemeler → mesajlar ----
  let cur: Message | null = null;
  const calls = new Map<string, { call: ToolCall; status?: string; content?: acp.ToolCallContent[] | null; raw?: unknown }>();
  const flush = () => o.emit({ type: 'messages', messages: all() });
  const assistant = () => {
    if (!cur || cur.toolCalls?.length) {
      cur = { role: 'assistant', content: '' };
      out.push(cur);
    }
    return cur;
  };
  const finishCall = (id: string, state: 'completed' | 'failed' | 'interrupted') => {
    const x = calls.get(id);
    if (!x || out.some(m => m.role === 'tool' && m.toolCallId === id)) return;
    const text =
      (x.content ?? [])
        .map(b => (b.type === 'content' ? blockText(b.content) : b.type === 'diff' ? t('{0} güncellendi', b.path) : (c.terminals.get(b.terminalId)?.out ?? '')))
        .filter(Boolean)
        .join('\n') || (x.raw === undefined ? '' : typeof x.raw === 'string' ? x.raw : JSON.stringify(x.raw, null, 2));
    const meta: ToolMeta = {
      isError: state !== 'completed' || undefined,
      summary:
        state === 'failed'
          ? 'Hata'
          : state === 'interrupted'
            ? 'Kesildi'
            : x.call.args.kind === 'edit' || !text
              ? undefined
              : t('{0} satır', text.split('\n').length),
      diff: diffOf(x.content, o.chat.root),
    };
    const ai = out.findIndex(m => m.toolCalls?.some(t => t.id === id));
    let at = ai + 1;
    while (out[at]?.role === 'tool') at++;
    out.splice(at, 0, { role: 'tool', toolCallId: id, name: x.call.name, content: text.length > 30_000 ? text.slice(0, 30_000) + '\n…' : text, meta });
  };
  const onUpdate = (u: acp.SessionUpdate) => {
    switch (u.sessionUpdate) {
      case 'agent_message_chunk': {
        const t = blockText(u.content);
        assistant().content += t;
        o.emit({ type: 'text', delta: t });
        break;
      }
      case 'agent_thought_chunk': {
        const t = blockText(u.content);
        const m = assistant();
        m.reasoning = (m.reasoning ?? '') + t;
        o.emit({ type: 'reasoning', delta: t });
        break;
      }
      case 'tool_call': {
        const call: ToolCall = { id: u.toolCallId, name: `acp_${u.kind ?? 'other'}`, args: { title: u.title, kind: u.kind ?? 'other', input: u.rawInput } };
        calls.set(u.toolCallId, { call, status: u.status, content: u.content, raw: u.rawOutput });
        const m = assistant();
        m.toolCalls = [...(m.toolCalls ?? []), call];
        if (u.status === 'completed' || u.status === 'failed') finishCall(u.toolCallId, u.status);
        flush();
        break;
      }
      case 'tool_call_update': {
        const x = calls.get(u.toolCallId);
        if (!x) break;
        if (u.title) x.call.args.title = u.title;
        if (u.kind) {
          x.call.args.kind = u.kind;
          x.call.name = `acp_${u.kind}`;
        }
        if (u.rawInput !== undefined) x.call.args.input = u.rawInput;
        if (u.content) x.content = u.content;
        if (u.rawOutput !== undefined) x.raw = u.rawOutput;
        if (u.status === 'completed' || u.status === 'failed') finishCall(u.toolCallId, u.status);
        flush();
        break;
      }
      case 'plan': {
        const id = `plan-${crypto.randomUUID()}`;
        const todos = u.entries.map(e => ({ content: e.content, status: e.status }));
        const m = assistant();
        m.toolCalls = [...(m.toolCalls ?? []), { id, name: 'todo_write', args: { todos } }];
        out.push({ role: 'tool', toolCallId: id, name: 'todo_write', content: todos.map(t => `[${t.status}] ${t.content}`).join('\n'), meta: { todos } });
        flush();
        break;
      }
      case 'current_mode_update': {
        const m = sagentMode(u.currentModeId);
        if (m && !MODE_ID[o.getMode()].includes(u.currentModeId)) o.setMode(m); // otomatik → acceptEdits'e düşmüş ajan modu Sagent'ı değiştirmez
        break;
      }
      case 'usage_update':
        o.emit({ type: 'usage', promptTokens: u.used, contextTokens: u.size, ttftMs: 0 });
        break;
      case 'notice':
        o.emit({ type: u.severity === 'error' ? 'error' : 'info', message: [u.title, u.description].filter(Boolean).join('\n') });
        break;
    }
  };

  s.turn = { emit: o.emit, ask: o.ask, getMode: o.getMode, setMode: o.setMode, signal: o.signal, onUpdate, call: id => calls.get(id)?.call };
  const cancel = () => {
    c.conn.cancel({ sessionId: s.id }).catch(() => {});
  };
  o.signal.addEventListener('abort', cancel, { once: true });
  try {
    let msg: Message = o.userMessage,
      prior = fresh ? o.history(o.transcript) : '';
    for (;;) {
      if (msg.id) o.chat.checkpoints.push({ messageId: msg.id, files: new Map() });
      const prompt: acp.ContentBlock[] = [{ type: 'text', text: (prior ? `${prior}\n\n` : '') + textOf(msg) }];
      if (c.init.agentCapabilities?.promptCapabilities?.image) {
        for (const img of msg.images ?? []) {
          const m = /^data:([^;]+);base64,(.*)$/s.exec(img);
          if (m) prompt.push({ type: 'image', mimeType: m[1], data: m[2] });
        }
      } else if (msg.images?.length) o.emit({ type: 'info', message: t('{0} görsel kabul etmiyor; görseller gönderilmedi.', o.agent.name) });
      prior = '';
      o.emit({ type: 'turn_start' });
      // Claude Code gibi ajanlar oturumu girişsiz açar, girişi ilk prompt'ta ister: oturum atılır, girişten sonra geçmişle yeniden açılır.
      const r = await raceDeath(c, c.conn.prompt({ sessionId: s.id, prompt })).catch(e => {
        if (e?.code === AUTH_REQUIRED) chatSessions.delete(o.chatId);
        throw authError(e);
      });
      cur = null;
      if (r.stopReason === 'cancelled' || o.signal.aborted) break;
      if (r.stopReason === 'max_tokens') o.emit({ type: 'info', message: t('{0}: yanıt token sınırına ulaştı.', o.agent.name) });
      if (r.stopReason === 'max_turn_requests') o.emit({ type: 'info', message: t('{0}: tur sınırına ulaştı.', o.agent.name) });
      if (r.stopReason === 'refusal') o.emit({ type: 'info', message: t('{0} bu isteği reddetti.', o.agent.name) });
      const next = o.drain();
      if (!next.length) break;
      out.push(...next);
      flush();
      msg =
        next.length === 1 ? next[0] : { ...next[0], content: next.map(textOf).join('\n\n'), attached: undefined, images: next.flatMap(m => m.images ?? []) };
    }
  } finally {
    o.signal.removeEventListener('abort', cancel);
    s.turn = undefined;
    for (const id of calls.keys()) finishCall(id, 'interrupted'); // sonuçsuz kalan çağrılar (durdurma, ajan kapanması)
    // Bırakılanlar artık gösterilmez; durdurulduysa ajanın kapatmadığı komutlar da biter (arka plan komutları turlar arası sürebilir).
    for (const [id, t] of c.terminals) {
      if (t.sessionId !== s.id) continue;
      if (o.signal.aborted) killTree(t.proc);
      if (t.released) c.terminals.delete(id);
    }
  }
  return all();
}
