// Claude Code uyumlu hook'lar: ~/.claude/settings.json ile projedeki .claude/settings.json ve
// .claude/settings.local.json içindeki "hooks" + etkin plugin'lerin hooks/hooks.json'u (kullanıcı kapsamında). Girdi stdin'e JSON, çıkış kodu 2 = engelle, JSON çıktı desteklenir.
// ponytail: sadece "command" türü ve aşağıdaki olaylar; prompt hook'ları, updatedInput ve Notification'ın idle_prompt'u yok.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { findGitBash, killTree, spawnShell, type Shell } from './tools.ts';
import { parseRules, type Rule } from './rules.ts';
import { enabledPlugins, pluginEnv, pluginHookConfigs } from './plugins.ts';
import { t } from '../i18n.ts';

const EVENTS = [
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'UserPromptSubmit',
  'Stop',
  'SubagentStart',
  'SubagentStop',
  'SessionStart',
  'SessionEnd',
  'PreCompact',
  'Notification',
] as const;
export type HookEvent = (typeof EVENTS)[number];

export interface Hook {
  event: HookEvent;
  matcher: string;
  command: string;
  timeout: number;
  scope: 'user' | 'project';
  /** Plugin hook'u: CLAUDE_PLUGIN_ROOT/CLAUDE_PLUGIN_DATA. */
  env?: Record<string, string>;
}
export interface HookSet {
  hooks: Hook[];
  /** Aynı dosyalardaki "permissions" kuralları. */
  rules: Rule[];
  /** Proje hook'ları ya da proje allow kuralları varsa onay anahtarı (içerik değişince değişir). */
  projectKey: string | null;
  errors: string[];
  /** Seçili çıktı stili ("outputStyle"; yerel > proje > kullanıcı). */
  outputStyle?: string;
}

export type SettingsScope = 'user' | 'project' | 'local';
export const settingsPath = (scope: SettingsScope, root: string, home = os.homedir()) =>
  scope === 'user' ? path.join(home, '.claude', 'settings.json') : path.join(root, '.claude', scope === 'local' ? 'settings.local.json' : 'settings.json');

/** Ayar dosyasındaki permissions[kind] listesine kural ekler/çıkarır; diğer alanlar korunur, bozuk JSON'un üzerine yazılmaz. */
/** Ayar dosyasını okuyup fn ile değiştirir, diğer anahtarlara dokunmadan yazar. */
export async function editSettings(file: string, fn: (j: any) => void): Promise<void> {
  const raw = await fs.readFile(file, 'utf8').catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return '{}';
    throw e;
  });
  const j = JSON.parse(raw);
  fn(j);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `${JSON.stringify(j, null, 2)}\n`);
}

export const editPermission = (file: string, kind: Rule['kind'], text: string, add: boolean) =>
  editSettings(file, j => {
    const p = (j.permissions ??= {});
    const list: string[] = Array.isArray(p[kind]) ? p[kind] : [];
    p[kind] = add ? [...new Set([...list, text])] : list.filter(t => t !== text);
  });

