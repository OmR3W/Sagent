// Ajan döngüsü: model → araçlar → model… Bağlam penceresini yönetir, izinleri sorar.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { AgentEvent, Goal, Message, PermissionDecision, PermissionMode, PermissionRequest, ToolCall } from '../../src/types.ts';
import { chat as llmChat, withoutThinking, type LlmConfig, type LlmResult, type ToolDef } from './llm.ts';
import { loadAgents, loadSkills, skillList, type AgentDef, type OutputStyle } from './skills.ts';
import { mcpInstructions, mcpPrompt } from './mcp.ts';
import { hookToolInput, hookToolName, runHooks, type Hook, type HookEvent } from './hooks.ts';
import { which, type LspAccess } from './lsp.ts';
import type { BrowserAccess, SearchConfig } from './tools.ts';
import type { SemanticConfig } from './semantic.ts';
import { decide, toolDenied, type Check, type Rule } from './rules.ts';
import { repoMap } from './repomap.ts';
import { instructionDocs, loadRules, memorySection, scopedInstructions, type InstructionRule } from './memory.ts';
import { autoRisk } from './auto.ts';
import {
  callProblem,
  clipMiddle,
  finishedNotes,
  inWorkspace,
  isInside,
  resolvePath,
  runCommand,
  runTool,
  shellLabel,
  skillText,
  startAgentTask,
  toolDefs,
  toolSearchDef,
  type ChatState,
  type PermAsk,
  type Shell,
  type ToolContext,
  type ToolResult,
} from './tools.ts';
import { t } from '../i18n.ts';

const execFileAsync = promisify(execFile);

const BASE_PROMPT = `You are Sagent, an AI coding agent working in the user's project on their computer. You help with software engineering tasks: fixing bugs, adding features, refactoring, explaining code, running builds and tests.

Always respond in the language the user writes in.

# How to work
- Understand before changing: find the relevant code with glob/grep and read it. Never guess file contents, paths or APIs.
- Read a file before editing it. Use edit_file for changes to existing files; use write_file only for new files or complete rewrites.
- Do not draft file contents in your reasoning. Plan briefly (which files, what each does), then write the code directly with write_file/edit_file.
- Make the smallest change that fully solves the task and match the surrounding code style. Do not add features, files or comments nobody asked for.
- After changing code, verify it when you can (build, type-check, tests, or running it) and fix what you broke. A useful check has an expected result you can state before running it: a test that must pass, an error that must disappear, a number a formula predicts. State the expectation, run the check, then say in one sentence what it showed and what you will do next. Check the result itself, not a sign of it: a file that exists, an element that is present or a command that exited 0 does not show the result is right.
- For tasks with 3 or more steps, keep a todo list with todo_write and update it as you go.
- Start dev servers, watchers and other long-running commands with run_in_background and check them with bash_output; to wait until one is ready or done, use bash_output with wait_for/timeout instead of sleep.
- When a tool call fails, read the error and change your approach. Never repeat the same failing call.
- If you are blocked, or the request is ambiguous in a way that matters, ask the user a short question instead of guessing.
- Never run destructive commands (deleting data, force-pushing, rewriting git history) unless the user explicitly asked for it.

# Finishing
- A check that passed or answered your question settles that point: act on what it showed. Do not re-verify it, and do not reopen a conclusion you already reached unless new evidence contradicts it. A vague doubt ("maybe something is off") is not evidence.
- If a result surprises you, the check may be wrong rather than the code: first confirm it measures what you meant (the right thing, at the right moment, in the right units). An unchanged check gives the same result again, so change the check or the code before rerunning it.
- When the task is done and verified, stop and tell the user plainly, without hedging.

# Communication
- Be concise and direct. No filler, no emojis.
- Refer to code as path:line.
- When you finish, briefly summarize what you did and anything the user should know. Do not repeat file contents you already wrote.
- If what you made can be viewed in a browser (a page, an app, a running server), end with a link to it: the local URL, or file:/// followed by the file's absolute path. Clicking it opens it in the browser panel.`;

/** Hangi işe hangi araç: yalnız bu turda sunulan araçlar için satır (olmayan aracı anıp modeli şaşırtmaz). */
const TOOL_GUIDE: [string, string][] = [
  [
    'lsp',
    'To find where a symbol is defined or used, prefer lsp (definition, references) over grep: it follows imports and scopes. Results of edit_file/write_file include language-server errors for that file when a server is available; fix them before moving on.',
  ],
  ['codebase_search', 'When you do not know the names involved, start with codebase_search (search by meaning); use grep for exact text and known names.'],
  [
    'browser',
    'For web UI work, start the dev server with run_in_background, then open the page with the browser tool and check it (snapshot, console errors) before saying it works.',
  ],
  [
    'browser',
    'When the user asks for a simulation, animation, game, chart or any visual demo, write it as an HTML file in the project and show it with browser open path=<file>. It reloads by itself after every edit, so keep improving the same file and check console for errors after each change. The user controls it in the panel, so controls are part of the request, not extra features: give every parameter that matters a control that applies live, and show live readouts of the results. Keep the core logic (math, rules, state) apart from the drawing so you can check it on its own. Test a control the way the user uses it: set it, fire its event, then read back what it changed. If you cannot see the page, measure what the user would see: where each element ends up on screen, its size and its color, and compare that with what you meant.',
  ],
  [
    'agent',
    'Hand broad searches across many files and independent subtasks to the agent tool; launch independent ones in the same response so they run in parallel. Do a simple lookup yourself.',
  ],
  [
    'web_search',
    'When the answer depends on the exact API or version of a library or tool, check the installed version (manifest, lockfile, --version) and read its docs with web_search/web_fetch instead of answering from memory.',
  ],
  [
    'skill',
    'When the user asks how to do something in Sagent itself (its settings, panels, shortcuts, slash commands), load the sagent-guide skill instead of guessing. It is not needed for coding tasks.',
  ],
];
export const toolGuide = (names: Set<string>) => {
  const lines = TOOL_GUIDE.filter(([n]) => names.has(n)).map(([, l]) => `- ${l}`);
  return `# Choosing tools
- Build, test and lint with the commands under "Project facts" below (the project's own scripts); do not invent commands.${lines.length ? `\n${lines.join('\n')}` : ''}`;
};

/** Küçük modeller için: kısa talimat, az araç (Ayarlar → Ajan profili). */
const COMPACT_PROMPT = `You are Sagent, a coding agent working in the user's project. Answer in the user's language.
- Find code with glob/grep and read a file before editing it. Never guess file contents or paths.
- Change existing files with edit_file; use write_file only for new files.
- Make the smallest change that solves the task, then verify it with a build or test when you can. A check that passed is done; do not repeat it.
- If a tool fails, read the error and try something different.
- Be brief. When done, say what you changed, and link anything viewable in a browser (file:/// path or local URL).`;
const COMPACT_TOOLS = new Set([
  'read_file',
  'edit_file',
  'write_file',
  'glob',
  'grep',
  'codebase_search',
  'bash',
  'bash_output',
  'todo_write',
  'exit_plan_mode',
  'list_mcp_resources',
  'read_mcp_resource',
]);

/** Sonraki isteğe eklenir, konuşmaya yazılmaz. */
const CONTINUE_NUDGE =
  '[Your previous reply was cut off by the output token limit. Continue exactly where it stopped, without repeating anything or adding an introduction.]';
const THINK_NUDGE = '[Your reasoning used up the whole output budget before you answered. Think briefly this time and give your answer.]';

/** Kodlama talimatları istenmeyen çıktı stilinin altındaki temel (Claude Code'da keep-coding-instructions: false). */
const STYLE_BASE = `You are Sagent, an AI agent working on the user's computer. You can read, search and change files and run commands with your tools. Always respond in the language the user writes in. Never run destructive commands unless the user explicitly asked for it.`;

const PLAN_PROMPT = `# Plan mode is active
The user wants to review a plan before anything changes. Do not modify files or run commands that change anything. Research with the read-only tools, then call exit_plan_mode with a concise plan. If the user only asked a question, answer it directly without exit_plan_mode.`;

const SUBAGENT_PROMPT = `# You are a subagent
The main agent gave you the task in the user message. Work on it autonomously with your tools; you cannot ask the user anything, so if something blocks you, say so in your report. When you are done, reply with a concise final report: what you found or changed, with file paths (path:line) and the key facts. The report is the only thing the main agent sees.`;

const MANIFESTS = [
  'pyproject.toml',
  'requirements.txt',
  'setup.py',
  'Cargo.toml',
  'go.mod',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'CMakeLists.txt',
  'composer.json',
  'Gemfile',
  'deno.json',
  'pubspec.yaml',
  'Package.swift',
];
const CLI_TOOLS = [
  'git',
  'gh',
  'node',
  'npm',
  'pnpm',
  'yarn',
  'bun',
  'deno',
  'python',
  'py',
  'uv',
  'pip',
  'cargo',
  'go',
  'dotnet',
  'java',
  'mvn',
  'gradle',
  'cmake',
  'make',
  'docker',
  'rg',
];

/** Windows'un Microsoft Store'a yönlendiren python.exe kısayolu kurulu sayılmaz. */
const onPath = (c: string) => {
  const p = which(c);
  return !!p && !/[\\/]WindowsApps[\\/]python3?\.exe$/i.test(p);
};

