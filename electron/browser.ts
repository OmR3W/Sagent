// Gömülü tarayıcı: renderer'daki <webview> misafiri main'de sürülür (ajanın browser aracı + tasarım modu öğe seçici).
import { nativeImage, protocol, session, type BrowserWindow, type WebContents } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PickedElement } from '../src/types.ts';
import { isInside, type BrowserAccess } from './agent/tools.ts';
import { t } from './i18n.ts';
import { PREVIEW_SCHEME, previewPath, previewUrl } from './preview.ts';

const PARTITION = 'persist:sagent-browser';

// ---------- Canlı HTML önizleme (sagent-preview://) ----------

const previewRoots = new Set<string>();
/** Önizleme adresinin servis edebileceği klasörler: açık proje kökleri, ajan sohbetinin klasörleri. ponytail: oturum boyunca yalnız büyür. */
export const allowPreview = (roots: string[]) => {
  for (const r of roots) previewRoots.add(path.resolve(r));
};

/** app ready'den önce çağrılmalı: standart+güvenli şema olunca ES modülleri, fetch ve göreli yollar http'deki gibi çalışır. */
export function registerPreviewScheme() {
  protocol.registerSchemesAsPrivileged([
    { scheme: PREVIEW_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  ]);
}

const MIME: Record<string, string> = {
  '.html': 'text/html',
  '.htm': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

async function servePreview(req: Request): Promise<Response> {
  let p = previewPath(req.url);
  const ref = req.headers.get('referer');
  // İnternetteki bir sayfa bu adresle diskteki dosyaları yükleyemesin; yalnız izinli klasörler.
  if (!p || (ref && !ref.startsWith(`${PREVIEW_SCHEME}:`)) || ![...previewRoots].some(r => isInside(r, p!))) return new Response('Forbidden', { status: 403 });
  try {
    if ((await fs.promises.stat(p)).isDirectory()) p = path.join(p, 'index.html');
    const body = await fs.promises.readFile(p);
    const type = MIME[path.extname(p).toLowerCase()] ?? 'application/octet-stream';
    return new Response(body, { headers: { 'content-type': /^text\/|json|svg/.test(type) ? `${type}; charset=utf-8` : type, 'cache-control': 'no-store' } });
  } catch {
    return new Response(`Not found: ${p}`, { status: 404 });
  }
}

/** Açık önizleme sayfasının klasörü değişince panel yenilenir (ajan ya da kullanıcı düzenlemesi; worktree sohbetleri dahil). */
let pageWatch: { dir: string; w: fs.FSWatcher } | null = null;
function watchPage(g: WebContents) {
  const p = previewPath(g.getURL());
  const dir = p && (fs.statSync(p, { throwIfNoEntry: false })?.isDirectory() ? p : path.dirname(p));
  if (pageWatch && pageWatch.dir === dir) return;
  pageWatch?.w.close();
  pageWatch = null;
  if (!dir) return;
  let timer: NodeJS.Timeout | undefined;
  try {
    const w = fs.watch(dir, { recursive: true }, (_ev, f) => {
      if (f && /(^|[\\/])(node_modules|\.git)([\\/]|$)/.test(f)) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!g.isDestroyed() && previewPath(g.getURL())) g.reload();
      }, 200);
    });
    w.on('error', () => {
      w.close();
      if (pageWatch?.w === w) pageWatch = null;
    });
    pageWatch = { dir, w };
  } catch {
    /* izlenemeyen klasör: elle yenilenir */
  }
}

/** Dosyayı tarayıcı panelinde önizleme adresiyle açar (kullanıcı: editördeki Önizle, URL çubuğuna yol, sohbetteki bağlantı).
 *  http(s) adresi doğrudan açılır; file: ve sagent-preview: adresi dosya yoluna çevrilir. */
