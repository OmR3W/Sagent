// Claude Code uyumlu skill'ler: .claude/skills/<ad>/SKILL.md ve eski .claude/commands/<ad>.md (~/.claude, proje ve
// etkin plugin'ler; plugin'dekiler "plugin:ad").
// !`komut` çalıştırma tools.ts skillText'te (izin sistemi üzerinden).
// ponytail: allowed-tools ön izni, context: fork ve $1 kısaltmaları yok; "Tümüne izin ver" modu ilkini karşılıyor.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { enabledPlugins, pluginAgentFiles, pluginSkillFiles, substitute, type Plugin } from './plugins.ts';

export interface Skill {
  name: string;
  description: string;
  hint?: string;
  /** Model skill aracıyla çağırabilir (disable-model-invocation değil). */
  model: boolean;
  /** Kullanıcı /ad ile çağırabilir (user-invocable: false değil). */
  user: boolean;
  file: string;
  /** Plugin'den geldiyse: metindeki ${CLAUDE_PLUGIN_ROOT}/${CLAUDE_PLUGIN_DATA} için. */
  plugin?: Pick<Plugin, 'root' | 'dataDir'>;
}

/** YAML ön bilgisinin skill'lerde kullanılan kısmı: `anahtar: değer`, tırnaklar, girintili devam satırları ve >/| blokları. */
export function parseFrontmatter(text: string): { data: Record<string, string>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/.exec(text);
  if (!m) return { data: {}, body: text };
  const data: Record<string, string> = {};
  let key = '', literal = false;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([\w-]+):[ \t]*(.*)$/.exec(line);
    if (kv) {
      key = kv[1];
      const v = kv[2].trim();
      literal = /^\|[-+]?$/.test(v);
      data[key] = /^[>|][-+]?$/.test(v) ? '' : v.replace(/^(['"])(.*)\1$/, '$2');
    } else if (key && /^\s+\S/.test(line)) {
      data[key] += (data[key] ? (literal ? '\n' : ' ') : '') + line.trim();
    }
  }
  return { data, body: text.slice(m[0].length) };
}

/** Aynı ad birden çok yerdeyse ilk bulunan kazanır: kişisel > proje, skill > command. */
export async function loadSkills(root: string | null, home = os.homedir()): Promise<Skill[]> {
  const bases = [path.join(home, '.claude'), ...(root ? [path.join(root, '.claude')] : [])];
  const found = new Map<string, Skill>();
  const entries = (dir: string) => fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const add = async (file: string, fallback: string, plugin?: Plugin) => {
    const text = await fs.readFile(file, 'utf8').catch(() => null);
    if (text === null) return;
    const { data, body } = parseFrontmatter(text);
    const base = (data.name || fallback).trim();
    const name = plugin && base ? `${plugin.name}:${base}` : base;
    if (!name || found.has(name)) return;
    found.set(name, {
      name,
      description: data.description || body.trim().split('\n')[0].replace(/^#+\s*/, ''),
      hint: data['argument-hint'] || undefined,
      model: data['disable-model-invocation'] !== 'true',
      user: data['user-invocable'] !== 'false',
      file,
      ...(plugin ? { plugin: { root: plugin.root, dataDir: plugin.dataDir } } : {}),
    });
  };
  for (const base of bases) {
    for (const d of await entries(path.join(base, 'skills'))) if (!d.isFile()) await add(path.join(base, 'skills', d.name, 'SKILL.md'), d.name);
  }
  for (const base of bases) {
    for (const d of await entries(path.join(base, 'commands'))) if (d.name.endsWith('.md')) await add(path.join(base, 'commands', d.name), d.name.slice(0, -3));
  }
  for (const p of await enabledPlugins(root, home)) for (const s of await pluginSkillFiles(p)) await add(s.file, s.name, p);
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Sistem prompt'undaki liste: sadece ad + kısa açıklama; gövde skill aracıyla istendiğinde yüklenir. */
export function skillList(skills: Skill[], budget = 6000): string {
  const lines: string[] = [];
  let used = 0;
  for (const s of skills.filter(s => s.model)) {
    const line = `- ${s.name}: ${s.description.length > 200 ? s.description.slice(0, 199) + '…' : s.description}`;
    if ((used += line.length) > budget) { lines.push(`- … (more skills exist; the skill tool lists them if a name is wrong)`); break; }
    lines.push(line);
  }
  return lines.length ? `# Skills
Skills are instructions for specific kinds of tasks. When the task matches a skill's description, call the skill tool with its name first, then follow what it returns.
${lines.join('\n')}` : '';
}

/** Skill gövdesi: $ARGUMENTS, $ARGUMENTS[N] (0'dan) ve ${CLAUDE_SKILL_DIR} yerleştirilir; yer tutucu yoksa argümanlar sona eklenir. */
export function expandSkill(text: string, dir: string, args: string): string {
  const argv = args.match(/"[^"]*"|'[^']*'|\S+/g)?.map(a => a.replace(/^(["'])(.*)\1$/, '$2')) ?? [];
  const body = parseFrontmatter(text).body;
  const had = body.includes('$ARGUMENTS');
  let out = body
    .replace(/\$\{CLAUDE_SKILL_DIR\}/g, () => dir)
    .replace(/\$ARGUMENTS\[(\d+)\]/g, (_, i) => argv[Number(i)] ?? '')
    .replace(/\$ARGUMENTS/g, () => args)
    .trim();
  if (!had && args) out += `\n\nARGUMENTS: ${args}`;
  return `Base directory for this skill: ${dir}\n\n${out}`;
}

export const skillPrompt = async (s: Skill, args: string) => {
  const text = await fs.readFile(s.file, 'utf8');
  return expandSkill(s.plugin ? substitute(text, s.plugin) : text, path.dirname(s.file), args);
};

export interface AgentDef {
  name: string;
  description: string;
  /** Sistem prompt'una eklenen talimatlar (dosyanın gövdesi). */
  prompt: string;
  /** İzin verilen araçlar (Sagent ya da Claude Code adlarıyla); yoksa hepsi. */
  tools?: string[];
  /** Sadece plan modundaki (değiştirmeyen) araçlar. */
  readOnly?: boolean;
  /** Frontmatter model: (model adı, Claude Code takma adı ya da inherit). */
  model?: string;
}

const BUILTIN_AGENTS: AgentDef[] = [
  { name: 'general-purpose', description: 'Researches complex questions, searches code and carries out multi-step tasks, including changes.', prompt: '' },
  {
    name: 'Explore', readOnly: true,
    description: 'Fast read-only agent for exploring the codebase: finding files, searching code, answering how something works. Say how thorough it should be.',
    prompt: 'You are read-only: search and read, never modify files or run commands that change anything. Report file paths with line numbers.',
  },
];

/** Claude Code uyumlu alt ajanlar: .claude/agents/<ad>.md; aynı ad: proje > kişisel > yerleşik. */
// ponytail: `disallowedTools` yok sayılır.
export async function loadAgents(root: string | null, home = os.homedir()): Promise<AgentDef[]> {
  const found = new Map<string, AgentDef>();
  const add = async (file: string, plugin?: Plugin) => {
    const text = await fs.readFile(file, 'utf8').catch(() => '');
    const { data, body } = parseFrontmatter(plugin ? substitute(text, plugin) : text);
    const base = (data.name || path.basename(file, '.md')).trim();
    const name = plugin && base ? `${plugin.name}:${base}` : base;
    if (!name || found.has(name) || !data.description) return;
    const tools = data.tools?.split(',').map(t => t.trim()).filter(Boolean);
    found.set(name, { name, description: data.description, prompt: body.trim(), tools: tools?.length ? tools : undefined, model: data.model?.trim() || undefined });
  };
  for (const dir of [...(root ? [path.join(root, '.claude', 'agents')] : []), path.join(home, '.claude', 'agents')]) {
    for (const f of (await fs.readdir(dir).catch(() => [])).filter(f => f.endsWith('.md'))) await add(path.join(dir, f));
  }
  for (const p of await enabledPlugins(root, home)) for (const f of await pluginAgentFiles(p)) await add(f, p);
  for (const a of BUILTIN_AGENTS) if (!found.has(a.name)) found.set(a.name, a);
  return [...found.values()];
}
