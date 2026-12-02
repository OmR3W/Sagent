// Çalıştır: node electron/agent/plugins.check.ts  (geçici bir home'da; gerçek ~/.claude'a yalnız okumak için bakar)
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  addMarketplace,
  installedPlugins,
  installPlugin,
  listMarketplaces,
  pluginHookConfigs,
  pluginLspServers,
  pluginMcpServers,
  pluginSkillFiles,
  pluginSummary,
  removeMarketplace,
  setPluginEnabled,
  uninstallPlugin,
  updateMarketplace,
} from './plugins.ts';
import { loadAgents, loadSkills, skillPrompt } from './skills.ts';
import { loadHooks, runHooks } from './hooks.ts';
import { closeMcp, mcpTool, syncMcp } from './mcp.ts';
import { lspServers } from './lsp.ts';

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sagent-plugins-'));
const home = path.join(tmp, 'home');
const read = async (f: string) => JSON.parse(await fs.readFile(f, 'utf8'));
const write = async (f: string, v: unknown) => {
  await fs.mkdir(path.dirname(f), { recursive: true });
  await fs.writeFile(f, typeof v === 'string' ? v : JSON.stringify(v, null, 2));
};
const exists = (p: string) =>
  fs.stat(p).then(
    () => true,
    () => false,
  );
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();
const pdir = path.join(home, '.claude', 'plugins');
const fwd = (p: string) => p.replaceAll('\\', '/');

const SERVER = `
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
const s = new McpServer({ name: 'p', version: '1.0.0' });
s.registerTool('where', { description: 'Plugin root', inputSchema: {}, annotations: { readOnlyHint: true } },
  async () => ({ content: [{ type: 'text', text: process.env.CLAUDE_PLUGIN_ROOT + '|' + process.env.EXTRA }] }));
await s.connect(new StdioServerTransport());
`;

