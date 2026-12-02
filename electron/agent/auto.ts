// "Otomatik" izin modu: her izin isteği kural + sezgiyle güvenli ya da riskli diye ayrılır.
// Güvenliyse sormadan çalışır; riskliyse kullanıcıya nedeniyle sorulur. Model çağrısı yok: anında ve öngörülebilir.
import path from 'node:path';
import { isInside, type PermAsk } from './tools.ts';
import { t } from '../i18n.ts';

/** Gizli anahtar, kimlik bilgisi ve depo iç yapısı (.env.example gibi örnekler hariç); yolda ya da komut içinde. */
const SENSITIVE =
  /(^|[\\/\s"'=%])(\.env(\.(?!example|sample|template)[^\\/]*)?|\.git|\.ssh|\.aws|\.gnupg|\.kube|\.docker|\.npmrc|\.pypirc|\.netrc|id_(rsa|ed25519|ecdsa)[^\\/]*|[^\\/]+\.(pem|key|p12|pfx|keystore)|credentials[^\\/\s]*)([\\/\s"';|&)]|$)/i;

/** Komut içinde aranan riskli kalıplar; ilk eşleşenin nedeni gösterilir. */
const RISKY = (): [RegExp, string][] => [
  [
    /\b(sudo|doas|runas|su)\s|Set-ExecutionPolicy|\breg(\.exe)?\s+(add|delete|import)\b|\b(chmod|chown|icacls|takeown)\b/i,
    t('yetki ya da sistem ayarı değiştirir'),
  ],
  [
    /\b(shutdown|reboot|mkfs|diskpart|format\s+[a-z]:|dd\s+if=)|\b(kill|killall|pkill|taskkill)\b|Stop-(Process|Service|Computer)|Restart-Computer|\bsc(\.exe)?\s+(stop|delete)\b/i,
    t('süreç durdurur ya da sistemi etkiler'),
  ],
  [/(^|[\s;&|(])(rm|rmdir|rd|del|erase|unlink|shred)\s|Remove-Item|\bri\s|\bfind\b[^|;&]*\s-(delete|exec)\b|\bgit\s+clean\b/i, t('dosya siler')],
  [
    /\bgit\s+(push|reset\s+--hard|checkout\s+(--|\.)|restore\b|rebase|filter-(branch|repo)|branch\s+-D|stash\s+(drop|clear)|commit\b[^|;&]*--amend|tag\s+-d|update-ref|reflog\s+expire)/i,
    t('git geçmişini ya da uzak depoyu değiştirir'),
  ],
  [
    /(?<![\w.-])(curl|wget|scp|sftp|ssh|rsync|ftp|telnet|nc|ncat|socat)\b|Invoke-(WebRequest|RestMethod)|\b(iwr|irm)\s|Net\.WebClient|Start-BitsTransfer/i,
    t('ağa bağlanır'),
  ],
  [/\|\s*(sh|bash|zsh|pwsh|powershell|cmd|iex|python3?|node)\b|Invoke-Expression|\biex\s|\beval\s/i, t('dinamik kod çalıştırır')],
  [
    /\b(npm|pnpm|yarn|bun)\s+(i|install|add)\s+[^-\s]|\bpip3?\s+install\b|\b(cargo|go|gem)\s+install\b|\b(winget|choco|scoop|apt|apt-get|brew|dnf|pacman)\s+(install|add|-S)\b|\bnpx\s+(-y|--yes)\b/i,
    t('yeni paket kurar'),
  ],
  [
    /\b(npm|pnpm|yarn)\s+publish\b|\bdocker\s+(push|rm|rmi|system\s+prune|volume\s+rm)\b|\bkubectl\b|\bterraform\s+(apply|destroy)\b|\bgh\s+(pr\s+(create|merge|close)|release|repo\s+(delete|create)|issue\s+(create|close))\b|\b(vercel|netlify)\b/i,
    t('yayınlar ya da dış hizmeti değiştirir'),
  ],
];

/** Yönlendirmeyle (>, >>, Out-File, Set-Content) proje dışına yazma. ponytail: yalnız mutlak yol; "cd .. && echo > x" kaçar. */
const outsideWrite = (command: string, roots: string[]) => {
  for (const m of command.matchAll(/(?:>>?|Out-File|Set-Content|Add-Content)\s*(?:-(?:FilePath|Path)\s+)?["']?([^\s"'|;&]+)/gi)) {
    const t = m[1].replace(/^~(?=[\\/]|$)/, process.env.USERPROFILE ?? process.env.HOME ?? '~');
    if (/^(\/dev\/null|nul|\$null)$/i.test(t)) continue;
    if (path.isAbsolute(t) && !roots.some(r => isInside(r, t))) return true;
  }
  return false;
};

/** Riskliyse kısa nedeni, güvenliyse null. */
/** roots: proje kökü ve ek çalışma klasörleri. */
export function autoRisk(ask: PermAsk, roots: string[]): string | null {
  const p = ask.path;
  switch (ask.kind) {
    case 'edit':
      const root = p && roots.find(r => isInside(r, p));
      if (!p || !root) return t('proje dışına yazar');
      return SENSITIVE.test(path.relative(root, p)) ? t('gizli ya da korunan dosyaya yazar') : null;
    case 'read':
      return p && SENSITIVE.test(p) ? t('gizli bilgi içerebilecek dosyayı okur') : null;
    case 'bash': {
      const cmd = ask.request.command ?? '';
      for (const [re, why] of RISKY()) if (re.test(cmd)) return why;
      if (outsideWrite(cmd, roots)) return t('proje dışına yazar');
      return SENSITIVE.test(cmd.replace(/\.env\.(example|sample|template)\b/gi, '')) ? t('gizli ya da korunan dosyaya dokunur') : null;
    }
    case 'fetch': {
      // Sorgu ya da parça içeren adres veri taşıyabilir (sızdırma); düz sayfa okuması güvenli sayılır.
      const u = URL.canParse(ask.request.url ?? '') ? new URL(ask.request.url!) : null;
      return !u || u.search || u.hash.length > 1 || u.username ? t('adreste veri gönderebilir') : null;
    }
    case 'mcp':
      return ask.readOnly ? null : t('dış araç (MCP) değişiklik yapabilir');
    default:
      return t('kullanıcı kararı gerekir');
  }
}