export async function loadHooks(root: string | null, home = os.homedir()): Promise<HookSet> {
  const files: [string, Hook['scope']][] = [[settingsPath('user', '', home), 'user']];
  if (root) files.push([settingsPath('project', root), 'project'], [settingsPath('local', root), 'project']);
  const hooks: Hook[] = [],
    rules: Rule[] = [],
    errors: string[] = [];
  let disabled = false,
    outputStyle: string | undefined;
  const addGroups = (config: unknown, scope: Hook['scope'], env?: Record<string, string>) => {
    for (const [event, groups] of Object.entries(config && typeof config === 'object' ? config : {})) {
      if (!EVENTS.includes(event as HookEvent) || !Array.isArray(groups)) continue;
      for (const g of groups) {
        for (const h of Array.isArray(g?.hooks) ? g.hooks : []) {
          if (h?.type !== 'command' || typeof h.command !== 'string' || !h.command.trim()) continue;
          const timeout = Number(h.timeout) > 0 ? Number(h.timeout) : 60;
          hooks.push({
            event: event as HookEvent,
            matcher: typeof g.matcher === 'string' ? g.matcher : '',
            command: h.command,
            timeout,
            scope,
            ...(env ? { env } : {}),
          });
        }
      }
    }
  };
  for (const [file, scope] of files) {
    const text = await fs.readFile(file, 'utf8').catch(() => null);
    if (text === null) continue;
    let j;
    try {
      j = JSON.parse(text);
    } catch (e) {
      errors.push(`${file}: ${(e as Error).message}`);
      continue;
    }
    if (j?.disableAllHooks === true) disabled = true;
    if (typeof j?.outputStyle === 'string') outputStyle = j.outputStyle;
    rules.push(...parseRules(j?.permissions, scope));
    addGroups(j?.hooks, scope);
  }
  // Plugin'i kullanıcı kurdu: hook'ları kullanıcınınkiler gibi onaysız.
  for (const p of await enabledPlugins(root, home)) for (const c of await pluginHookConfigs(p)) addGroups(c, 'user', pluginEnv(p));
  if (disabled) hooks.length = 0;
  const project = hooks.filter(h => h.scope === 'project');
  // Proje allow kuralları da onaya tabi: klonlanan bir depo kendine komut izni veremesin. deny/ask sadece kısıtlar.
  const allow = rules.filter(r => r.scope === 'project' && r.kind === 'allow').map(r => r.text);
  const projectKey =
    project.length || allow.length
      ? crypto
          .createHash('sha256')
          .update(JSON.stringify(allow.length ? [root, project, allow] : [root, project]))
          .digest('hex')
          .slice(0, 16)
      : null;
  return { hooks, rules, projectKey, errors, outputStyle };
}

/** Claude Code'daki araç adları: kullanıcıların mevcut matcher'ları (Edit|Write, Bash…) çalışsın. */
const CC_NAMES: Record<string, string> = {
  read_file: 'Read',
  edit_file: 'Edit',
  write_file: 'Write',
  glob: 'Glob',
  grep: 'Grep',
  codebase_search: 'CodebaseSearch',
  bash: 'Bash',
  bash_output: 'BashOutput',
  kill_shell: 'KillShell',
  todo_write: 'TodoWrite',
  web_fetch: 'WebFetch',
  web_search: 'WebSearch',
  skill: 'Skill',
  exit_plan_mode: 'ExitPlanMode',
  lsp: 'LSP',
  agent: 'Task',
  ask_user: 'AskUserQuestion',
  notebook_edit: 'NotebookEdit',
  cron_create: 'CronCreate',
  cron_list: 'CronList',
  cron_delete: 'CronDelete',
};
export const hookToolName = (name: string) => CC_NAMES[name] ?? name;

/** Boş ya da "*" hepsi; değilse tam eşleşen düzenli ifade (Edit|Write, mcp__github__.*). Sagent adı da eşleşir. */
export function matches(matcher: string, names: string[]): boolean {
  if (!matcher || matcher === '*') return true;
  try {
    const re = new RegExp(`^(?:${matcher})$`);
    return names.some(n => re.test(n));
  } catch {
    return names.includes(matcher);
  }
}

/** Dosya araçlarına Claude Code'daki gibi mutlak file_path eklenir. */
export function hookToolInput(name: string, args: Record<string, unknown>, root: string): Record<string, unknown> {
  if (typeof args.path !== 'string') return args;
  if (name === 'notebook_edit') return { ...args, notebook_path: path.resolve(root, args.path) };
  return ['read_file', 'edit_file', 'write_file'].includes(name) ? { ...args, file_path: path.resolve(root, args.path) } : args;
}

export interface HookOutcome {
  /** Çıkış kodu 2, decision:block ya da permissionDecision:deny → gerekçe (modele gider). */
  block?: string;
  /** PreToolUse izin istemeden onayladı. */
  allow?: boolean;
  /** continue:false → ajan durur, gerekçe kullanıcıya. */
  stop?: string;
  /** additionalContext (UserPromptSubmit/SessionStart'ta düz stdout da) → modele. */
  context: string[];
  /** systemMessage ve hook hataları → kullanıcıya. */
  notices: string[];
}

