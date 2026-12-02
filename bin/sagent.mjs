#!/usr/bin/env node
// sagent -p "istem": Sagent'ı arayüzsüz çalıştırır. Windows'ta Electron bir GUI uygulaması: çıktısı konsola kendiliğinden
// düşmez, stdin'i de okuyamaz. Burada çıktı borulanıp bu terminale aktarılır, stdin geçici dosyayla verilir.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// Electron, URL'ye benzeyen bir argümandan sonra gelen her argümanda sessizce çıkar (protokol işleyicisi enjeksiyonu
// koruması). "--base-url http://x --model y" ya da "https://..." ile başlayan istem buna takılır; böyle değerler
// "--ad=değer" olarak tek argümana katılır (Electron'un ölçütü: ":" öncesi harfle başlar, 1'den uzun, boşluksuz).
const urlLike = a => {
  const k = a.indexOf(':');
  return k > 1 && /^[a-z]\S*$/i.test(a.slice(0, k));
};
const args = process.argv.slice(2).reduce((out, a) => {
  const prev = out.at(-1);
  if (urlLike(a) && prev?.startsWith('-') && !prev.includes('=')) out[out.length - 1] = `${prev}=${a}`;
  else out.push(a);
  return out;
}, []);

/** Borulanan girdi (cat dosya | sagent -p "özetle"). İstem argümanla verildiyse girdi 1 sn içinde başlamazsa beklenmez
 *  (kapanmayan stdin'li CI'da takılmasın). */
async function readStdin(hasPrompt) {
  if (process.stdin.isTTY) return '';
  const chunks = [];
  return new Promise(resolve => {
    const done = () => resolve(Buffer.concat(chunks).toString('utf8'));
    const idle = hasPrompt
      ? setTimeout(() => {
          process.stdin.destroy();
          done();
        }, 1000)
      : undefined;
    process.stdin.on('data', c => {
      clearTimeout(idle);
      chunks.push(c);
    });
    process.stdin.on('end', done);
    process.stdin.on('error', done);
  });
}

const i = args.findIndex(a => /^(-p|--print)(=|$)/.test(a));
const hasPrompt = i >= 0 && (args[i].includes('=') || (!!args[i + 1] && !args[i + 1].startsWith('--')));
const input = i >= 0 ? await readStdin(hasPrompt) : '';
let stdinFile;
if (input.trim()) {
  stdinFile = path.join(os.tmpdir(), `sagent-stdin-${process.pid}.txt`);
  fs.writeFileSync(stdinFile, input);
  args.push('--stdin-file', stdinFile);
}

const electron = createRequire(import.meta.url)('electron'); // npm paketi exe yolunu verir
const appDir = fileURLToPath(new URL('..', import.meta.url));
const child = spawn(electron, [appDir, ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
let started = false;
child.stdout.on('data', c => {
  let s = c.toString('utf8');
  if (!started) s = s.replace(/^\s+/, ''); // Electron Windows'ta açılışta boş satır yazıyor
  if (s) {
    started = true;
    process.stdout.write(s);
  }
});
child.stderr.pipe(process.stderr);
child.on('exit', code => {
  if (stdinFile) fs.rmSync(stdinFile, { force: true });
  process.exit(code ?? 1);
});
