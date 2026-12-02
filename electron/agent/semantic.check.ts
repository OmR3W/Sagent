// node electron/agent/semantic.check.ts — anlamsal indeks: parçalama, artımlı güncelleme, arama ve codebase_search aracı
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chunkLines, refresh, search } from './semantic.ts';
import { newChat, runTool, toolDefs } from './tools.ts';

// Parçalar: 40 satır, 30'da bir başlar, son parça dosya sonunda biter
const text = Array.from({ length: 75 }, (_, i) => `l${i + 1}`).join('\n');
assert.deepEqual(
  chunkLines(text).map(c => [c.s, c.e]),
  [
    [1, 40],
    [31, 70],
    [61, 75],
  ],
);
assert.deepEqual(
  chunkLines('a\nb').map(c => [c.s, c.e]),
  [[1, 2]],
);
assert.deepEqual(chunkLines('\n\n'), []);

// Sahte embedding sunucusu: kelimeleri 64 boyuta karıştırır (aynı kelimeyi paylaşan metinler yakın düşer)
const inputs: string[] = [];
const srv = http.createServer((req, res) => {
  let body = '';
  req
    .on('data', c => (body += c))
    .on('end', () => {
      assert.equal(req.url, '/v1/embeddings');
      const { input } = JSON.parse(body) as { input: string[] };
      inputs.push(...input);
      const vec = (s: string) => {
        const v = new Array(64).fill(0);
        for (const w of s.toLowerCase().match(/[a-z]+/g) ?? []) v[[...w].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 64, 7)] += 1;
        return v;
      };
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ data: input.map((s, index) => ({ index, embedding: vec(s) })).reverse() })); // sıra index'le düzelmeli
    });
});
await new Promise<void>(ok => srv.listen(0, '127.0.0.1', ok));
const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sagent-sem-'));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sagent-semidx-'));
const cfg = { url, model: 'fake-embed', dir };
const write = (p: string, c: string | Buffer) => {
  fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
  fs.writeFileSync(path.join(root, p), c);
};
write('src/session.ts', 'export function persistSession(session) { database.save(session) }');
write('src/retry.ts', 'export async function retryRequest(fn) { for (let attempt = 0; attempt < 3; attempt++) try { return await fn() } catch {} }');
write('package-lock.json', '{"lockfileVersion": 3}');
write('img.bin', Buffer.from([1, 0, 2, 3]));
const files = ['src/session.ts', 'src/retry.ts', 'package-lock.json', 'img.bin'];
const sig = AbortSignal.timeout(10_000);

let progress: [number, number][] = [];
let idx = await refresh(cfg, root, files, (d, t) => progress.push([d, t]), sig);
assert.deepEqual(Object.keys(idx.files).sort(), ['src/retry.ts', 'src/session.ts'], 'kilit dosyası ve ikili dosya atlanır');
assert.deepEqual(progress.at(-1), [2, 2]);
assert.ok(inputs[0].startsWith('src/'), 'parça metni dosya yoluyla başlar');

let hits = await search(cfg, [{ root, idx }], 'retry request attempt', 2, sig);
assert.equal(hits[0].path, 'src/retry.ts');
assert.deepEqual([hits[0].start, hits[0].end], [1, 1]);
hits = await search(cfg, [{ root, idx }], 'persist session database', 1, sig);
assert.equal(hits[0].path, 'src/session.ts');

// Artımlı: değişmeyen dosya yeniden gönderilmez, değişen gönderilir, silinen düşer
inputs.length = 0;
await refresh(cfg, root, files, () => {}, sig);
assert.equal(inputs.length, 0, 'değişiklik yoksa sunucuya gidilmez');
write('src/retry.ts', 'export const backoff = 1 // exponential backoff for retries');
fs.rmSync(path.join(root, 'src/session.ts'));
idx = await refresh(
  cfg,
  root,
  files.filter(f => f !== 'src/session.ts'),
  () => {},
  sig,
);
assert.equal(inputs.length, 1);
assert.deepEqual(Object.keys(idx.files), ['src/retry.ts']);

// Diske yazıldı: vektörler base64 olarak
const saved = JSON.parse(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf-8'));
assert.equal(saved.model, 'fake-embed');
assert.equal(typeof saved.files['src/retry.ts'].chunks[0].v, 'string');

// nomic modelleri önek ister
inputs.length = 0;
await search({ ...cfg, model: 'nomic-embed-text' }, [], 'x', 1, sig);
assert.deepEqual(inputs, ['search_query: x']);

// codebase_search aracı: yapılandırılmamışsa hata, yapılandırılmışsa satır numaralı bölge
write('src/session.ts', 'export function persistSession(session) {\n  database.save(session)\n}');
const ctx = {
  chat: newChat(root),
  shell: 'bash' as const,
  timeoutSec: 10,
  signal: sig,
  resultCap: 10_000,
  setMode: () => {},
  permit: async () => ({ allow: true }),
};
const defs = [...toolDefs('bash', 'default', 10)];
let r = await runTool({ id: 's', name: 'codebase_search', args: { query: 'persist session' } }, ctx as any, defs);
assert.match(r.content, /not configured/);
const out: string[] = [];
r = await runTool(
  { id: 's', name: 'codebase_search', args: { query: 'persist session database', max_results: 1 } },
  { ...ctx, semantic: cfg, onOutput: (t: string) => out.push(t) } as any,
  defs,
);
assert.match(r.content, /^src\/session\.ts:1-3 \(score [\d.]+\)\n1\texport function persistSession/);
assert.ok(out.some(t => /İndeksleniyor/.test(t)));

srv.close();
fs.rmSync(root, { recursive: true, force: true });
fs.rmSync(dir, { recursive: true, force: true });
console.log('semantic.check: tamam');
