#!/usr/bin/env node
// Sabit görev setini (bench/tasks.mjs) modellerle headless Sagent'ta çalıştırır; model başına başarı % ve süre çıkarır.
//   npm run bench -- [--models qwen27b,llama3.1:8b] [--tasks hata-duzelt,ara-bul] [--repeat 3] [--timeout 600] [--set toolFormat=json]
// Önce `npx vite build`. Her çalıştırma boş bir klasörde, ayrı Sagent profilinde ve sahte home'da (~/.claude'daki kişisel
// talimat/hook/plugin'ler karışmasın) yapılır. İzin: düzenlemeler serbest, komutlardan yalnız node/npm test/cd.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { TASKS } from './tasks.mjs';

const argv = process.argv.slice(2);
const opt = name => {
  const i = argv.indexOf(`--${name}`);
  return i < 0 ? undefined : argv[i + 1];
};
const list = v =>
  v
    ?.split(',')
    .map(s => s.trim())
    .filter(Boolean);
const repeat = Number(opt('repeat') ?? 1);
const timeoutSec = Number(opt('timeout') ?? 600);
const sets = Object.fromEntries(
  argv
    .flatMap((a, i) => (a === '--set' ? [argv[i + 1].split('=')] : []))
    .map(([k, ...v]) => {
      v = v.join('=');
      try {
        return [k, JSON.parse(v)];
      } catch {
        return [k, v];
      }
    }),
);
// context sabit: Ollama'nın varsayılanı (4096) sistem istemini bile almıyor; modeller aynı koşulda karşılaştırılsın
const settings = { apiProvider: 'ollama', contextLength: 16384, ...sets };
const port = settings.localPort || { ollama: 11434, llamacpp: 8080 }[settings.apiProvider] || 1234;

const tasks = list(opt('tasks'))?.map(id => TASKS.find(t => t.id === id) ?? fail(`Görev yok: ${id} (${TASKS.map(t => t.id).join(', ')})`)) ?? TASKS;
function fail(msg) {
  console.error(msg);
  process.exit(2);
}

const appDir = fileURLToPath(new URL('..', import.meta.url));
if (!fs.existsSync(path.join(appDir, 'dist-electron', 'main.js'))) fail('Önce derle: npx vite build');
const electron = createRequire(import.meta.url)('electron');

/** Ollama kapalıysa açar (GUI'deki gibi); modeller verilmediyse kurulu olanların hepsi, aynı dosyalılar bir kez. */
async function ollamaModels() {
  const tags = () => fetch(`http://127.0.0.1:${port}/api/tags`, { signal: AbortSignal.timeout(3000) }).then(r => r.json());
  let j = await tags().catch(() => null);
  if (!j) {
    spawn('ollama', ['serve'], { detached: true, stdio: 'ignore', windowsHide: true })
      .on('error', () => fail('Ollama kurulu değil.'))
      .unref();
    for (let i = 0; i < 120 && !j; i++) {
      await new Promise(r => setTimeout(r, 500));
      j = await tags().catch(() => null);
    }
    if (!j) fail(`Ollama 60 sn içinde açılmadı (port ${port}).`);
  }
  const seen = new Set(),
    name = m => m.name.replace(/:latest$/, '');
  return { all: j.models.map(name), unique: j.models.filter(m => !seen.has(m.digest) && seen.add(m.digest)).map(name) };
}
const installed = settings.apiProvider === 'ollama' ? await ollamaModels() : null;
const models = list(opt('models')) ?? installed?.unique ?? [''];
if (!models.length) fail('Model yok: ollama pull <model>');
for (const m of models) if (installed && !installed.all.includes(m.replace(/:latest$/, ''))) fail(`Ollama'da yok: ${m} (kurulu: ${installed.all.join(', ')})`);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sagent-bench-'));
const ud = path.join(tmp, 'ud'),
  home = path.join(tmp, 'home');
fs.mkdirSync(ud);
fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
fs.writeFileSync(path.join(ud, 'sagent_settings.json'), JSON.stringify(settings));
fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash(node:*)', 'Bash(npm test:*)', 'Bash(cd:*)'] } }));

function runOnce(model, task, dir) {
  const args = [appDir, '-p', task.prompt, '--cwd', dir, '--permission-mode', 'acceptEdits', `--user-data-dir=${ud}`, ...(model ? ['--model', model] : [])];
  const env = { ...process.env, USERPROFILE: home, HOME: home };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electron, args, { env, windowsHide: true });
  let out = '',
    err = '';
  child.stdout.on('data', c => {
    out += c;
  });
  child.stderr.on('data', c => {
    err += c;
  });
  const t0 = Date.now();
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      err += `\n[zaman aşımı: ${timeoutSec} sn]`;
      if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
      else child.kill('SIGKILL');
    }, timeoutSec * 1000);
    child.on('exit', code => {
      clearTimeout(timer);
      resolve({ code, out: out.trim(), err, sec: (Date.now() - t0) / 1000 });
    });
  });
}

