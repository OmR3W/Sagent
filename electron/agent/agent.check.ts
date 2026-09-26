// Çalıştır: node electron/agent/agent.check.ts
import assert from 'node:assert/strict';
import path from 'node:path';
import type { Message } from '../../src/types.ts';
import { extractTextToolCalls, splitThink, toAnthropic, toOllama, toOpenAI } from './llm.ts';
import { applyEdit, bashKey, htmlToText, listProjectFiles, newChat, parseDuckDuckGo, skillText } from './tools.ts';
import fs from 'node:fs';
import os from 'node:os';
import { autoAllowed, cutIndex, modelView } from './loop.ts';
import { loadSkills, parseFrontmatter, skillList, skillPrompt } from './skills.ts';
import { cleanCompletion, fimPrompt, stripFence } from './assist.ts';
import { hookToolName, interpret, loadHooks, matches, runHooks, type HookOutcome } from './hooks.ts';

// applyEdit
const ok = (r: ReturnType<typeof applyEdit>) => { assert.ok(!('error' in r), JSON.stringify(r)); return r as Exclude<typeof r, { error: string }>; };
let r = ok(applyEdit('a\r\nb\r\nc\r\n', 'b\nc', 'B\nC', false));
assert.equal(r.text, 'a\r\nB\r\nC\r\n', 'CRLF korunur');
assert.equal(r.startLine, 2);
assert.deepEqual([r.removed, r.added], [['b', 'c'], ['B', 'C']]);
assert.match((applyEdit('x x', 'x', 'y', false) as { error: string }).error, /2 places/, 'birden çok eşleşme reddedilir');
assert.equal(ok(applyEdit('x x', 'x', 'y', true)).text, 'y y', 'replace_all');
assert.equal(ok(applyEdit('foo\nbar\n', '2\tbar', '2\tbaz', false)).text, 'foo\nbaz\n', 'read_file satır numarası öneki temizlenir');
assert.ok('error' in applyEdit('abc', 'zzz', 'y', false), 'bulunamayan metin');
assert.ok('error' in applyEdit('abc', '', 'y', false), 'boş old_string');

// Metin içi araç çağrısı ve <think>
const t = extractTextToolCalls('Bakıyorum.\n<tool_call>{"name":"read_file","arguments":{"path":"a.ts"}}</tool_call>');
assert.equal(t.text, 'Bakıyorum.');
assert.deepEqual(t.calls.map(c => [c.name, c.args]), [['read_file', { path: 'a.ts' }]]);
assert.equal(extractTextToolCalls('<tool_call>bozuk</tool_call>').calls.length, 0, 'bozuk JSON metinde kalır');
assert.deepEqual(splitThink('<think>hmm</think>\ncevap'), { reasoning: 'hmm', text: 'cevap' });
assert.deepEqual(splitThink('<thi'), { text: '', reasoning: '' }, 'yarım etiket beklenir');
assert.deepEqual(splitThink('hmm</think>cevap'), { reasoning: 'hmm', text: 'cevap' }, 'açılış etiketi şablonda kalmış');

// Mesaj dönüşümleri
const convo: Message[] = [
  { role: 'user', content: 'oku', attached: 'EK', images: ['data:image/png;base64,QUJD'] },
  { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'read_file', args: { path: 'a' } }, { id: 'c2', name: 'glob', args: { pattern: '*' } }] },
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
assert.deepEqual(an.map(m => m.role), ['user', 'assistant', 'user'], 'araç sonuçları tek user mesajında birleşir');
assert.deepEqual(an[2].content.map((b: any) => [b.tool_use_id, b.is_error ?? false]), [['c1', false], ['c2', true]]);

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
  { role: 'assistant', content: '', toolCalls: [{ id: 'p', name: 'glob', args: {} }, { id: 'q', name: 'glob', args: {} }] },
  { role: 'tool', toolCallId: 'p', name: 'glob', content: 'y'.repeat(1000) },
  { role: 'tool', toolCallId: 'q', name: 'glob', content: 'ok' },
];
assert.equal(cutIndex(calls, 0, 100), 4, 'kuyruk yetim araç sonucuyla başlamaz');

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
assert.equal(bashKey('rm -rf x'), 'rm');
assert.equal(bashKey('git status && rm -rf /'), null, 'birleşik komut anahtarsız');
assert.equal(bashKey('echo $(whoami)'), null);

// Web
assert.equal(htmlToText('<script>x</script><h2>Başlık</h2><p>a &amp; b <a href="/d">link</a></p>', 'https://e.com/'), '## Başlık\na & b link (https://e.com/d)');
const ddg = parseDuckDuckGo('<a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fex.com%2F">Ex <b>ample</b></a><a class="result__snippet">snip &amp; more</a>');
assert.deepEqual(ddg, [{ title: 'Ex ample', url: 'https://ex.com/', snippet: 'snip & more' }]);

// .gitignore: kökteki ve alt klasördekiler (kendi klasörüne göre)
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'sagent-ig-'));
for (const [p, c] of Object.entries({ '.gitignore': 'dist\n', 'dist/x.js': '', 'sub/.gitignore': '/target\n', 'sub/target/a.o': '', 'sub/src/target.rs': '', 'target/keep.txt': '', 'a.ts': '' })) {
  fs.mkdirSync(path.dirname(path.join(proj, p)), { recursive: true });
  fs.writeFileSync(path.join(proj, p), c);
}
assert.deepEqual((await listProjectFiles(proj)).sort(), ['.gitignore', 'a.ts', 'sub/.gitignore', 'sub/src/target.rs', 'target/keep.txt']);
fs.rmSync(proj, { recursive: true });

