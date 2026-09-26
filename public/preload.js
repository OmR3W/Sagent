const { contextBridge, ipcRenderer } = require('electron');

let agentListener = null;

contextBridge.exposeInMainWorld('sagentAPI', {
  agentRun: (payload) => ipcRenderer.invoke('agent-run', payload),
  agentStop: () => ipcRenderer.send('agent-stop'),
  agentPermission: (id, decision) => ipcRenderer.send('agent-permission', id, decision),
  agentRewind: (chatId, messageId) => ipcRenderer.invoke('agent-rewind', chatId, messageId),
  agentCompact: (chatId, root, messages, focus) => ipcRenderer.invoke('agent-compact', chatId, root, messages, focus),
  onAgentEvent: (callback) => {
    if (agentListener) ipcRenderer.removeListener('agent-event', agentListener);
    agentListener = (_event, chatId, ev) => callback(chatId, ev);
    ipcRenderer.on('agent-event', agentListener);
  },
  offAgentEvent: () => {
    if (agentListener) ipcRenderer.removeListener('agent-event', agentListener);
    agentListener = null;
  },
  listDir: (path) => ipcRenderer.invoke('list-dir', path),
  readFile: (path) => ipcRenderer.invoke('read-file', path),
  writeFile: (path, content) => ipcRenderer.invoke('write-file', path, content),
  runCommand: (command, cwd) => ipcRenderer.invoke('run-command', command, cwd),
  setSetting: (key, value) => ipcRenderer.invoke('set-setting', key, value),
  getSettings: () => ipcRenderer.invoke('get-settings'),
  mcpStatus: (root) => ipcRenderer.invoke('mcp-status', root),
  mcpGetConfig: () => ipcRenderer.invoke('mcp-get-config'),
  mcpSetConfig: (text) => ipcRenderer.invoke('mcp-set-config', text),
  mcpApprove: (root, key) => ipcRenderer.invoke('mcp-approve', root, key),
  mcpReconnect: (root, name) => ipcRenderer.invoke('mcp-reconnect', root, name),
  getLocalModels: () => ipcRenderer.invoke('get-local-models'),
  getModelMaxContext: (modelKey) => ipcRenderer.invoke('get-model-max-context', modelKey),
  checkConnection: () => ipcRenderer.invoke('check-connection'),
  selectFolder: () => ipcRenderer.invoke('select-folder'),
  getSessions: () => ipcRenderer.invoke('get-sessions'),
  getSession: (id) => ipcRenderer.invoke('get-session', id),
  saveSession: (session) => ipcRenderer.invoke('save-session', session),
  deleteSession: (id) => ipcRenderer.invoke('delete-session', id),
  showNotification: (title, body) => ipcRenderer.invoke('show-notification', title, body),
});
