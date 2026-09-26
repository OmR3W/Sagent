// Çalıştır: node electron/agent/mcp.check.ts  (gerçek bir stdio MCP sunucusu başlatır)
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { closeMcp, mcpTool, mcpToolDefs, syncMcp } from './mcp.ts';

const SERVER = `
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
const s = new McpServer({ name: 'test', version: '1.0.0' });
s.registerTool('echo', { description: 'Echo', inputSchema: { text: z.string() }, annotations: { readOnlyHint: true } },
  async ({ text }) => ({ content: [{ type: 'text', text: process.env.GREETING + ' ' + text }] }));
s.registerTool('write', { description: 'Write', inputSchema: {} }, async () => ({ content: [], isError: true }));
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

  approved.add(st.echo.approvalKey!);
  approved.add(st.broken.approvalKey!);
  st = byName(await syncMcp(dir, userFile, k => approved.has(k)));
  assert.equal(st.echo.state, 'connected', st.echo.error);
  assert.deepEqual(st.echo.tools, ['echo', 'write']);
  assert.equal(st.broken.state, 'failed');
  assert.match(st.broken.error ?? '', /ENOENT|not found|not recognized|bulunamad/i);

  assert.deepEqual(mcpToolDefs('default').map(t => t.name), ['mcp__echo__echo', 'mcp__echo__write']);
  assert.deepEqual(mcpToolDefs('plan').map(t => t.name), ['mcp__echo__echo'], 'plan modunda sadece salt-okunur');
  assert.equal((mcpToolDefs('default')[0].parameters as any).$schema, undefined);
  const r = await mcpTool('mcp__echo__echo')!.run({ text: 'hi' }, new AbortController().signal, 10);
  assert.deepEqual(r, { text: 'merhaba hi', isError: false }, '${VAR:-varsayılan} açılır');
  assert.equal((await mcpTool('mcp__echo__write')!.run({}, new AbortController().signal, 10)).isError, true);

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
