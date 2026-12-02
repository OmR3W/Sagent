// Hafıza: Claude Code ile aynı dosyalar. Talimatlar (CLAUDE.md ailesi) + ajanın kendi yazdığı otomatik hafıza
// (~/.claude/projects/<proje>/memory, MEMORY.md dizini her sohbette yüklenir) + kullanıcının "#" notları
// + .claude/rules (paths: olanlar ve alt klasör CLAUDE.md'leri, ajan o dosyaya dokununca araç sonucuna eklenir).
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parseFrontmatter } from './skills.ts';

const execFileAsync = promisify(execFile);

/** Proje talimat dosyaları (okuma sırası). SAGENT.md/AGENTS.md diğer araçlarla uyum için. */
export const PROJECT_FILES = ['SAGENT.md', 'AGENTS.md', 'CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md', '.sagent_memory.md'];
const INDEX_LINES = 200;

export type NoteTarget = 'project' | 'local' | 'user';

/** Aynı deponun worktree'leri ve alt klasörleri tek hafızayı paylaşır (Claude Code gibi); git yoksa proje kökü. */
export async function memoryDir(root: string, home = os.homedir()): Promise<string> {
  let base = root;
  try {
    const common = (
      await execFileAsync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: root, timeout: 5000, windowsHide: true })
    ).stdout.trim();
    if (path.basename(common) === '.git') base = path.dirname(common);
  } catch {
    /* git deposu değil */
  }
  return path.join(home, '.claude', 'projects', path.resolve(base).replace(/[^a-zA-Z0-9]/g, '-'), 'memory');
}

const MAX_IMPORT_DEPTH = 5;

/** Talimat dosyasındaki @yol içe aktarmaları (Claude Code gibi): dosyaya göre göreli, @~/ ev dizini; kod bloğu ve `kod` içindekiler sayılmaz, en çok 5 kat. Olmayan yol (@kişi) yok sayılır. */
export async function importedDocs(
  text: string,
  file: string,
  seen: Set<string>,
  home = os.homedir(),
  depth = 0,
): Promise<{ file: string; from: string; text: string }[]> {
  if (depth >= MAX_IMPORT_DEPTH) return [];
  const out: { file: string; from: string; text: string }[] = [];
  const prose = text.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`/g, '');
  for (const m of prose.matchAll(/(?<=^|\s)@(\S+)/gm)) {
    const ref = m[1].replace(/[),.;:!?]+$/, '');
    const abs = /^~[\\/]/.test(ref) ? path.join(home, ref.slice(2)) : path.resolve(path.dirname(file), ref);
    if (seen.has(abs)) continue;
    seen.add(abs);
    const body = await fs.readFile(abs, 'utf8').catch(() => null); // yok ya da klasör
    if (!body?.trim()) continue;
    out.push({ file: abs, from: file, text: body.trim().slice(0, 20_000) });
    out.push(...(await importedDocs(body, abs, seen, home, depth + 1)));
  }
  return out;
}

/** Kullanıcı + proje talimatları (ve içe aktardıkları), "## dosya" başlıklarıyla. */
export async function instructionDocs(root: string, home = os.homedir()): Promise<string[]> {
  const docs: string[] = [];
  const userFile = path.join(home, '.claude', 'CLAUDE.md');
  const files: [string, string][] = [
    [userFile, "~/.claude/CLAUDE.md (the user's instructions for all projects)"],
    ...PROJECT_FILES.map(f => [path.join(root, f), f] as [string, string]),
  ];
  const seen = new Set(files.map(([f]) => path.resolve(f)));
  const show = (abs: string) => {
    const r = path.relative(root, abs),
      h = path.relative(home, abs);
    return (!r.startsWith('..') && !path.isAbsolute(r) ? r : !h.startsWith('..') && !path.isAbsolute(h) ? `~/${h}` : abs).split(path.sep).join('/');
  };
  for (const [file, label] of files) {
    const text = await fs.readFile(file, 'utf8').catch(() => '');
    if (!text.trim()) continue;
    docs.push(`## ${label}\n${text.trim().slice(0, 20_000)}`);
    for (const d of await importedDocs(text, file, seen, home))
      docs.push(`## ${show(d.file)} (imported by ${d.from === userFile ? '~/.claude/CLAUDE.md' : show(d.from)})\n${d.text}`);
  }
  return docs;
}

