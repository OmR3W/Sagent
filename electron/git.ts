// git komutu ve paralel sohbetler için worktree'ler (electron'suz: git.check.ts düz node ile çalışır).
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { Worktree } from '../src/types.ts'

/** git komutu (kabuksuz). Kimlik bilgisi isterse takılmasın: terminal istemi kapalı. */
export const git = (root: string, args: string[]) => new Promise<{ ok: boolean; out: string; err: string }>(res =>
  execFile('git', args, { cwd: root, maxBuffer: 64 << 20, timeout: 120_000, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
    (e, out, err) => res({ ok: !e, out, err: (err || e?.message || '').trim() })))

/**
 * Sohbete ayrı çalışma kopyası: <git dizini>/sagent-worktrees/<ad>, dal sagent/<ad>, HEAD'den.
 * .git içinde olduğu için proje ağacında, aramada ve git durumunda görünmez.
 */
// ponytail: worktree'de node_modules/derleme çıktısı yok; ajan gerekirse kurar.
export async function addWorktree(project: string, name: string): Promise<Worktree | { error: string }> {
  const dir = await git(project, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  if (!dir.ok) return { error: 'Worktree için proje bir git deposu olmalı.' }
  const safe = name.replace(/[^\w-]/g, '').slice(0, 12) || 'chat'
  const wt = path.join(dir.out.trim(), 'sagent-worktrees', safe), branch = `sagent/${safe}`
  const r = await git(project, ['worktree', 'add', '-b', branch, wt, 'HEAD'])
  return r.ok ? { path: wt, branch, project } : { error: r.err }
}

const ours = (wt: Worktree) => /^sagent\/[\w-]+$/.test(wt.branch)
const NOT_OURS = { error: "Sadece Sagent worktree'leri birleştirilip silinebilir." }

/** Worktree'deki her şeyi dalına commit'ler, sonra projeye squash-merge eder: değişiklikler projede hazırlanmış (staged) durur. */
export async function mergeWorktree(wt: Worktree, message: string): Promise<{ ok: true; out: string } | { error: string }> {
  if (!ours(wt)) return NOT_OURS
  await git(wt.path, ['add', '-A'])
  const c = await git(wt.path, ['commit', '-m', message])
  if (!c.ok && !/nothing to commit|nothing added/.test(c.out + c.err)) return { error: `Worktree'de commit edilemedi: ${c.err || c.out}` }
  const m = await git(wt.project, ['merge', '--squash', wt.branch])
  return m.ok ? { ok: true, out: m.out.trim() } : { error: (m.err || m.out).trim() }
}

/** Worktree klasörünü ve dalını siler (commit'lenmemiş değişiklikler de gider). */
export async function removeWorktree(wt: Worktree): Promise<{ ok: true } | { error: string }> {
  if (!ours(wt)) return NOT_OURS
  const r = await git(wt.project, ['worktree', 'remove', '--force', wt.path])
  if (!r.ok && fs.existsSync(wt.path)) return { error: r.err }
  await git(wt.project, ['worktree', 'prune'])
  await git(wt.project, ['branch', '-D', wt.branch])
  return { ok: true }
}