try {
  // ---------- Yerel pazar yeri ----------
  const mk = path.join(tmp, 'mk');
  const demo = path.join(mk, 'plugins', 'demo');
  await write(path.join(demo, '.claude-plugin', 'plugin.json'), { name: 'demo', version: '1.2.0', description: 'Demo plugin' });
  await write(
    path.join(demo, 'commands', 'greet.md'),
    '---\ndescription: Selamla\nargument-hint: <ad>\n---\nKök: ${CLAUDE_PLUGIN_ROOT}/x · veri: ${CLAUDE_PLUGIN_DATA}\nSelam $ARGUMENTS\n',
  );
  await write(path.join(demo, 'skills', 'helper', 'SKILL.md'), '---\nname: helper\ndescription: Yardımcı skill\n---\nYardım et.\n');
  await write(
    path.join(demo, 'agents', 'rev.md'),
    '---\nname: rev\ndescription: İnceler\ntools: Read, Grep\nmodel: sonnet\n---\nİncele: ${CLAUDE_PLUGIN_ROOT}\n',
  );
  await write(
    path.join(demo, 'hooks', 'h.js'),
    'console.log(`ROOT=${process.env.CLAUDE_PLUGIN_ROOT} DATA=${process.env.CLAUDE_PLUGIN_DATA} PROJ=${!!process.env.CLAUDE_PROJECT_DIR}`)',
  );
  await write(path.join(demo, 'hooks', 'hooks.json'), {
    hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/h.js"' }] }], Bogus: [] },
  });
  await write(path.join(demo, '.mcp.json'), {
    mcpServers: {
      srv: { command: process.execPath, args: ['--input-type=module', '-e', SERVER], cwd: process.cwd(), env: { EXTRA: 'e1' } },
      file: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/s.js'] },
    },
  });
  await write(path.join(mk, 'plugins', 'inline', 'README.md'), 'sadece okuma dosyası');
  await write(path.join(mk, 'plugins', 'inline', 'extra', 'one', 'SKILL.md'), '---\ndescription: Satır içi skill\n---\nbir');
  // git kaynakları: plugin deposu ve alt klasörlü depo
  const repo = path.join(tmp, 'repo');
  await write(path.join(repo, '.claude-plugin', 'plugin.json'), { name: 'gitplug' });
  await write(path.join(repo, 'commands', 'hi.md'), 'Merhaba de');
  await write(path.join(repo, 'pkgs', 'sub', '.claude-plugin', 'plugin.json'), { name: 'subplug', version: '0.3.0' });
  await write(path.join(repo, 'pkgs', 'sub', 'commands', 'sub.md'), 'Alt komut');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'ilk');
  const sha = git(repo, 'rev-parse', 'HEAD');
  const repoUrl = pathToFileURL(repo).href;
  await write(path.join(mk, '.claude-plugin', 'marketplace.json'), {
    name: 'yerel',
    owner: { name: 't' },
    plugins: [
      { name: 'demo', source: './plugins/demo', description: 'Pazardaki açıklama', category: 'dev' },
      {
        name: 'inline',
        source: './plugins/inline',
        strict: false,
        skills: ['./extra/one'],
        lspServers: { foo: { command: 'foo-ls', extensionToLanguage: { '.foo': 'foo' } }, dup: { command: 'clangd', extensionToLanguage: { '.c': 'c' } } },
      },
      { name: 'gitplug', source: { source: 'url', url: repoUrl } },
      { name: 'subplug', source: { source: 'git-subdir', url: repoUrl, path: 'pkgs/sub', ref: 'main', sha } },
      { name: 'npmplug', source: { source: 'npm', package: 'x' } },
      { name: 'kacak', source: '../../etc' },
      { name: 'bozuk' },
    ],
  });

  // kullanıcının mevcut ayarları korunmalı
  await write(path.join(home, '.claude', 'settings.json'), { model: 'opus', enabledPlugins: { 'baska@pazar': false } });

  assert.equal(await addMarketplace(mk, home), 'yerel');
  await assert.rejects(addMarketplace(mk, home), /zaten ekli/);
  await assert.rejects(addMarketplace(tmp, home), /marketplace.json bulunamadı/);
  await assert.rejects(addMarketplace('olmayan şey', home), /sahip\/depo/);
  let known = await read(path.join(pdir, 'known_marketplaces.json'));
  assert.deepEqual(known.yerel.source, { source: 'directory', path: mk });
  let markets = await listMarketplaces(home);
  assert.deepEqual(
    markets[0].plugins.map(p => p.name),
    ['demo', 'inline', 'gitplug', 'subplug', 'npmplug', 'kacak'],
    'kaynaksız kayıt atlanır',
  );

  // ---------- Kurulum: göreli kaynak ----------
  const p = await installPlugin('demo@yerel', home);
  assert.equal(p.version, '1.2.0');
  assert.equal(p.root, path.join(pdir, 'cache', 'yerel', 'demo', '1.2.0'));
  assert.equal(p.description, 'Demo plugin', 'plugin.json pazardaki kaydın önüne geçer');
  assert.equal(p.manifest.category, 'dev');
  assert.equal(p.dataDir, path.join(pdir, 'data', 'demo-yerel'));
  assert.ok(p.enabled);
  const installed = await read(path.join(pdir, 'installed_plugins.json'));
  assert.equal(installed.version, 2);
  assert.equal(installed.plugins['demo@yerel'][0].scope, 'user');
  assert.equal(installed.plugins['demo@yerel'][0].installPath, p.root);
  let us = await read(path.join(home, '.claude', 'settings.json'));
  assert.equal(us.model, 'opus', 'diğer ayarlar korunur');
  assert.deepEqual(us.enabledPlugins, { 'baska@pazar': false, 'demo@yerel': true });
  assert.deepEqual(await pluginSummary(p), { skills: 1, commands: 1, agents: 1, hooks: 1, mcp: 2, lsp: 0 });

  // skill + komut (plugin:ad), ${CLAUDE_PLUGIN_ROOT} yerine konur
  let skills = await loadSkills(null, home);
  const greet = skills.find(s => s.name === 'demo:greet')!;
  assert.ok(greet && skills.some(s => s.name === 'demo:helper'), skills.map(s => s.name).join(','));
  assert.equal(greet.hint, '<ad>');
  const text = await skillPrompt(greet, 'Ömer');
  assert.ok(text.includes(`Kök: ${fwd(p.root)}/x`) && text.includes(`veri: ${fwd(p.dataDir)}`) && text.includes('Selam Ömer'), text);
  // ajan
  const rev = (await loadAgents(null, home)).find(a => a.name === 'demo:rev')!;
  assert.deepEqual(rev.tools, ['Read', 'Grep']);
  assert.equal(rev.model, 'sonnet');
  assert.equal(rev.prompt, `İncele: ${fwd(p.root)}`);
  // hook: kullanıcı kapsamında, plugin ortam değişkenleriyle çalışır
  const hs = await loadHooks(tmp, home);
  const ph = hs.hooks.filter(h => h.env);
  assert.equal(ph.length, 1);
  assert.equal(ph[0].scope, 'user');
  assert.equal(ph[0].command, `node "${fwd(p.root)}/hooks/h.js"`);
  const out = await runHooks(hs.hooks, 'UserPromptSubmit', { prompt: 'x' }, { root: tmp, signal: new AbortController().signal });
  assert.deepEqual(out.context, [`ROOT=${p.root} DATA=${p.dataDir} PROJ=true`], JSON.stringify(out));
  // MCP: plugin_<plugin>_<ad>, onaysız bağlanır, ortam değişkenleri gelir
  const mcp = await pluginMcpServers(p);
  assert.deepEqual(Object.keys(mcp), ['plugin_demo_srv', 'plugin_demo_file']);
  assert.deepEqual(mcp.plugin_demo_file.args, [`${fwd(p.root)}/s.js`]);
  const userMcp = path.join(tmp, 'mcp.json');
  await write(userMcp, { mcpServers: { plugin_demo_file: { command: 'x', disabled: true } } });
  const st = await syncMcp(null, userMcp, () => false, home);
  const srv = st.find(s => s.name === 'plugin_demo_srv')!;
  assert.equal(srv.state, 'connected', JSON.stringify(st));
  assert.equal(srv.scope, 'user');
  const where = mcpTool('mcp__plugin_demo_srv__where')!;
  assert.ok(where, 'araç kayıtlı');
  const r = await where.run({}, new AbortController().signal, 10);
  assert.equal(r.text, `${p.root}|e1`);

  // ---------- strict:false: satır içi skill yolları ve LSP ----------
  const inl = await installPlugin('inline@yerel', home);
  assert.equal(inl.version, 'unknown');
  assert.deepEqual(
    (await pluginSkillFiles(inl)).map(s => s.name),
    ['one'],
  );
  assert.ok((await loadSkills(null, home)).some(s => s.name === 'inline:one'));
  const lsp = await pluginLspServers(inl);
  assert.deepEqual(Object.keys(lsp), ['plugin:inline:foo', 'plugin:inline:dup']);
  assert.equal(lsp['plugin:inline:foo'].env.CLAUDE_PLUGIN_ROOT, inl.root);
  const merged = lspServers('', lsp).servers;
  assert.ok(merged['plugin:inline:foo'] && !merged['plugin:inline:dup'], 'varsayılanla aynı komut (clangd) eklenmez');
  assert.ok(!lspServers('{"plugin:inline:foo":{"disabled":true}}', lsp).servers['plugin:inline:foo'], 'kullanıcı kapatabilir');
  assert.ok(lspServers('bozuk', lsp).servers['plugin:inline:foo'], 'kullanıcı ayarı bozuksa plugin sunucuları kalır');

  // ---------- git kaynakları ----------
  const gp = await installPlugin('gitplug@yerel', home);
  assert.equal(gp.version, sha.slice(0, 12), 'sürüm yoksa commit');
  assert.equal((await read(path.join(pdir, 'installed_plugins.json'))).plugins['gitplug@yerel'][0].gitCommitSha, sha);
  assert.ok(!(await exists(path.join(gp.root, '.git'))), '.git kopyalanmaz');
  assert.ok((await loadSkills(null, home)).some(s => s.name === 'gitplug:hi'));
  const sp = await installPlugin('subplug@yerel', home);
  assert.equal(sp.version, '0.3.0');
  assert.deepEqual((await fs.readdir(sp.root)).sort(), ['.claude-plugin', 'commands'], 'yalnız alt klasör');

  // ---------- hatalar: iz bırakmaz ----------
  await assert.rejects(installPlugin('npmplug@yerel', home), /npm/);
  await assert.rejects(installPlugin('kacak@yerel', home), /dışında/);
  await assert.rejects(installPlugin('yok@yerel', home), /bulunamadı/);
  await assert.rejects(installPlugin('yokpazar', home), /bulunamadı/);
  assert.deepEqual(
    (await fs.readdir(path.join(pdir, 'cache'))).filter(f => f.startsWith('.yeni')),
    [],
    'yarım kurulum kalmaz',
  );

  // ---------- kapat / aç ----------
  await setPluginEnabled('demo@yerel', false, home);
  assert.ok(!(await loadSkills(null, home)).some(s => s.name.startsWith('demo:')));
  assert.ok(!(await loadAgents(null, home)).some(a => a.name === 'demo:rev'));
  assert.equal((await loadHooks(tmp, home)).hooks.filter(h => h.env).length, 0);
  assert.ok(!(await syncMcp(null, userMcp, () => false, home)).some(s => s.name === 'plugin_demo_srv'), 'kapanınca MCP sunucusu da kalkar');
  // proje ayarı kullanıcınınkini ezer
  await write(path.join(tmp, '.claude', 'settings.local.json'), { enabledPlugins: { 'demo@yerel': true } });
  assert.ok((await loadSkills(tmp, home)).some(s => s.name === 'demo:greet'));
  await fs.rm(path.join(tmp, '.claude'), { recursive: true });
  await setPluginEnabled('demo@yerel', true, home);
  assert.ok((await installedPlugins(null, home)).find(x => x.id === 'demo@yerel')!.enabled);

  // ---------- güncelleme: yeni sürüm eskisini siler ----------
  await write(path.join(demo, '.claude-plugin', 'plugin.json'), { name: 'demo', version: '1.3.0' });
  const p2 = await installPlugin('demo@yerel', home);
  assert.equal(p2.version, '1.3.0');
  assert.ok(!(await exists(p.root)) && (await exists(p2.root)));
  const e2 = (await read(path.join(pdir, 'installed_plugins.json'))).plugins['demo@yerel'];
  assert.equal(e2.length, 1);
  assert.equal(e2[0].installedAt, installed.plugins['demo@yerel'][0].installedAt, 'ilk kurulum tarihi korunur');

  // ---------- kaldır ----------
  await uninstallPlugin('demo@yerel', home);
  assert.ok(!(await exists(p2.root)));
  assert.equal((await read(path.join(pdir, 'installed_plugins.json'))).plugins['demo@yerel'], undefined);
  us = await read(path.join(home, '.claude', 'settings.json'));
  assert.equal(us.model, 'opus');
  assert.deepEqual(us.enabledPlugins, { 'baska@pazar': false, 'inline@yerel': true, 'gitplug@yerel': true, 'subplug@yerel': true });
  assert.ok(!(await loadSkills(null, home)).some(s => s.name.startsWith('demo:')));

  // ---------- git pazar yeri: ekle, güncelle, kaldır ----------
  const remote = path.join(tmp, 'remote');
  await write(path.join(remote, '.claude-plugin', 'marketplace.json'), { name: 'uzak', plugins: [{ name: 'a', source: './a' }] });
  await write(path.join(remote, 'a', 'commands', 'a.md'), 'A');
  git(remote, 'init', '-q', '-b', 'main');
  git(remote, 'add', '-A');
  git(remote, 'commit', '-qm', '1');
  assert.equal(await addMarketplace(pathToFileURL(remote).href, home), 'uzak');
  known = await read(path.join(pdir, 'known_marketplaces.json'));
  assert.equal(known.uzak.installLocation, path.join(pdir, 'marketplaces', 'uzak'));
  assert.deepEqual(known.uzak.source, { source: 'git', url: pathToFileURL(remote).href });
  await write(path.join(remote, '.claude-plugin', 'marketplace.json'), {
    name: 'uzak',
    plugins: [
      { name: 'a', source: './a' },
      { name: 'b', source: './a' },
    ],
  });
  git(remote, 'commit', '-qam', '2');
  await updateMarketplace('uzak', home);
  markets = await listMarketplaces(home);
  assert.deepEqual(
    markets.find(m => m.name === 'uzak')!.plugins.map(x => x.name),
    ['a', 'b'],
  );
  await installPlugin('a@uzak', home);
  await removeMarketplace('uzak', home);
  assert.ok(!(await exists(path.join(pdir, 'marketplaces', 'uzak'))), 'klon silinir');
  assert.ok(
    (await installedPlugins(null, home)).some(x => x.id === 'a@uzak'),
    'kurulu plugin kalır',
  );
  await removeMarketplace('yerel', home);
  assert.ok(await exists(mk), 'yerel klasöre dokunulmaz');
  await assert.rejects(updateMarketplace('yerel', home), /yok/);
  assert.deepEqual(await fs.readdir(path.join(pdir, 'marketplaces')), [], 'geçici klon kalmaz');

  // ---------- gerçek depo (yalnız okuma) ----------
  const real = await installedPlugins(null);
  const pony = real.find(x => x.id === 'ponytail@ponytail');
  if (pony) {
    const ev = Object.assign({}, ...(await pluginHookConfigs(pony)));
    assert.ok(ev.SessionStart && JSON.stringify(ev).includes(fwd(pony.root)), 'ponytail hook yolu yerine konur');
    console.log(`gerçek: ${real.map(x => `${x.id}${x.enabled ? '' : ' (kapalı)'}`).join(', ')} · ponytail ${pony.version}: ${Object.keys(ev).join(', ')}`);
  }

  // ---------- resmi pazar yerinin kopyası ----------
  const official = path.join(os.homedir(), '.claude', 'plugins', 'marketplaces', 'claude-plugins-official');
  if (await exists(official)) {
    const copy = path.join(tmp, 'official');
    await fs.cp(official, copy, { recursive: true, filter: f => path.basename(f) !== '.git' });
    assert.equal(await addMarketplace(copy, home), 'claude-plugins-official');
    for (const id of ['commit-commands', 'feature-dev', 'csharp-lsp', 'pyright-lsp']) await installPlugin(`${id}@claude-plugins-official`, home);
    const sk = (await loadSkills(null, home)).map(s => s.name);
    assert.ok(sk.includes('commit-commands:commit'), sk.join(','));
    const ag = (await loadAgents(null, home)).map(a => a.name);
    assert.ok(ag.includes('feature-dev:code-explorer'), ag.join(','));
    const inst = await installedPlugins(null, home);
    const extra = Object.assign({}, ...(await Promise.all(inst.filter(x => x.enabled).map(pluginLspServers))));
    const servers = lspServers('', extra).servers;
    assert.ok(servers['plugin:csharp-lsp:csharp-ls'], Object.keys(servers).join(','));
    assert.ok(!Object.keys(servers).some(k => k.startsWith('plugin:pyright-lsp')), 'pyright varsayılanlarda var');
    console.log(
      `resmi: ${(await listMarketplaces(home)).find(m => m.name === 'claude-plugins-official')!.plugins.length} plugin; kurulan komutlar: ${sk.filter(s => s.startsWith('commit-commands:')).join(', ')}`,
    );
  }
  console.log('plugins.check: hepsi geçti');
} finally {
  closeMcp();
  await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
}
