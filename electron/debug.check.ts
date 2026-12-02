// node electron/debug.check.ts: boşluklu/Türkçe adlı klasörde bir .ts programı kesme noktasıyla çalıştır → değişkenler,
// değerlendirme, dışarı adım, devam → bitiş; sonra --inspect ile çalışan sürece bağlan.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DebugEvent } from '../src/types.ts';
import { debugCommand, debugConfigs, debugEvaluate, debugStart, debugStop, debugVariables, setDebugListener, urlRegex } from './debug.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sagent dbg ö-'));
const file = path.join(dir, 'prog.ts');
fs.writeFileSync(
  file,
  [
    'const xs: number[] = [1, 2, 3]',
    'function sum(a: number[]): number {',
    '  let t = 0',
    '  for (const x of a) t += x',
    '  return t',
    '}',
    "const obj = { name: 'sagent', xs }",
    "console.log('toplam', sum(obj.xs))",
  ].join('\n'),
);
fs.mkdirSync(path.join(dir, '.vscode'));
fs.writeFileSync(
  path.join(dir, '.vscode', 'launch.json'),
  `{
  // yorum
  "configurations": [
    { "type": "node", "request": "launch", "name": "Prog", "program": "\${workspaceFolder}/prog.ts", /* satır içi */ },
    { "type": "python", "request": "launch", "name": "Py" },
  ],
}`,
);

const re = new RegExp(urlRegex(file));
assert.ok(re.test(pathToFileURL(file).href) && re.test(file), re.source);
if (process.platform === 'win32') assert.ok(re.test(file.toUpperCase().replace('Ö', 'ö')) && !re.test(`${file}x`));
// pathToFileURL '~' gibi karakterleri de kodlar (RUNNER~1 → RUNNER%7E1); kısa (8.3) yollarda kesme noktası eşleşmeli.
const tilde = path.join(dir, 'RUNNER~1', 'p.ts');
assert.ok(new RegExp(urlRegex(tilde)).test(pathToFileURL(tilde).href), pathToFileURL(tilde).href);

const { configs, error } = debugConfigs(dir);
assert.equal(error, undefined);
assert.deepEqual(
  configs.map(c => c.name),
  ['Prog', 'Py', 'Geçerli dosya'],
);
assert.match(((await debugStart(dir, configs[2], {}, path.join(dir, 'a.txt'))) as { error: string }).error, /hata ayıklayıcı yok/);

const events: DebugEvent[] = [];
const all: DebugEvent[] = [];
setDebugListener(ev => {
  events.push(ev);
  all.push(ev);
});
const next = async <T extends DebugEvent['type']>(type: T) => {
  for (let t = 0; t < 200; t++) {
    const i = events.findIndex(e => e.type === type);
    if (i >= 0) return events.splice(0, i + 1).pop() as Extract<DebugEvent, { type: T }>;
    await new Promise(r => setTimeout(r, 50));
  }
  throw new Error(`${type} gelmedi: ${JSON.stringify(events)}`);
};

assert.deepEqual(await debugStart(dir, configs[0], { [file]: [5] }), { ok: true });
let p = await next('paused');
assert.equal(p.frames[0].name, 'sum');
assert.equal(p.frames[0].line, 5);
assert.equal(p.frames[0].file?.toLowerCase(), file.toLowerCase());
const local = Object.fromEntries((await debugVariables(p.frames[0].scopes[0].ref!)).map(v => [v.name, v.value]));
assert.equal(local.t, '6');
assert.equal(local.a, '[1, 2, 3]');
assert.deepEqual(await debugEvaluate('t * 2', '0'), { name: 't * 2', value: '12', ref: undefined });
assert.match(((await debugEvaluate('yok.x', '0')) as { error: string }).error, /yok is not defined/);
const o = await debugEvaluate('obj', '1');
assert.ok('ref' in o && o.ref && o.value.includes('name: "sagent"'), JSON.stringify(o));
assert.deepEqual(
  (await debugVariables(o.ref!)).map(v => v.name),
  ['name', 'xs'],
);

