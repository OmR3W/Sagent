// Editör/terminal tarafı: gerçek terminal (node-pty), proje klasörü izleyici, dosya listesi, proje araması ve git.
import { ipcMain, type WebContents } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type IPty } from 'node-pty';
import { decode, findGitBash, isBinary, listProjectFiles, type Shell } from './agent/tools.ts';
import { addWorktree, git, mergeWorktree, removeWorktree, worktreeStat } from './git.ts';
import {
  debugCommand,
  debugConfigs,
  debugEvaluate,
  debugSetBreakpoints,
  debugStart,
  debugStop,
  debugVariables,
  setDebugListener,
  type DebugCommand,
} from './debug.ts';
import type { DebugConfig, Worktree } from '../src/types.ts';
import { searchRegex, type SearchQuery } from '../src/text.ts';
import { allowPreview } from './browser.ts';
import { discoverTests, runTests, stopTests, type RunRequest } from './tests.ts';
import { failedLogPrompt, installReviewWorkflow, issueToPrompt, listIssues, prStatus, type Check } from './github.ts';

const terms = new Map<number, IPty>();
let nextTerm = 1;

export function killTerminals() {
  debugStop();
  stopTests();
  for (const p of terms.values()) p.kill();
  terms.clear();
}

function shellCommand(shell: Shell): [string, string[]] {
  if (process.platform !== 'win32') return [process.env.SHELL || '/bin/bash', ['-l']];
  return shell === 'bash' ? [findGitBash() ?? 'bash.exe', ['--login', '-i']] : ['powershell.exe', ['-NoLogo']];
}

// ---------- Klasör izleyici ----------

let watchers: fs.FSWatcher[] = [];
/** Kök → dosya listesi (çok köklü çalışma alanında her kök ayrı). */
const fileCache = new Map<string, Promise<string[]>>();
const NOISE = /(^|[\\/])(node_modules|\.git)([\\/]|$)/;
/** Commit, stage, dal değişimi: terminalden ya da ajandan yapılsa da Git paneli tazelensin. */
const GIT_STATE = /^\.git[\\/](index|HEAD)$|^\.git[\\/]refs[\\/]/;

const projectFiles = (root: string) => {
  if (!fileCache.has(root))
    fileCache.set(
      root,
      listProjectFiles(root).catch(() => []),
    );
  return fileCache.get(root)!;
};

export interface SearchMatch {
  line: number;
  col: number;
  len: number;
  preview: string;
  at: number;
}
let searchGen = 0;

/** Proje araması (.gitignore'a uyar, ikili ve 2 MB üstü dosyaları atlar). Yenisi başlarsa eskisi null döner.
 *  Birden çok kökte ek köklerin sonuçları "kökadı/yol" olarak gösterilir. */
async function search(roots: string | string[], q: SearchQuery) {
  const gen = ++searchGen;
  const re = searchRegex(q);
  if (typeof re === 'string') return { error: re, results: [] };
  const globs = (g?: string) =>
    (g ?? '')
      .split(',')
      .map(x => x.trim().replace(/\\/g, '/'))
      .filter(Boolean)
      .map(x => (x.includes('/') || x.startsWith('**') ? x : `**/${x}`));
  const inc = globs(q.include),
    exc = globs(q.exclude);
  const hit = (rel: string, gs: string[]) => gs.some(g => path.matchesGlob(rel, g) || path.matchesGlob(rel, `${g}/**`));
  const results: { path: string; rel: string; matches: SearchMatch[] }[] = [];
  let total = 0;
  for (const [i, root] of [roots].flat().entries())
    for (const rel of await projectFiles(root)) {
      if (gen !== searchGen) return null;
      if ((inc.length && !hit(rel, inc)) || hit(rel, exc)) continue;
      const abs = path.join(root, rel);
      const st = await fs.promises.stat(abs).catch(() => null);
      const buf = st && st.size <= 2_000_000 ? await fs.promises.readFile(abs).catch(() => null) : null;
      if (!buf || isBinary(buf)) continue;
      const matches: SearchMatch[] = [];
      decode(buf)
        .text.split(/\r?\n/)
        .forEach((text, i) => {
          for (const m of text.matchAll(re)) {
            if (!m[0]) continue;
            let s = Math.max(0, text.search(/\S/));
            if (m.index - s > 60) s = m.index - 40;
            matches.push({ line: i + 1, col: m.index + 1, len: m[0].length, preview: text.slice(s, s + 250), at: m.index - s });
          }
        });
      if (!matches.length) continue;
      results.push({ path: abs, rel: i ? `${path.basename(root)}/${rel}` : rel, matches });
      if ((total += matches.length) >= 10_000) return { results, truncated: true };
    }
  return { results };
}

