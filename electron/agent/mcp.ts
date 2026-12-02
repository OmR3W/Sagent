// MCP istemcisi. Yapılandırma Claude Code / Cursor ile aynı: { "mcpServers": { ad: { command, args, env } | { type, url, headers } } }
// Kullanıcı sunucuları userData/mcp.json'da, projeye özel olanlar <proje>/.mcp.json'da. Proje sunucuları
// bilgisayarda komut çalıştırdığı için yapılandırmaları (hash) kullanıcı onaylamadan başlatılmaz.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import {
  CreateMessageRequestSchema,
  ListRootsRequestSchema,
  LoggingMessageNotificationSchema,
  type CreateMessageResult,
  ElicitRequestSchema,
  ErrorCode,
  McpError,
  type ElicitResult,
  type Prompt,
  type Resource,
  type ResourceTemplate,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import type { ElicitField, McpServerStatus, Message, PermissionMode } from '../../src/types.ts';
import type { ToolDef } from './llm.ts';
import { enabledPlugins, pluginMcpServers } from './plugins.ts';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { elicitFields } from './elicit.ts';
import { authKey, authProvider, hasOAuthTokens, loginOAuth, logoutOAuth, NeedsAuthError, type OAuthConfig } from './mcpAuth.ts';
import { t } from '../i18n.ts';

export interface McpServerConfig {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  type?: 'stdio' | 'http' | 'sse';
  url?: string;
  headers?: Record<string, string>;
  oauth?: OAuthConfig;
  disabled?: boolean;
}

type Scope = 'user' | 'project';

interface Entry {
  name: string;
  scope: Scope;
  hash: string;
  state: 'connected' | 'failed' | 'needs-auth';
  error?: string;
  client?: Client;
  /** Uzak sunucu: OAuth girişi bu adrese yapılır. */
  url?: string;
  oauth?: OAuthConfig;
  /** destructive: sunucu açıkça geri alınamaz dedi (destructiveHint): her çağrı ayrı onaylanır. */
  tools: { tool: string; readOnly: boolean; destructive: boolean; def: ToolDef }[];
  resources: Resource[];
  templates: ResourceTemplate[];
  prompts: Prompt[];
  instructions?: string;
  ready?: Promise<void>;
  /** Süren araç çağrıları ve onlara bağlı bekleyişler (kullanıcıya soru, model üretimi): bekleyiş sürerken aracın süresi işlemez. */
  calls: number;
  elicits: Set<AbortController>;
  /** Art arda başarısız yeniden bağlanma denemesi; uzun süre ayakta kalan bağlantı kopunca sıfırlanır. */
  retries?: number;
  /** Sunucunun günlük bildirimleri (notifications/message), son 100 satır. */
  logs: string[];
}

type Lists = Pick<Entry, 'tools' | 'resources' | 'templates' | 'prompts'>;
const LIST = {
  tools: ['listTools', 'tools'],
  resources: ['listResources', 'resources'],
  templates: ['listResourceTemplates', 'resourceTemplates'],
  prompts: ['listPrompts', 'prompts'],
} as const;

const servers = new Map<string, Entry>();
/** roots/list yanıtı; syncMcp günceller, değişince bağlı sunuculara bildirilir. */
let currentRoot: string | null = null;

/** Sunucunun kullanıcıya sorusu: form (alanlar) ya da tarayıcıda açılacak adres. */
export type ElicitPrompt = { server: string; message: string } & ({ fields: ElicitField[] } | { url: string });
let elicitHandler: ((req: ElicitPrompt, signal: AbortSignal) => Promise<ElicitResult>) | undefined;
/** Ayarlanmazsa sorular reddedilir. */
export function setMcpElicitHandler(fn: typeof elicitHandler) {
  elicitHandler = fn;
}

/** Sunucunun isteği sürerken araç süresi işlemez; araç çağrısı biterse istek iptal edilir. */
async function hold<T>(e: Entry, signal: AbortSignal, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ac = new AbortController();
  const abort = () => ac.abort();
  signal.addEventListener('abort', abort, { once: true });
  e.elicits.add(ac);
  try {
    return await fn(ac.signal);
  } finally {
    e.elicits.delete(ac);
    signal.removeEventListener('abort', abort);
  }
}

