// Claude Code plugin'leri. Depo Claude Code ile ortak: ~/.claude/plugins (known_marketplaces.json, installed_plugins.json v2,
// marketplaces/<pazar>, cache/<pazar>/<plugin>/<sürüm>) ve settings.json "enabledPlugins"; biri kurduğunu diğeri de kullanır.
// Etkin plugin'in skill, komut, ajan, çıktı stili, hook, MCP ve LSP'leri "plugin:ad" adıyla yüklenir; ${CLAUDE_PLUGIN_ROOT} ve
// ${CLAUDE_PLUGIN_DATA} yerine konur.
// ponytail: npm kaynağı, plugin ayarları (userConfig) ve otomatik güncelleme yok; "Kur" yeniden kurar.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { t } from '../i18n.ts';

const execFileAsync = promisify(execFile);

type Source = string | { source: string; url?: string; repo?: string; path?: string; ref?: string; sha?: string; package?: string };
export interface MarketplaceEntry {
  name: string;
  description?: string;
  version?: string;
  category?: string;
  source: Source;
  [k: string]: unknown;
}
export interface Marketplace {
  name: string;
  installLocation: string;
  source: unknown;
  plugins: MarketplaceEntry[];
  error?: string;
}
export interface Plugin {
  /** ad@pazar */
  id: string;
  name: string;
  marketplace: string;
  root: string;
  version: string;
  description: string;
  enabled: boolean;
  /** Pazardaki kayıt + .claude-plugin/plugin.json (ikincisi önce gelir). */
  manifest: Record<string, any>;
  dataDir: string;
}

const pluginsDir = (home: string) => path.join(home, '.claude', 'plugins');
const userSettings = (home: string) => path.join(home, '.claude', 'settings.json');

async function readJson(file: string): Promise<any> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return undefined;
  }
}
async function writeJson(file: string, value: unknown) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(value, null, 2));
}
/** Kullanıcının settings.json'unda tek anahtarı değiştirir; dosya bozuksa dokunmaz. */
async function editUserSettings(home: string, edit: (j: any) => void) {
  const file = userSettings(home);
  const text = await fs.readFile(file, 'utf8').catch(() => '{}');
  let j;
  try {
    j = JSON.parse(text || '{}');
  } catch {
    throw new Error(t('{0} okunamadı (geçersiz JSON); elle düzelt.', file));
  }
  edit(j);
  await writeJson(file, j);
}
const exists = (p: string) =>
  fs.stat(p).then(
    () => true,
    () => false,
  );
const samePath = (a: string, b: string) =>
  process.platform === 'win32' ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b);
const inside = (dir: string, p: string) => {
  const r = path.relative(dir, p);
  return !!r && !r.startsWith('..') && !path.isAbsolute(r);
};

async function git(args: string[], cwd?: string) {
  return (await execFileAsync('git', args, { cwd, timeout: 180_000, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })).stdout.trim();
}
const gitError = (e: unknown) => ((e as { stderr?: string }).stderr || (e as Error).message).trim().split('\n').slice(-3).join('\n');

// ---------- Okuma ----------

export async function listMarketplaces(home = os.homedir()): Promise<Marketplace[]> {
  const known = (await readJson(path.join(pluginsDir(home), 'known_marketplaces.json'))) ?? {};
  return Promise.all(
    Object.entries<any>(known).map(async ([name, k]) => {
      const loc = String(k?.installLocation ?? '');
      const j = await readJson(path.join(loc, '.claude-plugin', 'marketplace.json'));
      const plugins = Array.isArray(j?.plugins) ? j.plugins.filter((p: any) => typeof p?.name === 'string' && p.source) : [];
      return { name, installLocation: loc, source: k?.source, plugins, error: j ? undefined : t('marketplace.json okunamadı') };
    }),
  );
}

/** enabledPlugins: kullanıcı < proje < yerel proje ayarı. */
async function enabledMap(root: string | null, home: string): Promise<Record<string, boolean>> {
  const files = [userSettings(home), ...(root ? [path.join(root, '.claude', 'settings.json'), path.join(root, '.claude', 'settings.local.json')] : [])];
  const out: Record<string, boolean> = {};
  for (const f of files) {
    const e = (await readJson(f))?.enabledPlugins;
    if (Array.isArray(e)) e.forEach(id => typeof id === 'string' && (out[id] = true));
    else if (e && typeof e === 'object') for (const [id, v] of Object.entries(e)) out[id] = v === true;
  }
  return out;
}

