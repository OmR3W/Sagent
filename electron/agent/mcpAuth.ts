// Uzak (HTTP/SSE) MCP sunucuları için OAuth, Claude Code gibi: giriş tarayıcıda yapılır, yetki kodu
// localhost'taki geçici geri dönüş adresine gelir; token'lar userData/mcp-auth.json'da şifreli durur.
// Arka planda bağlanırken tarayıcı açılmaz: kayıtlı token yoksa ya da yenilenemiyorsa sunucu "giriş gerekli" olur.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { auth, type OAuthClientProvider, type OAuthDiscoveryState } from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { t } from '../i18n.ts';

/** Dinamik istemci kaydı desteklemeyen sunucular için önceden kaydedilmiş istemci (Claude Code: --client-id, --callback-port). */
export interface OAuthConfig {
  clientId?: string;
  clientSecret?: string;
  callbackPort?: number;
}

interface AuthData {
  client?: OAuthClientInformationMixed;
  /** İstemcinin kaydedildiği geri dönüş adresi; port değişirse yeniden kayıt gerekir. */
  redirectUrl?: string;
  tokens?: OAuthTokens;
  verifier?: string;
  discovery?: OAuthDiscoveryState;
}

export class NeedsAuthError extends Error {
  constructor() {
    super(t('Giriş gerekli: Ayarlar → MCP → Giriş yap'));
  }
}

let store: { file: string; encrypt(s: string): string; decrypt(s: string): string } | undefined;
let writing: Promise<unknown> = Promise.resolve();

export function setMcpAuthStore(s: typeof store) {
  store = s;
}

export const authKey = (server: string, url: string) => `${server}|${url}`;

async function readAll(): Promise<Record<string, string>> {
  if (!store) return {};
  try {
    return JSON.parse(await fs.readFile(store.file, 'utf8'));
  } catch {
    return {};
  }
}

async function read(key: string): Promise<AuthData> {
  const v = (await readAll())[key];
  try {
    return v && store ? JSON.parse(store.decrypt(v)) : {};
  } catch {
    return {};
  }
}

/** Yazmalar sıraya girer (yenileme ve giriş aynı anda dosyaya yazmasın). Depo yoksa (testler) hiçbir şey saklanmaz. */
function update(key: string, fn: (d: AuthData) => AuthData | undefined): Promise<void> {
  const run = writing.then(async () => {
    if (!store) return;
    const all = await readAll();
    const next = fn(await read(key));
    if (next) all[key] = store.encrypt(JSON.stringify(next));
    else delete all[key];
    await fs.writeFile(store.file, JSON.stringify(all, null, 2), { mode: 0o600 });
  });
  writing = run.catch(() => {});
  return run;
}

interface Interactive {
  redirectUrl: string;
  state: string;
  open(url: URL): Promise<void>;
}

