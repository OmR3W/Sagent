// Anlamsal kod indeksi: dosyaları satır parçalarına böler, yerel embedding sunucusunun OpenAI-uyumlu /v1/embeddings
// ucuyla (Ollama, LM Studio, llama.cpp --embedding) vektörler, aramada yalnız değişen dosyaları yeniden işler.
// Electron'a bağımlı değildir; dosya listesi çağırandan gelir (.gitignore'a uyan listProjectFiles).
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export interface SemanticConfig {
  /** Sunucu kökü, ör. http://127.0.0.1:11434 */
  url: string;
  model: string;
  /** İndeks dosyalarının klasörü. */
  dir: string;
}

export interface Hit {
  root: string;
  path: string;
  start: number;
  end: number;
  score: number;
}

type Chunk = { s: number; e: number; v: Float32Array };
type FileEntry = { mtimeMs: number; size: number; chunks: Chunk[] };
type Index = { model: string; files: Record<string, FileEntry> };

const LINES = 40,
  STEP = 30,
  MAX_CHARS = 2000,
  MAX_FILE = 300_000,
  BATCH = 32;
const SKIP =
  /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock|go\.sum)$|\.(min\.js|min\.css|map|svg|lock|png|jpe?g|gif|ico|woff2?|ttf|pdf|zip|exe|dll)$/i;

/** 40 satırlık, 10 satır örtüşen parçalar (1 tabanlı, dahil). Boş parçalar atlanır. */
export function chunkLines(text: string): { s: number; e: number; text: string }[] {
  const lines = text.split(/\r?\n/);
  const out: { s: number; e: number; text: string }[] = [];
  for (let i = 0; i < lines.length; i += STEP) {
    const part = lines.slice(i, i + LINES).join('\n');
    if (part.trim()) out.push({ s: i + 1, e: Math.min(i + LINES, lines.length), text: part.slice(0, MAX_CHARS) });
    if (i + LINES >= lines.length) break;
  }
  return out;
}

// ponytail: model adına göre önek; nomic ailesi bunlarsız belirgin kötü sonuç verir. Başka önek isteyen model çıkarsa buraya.
const prefix = (model: string, kind: 'query' | 'doc') => (/nomic/i.test(model) ? (kind === 'query' ? 'search_query: ' : 'search_document: ') : '');

