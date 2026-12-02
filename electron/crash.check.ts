import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { appendCrash, crashEntry, redact } from './crash.ts';

const ctx = { version: '0.1.0', electron: '43.0.0', node: '24.13.1', os: 'win32 10.0.26300', provider: 'ollama', model: 'qwen3:27b' };

test('crashEntry has time, versions, provider/model, message and stack', () => {
  const e = crashEntry('main', 'boom', 'Error: boom\n    at x (a.ts:1:1)', ctx, new Date('2026-12-02T10:00:00Z'));
  assert.match(e, /^=== 2026-12-02T10:00:00\.000Z main$/m);
  assert.match(e, /Sagent 0\.1\.0 · Electron 43\.0\.0 · Node 24\.13\.1 · win32 10\.0\.26300 · ollama\/qwen3:27b/);
  assert.match(e, /^boom$/m);
  assert.match(e, /at x \(a\.ts:1:1\)/);
});

test('redact masks keys and tokens', () => {
  const s = redact('Authorization: Bearer abc.def-123 key sk-ant-REALKEY1234567890 ghp_ABCDEFGHIJKLMNOPQRST url?api_key=SECRET123&x=1');
  for (const secret of ['abc.def-123', 'sk-ant-REALKEY1234567890', 'ghp_ABCDEFGHIJKLMNOPQRST', 'SECRET123']) assert.ok(!s.includes(secret), secret);
  assert.ok(s.includes('url?api_key='));
});

test('crashEntry redacts message and stack', () => {
  const e = crashEntry('main', 'HTTP 401 sk-ant-REALKEY1234567890', 'at f (token=abcdef123)', ctx);
  assert.ok(!e.includes('REALKEY'));
  assert.ok(!e.includes('abcdef123'));
});

test('appendCrash creates the folder, writes once per entry, never throws', () => {
  const dir = path.join(mkdtempSync(path.join(tmpdir(), 'crash-')), 'yok', 'crashes');
  const seen = new Set<string>();
  appendCrash(dir, 'X', seen);
  appendCrash(dir, 'X', seen);
  appendCrash(dir, 'Y', seen);
  const [f] = readdirSync(dir);
  const text = readFileSync(path.join(dir, f), 'utf8');
  assert.equal(text.match(/X/g)?.length, 1);
  assert.match(text, /Y/);
  assert.doesNotThrow(() => appendCrash('\0geçersiz', 'Z', seen));
});
