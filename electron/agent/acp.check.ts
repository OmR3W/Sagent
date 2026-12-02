// node electron/agent/acp.check.ts — sahte ACP ajanıyla (resmi SDK'nın ajan tarafı) uçtan uca. "--agent" ile ajanın kendisi olur.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { Readable, Writable } from 'node:stream';
import * as acp from '@agentclientprotocol/sdk';

if (process.argv.includes('--agent')) {
  // ---------- sahte ajan ----------
  let authed = !process.env.FAKE_AUTH; // '1': oturum açarken, 'prompt': ilk prompt'ta (Claude Code gibi) giriş ister
  let mode = 'default';
  const sessions = new Map<string, AbortController>();
  const mcp = new Map<string, unknown>();
  const conn = new acp.AgentSideConnection(
    c => ({
      async initialize() {
        return {
          protocolVersion: acp.PROTOCOL_VERSION,
          agentCapabilities: { promptCapabilities: { image: process.env.FAKE_NOIMG !== '1' }, mcpCapabilities: { http: true } },
          authMethods: [
            { id: 'key', name: 'API anahtarı' },
            { id: 'term', name: 'Terminalde giriş', type: 'terminal', args: ['--login'], env: { FAKE_LOGIN: '1' } },
          ],
        } as acp.InitializeResponse;
      },
      async authenticate(p) {
        if (p.methodId === 'key') authed = true;
        return {};
      },
      async newSession(p) {
        if (!authed && process.env.FAKE_AUTH === '1') throw acp.RequestError.authRequired();
        const sessionId = `s${sessions.size + 1}`;
        sessions.set(sessionId, new AbortController());
        mcp.set(sessionId, p.mcpServers);
        return {
          sessionId,
          modes: { currentModeId: mode, availableModes: ['default', 'acceptEdits', 'plan', 'bypassPermissions'].map(id => ({ id, name: id })) },
        };
      },
      async setSessionMode(p) {
        mode = p.modeId;
        return {};
      },
      async cancel(p) {
        sessions.get(p.sessionId)?.abort();
      },
      async prompt(p) {
        if (!authed) throw acp.RequestError.authRequired();
        const sid = p.sessionId;
        const ac = sessions.get(sid)!;
        if (ac.signal.aborted) sessions.set(sid, new AbortController());
        const text = p.prompt.map(b => (b.type === 'text' ? b.text : `[${b.type}]`)).join('|');
        const say = (t: string) => c.sessionUpdate({ sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: t } } });
        const cmd = text.split('\n').pop()!.split('\n\n')[0];
        if (cmd.startsWith('merhaba')) {
          await c.sessionUpdate({ sessionId: sid, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'düşün' } } });
          await say('Mer');
          await say('haba');
          await c.sessionUpdate({
            sessionId: sid,
            update: {
              sessionUpdate: 'plan',
              entries: [
                { content: 'adım 1', priority: 'high', status: 'completed' },
                { content: 'adım 2', priority: 'low', status: 'in_progress' },
              ],
            },
          });
          await c.sessionUpdate({ sessionId: sid, update: { sessionUpdate: 'usage_update', used: 1200, size: 200000 } });
        } else if (cmd.startsWith('yaz ')) {
          const file = cmd.slice(4).trim();
          const old = await c.readTextFile({ sessionId: sid, path: file }).then(
            r => r.content,
            () => null,
          );
          const diff = { type: 'diff' as const, path: file, oldText: old, newText: 'yeni\n' };
          await c.sessionUpdate({
            sessionId: sid,
            update: {
              sessionUpdate: 'tool_call',
              toolCallId: 't1',
              title: `Write ${path.basename(file)}`,
              kind: 'edit',
              status: 'pending',
              rawInput: { file_path: file },
            },
          });
          const r = await c.requestPermission({
            sessionId: sid,
            toolCall: { toolCallId: 't1', content: [diff] },
            options: [
              { optionId: 'ok', name: 'Evet', kind: 'allow_once' },
              { optionId: 'hep', name: 'Evet, hep', kind: 'allow_always' },
              { optionId: 'no', name: 'Hayır', kind: 'reject_once' },
            ],
          });
          if (r.outcome.outcome === 'selected' && r.outcome.optionId !== 'no') {
            await c.writeTextFile({ sessionId: sid, path: file, content: 'yeni\n' });
            await c.sessionUpdate({ sessionId: sid, update: { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', content: [diff] } });
            await say(`yazdım (${r.outcome.optionId})`);
          } else {
            await c.sessionUpdate({
              sessionId: sid,
              update: { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'failed', rawOutput: 'reddedildi' },
            });
            await say(`yazmadım (${r.outcome.outcome})`);
          }
        } else if (cmd.startsWith('oku ')) {
          const r = await c.readTextFile({ sessionId: sid, path: cmd.slice(4).trim(), line: 2, limit: 2 });
          await say(JSON.stringify(r.content));
        } else if (cmd.startsWith('bekle')) {
          await c.sessionUpdate({
            sessionId: sid,
            update: {
              sessionUpdate: 'tool_call',
              toolCallId: 'b1',
              title: '`sleep 100`',
              kind: 'execute',
              status: 'in_progress',
              rawInput: { command: 'sleep 100' },
            },
          });
          await new Promise(res => sessions.get(sid)!.signal.addEventListener('abort', res, { once: true }));
          return { stopReason: 'cancelled' };
        } else if (cmd.startsWith('sor')) {
          // izin beklerken iptal
          const r = await c.requestPermission({
            sessionId: sid,
            toolCall: { toolCallId: 'q1', title: 'rm -rf', kind: 'execute', rawInput: { command: 'rm -rf x' } },
            options: [{ optionId: 'ok', name: 'Evet', kind: 'allow_once' }],
          });
          await say(`izin: ${r.outcome.outcome}`);
          return { stopReason: ac.signal.aborted || sessions.get(sid)!.signal.aborted ? 'cancelled' : 'end_turn' };
        } else if (cmd.startsWith('mod')) {
          await say(`mod=${mode}`);
          mode = 'plan';
          await c.sessionUpdate({ sessionId: sid, update: { sessionUpdate: 'current_mode_update', currentModeId: 'plan' } });
        } else if (cmd.startsWith('mcp')) {
          await say(JSON.stringify(mcp.get(sid)));
        } else if (cmd.startsWith('komut ')) {
          // terminal/*: {command,args,limit}; çıktı araç sonucunda ve yanıtta
          const q = JSON.parse(cmd.slice(6));
          const t = await c.createTerminal({
            sessionId: sid,
            command: q.command,
            args: q.args,
            env: [{ name: 'SAGENT_X', value: 'çevre' }],
            outputByteLimit: q.limit,
          });
          await c.sessionUpdate({
            sessionId: sid,
            update: {
              sessionUpdate: 'tool_call',
              toolCallId: 'k1',
              title: 'komut',
              kind: 'execute',
              status: 'in_progress',
              content: [{ type: 'terminal', terminalId: t.id }],
            },
          });
          const exit = await t.waitForExit();
          const out = await t.currentOutput();
          await t.release();
          const after = await t.currentOutput().then(
            () => 'hâlâ var',
            (e: any) => e.message,
          );
          await c.sessionUpdate({ sessionId: sid, update: { sessionUpdate: 'tool_call_update', toolCallId: 'k1', status: 'completed' } });
          await say(JSON.stringify({ exit: exit.exitCode, out: out.output, truncated: out.truncated, status: out.exitStatus?.exitCode, after }));
        } else if (cmd.startsWith('uzun')) {
          // çalışırken çıktı, kill, sonra çıkış
          const t = await c.createTerminal({ sessionId: sid, command: process.execPath, args: ['-e', 'console.log("başladı"); setInterval(() => {}, 1000)'] });
          let o = await t.currentOutput();
          for (let i = 0; i < 100 && !o.output; i++) {
            await new Promise(r => setTimeout(r, 50));
            o = await t.currentOutput();
          }
          await t.kill();
          const exit = await t.waitForExit();
          await t.release();
          await say(JSON.stringify({ first: o.output.trim(), running: o.exitStatus === null, ended: exit.exitCode !== 0 || !!exit.signal }));
        } else if (cmd.startsWith('kalsın')) {
          // bırakılmayan uzun komut: durdurunca Sagent kapatır
          const t = await c.createTerminal({
            sessionId: sid,
            command: process.execPath,
            args: ['-e', `require('fs').writeFileSync(${JSON.stringify(cmd.slice(7).trim())}, String(process.pid)); setInterval(() => {}, 1000)`],
          });
          await c.sessionUpdate({
            sessionId: sid,
            update: {
              sessionUpdate: 'tool_call',
              toolCallId: 'u1',
              title: 'sunucu',
              kind: 'execute',
              status: 'in_progress',
              content: [{ type: 'terminal', terminalId: t.id }],
            },
          });
          await new Promise(res => sessions.get(sid)!.signal.addEventListener('abort', res, { once: true }));
          return { stopReason: 'cancelled' };
        } else if (cmd.startsWith('çök')) {
          process.stderr.write('bir şeyler ters gitti\n');
          process.exit(3);
        } else await say(`ECHO:${text}`);
        return { stopReason: 'end_turn' };
      },
    }),
    acp.ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>),
  );
  await conn.closed;
  process.exit(0);
}

