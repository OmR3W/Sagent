const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('sagentAPI', {
  chatStreamStart: (messages, requestId) => ipcRenderer.invoke('chat-stream-start', messages, requestId),
  onChatStreamChunk: (callback) => {
    ipcRenderer.on('chat-stream-chunk', (event, data) => callback(data));
  },
  offChatStreamChunk: () => {
    ipcRenderer.removeAllListeners('chat-stream-chunk');
  },
  stopChatStream: () => ipcRenderer.send('chat-stream-stop'),
  listDir: (path) => ipcRenderer.invoke('list-dir', path),
  readFile: (path) => ipcRenderer.invoke('read-file', path),
  writeFile: (path, content) => ipcRenderer.invoke('write-file', path, content),
  searchDir: (dir, keyword, ext) => ipcRenderer.invoke('search-dir', dir, keyword, ext),
  searchWeb: (query) => ipcRenderer.invoke('search-web', query),
  deleteFile: (path) => ipcRenderer.invoke('delete-file', path),
  renameFile: (oldPath, newPath) => ipcRenderer.invoke('rename-file', oldPath, newPath),
  appendFile: (path, content) => ipcRenderer.invoke('append-file', path, content),
  readOutline: (path) => ipcRenderer.invoke('read-outline', path),
  readLines: (filePath, start, end) => ipcRenderer.invoke('read-lines', filePath, start, end),
  mapProject: (dir) => ipcRenderer.invoke('map-project', dir),
  readBrowser: (url) => ipcRenderer.invoke('read-browser', url),
  runCommand: (command, cwd) => ipcRenderer.invoke('run-command', command, cwd),
  spawnCommand: (command, cwd, id) => ipcRenderer.invoke('spawn-command', command, cwd, id),
  onTerminalOut: (id, callback) => {
    ipcRenderer.on(`terminal-out-${id}`, (event, data) => callback(data));
  },
  offTerminalOut: (id) => {
    ipcRenderer.removeAllListeners(`terminal-out-${id}`);
  },
  onTerminalErr: (id, callback) => {
    ipcRenderer.on(`terminal-err-${id}`, (event, data) => callback(data));
  },
  offTerminalErr: (id) => {
    ipcRenderer.removeAllListeners(`terminal-err-${id}`);
  },
  sendInput: (id, input) => ipcRenderer.invoke('send-input', id, input),
  killProcess: (id) => ipcRenderer.invoke('kill-process', id),
  restoreFile: (path) => ipcRenderer.invoke('restore-file', path),
  lspCheck: (filePath) => ipcRenderer.invoke('lsp-check', filePath),
  buildRag: (dir) => ipcRenderer.invoke('build-rag', dir),
  ragSearch: (query) => ipcRenderer.invoke('rag-search', query),
  setSetting: (key, value) => ipcRenderer.invoke('set-setting', key, value),
  getSettings: () => ipcRenderer.invoke('get-settings'),
  getLocalModels: () => ipcRenderer.invoke('get-local-models'),
  checkConnection: () => ipcRenderer.invoke('check-connection'),
  selectFolder: () => ipcRenderer.invoke('select-folder'),
  cargoCheck: (projectDir) => ipcRenderer.invoke('cargo-check', projectDir),
  runSubAgent: (role, task, context, requestedModel) => ipcRenderer.invoke('run-sub-agent', role, task, context, requestedModel),
  getSessions: () => ipcRenderer.invoke('get-sessions'),
  getSession: (id) => ipcRenderer.invoke('get-session', id),
  saveSession: (session) => ipcRenderer.invoke('save-session', session),
  deleteSession: (id) => ipcRenderer.invoke('delete-session', id),
  showNotification: (title, body) => ipcRenderer.invoke('show-notification', title, body),
  browserAction: (action, params) => ipcRenderer.invoke('browser-action', action, params),
  captureWindow: (titleQuery) => ipcRenderer.invoke('capture-window', titleQuery),
});