/** Tek hook'un sonucunu Claude Code kurallarıyla sonuca işler. */
export function interpret(event: HookEvent, code: number | null, stdout: string, stderr: string, out: HookOutcome, label: string) {
  if (code === 2) {
    out.block ??= stderr.trim() || `Blocked by a ${event} hook.`;
    return;
  }
  if (code !== 0) {
    out.notices.push(
      t("{0} hook'u başarısız ({1}): {2}", event, label, stderr.trim().split('\n')[0] || (code === null ? t('zaman aşımı') : t('çıkış kodu {0}', code))),
    );
    return;
  }
  const text = stdout.trim();
  let j = null;
  if (text.startsWith('{'))
    try {
      j = JSON.parse(text);
    } catch {
      /* düz metin */
    }
  if (!j || typeof j !== 'object') {
    if (text && (event === 'UserPromptSubmit' || event === 'SessionStart')) out.context.push(text);
    return;
  }
  const h = j.hookSpecificOutput ?? {};
  if (j.continue === false) out.stop ??= j.stopReason || `Stopped by a ${event} hook.`;
  if (typeof j.systemMessage === 'string' && j.systemMessage.trim()) out.notices.push(j.systemMessage.trim());
  if (j.decision === 'block' || h.permissionDecision === 'deny') out.block ??= h.permissionDecisionReason || j.reason || `Blocked by a ${event} hook.`;
  else if (j.decision === 'approve' || h.permissionDecision === 'allow') out.allow = true;
  if (typeof h.additionalContext === 'string' && h.additionalContext.trim()) out.context.push(h.additionalContext.trim());
}

/** Claude Code hook'ları bash sözdizimiyle yazılır: Windows'ta Git Bash varsa o. */
const hookShell = (): Shell => (process.platform !== 'win32' || findGitBash() ? 'bash' : 'powershell');

async function exec(h: Hook, input: string, root: string, signal: AbortSignal): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const proc = spawnShell(h.command, root, hookShell(), 'pipe', { CLAUDE_PROJECT_DIR: root, ...h.env });
  let stdout = '',
    stderr = '',
    timedOut = false;
  proc.stdout!.setEncoding('utf8').on('data', d => {
    if (stdout.length < 200_000) stdout += d;
  });
  proc.stderr!.setEncoding('utf8').on('data', d => {
    if (stderr.length < 200_000) stderr += d;
  });
  proc.stdin!.on('error', () => {}); // komut stdin'i okumadan bitebilir
  proc.stdin!.end(input);
  const kill = () => killTree(proc);
  const timer = setTimeout(() => {
    timedOut = true;
    kill();
  }, h.timeout * 1000);
  signal.addEventListener('abort', kill, { once: true });
  const code = await new Promise<number | null>(res => {
    proc.on('error', e => {
      stderr += String(e);
      res(1);
    });
    proc.on('close', res);
  });
  clearTimeout(timer);
  signal.removeEventListener('abort', kill);
  return { code: timedOut ? null : code, stdout, stderr };
}

/** Olaya (ve araç adına) uyan hook'ları paralel çalıştırır. Uyan yoksa hiçbir şey başlatmaz. */
export async function runHooks(
  hooks: Hook[],
  event: HookEvent,
  input: Record<string, unknown>,
  o: { root: string; signal: AbortSignal; names?: string[] },
): Promise<HookOutcome> {
  const out: HookOutcome = { context: [], notices: [] };
  const list = hooks.filter(h => h.event === event && (!o.names || matches(h.matcher, o.names)));
  if (!list.length) return out;
  const json = JSON.stringify({ ...input, cwd: input.cwd ?? o.root, hook_event_name: event });
  const results = await Promise.all(list.map(h => exec(h, json, o.root, o.signal)));
  results.forEach((r, i) => interpret(event, r.code, r.stdout, r.stderr, out, list[i].command.slice(0, 60)));
  return out;
}