export async function openPreview(target: string) {
  if (/^https?:/i.test(target)) {
    const g = await show();
    await g.loadURL(target).catch(() => {});
    return;
  }
  const abs = path.resolve(/^file:/i.test(target) ? fileURLToPath(target) : (previewPath(target) ?? target));
  if (![...previewRoots].some(r => isInside(r, abs))) allowPreview([path.dirname(abs)]); // kullanıcı bu dosyayı kendisi seçti
  const g = await show();
  await g.loadURL(previewUrl(abs)).catch(() => {}); // hata sayfası panelde görünür
}

let win: BrowserWindow | null = null;
let guest: WebContents | null = null;
const waiters: ((g: WebContents) => void)[] = [];
const logs: string[] = [];
let logRead = 0;
const LOG_KEEP = 300;

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function pushLog(line: string) {
  logs.push(line);
  if (logs.length > LOG_KEEP) {
    logs.shift();
    logRead = Math.max(0, logRead - 1);
  }
}

export function setupBrowser(w: BrowserWindow) {
  win = w;
  const ses = session.fromPartition(PARTITION);
  if (!ses.protocol.isProtocolHandled(PREVIEW_SCHEME)) ses.protocol.handle(PREVIEW_SCHEME, servePreview);
  w.webContents.on('will-attach-webview', (e, prefs, params) => {
    delete prefs.preload;
    Object.assign(prefs, { nodeIntegration: false, contextIsolation: true, sandbox: true });
    params.partition = PARTITION; // uygulamanın oturumundan ayrı çerezler
    if (params.src && !/^(https?:|about:blank)/.test(params.src)) e.preventDefault();
  });
  w.webContents.on('did-attach-webview', (_e, g) => {
    guest = g;
    logs.length = 0;
    logRead = 0;
    g.on('console-message', m => pushLog(`[${m.level}] ${m.message}${m.sourceId ? ` (${m.sourceId}:${m.lineNumber})` : ''}`));
    g.on('did-fail-load', (_e, code, desc, url, isMain) => {
      if (isMain && code !== -3) pushLog(`[load-error] ${desc} (${code}) ${url}`);
    });
    g.setWindowOpenHandler(({ url }) => {
      if (/^(https?|sagent-preview):/.test(url)) void g.loadURL(url);
      return { action: 'deny' };
    }); // açılır pencere yok: aynı panelde
    g.on('did-navigate', () => watchPage(g));
    g.once('destroyed', () => {
      if (guest === g) guest = null;
      pageWatch?.w.close();
      pageWatch = null;
    });
    for (const f of waiters.splice(0)) f(g);
  });
}

/** Paneli gösterir (kullanıcı ajanın ne yaptığını görsün) ve misafiri döndürür; panel hiç açılmadıysa bağlanmasını bekler. */
async function show(): Promise<WebContents> {
  if (!win || win.isDestroyed()) throw new Error(t('Uygulama penceresi yok.'));
  win.webContents.send('browser-show');
  if (guest && !guest.isDestroyed()) return guest;
  return new Promise((res, rej) => {
    const timer = setTimeout(() => rej(new Error(t('Tarayıcı paneli açılamadı.'))), 10_000);
    waiters.push(g => {
      clearTimeout(timer);
      res(g);
    });
  });
}

/** Tıklama/yazmadan sonra sayfanın oturması: gezinme başladıysa bitmesi beklenir. */
async function settle(g: WebContents) {
  await sleep(300);
  if (!g.isLoading()) return;
  await new Promise<void>(res => {
    const t = setTimeout(done, 10_000);
    function done() {
      clearTimeout(t);
      g.off('did-stop-loading', done);
      res();
    }
    g.on('did-stop-loading', done);
  });
}

const call = (fn: string, ...args: unknown[]) => `(${fn})(${args.map(a => JSON.stringify(a)).join(',')})`;