async function elicit(e: Entry, params: any, signal: AbortSignal): Promise<ElicitResult> {
  // Adres sunucudan gelir: tarayıcı dışında bir şey (dosya, özel protokol) açtırılmasın.
  if (!elicitHandler || (params.mode === 'url' && !/^https?:$/.test(URL.parse(params.url)?.protocol ?? ''))) return { action: 'decline' };
  const req = params.mode === 'url' ? { url: params.url as string } : { fields: elicitFields(params.requestedSchema) };
  return hold(e, signal, s => elicitHandler!({ server: e.name, message: params.message, ...req }, s));
}

/** Sunucunun Sagent'ın modeliyle ürettirmesi (sampling/createMessage). */
export type SampleRequest = { server: string; system?: string; messages: Message[]; maxTokens: number; temperature?: number };
let samplingHandler: ((req: SampleRequest, signal: AbortSignal) => Promise<{ text: string; model: string; truncated: boolean }>) | undefined;
/** Ayarlanmazsa sampling istekleri reddedilir. */
export function setMcpSamplingHandler(fn: typeof samplingHandler) {
  samplingHandler = fn;
}

async function sample(e: Entry, params: any, signal: AbortSignal): Promise<CreateMessageResult> {
  // Onay: kullanıcının izin verdiği bir araç çağrısı sürerken. Sunucu kendiliğinden (arka planda) modeli kullanamaz.
  if (!samplingHandler || !e.calls) throw new McpError(ErrorCode.InvalidRequest, "Sampling is only allowed while one of this server's tools is running.");
  // ponytail: ses, araç kullanımı ve stopSequences yok sayılır; yalnız metin + görsel
  const messages = (params.messages as any[]).map((m): Message => {
    const parts: any[] = Array.isArray(m.content) ? m.content : [m.content];
    return {
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: parts
        .filter(c => c.type === 'text')
        .map(c => c.text)
        .join('\n'),
      images: parts.filter(c => c.type === 'image').map(c => `data:${c.mimeType};base64,${c.data}`),
    };
  });
  const r = await hold(e, signal, s =>
    samplingHandler!({ server: e.name, system: params.systemPrompt, messages, maxTokens: params.maxTokens, temperature: params.temperature }, s),
  );
  return { role: 'assistant', content: { type: 'text', text: r.text }, model: r.model, stopReason: r.truncated ? 'maxTokens' : 'endTurn' };
}

/** ${VAR} ve ${VAR:-varsayılan}: anahtarları .mcp.json'a yazmadan kullanmak için. */
const expand = (v: unknown): unknown =>
  typeof v === 'string'
    ? v.replace(/\$\{(\w+)(?::-([^}]*))?\}/g, (_, k: string, d?: string) => process.env[k] ?? d ?? '')
    : Array.isArray(v)
      ? v.map(expand)
      : v && typeof v === 'object'
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, expand(x)]))
        : v;

const safe = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, '_');
// ponytail: OpenAI'nin 64 karakter sınırında kesilir; aynı öneke sahip çok uzun adlar çakışabilir
export const mcpToolName = (server: string, tool: string) => `mcp__${safe(server)}__${safe(tool)}`.slice(0, 64);

const targetOf = (c: McpServerConfig) => c.url ?? [c.command, ...(c.args ?? [])].join(' ');

async function readServers(file: string): Promise<Record<string, McpServerConfig>> {
  const text = await fs.readFile(file, 'utf8').catch(() => '');
  if (!text.trim()) return {};
  const servers = JSON.parse(text)?.mcpServers ?? {};
  if (typeof servers !== 'object' || Array.isArray(servers)) throw new Error(t('"mcpServers" bir nesne olmalı'));
  return servers;
}