async function embed(cfg: SemanticConfig, input: string[], signal: AbortSignal): Promise<Float32Array[]> {
  const res = await fetch(`${cfg.url.replace(/\/+$/, '')}/v1/embeddings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: cfg.model, input }),
    signal,
  });
  if (!res.ok) throw new Error(`Embedding server HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}`);
  const j = (await res.json()) as { data?: { index: number; embedding: number[] }[] };
  if (!j.data || j.data.length !== input.length) throw new Error('Embedding server returned an unexpected response.');
  return j.data
    .toSorted((a, b) => a.index - b.index)
    .map(d => {
      const v = Float32Array.from(d.embedding);
      const n = Math.hypot(...v) || 1;
      for (let i = 0; i < v.length; i++) v[i] /= n;
      return v;
    });
}

const cache = new Map<string, Index>();
const running = new Map<string, Promise<Index>>();
const indexFile = (cfg: SemanticConfig, root: string) =>
  path.join(
    cfg.dir,
    crypto
      .createHash('sha1')
      .update(`${path.resolve(root).toLowerCase()}\0${cfg.model}`)
      .digest('hex')
      .slice(0, 16) + '.json',
  );

async function load(file: string, model: string): Promise<Index> {
  const hit = cache.get(file);
  if (hit) return hit;
  try {
    const raw = JSON.parse(await fs.readFile(file, 'utf-8')) as {
      model: string;
      files: Record<string, { mtimeMs: number; size: number; chunks: { s: number; e: number; v: string }[] }>;
    };
    if (raw.model === model) {
      const idx: Index = { model, files: {} };
      for (const [k, f] of Object.entries(raw.files)) {
        // Uint8Array kopyası: Buffer havuzdan hizasız ofsetle gelebilir, Float32Array 4'ün katı ister.
        idx.files[k] = { ...f, chunks: f.chunks.map(c => ({ s: c.s, e: c.e, v: new Float32Array(new Uint8Array(Buffer.from(c.v, 'base64')).buffer) })) };
      }
      cache.set(file, idx);
      return idx;
    }
  } catch {
    /* yok ya da bozuk: baştan kurulur */
  }
  const idx: Index = { model, files: {} };
  cache.set(file, idx);
  return idx;
}

async function save(file: string, idx: Index) {
  const files = Object.fromEntries(
    Object.entries(idx.files).map(([k, f]) => [
      k,
      { ...f, chunks: f.chunks.map(c => ({ s: c.s, e: c.e, v: Buffer.from(c.v.buffer, c.v.byteOffset, c.v.byteLength).toString('base64') })) },
    ]),
  );
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify({ model: idx.model, files }));
}

/** İndeksi dosya listesiyle eşitler: silinenleri düşürür, mtime/boyutu değişenleri yeniden vektörler. Yarıda kesilirse biten dosyalar kalır. */
export function refresh(
  cfg: SemanticConfig,
  root: string,
  files: string[],
  progress: (done: number, total: number) => void,
  signal: AbortSignal,
): Promise<Index> {
  const file = indexFile(cfg, root);
  const prev = running.get(file);
  if (prev) return prev; // aynı kökü iki çağrı aynı anda işlemesin
  const p = (async () => {
    const idx = await load(file, cfg.model);
    const keep = new Set<string>();
    const todo: { rel: string; st: { mtimeMs: number; size: number }; parts: { s: number; e: number; text: string }[] }[] = [];
    for (const rel of files) {
      if (SKIP.test(rel)) continue;
      const st = await fs.stat(path.join(root, rel)).catch(() => null);
      if (!st || st.size > MAX_FILE) continue;
      keep.add(rel);
      const old = idx.files[rel];
      if (old && old.mtimeMs === st.mtimeMs && old.size === st.size) continue;
      const buf = await fs.readFile(path.join(root, rel)).catch(() => null);
      if (!buf || buf.subarray(0, 8000).includes(0)) {
        delete idx.files[rel];
        keep.delete(rel);
        continue;
      }
      todo.push({ rel, st: { mtimeMs: st.mtimeMs, size: st.size }, parts: chunkLines(buf.toString('utf-8')) });
    }
    let changed = false;
    for (const k of Object.keys(idx.files))
      if (!keep.has(k)) {
        delete idx.files[k];
        changed = true;
      }
    const total = todo.reduce((n, t) => n + t.parts.length, 0);
    let done = 0;
    try {
      // Parçalar dosya sınırını aşan gruplarla gönderilir; bir dosya tüm parçaları gelince indekse girer.
      let pending: { t: (typeof todo)[number]; vecs: Float32Array[] }[] = [];
      let queue: { item: (typeof pending)[number]; part: (typeof todo)[number]['parts'][number] }[] = [];
      const flush = async () => {
        if (!queue.length) return;
        const vecs = await embed(
          cfg,
          queue.map(q => `${prefix(cfg.model, 'doc')}${q.item.t.rel}\n${q.part.text}`),
          signal,
        );
        queue.forEach((q, i) => q.item.vecs.push(vecs[i]));
        done += queue.length;
        queue = [];
        progress(done, total);
        for (const it of pending.filter(it => it.vecs.length === it.t.parts.length)) {
          idx.files[it.t.rel] = { ...it.t.st, chunks: it.t.parts.map((p, i) => ({ s: p.s, e: p.e, v: it.vecs[i] })) };
          changed = true;
        }
        pending = pending.filter(it => it.vecs.length < it.t.parts.length);
      };
      for (const t of todo) {
        const item = { t, vecs: [] as Float32Array[] };
        pending.push(item);
        if (!t.parts.length) {
          idx.files[t.rel] = { ...t.st, chunks: [] };
          changed = true;
          pending.pop();
          continue;
        }
        for (const part of t.parts) {
          queue.push({ item, part });
          if (queue.length >= BATCH) await flush();
        }
      }
      await flush();
    } finally {
      if (changed) await save(file, idx);
    }
    return idx;
  })().finally(() => running.delete(file));
  running.set(file, p);
  return p;
}

/** Sorguya en yakın k parça (kosinüs benzerliği; vektörler normalize). */
export async function search(cfg: SemanticConfig, indexes: { root: string; idx: Index }[], query: string, k: number, signal: AbortSignal): Promise<Hit[]> {
  const [q] = await embed(cfg, [prefix(cfg.model, 'query') + query], signal);
  const hits: Hit[] = [];
  for (const { root, idx } of indexes) {
    for (const [rel, f] of Object.entries(idx.files)) {
      for (const c of f.chunks) {
        if (c.v.length !== q.length) continue;
        let dot = 0;
        for (let i = 0; i < q.length; i++) dot += q[i] * c.v[i];
        hits.push({ root, path: rel, start: c.s, end: c.e, score: dot });
      }
    }
  }
  // ponytail: tam tarama O(parça × boyut); ~100 bin parçaya kadar yeterli, ötesinde ANN indeksi gerekir.
  return hits.sort((a, b) => b.score - a.score).slice(0, k);
}
