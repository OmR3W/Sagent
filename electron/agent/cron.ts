import { t } from '../i18n.ts';
// Zamanlanmış istemler (/loop, cron_create): 5 alanlı cron, yerel saat. Sadece uygulama açıkken yaşar.

export interface CronJob {
  id: string;
  cron: string;
  prompt: string;
  recurring: boolean;
  created: number;
  /** Son tetiklendiği dakika (epoch dakika). */ last?: number;
}
export interface Cron {
  sets: Set<number>[];
  domAny: boolean;
  dowAny: boolean;
}

/** Yinelenen işler bu süre sonra kendiliğinden silinir (unutulan döngü sonsuza kadar çalışmasın). */
export const CRON_TTL = 7 * 24 * 60 * 60 * 1000;

const RANGES: [number, number][] = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7],
];

function field(spec: string, [lo, hi]: [number, number]): Set<number> | null {
  const out = new Set<number>();
  for (const part of spec.split(',')) {
    const m = /^(?:(\*)|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!m) return null;
    const a = m[1] ? lo : Number(m[2]);
    const b = m[1] ? hi : m[3] !== undefined ? Number(m[3]) : m[4] ? hi : a;
    const step = m[4] ? Number(m[4]) : 1;
    if (a < lo || b > hi || a > b || step < 1) return null;
    for (let v = a; v <= b; v += step) out.add(v);
  }
  return out;
}

/** "dakika saat gün ay haftanın-günü"; *, a-b, listeler ve /adım. Geçersizse null. */
export function parseCron(expr: string): Cron | null {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5) return null;
  const sets = f.map((s, i) => field(s, RANGES[i]));
  if (sets.some(s => !s)) return null;
  if (sets[4]!.has(7)) sets[4]!.add(0); // 7 = pazar
  return { sets: sets as Set<number>[], domAny: f[2] === '*', dowAny: f[4] === '*' };
}

/** Standart cron: gün ve haftanın günü ikisi de kısıtlıysa biri tutması yeter. */
export function cronMatches(c: Cron, d: Date): boolean {
  const [mi, h, dom, mo, dow] = c.sets;
  if (!mi.has(d.getMinutes()) || !h.has(d.getHours()) || !mo.has(d.getMonth() + 1)) return false;
  const a = dom.has(d.getDate()),
    b = dow.has(d.getDay());
  return c.domAny || c.dowAny ? a && b : a || b;
}

/** `from`dan sonraki ilk eşleşen dakika (en çok bir yıl ileri); hiç tutmuyorsa null. */
export function nextRun(c: Cron, from: Date): Date | null {
  const d = new Date(from);
  d.setSeconds(0, 0);
  for (let i = 0; i < 366 * 24 * 60; i++) {
    d.setMinutes(d.getMinutes() + 1);
    if (cronMatches(c, d)) return d;
  }
  return null;
}

/** /loop aralığı ("30s", "5m", "2h", "1d") → cron. Cron dakika çözünürlüklü: saniye yukarı yuvarlanır,
 *  aralık saate/güne düzgün bölünen en yakın değere çekilir. */
export function intervalCron(spec: string): { cron: string; every: string } | null {
  const m = /^(\d+)\s*([smhd])$/i.exec(spec.trim());
  if (!m || !Number(m[1])) return null;
  const n = Number(m[1]),
    unit = m[2].toLowerCase();
  const minutes = unit === 's' ? Math.ceil(n / 60) : unit === 'm' ? n : unit === 'h' ? n * 60 : n * 1440;
  const near = (v: number, list: number[]) => list.reduce((p, x) => (Math.abs(x - v) < Math.abs(p - v) ? x : p));
  if (minutes < 60) {
    const k = near(minutes, [1, 2, 3, 4, 5, 6, 10, 12, 15, 20, 30]);
    return { cron: k === 1 ? '* * * * *' : `*/${k} * * * *`, every: `${k} dakika` };
  }
  if (minutes < 1440) {
    const k = near(minutes / 60, [1, 2, 3, 4, 6, 8, 12]);
    return { cron: k === 1 ? '0 * * * *' : `0 */${k} * * *`, every: `${k} saat` };
  }
  const k = Math.min(7, Math.round(minutes / 1440));
  return { cron: k === 1 ? '0 0 * * *' : `0 0 */${k} * *`, every: t('{0} gün', k) };
}

const pad = (n: number) => String(n).padStart(2, '0');
export const fmtTime = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** Zamanı gelen işler (dakikada en çok bir kez); süresi dolan ve tetiklenen tek seferlik işler listeden çıkar. */
export function dueJobs(jobs: CronJob[], now: Date): CronJob[] {
  const minute = Math.floor(now.getTime() / 60_000),
    due: CronJob[] = [];
  for (const j of [...jobs]) {
    const expired = j.recurring && now.getTime() - j.created > CRON_TTL;
    if (!expired && (j.last === minute || !cronMatches(parseCron(j.cron)!, now))) continue;
    if (expired || !j.recurring) jobs.splice(jobs.indexOf(j), 1);
    if (!expired) {
      j.last = minute;
      due.push(j);
    }
  }
  return due;
}
