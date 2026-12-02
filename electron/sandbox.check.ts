// node electron/sandbox.check.ts — Windows kum havuzu: içeri yazar, dışarı yazamaz, okur, çıkış kodu/TEMP/öldürme çalışır.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCommand } from './agent/tools.ts';

if (process.platform !== 'win32') {
  console.log('sandbox.check: yalnız Windows, atlandı');
  process.exit(0);
}

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-check-'));
const proj = path.join(base, 'proj'),
  lib = path.join(base, 'lib'),
  out = path.join(base, 'disari');
for (const d of [proj, lib, out]) fs.mkdirSync(d);
fs.writeFileSync(path.join(out, 'gizli.txt'), 'GIZLI');
const sb = [proj, lib];
const run = (cmd: string, timeout = 60) => runCommand(cmd, proj, 'powershell', timeout, undefined, undefined, sb);

try {
  let r = await run(`Set-Content a.txt 'içeri'; Get-Content a.txt`);
  assert.equal(r.code, 0, r.output);
  assert.match(r.output, /içeri/);

  r = await run(`Set-Content '${path.join(lib, 'b.txt')}' 'ek'`);
  assert.equal(r.code, 0, r.output);
  assert.equal(fs.readFileSync(path.join(lib, 'b.txt'), 'utf8').trim(), 'ek');

  r = await run(`Set-Content '${path.join(out, 'c.txt')}' 'x' -ErrorAction Stop`);
  assert.notEqual(r.code, 0);
  assert.match(r.output, /denied|reddedildi/i);
  assert.equal(fs.existsSync(path.join(out, 'c.txt')), false);

  r = await run(`Get-Content '${path.join(out, 'gizli.txt')}'`);
  assert.match(r.output, /GIZLI/); // okuma serbest

  r = await run('exit 7');
  assert.equal(r.code, 7);

  r = await run('$f = [IO.Path]::GetTempFileName(); Remove-Item $f; $f');
  assert.equal(r.code, 0, r.output);
  assert.match(r.output, /sagent-sandbox-tmp/);

  r = await run('git init -q; Set-Content g.txt 1; git add g.txt; git status --short');
  assert.equal(r.code, 0, r.output);
  assert.match(r.output, /A\s+g\.txt/);

  // zaman aşımında komut ağacıyla ölür: geç yazacağı dosya hiç oluşmaz
  r = await run(`Start-Sleep 4; Set-Content '${path.join(proj, 'gec.txt')}' x`, 1);
  assert.equal(r.timedOut, true);
  await new Promise(res => setTimeout(res, 5000));
  assert.equal(fs.existsSync(path.join(proj, 'gec.txt')), false);

  console.log('sandbox.check: tamam');
} finally {
  fs.rmSync(base, { recursive: true, force: true });
}
