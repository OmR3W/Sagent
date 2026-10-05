// MCP istemcisi. Yapılandırma Claude Code / Cursor ile aynı: { "mcpServers": { ad: { command, args, env } | { type, url, headers } } }
// Kullanıcı sunucuları userData/mcp.json'da, projeye özel olanlar <proje>/.mcp.json'da. Proje sunucuları
// bilgisayarda komut çalıştırdığı için yapılandırmaları (hash) kullanıcı onaylamadan başlatılmaz.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import type { McpServerStatus, PermissionMode } from '../../src/types.ts';
import type { ToolDef } from './llm.ts';
import { enabledPlugins, pluginMcpServers } from './plugins.ts';

export interface McpServerConfig {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  type?: 'stdio' | 'http' | 'sse';
  url?: string;
  headers?: Record<string, string>;
  disabled?: boolean;
}

type Scope = 'user' | 'project';

interface Entry {
  name: string;
  scope: Scope;
  hash: string;
  state: 'connected' | 'failed';
  error?: string;
  client?: Client;
  tools: { tool: string; readOnly: boolean; def: ToolDef }[];
  ready?: Promise<void>;
}

const servers = new Map<string, Entry>();

/** ${VAR} ve ${VAR:-varsayılan}: anahtarları .mcp.json'a yazmadan kullanmak için. */
const expand = (v: unknown): unknown =>
  typeof v === 'string' ? v.replace(/\$\{(\w+)(?::-([^}]*))?\}/g, (_, k: string, d?: string) => process.env[k] ?? d ?? '')
  : Array.isArray(v) ? v.map(expand)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, expand(x)]))
  : v;

const safe = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, '_');
// ponytail: OpenAI'nin 64 karakter sınırında kesilir; aynı öneke sahip çok uzun adlar çakışabilir
export const mcpToolName = (server: string, tool: string) => `mcp__${safe(server)}__${safe(tool)}`.slice(0, 64);

const targetOf = (c: McpServerConfig) => c.url ?? [c.command, ...(c.args ?? [])].join(' ');

async function readServers(file: string): Promise<Record<string, McpServerConfig>> {
  const text = await fs.readFile(file, 'utf8').catch(() => '');
  if (!text.trim()) return {};
  const servers = JSON.parse(text)?.mcpServers ?? {};
  if (typeof servers !== 'object' || Array.isArray(servers)) throw new Error('"mcpServers" bir nesne olmalı');
  return servers;
}