const toolEntry = (server: string, t: Tool): Entry['tools'][number] => {
  const { $schema: _, ...parameters } = t.inputSchema as Record<string, unknown>;
  return {
    tool: t.name,
    readOnly: !!t.annotations?.readOnlyHint,
    destructive: !t.annotations?.readOnlyHint && t.annotations?.destructiveHint === true,
    def: { name: mcpToolName(server, t.name), description: t.description ?? t.title ?? t.name, parameters },
  };
};

/** Bir listenin tamamı (sayfalı); sunucu o özelliği bildirmediyse boş. */
async function fetchList<K extends keyof Lists>(e: Entry, client: Client, kind: K): Promise<Lists[K]> {
  const caps = client.getServerCapabilities() ?? {};
  if (!caps[kind === 'templates' ? 'resources' : (kind as 'tools' | 'resources' | 'prompts')]) return [];
  const [method, key] = LIST[kind];
  const items: any[] = [];
  let cursor: string | undefined;
  do {
    const r = await (client as any)[method](cursor ? { cursor } : undefined, { timeout: 30_000 });
    items.push(...r[key]);
    cursor = r.nextCursor;
  } while (cursor);
  return (kind === 'tools' ? items.map(t => toolEntry(e.name, t)) : items) as Lists[K];
}

async function connect(e: Entry, config: McpServerConfig, root: string | null) {
  const c = expand(config) as McpServerConfig;
  let stderr = '';
  // Sunucu listesi değişti bildirimi (notifications/*/list_changed): o liste yeniden okunur.
  const refresh = async (kinds: (keyof Lists)[]) => {
    for (const k of kinds) {
      const items = await fetchList(e, client, k).catch(() => undefined);
      if (items && e.client === client) (e[k] as Lists[typeof k]) = items;
    }
  };
  const changed = (kinds: (keyof Lists)[]) => ({ autoRefresh: false, onChanged: () => void refresh(kinds) });
  const client = new Client(
    { name: 'sagent', version: '1.0.0' },
    {
      capabilities: { elicitation: { form: {}, url: {} }, sampling: {}, roots: { listChanged: true } },
      listChanged: { tools: changed(['tools']), prompts: changed(['prompts']), resources: changed(['resources', 'templates']) },
    },
  );
  client.setRequestHandler(ElicitRequestSchema, (req, extra) => elicit(e, req.params, extra.signal));
  client.setRequestHandler(CreateMessageRequestSchema, (req, extra) => sample(e, req.params, extra.signal));
  // roots: sunucu çalışma klasörünü sorar (dosya sistemi sunucuları erişimi buna göre sınırlar).
  client.setRequestHandler(ListRootsRequestSchema, () => ({
    roots: currentRoot ? [{ uri: pathToFileURL(currentRoot).href, name: path.basename(currentRoot) }] : [],
  }));
  client.setNotificationHandler(LoggingMessageNotificationSchema, n => {
    const { level, logger, data } = n.params;
    e.logs.push(`[${level}]${logger ? ` ${logger}:` : ''} ${typeof data === 'string' ? data : JSON.stringify(data)}`);
    if (e.logs.length > 100) e.logs.splice(0, e.logs.length - 100);
  });
  try {
    let transport;
    if (c.url) {
      e.url = c.url;
      e.oauth = c.oauth;
      // Authorization başlığı verilmişse sunucu statik anahtarla çalışıyor: OAuth denenmez.
      const staticAuth = Object.keys(c.headers ?? {}).some(h => h.toLowerCase() === 'authorization');
      const opts = { requestInit: { headers: c.headers }, authProvider: staticAuth ? undefined : authProvider(authKey(e.name, c.url), c.oauth) };
      transport = c.type === 'sse' ? new SSEClientTransport(new URL(c.url), opts) : new StreamableHTTPClientTransport(new URL(c.url), opts);
    } else {
      if (!c.command) throw new Error(t('"command" ya da "url" gerekli'));
      const cwd = c.cwd ? path.resolve(root ?? '.', c.cwd) : e.scope === 'project' ? (root ?? undefined) : undefined;
      transport = new StdioClientTransport({ command: c.command, args: c.args, env: c.env, cwd, stderr: 'pipe' });
      transport.stderr?.on('data', (d: Buffer) => {
        stderr = (stderr + d.toString()).slice(-2000);
      });
    }
    await client.connect(transport, { timeout: 60_000 }); // ilk npx indirmesi uzun sürebilir
    // Araç listesi okunamazsa bağlantı başarısız; kaynak/prompt listesi bozuksa araçlar yine çalışsın.
    const [tools, resources, templates, prompts] = await Promise.all([
      fetchList(e, client, 'tools'),
      fetchList(e, client, 'resources').catch(() => []),
      fetchList(e, client, 'templates').catch(() => []),
      fetchList(e, client, 'prompts').catch(() => []),
    ]);
    if (servers.get(e.name) !== e) {
      await client.close();
      return;
    } // bağlanırken yapılandırma değişti
    Object.assign(e, { tools, resources, templates, prompts, instructions: client.getInstructions()?.trim() || undefined });
    e.client = client;
    e.state = 'connected';
    e.error = undefined;
    if (client.getServerCapabilities()?.logging) client.setLoggingLevel('info').catch(() => {});
    const since = Date.now();
    // ping: yanıt vermeyen (asılı süreç, kopmuş HTTP) bağlantı kapatılır, onclose yeniden bağlar. Araç sürerken yoklanmaz.
    const every = Number(process.env.SAGENT_MCP_PING_MS) || 60_000; // testler kısaltır
    const pinger = setInterval(() => {
      if (!e.calls)
        client.ping({ timeout: Math.min(15_000, every) }).catch(() => {
          if (e.client === client) void client.close();
        });
    }, every).unref();
    client.onclose = () => {
      clearInterval(pinger);
      if (e.client !== client) return; // closeMcp kapattı
      e.client = undefined;
      e.state = 'failed';
      e.error = t('Bağlantı kapandı.{0}', stderr.trim() ? '\n' + stderr.trim().slice(-600) : '');
      // Hemen çöken sunucu sonsuz döngüye girmesin: yalnız bir dakikadan uzun ayakta kaldıysa sayaç sıfırlanır.
      if (Date.now() - since > 60_000) e.retries = 0;
      reconnect(e, config, root);
    };
  } catch (err) {
    const needsAuth = err instanceof NeedsAuthError || err instanceof UnauthorizedError;
    e.state = needsAuth ? 'needs-auth' : 'failed';
    e.error = needsAuth ? new NeedsAuthError().message : `${(err as Error).message}${stderr.trim() ? '\n' + stderr.trim().slice(-600) : ''}`;
    await client.close().catch(() => {});
  }
}