const outDir = path.join(appDir, 'bench', 'results');
fs.mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
const rows = [];
for (const model of models) {
  for (const task of tasks) {
    for (let i = 0; i < repeat; i++) {
      const dir = path.join(tmp, 'work', `${model.replace(/[^\w.-]/g, '_')}-${task.id}-${i}`);
      for (const [f, c] of Object.entries(task.files)) {
        fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
        fs.writeFileSync(path.join(dir, f), c);
      }
      // altyapı hatası (sunucu çöktü / GPU belleği yetmedi / bağlanılamadı) modelin başarısızlığı sayılmaz: bir kez yeniden denenir
      const infra = r => /^Hata: .*(HTTP 5\d\d|bağlanılamadı)/m.test(r.err);
      let r = await runOnce(model, task, dir);
      if (infra(r)) {
        console.log(`  ↻ ${task.id}: altyapı hatası, 15 sn sonra yeniden deneniyor`);
        await new Promise(res => setTimeout(res, 15000));
        r = await runOnce(model, task, dir);
      }
      let verdict;
      try {
        verdict = await task.check({ dir, out: r.out });
      } catch (e) {
        verdict = `denetim hatası: ${e.message}`;
      }
      const tools = r.err.split('\n').filter(l => l.startsWith('● ')).length;
      const errors = r.err.split('\n').filter(l => l.startsWith('Hata:') || l.startsWith('[zaman aşımı'));
      const row = {
        model: model || '(sunucu)',
        task: task.id,
        run: i + 1,
        pass: verdict === true,
        infra: verdict !== true && infra(r),
        reason: verdict === true ? '' : verdict,
        sec: Math.round(r.sec),
        tools,
        exit: r.code,
        errors,
        out: r.out.slice(-400),
        log: r.err.slice(-1500),
      };
      rows.push(row);
      fs.writeFileSync(path.join(outDir, `${stamp}.json`), JSON.stringify({ settings, repeat, rows }, null, 2)); // yarıda kesilirse de kalsın
      console.log(
        `${row.pass ? '✓' : row.infra ? '⚠' : '✗'} ${row.model} · ${task.id}${repeat > 1 ? ` #${i + 1}` : ''} · ${row.sec} sn · ${tools} araç${row.pass ? '' : ` · ${[row.reason, ...errors].join(' · ')}`}`,
      );
    }
  }
}
fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });

// ---------- Rapor ----------
const pct = (a, b) => `${Math.round((100 * a) / b)}%`;
const byModel = [...new Set(rows.map(r => r.model))];
const median = xs => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor((s.length - 1) / 2)] : 0;
};
const lines = [
  `# Sagent görev seti — ${new Date().toLocaleString('sv')}`,
  '',
  `Ayarlar: ${JSON.stringify(settings)} · ${tasks.length} görev × ${repeat} tekrar · makine: ${os.cpus()[0]?.model.trim()}, ${Math.round(os.totalmem() / 2 ** 30)} GB`,
  '',
  'Altyapı hatası (sunucu çöktü, GPU belleği yetmedi): yeniden denemede de sürdüyse başarı oranına katılmaz.',
  '',
  '| Model | Başarı | Ortanca süre | Toplam süre | Ort. araç çağrısı | Altyapı hatası |',
  '|---|---|---|---|---|---|',
  ...byModel.map(m => {
    const all = rows.filter(r => r.model === m),
      rs = all.filter(r => !r.infra),
      ok = rs.filter(r => r.pass).length;
    return `| ${m} | ${ok}/${rs.length}${rs.length ? ` (${pct(ok, rs.length)})` : ''} | ${median(rs.map(r => r.sec))} sn | ${rs.reduce((a, r) => a + r.sec, 0)} sn | ${(rs.reduce((a, r) => a + r.tools, 0) / (rs.length || 1)).toFixed(1)} | ${all.length - rs.length} |`;
  }),
  '',
  `| Görev | Tür | ${byModel.join(' | ')} |`,
  `|---|---|${byModel.map(() => '---|').join('')}`,
  ...tasks.map(
    t =>
      `| ${t.id} | ${t.kind} | ${byModel
        .map(m => {
          const rs = rows.filter(r => r.model === m && r.task === t.id);
          return repeat > 1
            ? `${rs.filter(r => r.pass).length}/${rs.length}`
            : rs[0]?.pass
              ? `✓ ${rs[0].sec} sn`
              : rs[0]?.infra
                ? '⚠ altyapı hatası'
                : `✗ ${rs[0]?.reason ?? ''}`;
        })
        .join(' | ')} |`,
  ),
];
const report = lines.join('\n') + '\n';
fs.writeFileSync(path.join(outDir, `${stamp}.md`), report);
console.log(`\n${report}\nSonuçlar: bench/results/${stamp}.md (+ .json: her çalıştırmanın günlüğü)`);