async function connect(e: Entry, config: McpServerConfig, root: string | null) {
  const c = expand(config) as McpServerConfig;
  let stderr = '';
  const client = new Client({ name: 'sagent', version: '1.0.0' });
  try {
    let transport;
    if (c.url) {
      const opts = { requestInit: { headers: c.headers } };
      transport = c.type === 'sse' ? new SSEClientTransport(new URL(c.url), opts) : new StreamableHTTPClientTransport(new URL(c.url), opts);
    } else {
      if (!c.command) throw new Error('"command" ya da "url" gerekli');
      const cwd = c.cwd ? path.resolve(root ?? '.', c.cwd) : e.scope === 'project' ? root ?? undefined : undefined;
      transport = new StdioClientTransport({ command: c.command, args: c.args, env: c.env, cwd, stderr: 'pipe' });
      transport.stderr?.on('data', (d: Buffer) => { stderr = (stderr + d.toString()).slice(-2000); });
    }
    await client.connect(transport, { timeout: 60_000 }); // ilk npx indirmesi uzun sürebilir
    const tools = [];
    let cursor: string | undefined;
    do {
      const r = await client.listTools(cursor ? { cursor } : undefined, { timeout: 30_000 });
      tools.push(...r.tools);
      cursor = r.nextCursor;
    } while (cursor);
    if (servers.get(e.name) !== e) { await client.close(); return; } // bağlanırken yapılandırma değişti
    e.tools = tools.map(t => {
      const { $schema: _, ...parameters } = t.inputSchema as Record<string, unknown>;
      return { tool: t.name, readOnly: !!t.annotations?.readOnlyHint, def: { name: mcpToolName(e.name, t.name), description: t.description ?? t.title ?? t.name, parameters } };
    });
    e.client = client;
    e.state = 'connected';
    client.onclose = () => {
      if (e.client !== client) return;
      e.client = undefined;
      e.state = 'failed';
      e.error = `Bağlantı kapandı.${stderr.trim() ? '\n' + stderr.trim().slice(-600) : ''}`;
    };
  } catch (err) {
    e.state = 'failed';
    e.error = `${(err as Error).message}${stderr.trim() ? '\n' + stderr.trim().slice(-600) : ''}`;
    await client.close().catch(() => {});
  }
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

/** Yapılandırmayı okur, değişen/silinen sunucuları kapatır, yenilerini bağlar ve durumları döndürür. */
export async function syncMcp(root: string | null, userFile: string, isApproved: (key: string) => boolean, home?: string): Promise<McpServerStatus[]> {
  const problems: McpServerStatus[] = [];
  const desired = new Map<string, { scope: Scope; config: McpServerConfig }>();
  const load = async (file: string, scope: Scope) => {
    try {
      for (const [name, config] of Object.entries(await readServers(file))) desired.set(name, { scope, config });
    } catch (e) {
      problems.push({ name: path.basename(file), scope, state: 'failed', error: `Yapılandırma okunamadı: ${(e as Error).message}`, tools: [], target: file });
    }
  };
  await load(userFile, 'user');
  // Plugin sunucuları (plugin_<plugin>_<ad>): kullanıcı kurdu, onaysız.
  for (const p of await enabledPlugins(root, home)) {
    try { for (const [name, config] of Object.entries(await pluginMcpServers(p))) desired.set(name, { scope: 'user', config }); } catch { /* bozuk yapılandırma: plugin'in diğer parçaları çalışsın */ }
  }
  if (root) await load(path.join(root, '.mcp.json'), 'project'); // aynı adda proje sunucusu kullanıcınınkini ezer

  const wanted = [...desired].map(([name, { scope, config }]) => {
    const hash = crypto.createHash('sha256').update(JSON.stringify([scope === 'project' ? root : '', config])).digest('hex').slice(0, 16);
    const approvalKey = `${name}:${hash}`;
    const state = config.disabled ? 'disabled' as const : scope === 'project' && !isApproved(approvalKey) ? 'pending' as const : 'on' as const;
    return { name, scope, config, hash, approvalKey, state };
  });
  for (const [name, e] of servers) {
    const w = wanted.find(x => x.name === name);
    if (!w || w.state !== 'on' || w.hash !== e.hash) closeMcp(name);
  }
  await Promise.all(wanted.filter(w => w.state === 'on').map(w => {
    let e = servers.get(w.name);
    if (!e) {
      e = { name: w.name, scope: w.scope, hash: w.hash, state: 'failed', tools: [] };
      servers.set(w.name, e);
      e.ready = connect(e, w.config, root);
    }
    return e.ready;
  }));

  return [
    ...wanted.map((w): McpServerStatus => {
      const e = w.state === 'on' ? servers.get(w.name) : undefined;
      return {
        name: w.name,
        scope: w.scope,
        target: targetOf(w.config),
        state: e ? e.state : w.state === 'on' ? 'failed' : w.state,
        error: e?.error,
        tools: e?.tools.map(t => t.tool) ?? [],
        approvalKey: w.state === 'pending' ? w.approvalKey : undefined,
      };
    }),
    ...problems,
  ];
}

/** Plan modunda sadece salt-okunur olarak işaretlenmiş MCP araçları sunulur. */
export function mcpToolDefs(mode: PermissionMode): ToolDef[] {
  return [...servers.values()]
    .filter(e => e.client)
    .flatMap(e => e.tools.filter(t => mode !== 'plan' || t.readOnly).map(t => t.def));
}

export function mcpTool(name: string) {
  for (const e of servers.values()) {
    const t = e.tools.find(x => x.def.name === name);
    const client = e.client;
    if (!t || !client) continue;
    return {
      server: e.name,
      tool: t.tool,
      async run(args: Record<string, unknown>, signal: AbortSignal, timeoutSec: number) {
        const res = await client.callTool({ name: t.tool, arguments: args }, undefined, {
          signal, timeout: timeoutSec * 1000, resetTimeoutOnProgress: true, onprogress: () => {},
        }) as { content?: any[]; structuredContent?: unknown; isError?: boolean; toolResult?: unknown };
        // ponytail: görsel/ses içeriği modele gitmiyor; araç mesajlarına görsel desteği gelince aktar
        const text = (res.content ?? []).map(c =>
          c.type === 'text' ? c.text
          : c.type === 'resource' ? c.resource?.text ?? `[resource: ${c.resource?.uri}]`
          : c.type === 'resource_link' ? `[${c.name ?? 'link'}: ${c.uri}]`
          : `[${c.type} content omitted]`,
        ).join('\n')
          || (res.structuredContent !== undefined ? JSON.stringify(res.structuredContent, null, 2) : '')
          || (res.toolResult !== undefined ? JSON.stringify(res.toolResult, null, 2) : '(no output)');
        return { text, isError: !!res.isError };
      },
    };
  }
  return undefined;
}