const MAX_RETRIES = 5;
/** Kopan bağlantıyı 1, 2, 4, 8, 16 sn arayla yeniden dener; yapılandırma değişir/kapanırsa vazgeçer. */
function reconnect(e: Entry, config: McpServerConfig, root: string | null) {
  const n = e.retries ?? 0;
  if (n >= MAX_RETRIES) {
    e.error += t('\n{0} yeniden bağlanma denemesi başarısız.', MAX_RETRIES);
    return;
  }
  e.retries = n + 1;
  setTimeout(
    () => {
      if (servers.get(e.name) !== e) return;
      e.ready = connect(e, config, root).then(() => {
        if (e.state === 'failed' && servers.get(e.name) === e) reconnect(e, config, root);
      });
    },
    1000 * 2 ** n,
  ).unref();
}

/** Sunucuyu kapatır (ad verilmezse hepsini). Bir sonraki syncMcp yeniden bağlar. */
export function closeMcp(name?: string) {
  for (const [n, e] of servers) {
    if (name !== undefined && n !== name) continue;
    servers.delete(n);
    const c = e.client;
    e.client = undefined;
    c?.close().catch(() => {});
  }
}

/** Kullanıcı + plugin + proje yapılandırması; aynı adda proje sunucusu kullanıcınınkini ezer. Okunamayan dosyalar problems'ta. */
async function configured(root: string | null, userFile: string, isApproved: (key: string) => boolean, home?: string) {
  const problems: McpServerStatus[] = [];
  const desired = new Map<string, { scope: Scope; config: McpServerConfig }>();
  const load = async (file: string, scope: Scope) => {
    try {
      for (const [name, config] of Object.entries(await readServers(file))) desired.set(name, { scope, config });
    } catch (e) {
      problems.push({
        name: path.basename(file),
        scope,
        state: 'failed',
        error: t('Yapılandırma okunamadı: {0}', (e as Error).message),
        tools: [],
        target: file,
      });
    }
  };
  await load(userFile, 'user');
  // Plugin sunucuları (plugin_<plugin>_<ad>): kullanıcı kurdu, onaysız.
  for (const p of await enabledPlugins(root, home)) {
    try {
      for (const [name, config] of Object.entries(await pluginMcpServers(p))) desired.set(name, { scope: 'user', config });
    } catch {
      /* bozuk yapılandırma: plugin'in diğer parçaları çalışsın */
    }
  }
  if (root) await load(path.join(root, '.mcp.json'), 'project');
  const wanted = [...desired].map(([name, { scope, config }]) => {
    const hash = crypto
      .createHash('sha256')
      .update(JSON.stringify([scope === 'project' ? root : '', config]))
      .digest('hex')
      .slice(0, 16);
    const approvalKey = `${name}:${hash}`;
    const state = config.disabled ? ('disabled' as const) : scope === 'project' && !isApproved(approvalKey) ? ('pending' as const) : ('on' as const);
    return { name, scope, config, hash, approvalKey, state };
  });
  return { wanted, problems };
}

