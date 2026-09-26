// node electron/debug.check.ts: boşluklu/Türkçe adlı klasörde bir .ts programı kesme noktasıyla çalıştır → değişkenler,
// değerlendirme, dışarı adım, devam → bitiş; sonra --inspect ile çalışan sürece bağlan.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { DebugEvent } from '../src/types.ts'
import { debugCommand, debugConfigs, debugEvaluate, debugStart, debugStop, debugVariables, setDebugListener, urlRegex } from './debug.ts'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sagent dbg ö-'))
const file = path.join(dir, 'prog.ts')
fs.writeFileSync(file, [
  'const xs: number[] = [1, 2, 3]',
  'function sum(a: number[]): number {',
  '  let t = 0',
  '  for (const x of a) t += x',
  '  return t',
  '}',
  "const obj = { name: 'sagent', xs }",
  "console.log('toplam', sum(obj.xs))",
].join('\n'))
fs.mkdirSync(path.join(dir, '.vscode'))
fs.writeFileSync(path.join(dir, '.vscode', 'launch.json'), `{
  // yorum
  "configurations": [
    { "type": "node", "request": "launch", "name": "Prog", "program": "\${workspaceFolder}/prog.ts", /* satır içi */ },
    { "type": "python", "request": "launch", "name": "Py" },
  ],
}`)

const re = new RegExp(urlRegex(file))
assert.ok(re.test(pathToFileURL(file).href) && re.test(file), re.source)
if (process.platform === 'win32') assert.ok(re.test(file.toUpperCase().replace('Ö', 'ö')) && !re.test(`${file}x`))

const { configs, error } = debugConfigs(dir)
assert.equal(error, undefined)
assert.deepEqual(configs.map(c => c.name), ['Prog', 'Geçerli dosya'])
assert.match((await debugStart(dir, configs[1], {}, path.join(dir, 'a.py')) as { error: string }).error, /çalıştırılamaz/)

const events: DebugEvent[] = []
setDebugListener(ev => events.push(ev))
const next = async <T extends DebugEvent['type']>(type: T) => {
  for (let t = 0; t < 200; t++) {
    const i = events.findIndex(e => e.type === type)
    if (i >= 0) return events.splice(0, i + 1).pop() as Extract<DebugEvent, { type: T }>
    await new Promise(r => setTimeout(r, 50))
  }
  throw new Error(`${type} gelmedi: ${JSON.stringify(events)}`)
}

assert.deepEqual(await debugStart(dir, configs[0], { [file]: [5] }), { ok: true })
let p = await next('paused')
assert.equal(p.frames[0].name, 'sum')
assert.equal(p.frames[0].line, 5)
assert.equal(p.frames[0].file?.toLowerCase(), file.toLowerCase())
const local = Object.fromEntries((await debugVariables(p.frames[0].scopes[0].ref!)).map(v => [v.name, v.value]))
assert.equal(local.t, '6')
assert.equal(local.a, '[1, 2, 3]')
assert.deepEqual(await debugEvaluate('t * 2', '0'), { name: 't * 2', value: '12', ref: undefined })
assert.match((await debugEvaluate('yok.x', '0') as { error: string }).error, /yok is not defined/)
const o = await debugEvaluate('obj', '1')
assert.ok('ref' in o && o.ref && o.value.includes("name: \"sagent\""), JSON.stringify(o))
assert.deepEqual((await debugVariables(o.ref!)).map(v => v.name), ['name', 'xs'])

await debugCommand('stepOut')
p = await next('paused')
assert.equal(p.frames[0].line, 8)
await debugCommand('continue')
const out = await next('terminated')
assert.equal(out.code, 0)
assert.ok(events.length === 0 || events.every(e => e.type !== 'paused'))

// Bağlan: --inspect ile çalışan süreç; oturum bitince süreç yaşamaya devam eder.
const child = spawn(process.execPath, ['--inspect=127.0.0.1:0', '-e', "setInterval(() => console.log('tik'), 100)"])
const port = await new Promise<number>(res => child.stderr.on('data', d => { const m = /:(\d+)\//.exec(String(d)); if (m) res(Number(m[1])) }))
assert.deepEqual(await debugStart(dir, { name: 'a', request: 'attach', port }, {}), { ok: true })
for (let t = 0; t < 100 && !events.some(e => e.type === 'output' && e.text === 'tik\n'); t++) await new Promise(r => setTimeout(r, 50))
assert.ok(events.some(e => e.type === 'output' && e.category === 'console'), JSON.stringify(events))
debugStop()
await new Promise(r => setTimeout(r, 300))
assert.equal(child.exitCode, null, 'bağlanılan süreç öldürülmemeli')
child.kill()
fs.rmSync(dir, { recursive: true, force: true })
console.log('debug.check: tamam')