// Sayfada çalışan betikler: String.raw (kaçışlar olduğu gibi kalsın); içlerinde ${ kullanılmaz.
const SNAPSHOT = String.raw`() => {
  document.querySelectorAll('[data-sagent-ref]').forEach(e => e.removeAttribute('data-sagent-ref'));

  const sel = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[role=switch],[contenteditable=""],[contenteditable=true],[onclick]';
  const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
  const items = [];
  let n = 0;
  for (const el of document.querySelectorAll(sel)) {
    const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
    if (!r.width || !r.height || cs.visibility === 'hidden' || cs.display === 'none') continue;
    if (++n > 300) break;
    el.setAttribute('data-sagent-ref', n);
    const tag = el.tagName.toLowerCase(), field = tag === 'input' || tag === 'textarea' || tag === 'select';
    const role = el.getAttribute('role') || (tag === 'a' ? 'link' : tag === 'input' ? (el.type || 'text') : tag);
    const name = clean(el.getAttribute('aria-label') || (field ? (el.labels && el.labels[0] && el.labels[0].innerText) || el.placeholder || el.name : el.innerText) || el.title || el.getAttribute('alt')).slice(0, 80);
    let extra = '';
    if (field && el.value && el.type !== 'password') extra += ' value="' + clean(el.value).slice(0, 60) + '"';
    if (el.checked) extra += ' checked';
    if (el.disabled) extra += ' disabled';
    if (tag === 'a') extra += ' -> ' + el.getAttribute('href').slice(0, 80);
    items.push('[' + n + '] ' + role + ' "' + name + '"' + extra);
  }
  const text = document.body ? document.body.innerText.replace(/\n{3,}/g, '\n\n').trim() : '';
  return { url: location.href, title: document.title, items, text };
}`;

const LOCATE = String.raw`(ref, focus) => {
  const el = document.querySelector('[data-sagent-ref="' + ref + '"]');
  if (!el) return null;
  el.scrollIntoView({ block: 'center', inline: 'center' });
  if (focus) {
    el.focus();
    if (typeof el.select === 'function') el.select();
    else if (el.isContentEditable) document.execCommand('selectAll');
  }
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
}`;

const PICK = String.raw`() => new Promise(resolve => {
  const box = document.createElement('div'), tip = document.createElement('div');
  box.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483647;outline:2px solid #4f8cff;background:rgba(79,140,255,.15)';
  tip.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483647;font:12px monospace;background:#1e1e1e;color:#fff;padding:2px 6px;border-radius:3px';
  document.documentElement.append(box, tip);
  let cur = null;
  const label = el => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + [...el.classList].slice(0, 2).map(c => '.' + c).join('');
  const move = e => {
    cur = e.target;
    const r = cur.getBoundingClientRect();
    Object.assign(box.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
    Object.assign(tip.style, { left: r.left + 'px', top: Math.max(0, r.top - 20) + 'px' });
    tip.textContent = label(cur) + '  ' + Math.round(r.width) + '×' + Math.round(r.height);
  };
  const path = el => {
    const parts = [];
    for (let e = el; e && e.nodeType === 1 && parts.length < 6; e = e.parentElement) {
      if (e.id) { parts.unshift('#' + CSS.escape(e.id)); break; }
      let s = e.tagName.toLowerCase() + [...e.classList].slice(0, 2).map(c => '.' + CSS.escape(c)).join('');
      const same = e.parentElement ? [...e.parentElement.children].filter(c => c.tagName === e.tagName) : [];
      if (same.length > 1) s += ':nth-of-type(' + (same.indexOf(e) + 1) + ')';
      parts.unshift(s);
    }
    return parts.join(' > ');
  };
  const done = el => {
    removeEventListener('mousemove', move, true); removeEventListener('click', click, true); removeEventListener('keydown', key, true);
    box.remove(); tip.remove(); delete window.__sagentPickCancel;
    if (!el) return resolve(null);
    const cs = getComputedStyle(el), r = el.getBoundingClientRect(), styles = {};
    for (const k of ['display', 'position', 'width', 'height', 'margin', 'padding', 'color', 'background-color', 'font-family', 'font-size', 'font-weight', 'line-height', 'border', 'border-radius', 'gap', 'flex-direction', 'justify-content', 'align-items']) styles[k] = cs.getPropertyValue(k);
    resolve({ url: location.href, selector: path(el), tag: el.tagName.toLowerCase(), text: (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 200), html: el.outerHTML.slice(0, 4000), styles, rect: { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) } });
  };
  const click = e => { e.preventDefault(); e.stopPropagation(); done(e.target); };
  const key = e => { if (e.key === 'Escape') { e.preventDefault(); done(null); } };
  window.__sagentPickCancel = () => done(null);
  addEventListener('mousemove', move, true); addEventListener('click', click, true); addEventListener('keydown', key, true);
})`;

