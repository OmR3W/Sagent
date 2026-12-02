// MCP elicitation (form modu): sunucunun istediği düz şema → form alanları; formdan gelen ham değerler şemaya göre
// türlenip doğrulanır. Renderer sadece alanları çizer, kuralların hepsi burada.
import type { ElicitRequestFormParams } from '@modelcontextprotocol/sdk/types.js';
import type { ElicitField, ElicitValue } from '../../src/types.ts';
import { t } from '../i18n.ts';

export function elicitFields(schema: ElicitRequestFormParams['requestedSchema']): ElicitField[] {
  const required = new Set(schema.required ?? []);
  return Object.entries(schema.properties).map(([key, p]: [string, any]) => {
    const f: ElicitField = { key, title: p.title || key, description: p.description, required: required.has(key), kind: 'text', default: p.default };
    if (p.type === 'boolean') f.kind = 'boolean';
    else if (p.type === 'number' || p.type === 'integer') Object.assign(f, { kind: p.type, min: p.minimum, max: p.maximum });
    else if (p.type === 'array') {
      const items = p.items?.enum
        ? p.items.enum.map((v: string) => ({ value: v, label: v }))
        : (p.items?.anyOf ?? []).map((o: any) => ({ value: o.const, label: o.title }));
      Object.assign(f, { kind: 'multi', options: items, min: p.minItems, max: p.maxItems });
    } else if (p.enum) Object.assign(f, { kind: 'select', options: p.enum.map((v: string, i: number) => ({ value: v, label: p.enumNames?.[i] ?? v })) });
    else if (p.oneOf) Object.assign(f, { kind: 'select', options: p.oneOf.map((o: any) => ({ value: o.const, label: o.title })) });
    else Object.assign(f, { format: p.format, min: p.minLength, max: p.maxLength });
    return f;
  });
}

const FORMAT = (): Record<NonNullable<ElicitField['format']>, [(s: string) => boolean, string]> => ({
  email: [s => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s), t('geçerli bir e-posta olmalı')],
  uri: [s => URL.canParse(s), t('geçerli bir adres (URL) olmalı')],
  date: [s => /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s)), t('YYYY-AA-GG biçiminde tarih olmalı')],
  'date-time': [
    s => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(s) && !isNaN(Date.parse(s)),
    t('saat dilimli tarih-saat olmalı (ör. 2026-01-31T09:00:00+03:00)'),
  ],
});

/** Formdan gelen ham değerler (metin kutuları string, onay kutuları boolean, çoklu seçim string[]). */
export function elicitContent(fields: ElicitField[], raw: Record<string, unknown>): { content: Record<string, ElicitValue> } | { error: string } {
  const content: Record<string, ElicitValue> = {};
  for (const f of fields) {
    const v = raw[f.key];
    const bad = (why: string) => ({ error: `"${f.title}" ${why}` });
    if (f.kind === 'boolean') {
      content[f.key] = v === true;
      continue;
    }
    if (v === undefined || v === '' || (Array.isArray(v) && !v.length)) {
      if (f.required && f.kind !== 'multi') return bad(t('gerekli'));
      if (f.kind !== 'multi' || (!f.required && !f.min)) continue; // boş çoklu seçim: zorunluysa [] gider, min kontrol edilir
    }
    if (f.kind === 'number' || f.kind === 'integer') {
      const n = typeof v === 'number' ? v : Number(String(v).trim().replace(',', '.'));
      if (!Number.isFinite(n)) return bad(t('sayı olmalı'));
      if (f.kind === 'integer' && !Number.isInteger(n)) return bad(t('tam sayı olmalı'));
      if (f.min !== undefined && n < f.min) return bad(t('en az {0} olmalı', f.min));
      if (f.max !== undefined && n > f.max) return bad(t('en fazla {0} olmalı', f.max));
      content[f.key] = n;
    } else if (f.kind === 'multi') {
      const list = Array.isArray(v) ? v.map(String) : [];
      if (list.some(x => !f.options!.some(o => o.value === x))) return bad(t('listede olmayan bir seçim içeriyor'));
      if (f.min !== undefined && list.length < f.min) return bad(t('için en az {0} seçim gerekli', f.min));
      if (f.max !== undefined && list.length > f.max) return bad(t('için en fazla {0} seçim yapılabilir', f.max));
      content[f.key] = list;
    } else {
      const s = String(v);
      if (f.kind === 'select') {
        if (!f.options!.some(o => o.value === s)) return bad(t('listeden seçilmeli'));
      } else {
        if (f.min !== undefined && s.length < f.min) return bad(t('en az {0} karakter olmalı', f.min));
        if (f.max !== undefined && s.length > f.max) return bad(t('en fazla {0} karakter olmalı', f.max));
        if (f.format && !FORMAT()[f.format][0](s)) return bad(FORMAT()[f.format][1]);
      }
      content[f.key] = s;
    }
  }
  return { content };
}
