// Hata ayıklama: kesme noktaları (proje başına saklanır), oturum durumu, çağrı yığını, hata ayıklama konsolu.
import { useEffect, useRef, useState } from 'react';
import type { DebugConfig, DebugEvent, DebugFrame, DebugVar } from '../types';
import { t } from '../i18n';

export type Breakpoints = Record<string, number[]>;
export type ConsoleEntry = { kind: 'out'; text: string; category: string } | { kind: 'eval'; expr: string; result: DebugVar | { error: string } };
export type DebugCmd = 'continue' | 'pause' | 'stepOver' | 'stepInto' | 'stepOut' | 'stop';

const key = (root: string) => `sagent.breakpoints:${root}`;
function load(root: string | null): Breakpoints {
  try {
    return root ? JSON.parse(localStorage.getItem(key(root)) ?? '{}') : {};
  } catch {
    return {};
  }
}

export function useDebug(root: string | null, onPaused: (f: DebugFrame) => void) {
  const [breakpoints, setBps] = useState<Breakpoints>(() => load(root));
  const [status, setStatus] = useState<'idle' | 'running' | 'paused'>('idle');
  const [frames, setFrames] = useState<DebugFrame[]>([]);
  const [frame, setFrame] = useState(0);
  const [reason, setReason] = useState('');
  /** Her duraklamada artar: değişken ağacı sıfırdan açılsın. */
  const [pauses, setPauses] = useState(0);
  const [output, setOutput] = useState<ConsoleEntry[]>([]);
  const [configs, setConfigs] = useState<DebugConfig[]>([]);
  const [configName, setConfigName] = useState<string>();
  const pausedCb = useRef(onPaused);
  pausedCb.current = onPaused;

  const log = (e: ConsoleEntry) => setOutput(o => [...o.slice(-1999), e]);

  const refreshConfigs = async () => {
    if (!root) return [];
    const r: { configs: DebugConfig[]; error?: string } = await window.sagentAPI.debugConfigs(root);
    setConfigs(r.configs);
    if (r.error) log({ kind: 'out', category: 'stderr', text: `${r.error}\n` });
    return r.configs;
  };

  useEffect(() => {
    setBps(load(root));
    if (root) window.sagentAPI.debugConfigs(root).then((r: { configs: DebugConfig[] }) => setConfigs(r.configs));
  }, [root]);

  useEffect(
    () =>
      window.sagentAPI.on('debug-event', (ev: DebugEvent) => {
        if (ev.type === 'paused') {
          const i = Math.max(
            0,
            ev.frames.findIndex(f => f.file),
          );
          setStatus('paused');
          setFrames(ev.frames);
          setFrame(i);
          setReason(ev.reason);
          setPauses(n => n + 1);
          if (ev.frames[i]?.file) pausedCb.current(ev.frames[i]);
        } else if (ev.type === 'resumed') {
          setStatus('running');
          setFrames([]);
        } else if (ev.type === 'output') {
          log({ kind: 'out', text: ev.text, category: ev.category });
        } else {
          setStatus('idle');
          setFrames([]);
          log({ kind: 'out', category: 'info', text: t('Oturum bitti{0}.\n', ev.code != null ? t(' (çıkış kodu {0})', ev.code) : '') });
        }
      }),
    [],
  );

  const setBreakpoints = (file: string, lines: number[]) => {
    const sorted = [...new Set(lines)].sort((a, b) => a - b);
    setBps(cur => {
      const next = { ...cur, [file]: sorted };
      if (!sorted.length) delete next[file];
      try {
        if (root) localStorage.setItem(key(root), JSON.stringify(next));
      } catch {
        /* depolama kapalı */
      }
      return next;
    });
    if (status !== 'idle') void window.sagentAPI.debugBreakpoints(file, sorted);
  };

  const toggle = (file: string, line: number) => {
    const cur = breakpoints[file] ?? [];
    setBreakpoints(file, cur.includes(line) ? cur.filter(l => l !== line) : [...cur, line]);
  };

  /** Seçili yapılandırmayla başlatır (çalışıyorsa yeniden başlatır); ${file} = açık dosya. */
  const start = async (file: string | null) => {
    if (!root) return;
    const list = await refreshConfigs();
    const cfg = list.find(c => c.name === configName) ?? list[0];
    setOutput([]);
    setStatus('running');
    const r = await window.sagentAPI.debugStart(root, cfg, breakpoints, file ?? undefined);
    if ('error' in r) {
      setStatus('idle');
      log({ kind: 'out', category: 'stderr', text: `${r.error}\n` });
    }
  };

  const command = (cmd: DebugCmd) => window.sagentAPI.debugCommand(cmd);

  const evaluate = async (expr: string) =>
    log({ kind: 'eval', expr, result: await window.sagentAPI.debugEvaluate(expr, status === 'paused' ? frames[frame]?.id : undefined) });

  const current = status === 'paused' ? frames[frame] : undefined;
  return {
    breakpoints,
    setBreakpoints,
    toggle,
    status,
    frames,
    frame,
    setFrame,
    reason,
    pauses,
    output,
    clearOutput: () => setOutput([]),
    configs,
    config: configs.find(c => c.name === configName) ?? configs[0],
    setConfigName,
    start,
    command,
    evaluate,
    pausedAt: current?.file ? { file: current.file, line: current.line } : null,
  };
}

export type Debug = ReturnType<typeof useDebug>;