async function snapshot(g: WebContents, cap: number): Promise<string> {
  const s = (await g.executeJavaScript(call(SNAPSHOT))) as { url: string; title: string; items: string[]; text: string };
  const head = `URL: ${s.url}\nTitle: ${s.title || '(none)'}\n\nInteractive elements (ref for click/type):\n${s.items.join('\n') || '(none)'}\n\nPage text:\n`;
  const room = Math.max(1000, cap - head.length);
  return head + (s.text.length > room ? `${s.text.slice(0, room)}\n… [page text truncated; use eval to read specific parts]` : s.text || '(empty)');
}

async function shot(g: WebContents, rect?: PickedElement['rect']): Promise<string> {
  let img = await g.capturePage(rect && { x: Math.max(0, rect.x), y: Math.max(0, rect.y), width: Math.max(1, rect.width), height: Math.max(1, rect.height) });
  // webview zemini saydam (panelde beyaz üstünde görünür); JPEG'de siyaha dönmesin diye beyazla birleştir (BGRA, önçarpımlı).
  const scaleFactor = img.getScaleFactors()[0] ?? 1,
    px = img.toBitmap({ scaleFactor });
  for (let i = 0; i < px.length; i += 4) {
    const a = px[i + 3];
    if (a < 255) {
      for (let c = i; c < i + 3; c++) px[c] = Math.min(255, px[c] + 255 - a);
      px[i + 3] = 255;
    }
  }
  img = nativeImage.createFromBitmap(px, { ...img.getSize(scaleFactor), scaleFactor });
  if (img.getSize().width > 1280) img = img.resize({ width: 1280 });
  return `data:image/jpeg;base64,${img.toJPEG(70).toString('base64')}`;
}

/** Sayfa betiği süre ya da iptalle kesilir (hiç bitmeyen bir eval ajanı kilitlemesin). */
function withTimeout<T>(p: Promise<T>, signal: AbortSignal, ms = 30_000): Promise<T> {
  return new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error(`Timed out after ${ms / 1000}s.`)), ms);
    const abort = () => rej(new Error('Interrupted.'));
    signal.addEventListener('abort', abort, { once: true });
    p.then(res, rej).finally(() => {
      clearTimeout(t);
      signal.removeEventListener('abort', abort);
    });
  });
}

