// Çalıştır: node electron/agent/mcpAuth.check.ts  (gerçek OAuth yetkilendirme sunucusu + token korumalı MCP sunucusu)
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
// @ts-expect-error express tür paketi kurulu değil; sadece bu testte kullanılıyor
import express from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  createOAuthMetadata,
  getOAuthProtectedResourceMetadataUrl,
  mcpAuthMetadataRouter,
  mcpAuthRouter,
} from '@modelcontextprotocol/sdk/server/auth/router.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { InvalidGrantError, InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { DemoInMemoryAuthProvider } from '@modelcontextprotocol/sdk/examples/server/demoInMemoryOAuthProvider.js';
import { closeMcp, loginMcp, logoutMcp, mcpTool, syncMcp } from './mcp.ts';
import { setMcpAuthStore } from './mcpAuth.ts';

/** Demo sağlayıcı + yenileme token'ı. */
class TestProvider extends DemoInMemoryAuthProvider {
  refreshes = 0;
  refreshTokens = new Map<string, string>();
  async exchangeAuthorizationCode(client: any, code: string, verifier?: string) {
    const r = await super.exchangeAuthorizationCode(client, code, verifier);
    const refresh_token = randomUUID();
    this.refreshTokens.set(refresh_token, client.client_id);
    return { ...r, refresh_token };
  }
  async exchangeRefreshToken(client: any, refreshToken: string) {
    if (this.refreshTokens.get(refreshToken) !== client.client_id) throw new InvalidGrantError('refresh token geçersiz');
    this.refreshes++;
    const token = randomUUID();
    tokens().set(token, { token, clientId: client.client_id, scopes: [], expiresAt: Date.now() + 3600_000, type: 'access' });
    return { access_token: token, token_type: 'bearer', expires_in: 3600, refresh_token: refreshToken };
  }
}

// Demo sağlayıcının iç durumu (private alanlar):
const tokens = () => (provider as any).tokens as Map<string, { token: string; clientId: string; scopes: string[]; expiresAt: number; type?: string }>;
const clientCount = () => ((provider.clientsStore as any).clients as Map<string, unknown>).size;

