// node electron/tests.check.ts: boşluklu/Türkçe adlı klasörde node:test ve pytest projeleri; keşif, tümünü / dosyayı /
// grubu / tek testi çalıştırma, sonuç eşleme, vitest projesinin tanınması.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { listProjectFiles } from './agent/tools.ts';
import { discoverTests, parseTests, runTests } from './tests.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sagent test ö-'));
const w = (f: string, s: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
  fs.writeFileSync(path.join(dir, f), s);
};
w(
  'math.test.js',
  [
    "const { test, describe, it } = require('node:test')",
    "const assert = require('node:assert')",
    "describe('matematik', () => {",
    "  it('toplar', () => { assert.strictEqual(1 + 1, 2) })",
    "  it('çarpar', () => { assert.strictEqual(2 * 2, 5) })",
    "  describe('iç içe', () => {",
    "    it('derin', () => {})",
    '  })',
    '})',
    "test('üst düzey', () => {})",
    "test.skip('atlanan', () => {})",
  ].join('\n'),
);
w('lib/util.spec.ts', "import { test } from 'node:test'\nconst n: number = 1\ntest('ts testi', () => { if (n !== 1) throw new Error('x') })\n");
w('src/main.js', "test('bu test dosyası değil', () => {})\n");
w(
  'tests/test_hesap.py',
  [
    'import pytest, unittest',
    'def test_bir():',
    '    assert 1 == 1',
    'class TestGrup:',
    '    def test_iki(self):',
    '        assert 1 == 2',
    '    @pytest.mark.parametrize("x", [1, 2])',
    '    def test_par(self, x):',
    '        assert x == 1',
    'class Yardimci:',
    '    def test_sayilmaz(self):',
    '        pass',
    'class Eski(unittest.TestCase):',
    '    def test_eski(self):',
    '        self.assertTrue(True)',
    '@pytest.mark.skip',
    'def test_atla():',
    '    pass',
  ].join('\n'),
);
w('web/package.json', JSON.stringify({ devDependencies: { vitest: '^3.0.0' } }));
w('web/a.test.ts', "import { it } from 'vitest'\nit('vitest testi', () => {})\n");

// --- keşif ---
const files = await discoverTests(dir, await listProjectFiles(dir));
const by = (rel: string) => files.find(f => f.rel === rel)!;
assert.deepEqual(files.map(f => `${f.rel}:${f.runner}`).sort(), [
  'lib/util.spec.ts:node',
  'math.test.js:node',
  'tests/test_hesap.py:pytest',
  'web/a.test.ts:vitest',
]);
const names = (xs: { name: string; children?: unknown[] }[]): unknown => xs.map(x => (x.children ? [x.name, names(x.children as never)] : x.name));
assert.deepEqual(names(by('math.test.js').items), [['matematik', ['toplar', 'çarpar', ['iç içe', ['derin']]]], 'üst düzey', 'atlanan']);
assert.equal(by('math.test.js').items[0].children![1].line, 5);
assert.equal(by('web/a.test.ts').cwd, path.join(dir, 'web'));
assert.deepEqual(names(by('tests/test_hesap.py').items), ['test_bir', ['TestGrup', ['test_iki', 'test_par']], ['Eski', ['test_eski']], 'test_atla']);
assert.deepEqual(parseTests("describe('boş', () => {})\nit(`dinamik ${x}`, () => {})\n", false), []);

// --- node:test ---
const js = [path.join(dir, 'math.test.js'), path.join(dir, 'lib/util.spec.ts')];
let r = await runTests({ root: dir, runner: 'node', files: js });
const st = (file: string, ...p: string[]) => r.results.find(x => x.file === file && x.path.join('/') === p.join('/'))?.status;
assert.equal(r.error, undefined, r.output);
assert.equal(st(js[0], 'matematik', 'toplar'), 'pass');
assert.equal(st(js[0], 'matematik', 'çarpar'), 'fail');
assert.match(r.results.find(x => x.path.at(-1) === 'çarpar')!.message!, /4 !== 5/);
assert.match(r.results.find(x => x.path.at(-1) === 'çarpar')!.message!, /\n {4}math\.test\.js:5:\d+$/);
assert.doesNotMatch(r.results.find(x => x.path.at(-1) === 'çarpar')!.message!, /node:internal|ERR_TEST_FAILURE/);
assert.equal(st(js[0], 'matematik', 'iç içe', 'derin'), 'pass');
assert.equal(st(js[0], 'üst düzey'), 'pass');
assert.equal(st(js[0], 'atlanan'), 'skip');
assert.equal(st(js[1], 'ts testi'), 'pass');
assert.match(r.output, /toplar/);
r = await runTests({ root: dir, runner: 'node', files: [js[0]], scope: ['matematik', 'iç içe'] });
assert.deepEqual(
  r.results.map(x => x.path.join('/')),
  ['matematik/iç içe/derin'],
);
r = await runTests({ root: dir, runner: 'node', files: [js[0]], scope: ['matematik', 'çarpar'] });
assert.deepEqual(
  r.results.map(x => `${x.path.at(-1)}:${x.status}`),
  ['çarpar:fail'],
);

// --- pytest ---
const hasPytest = spawnSync('python', ['-m', 'pytest', '--version']).status === 0;
if (hasPytest) {
  const py = path.join(dir, 'tests', 'test_hesap.py');
  r = await runTests({ root: dir, runner: 'pytest', files: [py] });
  assert.equal(r.error, undefined, r.output);
  assert.deepEqual(r.results.map(x => `${x.path.join('/')}:${x.status}`).sort(), [
    'Eski/test_eski:pass',
    'TestGrup/test_iki:fail',
    'TestGrup/test_par:fail',
    'test_atla:skip',
    'test_bir:pass',
  ]);
  assert.match(r.results.find(x => x.path.at(-1) === 'test_iki')!.message!, /^assert 1 == 2\n\n[^]*test_hesap\.py:6/);
  r = await runTests({ root: dir, runner: 'pytest', files: [py], scope: ['TestGrup', 'test_par'] });
  assert.deepEqual(
    r.results.map(x => `${x.path.join('/')}:${x.status}`),
    ['TestGrup/test_par:fail'],
  );
  r = await runTests({ root: dir, runner: 'pytest', files: [py], scope: ['yok_boyle'] });
  assert.ok(r.error && !r.results.length, r.error);
} else console.log('pytest yok: pytest kısmı atlandı');

fs.rmSync(dir, { recursive: true, force: true });
console.log('tests.check: tamam');