async function run(a: Record<string, any>, signal: AbortSignal, cap: number, vision: boolean) {
  const g = await show();
  const fail = (text: string) => ({ text, isError: true, summary: text.split('\n')[0].slice(0, 80) });
  switch (a.action) {
    case 'open': {
      const url = a.path ? previewUrl(String(a.path)) : String(a.url);
      try {
        await withTimeout(g.loadURL(url), signal);
      } catch (e) {
        return fail(
          `Could not load ${a.path ?? a.url}: ${(e as Error).message}.${a.path ? '' : ' If it is your dev server, check that it is running (bash_output).'}`,
        );
      }
      const live = a.path ? '\n(Live preview: the panel reloads by itself when files in this folder change. Check console for errors.)' : '';
      return { text: (await snapshot(g, cap)) + live, summary: g.getTitle() || String(a.path ?? a.url) };
    }
    case 'snapshot':
      return { text: await snapshot(g, cap), summary: g.getTitle() || g.getURL() };
    case 'click':
    case 'type': {
      if (a.ref === undefined) return fail(`${a.action} needs ref (an element number from the snapshot).`);
      const pt = (await g.executeJavaScript(call(LOCATE, Number(a.ref), a.action === 'type'))) as { x: number; y: number } | null;
      if (!pt) return fail(`No element with ref ${a.ref} on the page; take a new snapshot.`);
      g.focus();
      if (a.action === 'click') {
        g.sendInputEvent({ type: 'mouseMove', x: pt.x, y: pt.y });
        g.sendInputEvent({ type: 'mouseDown', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
        g.sendInputEvent({ type: 'mouseUp', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
      } else {
        const text = String(a.text ?? '');
        if (text)
          await g.insertText(text); // seçili değerin yerine
        else {
          g.sendInputEvent({ type: 'keyDown', keyCode: 'Backspace' });
          g.sendInputEvent({ type: 'keyUp', keyCode: 'Backspace' });
        }
        if (a.submit) {
          g.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
          g.sendInputEvent({ type: 'char', keyCode: '\r' });
          g.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
        }
      }
      await settle(g);
      return {
        text: await snapshot(g, cap),
        summary: a.action === 'click' ? t('[{0}] tıklandı', a.ref) : t('[{0}] yazıldı{1}', a.ref, a.submit ? ' + Enter' : ''),
      };
    }
    case 'console': {
      const fresh = logs.slice(logRead);
      logRead = logs.length;
      return { text: fresh.join('\n') || '(no new console messages)', summary: `${fresh.length} mesaj` };
    }
    case 'eval': {
      if (!a.script) return fail('eval needs script.');
      try {
        // Dolaylı eval: const/let her çağrıya özel kalır (ikinci "const set" çakışmaz), sayfanın globalleri görünür,
        // hata gerçek mesajıyla döner (Electron yalnız "Script failed to execute" der).
        const r = (await withTimeout(
          g.executeJavaScript(
            `(async () => { try { return { v: await (0, eval)(${JSON.stringify(String(a.script))}) } } catch (e) { return { err: e instanceof Error ? e.name + ': ' + e.message : String(e) } } })()`,
            true,
          ),
          signal,
        )) as { v?: unknown; err?: string };
        if (r.err) return fail(`${r.err}\n(The page itself is unchanged; fix the script and try again.)`);
        const v = r.v;
        const text = v === undefined ? 'undefined' : typeof v === 'string' ? v : (JSON.stringify(v, null, 2) ?? String(v));
        return { text: text.length > cap ? `${text.slice(0, cap)}\n… [truncated]` : text, summary: text.split('\n')[0].slice(0, 80) };
      } catch (e) {
        return fail((e as Error).message);
      }
    }
    case 'screenshot':
      if (!vision) return fail('Screenshots are off (the model is not set up for images); use snapshot.');
      await sleep(200); // panel gizliyken yeni gösterildiyse önce boyansın
      return { text: `Screenshot of ${g.getURL()}`, image: await shot(g), summary: t('ekran görüntüsü') };
    default:
      return fail(`Unknown action "${a.action}".`);
  }
}

/** roots: sohbetin kök + ek klasörleri; önizleme adresi bunların içini servis eder. */
export const browserAccess = (vision: boolean, roots: string[]): BrowserAccess => ({
  vision,
  run: (a, signal, cap) => {
    if (a.path) allowPreview(roots);
    return run(a, signal, cap, vision);
  },
});

/** Tasarım modu: kullanıcı sayfada bir öğeye tıklayana (Esc/iptal = null) kadar bekler. */
export async function pickElement(vision: boolean): Promise<PickedElement | null> {
  if (!guest || guest.isDestroyed()) return null;
  const g = guest;
  g.focus();
  const el = (await g.executeJavaScript(call(PICK), true)) as PickedElement | null;
  if (el && vision && el.rect.width && el.rect.height) el.image = await shot(g, el.rect);
  return el;
}

export function cancelPick() {
  if (guest && !guest.isDestroyed()) void guest.executeJavaScript('window.__sagentPickCancel?.()').catch(() => {});
}