/** Açık (onaylı, kapatılmamış) sunucuların ${VAR}'ları açılmış yapılandırması: dış ajanlara (ACP) geçirmek için. */
export async function activeMcpConfigs(root: string | null, userFile: string, isApproved: (key: string) => boolean, home?: string) {
  const { wanted } = await configured(root, userFile, isApproved, home);
  return wanted
    .filter(w => w.state === 'on')
    .map(w => {
      const c = expand(w.config) as McpServerConfig;
      return { name: w.name, config: { ...c, cwd: c.cwd ? path.resolve(root ?? '.', c.cwd) : w.scope === 'project' ? (root ?? undefined) : undefined } };
    });
}

/** Yapılandırmayı okur, değişen/silinen sunucuları kapatır, yenilerini bağlar ve durumları döndürür. */
export async function syncMcp(root: string | null, userFile: string, isApproved: (key: string) => boolean, home?: string): Promise<McpServerStatus[]> {
  const { wanted, problems } = await configured(root, userFile, isApproved, home);
  if (root !== currentRoot) {
    currentRoot = root;
    for (const e of live()) e.client!.sendRootsListChanged().catch(() => {});
  }
  for (const [name, e] of servers) {
    const w = wanted.find(x => x.name === name);
    if (!w || w.state !== 'on' || w.hash !== e.hash) closeMcp(name);
  }
  await Promise.all(
    wanted
      .filter(w => w.state === 'on')
      .map(w => {
        let e = servers.get(w.name);
        if (!e) {
          e = {
            name: w.name,
            scope: w.scope,
            hash: w.hash,
            state: 'failed',
            tools: [],
            resources: [],
            templates: [],
            prompts: [],
            calls: 0,
            elicits: new Set(),
            logs: [],
          };
          servers.set(w.name, e);
          e.ready = connect(e, w.config, root);
        }
        return e.ready;
      }),
  );

  return [
    ...(await Promise.all(
      wanted.map(async (w): Promise<McpServerStatus> => {
        const e = w.state === 'on' ? servers.get(w.name) : undefined;
        return {
          name: w.name,
          scope: w.scope,
          target: targetOf(w.config),
          state: e ? e.state : w.state === 'on' ? 'failed' : w.state,
          error: e?.error,
          tools: e?.tools.map(t => t.tool) ?? [],
          logs: e?.logs.length ? [...e.logs] : undefined,
          approvalKey: w.state === 'pending' ? w.approvalKey : undefined,
          signedIn: e?.url ? await hasOAuthTokens(authKey(e.name, e.url)) : undefined,
        };
      }),
    )),
    ...problems,
  ];
}

