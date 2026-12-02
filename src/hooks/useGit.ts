import { useCallback, useEffect, useRef, useState } from 'react';
import { parseGitStatus, type GitStatus } from '../text';

export type GitResult = { ok: boolean; out: string; err: string };
export interface Git {
  /** undefined: yükleniyor; null: depo değil (ya da git yok). top: depo kökü (durum yolları buna göre). */
  status: (GitStatus & { top: string }) | null | undefined;
  refresh: () => void;
  /** git komutu çalıştırır, ardından durumu tazeler. */
  run: (args: string[]) => Promise<GitResult>;
}

export function useGit(root: string | null): Git {
  const [status, setStatus] = useState<Git['status']>(undefined);
  const current = useRef(root);
  current.current = root;
  const top = useRef<{ root: string; top: string } | null>(null);

  const refresh = useCallback(async () => {
    if (!root) {
      setStatus(null);
      return;
    }
    const git = (args: string[]): Promise<GitResult> => window.sagentAPI.git(root, args);
    if (top.current?.root !== root) {
      const r = await git(['rev-parse', '--show-toplevel']);
      // git Windows'ta da "C:/a/b" verir; ağaçtaki yollarla eşleşsin diye kökün ayracına çevrilir.
      if (r.ok) top.current = { root, top: root.includes('\\') ? r.out.trim().replace(/\//g, '\\') : r.out.trim() };
    }
    const st = await git(['status', '--porcelain=v1', '-z', '--branch', '--untracked-files=all']);
    if (current.current !== root) return;
    setStatus(st.ok && top.current?.root === root ? { ...parseGitStatus(st.out), top: top.current.top } : null);
    if (!st.ok) top.current = null; // git init sonrası kök yeniden sorulsun
  }, [root]);

  useEffect(() => {
    setStatus(undefined);
    refresh();
    const offs = ['git-changed', 'fs-changed'].map(ch => window.sagentAPI.on(ch, refresh));
    return () => offs.forEach(f => f());
  }, [refresh]);

  const run = async (args: string[]) => {
    const r: GitResult = await window.sagentAPI.git(root, args);
    refresh();
    return r;
  };
  return { status, refresh, run };
}
