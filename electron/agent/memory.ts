// Hafıza: Claude Code ile aynı dosyalar. Talimatlar (CLAUDE.md ailesi) + ajanın kendi yazdığı otomatik hafıza
// (~/.claude/projects/<proje>/memory, MEMORY.md dizini her sohbette yüklenir) + kullanıcının "#" notları.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** Proje talimat dosyaları (okuma sırası). SAGENT.md/AGENTS.md diğer araçlarla uyum için. */
export const PROJECT_FILES = ['SAGENT.md', 'AGENTS.md', 'CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md', '.sagent_memory.md'];
const INDEX_LINES = 200;

export type NoteTarget = 'project' | 'local' | 'user';

/** Aynı deponun worktree'leri ve alt klasörleri tek hafızayı paylaşır (Claude Code gibi); git yoksa proje kökü. */
export async function memoryDir(root: string, home = os.homedir()): Promise<string> {
  let base = root;
  try {
    const common = (await execFileAsync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: root, timeout: 5000, windowsHide: true })).stdout.trim();
    if (path.basename(common) === '.git') base = path.dirname(common);
  } catch { /* git deposu değil */ }
  return path.join(home, '.claude', 'projects', path.resolve(base).replace(/[^a-zA-Z0-9]/g, '-'), 'memory');
}

/** Kullanıcı + proje talimatları, "## dosya" başlıklarıyla. */
export async function instructionDocs(root: string, home = os.homedir()): Promise<string[]> {
  const docs: string[] = [];
  const add = async (file: string, label: string) => {
    const text = await fs.readFile(file, 'utf8').catch(() => '');
    if (text.trim()) docs.push(`## ${label}\n${text.trim().slice(0, 20_000)}`);
  };
  await add(path.join(home, '.claude', 'CLAUDE.md'), '~/.claude/CLAUDE.md (the user\'s instructions for all projects)');
  for (const f of PROJECT_FILES) await add(path.join(root, f), f);
  return docs;
}

/** Otomatik hafıza talimatı + MEMORY.md dizininin başı. */
export async function memorySection(dir: string): Promise<string> {
  const index = await fs.readFile(path.join(dir, 'MEMORY.md'), 'utf8').catch(() => '');
  const lines = index.trim() ? index.trim().split('\n') : [];
  const shown = lines.slice(0, INDEX_LINES).join('\n') + (lines.length > INDEX_LINES ? `\n… (${lines.length - INDEX_LINES} more lines; keep the index short)` : '');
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
    if (await fs.stat(file).then(s => s.isFile(), () => false)) return file;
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