/** Kurulu plugin'ler (kullanıcı kapsamı ya da bu projeye kurulmuş olanlar). */
export async function installedPlugins(root: string | null, home = os.homedir()): Promise<Plugin[]> {
  const installed = (await readJson(path.join(pluginsDir(home), 'installed_plugins.json')))?.plugins ?? {};
  const enabled = await enabledMap(root, home);
  const markets = await listMarketplaces(home);
  const out: Plugin[] = [];
  for (const [id, entries] of Object.entries<any>(installed)) {
    const e = (Array.isArray(entries) ? entries : []).find(x => x?.scope === 'user' || (root && x?.projectPath && samePath(x.projectPath, root)));
    if (!e?.installPath || !(await exists(e.installPath))) continue;
    const at = id.lastIndexOf('@'),
      name = at > 0 ? id.slice(0, at) : id,
      marketplace = at > 0 ? id.slice(at + 1) : '';
    const { source: _, ...entry } = markets.find(m => m.name === marketplace)?.plugins.find(p => p.name === name) ?? ({} as MarketplaceEntry);
    const manifest = { ...entry, ...((await readJson(path.join(e.installPath, '.claude-plugin', 'plugin.json'))) ?? {}) };
    out.push({
      id,
      name: typeof manifest.name === 'string' ? manifest.name : name,
      marketplace,
      root: e.installPath,
      version: String(e.version ?? manifest.version ?? ''),
      description: String(manifest.description ?? ''),
      enabled: enabled[id] === true,
      manifest,
      dataDir: path.join(pluginsDir(home), 'data', `${name}-${marketplace}`.replace(/[^\w.-]/g, '-')),
    });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

export const enabledPlugins = async (root: string | null, home = os.homedir()) => (await installedPlugins(root, home)).filter(p => p.enabled);

// ---------- Bileşenler ----------

/** ${CLAUDE_PLUGIN_ROOT}/${CLAUDE_PLUGIN_DATA}: metinlerde yerine konur, komutlara ortam değişkeni olarak da verilir. */
export const pluginEnv = (p: Plugin) => ({ CLAUDE_PLUGIN_ROOT: p.root, CLAUDE_PLUGIN_DATA: p.dataDir });
export function substitute<T>(value: T, p: Pick<Plugin, 'root' | 'dataDir'>): T {
  const fix = (s: string) =>
    s.replaceAll('${CLAUDE_PLUGIN_ROOT}', p.root.replaceAll('\\', '/')).replaceAll('${CLAUDE_PLUGIN_DATA}', p.dataDir.replaceAll('\\', '/'));
  const walk = (v: any): any =>
    typeof v === 'string'
      ? fix(v)
      : Array.isArray(v)
        ? v.map(walk)
        : v && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]))
          : v;
  return walk(value);
}

/** Varsayılan klasör + manifest'teki ek yollar (plugin içinde kalanlar). */
const extraPaths = (p: Plugin, key: string, def: string[]) => {
  const extra = [p.manifest[key]]
    .flat()
    .filter((s): s is string => typeof s === 'string')
    .map(s => path.resolve(p.root, s));
  return [...new Set([...def.map(d => path.join(p.root, d)), ...extra])].filter(x => x === p.root || inside(p.root, x));
};

/** .md dosyaları: yol bir dosyaysa kendisi, klasörse içindekiler. */
async function mdFiles(paths: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const x of paths) {
    const st = await fs.stat(x).catch(() => null);
    if (st?.isFile() && x.endsWith('.md')) out.push(x);
    else if (st?.isDirectory()) for (const f of (await fs.readdir(x).catch(() => [])).filter(f => f.endsWith('.md')).sort()) out.push(path.join(x, f));
  }
  return out;
}

