/** Komutu baştaki `cd <dizin>` ve geri kalanı olarak ayırır. Sadece EN BAŞTAKİ cd kalıcı dizini
 * değiştirir; aradaki cd'ler o komutun kendi kabuğunda kalır. */
export function splitLeadingCd(command: string): { cd: string | null; rest: string } {
  const text = command.trim();
  if (!/^cd(\s|\.|\\|\/)/i.test(text)) return { cd: null, rest: text };
  const m = /^cd\s*((?:"[^"]*"|'[^']*'|[^;&|])+?)\s*(?:&&|;|$)/i.exec(text);
  if (!m) return { cd: null, rest: text };
  return { cd: m[1].trim().replace(/^(["'])(.*)\1$/, '$2'), rest: text.slice(m[0].length).trim() };
}

/** `a && b` → `a; if ($?) { b }`: PowerShell 5.1'de && yok; `;` ise a başarısız olsa da b'yi çalıştırırdı.
 * ponytail: tırnak içindeki "&&" de bölünür; gerçek kabuk (node-pty) Faz 1'de gelince bu kalkar. */
export function andToPowerShell(command: string): string {
  const parts = command.split(/\s*&&\s*/).filter(Boolean);
  return parts.reduceRight((acc, p) => (acc ? `${p}; if ($?) { ${acc} }` : p), '');
}