/** Uzak sunucuya tarayıcıda giriş; ardından sunucu kapanır, bir sonraki syncMcp token'la bağlanır. */
export async function loginMcp(name: string, openUrl: (url: string) => unknown, signal?: AbortSignal) {
  const e = servers.get(name);
  if (!e?.url) throw new Error(t('"{0}" bağlanmaya çalışılan bir HTTP/SSE MCP sunucusu değil.', name));
  await loginOAuth(authKey(name, e.url), e.url, e.oauth, openUrl, signal);
  closeMcp(name);
}

export async function logoutMcp(name: string) {
  const e = servers.get(name);
  if (e?.url) await logoutOAuth(authKey(name, e.url));
  closeMcp(name);
}

const live = () => [...servers.values()].filter(e => e.client);

// Kaynak araçları sadece kaynak sunan bir sunucu bağlıyken modele gider (Claude Code: ListMcpResources / ReadMcpResource).
const RESOURCE_TOOLS: ToolDef[] = [
  {
    name: 'list_mcp_resources',
    description:
      'List the resources (documents, files, data) that connected MCP servers expose, plus the URI templates they accept. Read one with read_mcp_resource.',
    parameters: { type: 'object', properties: { server: { type: 'string', description: "Only list this server's resources" } } },
  },
  {
    name: 'read_mcp_resource',
    description: 'Read a resource from an MCP server by URI (from list_mcp_resources, or a URI template with its {placeholders} filled in).',
    parameters: {
      type: 'object',
      properties: { server: { type: 'string', description: 'MCP server name' }, uri: { type: 'string', description: 'Resource URI' } },
      required: ['server', 'uri'],
    },
  },
];

/** Plan modunda sadece salt-okunur olarak işaretlenmiş MCP araçları (ve kaynak araçları) sunulur. */
export function mcpToolDefs(mode: PermissionMode): ToolDef[] {
  return [
    ...live().flatMap(e => e.tools.filter(t => mode !== 'plan' || t.readOnly).map(t => t.def)),
    ...(live().some(e => e.resources.length || e.templates.length) ? RESOURCE_TOOLS : []),
  ];
}

const VISION = /^image\/(png|jpe?g|gif|webp)$/;

/** Kaynak içeriği → metin. images verilirse görseller oraya data: URL olarak ayrılır, yoksa atlanır. */
function resourceText(r: { uri: string; mimeType?: string; text?: string; blob?: string }, images?: string[]): string {
  if (typeof r.text === 'string') return r.text;
  if (images && r.blob && VISION.test(r.mimeType ?? '')) {
    images.push(`data:${r.mimeType};base64,${r.blob}`);
    return `[image ${images.length}: ${r.uri}]`;
  }
  // ponytail: ikili kaynak modele gitmiyor; gerekirse geçici dosyaya yazılıp yolu verilebilir
  return `[binary resource ${r.uri}${r.mimeType ? ` (${r.mimeType})` : ''}, ${Buffer.byteLength(r.blob ?? '', 'base64')} bytes, omitted]`;
}

function contentText(parts: any[], images?: string[]): string {
  return parts
    .map(c =>
      c.type === 'text'
        ? c.text
        : c.type === 'image' && images && VISION.test(c.mimeType)
          ? (images.push(`data:${c.mimeType};base64,${c.data}`), `[image ${images.length}]`)
          : c.type === 'resource'
            ? resourceText(c.resource, images)
            : c.type === 'resource_link'
              ? `[${c.name ?? 'link'}: ${c.uri}]`
              : `[${c.type} content omitted]`,
    )
    .join('\n');
}

export async function readMcpResource(server: string, uri: string, signal?: AbortSignal, timeoutSec = 60, images?: string[]): Promise<string> {
  const client = servers.get(server)?.client;
  if (!client) throw new Error(`MCP server "${server}" is not connected.`);
  const r = await client.readResource({ uri }, { signal, timeout: timeoutSec * 1000 });
  return r.contents.map(c => resourceText(c, images)).join('\n\n') || '(empty resource)';
}

