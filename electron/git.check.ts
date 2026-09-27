// node electron/git.check.ts: geçici bir depoda worktree aç → değiştir → projeye squash-merge → sil.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { addWorktree, git, mergeWorktree, removeWorktree, reviewDiff, worktreeStat, type ReviewDiff } from './git.ts'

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

// Best-of-N: worktree'de commit'lenmiş + commit'lenmemiş + yeni dosya hepsi sayılır; bizim olmayan dal boş.
{
  const b = await addWorktree(repo, 'bon')
  assert.ok(!('error' in b))
  fs.writeFileSync(path.join(b.path, 'c1.txt'), 'c\n')
  await g(['add', '.'], b.path)
  await g(['commit', '-qm', 'ajan commit'], b.path)
  fs.writeFileSync(path.join(b.path, 'a.txt'), 'dört\n')
  fs.writeFileSync(path.join(b.path, 'yeni ad.txt'), 'y\n')
  const st = await worktreeStat(b)
  assert.ok(['a.txt', 'c1.txt', 'yeni ad.txt'].every(f => st.includes(f)) && /3 files changed/.test(st), st)
  assert.equal(await worktreeStat({ ...b, branch: 'main' }), '')
  assert.ok('ok' in await removeWorktree(b))
}

assert.ok('error' in await removeWorktree({ ...wt, branch: 'main' }), 'başka dal silinmemeli')
assert.ok('ok' in await removeWorktree(wt))
assert.ok(!fs.existsSync(wt.path))
assert.equal((await g(['branch', '--list', 'sagent/*'])).trim(), '')
assert.ok('error' in await addWorktree(os.tmpdir(), 'x'), 'git olmayan klasör')

// /review: temiz ağaçta son commit; değişiklik + izlenmeyen dosya; dal aralığı ve odak metni; git olmayan klasör.
{
  await g(['commit', '-qm', 'birleşti'])
  const names = (r: ReviewDiff | { error: string }) => ('error' in r ? r.error : r.files.map(f => f.path).sort().join(','))
  const last = await reviewDiff(repo, '')
  assert.ok(!('error' in last) && last.target.startsWith('last commit') && names(last) === 'a.txt,yeni.txt', JSON.stringify(last))
  fs.writeFileSync(path.join(repo, 'a.txt'), 'üç\n')
  fs.writeFileSync(path.join(repo, 'boşluklu ad.txt'), 'x\n')
  const wip = await reviewDiff(repo, 'güvenliğe bak')
  assert.ok(!('error' in wip), JSON.stringify(wip))
  assert.equal(names(wip), 'a.txt,boşluklu ad.txt', 'değişen + izlenmeyen (Türkçe/boşluklu ad bozulmadan)')
  assert.equal(wip.focus, 'güvenliğe bak')
  assert.ok(wip.files.find(f => f.path === 'a.txt')!.patch.includes('+üç') && wip.stat.includes('untracked new files: boşluklu ad.txt'))
  await g(['checkout', '-qb', 'ozellik'])
  await g(['add', '.'])
  await g(['commit', '-qm', 'özellik'])
  const br = await reviewDiff(repo, 'main hata yönetimi')
  assert.ok(!('error' in br) && br.target.includes('main...HEAD') && br.focus === 'hata yönetimi' && names(br) === 'a.txt,boşluklu ad.txt', JSON.stringify(br))
  assert.equal(names(await reviewDiff(repo, 'HEAD..HEAD')), 'HEAD..HEAD aralığında değişiklik yok.')
  assert.ok('error' in await reviewDiff(os.tmpdir(), ''), 'git olmayan klasör')
}

fs.rmSync(repo, { recursive: true, force: true })
console.log('git.check: tamam')
