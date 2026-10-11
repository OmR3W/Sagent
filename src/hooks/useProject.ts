import { useEffect, useState } from 'react';
import { baseName, joinPath, samePath } from '../paths';

/** Açık proje kökü (ajanın da kökü) ve sohbete @ ile eklenecek dosyalar. */
export function useProject(canSwitch: () => boolean) {
  const [root, setRoot] = useState<string | null>(null);
  const [contextFiles, setContextFiles] = useState<string[]>([]);

  // Son projeyi geri aç (hâlâ duruyorsa).
  useEffect(() => {
    window.sagentAPI.getSettings().then(async (s: { lastProjectPath?: string }) => {
      const last = s?.lastProjectPath;
      if (last && Array.isArray(await window.sagentAPI.listDir(last))) setRoot(r => r ?? last);
    });
  }, []);

  useEffect(() => {
    if (root) window.sagentAPI.setSetting('lastProjectPath', root);
  }, [root]);

  /** Klasörü açar (zaten açıksa dokunmaz); kullanıcı kaydedilmemiş dosyalar yüzünden vazgeçerse false. */
  const open = (dir: string) => {
    if (root && samePath(dir, root)) return true;
    if (!canSwitch()) return false;
    setRoot(dir);
    setContextFiles([]);
    return true;
  };

  /** Klasör seçtirir ve açar; açılan klasörü döner. */
  const selectFolder = async () => {
    const dir: string | null = await window.sagentAPI.selectFolder();
    return dir && open(dir) ? dir : null;
  };

  const toggleContextFile = (p: string) =>
    setContextFiles(fs => (fs.some(f => samePath(f, p)) ? fs.filter(f => !samePath(f, p)) : [...fs, p]));

  return { root, open, selectFolder, contextFiles, toggleContextFile, clearContextFiles: () => setContextFiles([]) };
}

/** Çalışma alanının dosyaları: gösterilen ad → tam yol. Ana kökte köke göreli, ek köklerde "kökadı/yol". */
export async function listWorkspaceFiles(roots: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const lists: string[][] = await Promise.all(roots.map(r => window.sagentAPI.listFiles(r)));
  roots.forEach((r, i) => {
    for (const rel of lists[i]) {
      const name = i ? `${baseName(r)}/${rel}` : rel;
      if (!out.has(name)) out.set(name, joinPath(r, rel));
    }
  });
  return out;
}