/** Kökteki manifestlerden çıkan, modelin tahmin etmemesi gereken bilgiler: paket yöneticisi, betikler, make hedefleri, PATH'teki araçlar. */
// ponytail: yalnız kök klasör; monorepo alt paketleri ve README'deki komutlar okunmaz.
export async function projectFacts(root: string, has = onPath): Promise<string> {
  const read = (f: string) => fs.readFile(path.join(root, f), 'utf8').catch(() => null);
  const exists = async (f: string) => (await read(f)) !== null;
  const out: string[] = [];
  const pkg = await read('package.json');
  if (pkg) {
    const pm = (await exists('pnpm-lock.yaml'))
      ? 'pnpm'
      : (await exists('yarn.lock'))
        ? 'yarn'
        : (await exists('bun.lock')) || (await exists('bun.lockb'))
          ? 'bun'
          : 'npm';
    let scripts: Record<string, string> = {};
    try {
      scripts = JSON.parse(pkg).scripts ?? {};
    } catch {
      /* bozuk package.json: yalnız yönetici */
    }
    const list = Object.entries(scripts)
      .slice(0, 20)
      .map(([k, v]) => `  ${pm} run ${k}: ${String(v).length > 100 ? String(v).slice(0, 99) + '…' : v}`);
    out.push(`Node package manager: ${pm}${list.length ? `\npackage.json scripts:\n${list.join('\n')}` : ''}`);
  }
  const make = await read('Makefile');
  const targets = !make ? [] : [...new Set([...make.matchAll(/^([A-Za-z][\w.-]*):(?!=)/gm)].map(m => m[1]))].slice(0, 20);
  if (targets?.length) out.push(`Makefile targets: ${targets.join(', ')}`);
  const found = (await Promise.all(MANIFESTS.map(async f => ((await exists(f)) ? f : null)))).filter(Boolean);
  if (found.length) out.push(`Other manifests: ${found.join(', ')}`);
  const py = [await read('pyproject.toml'), await read('pytest.ini'), await read('setup.cfg'), await read('tox.ini')].join('\n');
  if (/pytest/.test(py)) out.push('Python tests: pytest');
  out.push(`Commands on PATH: ${CLI_TOOLS.filter(has).join(', ') || 'none of the common ones'}`);
  return `# Project facts (detected)\n${out.join('\n')}`;
}

/** Ortam + proje talimatları. Sohbet başına bir kez hesaplanır ki prompt öneki sabit kalsın. */
export async function environment(
  chat: Pick<ChatState, 'root' | 'dirs' | 'sandbox' | 'project' | 'headless'>,
  shell: Shell,
  memoryDir?: string,
  rules?: InstructionRule[],
): Promise<string> {
  const { root, dirs, sandbox } = chat;
  const git = async (...args: string[]) => {
    try {
      return (await execFileAsync('git', args, { cwd: root, timeout: 5000, windowsHide: true })).stdout.trim();
    } catch {
      return '';
    }
  };
  const status = await git('status', '--short', '--branch');
  const lines = status.split('\n');
  const log = status ? await git('log', '--oneline', '-5') : '';
  let env = `# Environment
Project root: ${root}${dirs?.length ? `\nAdditional working directories (part of the workspace; read and edit them like the project): ${dirs.join(', ')}` : ''}
Platform: ${process.platform}
Shell for the bash tool: ${shellLabel(shell)}${sandbox ? '\nSandbox: commands can write only inside the workspace folders and %TEMP%; writing elsewhere fails with "Access denied". The network is not blocked, but HTTPS via curl.exe/Invoke-WebRequest fails; use web_fetch.' : ''}
Date: ${new Date().toLocaleDateString('sv')}`;
  if (chat.project)
    env += `\nThis folder is a separate git worktree of the project at ${chat.project}, so parallel work does not collide. Your changes stay here until the user merges them; do not edit the original folder and do not commit. Ignored files (node_modules, build output, .env) are not copied here: install dependencies in this folder if a command needs them.`;
  if (chat.headless)
    env +=
      '\nHeadless run (sagent -p): nobody is watching. You cannot ask the user anything and every action that needs approval is denied, so do what the permission mode allows and end with a final answer that says what you did and what you could not do. In plan mode, give the plan as your final answer.';
  if (status) env += `\nGit status:\n${lines.slice(0, 20).join('\n')}${lines.length > 20 ? `\n… (${lines.length - 20} more)` : ''}`;
  if (log) env += `\nRecent commits:\n${log}`;
  env += `\n\n${await projectFacts(root)}`;

  const docs = await instructionDocs(root);
  for (const r of rules ?? (await loadRules(root))) if (!r.paths) docs.push(`## ${r.label}\n${r.text}`);
  if (docs.length) env += `\n\n# Project instructions\nThe user wrote these instructions for this project. Follow them.\n\n${docs.join('\n\n')}`;
  if (memoryDir) env += `\n\n${await memorySection(memoryDir)}`;
  return env;
}

// ---------- İzinler ----------

/** Onay sormadan çalışabilen komutlar. */
const SAFE_COMMAND = /^(ls|dir|pwd|git (status|log|diff|show)|where|which|node -v|npm -v)(\s|$)/;

/** Sormadan izin verilir mi? */
export function autoAllowed(mode: PermissionMode, ask: PermAsk, chat: ChatState): boolean {
  if (ask.kind === 'plan' || ask.kind === 'question') return false; // soru izin değil: bypass'ta da sorulur
  if (ask.kind === 'read' && ask.path && inWorkspace(chat, ask.path)) return true;
  if ((ask.kind === 'read' || ask.kind === 'edit') && ask.path && chat.memoryDir && isInside(chat.memoryDir, ask.path)) return true;
  if (mode === 'bypass') return true;
  if (mode === 'auto' && !autoRisk(ask, [chat.root, ...(chat.dirs ?? [])])) return true;
  if (ask.kind === 'edit' && mode === 'acceptEdits' && ask.path && inWorkspace(chat, ask.path)) return true;
  if (ask.kind === 'bash' && ask.key && SAFE_COMMAND.test(ask.key) && !/--output/.test(ask.request.command ?? '')) return true;
  return !!ask.key && chat.allow.has(ask.key);
}

/** İzin isteğinin kurallarla karşılaştırılan hali (Claude Code araç adlarıyla). */
function ruleCheck(ask: PermAsk): Check | null {
  const t = ask.request.tool;
  switch (ask.kind) {
    case 'bash':
      return { tools: ['Bash', t], command: ask.request.command ?? '' };
    case 'edit':
      return { tools: ['Edit', hookToolName(t), t], path: ask.path };
    case 'read':
      return { tools: ['Read', t], path: ask.path };
    case 'fetch':
      return { tools: ['WebFetch', t], domain: ask.key?.slice(6) };
    case 'mcp':
      return { tools: [t] };
    default:
      return null;
  }
}

function alwaysLabel(ask: PermAsk, chat: ChatState): string | undefined {
  if (ask.kind === 'edit') return ask.path && inWorkspace(chat, ask.path) ? t('Evet, bu oturumda düzenlemelere hep izin ver') : undefined;
  if (!ask.key) return undefined;
  if (ask.kind === 'bash') return t('Evet, bu projede "{0}" komutları için bir daha sorma', ask.key);
  if (ask.kind === 'fetch') return t('Evet, bu projede {0} için bir daha sorma', ask.key.slice(6));
  if (ask.kind === 'read') return t('Evet, proje dışını okumaya bu oturumda izin ver');
  if (ask.kind === 'mcp') return t('Evet, bu projede {0} aracı için bir daha sorma', ask.request.title.slice(5));
  return undefined;
}

/** "Bir daha sorma" seçilince .claude/settings.local.json'a yazılan kural (Claude Code ile aynı). */
export function alwaysRule(ask: PermAsk): string | undefined {
  if (!ask.key) return undefined;
  if (ask.kind === 'bash') return ask.key.includes(' ') ? `Bash(${ask.key}:*)` : `Bash(${ask.key})`; // tek kelime: sadece kendisi
  if (ask.kind === 'fetch') return `WebFetch(domain:${ask.key.slice(6)})`;
  if (ask.kind === 'mcp') return ask.key;
  return undefined;
}

// ---------- Tekrar koruması ----------

const MUTATING = new Set(['edit_file', 'write_file', 'notebook_edit']);
/** Ardışık boş tekrar LOOP_NOTE'a varınca model uyarılır; LOOP_ASK'inci tekrardan önce kullanıcıya sorulur. */
export const LOOP_NOTE = 3,
  LOOP_ASK = 5;
/** stallSec: akış başladıktan sonra bu kadar sn parça gelmezse istek takılmış sayılır (Ollama'da 5 katı). Ampirik; denetim kısaltır. */
export const timing = { stallSec: 120 };
/** Çalışan araç çağrıları (kimlik → iptal): kullanıcı tek bir komutu durdurabilir, ajan sonucu görüp devam eder. */
export const runningCalls = new Map<string, AbortController>();
/** Model başına ölçülen istem işleme hızı (token/sn): yeni sohbetin ilk isteğinde de yüzde tahmin edilsin. Uygulama açıkken tutulur. */
export const prefillRates = new Map<string, number>();

/** İlerleme-farkındalıklı tekrar sayacı: aynı çağrı aynı sonucu verdikçe (yoklamada çıktı değişirse sıfırlanır) ya da
 *  aynı dosyanın örtüşen aralığı araya düzenleme girmeden yeniden okundukça artar. Başarılı düzenleme hepsini sıfırlar. */
export function repeatGuard() {
  const streak = new Map<string, { n: number; out: string }>();
  const reads = new Map<string, [number, number][]>();
  const keyOf = (c: ToolCall) => (c.name === 'read_file' && !c.args.pages ? `read_file\0${c.args.path}` : c.name + JSON.stringify(c.args));
  return {
    /** Çalıştırmadan önceki seri uzunluğu. */
    count: (c: ToolCall) => streak.get(keyOf(c))?.n ?? 0,
    /** Çalıştırdıktan sonra: güncel seri uzunluğu. */
    record(c: ToolCall, out: string, ok: boolean): number {
      if (ok && MUTATING.has(c.name)) {
        streak.clear();
        reads.clear();
        return 0;
      }
      const k = keyOf(c),
        prev = streak.get(k);
      let same = prev?.out === out;
      if (k.startsWith('read_file\0')) {
        const from = Number(c.args.offset) || 1,
          to = from + (Number(c.args.limit) || 2000) - 1;
        const seen = reads.get(k) ?? [];
        same = seen.some(([a, b]) => from <= b && a <= to);
        reads.set(k, [...seen, [from, to]]);
      }
      const n = same ? (prev?.n ?? 0) + 1 : 1;
      streak.set(k, { n, out });
      return n;
    },
    /** Kullanıcı "devam" dedi: seri baştan sayılır. */
    forgive: (c: ToolCall) => void streak.delete(keyOf(c)),
  };
}