// ---------- testler ----------
const { TAR, registryAgents, customAgents, ensureInstalled, runAcp, connect, authMethods, authenticate, closeAcp, AcpAuthError } = await import('./acp.ts');
const { newChat, rewind, resolveShell } = await import('./tools.ts');
const { acpMcpServers } = await import('./acp.ts');
type Msg = import('../../src/types.ts').Message;
type Ev = import('../../src/types.ts').AgentEvent;

// Kayıt defteri ve özel ajanlar
{
  const reg = {
    agents: [
      {
        id: 'n',
        name: 'N',
        version: '1.0',
        distribution: { npx: { package: 'p@1', args: ['--acp'] }, binary: { 'windows-x86_64': { archive: 'https://x/a.zip', cmd: 'a.exe' } } },
      },
      {
        id: 'b',
        name: 'B',
        version: '2+3',
        distribution: { binary: { 'linux-x86_64': { archive: 'https://x/b.tgz', cmd: './bin/b', args: ['acp'], sha256: 'ab' } } },
      },
      { id: 'u', name: 'U', distribution: { uvx: { package: 'u-pkg', args: ['acp'] } } },
      { id: '../kötü', name: 'X', distribution: { npx: { package: 'x' } } },
      { id: 'yok', name: 'Y', distribution: { binary: { 'darwin-aarch64': { archive: 'https://x/y.zip', cmd: 'y' } } } },
    ],
  };
  const l = registryAgents(reg, '/inst', 'linux-x86_64');
  assert.deepEqual(
    l.map(a => a.id),
    ['n', 'b', 'u'],
  );
  assert.deepEqual(l[0].args, ['-y', 'p@1', '--acp']);
  assert.equal(l[0].cmd, 'npx');
  assert.equal(l[1].cmd, path.join('/inst', 'b', '2_3', './bin/b'));
  assert.deepEqual(l[1].download, { url: 'https://x/b.tgz', sha256: 'ab', dir: path.join('/inst', 'b', '2_3') });
  assert.deepEqual([l[2].cmd, l[2].args], ['uvx', ['u-pkg', 'acp']]);
  assert.deepEqual(registryAgents(null, '/i'), []);
  assert.deepEqual(customAgents(''), { agents: [] });
  assert.deepEqual(customAgents('{"Benim": {"command": "my-agent", "args": ["acp"], "env": {"K": "v"}}}').agents, [
    { id: 'custom:Benim', name: 'Benim', cmd: 'my-agent', args: ['acp'], env: { K: 'v' } },
  ]);
  assert.match(customAgents('{').error!, /okunamadı/);
  assert.match(customAgents('[]').error!, /nesne olmalı/);
  assert.match(customAgents('{"A": {}}').error!, /"A": command gerekli/);
  assert.match(customAgents('{"A": {"command": "x", "args": [1]}}').error!, /args/);
  assert.match(customAgents('{"A": {"command": "x", "env": {"K": 1}}}').error!, /env/);
}

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sagent-acp-'));
const self = path.resolve(import.meta.filename);
const agent = (id: string, env: Record<string, string> = {}) => ({ id, name: `Sahte ${id}`, cmd: process.execPath, args: [self, '--agent'], env });