/** /init: modelden kod tabanını inceleyip proje talimat dosyasını yazmasını ister (varsa iyileştirir). */
export async function initText(root: string, focus: string): Promise<string> {
  const file = await noteFile(root, 'project');
  const name = path.relative(root, file).split(path.sep).join('/');
  const exists = await fs.stat(file).then(
    s => s.isFile(),
    () => false,
  );
  return `The user ran /init. Analyze this codebase and ${exists ? `improve the existing ${name}` : `create ${name}`} in the project root. Future agent sessions in this repository load it as instructions, so it must help them get productive fast.

Include:
- The commands people actually use here: install, build, lint, typecheck, run all tests and run a single test, start the app. Take them from package.json scripts, Makefile, pyproject, CI config and the like; do not invent any.
- The big-picture architecture that takes reading several files to understand: main parts, how data and control flow between them, where the entry points are, non-obvious conventions and constraints.
- The important parts of existing guidance: README, CONTRIBUTING, .cursorrules or .cursor/rules, .github/copilot-instructions.md, AGENTS.md.

Leave out: a listing of every file or component, generic advice ("write tests", "handle errors"), and sections you would have to make up ("Tips", "Support"). Keep it short and specific to this repository.${exists ? `\nKeep what is still correct in ${name}; fix what is outdated and add what is missing. Do not remove the user's own rules.` : ''}${focus ? `\nThe user also asked: ${focus}` : ''}

Read the files you need first (glob, grep, read_file), then write the file with ${exists ? 'edit_file' : 'write_file'}. Write the file in English; reply to the user in Turkish with a two or three line summary of what you wrote.`;
}

export interface InstructionRule {
  label: string;
  paths?: string[];
  text: string;
}

/** paths: YAML listesi ("- a" satırları), ["a", "b"] ya da "a, b"; süslü parantez içindeki virgül bölmez. */
export function patternList(v: string): string[] {
  return v
    .replace(/^\s*\[|\]\s*$/g, '')
    .split(/,(?![^{]*\})|\s+-\s+|^\s*-\s+/)
    .map(s => s.trim().replace(/^(['"])(.*)\1$/, '$2'))
    .filter(Boolean);
}

/** Kural dosyaları (alt klasörler dahil): ~/.claude/rules, <proje>/.claude/rules, eski .sagentrules. paths: olanlar yalnız eşleşen dosyaya dokunulunca yüklenir. */
export async function loadRules(root: string, home = os.homedir()): Promise<InstructionRule[]> {
  const out: InstructionRule[] = [];
  const dirs: [string, string][] = [
    [path.join(home, '.claude', 'rules'), '~/.claude/rules/'],
    [path.join(root, '.claude', 'rules'), '.claude/rules/'],
    [path.join(root, '.sagentrules'), '.sagentrules/'],
  ];
  for (const [dir, prefix] of dirs) {
    const files = (await fs.readdir(dir, { recursive: true }).catch(() => [] as string[])).filter(f => f.endsWith('.md')).sort();
    for (const f of files) {
      const { data, body } = parseFrontmatter(await fs.readFile(path.join(dir, f), 'utf8').catch(() => ''));
      const paths = data.paths ? patternList(data.paths) : [];
      if (body.trim()) out.push({ label: prefix + f.split(path.sep).join('/'), paths: paths.length ? paths : undefined, text: body.trim().slice(0, 20_000) });
    }
  }
  return out;
}

/** Bir dosyaya dokunulunca gelen talimatlar: paths: kalıbı eşleşen kurallar + kökle dosya arasındaki klasörlerin talimat dosyaları (dıştan içe). */
export async function scopedInstructions(root: string, abs: string, rules: InstructionRule[]): Promise<{ label: string; text: string }[]> {
  const rel = path.relative(root, abs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return [];
  const posix = rel.split(path.sep).join('/');
  const out = rules.filter(r => r.paths?.some(p => path.matchesGlob(posix, p))).map(({ label, text }) => ({ label, text }));
  const parts = posix.split('/').slice(0, -1);
  for (let i = 1; i <= parts.length; i++) {
    const dir = parts.slice(0, i).join('/');
    for (const f of ['SAGENT.md', 'AGENTS.md', 'CLAUDE.md']) {
      const file = path.join(root, dir, f);
      const text = await fs.readFile(file, 'utf8').catch(() => '');
      if (!text.trim()) continue;
      out.push({ label: `${dir}/${f}`, text: text.trim().slice(0, 20_000) });
      for (const d of await importedDocs(text, file, new Set([file])))
        out.push({ label: `${path.relative(root, d.file).split(path.sep).join('/')} (imported by ${dir}/${f})`, text: d.text });
    }
  }
  return out;
}

/** Otomatik hafıza talimatı + MEMORY.md dizininin başı. */
export async function memorySection(dir: string): Promise<string> {
  const index = await fs.readFile(path.join(dir, 'MEMORY.md'), 'utf8').catch(() => '');
  const lines = index.trim() ? index.trim().split('\n') : [];
  const shown =
    lines.slice(0, INDEX_LINES).join('\n') + (lines.length > INDEX_LINES ? `\n… (${lines.length - INDEX_LINES} more lines; keep the index short)` : '');
  return `# Auto memory
You have a persistent memory directory: ${dir}
Its MEMORY.md index is loaded into every conversation in this project, so later sessions start with what you save there. You can read and write files in it without asking.
Save a memory when the user asks you to remember something, or when you learn something that would change how you work next time and can't be read from the code: the user's role and preferences, corrections or approaches they confirmed (with the reason), project decisions and constraints (absolute dates), pointers to outside resources. Don't save code structure, git history, fixes that are already in the code, or details of the current task.
How: one fact per file in that directory (e.g. prefers_pnpm.md) that starts with
---
name: <short-slug>
description: <one line, used to judge relevance later>
type: user | feedback | project | reference
---
then add one line \`- [Title](file.md) — hook\` to MEMORY.md. Update an existing file instead of adding a duplicate, and delete memories that turn out to be wrong. A memory reflects when it was written: check that a file or function it names still exists before relying on it.

## MEMORY.md
${shown || '(empty)'}`;
}

