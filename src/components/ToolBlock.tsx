import React, { createContext, useContext, useEffect, useState } from 'react';
import type { EditDiff, Message, ToolCall } from '../types';
import { colorizeDiff } from '../monaco';
import { t } from '../i18n';

type DiffLine = { type: 'same' | 'add' | 'del'; text: string; n?: number } | null;

const MAX_DIFF_LINES = 1500; // üstü: LCS tablosu çok büyür, ham içeriğe düş

/** Satır bazlı LCS diff'i; değişmeyen uzun bölgeler null (⋯) ile kısaltılır. */
export function lineDiff(before: string, after: string, context = 2): DiffLine[] | null {
  const a = before ? before.split('\n') : [];
  const b = after.split('\n');
  if (a.length > MAX_DIFF_LINES || b.length > MAX_DIFF_LINES) return null;
  const m = a.length,
    n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);

  const all: NonNullable<DiffLine>[] = [];
  let i = 0,
    j = 0;
  while (i < m || j < n) {
    if (i < m && j < n && a[i] === b[j]) {
      all.push({ type: 'same', text: a[i], n: j + 1 });
      i++;
      j++;
    } else if (j >= n || (i < m && dp[i + 1][j] >= dp[i][j + 1])) {
      all.push({ type: 'del', text: a[i], n: i + 1 });
      i++;
    } else {
      all.push({ type: 'add', text: b[j], n: j + 1 });
      j++;
    }
  }
  const keep = all.map(() => false);
  all.forEach((l, k) => {
    if (l.type !== 'same') for (let x = Math.max(0, k - context); x <= Math.min(all.length - 1, k + context); x++) keep[x] = true;
  });
  const out: DiffLine[] = [];
  all.forEach((l, k) => {
    if (keep[k]) out.push(l);
    else if (out.length && out[out.length - 1] !== null) out.push(null);
  });
  if (out[out.length - 1] === null) out.pop();
  return out;
}

const MARK = { add: '+', del: '-', same: ' ' } as const;

/** path verilirse satırlar editörle aynı renklerle boyanır (boyanana kadar düz metin). */
export const DiffView: React.FC<{ lines: DiffLine[]; path?: string }> = ({ lines, path }) => {
  const shown = lines.slice(0, 600);
  const unified = shown.map(l => (l ? MARK[l.type] + l.text : ' ')).join('\n');
  const [html, setHtml] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    if (path)
      colorizeDiff(unified.split('\n'), path).then(h => {
        if (live) setHtml(h);
      });
    return () => {
      live = false;
    };
  }, [unified, path]);
  return (
    <div className="diff-view">
      {lines.length === 0 && <div className="diff-line diff-line--same">{t('(değişiklik yok)')}</div>}
      {shown.map((l, k) =>
        l === null ? (
          <div key={k} className="diff-line diff-line--gap">
            ⋯
          </div>
        ) : (
          <div key={k} className={`diff-line diff-line--${l.type}`}>
            <span className="diff-line-no">{l.n}</span>
            <span className="diff-line-marker">{MARK[l.type]}</span>
            {html[k] ? <span className="diff-line-text" dangerouslySetInnerHTML={{ __html: html[k] }} /> : <span className="diff-line-text">{l.text}</span>}
          </div>
        ),
      )}
      {lines.length > 600 && (
        <div className="diff-line diff-line--gap">
          … {lines.length - 600} {t('satır daha')}
        </div>
      )}
    </div>
  );
};

export const editDiffLines = (d: EditDiff): DiffLine[] => [
  ...d.removed.map((text, k) => ({ type: 'del' as const, text, n: d.startLine + k })),
  ...d.added.map((text, k) => ({ type: 'add' as const, text, n: d.startLine + k })),
];

const clip = (s: unknown, n = 90) => {
  const t = String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
};