// İkili kurulum: tar.gz (sha256 doğru / yanlış) ve arşiv olmayan dosya
{
  const src = path.join(tmp, 'src');
  await fs.mkdir(path.join(src, 'bin'), { recursive: true });
  await fs.writeFile(path.join(src, 'bin', 'ajan.txt'), 'merhaba');
  execFileSync(TAR, ['-czf', path.join(tmp, 'a.tar.gz'), '-C', src, 'bin']);
  const tgz = await fs.readFile(path.join(tmp, 'a.tar.gz'));
  const srv = http.createServer((q, r) => {
    if (q.url === '/a.tar.gz') r.end(tgz);
    else if (q.url === '/tek%20dosya.exe') r.end('ikili');
    else {
      r.statusCode = 404;
      r.end();
    }
  });
  await new Promise<void>(res => srv.listen(0, '127.0.0.1', res));
  const base = `http://127.0.0.1:${(srv.address() as any).port}`;
  const inst = path.join(tmp, 'inst');
  const sha = createHash('sha256').update(tgz).digest('hex');
  const statuses: string[] = [];
  const a = {
    id: 'bin',
    name: 'Bin',
    cmd: path.join(inst, 'v1', 'bin', 'ajan.txt'),
    args: [],
    download: { url: `${base}/a.tar.gz`, sha256: sha.toUpperCase(), dir: path.join(inst, 'v1') },
  };
  await ensureInstalled(a, t => statuses.push(t));
  assert.equal(await fs.readFile(a.cmd, 'utf8'), 'merhaba');
  assert.deepEqual(statuses, ['Bin indiriliyor…', 'Bin açılıyor…']);
  assert.ok(!fsSync.existsSync(path.join(inst, 'v1', 'a.tar.gz')) && !fsSync.existsSync(path.join(inst, 'v1.part')));
  await ensureInstalled(a, t => statuses.push(t)); // kurulu: indirmez
  assert.equal(statuses.length, 2);
  const bad = { ...a, cmd: path.join(inst, 'v2', 'bin', 'ajan.txt'), download: { ...a.download, sha256: '00', dir: path.join(inst, 'v2') } };
  await assert.rejects(
    ensureInstalled(bad, () => {}),
    /sha256/,
  );
  assert.ok(!fsSync.existsSync(bad.download.dir));
  const raw = { id: 'r', name: 'R', cmd: path.join(inst, 'v3', 'r.exe'), args: [], download: { url: `${base}/tek%20dosya.exe`, dir: path.join(inst, 'v3') } };
  await ensureInstalled(raw, () => {});
  assert.equal(await fs.readFile(raw.cmd, 'utf8'), 'ikili');
  const missing = { ...raw, cmd: path.join(inst, 'v4', 'x'), download: { url: `${base}/yok.zip`, dir: path.join(inst, 'v4') } };
  await assert.rejects(
    ensureInstalled(missing, () => {}),
    /HTTP 404/,
  );
  const wrongCmd = { ...a, cmd: path.join(inst, 'v5', 'bin', 'yok.exe'), download: { ...a.download, dir: path.join(inst, 'v5') } };
  await assert.rejects(
    ensureInstalled(wrongCmd, () => {}),
    /arşivde .*yok\.exe yok/,
  );
  srv.close();
}