/** roots: ilki ana klasör, gerisi çalışma alanına eklenen klasörler (git olayları hepsinden). */
function watch(roots: string | string[] | null, wc: WebContents) {
  for (const w of watchers) w.close();
  watchers = [];
  fileCache.clear();
  allowPreview([roots ?? []].flat());
  const pending = new Set<string>();
  let timer: NodeJS.Timeout | undefined, gitTimer: NodeJS.Timeout | undefined;
  for (const root of [roots ?? []].flat()) {
    try {
      // ponytail: Linux'ta recursive izleme her klasöre inotify ekler; çok büyük depolarda chokidar'a geç
      const w = fs.watch(root, { recursive: true }, (_ev, file) => {
        if (file && GIT_STATE.test(file))
          gitTimer ??= setTimeout(() => {
            gitTimer = undefined;
            if (!wc.isDestroyed()) wc.send('git-changed');
          }, 300);
        if (!file || NOISE.test(file)) return;
        fileCache.delete(root);
        pending.add(path.join(root, file));
        timer ??= setTimeout(() => {
          timer = undefined;
          if (!wc.isDestroyed()) wc.send('fs-changed', [...pending]);
          pending.clear();
        }, 150);
      });
      w.on('error', () => {
        w.close();
        watchers = watchers.filter(x => x !== w);
      });
      watchers.push(w);
    } catch {
      /* izlenemeyen klasör: ağaç yine elle yenilenir */
    }
  }
}

export function registerIde(getShell: () => Shell) {
  ipcMain.handle('pty-create', (e, cwd: string | null, cols: number, rows: number) => {
    const [file, args] = shellCommand(getShell());
    const id = nextTerm++;
    const p = spawn(file, args, {
      name: 'xterm-256color',
      cols,
      rows,
      cwd: cwd && fs.existsSync(cwd) ? cwd : os.homedir(),
      env: { ...process.env, TERM_PROGRAM: 'sagent' } as Record<string, string>,
    });
    terms.set(id, p);
    const wc = e.sender;
    p.onData(d => {
      if (!wc.isDestroyed()) wc.send('pty-data', id, d);
    });
    p.onExit(({ exitCode }) => {
      terms.delete(id);
      if (!wc.isDestroyed()) wc.send('pty-exit', id, exitCode);
    });
    return id;
  });
  ipcMain.on('pty-write', (_e, id: number, data: string) => terms.get(id)?.write(data));
  ipcMain.on('pty-resize', (_e, id: number, cols: number, rows: number) => {
    try {
      terms.get(id)?.resize(Math.max(cols, 2), Math.max(rows, 1));
    } catch {
      /* süreç kapanıyor */
    }
  });
  ipcMain.on('pty-kill', (_e, id: number) => {
    terms.get(id)?.kill();
    terms.delete(id);
  });

  ipcMain.handle('watch-root', (e, roots: string | string[] | null) => watch(roots, e.sender));
  ipcMain.handle('list-files', (_e, root: string) => projectFiles(root));
  ipcMain.handle('search', (_e, roots: string | string[], q: SearchQuery) => search(roots, q));
  ipcMain.handle('tests-discover', async (_e, root: string) => discoverTests(root, await projectFiles(root)));
  ipcMain.handle('tests-run', (_e, req: RunRequest) => runTests(req));
  ipcMain.on('tests-stop', () => stopTests());
  ipcMain.handle('git', (_e, root: string, args: string[], input?: string) => git(root, args, input));
  ipcMain.handle('gh-pr', (_e, root: string) => prStatus(root));
  ipcMain.handle('gh-failed-log', (_e, root: string, check: Check) => failedLogPrompt(root, check));
  ipcMain.handle('gh-issues', (_e, root: string) => listIssues(root));
  ipcMain.handle('gh-issue-prompt', (_e, root: string, n: number) => issueToPrompt(root, n));
  ipcMain.handle('gh-install-review', (_e, top: string) => installReviewWorkflow(top));
  ipcMain.handle('worktree-add', (_e, project: string, name: string) => addWorktree(project, name));
  ipcMain.handle('worktree-merge', (_e, wt: Worktree, message: string) => mergeWorktree(wt, message));
  ipcMain.handle('worktree-remove', (_e, wt: Worktree) => removeWorktree(wt));
  ipcMain.handle('worktree-stat', (_e, wt: Worktree) => worktreeStat(wt));

  ipcMain.handle('debug-configs', (_e, root: string) => debugConfigs(root));
  ipcMain.handle('debug-start', (e, root: string, cfg: DebugConfig, bps: Record<string, number[]>, file?: string) => {
    setDebugListener(ev => {
      if (!e.sender.isDestroyed()) e.sender.send('debug-event', ev);
    });
    return debugStart(root, cfg, bps, file);
  });
  ipcMain.handle('debug-command', (_e, cmd: DebugCommand) => debugCommand(cmd));
  ipcMain.handle('debug-breakpoints', (_e, file: string, lines: number[]) => debugSetBreakpoints(file, lines));
  ipcMain.handle('debug-variables', (_e, ref: string) => debugVariables(ref));
  ipcMain.handle('debug-evaluate', (_e, expr: string, frameId?: string) => debugEvaluate(expr, frameId));
}