/** Skill'ler (skills/<ad>/SKILL.md; manifest yolu doğrudan bir skill klasörü de olabilir) ve komutlar (commands/*.md). */
export async function pluginSkillFiles(p: Plugin): Promise<{ name: string; file: string; command: boolean }[]> {
  const out: { name: string; file: string; command: boolean }[] = [];
  for (const dir of extraPaths(p, 'skills', ['skills'])) {
    if (await exists(path.join(dir, 'SKILL.md'))) {
      out.push({ name: path.basename(dir), file: path.join(dir, 'SKILL.md'), command: false });
      continue;
    }
    for (const d of (await fs.readdir(dir, { withFileTypes: true }).catch(() => [])).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = path.join(dir, d.name, 'SKILL.md');
      if (d.isDirectory() && (await exists(file))) out.push({ name: d.name, file, command: false });
    }
  }
  for (const file of await mdFiles(extraPaths(p, 'commands', ['commands']))) out.push({ name: path.basename(file, '.md'), file, command: true });
  return out;
}

export const pluginAgentFiles = (p: Plugin) => mdFiles(extraPaths(p, 'agents', ['agents']));
export const pluginOutputStyleFiles = (p: Plugin) => mdFiles(extraPaths(p, 'outputStyles', ['output-styles']));

/** Nesne ya da JSON dosyası yolu (listesi); dosyalarda `key` altındaki kısım. */
async function configs(p: Plugin, key: string, defFile: string, inner: string): Promise<Record<string, any>[]> {
  const v = p.manifest[key];
  const out: Record<string, any>[] = [];
  const files = [
    ...new Set([
      path.join(p.root, defFile),
      ...[v]
        .flat()
        .filter((s): s is string => typeof s === 'string')
        .map(s => path.resolve(p.root, s)),
    ]),
  ];
  for (const f of files) {
    if (!inside(p.root, f)) continue;
    const j = await readJson(f);
    if (j && typeof j === 'object') out.push(j[inner] && typeof j[inner] === 'object' ? j[inner] : j);
  }
  for (const o of [v].flat()) if (o && typeof o === 'object') out.push(o[inner] && typeof o[inner] === 'object' ? o[inner] : o);
  return out.map(o => substitute(o, p));
}

/** { Olay: [grup] } nesneleri (hooks/hooks.json + manifest). */
export const pluginHookConfigs = (p: Plugin) => configs(p, 'hooks', path.join('hooks', 'hooks.json'), 'hooks');
/** MCP sunucuları; Claude Code gibi plugin_<plugin>_<ad> adıyla (araçlar mcp__plugin_<plugin>_<ad>__…). */
export async function pluginMcpServers(p: Plugin): Promise<Record<string, any>> {
  const out: Record<string, any> = {};
  for (const c of await configs(p, 'mcpServers', '.mcp.json', 'mcpServers')) {
    for (const [name, cfg] of Object.entries(c))
      if (cfg && typeof cfg === 'object') out[`plugin_${p.name}_${name}`] = { ...cfg, env: { ...pluginEnv(p), ...(cfg as any).env } };
  }
  return out;
}
/** LSP sunucuları; plugin:<plugin>:<ad> adıyla. */
export async function pluginLspServers(p: Plugin): Promise<Record<string, any>> {
  const out: Record<string, any> = {};
  for (const c of await configs(p, 'lspServers', '.lsp.json', 'lspServers')) {
    for (const [name, cfg] of Object.entries(c))
      if (cfg && typeof cfg === 'object') out[`plugin:${p.name}:${name}`] = { ...cfg, env: { ...pluginEnv(p), ...(cfg as any).env } };
  }
  return out;
}

/** Arayüz için: plugin'in getirdikleri. */
export async function pluginSummary(p: Plugin) {
  const sk = await pluginSkillFiles(p);
  const hooks = (await pluginHookConfigs(p)).reduce((n, c) => n + Object.values(c).flat().length, 0);
  return {
    skills: sk.filter(s => !s.command).length,
    commands: sk.filter(s => s.command).length,
    agents: (await pluginAgentFiles(p)).length,
    hooks,
    mcp: Object.keys(await pluginMcpServers(p)).length,
    lsp: Object.keys(await pluginLspServers(p)).length,
  };
}

// ---------- Kurulum ----------

