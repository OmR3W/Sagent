// GitHub akışı GitHub CLI (gh) üzerinden: kimlik doğrulamayı gh tutar, Sagent jeton saklamaz.
// Dalın PR'ı ve CI durumu, kırılan işin günlüğü, issue listesi ve issue'yu ajana verilecek isteme çevirme,
// PR inceleme GitHub Action şablonu.
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { t } from './i18n.ts';

export type CheckState = 'ok' | 'fail' | 'pending' | 'skip';
export interface Check {
  name: string;
  state: CheckState;
  url: string;
  job?: string;
}
export interface PrStatus {
  number: number;
  title: string;
  url: string;
  state: string;
  draft: boolean;
  review: string;
  checks: Check[];
}
export interface IssueItem {
  number: number;
  title: string;
  labels: string[];
}
export type Gh<T> = { ok: true; data: T } | { ok: false; error: string };

const MISSING = () => t('GitHub CLI (gh) bulunamadı. Kur: winget install GitHub.cli — sonra terminalde: gh auth login');

function gh(cwd: string, args: string[]): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise(resolve => {
    execFile(
      'gh',
      args,
      { cwd, windowsHide: true, maxBuffer: 20 * 1024 * 1024, timeout: 60_000, env: { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' } },
      (e, out, err) => resolve({ ok: !e, out, err: (e as NodeJS.ErrnoException | null)?.code === 'ENOENT' ? MISSING() : (err || e?.message || '').trim() }),
    );
  });
}

async function ghJson<T>(cwd: string, args: string[]): Promise<Gh<T>> {
  const r = await gh(cwd, args);
  if (!r.ok) return { ok: false, error: r.err };
  try {
    return { ok: true, data: JSON.parse(r.out) as T };
  } catch {
    return { ok: false, error: t('gh beklenmeyen çıktı verdi: {0}', r.out.slice(0, 200)) };
  }
}

type Rollup = {
  __typename?: string;
  name?: string;
  context?: string;
  status?: string;
  conclusion?: string;
  state?: string;
  detailsUrl?: string;
  targetUrl?: string;
  workflowName?: string;
};

/** statusCheckRollup → sade liste (CheckRun: Actions vb.; StatusContext: eski commit durumları). Kırılanlar başta. */
export function parseChecks(rollup: Rollup[]): Check[] {
  const rank: Record<CheckState, number> = { fail: 0, pending: 1, ok: 2, skip: 3 };
  return rollup
    .map((c): Check => {
      if (c.__typename === 'StatusContext') {
        const s = c.state ?? '';
        return { name: c.context ?? '?', url: c.targetUrl ?? '', state: s === 'SUCCESS' ? 'ok' : s === 'PENDING' || s === 'EXPECTED' ? 'pending' : 'fail' };
      }
      const url = c.detailsUrl ?? '';
      const k = c.conclusion ?? '';
      const state: CheckState = c.status !== 'COMPLETED' ? 'pending' : k === 'SUCCESS' || k === 'NEUTRAL' ? 'ok' : k === 'SKIPPED' ? 'skip' : 'fail';
      return {
        name: c.workflowName && c.workflowName !== c.name ? `${c.workflowName} / ${c.name}` : (c.name ?? '?'),
        url,
        state,
        job: url.match(/\/actions\/runs\/\d+\/job\/(\d+)/)?.[1],
      };
    })
    .sort((a, b) => rank[a.state] - rank[b.state]);
}

/** Geçerli dalın PR'ı; PR yoksa data null. */
export async function prStatus(cwd: string): Promise<Gh<PrStatus | null>> {
  const r = await gh(cwd, ['pr', 'view', '--json', 'number,title,url,state,isDraft,reviewDecision,statusCheckRollup']);
  if (!r.ok) return /no (open )?pull requests? found/i.test(r.err) ? { ok: true, data: null } : { ok: false, error: r.err };
  const j = JSON.parse(r.out) as {
    number: number;
    title: string;
    url: string;
    state: string;
    isDraft: boolean;
    reviewDecision: string;
    statusCheckRollup: Rollup[] | null;
  };
  return {
    ok: true,
    data: {
      number: j.number,
      title: j.title,
      url: j.url,
      state: j.state,
      draft: j.isDraft,
      review: j.reviewDecision ?? '',
      checks: parseChecks(j.statusCheckRollup ?? []),
    },
  };
}

/** gh run view --log-failed çıktısı "iş\tadım\tzaman satır" biçiminde; ajana adım adı + satırın son kısmı yeter. */
export function cleanLog(text: string, maxLines = 150, maxChars = 12_000): string {
  const lines = text
    .split(/\r?\n/)
    .filter(Boolean)
    .map(l => {
      const [, step, rest] = l.split('\t');
      return rest === undefined ? l : `[${step}] ${rest.replace(/^﻿?\d{4}-\d\d-\d\dT[\d:.]+Z ?/, '')}`;
    });
  return lines.slice(-maxLines).join('\n').slice(-maxChars);
}

/** Kırılan CI işinin son satırları ajana verilecek istem olarak. */
export async function failedLogPrompt(cwd: string, check: Check): Promise<Gh<string>> {
  if (!check.job) return { ok: false, error: t('{0} bir GitHub Actions işi değil; günlüğü için bağlantıyı aç: {1}', check.name, check.url) };
  const r = await gh(cwd, ['run', 'view', '--job', check.job, '--log-failed']);
  if (!r.ok) return { ok: false, error: r.err };
  return {
    ok: true,
    data: t(
      'CI\'da "{0}" kırıldı ({1}). Günlüğün son kısmı:\n\n```\n{2}\n```\n\nNedenini bul ve düzelt; düzeltmeyi yerelde aynı komutla doğrula.',
      check.name,
      check.url,
      cleanLog(r.out),
    ),
  };
}

export async function listIssues(cwd: string): Promise<Gh<IssueItem[]>> {
  const r = await ghJson<{ number: number; title: string; labels: { name: string }[] }[]>(cwd, [
    'issue',
    'list',
    '--state',
    'open',
    '--limit',
    '30',
    '--json',
    'number,title,labels',
  ]);
  return r.ok ? { ok: true, data: r.data.map(i => ({ number: i.number, title: i.title, labels: i.labels.map(l => l.name) })) } : r;
}

type IssueFull = { number: number; title: string; body: string; url: string; comments: { author?: { login: string }; body: string }[] };

/** Issue'yu ajana iş tanımı olarak verir; gövde ve yorumlar kırpılır (yerel modelin bağlamı küçük). */
export function issuePrompt(i: IssueFull): string {
  const clip = (s: string, n: number) => (s.length > n ? t('{0}\n…(kırpıldı)', s.slice(0, n)) : s);
  const comments = i.comments
    .slice(-10)
    .map(c => `**${c.author?.login ?? '?'}:** ${clip(c.body.trim(), 1500)}`)
    .join('\n\n');
  return t(
    "GitHub issue #{0}: {1}\n{2}\n\n{3}{4}\n\nBu issue'yu çöz: önce ilgili kodu bul, sonra değiştir ve doğrula.",
    i.number,
    i.title,
    i.url,
    clip(i.body.trim() || t('(açıklama yok)'), 6000),
    comments ? `\n\nYorumlar:\n\n${comments}` : '',
  );
}

export async function issueToPrompt(cwd: string, n: number): Promise<Gh<string>> {
  const r = await ghJson<IssueFull>(cwd, ['issue', 'view', String(n), '--json', 'number,title,body,url,comments']);
  return r.ok ? { ok: true, data: issuePrompt(r.data) } : r;
}

export const reviewWorkflow = () =>
  t(
    '# Sagent PR incelemesi: her PR\'da farkı Sagent\'ın arayüzsüz moduyla inceler, sonucu PR\'a yorum olarak yazar.\n# Ajan plan modunda çalışır: dosya okur, hiçbir şeyi değiştirmez ya da çalıştırmaz.\n# Ayarlar → Secrets and variables → Actions:\n#   SAGENT_BASE_URL (secret)   OpenAI uyumlu sunucu, ör. https://api.openai.com/v1 ya da dışa açık Ollama: https://sunucun/v1\n#   SAGENT_API_KEY  (secret)   sunucu istiyorsa anahtar\n#   SAGENT_MODEL    (variable) model adı, ör. qwen2.5-coder:32b\n# Ollama\'nın /v1 ucu context\'i 4096\'da tutar; sunucuyu OLLAMA_CONTEXT_LENGTH=16384 (ya da üstü) ile başlat.\n# Fork\'tan gelen PR\'larda GitHub secret vermez; o PR\'lar incelenmez.\nname: Sagent PR incelemesi\non:\n  pull_request:\n    types: [opened, synchronize, ready_for_review]\npermissions:\n  contents: read\n  pull-requests: write\njobs:\n  review:\n    if: ${{ !github.event.pull_request.draft && github.event.pull_request.head.repo.full_name == github.repository }}\n    runs-on: windows-latest # Electron arayüzsüz modda Windows\'ta ekran istemez\n    steps:\n      - uses: actions/checkout@v4\n        with:\n          fetch-depth: 0\n      - uses: actions/setup-node@v4\n        with:\n          node-version: 24\n      - name: Sagent\'ı kur\n        shell: bash\n        run: |\n          git clone --depth 1 https://github.com/OmR3W/Sagent "$RUNNER_TEMP/sagent"\n          cd "$RUNNER_TEMP/sagent" && npm ci && npx vite build\n      - name: İncele\n        shell: bash\n        env:\n          SAGENT_API_KEY: ${{ secrets.SAGENT_API_KEY }}\n        run: |\n          git diff "origin/${{ github.base_ref }}...HEAD" > "$RUNNER_TEMP/pr.diff"\n          node "$RUNNER_TEMP/sagent/bin/sagent.mjs" --cwd . --permission-mode plan \\\n            --provider custom_openai --base-url "${{ secrets.SAGENT_BASE_URL }}" --model "${{ vars.SAGENT_MODEL }}" \\\n            -p "Aşağıdaki PR farkını incele. Komut çalıştıramazsın, yalnız depodaki dosyaları okuyabilirsin. Son mesajın yalnız inceleme olsun, Türkçe: hataları, güvenlik açıklarını ve bozulan davranışları dosya:satır ile madde madde yaz; üslup yorumu yapma. Sorun yoksa tek cümleyle söyle." \\\n            < "$RUNNER_TEMP/pr.diff" > "$RUNNER_TEMP/review.md"\n      - name: Yorum yaz\n        shell: bash\n        env:\n          GH_TOKEN: ${{ github.token }}\n        run: |\n          { echo "### Sagent incelemesi"; echo; cat "$RUNNER_TEMP/review.md"; } > "$RUNNER_TEMP/comment.md"\n          gh pr comment ${{ github.event.pull_request.number }} --body-file "$RUNNER_TEMP/comment.md"\n',
  );

/** Şablonu deponun .github/workflows altına yazar; varsa dokunmaz. */
export async function installReviewWorkflow(top: string): Promise<Gh<string>> {
  const file = path.join(top, '.github', 'workflows', 'sagent-review.yml');
  try {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, reviewWorkflow(), { flag: 'wx' });
    return { ok: true, data: file };
  } catch (e) {
    return { ok: false, error: (e as NodeJS.ErrnoException).code === 'EEXIST' ? t('{0} zaten var.', file) : String(e) };
  }
}
