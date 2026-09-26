// node electron/git.check.ts: geçici bir depoda worktree aç → değiştir → projeye squash-merge → sil.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { addWorktree, git, mergeWorktree, removeWorktree } from './git.ts'

const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'sagent-wt-'))
const g = async (args: string[], cwd = repo) => { const r = await git(cwd, args); assert.ok(r.ok, `git ${args.join(' ')}: ${r.err}`); return r.out }
await g(['init', '-q', '-b', 'main'])
await g(['config', 'user.email', 't@t'])
await g(['config', 'user.name', 't'])
await g(['config', 'core.autocrlf', 'false'])
fs.writeFileSync(path.join(repo, 'a.txt'), 'bir\n')
await g(['add', '.'])
await g(['commit', '-qm', 'ilk'])

const wt = await addWorktree(repo, 'abc/../x!')
assert.ok(!('error' in wt), JSON.stringify(wt))
assert.equal(wt.branch, 'sagent/abcx')
assert.equal(fs.readFileSync(path.join(wt.path, 'a.txt'), 'utf8'), 'bir\n')
assert.equal(await g(['status', '--porcelain']), '', 'worktree projenin git durumunda görünmemeli')

fs.writeFileSync(path.join(wt.path, 'a.txt'), 'iki\n')
fs.writeFileSync(path.join(wt.path, 'yeni.txt'), 'y\n')
const m = await mergeWorktree(wt, 'ajan işi')
assert.ok('ok' in m, JSON.stringify(m))
assert.equal(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8'), 'iki\n')
assert.deepEqual((await g(['diff', '--cached', '--name-only'])).trim().split('\n').sort(), ['a.txt', 'yeni.txt'])

assert.ok('error' in await removeWorktree({ ...wt, branch: 'main' }), 'başka dal silinmemeli')
assert.ok('ok' in await removeWorktree(wt))
assert.ok(!fs.existsSync(wt.path))
assert.equal((await g(['branch', '--list', 'sagent/*'])).trim(), '')
assert.ok('error' in await addWorktree(os.tmpdir(), 'x'), 'git olmayan klasör')

fs.rmSync(repo, { recursive: true, force: true })
console.log('git.check: tamam')
