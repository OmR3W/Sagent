// git komutu ve paralel sohbetler için worktree'ler (electron'suz: git.check.ts düz node ile çalışır).
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Worktree } from '../src/types.ts';
import { t } from './i18n.ts';

/** git komutu (kabuksuz). Kimlik bilgisi isterse takılmasın: terminal istemi kapalı. input: stdin (ör. git apply'a yama). */
export const git = (root: string, args: string[], input?: string) =>
  new Promise<{ ok: boolean; out: string; err: string }>(res => {
    const p = execFile(
      'git',
      args,
      { cwd: root, maxBuffer: 64 << 20, timeout: 120_000, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
      (e, out, err) => res({ ok: !e, out, err: (err || e?.message || '').trim() }),
    );
    if (input !== undefined) p.stdin?.end(input);
  });

/**
 * Sohbete ayrı çalışma kopyası: <git dizini>/sagent-worktrees/<ad>, dal sagent/<ad>, HEAD'den.
 * .git içinde olduğu için proje ağacında, aramada ve git durumunda görünmez.
 */
// ponytail: worktree'de node_modules/derleme çıktısı yok; ajan gerekirse kurar.
export async function addWorktree(project: string, name: string): Promise<Worktree | { error: string }> {
  const dir = await git(project, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (!dir.ok) return { error: t('Worktree için proje bir git deposu olmalı.') };
  const safe = name.replace(/[^\w-]/g, '').slice(0, 12) || 'chat';
  const wt = path.join(dir.out.trim(), 'sagent-worktrees', safe),
    branch = `sagent/${safe}`;
  const r = await git(project, ['worktree', 'add', '-b', branch, wt, 'HEAD']);
  return r.ok ? { path: wt, branch, project } : { error: r.err };
}

const ours = (wt: Worktree) => /^sagent\/[\w-]+$/.test(wt.branch);
const NOT_OURS = () => ({ error: t("Sadece Sagent worktree'leri birleştirilip silinebilir.") });

/** Worktree'deki her şeyi dalına commit'ler, sonra projeye squash-merge eder: değişiklikler projede hazırlanmış (staged) durur. */
export async function mergeWorktree(wt: Worktree, message: string): Promise<{ ok: true; out: string } | { error: string }> {
  if (!ours(wt)) return NOT_OURS();
  await git(wt.path, ['add', '-A']);
  const c = await git(wt.path, ['commit', '-m', message]);
  if (!c.ok && !/nothing to commit|nothing added/.test(c.out + c.err)) return { error: `Worktree'de commit edilemedi: ${c.err || c.out}` };
  const m = await git(wt.project, ['merge', '--squash', wt.branch]);
  return m.ok ? { ok: true, out: m.out.trim() } : { error: (m.err || m.out).trim() };
}

export interface ReviewDiff {
  target: string;
  focus: string;
  stat: string;
  files: { path: string; patch: string }[];
}

/** Yamayı dosyalara böler (bütçe dosya sınırında kesilsin; yarım dosya yanıltır). Boşluklu adlarda git sona TAB koyar. */
const splitPatch = (out: string) =>
  out
    .split(/^(?=diff --git )/m)
    .filter(p => p.startsWith('diff --git '))
    .map(patch => ({
      path: /^\+\+\+ b\/(.+?)\t?$/m.exec(patch)?.[1] ?? /^diff --git a\/(.+) b\/\1$/m.exec(patch)?.[1] ?? patch.split('\n')[0].slice(11),
      patch,
    }));

const MAX_UNTRACKED = 100;

/**
 * /review: incelenecek değişiklik. İlk kelime dal/commit ya da "a..b" ise o (dal: ayrıldığı yerden beri, ref...HEAD),
 * değilse commit edilmemiş değişiklikler (izlenmeyen dosyalar dahil), o da yoksa son commit. Kalan metin inceleme odağı.
 */
export async function reviewDiff(root: string, arg: string): Promise<ReviewDiff | { error: string }> {
  const [first = '', ...rest] = arg.trim().split(/\s+/);
  const isRef = !!first && (first.includes('..') || (await git(root, ['rev-parse', '--verify', '--quiet', `${first}^{commit}`])).ok);
  const focus = (isRef ? rest.join(' ') : arg).trim();
  const d = ['-c', 'core.quotepath=off', 'diff', '--no-color', '--no-ext-diff'];
  // --no-index fark bulunca 1 ile çıkar: çıktı varsa hata sayılmaz.
  const run = async (args: string[]) => {
    const r = await git(root, args);
    if (!r.ok && !r.out) throw new Error(r.err || `git ${args.join(' ')}`);
    return r.out;
  };
  try {
    if (isRef) {
      const range = first.includes('..') ? first : `${first}...HEAD`;
      const files = splitPatch(await run([...d, range]));
      if (!files.length) return { error: t('{0} aralığında değişiklik yok.', range) };
      return {
        target: first.includes('..') ? range : t('{0} dalından ayrıldığından beri HEAD ({1})', first, range),
        focus,
        stat: await run([...d, '--stat', range]),
        files,
      };
    }
    if (!(await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD'])).ok) return { error: t('Git deposu değil ya da henüz commit yok.') };
    const untracked = (await run(['ls-files', '--others', '--exclude-standard', '-z'])).split('\0').filter(Boolean);
    const tracked = await run([...d, 'HEAD']);
    if (tracked || untracked.length) {
      // ponytail: ilk MAX_UNTRACKED yeni dosyanın yaması; fazlası yalnız adıyla listelenir (.gitignore'suz derleme çıktısı vb.)
      const extra = await Promise.all(untracked.slice(0, MAX_UNTRACKED).map(f => run([...d, '--no-index', '--', '/dev/null', f])));
      const stat = [tracked && (await run([...d, '--stat', 'HEAD'])), untracked.length && `untracked new files: ${untracked.join(', ')}`]
        .filter(Boolean)
        .join('\n');
      return { target: 'uncommitted changes (working tree + staged + untracked, against HEAD)', focus, stat, files: splitPatch(tracked + extra.join('')) };
    }
    const show = ['-c', 'core.quotepath=off', 'show', '--no-color', '--no-ext-diff', '--format='];
    return {
      target: `last commit ${(await run(['log', '-1', '--format=%h %s'])).trim()} (working tree is clean)`,
      focus,
      stat: await run([...show, '--stat', 'HEAD']),
      files: splitPatch(await run([...show, 'HEAD'])),
    };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

/** Best-of-N karşılaştırması: worktree'nin açıldığı yerden beri tüm değişiklik (commit'li, commit'siz, yeni dosyalar), --stat. */
export async function worktreeStat(wt: Worktree): Promise<string> {
  if (!ours(wt)) return '';
  const project = await git(wt.project, ['rev-parse', 'HEAD']);
  const base = await git(wt.path, ['merge-base', 'HEAD', project.out.trim()]);
  if (!project.ok || !base.ok) return '';
  await git(wt.path, ['add', '-A']); // yeni dosyalar da sayılsın; birleştirme de böyle yapar
  return (await git(wt.path, ['-c', 'core.quotepath=off', 'diff', '--cached', '--stat', base.out.trim()])).out.trimEnd();
}

/** Worktree klasörünü ve dalını siler (commit'lenmemiş değişiklikler de gider). */
export async function removeWorktree(wt: Worktree): Promise<{ ok: true } | { error: string }> {
  if (!ours(wt)) return NOT_OURS();
  const r = await git(wt.project, ['worktree', 'remove', '--force', wt.path]);
  if (!r.ok && fs.existsSync(wt.path)) return { error: r.err };
  await git(wt.project, ['worktree', 'prune']);
  await git(wt.project, ['branch', '-D', wt.branch]);
  return { ok: true };
}
