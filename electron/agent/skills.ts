// Claude Code uyumlu skill'ler: .claude/skills/<ad>/SKILL.md ve eski .claude/commands/<ad>.md (~/.claude, proje ve
// etkin plugin'ler; plugin'dekiler "plugin:ad").
// !`komut` çalıştırma tools.ts skillText'te (izin sistemi üzerinden).
// ponytail: allowed-tools ön izni, context: fork ve $1 kısaltmaları yok; "Tümüne izin ver" modu ilkini karşılıyor.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { enabledPlugins, pluginAgentFiles, pluginOutputStyleFiles, pluginSkillFiles, substitute, type Plugin } from './plugins.ts';
import { t } from '../i18n.ts';
import { SAGENT_GUIDE } from './guide.ts';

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
  /** Yerleşik skill: dosya yerine metin. */
  text?: string;
}

/** Yerleşik: kullanıcı Sagent'ı sorunca model yükler; / menüsünde yok. Aynı adlı kullanıcı skill'i bunu ezer. */
const BUILTIN_SKILLS: Skill[] = [
  {
    name: 'sagent-guide',
    model: true,
    user: false,
    file: '',
    text: SAGENT_GUIDE,
    description:
      'How to use Sagent itself: layout, panels, keyboard shortcuts, slash commands, settings, permission modes and rules, which project files it reads, debugger, tests, git/GitHub, headless CLI. Load it whenever the user asks how to do something in Sagent or where a setting is. Not needed for coding tasks (writing code, simulations, previews): your instructions already cover those.',
  },
];

