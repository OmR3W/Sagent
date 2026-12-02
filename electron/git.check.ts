// node electron/git.check.ts: geçici bir depoda worktree aç → değiştir → projeye squash-merge → sil.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addWorktree, git, mergeWorktree, removeWorktree, reviewDiff, worktreeStat, type ReviewDiff } from './git.ts';
import { blameLine, countLines, hunkPatch, lineNumbers, parseDiff } from '../src/hunks.ts';
import { parseConflicts, resolution } from '../src/conflicts.ts';

const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'sagent-wt-'));
const g = async (args: string[], cwd = repo) => {
  const r = await git(cwd, args);
  assert.ok(r.ok, `git ${args.join(' ')}: ${r.err}`);
  return r.out;
};
await g(['init', '-q', '-b', 'main']);
await g(['config', 'user.email', 't@t']);
await g(['config', 'user.name', 't']);
await g(['config', 'core.autocrlf', 'false']);
fs.writeFileSync(path.join(repo, 'a.txt'), 'bir\n');
await g(['add', '.']);
await g(['commit', '-qm', 'ilk']);

const wt = await addWorktree(repo, 'abc/../x!');
assert.ok(!('error' in wt), JSON.stringify(wt));
assert.equal(wt.branch, 'sagent/abcx');
assert.equal(fs.readFileSync(path.join(wt.path, 'a.txt'), 'utf8'), 'bir\n');
assert.equal(await g(['status', '--porcelain']), '', 'worktree projenin git durumunda görünmemeli');