/** Claude Code tarzı başlık: fiil + kısa argüman. */
export function toolLabel(call: ToolCall): [string, string] {
  const a = call.args || {};
  switch (call.name) {
    case 'read_file':
      return ['Read', clip(a.path) + (a.offset ? `:${a.offset}` : '')];
    case 'edit_file':
      return ['Update', clip(a.path)];
    case 'write_file':
      return ['Write', clip(a.path)];
    case 'bash':
      return [a.run_in_background ? t('Bash (arka plan)') : 'Bash', clip(a.command, 120)];
    case 'browser':
      return [
        'Browser',
        a.action +
          (a.url ? ` ${clip(a.url, 80)}` : a.ref !== undefined ? ` [${a.ref}]` : '') +
          (a.text ? ` "${clip(a.text, 40)}"` : '') +
          (a.script ? ` ${clip(a.script, 60)}` : ''),
      ];
    case 'bash_output':
      return [
        a.wait_for || a.timeout ? 'Await' : 'BashOutput',
        clip(a.id) + (a.wait_for ? ` · /${clip(a.wait_for, 60)}/` : '') + (a.timeout ? t(' · {0} sn', a.timeout) : ''),
      ];
    case 'kill_shell':
      return ['KillShell', clip(a.id)];
    case 'glob':
      return ['Glob', clip(a.pattern) + (a.path ? ` · ${clip(a.path, 40)}` : '')];
    case 'grep':
      return ['Search', clip(a.pattern, 60) + (a.glob ? ` · ${a.glob}` : '') + (a.path ? ` · ${clip(a.path, 40)}` : '')];
    case 'codebase_search':
      return ['CodebaseSearch', clip(a.query, 80)];
    case 'todo_write':
      return ['Update Todos', ''];
    case 'web_fetch':
      return ['Fetch', clip(a.url)];
    case 'web_search':
      return ['WebSearch', clip(a.query)];
    case 'exit_plan_mode':
      return ['Plan', ''];
    case 'notebook_edit':
      return ['NotebookEdit', `${clip(a.path)}${a.cell_id ? ` · ${a.cell_id}` : ''}`];
    case 'ask_user':
      return [t('Soru'), clip(Array.isArray(a.questions) ? a.questions.map((q: any) => q?.question).join(' / ') : '', 120)];
    case 'agent':
      return [`Agent · ${a.subagent_type || 'general-purpose'}`, clip(a.description)];
    case 'skill':
      return ['Skill', `${clip(a.name, 60)}${a.arguments ? ` ${clip(a.arguments, 60)}` : ''}`];
    case 'legacy':
      return [a.verb, clip(a.arg)]; // eski oturum çıktısı (src/legacy.ts)
    default: {
      if (call.name.startsWith('acp_')) return [clip(a.title, 120) || call.name.slice(4), '']; // dış ajan (ACP): başlığı kendisi verir
      const m = call.name.match(/^mcp__(.+?)__(.+)$/);
      return [m ? `${m[1]} · ${m[2]}` : call.name, clip(JSON.stringify(a))];
    }
  }
}

/** Tek başına durdurulabilen (iptal sinyaline uyan) araçlar. */
const STOPPABLE = new Set(['bash', 'bash_output']);

interface Props {
  call: ToolCall;
  result?: Message;
  /** Sonuç yoksa: true = hâlâ çalışıyor, false = kesildi. */
  pending: boolean;
}

/** Ayrıntılı görünüm: araç çıktıları açık başlar (kullanıcı tek tek kapatabilir). */
export const ToolDetail = createContext(false);
/** Çalışan çağrıların canlı çıktısı (çağrı kimliği → son kısım). */
export const LiveOutput = createContext<Record<string, string>>({});

/** Bileşen göründüğünden beri geçen saniye; active iken her saniye yeniden çizer. */
export function useSeconds(active = true): number {
  const [t0] = useState(Date.now);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const iv = setInterval(() => tick(n => n + 1), 1000);
    return () => clearInterval(iv);
  }, [active]);
  return Math.floor((Date.now() - t0) / 1000);
}

export const ToolBlock: React.FC<Props> = ({ call, result, pending }) => {
  const [toggled, setOpen] = useState<boolean | null>(null);
  const detail = useContext(ToolDetail);
  const open = toggled ?? detail;
  const [verb, arg] = toolLabel(call);
  const meta = result?.meta;
  const state = !result ? (pending ? 'running' : 'error') : meta?.isError ? 'error' : 'ok';
  const running = state === 'running';
  const secs = useSeconds(running);
  const live = useContext(LiveOutput)[call.id];
  const summary = !result ? (pending ? t('Çalışıyor… {0} sn', secs) : t('Kesildi')) : (meta?.summary ?? '');

  return (
    <div className="tool-block">
      <div className="tool-head" onClick={() => (result || live) && setOpen(!open)} title={result || live ? t('Çıktıyı göster/gizle') : undefined}>
        <span className={`tool-dot tool-dot--${state}`}>●</span>
        <span className="tool-verb">{verb}</span>
        {arg && <span className="tool-arg">({arg})</span>}
      </div>
      {summary && (
        <div className="tool-sub">
          ⎿ {summary}
          {running && STOPPABLE.has(call.name) && (
            <button
              className="b xs tool-stop"
              onClick={() => window.sagentAPI.agentStopCall(call.id)}
              title={t('Yalnız bu komutu durdur; ajan sonucu görüp devam eder')}
            >
              {t('Durdur')}
            </button>
          )}
        </div>
      )}
      {meta?.diff && <DiffView lines={editDiffLines(meta.diff)} path={meta.diff.path} />}
      {running && live?.trim() && (
        <pre className="tool-output tool-output--live">{open ? live.trimEnd() : live.trimEnd().split('\n').slice(-5).join('\n')}</pre>
      )}
      {open && result && <pre className="tool-output">{result.content}</pre>}
    </div>
  );
};