// Skill'ler: ön bilgi, keşif, argüman yerleştirme
assert.deepEqual(parseFrontmatter('---\r\nname: rev\r\ndescription: >\r\n  Reviews code.\r\n  Use on PRs.\r\nbody-less: "q: x"\r\n---\r\nGövde').data, { name: 'rev', description: 'Reviews code. Use on PRs.', 'body-less': 'q: x' });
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
assert.deepEqual(sk.map(s => [s.name, s.description, s.model]), [['zz-fix', 'Fix the bug', true], ['zz-hidden', 'x', false], ['zz-rev', 'Review $ARGUMENTS', true]]);
assert.doesNotMatch(skillList(sk), /zz-hidden/, 'disable-model-invocation listede yok');
const rev = sk.find(s => s.name === 'zz-rev')!;
assert.equal(await skillPrompt(rev, 'a "b c"'), `Base directory for this skill: ${path.dirname(rev.file)}\n\nReview b c in ${path.dirname(rev.file)}`);
assert.match(await skillPrompt(sk[0], 'x$&y'), /Steps\n\nARGUMENTS: x\$&y$/, 'yer tutucu yoksa sona eklenir, $& bozulmaz');
fs.writeFileSync(rev.file, 'Durum: !`echo sagent-ok` ve !`echo hayir` · a!`b`');
const skCtx = (allow: (c?: string) => boolean) => ({ chat: newChat(sp), shell: 'powershell' as const, timeoutSec: 20, signal: new AbortController().signal, resultCap: 4000, setMode() {}, permit: async (a: any) => ({ allow: allow(a.request.command) }) });
assert.match(await skillText(rev, '', skCtx(c => c !== 'echo hayir')), /Durum: sagent-ok ve \[the user denied this command\] · a!`b`$/, '!`komut` izinle çalışır, kelime içindeki dokunulmaz');
fs.rmSync(sp, { recursive: true });

// Editör yardımları
assert.equal(fimPrompt('qwen2.5-coder:7b', 'a', 'b'), '<|fim_prefix|>a<|fim_suffix|>b<|fim_middle|>');
assert.equal(fimPrompt('deepseek-coder', 'a', 'b'), '<｜fim▁begin｜>a<｜fim▁hole｜>b<｜fim▁end｜>');
assert.equal(cleanCompletion('x = 1;\n  return x;\nexport default f;', '\n\nexport default f;\n'), 'x = 1;\n  return x;', 'sonek tekrarı kesilir');
assert.equal(cleanCompletion('if (a) {\n  b();\n}', '\n}\n'), 'if (a) {\n  b();\n}', 'tek } satırı kesme sebebi değil');
assert.equal(cleanCompletion('abc<|endoftext|>zzz  ', ''), 'abc');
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
fs.writeFileSync(hookJs, `let s = ''; process.stdin.on('data', d => s += d).on('end', () => {
  const j = JSON.parse(s);
  if (String(j.tool_input?.command).includes('rm ')) { console.error('rm yasak'); process.exit(2); }
  console.log(JSON.stringify({ hookSpecificOutput: { additionalContext: j.hook_event_name + ':' + j.tool_name + ':' + (process.env.CLAUDE_PROJECT_DIR === j.cwd) } }));
});`);
fs.mkdirSync(path.join(hp, '.claude'));
fs.writeFileSync(path.join(hp, '.claude', 'settings.json'), JSON.stringify({ hooks: {
  PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: `node "${hookJs}"` }] }],
  Stop: [{ hooks: [{ type: 'command', command: 'x', timeout: 5 }, { type: 'prompt', prompt: 'desteklenmiyor' }] }],
} }));
const set = await loadHooks(hp, path.join(hp, 'nohome'));
assert.deepEqual(set.hooks.map(h => [h.event, h.matcher, h.scope, h.timeout]), [['PreToolUse', 'Bash', 'project', 60], ['Stop', '', 'project', 5]]);
assert.ok(set.projectKey && set.errors.length === 0);
const sig = new AbortController().signal;
const pre = (command: string) => runHooks(set.hooks, 'PreToolUse', { tool_name: 'Bash', tool_input: { command } }, { root: hp, signal: sig, names: ['Bash', 'bash'] });
assert.equal((await pre('rm -rf x')).block, 'rm yasak', 'gerçek komut: çıkış 2 engeller');
assert.deepEqual((await pre('ls')).context, ['PreToolUse:Bash:true'], 'stdin JSON + CLAUDE_PROJECT_DIR');
assert.deepEqual(await runHooks(set.hooks, 'PreToolUse', {}, { root: hp, signal: sig, names: ['Read'] }), { context: [], notices: [] }, 'uymayan matcher çalışmaz');
fs.writeFileSync(path.join(hp, '.claude', 'settings.local.json'), '{"disableAllHooks": true}');
assert.equal((await loadHooks(hp, path.join(hp, 'nohome'))).hooks.length, 0, 'disableAllHooks');
fs.writeFileSync(path.join(hp, '.claude', 'settings.local.json'), '{bozuk');
assert.equal((await loadHooks(hp, path.join(hp, 'nohome'))).errors.length, 1, 'bozuk JSON bildirilir');
fs.rmSync(hp, { recursive: true });

console.log('agent.check: tamam');