/** interactive yoksa arka plan bağlantısı: tarayıcı açılmaz, kayıt yapılmaz; gerekirse NeedsAuthError. */
export function authProvider(key: string, oauth: OAuthConfig | undefined, interactive?: Interactive): OAuthClientProvider {
  const fixed = oauth?.clientId ? { client_id: oauth.clientId, ...(oauth.clientSecret ? { client_secret: oauth.clientSecret } : {}) } : undefined;
  // Arka planda adres sadece yetki URL'si kurulurken kullanılır (o noktada zaten giriş gerekli denir).
  const redirectUrl = interactive?.redirectUrl ?? 'http://localhost/callback';
  const set = (patch: Partial<AuthData>) => update(key, d => ({ ...d, ...patch }));
  return {
    redirectUrl,
    clientMetadata: {
      client_name: 'Sagent',
      redirect_uris: [redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: oauth?.clientSecret ? 'client_secret_post' : 'none',
    },
    state: () => interactive?.state ?? crypto.randomUUID(),
    async clientInformation() {
      if (fixed) return fixed;
      const d = await read(key);
      if (d.client && (!interactive || d.redirectUrl === redirectUrl)) return d.client;
      if (!interactive) throw new NeedsAuthError();
      return undefined; // bu geri dönüş adresiyle yeniden kaydolunur
    },
    saveClientInformation: client => set({ client, redirectUrl }),
    tokens: async () => (await read(key)).tokens,
    saveTokens: tokens => set({ tokens }),
    async redirectToAuthorization(url) {
      if (!interactive) throw new NeedsAuthError();
      await interactive.open(url);
    },
    saveCodeVerifier: verifier => set({ verifier }),
    async codeVerifier() {
      const v = (await read(key)).verifier;
      if (!v) throw new Error(t('PKCE doğrulayıcısı bulunamadı; girişi yeniden başlat.'));
      return v;
    },
    invalidateCredentials: scope => update(key, d => (scope === 'all' ? undefined : { ...d, [scope]: undefined })),
    saveDiscoveryState: discovery => set({ discovery }),
    discoveryState: async () => (await read(key)).discovery,
  };
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

/** localhost geri dönüş sunucusu (IPv4 + varsa IPv6). Sadece state'i tutan istek sonucu belirler. */
async function callbackServer(port: number, fallback: boolean, state: string) {
  let settle!: (r: { code?: string; error?: string }) => void;
  const result = new Promise<{ code?: string; error?: string }>(r => (settle = r));
  const handler: http.RequestListener = (req, res) => {
    const p = new URL(req.url ?? '/', 'http://localhost').searchParams;
    if (!req.url?.startsWith('/callback') || p.get('state') !== state) {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end(t('Geçersiz istek'));
      return;
    }
    const error = p.get('error') ? [p.get('error'), p.get('error_description')].filter(Boolean).join(': ') : p.get('code') ? undefined : 'yetki kodu gelmedi';
    res.writeHead(error ? 400 : 200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(
      `<!doctype html><meta charset="utf-8"><title>Sagent</title><p style="font:16px system-ui;margin:40px">${
        error ? t('Giriş başarısız: {0}', escapeHtml(error)) : t("Giriş tamamlandı. Bu sekmeyi kapatıp Sagent'a dönebilirsin.")
      }</p>`,
    );
    settle(error ? { error } : { code: p.get('code')! });
  };
  const open: http.Server[] = [];
  const listen = async (p: number, host: string) => {
    const s = http.createServer(handler);
    await new Promise<void>((ok, fail) => {
      s.once('error', fail);
      s.listen(p, host, ok);
    });
    open.push(s);
    return (s.address() as AddressInfo).port;
  };
  let actual: number;
  try {
    actual = await listen(port, '127.0.0.1');
  } catch (e) {
    if (!fallback || !port) throw new Error(t('Geri dönüş portu {0} açılamadı: {1}', port, (e as Error).message));
    actual = await listen(0, '127.0.0.1'); // önceki port dolu: yeni portla istemci yeniden kaydolur
  }
  await listen(actual, '::1').catch(() => {}); // localhost IPv6'ya çözülürse; IPv6 yoksa sadece IPv4
  return {
    port: actual,
    result,
    close() {
      for (const s of open) {
        s.close();
        s.closeAllConnections();
      }
    },
  };
}

/** Tarayıcıda giriş yapılır, gelen yetki koduyla token alınıp saklanır. */
export async function loginOAuth(
  key: string,
  serverUrl: string,
  oauth: OAuthConfig | undefined,
  openUrl: (url: string) => unknown,
  signal?: AbortSignal,
  timeoutMs = 300_000,
): Promise<void> {
  if (!store) throw new Error(t('MCP giriş deposu yapılandırılmadı.'));
  const prev = (await read(key)).redirectUrl;
  const state = crypto.randomUUID();
  const cb = await callbackServer(oauth?.callbackPort ?? (prev ? Number(new URL(prev).port) || 0 : 0), !oauth?.callbackPort, state);
  let timer: NodeJS.Timeout | undefined;
  try {
    const provider = authProvider(key, oauth, {
      redirectUrl: `http://localhost:${cb.port}/callback`,
      state,
      async open(url) {
        // Adres sunucunun meta verisinden gelir: tarayıcı dışında bir şey (dosya, özel protokol) açtırılmasın.
        if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error(t('Geçersiz yetkilendirme adresi: {0}', url.href));
        await openUrl(url.href);
      },
    });
    if ((await auth(provider, { serverUrl })) === 'AUTHORIZED') return; // geçerli token zaten varmış
    const r = await Promise.race([
      cb.result,
      new Promise<never>((_, fail) => {
        timer = setTimeout(() => fail(new Error(t('Giriş zaman aşımına uğradı.'))), timeoutMs);
      }),
      new Promise<never>((_, fail) => {
        if (signal?.aborted) fail(new Error(t('Giriş iptal edildi.')));
        signal?.addEventListener('abort', () => fail(new Error(t('Giriş iptal edildi.'))), { once: true });
      }),
    ]);
    if (r.error) throw new Error(t('Giriş başarısız: {0}', r.error));
    if ((await auth(provider, { serverUrl, authorizationCode: r.code })) !== 'AUTHORIZED') throw new Error(t('Token alınamadı.'));
  } finally {
    clearTimeout(timer);
    cb.close();
  }
}

export const logoutOAuth = (key: string) => update(key, () => undefined);
export const hasOAuthTokens = async (key: string) => !!(await read(key)).tokens;