/** "sahip/depo", git adresi ya da yerel klasör. */
export async function addMarketplace(input: string, home = os.homedir()): Promise<string> {
  input = input.trim();
  const dir = pluginsDir(home),
    knownFile = path.join(dir, 'known_marketplaces.json');
  const known = (await readJson(knownFile)) ?? {};
  let source: object,
    loc: string,
    tmp: string | null = null;
  if (
    !/^[\w.-]+\/[\w.-]+$/.test(input) &&
    (await fs.stat(path.resolve(input)).then(
      s => s.isDirectory(),
      () => false,
    ))
  ) {
    loc = path.resolve(input);
    source = { source: 'directory', path: loc };
  } else {
    const url = /^[\w.-]+\/[\w.-]+$/.test(input) ? `https://github.com/${input.replace(/\.git$/, '')}.git` : input;
    if (!/^(https?:\/\/|git@|ssh:\/\/|file:\/\/)/.test(url)) throw new Error(t('Pazar yeri: "sahip/depo", git adresi ya da var olan bir klasör olmalı.'));
    source = /^[\w.-]+\/[\w.-]+$/.test(input) ? { source: 'github', repo: input.replace(/\.git$/, '') } : { source: 'git', url };
    tmp = loc = path.join(dir, 'marketplaces', `.yeni-${Date.now()}`);
    await fs.mkdir(path.dirname(tmp), { recursive: true });
    try {
      await git(['clone', '--depth', '1', url, tmp]);
    } catch (e) {
      await fs.rm(tmp, { recursive: true, force: true });
      throw new Error(t('git clone başarısız: {0}', gitError(e)));
    }
  }
  const j = await readJson(path.join(loc, '.claude-plugin', 'marketplace.json'));
  const name = typeof j?.name === 'string' && /^[\w.-]+$/.test(j.name) ? j.name : null;
  const fail = async (msg: string) => {
    if (tmp) await fs.rm(tmp, { recursive: true, force: true });
    throw new Error(msg);
  };
  if (!name || !Array.isArray(j.plugins)) return fail(t('.claude-plugin/marketplace.json bulunamadı ya da "name"/"plugins" eksik.'));
  if (known[name]) return fail(`"${name}" pazar yeri zaten ekli.`);
  if (tmp) {
    loc = path.join(dir, 'marketplaces', name);
    await fs.rm(loc, { recursive: true, force: true });
    await fs.rename(tmp, loc);
  }
  known[name] = { source, installLocation: loc, lastUpdated: new Date().toISOString() };
  await writeJson(knownFile, known);
  return name;
}

export async function updateMarketplace(name: string, home = os.homedir()) {
  const knownFile = path.join(pluginsDir(home), 'known_marketplaces.json');
  const known = (await readJson(knownFile)) ?? {};
  const k = known[name];
  if (!k) throw new Error(t('"{0}" pazar yeri yok.', name));
  if (await exists(path.join(k.installLocation, '.git'))) {
    try {
      await git(['pull', '--ff-only'], k.installLocation);
    } catch (e) {
      throw new Error(t('git pull başarısız: {0}', gitError(e)));
    }
  }
  k.lastUpdated = new Date().toISOString();
  await writeJson(knownFile, known);
}

/** Kurulu plugin'ler kalır; klonlanmış klasör silinir (yerel klasöre dokunulmaz). */
export async function removeMarketplace(name: string, home = os.homedir()) {
  const knownFile = path.join(pluginsDir(home), 'known_marketplaces.json');
  const known = (await readJson(knownFile)) ?? {};
  const loc = known[name]?.installLocation;
  delete known[name];
  await writeJson(knownFile, known);
  if (loc && inside(path.join(pluginsDir(home), 'marketplaces'), loc)) await fs.rm(loc, { recursive: true, force: true });
}