function resourceList(server?: string) {
  const list = live().filter(e => !server || e.name === server);
  if (server && !list.length)
    return {
      text: `MCP server "${server}" is not connected. Connected: ${
        live()
          .map(e => e.name)
          .join(', ') || 'none'
      }`,
      isError: true,
    };
  const lines = list.flatMap(e => [
    ...e.resources.map(r => `${e.name}: ${r.uri} — ${r.title ?? r.name}${r.mimeType ? ` (${r.mimeType})` : ''}${r.description ? `: ${r.description}` : ''}`),
    ...e.templates.map(t => `${e.name}: ${t.uriTemplate} (template) — ${t.title ?? t.name}${t.description ? `: ${t.description}` : ''}`),
  ]);
  return { text: lines.join('\n') || 'No resources.', isError: false };
}

type McpRun = (args: Record<string, unknown>, signal: AbortSignal, timeoutSec: number) => Promise<{ text: string; isError: boolean; images: string[] }>;

/** ask: false → salt-okunur kaynak aracı, izin sorulmaz. */
export function mcpTool(name: string): { server: string; tool: string; ask: boolean; destructive?: boolean; readOnly?: boolean; run: McpRun } | undefined {
  if (name === 'list_mcp_resources')
    return { server: '', tool: name, ask: false, run: async args => ({ ...resourceList(args.server ? String(args.server) : undefined), images: [] }) };
  if (name === 'read_mcp_resource') {
    return {
      server: '',
      tool: name,
      ask: false,
      async run(args, signal, timeoutSec) {
        const images: string[] = [];
        return { text: await readMcpResource(String(args.server), String(args.uri), signal, timeoutSec, images), isError: false, images };
      },
    };
  }
  for (const e of servers.values()) {
    const entry = e.tools.find(x => x.def.name === name);
    const client = e.client;
    if (!entry || !client) continue;
    return {
      server: e.name,
      tool: entry.tool,
      ask: true,
      destructive: entry.destructive,
      readOnly: entry.readOnly,
      async run(args, signal, timeoutSec) {
        // Süre kendi sayacımızla: ilerleme bildirimi sıfırlar, kullanıcıya soru açıkken (elicitation) dolmaz.
        const ac = new AbortController();
        let timer: NodeJS.Timeout;
        const arm = () => {
          clearTimeout(timer);
          timer = setTimeout(() => (e.elicits.size ? arm() : ac.abort(new Error(t('MCP aracı {0} sn içinde yanıt vermedi.', timeoutSec)))), timeoutSec * 1000);
        };
        arm();
        e.calls++;
        let res: { content?: any[]; structuredContent?: unknown; isError?: boolean; toolResult?: unknown };
        try {
          res = (await client.callTool({ name: entry.tool, arguments: args }, undefined, {
            signal: AbortSignal.any([signal, ac.signal]),
            timeout: 2 ** 31 - 1,
            onprogress: arm,
          })) as typeof res;
        } finally {
          clearTimeout(timer!);
          // Çağrı bittiyse cevapsız kalan sorular kapanır (sunucu iptal etmese bile pencere asılı kalmasın).
          if (--e.calls === 0) for (const q of e.elicits) q.abort();
        }
        const images: string[] = [];
        const text =
          contentText(res.content ?? [], images) ||
          (res.structuredContent !== undefined ? JSON.stringify(res.structuredContent, null, 2) : '') ||
          (res.toolResult !== undefined ? JSON.stringify(res.toolResult, null, 2) : '(no output)');
        return { text, isError: !!res.isError, images };
      },
    };
  }
  return undefined;
}

/** @ menüsü için bağlı sunucuların kaynakları. */
export function mcpResources() {
  return live().flatMap(e => e.resources.map(r => ({ server: e.name, uri: r.uri, name: r.title ?? r.name, description: r.description })));
}

const MENTION = /(?:^|\s)@([\w.-]+):(\S+)/g;