await debugCommand('stepOut');
p = await next('paused');
assert.equal(p.frames[0].line, 8);
await debugCommand('continue');
const out = await next('terminated');
assert.equal(out.code, 0);
assert.ok(events.length === 0 || events.every(e => e.type !== 'paused'));

// Bağlan: --inspect ile çalışan süreç; oturum bitince süreç yaşamaya devam eder.
const child = spawn(process.execPath, ['--inspect=127.0.0.1:0', '-e', "setInterval(() => console.log('tik'), 100)"]);
const port = await new Promise<number>(res =>
  child.stderr.on('data', d => {
    const m = /:(\d+)\//.exec(String(d));
    if (m) res(Number(m[1]));
  }),
);
assert.deepEqual(await debugStart(dir, { name: 'a', request: 'attach', port }, {}), { ok: true });
for (let t = 0; t < 100 && !events.some(e => e.type === 'output' && e.text === 'tik\n'); t++) await new Promise(r => setTimeout(r, 50));
assert.ok(
  events.some(e => e.type === 'output' && e.category === 'console'),
  JSON.stringify(events),
);
debugStop();
await new Promise(r => setTimeout(r, 300));
assert.equal(child.exitCode, null, 'bağlanılan süreç öldürülmemeli');
child.kill();

// DAP: sahte adaptör (stdio) — debugpy gibi launch yanıtını configurationDone'dan sonra verir.
const mock = path.join(dir, 'dap-mock.mjs');
fs.writeFileSync(
  mock,
  String.raw`
import path from 'node:path'
let buf = Buffer.alloc(0), seq = 0, launch, prog, bps = []
const send = m => { const b = JSON.stringify({ seq: ++seq, ...m }); process.stdout.write('Content-Length: ' + Buffer.byteLength(b) + '\r\n\r\n' + b) }
const ev = (event, body) => send({ type: 'event', event, body })
const reply = (m, body, error) => send({ type: 'response', request_seq: m.seq, command: m.command, success: !error, message: error && 'hata', body: error ? { error } : body })
process.stdin.on('data', d => {
  buf = Buffer.concat([buf, d])
  for (let h; (h = buf.indexOf('\r\n\r\n')) >= 0;) {
    const len = +/Content-Length: (\d+)/.exec(buf.subarray(0, h))[1]
    if (buf.length < h + 4 + len) break
    const m = JSON.parse(buf.subarray(h + 4, h + 4 + len)), a = m.arguments ?? {}
    buf = buf.subarray(h + 4 + len)
    if (m.command === 'initialize') { reply(m, { supportsConfigurationDoneRequest: true }); ev('initialized') }
    else if (m.command === 'launch') {
      prog = a.program; launch = m
      if (!path.isAbsolute(prog) || a.console !== 'internalConsole') reply(m, null, { format: 'kötü argüman' })
      else if (prog.includes('yok')) { reply(m, null, { format: "'{p}' bulunamadı", variables: { p: prog } }); ev('terminated') }
    }
    else if (m.command === 'setBreakpoints') { bps = a.breakpoints.map(b => b.line); reply(m, { breakpoints: bps.map(line => ({ verified: true, line })) }) }
    else if (m.command === 'configurationDone') { reply(m, {}); reply(launch, {}); ev('output', { category: 'stdout', output: 'merhaba\n' }); ev('stopped', { reason: 'breakpoint', threadId: 7 }) }
    else if (m.command === 'stackTrace') reply(m, { stackFrames: [
      { id: 1000, name: 'topla', line: bps[0], column: 1, source: { path: prog } },
      { id: 1001, name: '<module>', line: 9, column: 1, source: { path: prog } },
      { id: 1002, name: 'iç', line: 1, column: 1 }] })
    else if (m.command === 'scopes') reply(m, { scopes: [{ name: 'Locals', variablesReference: a.frameId === 1000 ? 10 : 20 }, { name: 'Globals', variablesReference: 30 }] })
    else if (m.command === 'variables') reply(m, { variables: a.variablesReference === 10
      ? [{ name: 't', value: '6', variablesReference: 0 }, { name: 'xs', value: '[1, 2, 3]', variablesReference: 11 }]
      : a.variablesReference === 11 ? [{ name: '0', value: '1', variablesReference: 0 }] : [] })
    else if (m.command === 'evaluate') a.expression === 't * 2' && a.frameId === 1000 ? reply(m, { result: '12', variablesReference: 0 }) : reply(m, null, { format: "name '{n}' is not defined", variables: { n: a.expression } })
    else if (m.command === 'next') { a.threadId === 7 ? reply(m, {}) : reply(m, null, { format: 'thread yok' }); ev('stopped', { reason: 'step', threadId: 7 }) }
    else if (m.command === 'continue') { reply(m, {}); ev('output', { category: 'telemetry', output: 'x' }); ev('output', { category: 'stderr', output: 'uyarı\n' }); ev('exited', { exitCode: 3 }); ev('terminated') }
    else if (m.command === 'disconnect') { reply(m, {}); process.exit(0) }
    else reply(m, null, { format: 'bilinmiyor: ' + m.command })
  }
})
`,
);
const py = path.join(dir, 'prog.py');
const fake = {
  name: 'Sahte',
  type: 'python',
  request: 'launch' as const,
  program: '${workspaceFolder}/prog.py',
  debugAdapterPath: process.execPath,
  debugAdapterArgs: [mock],
};
events.length = all.length = 0;
assert.match(
  ((await debugStart(dir, { ...fake, type: 'go', debugAdapterPath: 'yok-boyle-dlv' }, {})) as { error: string }).error,
  /yok-boyle-dlv bulunamadı.*go install/,
);
assert.match(
  ((await debugStart(dir, { ...fake, debugAdapterArgs: ['-e', "console.error('No module named debugpy'); process.exit(1)"] }, {})) as { error: string }).error,
  /No module named debugpy\n.*pip install debugpy/,
);
assert.match(((await debugStart(dir, { ...fake, program: 'yok.py' }, {})) as { error: string }).error, /yok\.py' bulunamadı/);
assert.ok(!all.some(e => e.type === 'terminated'), 'başlamayan oturum bitti demez');
assert.deepEqual(await debugStart(dir, fake, { [py]: [3] }), { ok: true });
p = await next('paused');
assert.equal(p.reason, 'kesme noktası');
assert.deepEqual(
  p.frames.map(f => [f.name, f.line, f.file]),
  [
    ['topla', 3, py],
    ['<module>', 9, py],
    ['iç', 1, null],
  ],
);
assert.deepEqual(
  p.frames[0].scopes.map(s => s.name),
  ['Locals', 'Globals'],
);
assert.ok(all.some(e => e.type === 'output' && e.text === 'merhaba\n' && e.category === 'stdout'));
const vars = await debugVariables(p.frames[0].scopes[0].ref!);
assert.deepEqual(vars, [
  { name: 't', value: '6', ref: undefined },
  { name: 'xs', value: '[1, 2, 3]', ref: '11' },
]);
assert.deepEqual(await debugVariables('11'), [{ name: '0', value: '1', ref: undefined }]);
assert.deepEqual(await debugEvaluate('t * 2', p.frames[0].id), { name: 't * 2', value: '12', ref: undefined });
assert.deepEqual(await debugEvaluate('yok', p.frames[0].id), { error: "name 'yok' is not defined" });
await debugCommand('stepOver');
assert.equal((await next('paused')).reason, 'adım');
await debugCommand('continue');
assert.equal((await next('terminated')).code, 3);
assert.ok(all.some(e => e.type === 'output' && e.text === 'uyarı\n' && e.category === 'stderr') && !all.some(e => e.type === 'output' && e.text === 'x'));
try {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
} catch {
  /* Windows: geçici klasör seyrek olarak kilitli kalıyor (EPERM, ~1/10); doğrulamalar bitti */
}
console.log('debug.check: tamam');
