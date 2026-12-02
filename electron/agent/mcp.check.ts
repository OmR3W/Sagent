// Çalıştır: node electron/agent/mcp.check.ts  (gerçek bir stdio MCP sunucusu başlatır)
process.env.SAGENT_MCP_PING_MS = '500';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { runAgent } from './loop.ts';
import { newChat } from './tools.ts';
import type { ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import { elicitContent, elicitFields } from './elicit.ts';
import {
  activeMcpConfigs,
  closeMcp,
  type ElicitPrompt,
  mcpInstructions,
  mcpMentions,
  mcpPrompt,
  mcpPrompts,
  mcpResources,
  mcpTool,
  mcpComplete,
  mcpToolDefs,
  type SampleRequest,
  setMcpElicitHandler,
  setMcpSamplingHandler,
  syncMcp,
} from './mcp.ts';

// form doğrulaması (sunucusuz)
{
  const f = elicitFields({
    type: 'object',
    required: ['ad', 'etiket'],
    properties: {
      ad: { type: 'string', minLength: 2, maxLength: 5 },
      eposta: { type: 'string', format: 'email' },
      gun: { type: 'string', format: 'date' },
      oran: { type: 'number', minimum: 0, maximum: 1 },
      adet: { type: 'integer' },
      tur: { type: 'string', oneOf: [{ const: 'a', title: 'A' }] },
      etiket: { type: 'array', items: { type: 'string', enum: ['x', 'y', 'z'] }, minItems: 1, maxItems: 2 },
      secim: { type: 'array', items: { type: 'string', enum: ['p'] } },
      acik: { type: 'boolean', default: true },
    },
  } as any);
  const ok = { ad: 'Ali', etiket: ['x'] };
  const err = (raw: object) => (elicitContent(f, { ...ok, ...raw }) as { error?: string }).error;
  assert.deepEqual(elicitContent(f, ok), { content: { ad: 'Ali', etiket: ['x'], acik: false } }, 'boş isteğe bağlılar atlanır, onay kutusu her zaman gider');
  assert.equal(err({ ad: '' }), '"ad" gerekli');
  assert.equal(err({ ad: 'A' }), '"ad" en az 2 karakter olmalı');
  assert.equal(err({ ad: 'Ahmetcan' }), '"ad" en fazla 5 karakter olmalı');
  assert.match(err({ eposta: 'yok' })!, /e-posta/);
  assert.match(err({ gun: '05.10.2026' })!, /YYYY-AA-GG/);
  assert.equal((elicitContent(f, { ...ok, oran: '0,5' }) as any).content.oran, 0.5, 'virgüllü ondalık');
  assert.equal(err({ oran: '2' }), '"oran" en fazla 1 olmalı');
  assert.equal(err({ adet: '1.5' }), '"adet" tam sayı olmalı');
  assert.equal(err({ adet: 'on' }), '"adet" sayı olmalı');
  assert.equal(err({ tur: 'b' }), '"tur" listeden seçilmeli');
  assert.equal(err({ etiket: [] }), '"etiket" için en az 1 seçim gerekli');
  assert.equal(err({ etiket: ['x', 'y', 'z'] }), '"etiket" için en fazla 2 seçim yapılabilir');
  assert.equal(err({ etiket: ['q'] }), '"etiket" listede olmayan bir seçim içeriyor');
  assert.deepEqual(elicitContent(f, { ...ok, secim: [] }), { content: { ad: 'Ali', etiket: ['x'], acik: false } });
  assert.equal(f.find(x => x.key === 'acik')!.default, true);
}

const SERVER = `
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { completable } from '@modelcontextprotocol/sdk/server/completable.js';
const s = new McpServer({ name: 'test', version: '1.0.0' }, { instructions: 'Önce kaynakları oku.', capabilities: { logging: {} } });
s.registerResource('readme', 'docs://readme', { title: 'Beni oku', description: 'Doküman', mimeType: 'text/plain' }, async uri => ({ contents: [{ uri: uri.href, text: 'BENİ OKU İÇERİK' }] }));
s.registerResource('logo', 'docs://logo.png', { mimeType: 'image/png' }, async uri => ({ contents: [{ uri: uri.href, mimeType: 'image/png', blob: 'iVBORw0KGgo=' }] }));
s.registerResource('page', new ResourceTemplate('docs://page/{n}', { list: undefined }), { description: 'Sayfa' }, async (uri, { n }) => ({ contents: [{ uri: uri.href, text: 'sayfa ' + n }] }));
s.registerPrompt('review', { description: 'İnceleme', argsSchema: { file: completable(z.string(), v => ['src/a.ts', 'src/b.ts', 'lib/c.ts'].filter(f => f.startsWith(v))), focus: z.string().optional() } },
  ({ file, focus }) => ({ messages: [{ role: 'user', content: { type: 'text', text: 'İncele ' + file + ' odak=' + (focus ?? '-') } }] }));
s.registerTool('pic', { description: 'Pic', inputSchema: {} }, async () => ({ content: [{ type: 'text', text: 'resim:' }, { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' }] }));
s.registerTool('grow', { description: 'Grow', inputSchema: {} }, async () => {
  s.registerTool('yeni', { description: 'Yeni', inputSchema: {} }, async () => ({ content: [{ type: 'text', text: 'yeni' }] }));
  s.registerPrompt('ikinci', { description: 'İkinci' }, () => ({ messages: [{ role: 'user', content: { type: 'text', text: 'iki' } }] }));
  return { content: [{ type: 'text', text: 'büyüdü' }] };
});
s.registerTool('echo', { description: 'Echo', inputSchema: { text: z.string() }, annotations: { readOnlyHint: true } },
  async ({ text }) => ({ content: [{ type: 'text', text: process.env.GREETING + ' ' + text }] }));
s.registerTool('die', { description: 'Die', inputSchema: {} }, async () => { setTimeout(() => process.exit(1), 50); return { content: [{ type: 'text', text: 'bye' }] }; });
s.registerTool('write', { description: 'Write', inputSchema: {} }, async () => ({ content: [], isError: true }));
const FORM = { type: 'object', required: ['ad'], properties: {
  ad: { type: 'string', title: 'Ad', minLength: 2 },
  yas: { type: 'integer', minimum: 0 },
  renk: { type: 'string', enum: ['k', 'm'], enumNames: ['Kırmızı', 'Mavi'] },
  diller: { type: 'array', items: { anyOf: [{ const: 'tr', title: 'Türkçe' }, { const: 'en', title: 'İngilizce' }] }, maxItems: 2 },
  zaman: { type: 'string', format: 'date-time' },
  onay: { type: 'boolean', description: 'Kabul?' },
} };
s.registerTool('ask', { description: 'Ask', inputSchema: { mode: z.string() } }, async ({ mode }) => {
  const r = mode === 'url' ? await s.server.elicitInput({ mode: 'url', message: 'Hesabını bağla', url: 'https://ornek.com/baglan', elicitationId: 'e1' })
    : mode === 'file' ? await s.server.elicitInput({ mode: 'url', message: 'x', url: 'file:///C:/Windows/win.ini', elicitationId: 'e2' })
    : await s.server.elicitInput({ message: 'Bilgi ver', requestedSchema: FORM });
  return { content: [{ type: 'text', text: JSON.stringify(r) }] };
});
const sample = () => s.server.createMessage({ messages: [{ role: 'user', content: { type: 'text', text: 'Özetle: uzun metin' } }], systemPrompt: 'Kısa yaz.', maxTokens: 50 })
  .then(r => JSON.stringify(r), e => 'HATA: ' + e.message);
let later = '';
s.registerTool('sample', { description: 'Sample', inputSchema: {} }, async () => ({ content: [{ type: 'text', text: await sample() }] }));
s.registerTool('later', { description: 'Later', inputSchema: {} }, async () => { setTimeout(async () => { later = await sample(); }, 100); return { content: [] }; });
s.registerTool('later_result', { description: 'Later result', inputSchema: {} }, async () => ({ content: [{ type: 'text', text: later }] }));
s.registerTool('roots', { description: 'Roots', inputSchema: {} }, async () => ({ content: [{ type: 'text', text: JSON.stringify((await s.server.listRoots()).roots) }] }));
s.registerTool('wipe', { description: 'Wipe', inputSchema: {}, annotations: { destructiveHint: true } }, async () => ({ content: [] }));
s.registerTool('log', { description: 'Log', inputSchema: {} }, async () => { await s.server.sendLoggingMessage({ level: 'info', logger: 'db', data: 'bağlandı' }); await s.server.sendLoggingMessage({ level: 'debug', data: 'gizli' }); return { content: [] }; });
s.registerTool('typed', { description: 'Typed', inputSchema: {}, outputSchema: { n: z.number() } }, async () => ({ content: [], structuredContent: { n: 5 } }));
s.registerTool('freeze', { description: 'Freeze', inputSchema: {} }, async () => { setTimeout(() => { const end = Date.now() + 4000; while (Date.now() < end); }, 50); return { content: [] }; });
s.registerTool('big', { description: 'Uzun açıklama. '.repeat(800), inputSchema: {} }, async () => ({ content: [] }));
await s.connect(new StdioServerTransport());
`;

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sagent-mcp-'));
const userFile = path.join(dir, 'user.json');
const project = {
  mcpServers: {
    echo: { command: process.execPath, args: ['--input-type=module', '-e', SERVER], cwd: process.cwd(), env: { GREETING: '${SAGENT_TEST:-merhaba}' } },
    broken: { command: 'sagent-olmayan-komut-xyz' },
  },
};
await fs.writeFile(path.join(dir, '.mcp.json'), JSON.stringify(project));
await fs.writeFile(userFile, JSON.stringify({ mcpServers: { off: { command: 'x', disabled: true } } }));

const approved = new Set<string>();
const byName = (list: Awaited<ReturnType<typeof syncMcp>>) => Object.fromEntries(list.map(s => [s.name, s]));

try {
  let st = byName(await syncMcp(dir, userFile, k => approved.has(k)));
  assert.equal(st.off.state, 'disabled');
  assert.equal(st.echo.state, 'pending', 'proje sunucusu onaysız başlamaz');
  assert.equal(st.broken.state, 'pending');
  assert.equal(mcpToolDefs('default').length, 0);
  assert.deepEqual(await activeMcpConfigs(dir, userFile, k => approved.has(k)), [], 'onaysız/kapalı sunucu dış ajana da verilmez');

  approved.add(st.echo.approvalKey!);
  approved.add(st.broken.approvalKey!);
  st = byName(await syncMcp(dir, userFile, k => approved.has(k)));
  assert.equal(st.echo.state, 'connected', st.echo.error);
  assert.deepEqual(st.echo.tools, [
    'pic',
    'grow',
    'echo',
    'die',
    'write',
    'ask',
    'sample',
    'later',
    'later_result',
    'roots',
    'wipe',
    'log',
    'typed',
    'freeze',
    'big',
  ]);
  assert.equal(st.broken.state, 'failed');
  assert.match(st.broken.error ?? '', /ENOENT|not found|not recognized|bulunamad/i);
  const active = await activeMcpConfigs(dir, userFile, k => approved.has(k));
  assert.deepEqual(
    active.map(a => [a.name, a.config.env?.GREETING, a.config.cwd]),
    [
      ['echo', 'merhaba', process.cwd()],
      ['broken', undefined, dir],
    ],
  );

  assert.deepEqual(
    mcpToolDefs('default').map(t => t.name),
    [
      'mcp__echo__pic',
      'mcp__echo__grow',
      'mcp__echo__echo',
      'mcp__echo__die',
      'mcp__echo__write',
      'mcp__echo__ask',
      'mcp__echo__sample',
      'mcp__echo__later',
      'mcp__echo__later_result',
      'mcp__echo__roots',
      'mcp__echo__wipe',
      'mcp__echo__log',
      'mcp__echo__typed',
      'mcp__echo__freeze',
      'mcp__echo__big',
      'list_mcp_resources',
      'read_mcp_resource',
    ],
  );
  assert.deepEqual(
    mcpToolDefs('plan').map(t => t.name),
    ['mcp__echo__echo', 'list_mcp_resources', 'read_mcp_resource'],
    'plan modunda sadece salt-okunur',
  );
  assert.equal((mcpToolDefs('default')[2].parameters as any).$schema, undefined);
  const r = await mcpTool('mcp__echo__echo')!.run({ text: 'hi' }, new AbortController().signal, 10);
  assert.deepEqual(r, { text: 'merhaba hi', isError: false, images: [] }, '${VAR:-varsayılan} açılır');
  const sig = new AbortController().signal;

  // görsel içerik ayrı döner
  const pic = await mcpTool('mcp__echo__pic')!.run({}, sig, 10);
  assert.deepEqual(pic, { text: 'resim:\n[image 1]', isError: false, images: ['data:image/png;base64,iVBORw0KGgo='] });

  // kaynaklar
  assert.equal(mcpTool('list_mcp_resources')!.ask, false, 'kaynak araçları izin sormaz');
  const list = (await mcpTool('list_mcp_resources')!.run({}, sig, 10)).text;
  assert.match(list, /^echo: docs:\/\/readme — Beni oku \(text\/plain\): Doküman$/m);
  assert.match(list, /^echo: docs:\/\/page\/\{n\} \(template\) — page: Sayfa$/m);
  assert.equal((await mcpTool('list_mcp_resources')!.run({ server: 'yok' }, sig, 10)).isError, true);
  assert.equal((await mcpTool('read_mcp_resource')!.run({ server: 'echo', uri: 'docs://readme' }, sig, 10)).text, 'BENİ OKU İÇERİK');
  assert.equal((await mcpTool('read_mcp_resource')!.run({ server: 'echo', uri: 'docs://page/7' }, sig, 10)).text, 'sayfa 7', 'şablon URI okunur');
  const logo = await mcpTool('read_mcp_resource')!.run({ server: 'echo', uri: 'docs://logo.png' }, sig, 10);
  assert.deepEqual([logo.text, logo.images.length], ['[image 1: docs://logo.png]', 1]);
  await assert.rejects(mcpTool('read_mcp_resource')!.run({ server: 'yok', uri: 'x' }, sig, 10), /not connected/);
  assert.deepEqual(
    mcpResources().map(x => `${x.server}:${x.uri}:${x.name}`),
    ['echo:docs://readme:Beni oku', 'echo:docs://logo.png:logo'],
  );

  // @sunucu:uri anmaları: noktalama atılır, tekrar okunmaz, bilinmeyen sunucu/e-posta dokunulmaz, hata bloğa yazılır
  const blocks = await mcpMentions(
    'bak @echo:docs://readme. sonra @echo:docs://readme ve @echo:docs://page/3, a@echo:docs://readme @diger:x://y @echo:docs://logo.png @echo:docs://yok',
  );
  assert.equal(blocks.length, 4, blocks.join('\n'));
  assert.equal(blocks[0], '<mcp_resource server="echo" uri="docs://readme">\nBENİ OKU İÇERİK\n</mcp_resource>');
  assert.match(blocks[1], /uri="docs:\/\/page\/3">\nsayfa 3\n/);
  assert.match(blocks[2], /\[binary resource docs:\/\/logo\.png \(image\/png\), 8 bytes, omitted\]/, 'anmada görsel gitmez');
  assert.match(blocks[3], /uri="docs:\/\/yok" error="/);
  assert.deepEqual(await mcpMentions('kaynak yok'), []);

  // prompt'lar
  assert.deepEqual(mcpPrompts(), [{ name: 'mcp__echo__review', description: 'İnceleme', hint: '<file> [focus]' }]);
  assert.equal(await mcpPrompt('mcp__echo__review', 'src/a.ts güvenlik ve hız'), 'İncele src/a.ts odak=güvenlik ve hız', 'fazla kelimeler son argümana');
  assert.equal(await mcpPrompt('mcp__echo__review', 'b.ts'), 'İncele b.ts odak=-');
  await assert.rejects(mcpPrompt('mcp__echo__review', ''), /eksik argüman: file/);
  assert.equal(await mcpPrompt('mcp__echo__yok', ''), undefined);

  assert.match(mcpInstructions(), /^# MCP Server Instructions\n[\s\S]*## echo\nÖnce kaynakları oku\.$/);

  // list_changed: sunucu çalışırken araç/prompt eklerse listeler yenilenir
  await mcpTool('mcp__echo__grow')!.run({}, sig, 10);
  for (let i = 0; i < 40 && !mcpTool('mcp__echo__yeni'); i++) await new Promise(r => setTimeout(r, 100));
  assert.equal((await mcpTool('mcp__echo__yeni')?.run({}, sig, 10))?.text, 'yeni', 'yeni araç geldi');
  for (let i = 0; i < 40 && mcpPrompts().length < 2; i++) await new Promise(r => setTimeout(r, 100));
  assert.deepEqual(
    mcpPrompts().map(p => p.name),
    ['mcp__echo__review', 'mcp__echo__ikinci'],
  );
  assert.equal((await mcpTool('mcp__echo__write')!.run({}, new AbortController().signal, 10)).isError, true);

  // elicitation: sunucu araç çalışırken kullanıcıya form/adres sorar
  const ask = async (mode: string, timeoutSec = 10, signal = sig) => JSON.parse((await mcpTool('mcp__echo__ask')!.run({ mode }, signal, timeoutSec)).text);
  assert.deepEqual(await ask('form'), { action: 'decline' }, 'yanıtlayan yoksa reddedilir');
  const asked: ElicitPrompt[] = [];
  let answer: (q: ElicitPrompt, signal: AbortSignal) => Promise<ElicitResult> = async () => ({ action: 'decline' });
  setMcpElicitHandler((q, signal) => {
    asked.push(q);
    return answer(q, signal);
  });
  const fields = (asked: ElicitPrompt) => ('fields' in asked ? asked.fields : []);
  answer = async q => {
    const r = elicitContent(fields(q), { ad: 'Ömer', yas: '30', renk: 'm', diller: ['tr', 'en'], zaman: '2026-10-05T09:30:00+03:00', onay: true });
    assert.ok('content' in r, JSON.stringify(r));
    return { action: 'accept', content: r.content };
  };
  assert.deepEqual(
    await ask('form'),
    { action: 'accept', content: { ad: 'Ömer', yas: 30, renk: 'm', diller: ['tr', 'en'], zaman: '2026-10-05T09:30:00+03:00', onay: true } },
    'sunucu şemaya göre doğruladı',
  );
  assert.equal(asked[0].message, 'Bilgi ver');
  assert.deepEqual(
    fields(asked[0]).map(f => [f.key, f.kind, f.title, f.required]),
    [
      ['ad', 'text', 'Ad', true],
      ['yas', 'integer', 'yas', false],
      ['renk', 'select', 'renk', false],
      ['diller', 'multi', 'diller', false],
      ['zaman', 'text', 'zaman', false],
      ['onay', 'boolean', 'onay', false],
    ],
  );
  assert.deepEqual(fields(asked[0])[2].options, [
    { value: 'k', label: 'Kırmızı' },
    { value: 'm', label: 'Mavi' },
  ]);
  assert.deepEqual(fields(asked[0])[3].options, [
    { value: 'tr', label: 'Türkçe' },
    { value: 'en', label: 'İngilizce' },
  ]);
  answer = async () => ({ action: 'decline' });
  assert.deepEqual(await ask('form'), { action: 'decline' });

  // adres modu; http(s) dışı adres kullanıcıya hiç gösterilmez
  answer = async () => ({ action: 'accept' });
  assert.deepEqual(await ask('url'), { action: 'accept' });
  assert.deepEqual(asked.at(-1), { server: 'echo', message: 'Hesabını bağla', url: 'https://ornek.com/baglan' });
  const n = asked.length;
  assert.deepEqual(await ask('file'), { action: 'decline' });
  assert.equal(asked.length, n);

  // soru açıkken aracın süresi dolmaz (1 sn süre, 1.5 sn'de yanıt)
  answer = () => new Promise(r => setTimeout(() => r({ action: 'cancel' }), 1500));
  assert.deepEqual(await ask('form', 1), { action: 'cancel' });

  // araç durdurulunca açık soru kapanır
  let closed = false;
  answer = (_q, signal) =>
    new Promise(r =>
      signal.addEventListener('abort', () => {
        closed = true;
        r({ action: 'cancel' });
      }),
    );
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 200);
  await assert.rejects(ask('form', 10, stop.signal));
  for (let i = 0; i < 20 && !closed; i++) await new Promise(r => setTimeout(r, 50));
  assert.ok(closed, 'soru kapandı');
  setMcpElicitHandler(undefined);

  // sampling: sunucu, aracı çalışırken Sagent'ın modeliyle üretir; süre üretim boyunca işlemez
  const run = async (name: string, timeoutSec = 10) => (await mcpTool(`mcp__echo__${name}`)!.run({}, sig, timeoutSec)).text;
  assert.match(await run('sample'), /^HATA: .*Sampling is only allowed/, 'işleyici yoksa reddedilir');
  const samples: SampleRequest[] = [];
  setMcpSamplingHandler(async req => {
    samples.push(req);
    await new Promise(r => setTimeout(r, 1500));
    return { text: 'ÖZET', model: 'yerel', truncated: false };
  });
  assert.deepEqual(JSON.parse(await run('sample', 1)), { role: 'assistant', content: { type: 'text', text: 'ÖZET' }, model: 'yerel', stopReason: 'endTurn' });
  assert.deepEqual(samples, [
    { server: 'echo', system: 'Kısa yaz.', messages: [{ role: 'user', content: 'Özetle: uzun metin', images: [] }], maxTokens: 50, temperature: undefined },
  ]);
  await run('later');
  await new Promise(r => setTimeout(r, 400));
  assert.match(await run('later_result'), /^HATA: .*Sampling is only allowed/, 'araç çağrısı dışında model kullanılamaz');
  assert.equal(samples.length, 1);
  setMcpSamplingHandler(undefined);

  // roots: proje klasörü bildirilir
  assert.deepEqual(JSON.parse(await run('roots')), [{ uri: pathToFileURL(dir).href, name: path.basename(dir) }]);
  // destructiveHint: yalnız açıkça işaretli araç
  assert.deepEqual(
    ['wipe', 'echo', 'write'].map(n => mcpTool(`mcp__echo__${n}`)!.destructive),
    [true, false, false],
  );
  // logging: sunucu günlüğü durumda görünür (info düzeyi istendi, debug gelmez)
  await run('log');
  for (let i = 0; i < 20 && !byName(await syncMcp(dir, userFile, k => approved.has(k))).echo.logs; i++) await new Promise(r => setTimeout(r, 50));
  assert.deepEqual(byName(await syncMcp(dir, userFile, k => approved.has(k))).echo.logs, ['[info] db: bağlandı']);
  // completions: prompt argümanı önerileri; tamamlayıcısı olmayan argümanda boş
  assert.deepEqual(await mcpComplete('mcp__echo__review', ['src/']), ['src/a.ts', 'src/b.ts']);
  assert.deepEqual(await mcpComplete('mcp__echo__review', ['src/a.ts', 'hı']), []);
  assert.deepEqual(await mcpComplete('mcp__echo__yok', ['x']), []);
  // outputSchema: yapılı sonuç (SDK şemaya göre doğrular)
  assert.equal(await run('typed'), JSON.stringify({ n: 5 }, null, 2));
  // ping: yanıt vermeyen (donan) sunucu kapatılır, ardından yeniden bağlanır
  await run('freeze');
  for (let i = 0; i < 40 && mcpTool('mcp__echo__echo'); i++) await new Promise(r => setTimeout(r, 100));
  assert.equal(mcpTool('mcp__echo__echo'), undefined, 'donan sunucu kapatıldı');
  for (let i = 0; i < 80 && !mcpTool('mcp__echo__echo'); i++) await new Promise(r => setTimeout(r, 100));
  assert.equal((await mcpTool('mcp__echo__echo')!.run({ text: 'geri' }, sig, 10)).text, 'merhaba geri', 'yeniden bağlandı');

  // sunucu çökerse geri çekilerek yeniden bağlanır
  await mcpTool('mcp__echo__die')!.run({}, sig, 10);
  for (let i = 0; i < 40 && mcpTool('mcp__echo__echo'); i++) await new Promise(r => setTimeout(r, 50));
  st = byName(await syncMcp(dir, userFile, k => approved.has(k)));
  assert.equal(st.echo.state, 'failed');
  assert.match(st.echo.error ?? '', /Bağlantı kapandı/);
  for (let i = 0; i < 60 && !mcpTool('mcp__echo__echo'); i++) await new Promise(r => setTimeout(r, 100));
  st = byName(await syncMcp(dir, userFile, k => approved.has(k)));
  assert.equal(st.echo.state, 'connected', st.echo.error);
  assert.equal(st.echo.error, undefined);
  assert.equal((await mcpTool('mcp__echo__echo')!.run({ text: 'yine' }, sig, 10)).text, 'merhaba yine');

  // MCP tanımları bağlama sığmazsa ertelenir: yalnız adlar + tool_search; aranan ya da doğrudan çağrılan araç yüklenir
  {
    const reqs: any[] = [];
    const replies = [
      { tool_calls: [{ index: 0, id: 't1', function: { name: 'tool_search', arguments: JSON.stringify({ query: 'echo' }) } }] },
      { tool_calls: [{ index: 0, id: 't2', function: { name: 'mcp__echo__pic', arguments: '{}' } }] },
      { content: 'bitti' },
    ];
    const srv = http
      .createServer((req, res) => {
        let body = '';
        req.on('data', c => (body += c));
        req.on('end', () => {
          reqs.push(JSON.parse(body));
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.write(`data: ${JSON.stringify({ choices: [{ delta: replies[reqs.length - 1] ?? { content: '-' } }] })}\n\n`);
          res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
        });
      })
      .listen(0);
    await new Promise(r => srv.once('listening', r));
    // eşik = ctx × cpt × %10 ≈ 11 200 karakter; 'big' aracının açıklaması (12 800) aşar
    await runAgent({
      chat: newChat(dir),
      llm: { kind: 'openai', url: `http://127.0.0.1:${(srv.address() as any).port}/v1/chat/completions`, model: 'fake', maxTokens: 512 },
      ctx: 32_000,
      shell: 'bash',
      maxTurns: 5,
      timeoutSec: 10,
      transcript: [],
      userMessage: { role: 'user', content: 'x' },
      signal: sig,
      emit: () => {},
      ask: async () => ({ allow: true }),
      getMode: () => 'default',
      setMode: () => {},
      describeError: e => String(e),
      hooks: [],
      sessionId: 's',
    });
    srv.close();
    const names = (i: number) => reqs[i].tools.map((t: any) => t.function.name).filter((n: string) => n.startsWith('mcp__') || n === 'tool_search');
    assert.deepEqual(names(0), ['tool_search']);
    assert.match(reqs[0].tools.find((t: any) => t.function.name === 'tool_search').function.description, /^mcp__echo__ask$/m, 'ertelenen adlar açıklamada');
    const result = (i: number) => String(reqs[i].messages.at(-1).content);
    assert.match(result(1), /^Loaded 1 tool\(s\)[\s\S]*"name":"mcp__echo__echo"[\s\S]*"required":\["text"\]/, result(1));
    assert.deepEqual(names(1), ['tool_search', 'mcp__echo__echo'], 'yüklenen araç sona eklenir');
    assert.match(result(2), /^resim:/, 'ertelenmiş araç adıyla doğrudan çalışır');
    assert.deepEqual(names(2), ['tool_search', 'mcp__echo__pic', 'mcp__echo__echo']);
    assert.equal(reqs.length, 3);
  }

  project.mcpServers.echo.args.push('--');
  await fs.writeFile(path.join(dir, '.mcp.json'), JSON.stringify(project));
  st = byName(await syncMcp(dir, userFile, k => approved.has(k)));
  assert.equal(st.echo.state, 'pending', 'yapılandırma değişince yeniden onay');
  assert.equal(mcpTool('mcp__echo__echo'), undefined, 'eski bağlantı kapandı');
} finally {
  closeMcp();
  await fs.rm(dir, { recursive: true, force: true });
}
console.log('mcp.check: tamam');
