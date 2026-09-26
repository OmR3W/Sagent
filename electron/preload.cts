import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('sagentAPI', {
  chatStreamStart: (messages: any[], requestId: number, disableNativeTools?: boolean) => ipcRenderer.invoke('chat-stream-start', messages, requestId, disableNativeTools),
  onChatStreamChunk: (callback: (data: { requestId: number; chunk: string }) => void) => {
    ipcRenderer.on('chat-stream-chunk', (event, data) => callback(data));
  },
  offChatStreamChunk: () => {
    ipcRenderer.removeAllListeners('chat-stream-chunk');
  },
  stopChatStream: () => ipcRenderer.send('chat-stream-stop'),
  listDir: (path: string) => ipcRenderer.invoke('list-dir', path),
  readFile: (path: string) => ipcRenderer.invoke('read-file', path),
  writeFile: (path: string, content: string) => ipcRenderer.invoke('write-file', path, content),
  searchDir: (dir: string, keyword: string, ext?: string) => ipcRenderer.invoke('search-dir', dir, keyword, ext),
  searchWeb: (query: string) => ipcRenderer.invoke('search-web', query),
  deleteFile: (path: string) => ipcRenderer.invoke('delete-file', path),
  renameFile: (oldPath: string, newPath: string) => ipcRenderer.invoke('rename-file', oldPath, newPath),
  appendFile: (path: string, content: string) => ipcRenderer.invoke('append-file', path, content),
  readOutline: (path: string) => ipcRenderer.invoke('read-outline', path),
  readLines: (filePath: string, start: number, end: number) => ipcRenderer.invoke('read-lines', filePath, start, end),
  mapProject: (dir: string) => ipcRenderer.invoke('map-project', dir),
  readBrowser: (url: string) => ipcRenderer.invoke('read-browser', url),
  runCommand: (command: string, cwd: string) => ipcRenderer.invoke('run-command', command, cwd),
  spawnCommand: (command: string, cwd: string, id: string) => ipcRenderer.invoke('spawn-command', command, cwd, id),
  onTerminalOut: (id: string, callback: (data: string) => void) => {
    ipcRenderer.on(`terminal-out-${id}`, (event, data) => callback(data));
  },
  offTerminalOut: (id: string) => {
    ipcRenderer.removeAllListeners(`terminal-out-${id}`);
  },
  onTerminalErr: (id: string, callback: (data: string) => void) => {
    ipcRenderer.on(`terminal-err-${id}`, (event, data) => callback(data));
  },
  offTerminalErr: (id: string) => {
    ipcRenderer.removeAllListeners(`terminal-err-${id}`);
  },
  sendInput: (id: string, input: string) => ipcRenderer.invoke('send-input', id, input),
  killProcess: (id: string) => ipcRenderer.invoke('kill-process', id),
  restoreFile: (path: string) => ipcRenderer.invoke('restore-file', path),
  lspCheck: (filePath: string) => ipcRenderer.invoke('lsp-check', filePath),
  buildRag: (dir: string) => ipcRenderer.invoke('build-rag', dir),
  ragSearch: (query: string) => ipcRenderer.invoke('rag-search', query),
  setSetting: (key: string, value: any) => ipcRenderer.invoke('set-setting', key, value),
  getSettings: () => ipcRenderer.invoke('get-settings'),
  getLocalModels: () => ipcRenderer.invoke('get-local-models'),
  checkConnection: () => ipcRenderer.invoke('check-connection'),
  selectFolder: () => ipcRenderer.invoke('select-folder'),
  cargoCheck: (projectDir: string) => ipcRenderer.invoke('cargo-check', projectDir),
  runSubAgent: (role: string, task: string, context: string, requestedModel: string) => ipcRenderer.invoke('run-sub-agent', role, task, context, requestedModel),
  getSessions: () => ipcRenderer.invoke('get-sessions'),
  getSession: (id: string) => ipcRenderer.invoke('get-session', id),
  saveSession: (session: any) => ipcRenderer.invoke('save-session', session),
  deleteSession: (id: string) => ipcRenderer.invoke('delete-session', id),
  showNotification: (title: string, body: string) => ipcRenderer.invoke('show-notification', title, body),
  browserAction: (action: string, params: { url?: string; x?: string; y?: string; text?: string }) => ipcRenderer.invoke('browser-action', action, params),
  captureWindow: (titleQuery: string) => ipcRenderer.invoke('capture-window', titleQuery)
})