/** Pazardaki plugin'i cache/<pazar>/<ad>/<sürüm> altına kurar ve etkinleştirir; kuruluysa yeniden kurar. */
export async function installPlugin(id: string, home = os.homedir()): Promise<Plugin> {
  const at = id.lastIndexOf('@'),
    name = id.slice(0, at),
    mk = id.slice(at + 1);
  const market = (await listMarketplaces(home)).find(m => m.name === mk);
  const entry = market?.plugins.find(p => p.name === name);
  if (at <= 0 || !market || !entry) throw new Error(t('{0} bulunamadı (ad@pazar).', id));
  const dir = pluginsDir(home),
    work = path.join(dir, 'cache', `.yeni-${Date.now()}`);
  await fs.mkdir(path.dirname(work), { recursive: true });
  let sha: string | undefined,
    src = work;
  try {
    const s = entry.source;
    if (typeof s === 'string') {
      const from = path.resolve(market.installLocation, s);
      if (!samePath(from, market.installLocation) && !inside(market.installLocation, from)) throw new Error(t('Kaynak pazar yeri klasörünün dışında: {0}', s));
      await fs.cp(from, work, { recursive: true, filter: f => path.basename(f) !== '.git' });
    } else if (['github', 'url', 'git', 'git-subdir'].includes(s.source)) {
      const url = s.source === 'github' ? `https://github.com/${s.repo}.git` : s.url;
      if (!url) throw new Error(t('Kaynakta url/repo yok.'));
      try {
        await git(['clone', '--depth', '1', ...(s.ref ? ['--branch', s.ref] : []), url, work]);
        if (s.sha) {
          await git(['fetch', '--depth', '1', 'origin', s.sha], work);
          await git(['checkout', '-q', s.sha], work);
        }
        sha = await git(['rev-parse', 'HEAD'], work);
      } catch (e) {
        throw new Error(`git: ${gitError(e)}`);
      }
      if (s.source === 'git-subdir') {
        src = path.resolve(work, s.path ?? '');
        if (!inside(work, src) || !(await exists(src))) throw new Error(t('Depoda "{0}" klasörü yok.', s.path));
      }
    } else throw new Error(t('"{0}" kaynak türü desteklenmiyor (npm yok).', s.source));
    await fs.rm(path.join(src, '.git'), { recursive: true, force: true });
    const pj = (await readJson(path.join(src, '.claude-plugin', 'plugin.json'))) ?? {};
    const version = String(pj.version ?? entry.version ?? sha?.slice(0, 12) ?? 'unknown').replace(/[^\w.+-]/g, '_');
    const dest = path.join(dir, 'cache', mk, name, version);
    const listFile = path.join(dir, 'installed_plugins.json');
    const list = (await readJson(listFile)) ?? { version: 2, plugins: {} };
    list.plugins ??= {};
    const prev = (list.plugins[id] ?? []).find((x: any) => x?.scope === 'user');
    await fs.rm(dest, { recursive: true, force: true });
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.rename(src, dest);
    if (prev?.installPath && !samePath(prev.installPath, dest) && inside(path.join(dir, 'cache'), prev.installPath))
      await fs.rm(prev.installPath, { recursive: true, force: true });
    const now = new Date().toISOString();
    list.plugins[id] = [
      ...(list.plugins[id] ?? []).filter((x: any) => x?.scope !== 'user'),
      { scope: 'user', installPath: dest, version, installedAt: prev?.installedAt ?? now, lastUpdated: now, ...(sha ? { gitCommitSha: sha } : {}) },
    ];
    await writeJson(listFile, list);
    await editUserSettings(home, j => {
      j.enabledPlugins = { ...j.enabledPlugins, [id]: true };
    });
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
  const p = (await installedPlugins(null, home)).find(x => x.id === id);
  if (!p) throw new Error(t('{0} kuruldu ama okunamadı.', id));
  return p;
}

export async function uninstallPlugin(id: string, home = os.homedir()) {
  const dir = pluginsDir(home),
    listFile = path.join(dir, 'installed_plugins.json');
  const list = (await readJson(listFile)) ?? { version: 2, plugins: {} };
  const entries: any[] = list.plugins?.[id] ?? [];
  for (const e of entries.filter(x => x?.scope === 'user'))
    if (e.installPath && inside(path.join(dir, 'cache'), e.installPath)) await fs.rm(e.installPath, { recursive: true, force: true });
  const rest = entries.filter(x => x?.scope !== 'user');
  if (rest.length) list.plugins[id] = rest;
  else delete list.plugins?.[id];
  await writeJson(listFile, list);
  await editUserSettings(home, j => {
    if (j.enabledPlugins && typeof j.enabledPlugins === 'object') delete j.enabledPlugins[id];
  });
}

export const setPluginEnabled = (id: string, on: boolean, home = os.homedir()) =>
  editUserSettings(home, j => {
    j.enabledPlugins = { ...(j.enabledPlugins && typeof j.enabledPlugins === 'object' && !Array.isArray(j.enabledPlugins) ? j.enabledPlugins : {}), [id]: on };
  });