// Koşu yardımcıları
const proj = path.join(tmp, 'proj');
await fs.mkdir(proj);
let mode: 'default' | 'acceptEdits' | 'auto' | 'plan' | 'bypass' = 'default';
async function run(
  chatId: string,
  text: string,
  o: {
    chat?: ReturnType<typeof newChat>;
    transcript?: Msg[];
    images?: string[];
    decide?: (r: any) => any;
    abortAfter?: number;
    drain?: Msg[][];
    a?: ReturnType<typeof agent>;
    mcpServers?: any[];
  } = {},
) {
  const events: Ev[] = [],
    asks: any[] = [];
  const ac = new AbortController();
  if (o.abortAfter) setTimeout(() => ac.abort(), o.abortAfter);
  const queue = [...(o.drain ?? [])];
  const user: Msg = { id: crypto.randomUUID(), role: 'user', content: text, images: o.images };
  const messages = await runAcp({
    agent: o.a ?? agent('fake'),
    chatId,
    chat: o.chat ?? newChat(proj),
    transcript: o.transcript ?? [],
    userMessage: user,
    history: ms => (ms.length ? `GEÇMİŞ[${ms.map(m => m.content).join('/')}]` : ''),
    signal: ac.signal,
    emit: e => events.push(e),
    ask: async r => {
      asks.push(r);
      return o.decide ? o.decide(r) : { allow: true };
    },
    getMode: () => mode,
    setMode: m => {
      mode = m;
      events.push({ type: 'mode', mode: m });
    },
    drain: () => queue.shift() ?? [],
    shell: resolveShell(),
    mcpServers: o.mcpServers,
  });
  return { messages, events, asks, user };
}
const last = (ms: Msg[]) => ms.filter(m => m.role === 'assistant').at(-1)!.content;