/** "#" notunun hedef dosyası: proje = var olan ilk talimat dosyası (yoksa CLAUDE.md). */
export async function noteFile(root: string, target: NoteTarget, home = os.homedir()): Promise<string> {
  if (target === 'user') return path.join(home, '.claude', 'CLAUDE.md');
  if (target === 'local') return path.join(root, 'CLAUDE.local.md');
  for (const f of ['SAGENT.md', 'AGENTS.md', 'CLAUDE.md', '.claude/CLAUDE.md']) {
    const file = path.join(root, f);
    if (
      await fs.stat(file).then(
        s => s.isFile(),
        () => false,
      )
    )
      return file;
  }
  return path.join(root, 'CLAUDE.md');
}

/** Notu dosyanın sonuna madde olarak ekler; dosya yoksa oluşturur. */
export async function appendNote(file: string, note: string): Promise<void> {
  const before = await fs.readFile(file, 'utf8').catch(() => '');
  await fs.mkdir(path.dirname(file), { recursive: true });
  const sep = !before || before.endsWith('\n\n') || /(^|\n)- [^\n]*\n$/.test(before) ? '' : before.endsWith('\n') ? '\n' : '\n\n';
  await fs.appendFile(file, `${sep}- ${note.replace(/\s*\n\s*/g, ' ').trim()}\n`);
}
