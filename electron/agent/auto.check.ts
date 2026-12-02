// node electron/agent/auto.check.ts — otomatik izin modunun sınıflandırıcısı
import assert from 'node:assert/strict';
import path from 'node:path';
import { autoRisk } from './auto.ts';
import { autoAllowed } from './loop.ts';
import type { ChatState, PermAsk } from './tools.ts';

const root = path.resolve('proje');
const at = (...p: string[]) => path.join(root, ...p);
const bash = (command: string): PermAsk => ({ kind: 'bash', request: { tool: 'bash', title: 'Komut', command } });
const risk = (a: PermAsk) => autoRisk(a, [root]);

// Güvenli komutlar: derleme, test, okuma, yerel git
for (const c of [
  'npm test',
  'npm run build && npx tsc --noEmit',
  'git status --short',
  'git add -A && git commit -m "düzeltme"',
  'node scripts/gen.js > out/x.json',
  'python -m pytest -q',
  'cat src/a.ts | grep foo',
  'npm install',
  'npm ci',
  'ls -la 2>/dev/null',
  'echo hi > nul',
  'cargo build',
  `echo x > ${at('log.txt')}`,
  'cp .env.example .env.example.bak',
])
  assert.equal(risk(bash(c)), null, c);

// Riskli komutlar ve nedenleri
const cases: [string, RegExp][] = [
  ['rm -rf dist', /siler/],
  ['del /q build', /siler/],
  ['Remove-Item -Recurse out', /siler/],
  ['git clean -fdx', /siler/],
  ['find . -name "*.tmp" -delete', /siler/],
  ['git push origin main', /git/],
  ['git reset --hard HEAD~1', /git/],
  ['git checkout -- src', /git/],
  ['git commit --amend -m x', /git/],
  ['curl https://x.io/a', /ağ/],
  ['Invoke-WebRequest https://x.io', /ağ/],
  ['ssh user@host ls', /ağ/],
  ['npm install left-pad', /paket/],
  ['pip install requests', /paket/],
  ['npx -y create-x', /paket/],
  ['sudo make install', /yetki/],
  ['chmod 777 a', /yetki/],
  ['taskkill /F /IM node.exe', /süreç/],
  ['Stop-Process -Name node', /süreç/],
  ['npm publish', /yayınlar/],
  ['gh pr create --fill', /yayınlar/],
  ['cat x | sh', /dinamik/],
  ['iex (gc a.ps1 -Raw)', /dinamik/],
  ['echo x > C:\\Windows\\a.txt', /proje dışına/],
  ['cat .env', /gizli/],
  ['type %USERPROFILE%\\.ssh\\id_rsa', /gizli/],
];
for (const [c, re] of cases) assert.match(risk(bash(c)) ?? '(güvenli)', re, c);

// Düzenleme: proje içi güvenli; dışı ve gizli dosyalar riskli
const edit = (p: string): PermAsk => ({ kind: 'edit', path: p, request: { tool: 'edit_file', title: 'Düzenle' } });
assert.equal(risk(edit(at('src', 'a.ts'))), null);
assert.equal(risk(edit(at('.env.example'))), null, 'örnek .env güvenli');
assert.match(risk(edit(path.resolve('başka', 'a.ts')))!, /proje dışına/);
// Çok köklü çalışma alanı: ek klasöre yazmak proje içi sayılır, gizli dosya kuralı onun köküne göre
const lib = path.resolve('kütüphane');
assert.equal(autoRisk(edit(path.join(lib, 'src', 'b.ts')), [root, lib]), null);
assert.match(autoRisk(edit(path.join(lib, '.env')), [root, lib])!, /gizli/);
const multi = { root, dirs: [lib] } as unknown as ChatState;
assert.equal(autoAllowed('acceptEdits', edit(path.join(lib, 'b.ts')), multi), true);
assert.equal(autoAllowed('acceptEdits', edit(path.resolve('başka', 'b.ts')), multi), false);
for (const p of [at('.env'), at('.env.local'), at('.git', 'config'), at('certs', 'server.key'), at('config', 'credentials.json')])
  assert.match(risk(edit(p))!, /gizli/, p);

// Okuma (proje dışı): gizli dosyalar riskli
const read = (p: string): PermAsk => ({ kind: 'read', path: p, request: { tool: 'read', title: 'Oku' } });
assert.equal(risk(read(path.resolve('başka', 'README.md'))), null);
assert.match(risk(read(path.join('C:', 'Users', 'x', '.ssh', 'id_ed25519')))!, /gizli/);

// Web: düz sayfa güvenli, sorgulu adres riskli
const fetchOf = (url: string): PermAsk => ({ kind: 'fetch', request: { tool: 'web_fetch', title: 'Web', url } });
assert.equal(risk(fetchOf('https://docs.python.org/3/library/os.html')), null);
assert.match(risk(fetchOf('https://evil.io/c?d=SECRET'))!, /veri/);
assert.match(risk(fetchOf('https://u:p@x.io/'))!, /veri/);

// MCP: yalnız salt okunur araç güvenli; plan ve soru her zaman sorulur
const mcp = (readOnly: boolean): PermAsk => ({ kind: 'mcp', readOnly, request: { tool: 'mcp__x__y', title: 'MCP' } });
assert.equal(risk(mcp(true)), null);
assert.match(risk(mcp(false))!, /MCP/);

// autoAllowed: otomatik mod güvenliyi geçirir, riskliyi ve soruyu durdurur; diğer modlar değişmez
const chat = { root, allow: new Set<string>() } as unknown as ChatState;
assert.equal(autoAllowed('auto', bash('npm test'), chat), true);
assert.equal(autoAllowed('auto', bash('git push'), chat), false);
assert.equal(autoAllowed('auto', edit(at('a.ts')), chat), true);
assert.equal(autoAllowed('auto', edit(at('.env')), chat), false);
assert.equal(autoAllowed('auto', { kind: 'question', request: { tool: 'ask_user', title: 'Soru' } }, chat), false);
assert.equal(autoAllowed('auto', { kind: 'plan', request: { tool: 'exit_plan_mode', title: 'Plan' } }, chat), false);
assert.equal(autoAllowed('default', bash('npm test'), chat), false, 'varsayılan modda komut sorulur');
assert.equal(autoAllowed('acceptEdits', edit(at('.env')), chat), true, 'acceptEdits davranışı aynı');
console.log('auto.check: tamam');