// Akış: metin, düşünce, plan, kullanım
{
  const { messages, events } = await run('c1', 'merhaba');
  assert.equal(messages[0].content, 'merhaba');
  const a = messages[1];
  assert.equal(a.role, 'assistant');
  assert.equal(a.content, 'Merhaba');
  assert.equal(a.reasoning, 'düşün');
  assert.equal(a.toolCalls![0].name, 'todo_write');
  assert.deepEqual(messages[2].meta!.todos, [
    { content: 'adım 1', status: 'completed' },
    { content: 'adım 2', status: 'in_progress' },
  ]);
  assert.deepEqual(
    events.filter(e => e.type === 'text').map(e => (e as any).delta),
    ['Mer', 'haba'],
  );
  assert.ok(events.some(e => e.type === 'usage' && e.promptTokens === 1200 && e.contextTokens === 200000));
  assert.ok(events.some(e => e.type === 'status' && /başlatılıyor/.test(e.text)));
}

// Aynı sohbet aynı oturum: geçmiş tekrar gönderilmez. Yeni sohbet geçmişle başlar; Sagent modu ajana geçer.
{
  const chat = newChat(proj);
  const t: Msg[] = [
    { role: 'user', content: 'eski soru' },
    { role: 'assistant', content: 'eski yanıt' },
  ];
  let r = await run('c2', 'naber', { chat, transcript: t });
  assert.equal(last(r.messages), 'ECHO:GEÇMİŞ[eski soru/eski yanıt]\n\nnaber');
  r = await run('c2', 'tekrar', { chat, transcript: r.messages });
  assert.equal(last(r.messages), 'ECHO:tekrar');
  mode = 'acceptEdits';
  r = await run('c2', 'mod', { chat, transcript: r.messages });
  assert.equal(last(r.messages), 'mod=acceptEdits');
  assert.equal(mode, 'plan', 'ajanın mod değişikliği Sagent moduna yansır');
  assert.ok(r.events.some(e => e.type === 'mode' && e.mode === 'plan'));
  mode = 'auto';
  r = await run('c2', 'mod', { chat, transcript: r.messages });
  assert.equal(last(r.messages), 'mod=acceptEdits', 'otomatik: ajanda auto yoksa acceptEdits');
  mode = 'default';
}

