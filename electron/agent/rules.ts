// Claude Code uyumlu izin kuralları: settings.json → "permissions": { "allow": [], "ask": [], "deny": [] }.
// Öncelik deny > ask > allow. Bash(npm run test:*) önek, * joker; Read/Edit(yol) gitignore kalıbı; WebFetch(domain:x); mcp__sunucu[__araç].
// ponytail: birleşik komutlar tırnak gözetmeden bölünür; grep/glob sonuçları Read deny'ına göre süzülmez (arama kökü süzülür).
import os from 'node:os';
import path from 'node:path';
import ignoreLib from 'ignore';

export interface Rule {
  kind: 'allow' | 'ask' | 'deny';
  tool: string;
  spec?: string;
  text: string;
  scope: 'user' | 'project';
}
/** tools: Claude Code ve Sagent adları (Bash, Edit, Write, mcp__x__y…). */
export interface Check {
  tools: string[];
  command?: string;
  path?: string;
  domain?: string;
}

export function parseRules(perms: unknown, scope: Rule['scope']): Rule[] {
  const out: Rule[] = [];
  for (const kind of ['allow', 'ask', 'deny'] as const) {
    const list = (perms as Record<string, unknown> | null)?.[kind];
    for (const text of Array.isArray(list) ? list : []) {
      const m = typeof text === 'string' && /^([^()\s]+)(?:\(([\s\S]*)\))?$/.exec(text.trim());
      if (m) out.push({ kind, tool: m[1], spec: m[2] === undefined || m[2] === '*' ? undefined : m[2], text, scope });
    }
  }
  return out;
}

const glob = (s: string, whole = true) =>
  new RegExp(
    `^${s
      .split('*')
      .map(p => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*')}${whole ? '$' : ''}`,
  );

/** mcp__sunucu tüm araçlarını kapsar; * joker. */
const toolMatch = (rule: string, tools: string[]) => tools.some(t => glob(rule).test(t) || (rule.startsWith('mcp__') && t.startsWith(rule + '__')));

function pathMatch(spec: string, abs: string, root: string): boolean {
  let base = root,
    pat = spec;
  if (spec.startsWith('//')) {
    pat = spec.slice(2);
    const drive = process.platform === 'win32' && /^([a-z])\//i.exec(pat);
    base = drive ? `${drive[1]}:\\` : path.parse(abs).root;
    if (drive) pat = pat.slice(2);
  } else if (spec.startsWith('~/')) {
    base = os.homedir();
    pat = spec.slice(2);
  } else pat = spec.replace(/^\.?\//, ''); // "/yol" ve "./yol": proje kökünden
  const rel = path.relative(base, abs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
  return ignoreLib().add(pat).ignores(rel.split(path.sep).join('/'));
}

function specMatch(r: Rule, c: Check, root: string): boolean {
  if (r.spec === undefined) return true;
  if (c.command !== undefined)
    return r.spec.endsWith(':*') ? glob(r.spec.slice(0, -2)).test(c.command) || glob(r.spec.slice(0, -2) + ' *').test(c.command) : glob(r.spec).test(c.command);
  if (c.path !== undefined) return pathMatch(r.spec, c.path, root);
  if (c.domain !== undefined) return r.spec.startsWith('domain:') && glob(r.spec.slice(7)).test(c.domain);
  return false;
}

/** Birleşik komutun parçaları: deny/ask herhangi birine, allow hepsine uymalı. */
export const commandParts = (command: string) =>
  command
    .split(/&&|\|\||[;&|\n]/)
    .map(s => s.trim())
    .filter(Boolean);

export function decide(rules: Rule[], c: Check, root: string): { kind: Rule['kind']; rule: string } | undefined {
  const parts: (string | undefined)[] = c.command !== undefined ? commandParts(c.command) : [undefined];
  const hit = (kind: Rule['kind'], command?: string) => rules.find(r => r.kind === kind && toolMatch(r.tool, c.tools) && specMatch(r, { ...c, command }, root));
  for (const kind of ['deny', 'ask'] as const) {
    for (const p of parts) {
      const r = hit(kind, p);
      if (r) return { kind, rule: r.text };
    }
  }
  if (c.command !== undefined && /\$\(|`/.test(c.command)) return undefined; // komut yerleştirmesi önekle izinlenmez
  const allowed = parts.map(p => hit('allow', p));
  return allowed.length && allowed.every(Boolean) ? { kind: 'allow', rule: allowed[0]!.text } : undefined;
}

/** Özelliksiz deny (örn. "WebSearch", "mcp__github"): araç modele hiç sunulmaz. */
export const toolDenied = (rules: Rule[], tools: string[]) => rules.some(r => r.kind === 'deny' && r.spec === undefined && toolMatch(r.tool, tools));
