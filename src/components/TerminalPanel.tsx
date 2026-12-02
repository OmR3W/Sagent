import React, { useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { isLight, onThemeChange } from '../theme';

import { t } from '../i18n';

export interface TerminalHandle {
  /** Komutu etkin terminale yapıştırır (Enter'a kullanıcı basar); terminal yoksa açar. */
  run(command: string): void;
}

interface Props {
  ref: React.Ref<TerminalHandle>;
  root: string | null;
  visible: boolean;
  /** Terminal / Sorunlar / Hata ayıklama seçici; panel başlığının solunda. */
  switcher: React.ReactNode;
  onHide: () => void;
}

interface Tab {
  key: number;
  exited: boolean;
  initial?: string;
}
interface View {
  paste(text: string): void;
  focus(): void;
}

const DARK = {
  background: '#131416',
  foreground: '#e8e9ec',
  cursor: '#7ea6ff',
  selectionBackground: '#7ea6ff44',
  black: '#1f2125',
  red: '#f08a80',
  green: '#5fca8c',
  yellow: '#e9a23b',
  blue: '#7ea6ff',
  magenta: '#c99bf0',
  cyan: '#6fcfd6',
  white: '#e8e9ec',
};
const LIGHT = {
  background: '#ffffff',
  foreground: '#1c1e22',
  cursor: '#2c5fd4',
  selectionBackground: '#2c5fd433',
  black: '#1c1e22',
  red: '#c5372b',
  green: '#1d8549',
  yellow: '#b06a00',
  blue: '#2c5fd4',
  magenta: '#8a3fc4',
  cyan: '#127f8a',
  white: '#858a94',
  brightBlack: '#555a63',
  brightWhite: '#555a63',
};
const theme = () => (isLight() ? LIGHT : DARK);

let nextKey = 1;

const XTerm: React.FC<{ root: string | null; active: boolean; initial?: string; register: (v: View | null) => void; onExit: () => void }> = ({
  root,
  active,
  initial,
  register,
  onExit,
}) => {
  const box = useRef<HTMLDivElement>(null);
  const fitRef = useRef<() => void>(() => {});
  const termRef = useRef<Terminal | null>(null);
  const exitRef = useRef(onExit);
  exitRef.current = onExit;

  useEffect(() => {
    const api = window.sagentAPI;
    const term = new Terminal({
      fontFamily: "'Cascadia Mono', Consolas, monospace",
      fontSize: 13,
      cursorBlink: true,
      scrollback: 5000,
      theme: theme(),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(box.current!);
    termRef.current = term;
    let id: number | null = null;
    let disposed = false;
    const offs: (() => void)[] = [
      onThemeChange(() => {
        term.options.theme = theme();
      }),
    ];
    fitRef.current = () => {
      if (!box.current?.offsetWidth) return; // gizliyken ölçülemez
      fit.fit();
      if (id !== null) api.ptyResize(id, term.cols, term.rows);
    };
    fitRef.current();

    term.attachCustomKeyEventHandler(e => {
      if (e.type !== 'keydown' || !e.ctrlKey) return true;
      if (e.key === 'c' && term.hasSelection()) {
        navigator.clipboard.writeText(term.getSelection());
        term.clearSelection();
        return false;
      }
      if (e.key === 'v') return false; // tarayıcının yapıştırma olayı xterm'e gider
      if (e.key === '`' || e.key === 'p') return false; // uygulama kısayolları
      return true;
    });

    api.ptyCreate(root, term.cols, term.rows).then((pid: number) => {
      if (disposed) {
        api.ptyKill(pid);
        return;
      }
      id = pid;
      offs.push(
        api.on('pty-data', (i: number, d: string) => {
          if (i === pid) term.write(d);
        }),
      );
      offs.push(
        api.on('pty-exit', (i: number, code: number) => {
          if (i !== pid) return;
          id = null;
          term.write(t('\r\n\u001b[2m[süreç sonlandı: {0}]\u001b[0m\r\n', code));
          exitRef.current();
        }),
      );
      const input = term.onData(d => {
        if (id !== null) api.ptyWrite(id, d);
      });
      offs.push(() => input.dispose());
      fitRef.current();
      if (initial) term.paste(initial);
    });

    const ro = new ResizeObserver(() => fitRef.current());
    ro.observe(box.current!);
    register({ paste: t => term.paste(t), focus: () => term.focus() });
    return () => {
      disposed = true;
      register(null);
      ro.disconnect();
      offs.forEach(f => f());
      if (id !== null) api.ptyKill(id);
      term.dispose();
    };
    // Kök ve ilk komut terminal açılırken bir kez kullanılır.
  }, []);

  useEffect(() => {
    if (!active) return;
    fitRef.current();
    termRef.current?.focus();
  }, [active]);

  return <div ref={box} className="xterm-box" style={{ display: active ? 'block' : 'none' }} />;
};

export const TerminalPanel: React.FC<Props> = ({ ref, root, visible, switcher, onHide }) => {
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [active, setActive] = useState(0);
  const views = useRef(new Map<number, View>());

  const add = (initial?: string) => {
    const key = nextKey++;
    setTabs(ts => [...ts, { key, exited: false, initial }]);
    setActive(key);
  };
  const close = (key: number) => {
    const rest = tabs.filter(t => t.key !== key);
    setTabs(rest);
    if (key === active) setActive(rest[rest.length - 1]?.key ?? 0);
    if (!rest.length) onHide();
  };

  // Proje değişince terminaller yeni kökte baştan açılır.
  useEffect(() => {
    setTabs([]);
    setActive(0);
  }, [root]);
  useEffect(() => {
    if (visible && !tabs.length) add();
  }, [visible, tabs.length]);

  useImperativeHandle(ref, () => ({
    run(command) {
      const v = views.current.get(active);
      if (!v || tabs.find(t => t.key === active)?.exited) {
        add(command);
        return;
      }
      v.paste(command);
      v.focus();
    },
  }));

  return (
    <div className="terminal-panel" style={{ display: visible ? 'flex' : 'none' }}>
      <div className="terminal-tabs">
        {switcher}
        {tabs.map((tb, i) => (
          <div key={tb.key} className={`terminal-tab ${tb.key === active ? 'terminal-tab--active' : ''}`} onClick={() => setActive(tb.key)}>
            <span>
              {i + 1}
              {t(': terminal')}
              {tb.exited ? t(' (bitti)') : ''}
            </span>
            <button
              onClick={e => {
                e.stopPropagation();
                close(tb.key);
              }}
              title={t('Terminali kapat')}
            >
              ✕
            </button>
          </div>
        ))}
        <button className="terminal-action" onClick={() => add()} title={t('Yeni terminal')}>
          +
        </button>
        <span className="terminal-spacer" />
        <button className="terminal-action" onClick={onHide} title={t('Paneli gizle (Ctrl+`)')} aria-label={t('Paneli gizle')}>
          ✕
        </button>
      </div>
      <div className="terminal-body">
        {tabs.map(t => (
          <XTerm
            key={t.key}
            root={root}
            active={visible && t.key === active}
            initial={t.initial}
            register={v => {
              if (v) views.current.set(t.key, v);
              else views.current.delete(t.key);
            }}
            onExit={() => setTabs(ts => ts.map(x => (x.key === t.key ? { ...x, exited: true } : x)))}
          />
        ))}
      </div>
    </div>
  );
};