// ---------- Bağlam yönetimi ----------

const TRIGGER = 0.8,
  TRIM_TARGET = 0.6,
  TAIL = 0.3;
const TRIMMED_STUB = '[Old tool output removed to save context. Run the tool again if you need it.]';
const FILE_TOOLS = new Set(['read_file', 'edit_file', 'write_file']);

const charsOf = (m: Message) =>
  (m.content?.length ?? 0) +
  (m.attached?.length ?? 0) +
  (m.toolCalls ? JSON.stringify(m.toolCalls).length : 0) +
  ((m.images?.length ?? 0) + (m.image ? 1 : 0)) * 3000 +
  20;

/** Modelin gördüğü kısım: son özetten itibaren; düşürülmüş araç çıktıları kısa bir notla. */
export function modelView(transcript: Message[]): Message[] {
  let start = 0;
  for (let i = transcript.length - 1; i >= 0; i--)
    if (transcript[i].summary) {
      start = i;
      break;
    }
  const view = transcript.slice(start);
  const lastShot = view.findLastIndex(m => m.role === 'tool' && m.images?.length);
  return view.map((m, i) => {
    if (m.role === 'tool' && !m.toolCallId) return { role: 'user', content: m.content }; // eski oturum formatı
    // Yola bağlı talimatlar araç çıktısından ayrı tutulur: eski çıktı kırpılsa da kalır.
    const rules = m.rules ? `\n\n${m.rules.text}` : '';
    if (m.trimmed) return { ...m, content: TRIMMED_STUB + rules };
    // ponytail: yalnız son ekran görüntüsü modele gider (her biri binlerce token); yenisi gelince önek değişir, önbellek bir kez bozulur.
    if (m.role === 'tool' && m.images?.length && i !== lastShot)
      return { ...m, images: undefined, content: `${m.content}\n[older screenshot omitted]${rules}` };
    return rules ? { ...m, content: m.content + rules } : m;
  });
}

/** Son gelen, modelin kendi değişikliğini kontrol eden bir sonuç mu (değişiklikten sonra komut ya da tarayıcı
 *  çıktısı): model onu yorumlarken düşünür. İlk değişiklikten önceki keşif (ls, okuma) düşünmesiz geçer. */
const CHECK_TOOLS = new Set(['bash', 'bash_output', 'browser']);
const CHANGE_TOOLS = new Set(['write_file', 'edit_file', 'notebook_edit']);
export function afterCheck(view: Message[]): boolean {
  const task = view.slice(view.findLastIndex(m => m.role === 'user') + 1);
  const results = task.slice(task.findLastIndex(m => m.role !== 'tool') + 1);
  return results.some(m => CHECK_TOOLS.has(m.name ?? '')) && task.some(m => m.role === 'tool' && CHANGE_TOOLS.has(m.name ?? ''));
}

const viewStart = (t: Message[]) => {
  for (let i = t.length - 1; i >= 0; i--) if (t[i].summary) return i;
  return 0;
};

/** Özetlenecek kısmın sonu: kuyruk bütçenin ~%30'u kadar kalır, araç sonucu ortadan bölünmez. */
export function cutIndex(transcript: Message[], from: number, tailChars: number): number {
  let k = transcript.length,
    acc = 0;
  while (k > from + 1 && acc + charsOf(transcript[k - 1]) <= tailChars) acc += charsOf(transcript[--k]);
  while (k < transcript.length && transcript[k].role === 'tool') k++;
  return k;
}

function flatten(messages: Message[]): string {
  return messages
    .map(m => {
      const body = m.trimmed ? TRIMMED_STUB : (m.content ?? '');
      if (m.role === 'tool') return `[tool result: ${m.name}]\n${body.length > 2000 ? body.slice(0, 2000) + '…' : body}`;
      const calls = m.toolCalls?.map(c => `→ ${c.name}(${JSON.stringify(c.args).slice(0, 500)})`).join('\n') ?? '';
      return `[${m.summary ? 'earlier summary' : m.role}]\n${body}${m.attached ? `\n(attached files omitted)` : ''}${calls ? '\n' + calls : ''}`;
    })
    .join('\n\n');
}

const SUMMARY_PROMPT = `You are summarizing a coding session so the work can continue with a fresh context. Write compact notes covering:
- The user's requests and goals, in their own words where it matters
- Key decisions and constraints
- Files read or changed, with the important details (paths, functions, what changed)
- Errors hit and how they were resolved
- Checks already run and what they showed (a passed check stays settled)
- Current state and the remaining next steps
Be specific. Do not invent anything. Keep it under 600 words.`;

/** Bütçeyi aşan metin: baştan %30, sondan %70. */
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max * 0.3)}\n…\n${text.slice(text.length - max * 0.7)}` : text);

/** @ ile eklenen geçmiş sohbet: modelin o sohbette son gördüğü kısmın (son özetten sonrası) düz metni. */
export const pastChatText = (transcript: Message[], maxChars: number) => clip(flatten(modelView(transcript)), maxChars);

/** /review: değişiklik mesaja gömülür (yerel model bir araç turu kazanır); bütçe dosya sınırında kesilir, kalanı model okur. */
export function reviewText(r: { target: string; focus: string; stat: string; files: { path: string; patch: string }[] }, maxChars: number): string {
  let used = 0;
  const kept: string[] = [],
    omitted: string[] = [];
  for (const f of r.files) {
    if (used + f.patch.length <= maxChars) {
      kept.push(f.patch);
      used += f.patch.length;
    } else omitted.push(f.path);
  }
  return [
    `The user ran /review. Review these changes like a senior engineer.\n\n<review_target>${r.target}</review_target>\n<diffstat>\n${r.stat.trim()}\n</diffstat>`,
    kept.length ? `<diff>\n${kept.join('').trim()}\n</diff>` : '',
    omitted.length ? `Diffs omitted to fit the context; read these files yourself (read_file, or git diff -- <path>): ${omitted.join(', ')}` : '',
    r.focus ? `The user asked you to focus on: ${r.focus}` : '',
    `Instructions:
- Look for real defects: bugs, wrong logic, unhandled errors and edge cases, security problems, race conditions, callers broken by the change, missing or wrong tests. Skip style and formatting nits.
- Verify each finding by reading the surrounding code before reporting it; drop what you cannot confirm.
- This is a read-only review: do not modify files.
- Report findings most severe first. For each: \`path:line\` — what is wrong, a concrete input or scenario that breaks it, and a short fix.
- If nothing is worth fixing, say so in one line. End with a one-line verdict.
- Write the review in Turkish unless the user writes in another language.`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

async function summarize(llm: LlmConfig, messages: Message[], budgetChars: number, signal: AbortSignal, focus?: string): Promise<string> {
  const clipped = clip(flatten(messages), budgetChars);
  const res = await llmChat(
    { ...llm, temperature: 0.2 },
    {
      system: SUMMARY_PROMPT,
      messages: [{ role: 'user', content: `${clipped}\n\n---\nSummarize the session above.${focus ? ` Focus on: ${focus}` : ''}` }],
      tools: [],
      signal,
      onDelta: () => {},
      maxTokens: Math.min(2048, llm.maxTokens),
    },
  );
  if (!res.text.trim()) throw new Error(t('Özet boş döndü.'));
  return res.text.trim();
}

/** note: ekrandaki ayraçta görünür (ne zaman, ne kadar küçüldü, ne sürdü). */
const summaryMessage = (text: string, note?: string): Message => ({
  role: 'user',
  summary: true,
  meta: note ? { summary: note } : undefined,
  content: `This session continues from an earlier conversation that was summarized to save context:\n\n${text}`,
});

const kTokens = (chars: number, cpt: number) => `~${Math.max(1, Math.round(chars / cpt / 1000))}k`;
/** Özet ayracı notu: "otomatik · ~48k → ~2k token · 14 sn". */
const shrinkNote = (kind: string, before: Message[], text: string, cpt: number, t0: number) =>
  `${kind} · ${kTokens(
    before.reduce((n, m) => n + charsOf(m), 0),
    cpt,
  )} → ${kTokens(text.length, cpt)} token · ${t('{0} sn', Math.round((Date.now() - t0) / 1000))}`;

type Model = { llm: LlmConfig; ctx: number };
interface Budget extends Model {
  fixedChars: number;
  signal: AbortSignal;
  status: (t: string) => void;
  summary?: () => Promise<Model | undefined>;
  /** Özetten hemen önce (PreCompact hook'u). */ preCompact?: () => Promise<unknown>;
}