// Dosya yazma: izin kartı (diff + "hep" etiketi), kontrol noktası, geri alma; reddetme; bypass; acceptEdits
{
  const file = path.join(proj, 'a.txt');
  await fs.writeFile(file, 'eski\r\n');
  const chat = newChat(proj);
  let r = await run('c3', `yaz ${file}`, { chat });
  assert.equal(r.asks.length, 1);
  assert.equal(r.asks[0].title, 'Write a.txt');
  assert.equal(r.asks[0].alwaysLabel, 'Evet, hep');
  assert.deepEqual(r.asks[0].diff, { path: 'a.txt', startLine: 1, removed: ['eski'], added: ['yeni'] });
  assert.equal(await fs.readFile(file, 'utf8'), 'yeni\r\n', 'satır sonları korunur');
  assert.equal(last(r.messages), 'yazdım (ok)');
  const call = r.messages.find(m => m.toolCalls?.some(c => c.id === 't1'))!.toolCalls![0];
  assert.deepEqual([call.name, call.args.title, call.args.kind], ['acp_edit', 'Write a.txt', 'edit']);
  const res = r.messages.find(m => m.role === 'tool' && m.toolCallId === 't1')!;
  assert.deepEqual(res.meta!.diff, { path: 'a.txt', startLine: 1, removed: ['eski'], added: ['yeni'] });
  assert.ok(!res.meta!.isError);
  // araç sonucu çağrının hemen arkasında (sonraki asistan metninden önce)
  const ti = r.messages.indexOf(res);
  assert.ok(r.messages[ti - 1].toolCalls && r.messages[ti + 1].role === 'assistant');
  assert.deepEqual(await rewind(chat, r.user.id!), ['a.txt']);
  assert.equal(await fs.readFile(file, 'utf8'), 'eski\r\n');

  r = await run('c3', `yaz ${file}`, { chat, decide: () => ({ allow: true, always: true }) });
  assert.equal(last(r.messages), 'yazdım (hep)');
  r = await run('c3', `yaz ${file}`, { chat, decide: () => ({ allow: false }) });
  assert.equal(last(r.messages), 'yazmadım (selected)');
  const failed = r.messages.find(m => m.role === 'tool' && m.toolCallId === 't1')!;
  assert.deepEqual([failed.meta!.isError, failed.meta!.summary, failed.content], [true, 'Hata', 'reddedildi']);

  const nf = path.join(proj, 'alt', 'yeni.txt');
  mode = 'bypass';
  r = await run('c3', `yaz ${nf}`, { chat });
  assert.equal(r.asks.length, 0);
  assert.equal(await fs.readFile(nf, 'utf8'), 'yeni\n');
  mode = 'acceptEdits';
  r = await run('c3', `yaz ${nf}`, { chat });
  assert.equal(r.asks.length, 0, 'acceptEdits: düzenleme sorulmaz');
  mode = 'auto';
  r = await run('c3', `yaz ${nf}`, { chat });
  assert.equal(r.asks.length, 0, 'otomatik: düzenleme sorulmaz');
  mode = 'default';
  assert.deepEqual(await rewind(chat, r.user.id!), ['alt/yeni.txt']);
  assert.equal(await fs.readFile(nf, 'utf8'), 'yeni\n');
  // ajanın oluşturduğu dosya geri almada silinir
  const cp = chat.checkpoints.find(c => c.files.has(nf))!;
  await rewind(chat, cp.messageId);
  assert.ok(!fsSync.existsSync(nf));

  await fs.writeFile(file, 'a\nb\nc\nd\n');
  r = await run('c3', `oku ${file}`, { chat });
  assert.equal(last(r.messages), '"b\\nc"');
}