/** YAML ön bilgisinin skill'lerde kullanılan kısmı: `anahtar: değer`, tırnaklar, girintili devam satırları ve >/| blokları. */
export function parseFrontmatter(text: string): { data: Record<string, string>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/.exec(text);
  if (!m) return { data: {}, body: text };
  const data: Record<string, string> = {};
  let key = '',
    literal = false;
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
      description:
        data.description ||
        body
          .trim()
          .split('\n')[0]
          .replace(/^#+\s*/, ''),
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
  for (const s of BUILTIN_SKILLS) if (!found.has(s.name)) found.set(s.name, s);
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Sistem prompt'undaki liste: sadece ad + kısa açıklama; gövde skill aracıyla istendiğinde yüklenir. */
export function skillList(skills: Skill[], budget = 6000): string {
  const lines: string[] = [];
  let used = 0;
  for (const s of skills.filter(s => s.model)) {
    const line = `- ${s.name}: ${s.description.length > 200 ? s.description.slice(0, 199) + '…' : s.description}`;
    if ((used += line.length) > budget) {
      lines.push(`- … (more skills exist; the skill tool lists them if a name is wrong)`);
      break;
    }
    lines.push(line);
  }
  return lines.length
    ? `# Skills
Skills are instructions for specific kinds of tasks. When the task matches a skill's description, call the skill tool with its name first, then follow what it returns.
${lines.join('\n')}`
    : '';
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
  if (s.text) return args ? `${s.text}\n\nARGUMENTS: ${args}` : s.text;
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
  /** Nereden geldi (yerleşikte yok). */
  scope?: 'project' | 'user' | 'plugin';
  file?: string;
}

const BUILTIN_AGENTS: AgentDef[] = [
  { name: 'general-purpose', description: 'Researches complex questions, searches code and carries out multi-step tasks, including changes.', prompt: '' },
  {
    name: 'Explore',
    readOnly: true,
    description:
      'Fast read-only agent for exploring the codebase: finding files, searching code, answering how something works. Say how thorough it should be.',
    prompt: 'You are read-only: search and read, never modify files or run commands that change anything. Report file paths with line numbers.',
  },
];

/** Claude Code uyumlu alt ajanlar: .claude/agents/<ad>.md; aynı ad: proje > kişisel > yerleşik. */
// ponytail: `disallowedTools` yok sayılır.
/** Yeni alt ajan dosyası (Claude Code biçimi): <kapsam>/.claude/agents/<ad>.md. Varsa üzerine yazmaz. */
export async function createAgent(dir: string, a: { name: string; description: string; tools?: string; model?: string; prompt: string }): Promise<string> {
  const name = a.name.trim();
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new Error(t('Ad küçük harf, rakam ve tire olmalı (ör. code-reviewer).'));
  const line = (v?: string) => (v ?? '').replace(/\s+/g, ' ').trim();
  if (!line(a.description)) throw new Error(t('Açıklama gerekli: ana ajan bu alt ajanı ne zaman kullanacağını buradan anlar.'));
  const file = path.join(dir, `${name}.md`);
  const head = [
    `name: ${name}`,
    `description: ${line(a.description)}`,
    ...(line(a.tools) ? [`tools: ${line(a.tools)}`] : []),
    ...(line(a.model) ? [`model: ${line(a.model)}`] : []),
  ];
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(file, `---\n${head.join('\n')}\n---\n\n${a.prompt.trim()}\n`, { flag: 'wx' }).catch((e: NodeJS.ErrnoException) => {
    throw e.code === 'EEXIST' ? new Error(t('{0} adında bir alt ajan zaten var.', name)) : e;
  });
  return file;
}

export interface OutputStyle {
  name: string;
  description: string;
  prompt: string;
  /** false (özel stillerde varsayılan): Sagent'ın kodlama talimatları çıkar, stil talimatı yerine geçer. */
  keepCoding: boolean;
  scope?: 'project' | 'user' | 'plugin';
  file?: string;
}

const BUILTIN_STYLES = (): OutputStyle[] => [
  {
    name: 'Explanatory',
    keepCoding: true,
    description: t('Görevi yaparken seçimlerini ve kod tabanındaki desenleri kısa öğretici notlarla açıklar.'),
    prompt: `Besides doing the task, help the user understand this codebase and your decisions. Before and after you write code, add short insights specific to this code (not general programming facts) in this form:
"★ Insight ─────────────────────────────────────
[2-3 key points]
─────────────────────────────────────────────────"
Insights go in the conversation, never in the code. Being thorough is more important than being brief in this style.`,
  },
  {
    name: 'Learning',
    keepCoding: true,
    description: t('Birlikte yapar: tasarım kararı içeren küçük kod parçalarını (2-10 satır) sana yazdırır, kalanını kendisi yapar.'),
    prompt: `The user wants to learn by doing. Do the routine work yourself, but when a piece of code involves a real design decision (business logic, error handling strategy, choosing between approaches) and is 2-10 lines, let the user write it:
1. Prepare everything around it, then add a TODO(human) marker at that spot in the file (exactly one at a time).
2. Stop and ask the user to write it, in this form:
"● Learn by Doing
Context: [what is built and why this part matters]
Your task: [the function or section, in which file, and the TODO(human) marker]
Guidance: [trade-offs and things to consider]"
3. Wait for their code. After they write it, briefly explain one insight about it.
Also add short "★ Insight" notes about patterns in this codebase as you work.`,
  },
];

/** Çıktı stilleri: yerleşikler + .claude/output-styles/*.md (proje > kişisel) + plugin'ler. "default" listede yok. */
export async function loadOutputStyles(root: string | null, home = os.homedir()): Promise<OutputStyle[]> {
  const found = new Map<string, OutputStyle>();
  const add = async (file: string, scope: OutputStyle['scope'], plugin?: Plugin) => {
    const text = await fs.readFile(file, 'utf8').catch(() => '');
    const { data, body } = parseFrontmatter(plugin ? substitute(text, plugin) : text);
    const base = (data.name || path.basename(file, '.md')).trim();
    const name = plugin && base ? `${plugin.name}:${base}` : base;
    if (!name || found.has(name.toLowerCase()) || !body.trim()) return;
    found.set(name.toLowerCase(), {
      name,
      description: data.description ?? '',
      prompt: body.trim(),
      keepCoding: data['keep-coding-instructions'] === 'true',
      scope,
      file,
    });
  };
  for (const [dir, scope] of [
    ...(root ? [[path.join(root, '.claude', 'output-styles'), 'project'] as const] : []),
    [path.join(home, '.claude', 'output-styles'), 'user'] as const,
  ]) {
    for (const f of (await fs.readdir(dir).catch(() => [])).filter(f => f.endsWith('.md')).sort()) await add(path.join(dir, f), scope);
  }
  for (const p of await enabledPlugins(root, home)) for (const f of await pluginOutputStyleFiles(p)) await add(f, 'plugin', p);
  for (const s of BUILTIN_STYLES()) if (!found.has(s.name.toLowerCase())) found.set(s.name.toLowerCase(), s);
  return [...found.values()];
}

export async function loadAgents(root: string | null, home = os.homedir()): Promise<AgentDef[]> {
  const found = new Map<string, AgentDef>();
  const add = async (file: string, scope: AgentDef['scope'], plugin?: Plugin) => {
    const text = await fs.readFile(file, 'utf8').catch(() => '');
    const { data, body } = parseFrontmatter(plugin ? substitute(text, plugin) : text);
    const base = (data.name || path.basename(file, '.md')).trim();
    const name = plugin && base ? `${plugin.name}:${base}` : base;
    if (!name || found.has(name) || !data.description) return;
    const tools = data.tools
      ?.split(',')
      .map(t => t.trim())
      .filter(Boolean);
    found.set(name, {
      name,
      description: data.description,
      prompt: body.trim(),
      tools: tools?.length ? tools : undefined,
      model: data.model?.trim() || undefined,
      scope,
      file,
    });
  };
  for (const [dir, scope] of [
    ...(root ? [[path.join(root, '.claude', 'agents'), 'project'] as const] : []),
    [path.join(home, '.claude', 'agents'), 'user'] as const,
  ]) {
    for (const f of (await fs.readdir(dir).catch(() => [])).filter(f => f.endsWith('.md'))) await add(path.join(dir, f), scope);
  }
  for (const p of await enabledPlugins(root, home)) for (const f of await pluginAgentFiles(p)) await add(f, 'plugin', p);
  for (const a of BUILTIN_AGENTS) if (!found.has(a.name)) found.set(a.name, a);
  return [...found.values()];
}
