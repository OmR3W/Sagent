const { contextBridge, ipcRenderer } = require('electron');

let agentListener = null;

contextBridge.exposeInMainWorld('sagentAPI', {
  agentRun: payload => ipcRenderer.invoke('agent-run', payload),
  agentStop: chatId => ipcRenderer.send('agent-stop', chatId),
  agentStopCall: callId => ipcRenderer.send('agent-stop-call', callId),
  agentQueue: (chatId, root, msg) => ipcRenderer.invoke('agent-queue', chatId, root, msg),
  agentPermission: (id, decision) => ipcRenderer.send('agent-permission', id, decision),
  agentTasks: (chatId, root) => ipcRenderer.invoke('agent-tasks', chatId, root),
  agentTaskStop: (chatId, root, id) => ipcRenderer.invoke('agent-task-stop', chatId, root, id),
  cronLoop: (chatId, root, spec, prompt) => ipcRenderer.invoke('cron-loop', chatId, root, spec, prompt),
  agentRewind: (chatId, root, messageId) => ipcRenderer.invoke('agent-rewind', chatId, root, messageId),
  agentCheckpoints: (chatId, root) => ipcRenderer.invoke('agent-checkpoints', chatId, root),
  agentTurnBase: (chatId, root, paths) => ipcRenderer.invoke('agent-turn-base', chatId, root, paths),
  agentCompact: (chatId, root, messages, focus) => ipcRenderer.invoke('agent-compact', chatId, root, messages, focus),
  agentBtw: payload => ipcRenderer.invoke('agent-btw', payload),
  agentBtwStop: chatId => ipcRenderer.send('agent-btw-stop', chatId),
  worktreeAdd: (project, name) => ipcRenderer.invoke('worktree-add', project, name),
  worktreeMerge: (wt, message) => ipcRenderer.invoke('worktree-merge', wt, message),
  worktreeRemove: wt => ipcRenderer.invoke('worktree-remove', wt),
  worktreeStat: wt => ipcRenderer.invoke('worktree-stat', wt),
  debugConfigs: root => ipcRenderer.invoke('debug-configs', root),
  debugStart: (root, cfg, breakpoints, file) => ipcRenderer.invoke('debug-start', root, cfg, breakpoints, file),
  debugCommand: cmd => ipcRenderer.invoke('debug-command', cmd),
  debugBreakpoints: (file, lines) => ipcRenderer.invoke('debug-breakpoints', file, lines),
  debugVariables: ref => ipcRenderer.invoke('debug-variables', ref),
  debugEvaluate: (expr, frameId) => ipcRenderer.invoke('debug-evaluate', expr, frameId),
  onAgentEvent: callback => {
    if (agentListener) ipcRenderer.removeListener('agent-event', agentListener);
    agentListener = (_event, chatId, ev) => callback(chatId, ev);
    ipcRenderer.on('agent-event', agentListener);
  },
  offAgentEvent: () => {
    if (agentListener) ipcRenderer.removeListener('agent-event', agentListener);
    agentListener = null;
  },
  listDir: path => ipcRenderer.invoke('list-dir', path),
  readFile: path => ipcRenderer.invoke('read-file', path),
  writeFile: (path, content) => ipcRenderer.invoke('write-file', path, content),
  listFiles: root => ipcRenderer.invoke('list-files', root),
  listSkills: root => ipcRenderer.invoke('list-skills', root),
  mcpResources: root => ipcRenderer.invoke('mcp-resources', root),
  mcpComplete: (name, args) => ipcRenderer.invoke('mcp-complete', name, args),
  complete: (prefix, suffix) => ipcRenderer.invoke('complete', prefix, suffix),
  inlineEdit: req => ipcRenderer.invoke('inline-edit', req),
  predictEdit: req => ipcRenderer.invoke('predict-edit', req),
  inlineEditStop: () => ipcRenderer.send('inline-edit-stop'),
  watchRoot: root => ipcRenderer.invoke('watch-root', root),
  lspSync: (roots, path, text) => ipcRenderer.send('lsp-sync', roots, path, text),
  lspReset: () => ipcRenderer.send('lsp-reset'),
  lspStatus: () => ipcRenderer.invoke('lsp-status'),
  lspRequest: (roots, path, method, params, text) => ipcRenderer.invoke('lsp-request', roots, path, method, params, text),
  search: (root, query) => ipcRenderer.invoke('search', root, query),
  discoverTests: root => ipcRenderer.invoke('tests-discover', root),
  runTests: req => ipcRenderer.invoke('tests-run', req),
  stopTests: () => ipcRenderer.send('tests-stop'),
  git: (root, args, input) => ipcRenderer.invoke('git', root, args, input),
  ghPr: root => ipcRenderer.invoke('gh-pr', root),
  ghFailedLog: (root, check) => ipcRenderer.invoke('gh-failed-log', root, check),
  ghIssues: root => ipcRenderer.invoke('gh-issues', root),
  ghIssuePrompt: (root, n) => ipcRenderer.invoke('gh-issue-prompt', root, n),
  ghInstallReview: top => ipcRenderer.invoke('gh-install-review', top),
  gitCommitMessage: root => ipcRenderer.invoke('git-commit-message', root),
  ptyCreate: (cwd, cols, rows) => ipcRenderer.invoke('pty-create', cwd, cols, rows),
  ptyWrite: (id, data) => ipcRenderer.send('pty-write', id, data),
  ptyResize: (id, cols, rows) => ipcRenderer.send('pty-resize', id, cols, rows),
  ptyKill: id => ipcRenderer.send('pty-kill', id),
  browserPick: () => ipcRenderer.invoke('browser-pick'),
  /** Dosyayı tarayıcı panelinde canlı önizler (değişince yenilenir). */
  browserPreview: file => ipcRenderer.invoke('browser-preview', file),
  crashLog: (kind, message, stack) => ipcRenderer.send('crash-log', kind, message, stack),
  /** "#" notu → { label } | { error } */
  memoryNote: (root, target, text) => ipcRenderer.invoke('memory-note', root, target, text),
  memoryFile: (root, target) => ipcRenderer.invoke('memory-file', root, target),
  agentContext: o => ipcRenderer.invoke('agent-context', o),
  agentEnd: (chatId, reason) => ipcRenderer.send('agent-end', chatId, reason),
  subagents: root => ipcRenderer.invoke('subagents', root),
  subagentCreate: (root, scope, def) => ipcRenderer.invoke('subagent-create', root, scope, def),
  subagentDelete: (root, file) => ipcRenderer.invoke('subagent-delete', root, file),
  chatExport: o => ipcRenderer.invoke('chat-export', o),
  outputStyles: root => ipcRenderer.invoke('output-styles', root),
  outputStyleSet: (root, name) => ipcRenderer.invoke('output-style-set', root, name),
  browserPickCancel: () => ipcRenderer.send('browser-pick-cancel'),
  /** pty-data / pty-exit / fs-changed / git-changed / lsp-diagnostics / lsp-apply-edit / debug-event / browser-show / mcp-elicit / mcp-elicit-done dinler; dinlemeyi bırakan fonksiyonu döndürür. */
  on: (channel, callback) => {
    if (
      ![
        'pty-data',
        'pty-exit',
        'fs-changed',
        'git-changed',
        'lsp-diagnostics',
        'lsp-apply-edit',
        'debug-event',
        'browser-show',
        'mcp-elicit',
        'mcp-elicit-done',
      ].includes(channel)
    )
      throw new Error(`Bilinmeyen kanal: ${channel}`);
    const listener = (_event, ...args) => callback(...args);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
  setSetting: (key, value) => ipcRenderer.invoke('set-setting', key, value),
  getSettings: () => ipcRenderer.invoke('get-settings'),
  setLang: lang => ipcRenderer.send('set-lang', lang),
  mcpStatus: root => ipcRenderer.invoke('mcp-status', root),
  permissionsGet: root => ipcRenderer.invoke('permissions-get', root),
  permissionsEdit: (root, scope, kind, text, add) => ipcRenderer.invoke('permissions-edit', root, scope, kind, text, add),
  mcpGetConfig: () => ipcRenderer.invoke('mcp-get-config'),
  mcpSetConfig: text => ipcRenderer.invoke('mcp-set-config', text),
  mcpApprove: (root, key) => ipcRenderer.invoke('mcp-approve', root, key),
  mcpReconnect: (root, name) => ipcRenderer.invoke('mcp-reconnect', root, name),
  mcpLogin: (root, name) => ipcRenderer.invoke('mcp-login', root, name),
  mcpLoginCancel: () => ipcRenderer.invoke('mcp-login-cancel'),
  mcpLogout: (root, name) => ipcRenderer.invoke('mcp-logout', root, name),
  mcpElicitPending: () => ipcRenderer.invoke('mcp-elicit-pending'),
  /** action: accept | decline | cancel → { error? } (form geçersizse pencere açık kalır) */
  mcpElicitReply: (id, action, values) => ipcRenderer.invoke('mcp-elicit-reply', id, action, values),
  /** ACP ajanları (özel + kayıt defteri); force: kayıt defterini yeniden indir */
  acpAgents: force => ipcRenderer.invoke('acp-agents', force),
  acpAuthMethods: id => ipcRenderer.invoke('acp-auth-methods', id),
  /** → { ok } | { command } (terminal yöntemi: terminalde çalıştırılacak) | { error } */
  acpAuthenticate: (id, methodId) => ipcRenderer.invoke('acp-authenticate', id, methodId),
  pluginsState: root => ipcRenderer.invoke('plugins-state', root),
  pluginOp: (root, op, arg) => ipcRenderer.invoke('plugin-op', root, op, arg),
  getLocalModels: () => ipcRenderer.invoke('get-local-models'),
  ollamaPull: name => ipcRenderer.invoke('ollama-pull', name),
  ollamaPullStop: () => ipcRenderer.send('ollama-pull-stop'),
  modelMemory: () => ipcRenderer.invoke('model-memory'),
  onOllamaPull: cb => {
    const l = (_e, p) => cb(p);
    ipcRenderer.on('ollama-pull-progress', l);
    return () => ipcRenderer.removeListener('ollama-pull-progress', l);
  },
  getModelMaxContext: modelKey => ipcRenderer.invoke('get-model-max-context', modelKey),
  checkConnection: () => ipcRenderer.invoke('check-connection'),
  startAi: () => ipcRenderer.invoke('start-ai'),
  stopAi: () => ipcRenderer.invoke('stop-ai'),
  selectFolder: () => ipcRenderer.invoke('select-folder'),
  getSessions: () => ipcRenderer.invoke('get-sessions'),
  searchSessions: query => ipcRenderer.invoke('search-sessions', query),
  getSession: id => ipcRenderer.invoke('get-session', id),
  saveSession: session => ipcRenderer.invoke('save-session', session),
  deleteSession: id => ipcRenderer.invoke('delete-session', id),
  showNotification: (title, body) => ipcRenderer.invoke('show-notification', title, body),
});
