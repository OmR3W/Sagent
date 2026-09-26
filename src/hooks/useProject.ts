import { useEffect, useState } from 'react';
import { samePath } from '../paths';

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
    if (!root) return;
    window.sagentAPI.watchRoot(root);
    window.sagentAPI.setSetting('lastProjectPath', root);
  }, [root]);

  const selectFolder = async () => {
    const dir: string | null = await window.sagentAPI.selectFolder();
    if (!dir || (root && samePath(dir, root)) || !canSwitch()) return;
    setRoot(dir);
    setContextFiles([]);
  };

  const toggleContextFile = (p: string) =>
    setContextFiles(fs => (fs.some(f => samePath(f, p)) ? fs.filter(f => !samePath(f, p)) : [...fs, p]));

  return { root, selectFolder, contextFiles, toggleContextFile, clearContextFiles: () => setContextFiles([]) };
}