/** Mesajdaki @sunucu:uri anmaları (Claude Code gibi): bağlı sunucudan okunup mesaja eklenecek bloklar. */
export async function mcpMentions(text: string, signal?: AbortSignal): Promise<string[]> {
  const blocks = new Map<string, string>();
  for (const [, server, raw] of text.matchAll(MENTION)) {
    const e = servers.get(server);
    if (!e?.client || !(e.resources.length || e.templates.length)) continue;
    const uri = e.resources.some(r => r.uri === raw) ? raw : raw.replace(/[.,;:!?)\]}'"]+$/, ''); // cümle sonu noktalaması URI'ye katılmasın
    const key = `${server}:${uri}`;
    if (blocks.has(key)) continue;
    const attr = `server="${server}" uri="${uri.replace(/"/g, '%22')}"`;
    try {
      blocks.set(key, `<mcp_resource ${attr}>\n${await readMcpResource(server, uri, signal)}\n</mcp_resource>`);
    } catch (err) {
      blocks.set(key, `<mcp_resource ${attr} error="${String((err as Error).message).replace(/"/g, "'")}" />`);
    }
  }
  return [...blocks.values()];
}

/** Slash menüsü için MCP prompt'ları: /mcp__sunucu__prompt. */
export function mcpPrompts() {
  return live().flatMap(e =>
    e.prompts.map(p => ({
      name: mcpToolName(e.name, p.name),
      description: p.description ?? p.title ?? p.name,
      hint: p.arguments?.map(a => (a.required ? `<${a.name}>` : `[${a.name}]`)).join(' ') || undefined,
    })),
  );
}

/** "/mcp__sunucu__prompt argümanlar": argümanlar boşlukla sırayla eşlenir (fazlası sonuncuya). Böyle prompt yoksa undefined. */
export async function mcpPrompt(name: string, args: string, signal?: AbortSignal): Promise<string | undefined> {
  for (const e of live()) {
    const p = e.prompts.find(x => mcpToolName(e.name, x.name) === name);
    if (!p) continue;
    const defs = p.arguments ?? [];
    const words = args.trim() ? args.trim().split(/\s+/) : [];
    const values: Record<string, string> = {};
    defs.forEach((a, i) => {
      const v = i === defs.length - 1 ? words.slice(i).join(' ') : words[i];
      if (v) values[a.name] = v;
    });
    const missing = defs.filter(a => a.required && !values[a.name]).map(a => a.name);
    if (missing.length)
      throw new Error(t('/{0}: eksik argüman: {1} (kullanım: /{2} {3})', name, missing.join(', '), name, defs.map(a => `<${a.name}>`).join(' ')));
    const r = await e.client!.getPrompt({ name: p.name, arguments: values }, { signal, timeout: 60_000 });
    return r.messages.map(m => `${r.messages.length > 1 ? `[${m.role}]\n` : ''}${contentText([m.content])}`).join('\n\n');
  }
  return undefined;
}

/** MCP prompt argümanı için sunucunun önerileri (completion/complete); bildirmeyen sunucuda boş.
 * args: yazılmış argümanlar (son eleman tamamlanan). */
export async function mcpComplete(name: string, args: string[]): Promise<string[]> {
  for (const e of live()) {
    const p = e.prompts.find(x => mcpToolName(e.name, x.name) === name);
    if (!p) continue;
    const defs = p.arguments ?? [];
    const i = Math.min(args.length, defs.length) - 1;
    if (i < 0 || !e.client!.getServerCapabilities()?.completions) return [];
    const context = { arguments: Object.fromEntries(defs.slice(0, i).map((a, j) => [a.name, args[j]])) };
    const r = await e.client!.complete(
      { ref: { type: 'ref/prompt', name: p.name }, argument: { name: defs[i].name, value: args.slice(i).join(' ') }, context },
      { timeout: 5_000 },
    );
    return r.completion.values.slice(0, 20);
  }
  return [];
}

/** Sunucuların bildirdiği kullanım talimatları (sistem prompt'una, Claude Code gibi). */
export function mcpInstructions(): string {
  const parts = live()
    .filter(e => e.instructions)
    .map(e => `## ${e.name}\n${e.instructions!.slice(0, 4000)}`);
  return parts.length
    ? `# MCP Server Instructions\nThe following MCP servers have provided instructions for how to use their tools and resources:\n\n${parts.join('\n\n')}`
    : '';
}