fs.writeFileSync(path.join(wt.path, 'a.txt'), 'iki\n');
fs.writeFileSync(path.join(wt.path, 'yeni.txt'), 'y\n');
const m = await mergeWorktree(wt, 'ajan işi');
assert.ok('ok' in m, JSON.stringify(m));
assert.equal(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8'), 'iki\n');
assert.deepEqual((await g(['diff', '--cached', '--name-only'])).trim().split('\n').sort(), ['a.txt', 'yeni.txt']);

// Best-of-N: worktree'de commit'lenmiş + commit'lenmemiş + yeni dosya hepsi sayılır; bizim olmayan dal boş.
{
  const b = await addWorktree(repo, 'bon');
  assert.ok(!('error' in b));
  fs.writeFileSync(path.join(b.path, 'c1.txt'), 'c\n');
  await g(['add', '.'], b.path);
  await g(['commit', '-qm', 'ajan commit'], b.path);
  fs.writeFileSync(path.join(b.path, 'a.txt'), 'dört\n');
  fs.writeFileSync(path.join(b.path, 'yeni ad.txt'), 'y\n');
  const st = await worktreeStat(b);
  assert.ok(['a.txt', 'c1.txt', 'yeni ad.txt'].every(f => st.includes(f)) && /3 files changed/.test(st), st);
  assert.equal(await worktreeStat({ ...b, branch: 'main' }), '');
  assert.ok('ok' in (await removeWorktree(b)));
}

assert.ok('error' in (await removeWorktree({ ...wt, branch: 'main' })), 'başka dal silinmemeli');
assert.ok('ok' in (await removeWorktree(wt)));
assert.ok(!fs.existsSync(wt.path));
assert.equal((await g(['branch', '--list', 'sagent/*'])).trim(), '');
assert.ok('error' in (await addWorktree(os.tmpdir(), 'x')), 'git olmayan klasör');

// /review: temiz ağaçta son commit; değişiklik + izlenmeyen dosya; dal aralığı ve odak metni; git olmayan klasör.
{
  await g(['commit', '-qm', 'birleşti']);
  const names = (r: ReviewDiff | { error: string }) =>
    'error' in r
      ? r.error
      : r.files
          .map(f => f.path)
          .sort()
          .join(',');
  const last = await reviewDiff(repo, '');
  assert.ok(!('error' in last) && last.target.startsWith('last commit') && names(last) === 'a.txt,yeni.txt', JSON.stringify(last));
  fs.writeFileSync(path.join(repo, 'a.txt'), 'üç\n');
  fs.writeFileSync(path.join(repo, 'boşluklu ad.txt'), 'x\n');
  const wip = await reviewDiff(repo, 'güvenliğe bak');
  assert.ok(!('error' in wip), JSON.stringify(wip));
  assert.equal(names(wip), 'a.txt,boşluklu ad.txt', 'değişen + izlenmeyen (Türkçe/boşluklu ad bozulmadan)');
  assert.equal(wip.focus, 'güvenliğe bak');
  assert.ok(wip.files.find(f => f.path === 'a.txt')!.patch.includes('+üç') && wip.stat.includes('untracked new files: boşluklu ad.txt'));
  await g(['checkout', '-qb', 'ozellik']);
  await g(['add', '.']);
  await g(['commit', '-qm', 'özellik']);
  const br = await reviewDiff(repo, 'main hata yönetimi');
  assert.ok(!('error' in br) && br.target.includes('main...HEAD') && br.focus === 'hata yönetimi' && names(br) === 'a.txt,boşluklu ad.txt', JSON.stringify(br));
  assert.equal(names(await reviewDiff(repo, 'HEAD..HEAD')), 'HEAD..HEAD aralığında değişiklik yok.');
  assert.ok('error' in (await reviewDiff(os.tmpdir(), '')), 'git olmayan klasör');
}

// Değişiklikler paneli: iki ayrı parçadan biri kabul (stage), öbürü geri al; CRLF dosya bozulmamalı.
{
  const lines = Array.from({ length: 30 }, (_, i) => `satır ${i + 1}`);
  fs.writeFileSync(path.join(repo, 'h.txt'), lines.join('\r\n') + '\r\n');
  await g(['add', 'h.txt']);
  await g(['commit', '-qm', 'h']);
  const edited = [...lines];
  edited[1] = 'İKİ';
  edited.splice(25, 1, 'yirmi altı', 'ek');
  fs.writeFileSync(path.join(repo, 'h.txt'), edited.join('\r\n') + '\r\n');
  const [f] = parseDiff(await g(['-c', 'core.quotepath=off', 'diff', '--no-color', '--no-ext-diff', '--', 'h.txt']));
  assert.equal(f.path, 'h.txt');
  assert.equal(f.hunks.length, 2, 'uzak iki değişiklik iki parça');
  assert.deepEqual(countLines(f.hunks), { add: 3, del: 2 });
  const nums = lineNumbers(f.hunks[0]),
    at = f.hunks[0].lines.findIndex(l => l.startsWith('+'));
  assert.equal(nums[at], 2, 'eklenen satırın yeni dosyadaki numarası');
  assert.ok((await git(repo, ['apply', '--cached', '--whitespace=nowarn', '-'], hunkPatch(f, f.hunks[0]))).ok, 'ilk parça hazırlanmalı');
  assert.ok((await git(repo, ['apply', '-R', '--whitespace=nowarn', '-'], hunkPatch(f, f.hunks[1]))).ok, 'ikinci parça geri alınmalı');
  assert.equal((await g(['show', ':h.txt'])).split('\r\n')[1], 'İKİ', 'indekste ilk parça');
  assert.equal(
    fs.readFileSync(path.join(repo, 'h.txt'), 'utf8'),
    [...lines.slice(0, 1), 'İKİ', ...lines.slice(2)].join('\r\n') + '\r\n',
    'diskte ikinci parça geri alındı',
  );
  assert.equal(await g(['diff', '--', 'h.txt']), '', 'hazırlanmamış değişiklik kalmadı');
}

// Merge conflict: git'in gerçek çıktısı (varsayılan ve diff3) ayrıştırılır, üç seçenek doğru satırları verir.
for (const style of ['merge', 'diff3']) {
  await g(['checkout', '-qb', `k-${style}`]);
  fs.writeFileSync(path.join(repo, 'k.txt'), 'üst\nortak\nalt\n');
  await g(['add', '.']);
  await g(['commit', '-qm', 'k']);
  await g(['checkout', '-qb', `k2-${style}`]);
  fs.writeFileSync(path.join(repo, 'k.txt'), 'üst\ngelen\nalt\n');
  await g(['commit', '-qam', 'gelen']);
  await g(['checkout', '-q', `k-${style}`]);
  fs.writeFileSync(path.join(repo, 'k.txt'), 'üst\nbizim 1\nbizim 2\nalt\n');
  await g(['commit', '-qam', 'bizim']);
  assert.equal((await git(repo, ['-c', `merge.conflictStyle=${style}`, 'merge', '-q', `k2-${style}`])).ok, false, 'çakışma beklenir');
  const lines = fs.readFileSync(path.join(repo, 'k.txt'), 'utf8').split('\n');
  const cs = parseConflicts(lines);
  assert.equal(cs.length, 1, style);
  assert.equal(cs[0].base >= 0, style === 'diff3');
  assert.deepEqual(resolution(lines, cs[0], 'ours'), ['bizim 1', 'bizim 2'], style);
  assert.deepEqual(resolution(lines, cs[0], 'theirs'), ['gelen'], style);
  assert.deepEqual(resolution(lines, cs[0], 'both'), ['bizim 1', 'bizim 2', 'gelen'], style);
  await g(['merge', '--abort']);
}
assert.deepEqual(parseConflicts(['a', '=======', '>>>>>>> x', '<<<<<<< y', 'b']), [], 'yarım bloklar çakışma sayılmaz');

// Satır blame: commit'li satır yazar/özet verir; kaydedilmemiş metinde (--contents -) değişen satır commit edilmemiş.
{
  const blame = (line: number, text: string) =>
    git(repo, ['blame', '--porcelain', '-L', `${line},${line}`, '--contents', '-', '--', 'k.txt'], text).then(r => blameLine(r.out));
  const b = await blame(2, 'üst\nbizim 1\nbizim 2\nalt\n');
  assert.ok(b && b.author === 't' && b.summary === 'bizim' && Math.abs(b.time - Date.now()) < 600_000, JSON.stringify(b));
  assert.equal(await blame(2, 'üst\ndeğişti\nbizim 2\nalt\n'), null);
  assert.equal((await blame(3, 'üst\ndeğişti\nbizim 2\nalt\n'))?.summary, 'bizim', "değişmeyen satır yine commit'e bağlı");
}

fs.rmSync(repo, { recursive: true, force: true });
console.log('git.check: tamam');
