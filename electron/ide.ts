// Editör/terminal tarafı: gerçek terminal (node-pty), proje klasörü izleyici ve dosya listesi.
import { ipcMain, type WebContents } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, type IPty } from 'node-pty'
import { findGitBash, listProjectFiles, type Shell } from './agent/tools.ts'

const terms = new Map<number, IPty>()
let nextTerm = 1

export function killTerminals() {
  for (const p of terms.values()) p.kill()
  terms.clear()
}

function shellCommand(shell: Shell): [string, string[]] {
  if (process.platform !== 'win32') return [process.env.SHELL || '/bin/bash', ['-l']]
  return shell === 'bash' ? [findGitBash() ?? 'bash.exe', ['--login', '-i']] : ['powershell.exe', ['-NoLogo']]
}

// ---------- Klasör izleyici ----------

let watcher: fs.FSWatcher | null = null
let fileCache: { root: string; files: Promise<string[]> } | null = null
const NOISE = /(^|[\\/])(node_modules|\.git)([\\/]|$)/

function watch(root: string | null, wc: WebContents) {
  watcher?.close()
  watcher = null
  fileCache = null
  if (!root) return
  const pending = new Set<string>()
  let timer: NodeJS.Timeout | undefined
  try {
    // ponytail: Linux'ta recursive izleme her klasöre inotify ekler; çok büyük depolarda chokidar'a geç
    watcher = fs.watch(root, { recursive: true }, (_ev, file) => {
      if (!file || NOISE.test(file)) return
      fileCache = null
      pending.add(path.join(root, file))
      timer ??= setTimeout(() => {
        timer = undefined
        if (!wc.isDestroyed()) wc.send('fs-changed', [...pending])
        pending.clear()
      }, 150)
    })
    watcher.on('error', () => { watcher?.close(); watcher = null })
  } catch { /* izlenemeyen klasör: ağaç yine elle yenilenir */ }
}

export function registerIde(getShell: () => Shell) {
  ipcMain.handle('pty-create', (e, cwd: string | null, cols: number, rows: number) => {
    const [file, args] = shellCommand(getShell())
    const id = nextTerm++
    const p = spawn(file, args, {
      name: 'xterm-256color', cols, rows,
      cwd: cwd && fs.existsSync(cwd) ? cwd : os.homedir(),
      env: { ...process.env, TERM_PROGRAM: 'sagent' } as Record<string, string>,
    })
    terms.set(id, p)
    const wc = e.sender
    p.onData(d => { if (!wc.isDestroyed()) wc.send('pty-data', id, d) })
    p.onExit(({ exitCode }) => {
      terms.delete(id)
      if (!wc.isDestroyed()) wc.send('pty-exit', id, exitCode)
    })
    return id
  })
  ipcMain.on('pty-write', (_e, id: number, data: string) => terms.get(id)?.write(data))
  ipcMain.on('pty-resize', (_e, id: number, cols: number, rows: number) => {
    try { terms.get(id)?.resize(Math.max(cols, 2), Math.max(rows, 1)) } catch { /* süreç kapanıyor */ }
  })
  ipcMain.on('pty-kill', (_e, id: number) => { terms.get(id)?.kill(); terms.delete(id) })

  ipcMain.handle('watch-root', (e, root: string | null) => watch(root, e.sender))
  ipcMain.handle('list-files', (_e, root: string) => {
    if (fileCache?.root !== root) fileCache = { root, files: listProjectFiles(root).catch(() => []) }
    return fileCache.files
  })
}
