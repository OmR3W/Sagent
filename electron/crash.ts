// İsteğe bağlı yerel çökme kaydı (Ayarlar → Ajan). Kayıtlar userData/crashes altına yazılır, hiçbir yere gönderilmez.
import fs from 'node:fs';
import path from 'node:path';
import type { App, CrashReporter } from 'electron';

export type CrashContext = { version: string; electron: string; node: string; os: string; provider: string; model: string };

const SECRETS: [RegExp, string][] = [
  [/\b(Bearer)\s+[\w.~+/=-]+/gi, '$1 ***'],
  [/\b(sk-[\w-]{8,}|gh[po]_\w{16,}|github_pat_\w{16,}|xox[abp]-[\w-]{8,})/g, '***'],
  [/\b(api[_-]?key|token|secret|password)(["']?\s*[=:]\s*["']?)[^\s&"',;)]+/gi, '$1$2***'],
];

/** Metindeki anahtar ve belirteçleri maskeler; anahtarın adı kalır. */
export function redact(text: string): string {
  return SECRETS.reduce((s, [re, to]) => s.replace(re, to), text);
}

/** Bir çökme kaydı bloğu: zaman ve tür, sürümler, hata mesajı ve yığın izi (maskelenmiş). */
export function crashEntry(kind: string, message: string, stack: string | undefined, ctx: CrashContext, now = new Date()): string {
  const lines = [
    `=== ${now.toISOString()} ${kind}`,
    `Sagent ${ctx.version} · Electron ${ctx.electron} · Node ${ctx.node} · ${ctx.os} · ${ctx.provider}/${ctx.model}`,
    redact(message),
  ];
  if (stack) lines.push(redact(stack));
  return lines.join('\n') + '\n\n';
}

/** Kaydı günün dosyasına ekler. Aynı kayıt bu süreçte bir kez yazılır; yazma hatası yutulur (yakalayıcı kendisi çökmesin). */
export function appendCrash(dir: string, entry: string, seen: Set<string>, key = entry): void {
  if (seen.has(key)) return;
  seen.add(key);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, `${new Date().toISOString().slice(0, 10)}.log`), entry);
  } catch {
    // kayıt yazılamadı; uygulama Electron'un varsayılan davranışıyla sürer
  }
}

/** Ana süreç, alt süreç ve yerel çökmeleri dir'e kaydetmeye başlar; arayüzden gelen hatalar için yazıcıyı döndürür. */
export function installCrashLog(electron: { app: App; crashReporter: CrashReporter }, dir: string, ctx: () => CrashContext) {
  const { app, crashReporter } = electron;
  app.setPath('crashDumps', dir);
  crashReporter.start({ uploadToServer: false });
  const seen = new Set<string>();
  const write = (kind: string, message: string, stack?: string) => {
    try {
      // anahtar zamansız: aynı hata tekrarlarsa (ör. render döngüsünde) ikinci kez yazılmaz
      appendCrash(dir, crashEntry(kind, message, stack, ctx()), seen, `${kind}\n${message}\n${stack ?? ''}`);
    } catch {
      // ctx() ya da biçimlendirme hatası yakalayıcıyı düşürmesin
    }
  };
  const fromError = (kind: string, e: unknown) => (e instanceof Error ? write(kind, e.message, e.stack) : write(kind, String(e)));
  // Monitor varsayılan davranışı (hata penceresi) değiştirmez, yalnız izler.
  process.on('uncaughtExceptionMonitor', e => fromError('main', e));
  process.on('unhandledRejection', e => fromError('main-rejection', e));
  app.on('render-process-gone', (_e, _wc, d) => write('renderer-gone', `${d.reason} (exit ${d.exitCode})`));
  app.on('child-process-gone', (_e, d) => write('child-gone', `${d.type} ${d.reason} (exit ${d.exitCode})${d.name ? ` ${d.name}` : ''}`));
  return write;
}