// Durdurma: çalışan araç "Kesildi"; izin beklerken durdurma ajan tarafında "cancelled"
{
  const t0 = Date.now();
  const r = await run('c4', 'bekle', { abortAfter: 300 });
  assert.ok(Date.now() - t0 < 5000);
  const res = r.messages.find(m => m.role === 'tool' && m.toolCallId === 'b1')!;
  assert.deepEqual([res.meta!.isError, res.meta!.summary], [true, 'Kesildi']);
  const call = r.messages.find(m => m.toolCalls?.length)!.toolCalls![0];
  assert.equal(call.args.input.command, 'sleep 100');
  const ac2 = await run('c4', 'sor', { decide: () => new Promise(() => {}), abortAfter: 300 }).catch(e => e);
  assert.ok(!(ac2 instanceof Error), String(ac2));
  // durdurulan oturum sonraki mesajda çalışmaya devam eder
  const again = await run('c4', 'hey');
  assert.equal(last(again.messages), 'ECHO:hey');
}

// Sıradaki mesajlar tur bitince ajana gider; görseller
{
  const q: Msg = { id: crypto.randomUUID(), role: 'user', content: 'sıradaki' };
  const r = await run('c5', 'ilk', { drain: [[q]] });
  assert.deepEqual(
    r.messages.map(m => m.content),
    ['ilk', 'ECHO:ilk', 'sıradaki', 'ECHO:sıradaki'],
  );
  const img = await run('c5', 'resim', { images: ['data:image/png;base64,AAAA'] });
  assert.equal(last(img.messages), 'ECHO:resim|[image]');
  const noimg = await run('c6', 'resim', { images: ['data:image/png;base64,AAAA'], a: agent('noimg', { FAKE_NOIMG: '1' }) });
  assert.equal(last(noimg.messages), 'ECHO:resim');
  assert.ok(noimg.events.some(e => e.type === 'info' && /görsel kabul etmiyor/.test(e.message)));
}

// Giriş: oturum açılamaz → AcpAuthError; yöntemler (terminal komutuyla); authenticate sonrası çalışır
{
  const a = agent('auth', { FAKE_AUTH: '1' });
  await assert.rejects(
    run('c7', 'merhaba', { a }),
    (e: Error) => e instanceof AcpAuthError && /Sahte auth giriş istiyor: Ayarlar → Ajanlar → Giriş yap/.test(e.message),
  );
  const c = await connect(a, () => {});
  const m = authMethods(c);
  assert.deepEqual(
    m.map(x => [x.id, x.name, !!x.terminal]),
    [
      ['key', 'API anahtarı', false],
      ['term', 'Terminalde giriş', true],
    ],
  );
  assert.deepEqual(m[1].terminal, { cmd: process.execPath, args: [self, '--agent', '--login'], env: { FAKE_AUTH: '1', FAKE_LOGIN: '1' } });
  await authenticate(c, 'key');
  assert.equal(last((await run('c7', 'merhaba', { a })).messages), 'Merhaba');
  // Oturum girişsiz açılır, prompt giriş ister → girişten sonra yeni oturum, geçmiş yeniden gider
  const b = agent('auth2', { FAKE_AUTH: 'prompt' });
  const transcript: Msg[] = [{ role: 'user', content: 'eski' }];
  await assert.rejects(run('c9', 'naber', { a: b, transcript }), (e: Error) => e instanceof AcpAuthError);
  await authenticate(await connect(b, () => {}), 'key');
  assert.equal(last((await run('c9', 'naber', { a: b, transcript })).messages), 'ECHO:GEÇMİŞ[eski]\n\nnaber');
}