/** Gerekirse eski araç çıktılarını düşürür, yetmezse eski kısmı özetler. transcript yerinde değişir. */
async function fitContext(transcript: Message[], chat: ChatState, b: Budget): Promise<void> {
  const budget = (b.ctx - b.llm.maxTokens) * chat.cpt - b.fixedChars; // karakter
  const size = () => modelView(transcript).reduce((n, m) => n + charsOf(m), 0);
  if (size() <= budget * TRIGGER) return;

  // 1) Son adımdan önceki araç çıktılarını, eskiden yeniye, hedefe inene kadar düşür (kalıcı: önek sabit kalsın).
  let lastAssistant = transcript.length - 1;
  while (lastAssistant > 0 && transcript[lastAssistant].role !== 'assistant') lastAssistant--;
  for (let i = viewStart(transcript); i < lastAssistant && size() > budget * TRIM_TARGET; i++) {
    const m = transcript[i];
    if (m.role === 'tool' && !m.trimmed && m.content.length > 300) m.trimmed = true;
  }
  if (size() <= budget * TRIGGER) return;

  // 2) Eski kısmı özetle.
  const from = viewStart(transcript);
  const k = cutIndex(transcript, from, budget * TAIL);
  if (k > from + 1 && k < transcript.length) {
    b.status(t('Bağlam doldu, eski konuşma özetleniyor…'));
    try {
      await b.preCompact?.();
      const s = (await b.summary?.()) ?? b;
      const t0 = Date.now(),
        old = modelView(transcript.slice(0, k));
      const text = await summarize(s.llm, old, Math.min(budget, (s.ctx - s.llm.maxTokens) * chat.cpt) * 0.8, b.signal);
      transcript.splice(k, 0, summaryMessage(text, shrinkNote(t('bağlam doldu, otomatik'), old, text, chat.cpt, t0)));
      if (size() <= budget) return;
    } catch (e) {
      if (b.signal.aborted) throw e;
      transcript.splice(k, 0, summaryMessage('[The earlier conversation was dropped to fit the context window; the summary failed.]'));
      if (size() <= budget) return;
    }
  }
  // 3) Son çare: görünen bütün araç çıktılarını düşür.
  for (let i = viewStart(transcript); i < transcript.length; i++) {
    if (transcript[i].role === 'tool' && transcript[i].content.length > 300) transcript[i].trimmed = true;
  }
}

/** /compact: bütün konuşmayı özetleyip sona özet işareti koyar. */
export async function compactNow(transcript: Message[], llm: LlmConfig, ctx: number, cpt: number, signal: AbortSignal, focus?: string): Promise<Message[]> {
  const view = modelView(transcript);
  if (!view.length) return transcript;
  const t0 = Date.now();
  const text = await summarize(llm, view, (ctx - llm.maxTokens) * cpt * 0.8, signal, focus);
  return [...transcript, summaryMessage(text, shrinkNote('/compact', view, text, cpt, t0))];
}

// ---------- Döngü ----------

export interface RunOptions {
  chat: ChatState;
  llm: LlmConfig;
  /** Modelin context uzunluğu (token). */
  ctx: number;
  shell: Shell;
  maxTurns: number;
  timeoutSec: number;
  transcript: Message[];
  userMessage: Message;
  signal: AbortSignal;
  emit: (e: AgentEvent) => void;
  /** signal: isteği iptal eden sinyal (arka plan alt ajanında görevin kendi sinyali). */
  ask: (req: PermissionRequest, signal?: AbortSignal) => Promise<PermissionDecision>;
  getMode: () => PermissionMode;
  setMode: (m: PermissionMode) => void;
  describeError: (e: unknown) => string;
  /** Onaylanmış hook'lar (proje hook'ları onaysızsa çıkarılmış). */
  hooks: Hook[];
  sessionId: string;
  lsp?: LspAccess;
  /** Otomatik hafıza dizini (ayar kapalıysa yok): MEMORY.md sistem prompt'una girer, içine sormadan yazılır. */
  memoryDir?: string;
  /** Repo haritası bütçesi (token, bağlamın en fazla %5'i); 0/yok = kapalı. */
  repoMapTokens?: number;
  /** Gömülü tarayıcı; yoksa browser aracı sunulmaz. */
  browser?: BrowserAccess;
  search?: SearchConfig;
  semantic?: SemanticConfig;
  /** Alt ajan olarak çalış: kendi talimatı ve araç kısıtı; UserPromptSubmit/Stop yerine SubagentStop. */
  agent?: AgentDef;
  /** settings.json izin kuralları (onaysız proje allow'ları çıkarılmış). */
  rules?: Rule[];
  /** "Bir daha sorma": kuralı projenin yerel ayarına yazar. */
  allowRule?: (rule: string) => Promise<void>;
  /** Çalışırken yazılan kullanıcı mesajlarını alır; tur aralarında konuşmaya eklenir. */
  drain?: () => Message[];
  /** Kısa sistem talimatı ve temel araçlar (küçük modeller). */
  compact?: boolean;
  /** /goal: ajan durmak isteyince denetlenir; sağlanmadıysa gerekçesiyle sürer (en çok maxChecks kez). */
  goal?: Goal & { maxChecks: number };
  /** Görev modeli (alt ajan için ajan dosyasının model: alanı önce gelir); undefined = ana model. */
  roleLlm?: (role: 'subagent' | 'summary', model?: string) => Promise<Model | undefined>;
  /** Çıktı stili (/output-style); alt ajanlara uygulanmaz. */
  style?: OutputStyle;
}

type Setup = Pick<RunOptions, 'chat' | 'shell' | 'timeoutSec' | 'compact' | 'rules' | 'agent' | 'style' | 'semantic'> & {
  /** Bağlam boyu: MCP araçları ertelenir mi. */ ctx?: number;
  lsp: boolean;
  browser?: false | 'text' | 'vision';
  mode: PermissionMode;
  env: string;
};
const browserFlag = (b?: BrowserAccess) => (b ? (b.vision ? 'vision' : 'text') : false) as Setup['browser'];

/** Turun sistem talimatı ve araçları. /btw de bunu kullanır: önek ana ajanınkiyle aynı kalır, sunucu önbelleği paylaşılır. */
function turnSetup(o: Setup): { system: string; tools: ToolDef[] } {
  const a = o.agent,
    chat = o.chat;
  let tools: ToolDef[] = toolDefs(
    o.shell,
    a?.readOnly ? 'plan' : o.mode,
    o.timeoutSec,
    !!chat.skills?.some(s => s.model),
    o.lsp,
    a ? undefined : chat.agents,
    o.browser,
  );
  if (!o.semantic) tools = tools.filter(t => t.name !== 'codebase_search');
  if (o.compact) tools = tools.filter(t => COMPACT_TOOLS.has(t.name) || t.name.startsWith('mcp__'));
  if (chat.headless) tools = tools.filter(t => t.name !== 'ask_user' && t.name !== 'exit_plan_mode');
  if (a)
    tools = tools.filter(
      t =>
        t.name !== 'exit_plan_mode' &&
        t.name !== 'ask_user' &&
        !t.name.startsWith('cron_') &&
        (!a.tools || a.tools.some(n => n === t.name || n === hookToolName(t.name))),
    );
  if (o.rules?.length) tools = tools.filter(t => !toolDenied(o.rules!, [t.name, hookToolName(t.name), ...(t.name === 'write_file' ? ['Edit'] : [])]));
  // MCP tanımları bağlamın %10'unu aşarsa yalnız adları gider; model tool_search ile yükler (Claude Code: tool search).
  // Yüklenenler sona eklenir: öneki (sunucu önbelleği) bozmaz.
  const mcp = tools.filter(t => t.name.startsWith('mcp__'));
  chat.mcpDeferred = undefined;
  if (o.ctx && JSON.stringify(mcp).length > o.ctx * chat.cpt * 0.1) {
    chat.mcpDeferred = mcp;
    tools = [...tools.filter(t => !t.name.startsWith('mcp__')), toolSearchDef(mcp), ...mcp.filter(t => chat.mcpLoaded?.has(t.name))];
  }
  const base = o.compact ? COMPACT_PROMPT : `${BASE_PROMPT}\n\n${toolGuide(new Set(tools.map(t => t.name)))}`;
  const system = a
    ? `${base}\n\n${SUBAGENT_PROMPT}${a.prompt ? `\n\n${a.prompt}` : ''}\n\n${o.env}`
    : `${o.style ? `${o.style.keepCoding ? base : STYLE_BASE}\n\n# Output style: ${o.style.name}\n${o.style.prompt}` : base}\n\n${o.env}${o.mode === 'plan' ? `\n\n${PLAN_PROMPT}` : ''}`;
  return { system, tools };
}