const listen = (app: express.Express) =>
  new Promise<{ server: http.Server; url: URL }>(r => {
    const server = http
      .createServer(app)
      .listen(0, '127.0.0.1', () => r({ server, url: new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}`) }));
  });
const freePort = () =>
  new Promise<number>(r => {
    const s = http.createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as AddressInfo).port;
      s.close(() => r(p));
    });
  });

// ---------- yetkilendirme sunucusu ----------
const provider = new TestProvider();
const authApp = express();
const A = await listen(authApp);
authApp.use(express.json(), express.urlencoded());
authApp.use(mcpAuthRouter({ provider, issuerUrl: A.url, scopesSupported: ['mcp:tools'] }));

// ---------- korumalı MCP sunucusu ----------
const mcpApp = express();
const M = await listen(mcpApp);
const mcpUrl = new URL('/mcp', M.url);
mcpApp.use(express.json());
mcpApp.use(
  mcpAuthMetadataRouter({
    oauthMetadata: createOAuthMetadata({ provider, issuerUrl: A.url, scopesSupported: ['mcp:tools'] }),
    resourceServerUrl: mcpUrl,
    scopesSupported: ['mcp:tools'],
    resourceName: 'Test',
  }),
);
const verifier = {
  verifyAccessToken: (t: string) =>
    provider.verifyAccessToken(t).catch(() => {
      throw new InvalidTokenError('token geçersiz');
    }),
};
mcpApp.post(
  '/mcp',
  requireBearerAuth({ verifier, requiredScopes: [], resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl) }),
  async (req: any, res: any) => {
    const server = new McpServer({ name: 'secure', version: '1.0.0' });
    server.registerTool('whoami', { description: 'Kim', inputSchema: {} }, async (_args, extra) => ({
      content: [{ type: 'text', text: `client=${extra.authInfo?.clientId}` }],
    }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => {
      transport.close();
      server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  },
);
mcpApp.get('/mcp', (_q: any, res: any) => {
  res.status(405).end();
});
mcpApp.delete('/mcp', (_q: any, res: any) => {
  res.status(405).end();
});

// ---------- istemci tarafı ----------
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sagent-mcpauth-'));
const store = path.join(dir, 'mcp-auth.json');
setMcpAuthStore({ file: store, encrypt: s => `ENC:${Buffer.from(s).toString('base64')}`, decrypt: s => Buffer.from(s.slice(4), 'base64').toString() });
const fixedPort = await freePort();
const userFile = path.join(dir, 'mcp.json');
await fs.writeFile(
  userFile,
  JSON.stringify({
    mcpServers: {
      secure: { type: 'http', url: mcpUrl.href },
      keyed: { type: 'http', url: mcpUrl.href, headers: { Authorization: 'Bearer yanlis' } },
      fixed: { type: 'http', url: mcpUrl.href, oauth: { clientId: 'sabit', callbackPort: fixedPort } },
    },
  }),
);
const sync = async () => Object.fromEntries((await syncMcp(null, userFile, () => true, dir)).map(s => [s.name, s]));
const whoami = async () => (await mcpTool('mcp__secure__whoami')!.run({}, new AbortController().signal, 10)).text;
const opened: string[] = [];
/** Tarayıcı yerine: yetkilendirme sayfası (otomatik onaylar) → geri dönüş adresi. */
const browser = async (url: string) => {
  opened.push(url);
  const r = await fetch(url, { redirect: 'manual' });
  const loc = r.headers.get('location');
  assert.ok(loc, `yönlendirme yok: ${r.status} ${await r.text()}`);
  assert.equal((await fetch(loc)).status, 200);
};
const redirectOf = (url: string) => new URL(new URL(url).searchParams.get('redirect_uri')!);

try {
  // 1) arka planda: giriş gerekli, tarayıcı açılmaz, istemci kaydı yapılmaz; statik anahtarlı sunucuda OAuth denenmez
  let st = await sync();
  assert.equal(st.secure.state, 'needs-auth', st.secure.error);
  assert.match(st.secure.error!, /Giriş gerekli/);
  assert.equal(st.secure.signedIn, false);
  assert.equal(st.keyed.state, 'failed');
  assert.doesNotMatch(st.keyed.error!, /Giriş gerekli/);
  assert.equal(clientCount(), 0, 'arka planda kayıt yok');
  assert.equal(opened.length, 0);

  // 2) giriş: dinamik kayıt + PKCE + kod → token; bağlanır
  await loginMcp('secure', browser);
  assert.equal(opened.length, 1);
  assert.ok(opened[0].startsWith(`${A.url.href}authorize?`), opened[0]);
  assert.equal(redirectOf(opened[0]).hostname, 'localhost');
  assert.equal(clientCount(), 1);
  st = await sync();
  assert.equal(st.secure.state, 'connected', st.secure.error);
  assert.equal(st.secure.signedIn, true);
  assert.match(await whoami(), /^client=[\w-]+$/);
  const stored = await fs.readFile(store, 'utf8');
  assert.ok(stored.includes('ENC:') && !stored.includes('access_token'), 'token şifreli saklanır');

  // 3) yeniden başlatma: kayıtlı token'la, tarayıcısız
  closeMcp();
  assert.equal((await sync()).secure.state, 'connected');
  assert.equal(opened.length, 1);

  // 4) süresi dolan token yenilenir
  for (const t of tokens().values()) t.expiresAt = Date.now() - 1;
  closeMcp();
  assert.equal((await sync()).secure.state, 'connected');
  assert.equal(provider.refreshes, 1, 'refresh_token kullanıldı');
  assert.equal(opened.length, 1);

  // 5) yenileme reddedilirse token silinir, giriş gerekli
  provider.refreshTokens.clear();
  for (const t of tokens().values()) t.expiresAt = Date.now() - 1;
  closeMcp();
  st = await sync();
  assert.equal(st.secure.state, 'needs-auth', st.secure.error);
  assert.equal(st.secure.signedIn, false);

  // 6) yeniden giriş: aynı geri dönüş portu → istemci yeniden kaydolmaz
  await loginMcp('secure', browser);
  assert.equal(redirectOf(opened[1]).port, redirectOf(opened[0]).port);
  assert.equal(clientCount(), 1);
  assert.equal((await sync()).secure.state, 'connected');

  // 7) çıkış: token silinir; port doluysa yeni port + yeni kayıt; sahte state'li istek yok sayılır
  await logoutMcp('secure');
  st = await sync();
  assert.deepEqual([st.secure.state, st.secure.signedIn], ['needs-auth', false]);
  const blocker = http.createServer().listen(Number(redirectOf(opened[1]).port), '127.0.0.1');
  await new Promise(r => blocker.once('listening', r));
  let forged = 0;
  await loginMcp('secure', async url => {
    const cb = redirectOf(url);
    forged = (await fetch(`${cb.origin}/callback?code=sahte&state=yanlis`)).status;
    await browser(url);
  });
  blocker.close();
  assert.equal(forged, 400, 'state tutmayan istek reddedilir');
  assert.notEqual(redirectOf(opened[2]).port, redirectOf(opened[1]).port);
  assert.equal(clientCount(), 2);
  assert.equal((await sync()).secure.state, 'connected');
  assert.match(await whoami(), /^client=/);

  // 8) yetkilendirme sunucusu reddederse hata; iptal edilirse geri dönüş portu kapanır
  await logoutMcp('secure');
  await sync();
  await assert.rejects(
    loginMcp('secure', async url => {
      const u = new URL(url);
      await fetch(`${redirectOf(url).origin}/callback?error=access_denied&error_description=Kullan%C4%B1c%C4%B1+reddetti&state=${u.searchParams.get('state')}`);
    }),
    /Giriş başarısız: access_denied: Kullanıcı reddetti/,
  );
  const ac = new AbortController();
  let cbOrigin = '';
  await assert.rejects(
    loginMcp(
      'secure',
      url => {
        cbOrigin = redirectOf(url).origin;
        setTimeout(() => ac.abort(), 50);
      },
      ac.signal,
    ),
    /iptal/,
  );
  await assert.rejects(fetch(`${cbOrigin}/callback`), 'iptalden sonra port kapalı');

  // 9) önceden kaydedilmiş istemci + sabit geri dönüş portu: dinamik kayıt yapılmaz
  await provider.clientsStore.registerClient({
    client_id: 'sabit',
    redirect_uris: [`http://localhost:${fixedPort}/callback`],
    token_endpoint_auth_method: 'none',
  } as any);
  const clients = clientCount();
  assert.equal((await sync()).fixed.state, 'needs-auth');
  await loginMcp('fixed', browser);
  assert.equal(redirectOf(opened.at(-1)!).port, String(fixedPort));
  assert.equal(new URL(opened.at(-1)!).searchParams.get('client_id'), 'sabit');
  assert.equal((await sync()).fixed.state, 'connected');
  assert.equal((await mcpTool('mcp__fixed__whoami')!.run({}, new AbortController().signal, 10)).text, 'client=sabit');
  assert.equal(clientCount(), clients, 'dinamik kayıt yapılmadı');
} finally {
  closeMcp();
  A.server.close();
  M.server.close();
  A.server.closeAllConnections();
  M.server.closeAllConnections();
  await fs.rm(dir, { recursive: true, force: true });
}
console.log('mcpAuth.check: tamam');