// MCP sunucuları: ACP biçimi; ajan sse desteklemiyor → atlanır ve söylenir
{
  const list = [
    { name: 'yerel', config: { command: process.execPath, args: ['srv.js'], env: { K: 'v' } } },
    { name: 'uzak', config: { url: 'https://x/mcp', headers: { Authorization: 'Bearer t' } } },
    { name: 'eski', config: { type: 'sse', url: 'https://x/sse' } },
  ];
  assert.deepEqual(acpMcpServers(list as any, { http: true, sse: true }).skipped, []);
  assert.deepEqual(acpMcpServers(list as any, null).skipped, ['uzak', 'eski']);
  const r = await run('m1', 'mcp', { mcpServers: list });
  assert.deepEqual(JSON.parse(last(r.messages)), [
    { name: 'yerel', command: process.execPath, args: ['srv.js'], env: [{ name: 'K', value: 'v' }] },
    { type: 'http', name: 'uzak', url: 'https://x/mcp', headers: [{ name: 'Authorization', value: 'Bearer t' }] },
  ]);
  assert.ok(r.events.some(e => e.type === 'info' && /SSE MCP sunucusu desteklemiyor; verilmedi: eski/.test(e.message)));
  assert.equal(last((await run('m1', 'mcp')).messages), last(r.messages), 'aynı oturum: sunucular yeniden verilmez');
}

// Terminal: program + argümanlar (env, cwd = proje), kabuk satırı, çıkış kodu, sınır (karakter sınırında), kill, bırakma
{
  const node = (code: string, limit?: number) => `komut ${JSON.stringify({ command: process.execPath, args: ['-e', code], limit })}`;
  let r = await run('t1', node('console.log(process.env.SAGENT_X, require("path").basename(process.cwd())); process.exit(3)'));
  let j = JSON.parse(last(r.messages));
  assert.deepEqual([j.exit, j.status, j.out.trim(), j.truncated], [3, 3, 'çevre proj', false]);
  assert.match(j.after, /Bilinmeyen terminal/, 'bırakılan terminal geçersiz');
  const res = r.messages.find(m => m.role === 'tool' && m.toolCallId === 'k1')!;
  assert.equal(res.content.trim(), 'çevre proj', 'araç sonucunda terminal çıktısı (bırakıldıktan sonra da)');
  r = await run('t1', node('process.stdout.write("ğ".repeat(20))', 11));
  j = JSON.parse(last(r.messages));
  assert.deepEqual([j.out, j.truncated], ['ğğğğğ', true]);
  r = await run('t1', `komut ${JSON.stringify({ command: 'echo kabuk satırı' })}`);
  assert.equal(JSON.parse(last(r.messages)).out.trim(), 'kabuk satırı');
  r = await run('t1', `komut ${JSON.stringify({ command: 'olmayan-program-xyz', args: ['a'] })}`);
  j = JSON.parse(last(r.messages));
  assert.ok(j.exit !== 0 && /ENOENT|olmayan-program-xyz/.test(j.out), JSON.stringify(j));
  r = await run('t1', 'uzun');
  assert.deepEqual(JSON.parse(last(r.messages)), { first: 'başladı', running: true, ended: true });
  // durdurma: ajanın bırakmadığı komut da kapanır
  const pidFile = path.join(tmp, 'pid.txt');
  await run('t2', `kalsın ${pidFile}`, { abortAfter: 1500 });
  const pid = Number(await fs.readFile(pidFile, 'utf8'));
  let alive = true;
  for (let i = 0; i < 50 && alive; i++) {
    try {
      process.kill(pid, 0);
      await new Promise(res => setTimeout(res, 100));
    } catch {
      alive = false;
    }
  }
  assert.ok(!alive, 'durdurulan turdaki komut kapatıldı');
}

// Ajan çökerse: stderr'li hata; sonraki koşu yeni süreçle
{
  await assert.rejects(run('c8', 'çök'), /Sahte fake kapandı \(çıkış kodu 3\):\nbir şeyler ters gitti/);
  assert.equal(last((await run('c8', 'tekrar')).messages), 'ECHO:tekrar');
  await assert.rejects(run('c9', 'x', { a: { id: 'yok', name: 'Yok', cmd: 'olmayan-ajan-komutu', args: [], env: {} } }), /"olmayan-ajan-komutu" bulunamadı/);
}

await closeAcp();
await fs.rm(tmp, { recursive: true, force: true });
console.log('acp.check: tamam');