const goalNote = (g: Goal) => `[Goal mode] Keep working autonomously until this goal is fully achieved: ${g.text}
Whenever you stop, ${g.check ? `\`${g.check}\` is run, and the goal counts as achieved only when it exits with code 0` : 'the conversation is checked against the goal'}. If it is not achieved yet, you get the reason and continue. Ask the user only if you are truly blocked.`;
const goalJudge = (g: Goal) => `[Goal check] Goal: ${g.text}
Judge strictly from this conversation (tool results, command output, file contents) whether the goal is fully achieved now. Do not call tools. Reply with exactly one line: DONE, or CONTINUE: <what is still missing>.`;

const BTW_NOTE =
  '[Side question (/btw) from the user. Answer briefly in plain text from what this conversation already shows. Do not call tools. Your answer is not added to the conversation.]';

export type SideOptions = Omit<Setup, 'env' | 'agent'> & {
  llm: LlmConfig;
  transcript: Message[];
  question: string;
  signal: AbortSignal; /** Şu ana kadarki yanıt metni (yeniden denemede baştan). */
  onText: (text: string) => void;
};

/**
 * /btw: konuşmayı görür ama araç çalıştırmaz ve konuşmaya eklenmez. Ana ajanın önekiyle (sistem + araçlar + mesajlar)
 * istenir; ajan çalışırken bile sunucu önceki hesabı kullanır.
 */
// ponytail: bağlam sığdırma yok; konuşma sınırdaysa sunucu reddedebilir (önce /compact).
export async function sideQuestion(o: SideOptions): Promise<string> {
  // Bu oturumda henüz çalışmamış sohbet: SessionStart hook'u ajanın ilk turuna kalır, burada yalnız ortam bilgisi.
  const env = o.chat.env ?? (await environment(o.chat, o.shell));
  const { system, tools } = turnSetup({ ...o, env });
  const view = modelView(o.transcript);
  // Ajan araç çalıştırırken sorulduysa son çağrıların sonucu henüz yok; sağlayıcılar sonuçsuz çağrıyı reddeder.
  const last = view.findLastIndex(m => m.role === 'assistant');
  for (const c of view[last]?.toolCalls ?? []) {
    if (!view.some(m => m.role === 'tool' && m.toolCallId === c.id)) view.push({ role: 'tool', toolCallId: c.id, name: c.name, content: '[still running]' });
  }
  const messages: Message[] = [...view, { role: 'user', content: `${o.question}\n\n${BTW_NOTE}` }];
  const ask = (t: ToolDef[]) => {
    let text = '';
    return llmChat(o.llm, {
      system,
      messages,
      tools: t,
      signal: o.signal,
      onDelta: d => {
        if (d.text) o.onText((text += d.text));
      },
    });
  };
  let res = await ask(tools);
  if (!res.text.trim() && res.toolCalls.length) res = await ask([]); // talimata rağmen araç istedi: araçsız bir kez daha
  if (!res.text.trim()) throw new Error(t('Yanıt boş döndü.'));
  return res.text.trim();
}

const kTok = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

/** /context: bağlamın neyle dolduğu. Token ≈ karakter / sohbette ölçülen oran (henüz ölçülmediyse 3.5). */
export async function contextReport(
  o: Omit<SideOptions, 'llm' | 'question' | 'signal' | 'onText'> & { ctx: number; reserved: number; memoryDir?: string; measured?: number },
): Promise<string> {
  const chat = o.chat;
  // Henüz çalışmamış sohbet: SessionStart hook'u ve repo haritası ilk turda eklenir, burada yok.
  const skills = chat.skills ?? (await loadSkills(chat.root));
  const env = chat.env ?? [await environment(chat, o.shell, o.memoryDir), skillList(skills), mcpInstructions()].filter(Boolean).join('\n\n');
  const view = { ...chat, skills, agents: chat.agents ?? (await loadAgents(chat.root)) };
  const { system, tools } = turnSetup({ ...o, chat: view, env });
  const deferred = view.mcpDeferred ? view.mcpDeferred.length - tools.filter(t => t.name.startsWith('mcp__')).length : 0;
  const tok = (chars: number) => Math.round(chars / chat.cpt);
  const files = (await instructionDocs(chat.root)).map(d => ({ label: d.slice(3, d.indexOf('\n')).replace(/ \(the user's .*\)$/, ''), chars: d.length }));
  for (const r of chat.rules ?? (await loadRules(chat.root))) if (!r.paths) files.push({ label: r.label, chars: r.label.length + r.text.length + 4 });
  if (o.memoryDir) files.push({ label: t('MEMORY.md (otomatik hafıza ve talimatı)'), chars: (await memorySection(o.memoryDir)).length });
  const fileChars = files.reduce((n, f) => n + f.chars, 0);
  const mcp = tools.filter(t => t.name.startsWith('mcp__'));
  const parts: [string, number][] = [
    [t('Sistem talimatı'), tok(system.length - env.length)],
    [t('Ortam (git, skill listesi, repo haritası…)'), tok(Math.max(0, env.length - fileChars))],
    [t('Hafıza ve talimat dosyaları'), tok(Math.min(fileChars, env.length))],
    [t('Araçlar'), tok(JSON.stringify(tools.filter(t => !t.name.startsWith('mcp__'))).length)],
    [t('MCP araçları'), mcp.length ? tok(JSON.stringify(mcp).length) : 0],
    ['Mesajlar', tok(modelView(o.transcript).reduce((n, m) => n + charsOf(m), 0))],
  ];
  const used = parts.reduce((n, [, t]) => n + t, 0);
  const free = Math.max(0, o.ctx - o.reserved - used);
  const width = 40,
    cells = (t: number) => Math.round((t / o.ctx) * width);
  const bar =
    '█'.repeat(Math.min(width, cells(used))) +
    '▒'.repeat(Math.min(width - Math.min(width, cells(used)), cells(o.reserved))) +
    '░'.repeat(Math.max(0, width - cells(used) - cells(o.reserved)));
  const row = (label: string, t: number) => `  ${label.padEnd(44)} ${kTok(t).padStart(6)}  %${((t / o.ctx) * 100).toFixed(1)}`;
  return [
    t(
      'Bağlam: ~{0} / {1} token (%{2}){3}',
      kTok(used),
      kTok(o.ctx),
      Math.round((used / o.ctx) * 100),
      o.measured ? t(' · son istekte ölçülen {0}', kTok(o.measured)) : '',
    ),
    `[${bar}]`,
    ...parts.filter(([, t]) => t > 0).map(([l, t]) => row(l, t)),
    row(t('Yanıta ayrılan'), o.reserved),
    row(t('Boş'), free),
    ...(files.length ? [t('Hafıza ve talimat dosyaları:'), ...files.map(f => row(`  ${f.label}`, tok(f.chars)))] : []),
    ...(mcp.length ? [t('MCP araçları: {0} ({1})', mcp.length, [...new Set(mcp.map(t => t.name.split('__')[1]))].join(', '))] : []),
    ...(deferred ? [t('Ertelenmiş MCP araçları: {0} (tanımları bağlama sığmıyor; model tool_search ile yükler)', deferred)] : []),
  ].join('\n');
}

/** /export: sohbetin Markdown'u (kullanıcının gördüğü her şey: araç çağrıları ve çıktıları katlanır bloklarda). */
export function chatMarkdown(messages: Message[], date = new Date()): string {
  const title =
    messages
      .find(m => m.role === 'user')
      ?.content.split('\n')[0]
      .slice(0, 80) || 'Sohbet';
  const fence = (s: string) => {
    const n = Math.max(2, ...(s.match(/`+/g) ?? []).map(b => b.length)) + 1;
    return `${'`'.repeat(n)}\n${s}\n${'`'.repeat(n)}`;
  };
  const results = new Map(messages.filter(m => m.role === 'tool').map(m => [m.toolCallId, m]));
  const out = [`# ${title}`, t('_Sagent sohbeti · {0}_', date.toLocaleString(t('tr-TR')))];
  for (const m of messages) {
    if (m.summary) out.push(t('## Özet (öncesi bağlamdan çıkarıldı)\n\n{0}', m.content));
    else if (m.role === 'user') out.push(t('## Kullanıcı\n\n{0}', m.content));
    else if (m.role === 'assistant') {
      const calls = (m.toolCalls ?? []).map(c => {
        const r = results.get(c.id);
        const head = `${c.name} ${JSON.stringify(c.args).slice(0, 200)}${r?.meta?.summary ? ` — ${r.meta.summary}` : ''}`.replace(/</g, '&lt;');
        return r ? `<details><summary>${head}</summary>\n\n${fence(r.content.trim())}\n\n</details>` : `- ${head}`;
      });
      if (m.content.trim() || calls.length) out.push(`## Sagent\n\n${[m.content.trim(), ...calls].filter(Boolean).join('\n\n')}`);
    }
  }
  return `${out.join('\n\n')}\n`;
}

/** agent aracı: aynı model, izinler ve geri alma noktalarıyla ama boş bir konuşmayla çalışır; sadece son raporu döner. */
// ponytail: alt ajanlar aynı klasörde çalışır (worktree izolasyonu yok); paralel olanlar aynı dosyayı düzenlerse çakışabilir.
async function runSubagent(o: RunOptions, type: string, prompt: string, description: string): Promise<ToolResult> {
  const def = o.chat.agents?.find(a => a.name === type);
  if (!def) return { content: `Error: unknown agent "${type}". Available: ${o.chat.agents?.map(a => a.name).join(', ')}`, meta: { isError: true } };
  const errors: string[] = [];
  let calls = 0;
  let model: Model | undefined;
  try {
    model = await o.roleLlm?.('subagent', def.model);
  } catch (e) {
    if (o.signal.aborted) throw e;
    return {
      content: `Error: the model for subagent "${def.name}" could not be prepared: ${o.describeError(e)}`,
      meta: { isError: true, summary: t('Alt ajan modeli hazırlanamadı') },
    };
  }
  const agentId = crypto.randomUUID();
  const start = await runHooks(
    o.hooks,
    'SubagentStart',
    { session_id: o.sessionId, cwd: o.chat.cwd, agent_id: agentId, agent_type: def.name },
    { root: o.chat.root, signal: o.signal, names: [def.name] },
  );
  start.notices.forEach(message => o.emit({ type: 'info', message }));
  const transcript = await runAgent({
    ...o,
    ...model,
    chat: { ...o.chat, todos: [] }, // okumalar, "hep izin ver"ler ve geri alma noktaları ortak; cwd ve todo'lar ayrı
    agent: def,
    transcript: [],
    userMessage: { role: 'user', content: start.context.length ? `${prompt}\n\n${start.context.join('\n\n')}` : prompt },
    drain: undefined,
    emit: e => {
      if (e.type === 'error') errors.push(e.message);
      else if (e.type === 'info') o.emit(e);
      else if (e.type === 'messages') {
        const last = e.messages.at(-1);
        if (last?.role === 'assistant' && last.toolCalls) {
          calls += last.toolCalls.length;
          o.emit({ type: 'status', text: `${def.name} · ${description}: ${last.toolCalls.map(c => c.name).join(', ')}…` });
        }
      }
    },
  });
  const last = transcript.at(-1);
  const report = last?.role === 'assistant' && !last.toolCalls ? last.content.trim() : '';
  return {
    content: [report || 'The subagent stopped without a final report.', ...errors.map(e => `[subagent error] ${e}`)].join('\n\n'),
    meta: { isError: !report || undefined, summary: t('{0} · {1} araç çağrısı{2}', def.name, calls, report ? '' : t(' · rapor yok')) },
  };
}

export const resultCapFor = (ctx: number) => Math.round(Math.min(30_000, Math.max(4_000, ctx * 0.25 * 3.5)));

export async function runAgent(o: RunOptions): Promise<Message[]> {
  const { chat, emit, signal } = o;
  const transcript = [...o.transcript, o.userMessage];
  const publish = () => emit({ type: 'messages', messages: [...transcript] });
  const push = (m: Message) => {
    transcript.push(m);
    publish();
  };
  if (o.userMessage.id) chat.checkpoints.push({ messageId: o.userMessage.id, files: new Map() });
  const hook = async (event: HookEvent, input: Record<string, unknown>, names?: string[]) => {
    const r = await runHooks(
      o.hooks,
      event,
      { session_id: o.sessionId, cwd: chat.cwd, permission_mode: o.getMode(), ...input },
      { root: chat.root, signal, names },
    );
    r.notices.forEach(message => emit({ type: 'info', message }));
    if (r.stop) emit({ type: 'info', message: t('Hook ajanı durdurdu: {0}', r.stop) });
    return r;
  };
  if (!chat.env) {
    chat.skills = await loadSkills(chat.root);
    chat.agents = await loadAgents(chat.root);
    const start = await hook('SessionStart', { source: 'startup' }, ['startup']);
    const startContext = start.context.length ? `# Session start context\n${start.context.join('\n\n')}` : '';
    chat.memoryDir = o.memoryDir;
    chat.rules = await loadRules(chat.root);
    let map = '';
    if (o.repoMapTokens) {
      emit({ type: 'status', text: t('Repo haritası hazırlanıyor…') });
      map = await repoMap(chat.root, Math.min(o.repoMapTokens, o.ctx * 0.05) * 3.5).catch(() => '');
    }
    chat.env = [await environment(chat, o.shell, o.memoryDir, chat.rules), map, skillList(chat.skills), mcpInstructions(), startContext]
      .filter(Boolean)
      .join('\n\n');
  }
  publish();

  const permit = async (ask: PermAsk): Promise<PermissionDecision> => {
    const check = ruleCheck(ask);
    const rule = check && decide(o.rules ?? [], check, chat.root);
    if (rule?.kind === 'deny') return { allow: false, feedback: `blocked by the permission rule ${rule.rule} in the settings. Do not try to get around it.` };
    if (rule?.kind === 'allow') return { allow: true };
    if (rule?.kind !== 'ask' && autoAllowed(o.getMode(), ask, chat)) return { allow: true };
    const why = o.getMode() === 'auto' ? (autoRisk(ask, [chat.root, ...(chat.dirs ?? [])]) ?? undefined) : undefined;
    // Otomatik modda düzenleme için "hep izin ver" modu acceptEdits'e düşürürdü; o seçenek sunulmaz.
    const label = why && ask.kind === 'edit' ? undefined : alwaysLabel(ask, chat);
    // Kullanıcıdan cevap bekleniyor: Notification hook'u (ses, masaüstü bildirimi…); kartı bekletmez.
    void hook(
      'Notification',
      {
        message: ask.kind === 'question' ? 'Sagent has a question for you' : `Sagent needs your permission to use ${hookToolName(ask.request.tool)}`,
        notification_type: 'permission_prompt',
      },
      ['permission_prompt'],
    ).catch(() => {});
    const d = await o.ask({ ...ask.request, id: crypto.randomUUID(), alwaysLabel: label, why }, signal);
    if (d.allow && d.always && label) {
      if (ask.kind === 'edit') o.setMode('acceptEdits');
      else chat.allow.add(ask.key!);
      const rule = alwaysRule(ask);
      if (rule) await o.allowRule?.(rule).catch(e => emit({ type: 'info', message: t('İzin kuralı kaydedilemedi ({0}): {1}', rule, o.describeError(e)) }));
    }
    return d;
  };
  const toolCtx: ToolContext = {
    chat,
    shell: o.shell,
    timeoutSec: o.timeoutSec,
    signal,
    resultCap: resultCapFor(o.ctx),
    permit,
    setMode: o.setMode,
    lsp: o.lsp,
    browser: o.browser,
    search: o.search,
    semantic: o.semantic,
    vision: o.browser?.vision,
    subagent: o.agent
      ? undefined
      : async (type, prompt, description, background) => {
          if (!background) return runSubagent(o, type, prompt, description);
          const def = chat.agents?.find(a => a.name === type);
          if (!def) return runSubagent(o, type, prompt, description); // bilinmeyen tür: hatayı o döndürür
          // Ana çalışma bitse de sürer: kendi sinyali, durum satırı yok, onay kartında görev adı.
          const id = startAgentTask(chat, def.name, description, taskSignal =>
            runSubagent(
              {
                ...o,
                signal: taskSignal,
                emit: e => {
                  if (e.type !== 'status') emit(e);
                },
                ask: (req, s) => o.ask({ ...req, task: `${def.name}: ${description}` }, s),
              },
              type,
              prompt,
              description,
            ),
          );
          return {
            content: `Started subagent ${def.name} in the background with id ${id}. Its report will be delivered to you automatically when it finishes, so do not poll or wait for it; continue with other work or end your turn. bash_output(id, timeout) waits for it if you really need it now; kill_shell(id) stops it.`,
            meta: { summary: t('{0} arka planda başladı', id) },
          };
        },
  };

  /** UserPromptSubmit hook'u: engellenirse null; eklediği bağlam mesaja iliştirilir. */
  const submitted = async (m: Message): Promise<Message | null> => {
    if (m.auto === 'task') return m; // kullanıcı yazmadı: arka plan görevi bildirimi
    const r = await hook('UserPromptSubmit', { prompt: m.content });
    if (r.block || r.stop) {
      emit({ type: 'error', message: t('Mesaj bir hook tarafından engellendi: {0}', r.block ?? r.stop) });
      return null;
    }
    return r.context.length ? { ...m, attached: [m.attached, ...r.context].filter(Boolean).join('\n\n') } : m;
  };
  /** Çalışırken yazılan mesajları ekler; eklendiyse true. */
  const takeQueued = async () => {
    let added = false;
    const queued = o.drain?.() ?? [];
    const notes = o.agent ? [] : finishedNotes(chat, resultCapFor(o.ctx));
    if (notes.length) queued.push({ id: crypto.randomUUID(), role: 'user', content: notes.join('\n\n'), auto: 'task' });
    for (const q of queued) {
      const m = await submitted(q);
      if (!m) continue;
      if (m.id) chat.checkpoints.push({ messageId: m.id, files: new Map() });
      push(m);
      added = true;
    }
    return added;
  };

  if (!o.agent) {
    // "/ad argümanlar": kullanıcının çağırdığı skill mesaja gömülür (komutları izin sisteminden geçer).
    const slash = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(o.userMessage.content.trim());
    const invoked = slash && (await loadSkills(chat.root)).find(s => s.user && s.name === slash[1]);
    let text =
      invoked && `The user invoked the /${invoked.name} skill. Follow its instructions:\n\n${await skillText(invoked, slash[2]?.trim() ?? '', toolCtx)}`;
    // MCP prompt'u: /mcp__sunucu__prompt argümanlar → sunucudan alınan mesaj.
    if (!text && slash?.[1].startsWith('mcp__')) {
      try {
        const prompt = await mcpPrompt(slash[1], slash[2] ?? '', signal);
        if (prompt !== undefined) text = `The user invoked the /${slash[1]} prompt from an MCP server:\n\n${prompt}`;
      } catch (e) {
        if (signal.aborted) return [...o.transcript];
        emit({ type: 'error', message: t("MCP prompt'u alınamadı: {0}", o.describeError(e)) });
        return [...o.transcript];
      }
    }
    if (text) transcript[transcript.length - 1] = { ...o.userMessage, attached: [text, o.userMessage.attached].filter(Boolean).join('\n\n') };
    if (o.goal) {
      const u = transcript[transcript.length - 1];
      transcript[transcript.length - 1] = { ...u, attached: [u.attached, goalNote(o.goal)].filter(Boolean).join('\n\n') };
    }
    const m = await submitted(transcript[transcript.length - 1]);
    if (!m) return [...o.transcript];
    transcript[transcript.length - 1] = m;
    publish();
  }

  /** /goal denetimi: true ya da modelin göreceği gerekçe. Model yargısı ana ajanın önekiyle istenir (önbellek paylaşılır). */
  const checkGoal = async (g: Goal, system: string, tools: ToolDef[]): Promise<true | string> => {
    emit({ type: 'status', text: g.check ? t('Hedef denetleniyor: {0}', g.check) : t('Hedef denetleniyor…') });
    if (g.check) {
      const r = await runCommand(g.check, chat.root, o.shell, o.timeoutSec, signal);
      if (r.code === 0 && !r.timedOut) return true;
      return `[Goal check] \`${g.check}\` ${r.timedOut ? `timed out after ${o.timeoutSec}s` : `exited with code ${r.code}`}, so the goal is not met yet:\n${clipMiddle(r.output.trim(), 6000) || '(no output)'}\n\nKeep working until it passes. Goal: ${g.text}`;
    }
    const messages: Message[] = [...modelView(transcript), { role: 'user', content: goalJudge(g) }];
    let res = await llmChat({ ...o.llm, temperature: 0 }, { system, messages, tools, signal, onDelta: () => {} });
    if (!res.text.trim() && res.toolCalls.length) res = await llmChat({ ...o.llm, temperature: 0 }, { system, messages, tools: [], signal, onDelta: () => {} });
    const reply = res.text.trim();
    if (/^\W*DONE\b/i.test(reply)) return true;
    return `[Goal check] The goal is not met yet: ${reply.replace(/^\W*CONTINUE\W*/i, '') || 'no reason given'}\n\nKeep working toward the goal: ${g.text}`;
  };

  const repeats = repeatGuard();
  let stalled = false;
  let emptyRetried = false;
  let stopHookActive = false;
  let goalChecks = 0;
  let streamed = { text: '', reasoning: '' };
  /** merge: yanıt bir önceki (kesilmiş) asistan mesajının devamı. */
  let nudge: { text: string; llm?: Partial<LlmConfig>; merge?: boolean } | undefined;
  let cutoffs = 0;
  // Özet modeli hazırlanamazsa özet ana modelle yapılır: bağlam kaybolmasın.
  const summaryModel =
    o.roleLlm &&
    (() =>
      o.roleLlm!('summary').catch(e => {
        if (signal.aborted) throw e;
        emit({ type: 'info', message: t('Özet modeli hazırlanamadı, ana model kullanılıyor: {0}', o.describeError(e)) });
        return undefined;
      }));

  try {
    for (let turn = 1; ; turn++) {
      if (signal.aborted) break;
      if (await takeQueued()) nudge = undefined;
      if (turn > o.maxTurns) {
        emit({ type: 'error', message: t('Tur sınırına ({0}) ulaşıldı. Devam etmesi için "devam" yaz; sınırı Ayarlar\'dan değiştirebilirsin.', o.maxTurns) });
        break;
      }
      const mode = o.getMode();
      const { system, tools } = turnSetup({ ...o, lsp: !!o.lsp, browser: browserFlag(o.browser), mode, env: chat.env! });
      const fixedChars = system.length + JSON.stringify(tools).length;
      await fitContext(transcript, chat, {
        llm: o.llm,
        ctx: o.ctx,
        fixedChars,
        signal,
        status: text => emit({ type: 'status', text }),
        summary: summaryModel,
        preCompact: () => hook('PreCompact', { trigger: 'auto', custom_instructions: '' }, ['auto']),
      });
      const view = modelView(transcript);
      // Araç sonucundan sonra (model iş ortasında) düşük temperature; kullanıcıya ilk yanıtta ayardaki değer.
      // Düşünme kontrol sonucunu yorumlarken açık; ilk yanıtta ve yazma/okuma sonrası kapalı (dosyayı düşüncede taslaklamasın).
      const llm: LlmConfig = { ...(o.llm.stepThinking && !afterCheck(view) ? withoutThinking(o.llm) : o.llm), ...nudge?.llm };
      if (view.at(-1)?.role === 'tool' && llm.temperature !== undefined && llm.toolTemperature !== undefined) llm.temperature = llm.toolTemperature;
      const merge = nudge?.merge;
      if (nudge) {
        const last = view.at(-1);
        if (last?.role === 'user') view[view.length - 1] = { ...last, content: `${last.content}\n\n${nudge.text}` };
        else view.push({ role: 'user', content: nudge.text });
        nudge = undefined;
      }

      const complete = async (messages: Message[], note?: string, retried = false): Promise<LlmResult> => {
        emit({ type: 'turn_start' });
        if (note) emit({ type: 'status', text: note });
        streamed = { text: '', reasoning: '' };
        let lastProgress = 0,
          lastGen = 0;
        // Üretilen token akış sırasında karakterden tahmin edilir (araç argümanları dahil); sunucu bildirirse sonda gerçeği gelir.
        let outChars = 0,
          toolChars = 0,
          toolDone = 0;
        const outTokens = () => Math.round((outChars + toolDone + toolChars) / chat.cpt);
        const prompt = Math.round((fixedChars + messages.reduce((n, m) => n + charsOf(m), 0)) / chat.cpt);
        // İşlenecek kısım: önceki istemin öneki sunucu önbelleğinde sayılır. Gerçek ilerleme yalnız llama.cpp'de akar; diğerlerinde
        // yüzde önceki isteklerden ölçülen hızla tahmin edilir. ponytail: önek bozulunca (özet, kırpma) az tahmin eder, %99'da bekler.
        const todo = chat.lastPrompt && chat.lastPrompt < prompt ? prompt - chat.lastPrompt : prompt;
        const rateKey = `${llm.kind}:${llm.url}:${llm.model}`,
          rate = prefillRates.get(rateKey);
        let real = false;
        emit({ type: 'progress', phase: 'prefill', tokens: prompt });
        // İlk token süresi: prompt önbellekten gelirse (önek aynı) prefill atlanır ve bu süre düşer.
        const t0 = Date.now();
        let ttftMs: number | undefined;
        // Takılma bekçisi: akış başladıktan sonra stallSec boyunca parça gelmezse istek kesilir ve bir kez yeniden denenir.
        // İlk token beklenirken yok (prefill dakikalar sürebilir). Ollama araç argümanlarını tek parça gönderir: uzun sessizlik normal.
        const ollama = llm.kind === 'ollama',
          limit = timing.stallSec * (ollama ? 5 : 1);
        const stall = new AbortController();
        let last = t0,
          shown = note ?? '';
        const say = (text: string) => {
          if (text !== shown) emit({ type: 'status', text: (shown = text) });
        };
        const dog = setInterval(() => {
          const idle = Math.floor((Date.now() - last) / 1000),
            started = ttftMs !== undefined;
          if (!started && !real && rate && todo > 1000)
            emit({
              type: 'progress',
              phase: 'prefill',
              tokens: prompt,
              pct: Math.min(99, Math.floor(((((Date.now() - t0) / 1000) * rate) / todo) * 100)),
              est: true,
            });
          if (started && idle >= limit) stall.abort();
          else if (started && idle >= limit - 30)
            say(t("Akış {0} sn'dir durgun; {1} sn içinde {2}…", idle, limit - idle, retried ? t('kesilecek') : t('yeniden denenecek')));
          else if (ollama && idle >= 20)
            say(
              t(
                '{0}… (Ollama araç çağrısını parça parça değil, bitince tek seferde gönderir)',
                started ? t('Yanıt üretiliyor') : t('İstem işleniyor ya da araç çağrısı yazılıyor'),
              ),
            );
        }, 1000);
        let res: LlmResult;
        try {
          res = await llmChat(llm, {
            system,
            messages,
            tools,
            signal: AbortSignal.any([signal, stall.signal]),
            onDelta: d => {
              last = Date.now();
              if (d.prefill) {
                real = true;
                emit({ type: 'progress', phase: 'prefill', tokens: prompt, pct: Math.floor((d.prefill.done / d.prefill.total) * 100) });
              }
              if (d.status) say(d.status);
              else if (shown) say(''); // akış sürdü: bekçi / sunucu durumu kalkar
              if (d.text || d.reasoning || d.toolProgress) ttftMs ??= Date.now() - t0;
              if (d.text) {
                streamed.text += d.text;
                outChars += d.text.length;
                emit({ type: 'text', delta: d.text });
              }
              if (d.reasoning) {
                streamed.reasoning += d.reasoning;
                outChars += d.reasoning.length;
                emit({ type: 'reasoning', delta: d.reasoning });
              }
              if (d.toolProgress) {
                if (d.toolProgress.chars < toolChars) toolDone += toolChars; // sonraki araç çağrısı
                toolChars = d.toolProgress.chars;
                if (Date.now() - lastProgress > 250) {
                  lastProgress = Date.now();
                  emit({ type: 'status', text: t('{0} hazırlanıyor… ({1} karakter)', d.toolProgress.name || t('araç'), d.toolProgress.chars) });
                }
              }
              if (ttftMs !== undefined && Date.now() - lastGen > 250) {
                lastGen = Date.now();
                const secs = (lastGen - t0 - ttftMs) / 1000;
                emit({ type: 'progress', phase: 'gen', tokens: outTokens(), tps: secs > 0.5 ? outTokens() / secs : undefined });
              }
            },
          });
        } catch (e) {
          if (!stall.signal.aborted || signal.aborted) throw e;
          if (!retried) return complete(messages, t('Akış {0} sn durdu, istek yeniden gönderiliyor…', limit), true);
          stalled = true;
          throw new Error(
            t('Model {0} sn boyunca yeni çıktı üretmedi, iki denemede de takıldı; kısmi yanıt korundu. Sunucuyu kontrol edip "devam" yazabilirsin.', limit),
          );
        } finally {
          clearInterval(dog);
        }
        // Prefill hızı: Ollama süreyi ölçer; yoksa ilk token süresi ve (sunucu bildirirse önbellek hariç) işlenen token.
        const processed = res.prefillMs ? res.promptTokens : res.promptTokens && res.cachedTokens !== undefined ? res.promptTokens - res.cachedTokens : todo;
        const prefillMs = res.prefillMs ?? ttftMs;
        chat.lastPrompt = prompt;
        if (processed && prefillMs && processed > 500) prefillRates.set(rateKey, processed / (prefillMs / 1000));
        const outputTokens = res.outputTokens ?? outTokens();
        const genMs = res.genMs ?? (ttftMs === undefined ? 0 : Date.now() - t0 - ttftMs);
        emit({
          type: 'usage',
          promptTokens: res.promptTokens,
          cachedTokens: res.cachedTokens,
          contextTokens: o.ctx,
          ttftMs: ttftMs ?? Date.now() - t0,
          outputTokens,
          tps: genMs > 500 && outputTokens ? outputTokens / (genMs / 1000) : undefined,
        });
        return res;
      };
      let res = await complete(view);

      if (res.promptTokens) {
        const sent = fixedChars + view.reduce((n, m) => n + charsOf(m), 0);
        chat.cpt = Math.min(6, Math.max(2, sent / res.promptTokens));
      }

      // Düzeltme: bozuk JSON / eksik parametre / olmayan araç çalıştırılmaz ve tur sayılmaz; model hatayı görüp
      // çağrıyı yeniden yazar. Hatalı deneme konuşmaya girmez (küçük modeller kendi bozuk çıktısını taklit etmesin).
      for (let fix = 0; fix < 2 && res.finish !== 'length' && !signal.aborted; fix++) {
        const problems = res.toolCalls.map(c => callProblem(c, tools, chat.mcpDeferred));
        if (!problems.some(Boolean)) break;
        res = await complete(
          [
            ...view,
            { role: 'assistant', content: res.text, toolCalls: res.toolCalls },
            ...res.toolCalls.map((c, i): Message => ({
              role: 'tool',
              toolCallId: c.id,
              name: c.name,
              content: problems[i]
                ? `Error: ${problems[i]}. Nothing was run; send the corrected call.`
                : 'Not run because another call in the same reply was invalid; send it again.',
            })),
          ],
          t('Araç çağrısı hatalı, model düzeltiyor…'),
        );
      }

      if (!res.text.trim() && !res.toolCalls.length) {
        if (!emptyRetried) {
          emptyRetried = true;
          // Düşünme bütün çıktı bütçesini yediyse kısa düşünmesi istenir; sağlayıcı izin veriyorsa düşünme kısılır.
          if (res.finish === 'length' && res.reasoning) {
            nudge = { text: THINK_NUDGE, llm: o.llm.kind === 'ollama' ? { think: false } : o.llm.reasoningEffort ? { reasoningEffort: 'low' } : {} };
          }
          turn--;
          continue;
        }
        emit({
          type: 'error',
          message:
            res.finish === 'length'
              ? t(
                  "Model çıktı sınırına ulaştı ama görünür yanıt üretmedi (düşünme çok uzun olabilir). Maks çıktı token'ı artır ya da düşünme seviyesini düşür.",
                )
              : t('Model boş yanıt döndü.'),
        });
        if (res.reasoning) push({ role: 'assistant', content: '', reasoning: res.reasoning });
        break;
      }
      emptyRetried = false;
      const reply: Message = {
        role: 'assistant',
        content: res.text,
        reasoning: res.reasoning || undefined,
        toolCalls: res.toolCalls.length ? res.toolCalls : undefined,
      };
      const prev = transcript.at(-1);
      if (merge && !reply.toolCalls && prev?.role === 'assistant' && !prev.toolCalls) {
        transcript[transcript.length - 1] = {
          ...prev,
          content: prev.content + reply.content,
          reasoning: [prev.reasoning, reply.reasoning].filter(Boolean).join('\n\n') || undefined,
        };
        publish();
      } else push(reply);
      streamed = { text: '', reasoning: '' };
      if (res.finish !== 'length') cutoffs = 0;
      if (!res.toolCalls.length) {
        if (await takeQueued()) continue; // bitirirken yazılmış mesaj varsa onunla devam
        if (res.finish === 'length') {
          if (cutoffs < 3) {
            cutoffs++;
            nudge = { text: CONTINUE_NUDGE, merge: true };
            turn--;
            continue;
          }
          emit({ type: 'error', message: t('Yanıt üst üste maks çıktı token sınırında kesildi. Ayarlar\'dan artırabilir ya da "devam" yazabilirsin.') });
        } else {
          const st = await hook(o.agent ? 'SubagentStop' : 'Stop', { stop_hook_active: stopHookActive });
          if (st.block && !st.stop) {
            // hook bitirmeye izin vermedi: gerekçesiyle devam
            stopHookActive = true;
            push({ role: 'user', content: `Stop hook feedback:\n${st.block}` });
            continue;
          }
          if (o.goal && !o.agent) {
            const verdict = await checkGoal(o.goal, system, tools);
            if (verdict === true) emit({ type: 'goal_met' });
            else if (++goalChecks < o.goal.maxChecks) {
              push({ role: 'user', content: verdict });
              turn = 0;
              continue;
            } // her denetimden sonra tur sayacı baştan
            else
              emit({
                type: 'error',
                message: t(
                  'Hedef {0} denetimde sağlanamadı; "devam" yazarak sürdürebilir ya da hedefi kaldırabilirsin (sınır Ayarlar\'da). Son denetim:\n{1}',
                  goalChecks,
                  clipMiddle(verdict, 600),
                ),
              });
          }
        }
        break;
      }

      let stop = false;
      /** Dokunulan dosyanın kuralları ve alt klasör talimatları; görünümde zaten olanlar (özetten sonra) tekrar eklenmez. */
      const scopedRules = async (call: ToolCall): Promise<Message['rules']> => {
        if (!FILE_TOOLS.has(call.name) || typeof call.args.path !== 'string' || !chat.rules) return undefined;
        const loaded = new Set(transcript.slice(viewStart(transcript)).flatMap(m => m.rules?.files ?? []));
        const found = (await scopedInstructions(chat.root, resolvePath(toolCtx, call.args.path), chat.rules)).filter(x => !loaded.has(x.label));
        return found.length
          ? {
              files: found.map(x => x.label),
              text: `# Instructions for ${call.args.path}\nThese instruction files apply to the file you just accessed. Follow them while working on it.\n\n${found.map(x => `## ${x.label}\n${x.text}`).join('\n\n')}`,
            }
          : undefined;
      };
      const handle = async (call: ToolCall): Promise<Message> => {
        const reply = (content: string, meta?: Message['meta']): Message => ({ role: 'tool', toolCallId: call.id, name: call.name, content, meta });
        if (stop || signal.aborted) return reply('Skipped: the run was stopped before this call.', { isError: true, summary: t('Atlandı') });
        if (call.args.__invalid !== undefined && res.finish === 'length') {
          return reply(
            'Error: your output hit the max output token limit, so the arguments were cut off. Split the work into smaller steps (e.g. create the file with part of the content, then add the rest with edit_file).',
            { isError: true, summary: t('Çıktı sınırında kesildi') },
          );
        }
        const streak = repeats.count(call);
        if (streak >= LOOP_ASK - 1) {
          // Sert durdurma yerine karar kartı: meşru yoklama da olabilir, kullanıcı bilir.
          const d = await o.ask(
            {
              id: crypto.randomUUID(),
              tool: 'loop',
              title: t('Model bu çağrıyı {0} kez aynı sonuçla tekrarladı; ilerleme yok gibi görünüyor.', streak),
              command: `${call.name} ${clipMiddle(JSON.stringify(call.args), 400)}`,
            },
            signal,
          );
          repeats.forgive(call);
          if (!d.allow && d.feedback)
            return reply(`The user paused this repeated call and said: ${d.feedback}\nFollow their direction instead of repeating the call.`, {
              isError: true,
              summary: t('Kullanıcı yönlendirdi'),
            });
          if (!d.allow) {
            stop = true;
            return reply('Error: the user stopped the run because this call kept repeating with the same result.', {
              isError: true,
              summary: t('Tekrar döngüsü durduruldu'),
            });
          }
        }
        const names = [hookToolName(call.name), call.name];
        const toolInput = { tool_name: names[0], tool_input: hookToolInput(call.name, call.args, chat.root), tool_use_id: call.id };
        const pre = await hook('PreToolUse', toolInput, names);
        if (pre.stop) stop = true;
        if (pre.block || pre.stop) return reply(`Error: blocked by a PreToolUse hook: ${pre.block ?? pre.stop}`, { isError: true, summary: 'Hook engelledi' });
        // Canlı çıktı arayüze en fazla 200 ms'de bir gider (hızlı akan derleme çıktısı IPC'yi boğmasın).
        let pending = '',
          timer: ReturnType<typeof setTimeout> | undefined;
        const flushOutput = () => {
          timer = undefined;
          if (pending) emit({ type: 'tool_output', id: call.id, text: pending });
          pending = '';
        };
        const onOutput = (t: string) => {
          pending += t;
          timer ??= setTimeout(flushOutput, 200);
        };
        const own = new AbortController();
        runningCalls.set(call.id, own);
        const r = await runTool(
          call,
          { ...toolCtx, signal: AbortSignal.any([signal, own.signal]), onOutput, ...(pre.allow ? { permit: async () => ({ allow: true }) } : {}) },
          tools,
        ).finally(() => {
          runningCalls.delete(call.id);
          clearTimeout(timer);
          flushOutput();
        });
        let content = r.content;
        if (!r.meta?.isError) {
          const post = await hook('PostToolUse', { ...toolInput, tool_response: { content: r.content, success: true } }, names);
          if (post.block) content += `\n\n[PostToolUse hook] ${post.block}`;
          if (post.context.length) content += `\n\n[PostToolUse hook context] ${post.context.join('\n')}`;
          if (post.stop) stop = true;
        } else if (!r.rejected) {
          const fail = await hook('PostToolUseFailure', { ...toolInput, error: r.content, is_interrupt: signal.aborted }, names);
          if (fail.context.length) content += `\n\n[PostToolUseFailure hook context] ${fail.context.join('\n')}`;
          if (fail.stop) stop = true;
        }
        if (repeats.record(call, r.content, !r.meta?.isError) === LOOP_NOTE)
          content += `\n\n[Note: you have made this call ${LOOP_NOTE} times with the same result and nothing changed in between. Repeating it will not help; try a different approach.]`;
        if (r.rejected) stop = true;
        return { ...reply(content, r.meta), images: r.images, rules: r.meta?.isError ? undefined : await scopedRules(call) };
      };
      // Arka arkaya gelen agent çağrıları aynı anda çalışır; sonuçlar çağrı sırasıyla eklenir.
      const parallel: Promise<Message>[] = [];
      const flush = async () => {
        for (const m of await Promise.all(parallel.splice(0))) push(m);
      };
      for (const call of res.toolCalls) {
        if (call.name === 'agent') {
          parallel.push(handle(call));
          continue;
        }
        await flush();
        push(await handle(call));
      }
      await flush();
      if (stop) break;
    }
  } catch (e) {
    if (!signal.aborted) emit({ type: 'error', message: o.describeError(e) });
  }
  // Durdurulan yanıtın yarım kısmı kaybolmasın.
  if ((signal.aborted || stalled) && (streamed.text.trim() || streamed.reasoning.trim())) {
    push({ role: 'assistant', content: streamed.text, reasoning: streamed.reasoning || undefined });
  }
  return transcript;
}
