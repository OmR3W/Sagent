import { app, BrowserWindow, ipcMain, dialog, Notification } from 'electron'
import { join, dirname } from 'node:path'
import path from 'node:path'
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import { exec, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import crypto from 'node:crypto'
const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

const execAsync = promisify(exec)


async function ensureSingleLocalModel(targetModel: string): Promise<string> {
  try {
    const { stdout } = await execAsync('lms status');
    const loadedLines = stdout.split('\n').filter(line => line.trim().startsWith('· '));
    const loadedModels = loadedLines.map(line => {
      const parts = line.trim().substring(2).split(' - ');
      return parts[0].trim();
    }).filter(m => m !== '');

    const isLoaded = loadedModels.some((m: string) => m === targetModel || m.includes(targetModel) || targetModel.includes(m));
    
    if (!isLoaded || loadedModels.length > 1) {
      if (loadedModels.length > 0) {
        await execAsync('lms unload --all');
      }
      if (targetModel) {
        await execAsync(`lms load "${targetModel}"`);
      }
      
      const statusRes = await execAsync('lms status');
      const lines = statusRes.stdout.split('\n').filter(line => line.trim().startsWith('· '));
      if (lines.length > 0) {
         return lines[0].trim().substring(2).split(' - ')[0].trim();
      }
    } else if (isLoaded && loadedModels.length === 1) {
       return loadedModels.find((m: string) => m === targetModel || m.includes(targetModel) || targetModel.includes(m)) || targetModel;
    }
  } catch(e) { console.error("Model load error:", e); }
  return targetModel;
}

async function getLoadedLocalModel(): Promise<string> {
  try {
    const { stdout } = await execAsync('lms status');
    const loadedLines = stdout.split('\n').filter(line => line.trim().startsWith('· '));
    if (loadedLines.length > 0) {
      return loadedLines[0].trim().substring(2).split(' - ')[0].trim();
    }
  } catch(e) {}
  return '';
}

async function getFallbackModel(): Promise<string> {
  try {
    const mRes = await fetch('http://127.0.0.1:1234/v1/models');
    if (mRes.ok) {
      const mJson = await mRes.json();
      if (mJson.data && mJson.data.length > 0) {
        return mJson.data[0].id;
      }
    }
  } catch (e) {}
  return 'local-model';
}

let mainWindow: BrowserWindow | null = null;
let activeController: AbortController | null = null;
let persistentWorkingDir: string = '';

let sagentSettings = {
  autoApprove: false,
  apiProvider: 'local', // 'local', 'openai', 'gemini', 'anthropic', 'custom_openai', 'ollama'
  apiBaseUrl: '',
  apiKey: '',
  apiModel: '',
  lastProjectPath: '',
  notificationsEnabled: true,
  localPort: 1234,
  temperature: 0.3,
  autoDevServer: true
};

// SafeStorage encryption for API keys
import { safeStorage } from 'electron';

function encryptString(plainText: string): string {
  if (!plainText) return '';
  if (safeStorage.isEncryptionAvailable()) {
    return safeStorage.encryptString(plainText).toString('base64');
  }
  return plainText;
}

function decryptString(cipherText: string): string {
  if (!cipherText) return '';
  if (safeStorage.isEncryptionAvailable()) {
    try {
      return safeStorage.decryptString(Buffer.from(cipherText, 'base64'));
    } catch {
      return cipherText; // Fallback if not encrypted or changed OS password
    }
  }
  return cipherText;
}

function createWindow() {
  const isDev = !!process.env.VITE_DEV_SERVER_URL;
  const preloadPath = join(__dirname, isDev ? '../public/preload.js' : '../dist/preload.js');

  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    title: 'Sagent AI',
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true, // SECURITY FIX: Enable sandbox
    },
  });

  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
    mainWindow.webContents.openDevTools();
  } else {
    mainWindow.loadFile(join(__dirname, '../dist/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  try {
    const settingsPath = path.join(app.getPath('userData'), 'sagent_settings.json');
    if (fsSync.existsSync(settingsPath)) {
      const data = fsSync.readFileSync(settingsPath, 'utf-8');
      const parsed = JSON.parse(data);
      if (parsed.apiKey) parsed.apiKey = decryptString(parsed.apiKey);
      sagentSettings = { ...sagentSettings, ...parsed };
    }
  } catch (e) {
    console.error('Ayarlar yüklenemedi:', e);
  }
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// Stream handler for local LLM requests
ipcMain.handle('chat-stream-start', async (event, messages) => {
  try {
    if (activeController) {
      activeController.abort();
    }
    activeController = new AbortController();

    let targetModel = sagentSettings.apiModel;
    if (!sagentSettings.apiProvider || sagentSettings.apiProvider === 'local') {
      const loaded = await getLoadedLocalModel();
      if (loaded) {
        targetModel = loaded;
      } else if (!targetModel) {
        targetModel = await getFallbackModel();
      }
      targetModel = await ensureSingleLocalModel(targetModel);
    }

    const localPort = sagentSettings.localPort || 1234;
    let url = `http://127.0.0.1:${localPort}/v1/chat/completions`;
    let headers: any = { 'Content-Type': 'application/json' };
    let body: any = {
      model: targetModel || 'local-model',
      messages,
      temperature: sagentSettings.temperature ?? 0.3, // USE SETTING
      stream: true,
      max_tokens: 8192,
    };

    if (sagentSettings.apiProvider === 'openai') {
      url = 'https://api.openai.com/v1/chat/completions';
      headers['Authorization'] = `Bearer ${sagentSettings.apiKey}`;
      body.model = sagentSettings.apiModel || 'gpt-4o';
    } else if (sagentSettings.apiProvider === 'gemini') {
      url = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
      headers['Authorization'] = `Bearer ${sagentSettings.apiKey}`;
      body.model = sagentSettings.apiModel || 'gemini-1.5-pro-latest';
    } else if (sagentSettings.apiProvider === 'custom_openai') {
      url = sagentSettings.apiBaseUrl || 'https://api.groq.com/openai/v1/chat/completions';
      headers['Authorization'] = `Bearer ${sagentSettings.apiKey}`;
      body.model = sagentSettings.apiModel || 'llama-3.3-70b-versatile';
    } else if (sagentSettings.apiProvider === 'ollama') {
      url = `http://127.0.0.1:${sagentSettings.localPort || 11434}/v1/chat/completions`;
      body.model = sagentSettings.apiModel || 'llama3';
    } else if (sagentSettings.apiProvider === 'anthropic') {
      url = 'https://api.anthropic.com/v1/messages';
      headers['x-api-key'] = sagentSettings.apiKey;
      headers['anthropic-version'] = '2023-06-01';
      headers['anthropic-beta'] = 'prompt-caching-2024-07-31'; 

      let systemPrompt = '';
      const anthropicMessages: any[] = [];
      let lastRole = '';

      body.messages.forEach((m: any) => {
        if (m.role === 'system') {
          systemPrompt += (systemPrompt ? '\n\n' : '') + m.content;
        } else {
          if (m.role === lastRole && anthropicMessages.length > 0) {
            anthropicMessages[anthropicMessages.length - 1].content += '\n\n' + m.content;
          } else {
            anthropicMessages.push({ role: m.role, content: m.content });
            lastRole = m.role;
          }
        }
      });

      body = {
        model: sagentSettings.apiModel || 'claude-3-5-sonnet-20241022',
        messages: anthropicMessages,
        ...(systemPrompt ? {
          system: [
            {
              type: "text",
              text: systemPrompt,
              cache_control: { type: "ephemeral" }
            }
          ]
        } : {}),
        max_tokens: 8192,
        stream: true
      };
    }


    let response: Response;
    let retryCount = 0;
    const maxRetries = 10;

    while (true) {
      response = await fetch(url, {
        method: 'POST',
        headers,
        signal: activeController?.signal,
        body: JSON.stringify(body),
      });

      if (response.status === 429 && retryCount < maxRetries) {
        const errText = await response.text();
        
        let waitTimeSec = 20; // Varsayılan bekleme
        const match = errText.match(/try again in ([\d\.]+)s/i);
        if (match && match[1]) {
          waitTimeSec = Math.ceil(parseFloat(match[1])) + 2; 
        } else if (response.headers.get('retry-after')) {
          const ra = response.headers.get('retry-after');
          if (ra) waitTimeSec = parseInt(ra, 10);
        }

        const initialNotify = `data: {"choices":[{"delta":{"content":${JSON.stringify(`\n\n[API KOTASI (429)] - Bekleniyor: ${waitTimeSec}... `)}}}]}`;
        event.sender.send('chat-stream-chunk', initialNotify + '\n\n');
        
        for (let i = waitTimeSec - 1; i >= 0; i--) {
          if (activeController?.signal?.aborted) break;
          await new Promise<void>(resolve => setTimeout(resolve, 1000));
          if (activeController?.signal?.aborted) break;
          
          if (i > 0) {
            const tickChunk = `data: {"choices":[{"delta":{"content":${JSON.stringify(`${i}... `)}}}]}`;
            event.sender.send('chat-stream-chunk', tickChunk + '\n\n');
          } else {
            const tickChunk = `data: {"choices":[{"delta":{"content":${JSON.stringify(`Deneniyor!\n\n`)}}}]}`;
            event.sender.send('chat-stream-chunk', tickChunk + '\n\n');
          }
        }
        
        if (activeController?.signal?.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        
        retryCount++;
        continue;
      }
      break;
    }

    if (!response.ok) {
      const errText = await response.text();
      const fakeErrorChunk = `data: {"choices":[{"delta":{"content":${JSON.stringify("\n\n[API Hatası]: " + errText)}}}]}`;
      event.sender.send('chat-stream-chunk', fakeErrorChunk + '\n\n');
      event.sender.send('chat-stream-chunk', '[DONE]');
      activeController = null;
      return { success: false, error: errText };
    }

    if (!response.body) return { error: 'No stream body' };

    // @ts-ignore Node 18+ fetch body is readable stream
    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });

      if (sagentSettings.apiProvider === 'anthropic') {
        const lines = chunk.split('\n');
        for (const line of lines) {
          if (line.startsWith('data: ') && line.trim() !== 'data: [DONE]') {
            try {
              const data = JSON.parse(line.substring(6));
              if (data.type === 'content_block_delta' && data.delta && data.delta.text) {
                const fakeOpenAIChunk = `data: {"choices":[{"delta":{"content":${JSON.stringify(data.delta.text)}}}]}`;
                event.sender.send('chat-stream-chunk', fakeOpenAIChunk + '\n\n');
              }
            } catch (e) { }
          }
        }
      } else {
        event.sender.send('chat-stream-chunk', chunk);
      }
    }

    event.sender.send('chat-stream-chunk', '[DONE]');
    activeController = null;
    return { success: true };
  } catch (error: any) {
    if (error.name === 'AbortError') {
      event.sender.send('chat-stream-chunk', '[DONE]');
      return { success: true };
    }
    console.error('LLM API Error:', error);
    event.sender.send('chat-stream-chunk', '[ERROR]');
    activeController = null;
    throw error;
  }
});

ipcMain.on('chat-stream-stop', () => {
  if (activeController) {
    activeController.abort();
    activeController = null;
  }
});

ipcMain.handle('check-connection', async () => {
  try {
    if (sagentSettings.apiProvider === 'openai') {
      return { connected: !!sagentSettings.apiKey, model: sagentSettings.apiModel || 'OpenAI API' };
    } else if (sagentSettings.apiProvider === 'gemini') {
      return { connected: !!sagentSettings.apiKey, model: sagentSettings.apiModel || 'Gemini API' };
    } else if (sagentSettings.apiProvider === 'custom_openai') {
      return { connected: !!sagentSettings.apiKey, model: sagentSettings.apiModel || 'Custom API' };
    } else if (sagentSettings.apiProvider === 'anthropic') {
      return { connected: !!sagentSettings.apiKey, model: sagentSettings.apiModel || 'Anthropic API' };
    }

    const response = await fetch('http://127.0.0.1:1234/v1/models', { method: 'GET' });
    if (!response.ok) return { connected: false };
    const data = await response.json();
    return { connected: true, model: data.data?.[0]?.id || 'Local Model' };
  } catch (error) {
    console.error('Connection Check Error:', error);
    return { connected: false };
  }
});

ipcMain.handle('select-folder', async () => {
  if (!mainWindow) return null;
  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory']
  });
  if (canceled) return null;
  persistentWorkingDir = filePaths[0]; // Kullanıcı yeni klasör seçtiğinde resetle
  return filePaths[0];
});

// AI Agent System Tools
function backupFile(filePath: string) {
  try {
    if (fsSync.existsSync(filePath)) {
      const parsed = path.parse(filePath);
      // We will store backups in the directory of the file itself for simplicity or in project root if we had it.
      // Since we don't have project root globally, let's use the folder of the file.
      const backupDir = path.join(parsed.dir, '.sagent_checkpoints');
      if (!fsSync.existsSync(backupDir)) {
        fsSync.mkdirSync(backupDir, { recursive: true });
      }
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const backupPath = path.join(backupDir, `${parsed.name}_${timestamp}${parsed.ext}`);
      fsSync.copyFileSync(filePath, backupPath);
    }
  } catch (e) {
    console.error('Backup failed:', e);
  }
}

ipcMain.handle('restore-file', async (event, filePath: string) => {
  try {
    const parsed = path.parse(filePath);
    const backupDir = path.join(parsed.dir, '.sagent_checkpoints');
    if (!fsSync.existsSync(backupDir)) return { error: 'Yedek klasörü bulunamadı.' };
    const files = await fs.readdir(backupDir);
    const backups = files.filter(f => f.startsWith(`${parsed.name}_`) && f.endsWith(parsed.ext)).sort();
    if (backups.length === 0) return { error: 'Bu dosya için yedek bulunamadı.' };
    const latestBackup = path.join(backupDir, backups[backups.length - 1]);
    fsSync.copyFileSync(latestBackup, filePath);
    return { success: true, message: `Geri yüklenen yedek: ${backups[backups.length - 1]}` };
  } catch (error) {
    return { error: String(error) };
  }
});

ipcMain.handle('list-dir', async (event, path: string) => {
  try {
    const items = await fs.readdir(path, { withFileTypes: true });
    return items.map(item => ({ name: item.name, isDirectory: item.isDirectory() }));
  } catch (error) {
    return { error: String(error) };
  }
});

ipcMain.handle('read-file', async (event, path: string) => {
  try {
    const content = await fs.readFile(path, 'utf-8');
    return { content };
  } catch (error) {
    return { error: String(error) };
  }
});

ipcMain.handle('read-lines', async (event, filePath: string, start: number, end: number) => {
  try {
    const content = await fs.readFile(filePath, 'utf-8');
    const lines = content.split('\n');
    const sliced = lines.slice(start - 1, end).join('\n');
    return { content: sliced, totalLines: lines.length };
  } catch (error) {
    return { error: String(error) };
  }
});

ipcMain.handle('write-file', async (event, filePath: string, content: string) => {
  try {
    backupFile(filePath);
    let oldContent = '';
    if (fsSync.existsSync(filePath)) {
      oldContent = fsSync.readFileSync(filePath, 'utf-8');
    }

    fsSync.writeFileSync(filePath, content, 'utf-8');

    const oldLines = oldContent.split('\n');
    const newLines = content.split('\n');

    let added = 0;
    let deleted = 0;
    const oldSet = new Set(oldLines.map(l => l.trim()));
    const newSet = new Set(newLines.map(l => l.trim()));

    for (const line of newLines) {
      if (line.trim() && !oldSet.has(line.trim())) added++;
    }
    for (const line of oldLines) {
      if (line.trim() && !newSet.has(line.trim())) deleted++;
    }

    return { success: true, added, deleted };
  } catch (error) {
    return { error: String(error) };
  }
});

ipcMain.handle('delete-file', async (event, path: string) => {
  try {
    backupFile(path);
    await fs.unlink(path);
    return { success: true };
  } catch (error) {
    return { error: String(error) };
  }
});

ipcMain.handle('rename-file', async (event, oldPath: string, newPath: string) => {
  try {
    backupFile(oldPath);
    await fs.rename(oldPath, newPath);
    return { success: true };
  } catch (error) {
    return { error: String(error) };
  }
});

ipcMain.handle('append-file', async (event, filePath: string, content: string) => {
  try {
    backupFile(filePath);
    await fs.appendFile(filePath, '\n' + content);
    return { success: true };
  } catch (error) {
    return { error: String(error) };
  }
});

ipcMain.handle('read-outline', async (event, filePath: string) => {
  try {
    const content = await fs.readFile(filePath, 'utf-8');
    const lines = content.split('\n');
    const outline = lines
      .map((line, idx) => ({ line: line.trim(), num: idx + 1 }))
      .filter(l => l.line.startsWith('function ') || l.line.startsWith('class ') || l.line.includes('=>') || l.line.startsWith('interface ') || l.line.startsWith('type '))
      .map(l => `Satır ${l.num}: ${l.line}`)
      .join('\n');
    return { outline: outline || 'Özet bulunamadı.' };
  } catch (error) {
    return { error: String(error) };
  }
});

async function searchFilesRecursively(dir: string, keyword: string, ext?: string, results: string[] = []) {
  try {
    const files = await fs.readdir(dir);
    for (const file of files) {
      const fullPath = path.join(dir, file);
      const stat = await fs.stat(fullPath);
      // Skip heavy directories
      if (stat.isDirectory() && !fullPath.includes('node_modules') && !fullPath.includes('.git') && !fullPath.includes('dist')) {
        await searchFilesRecursively(fullPath, keyword, ext, results);
      } else if (stat.isFile()) {
        if (ext && !fullPath.endsWith(ext)) continue;
        try {
          const content = await fs.readFile(fullPath, 'utf-8');
          if (content.includes(keyword)) {
            results.push(fullPath);
          }
        } catch (e) { /* ignore */ }
      }
    }
  } catch (e) { }
  return results;
}

ipcMain.handle('search-dir', async (event, dir: string, keyword: string, ext?: string) => {
  try {
    const results = await searchFilesRecursively(dir, keyword, ext);
    return { results };
  } catch (error) {
    return { error: String(error) };
  }
});

async function getProjectMapRecursively(dir: string, baseDir: string, results: string[] = [], currentDepth: number = 0) {
  if (currentDepth > 5) return results; // Güvenlik limiti: Max 5 derinlik
  try {
    const files = await fs.readdir(dir);
    const binaryExts = ['.png', '.jpg', '.jpeg', '.gif', '.mp4', '.pdf', '.zip', '.exe', '.ttf', '.woff', '.woff2', '.eot', '.svg', '.ico', '.pyc'];
    for (const file of files) {
      const fullPath = path.join(dir, file);
      const stat = await fs.stat(fullPath);
      if (stat.isDirectory()) {
        const ignoredDirs = ['node_modules', '.git', 'dist', 'build', '.vscode', 'venv', '.venv', 'env', '__pycache__', 'target', '.next', '.svelte-kit', '.cache', 'out'];
        if (!ignoredDirs.includes(file)) {
          await getProjectMapRecursively(fullPath, baseDir, results, currentDepth + 1);
        }
      } else {
        const ext = path.extname(file).toLowerCase();
        if (!binaryExts.includes(ext)) {
          results.push(fullPath.replace(baseDir + path.sep, ''));
        }
      }
    }
  } catch (e) { }
  return results;
}

ipcMain.handle('map-project', async (event, dir: string) => {
  try {
    const map = await getProjectMapRecursively(dir, dir);
    return { map: map.join('\n') };
  } catch (error) {
    return { error: String(error) };
  }
});

ipcMain.handle('search-web', async (event, query: string) => {
  try {
    const response = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
    });
    const text = await response.text();
    const results = [];
    const snippetRegex = /<a class="result__snippet[^>]*>([\s\S]*?)<\/a>/g;
    let match;
    while ((match = snippetRegex.exec(text)) !== null && results.length < 3) {
      // Decode HTML entities roughly and remove tags
      let clean = match[1].replace(/<\/?[^>]+(>|$)/g, "");
      clean = clean.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
      results.push(clean);
    }
    return { results: results.length ? results : ['Arama motorundan sonuç bulunamadı.'] };
  } catch (e) {
    return { error: String(e) };
  }
});

ipcMain.handle('read-browser', async (event, url: string) => {
  try {
    const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
    await win.loadURL(url);
    // JS render işlemini bekle
    await new Promise(resolve => setTimeout(resolve, 2000));
    const content = await win.webContents.executeJavaScript('document.body.innerText');
    win.destroy();
    return { content: content.substring(0, 8000) };
  } catch (error) {
    return { error: String(error) };
  }
});

function saveSettings() {
  try {
    const settingsPath = path.join(app.getPath('userData'), 'sagent_settings.json');
    fsSync.writeFileSync(settingsPath, JSON.stringify(sagentSettings, null, 2), 'utf-8');
  } catch (e) {
    console.error('Ayarlar kaydedilemedi:', e);
  }
}

ipcMain.handle('get-settings', () => {
  return sagentSettings;
});

ipcMain.handle('get-local-models', async () => {
  try {
    const mRes = await fetch('http://127.0.0.1:1234/v1/models');
    if (mRes.ok) {
      const mJson = await mRes.json();
      if (mJson.data && mJson.data.length > 0) {
        return mJson.data;
      }
    }
  } catch(e) {}
  return [];
});

ipcMain.handle('set-setting', (event, key: string, value: any) => {
  if (key === 'autoApprove') sagentSettings.autoApprove = value;
  if (key === 'apiProvider') sagentSettings.apiProvider = value;
  if (key === 'apiBaseUrl') sagentSettings.apiBaseUrl = value;
  if (key === 'apiKey') sagentSettings.apiKey = value;
  if (key === 'apiModel') sagentSettings.apiModel = value;
  if (key === 'lastProjectPath') sagentSettings.lastProjectPath = value;
  if (key === 'notificationsEnabled') sagentSettings.notificationsEnabled = value;
  saveSettings();
  return { success: true };
});

ipcMain.handle('show-notification', (event, title: string, body: string) => {
  if (sagentSettings.notificationsEnabled && Notification.isSupported()) {
    new Notification({ title, body }).show();
  }
});

ipcMain.handle('run-command', async (event, command: string, cwd: string) => {
  try {
    let effectiveCwd = persistentWorkingDir || cwd;
    const psCommand = command.replace(/\s*&&\s*/g, '; ');
    
    // Parse 'cd' commands to update state and extract remaining commands
    const cmds = psCommand.split(';').map(c => c.trim()).filter(Boolean);
    const commandsToRun = [];
    
    for (let cmd of cmds) {
      if (cmd.startsWith('cd ') || cmd.startsWith('cd..') || cmd.startsWith('cd\\') || cmd.startsWith('cd/')) {
        let target = cmd.substring(2).trim();
        if (target.startsWith('"') && target.endsWith('"')) target = target.slice(1, -1);
        if (target.startsWith("'") && target.endsWith("'")) target = target.slice(1, -1);
        
        const newCwd = path.resolve(effectiveCwd, target);
        if (fsSync.existsSync(newCwd)) {
          effectiveCwd = newCwd;
          persistentWorkingDir = newCwd;
        } else {
          return { error: `Dizin bulunamadı: ${newCwd}`, cwd: effectiveCwd };
        }
      } else {
        commandsToRun.push(cmd);
      }
    }
    
    const finalCommand = commandsToRun.join('; ');
    if (!finalCommand) {
      return { stdout: 'Dizin değiştirildi.', stderr: '', cwd: effectiveCwd };
    }

    const dangerous = ['rm ', 'del ', 'format ', 'rd '];
    if (!sagentSettings.autoApprove && dangerous.some(d => finalCommand.includes(d))) {
      const response = await dialog.showMessageBox({
        type: 'warning',
        buttons: ['İptal', 'Çalıştır'],
        defaultId: 0,
        title: 'Güvenlik Uyarısı (Sagent)',
        message: `Ajan tehlikeli olabilecek bir komut çalıştırmak istiyor:\n\n${finalCommand}\n\nİzin veriyor musunuz?`
      });
      if (response.response === 0) {
        return { error: 'Kullanıcı komutun çalıştırılmasını reddetti. (Güvenlik Engeli)', cwd: effectiveCwd };
      }
    }
    
    const { stdout, stderr } = await execAsync(finalCommand, { cwd: effectiveCwd, shell: 'powershell.exe', timeout: 45000 });
    return { stdout, stderr, cwd: effectiveCwd };
  } catch (error) {
    return { error: String(error), cwd: persistentWorkingDir || cwd };
  }
});

// 1. Interactive Terminal (PTY / Spawn)
const processes = new Map<string, import('node:child_process').ChildProcess>();
ipcMain.handle('spawn-command', (event, command: string, cwd: string, id: string) => {
  let effectiveCwd = persistentWorkingDir || cwd;
  const psCommand = command.replace(/\s*&&\s*/g, '; ');
  
  const cmds = psCommand.split(';').map(c => c.trim()).filter(Boolean);
  const commandsToRun = [];
  
  for (let cmd of cmds) {
    if (cmd.startsWith('cd ') || cmd.startsWith('cd..') || cmd.startsWith('cd\\') || cmd.startsWith('cd/')) {
      let target = cmd.substring(2).trim();
      if (target.startsWith('"') && target.endsWith('"')) target = target.slice(1, -1);
      if (target.startsWith("'") && target.endsWith("'")) target = target.slice(1, -1);
      
      const newCwd = path.resolve(effectiveCwd, target);
      if (fsSync.existsSync(newCwd)) {
        effectiveCwd = newCwd;
        persistentWorkingDir = newCwd;
      }
    } else {
      commandsToRun.push(cmd);
    }
  }

  const finalCommand = commandsToRun.join('; ');
  if (!finalCommand) return { success: true, id, cwd: effectiveCwd };

  const p = spawn(finalCommand, { cwd: effectiveCwd, shell: 'powershell.exe' });
  processes.set(id, p);
  p.stdout.on('data', (data) => mainWindow?.webContents.send(`terminal-out-${id}`, data.toString()));
  p.stderr.on('data', (data) => mainWindow?.webContents.send(`terminal-err-${id}`, data.toString()));
  p.on('close', (code) => {
    mainWindow?.webContents.send(`terminal-close-${id}`, code);
    processes.delete(id);
  });
  return { success: true, id, cwd: effectiveCwd };
});
ipcMain.handle('send-input', (event, id: string, input: string) => {
  const p = processes.get(id);
  if (p) {
    p.stdin?.write(input + '\n');
    return { success: true };
  }
  return { error: 'Process not found' };
});

ipcMain.handle('kill-process', (event, id: string) => {
  const p = processes.get(id);
  if (p) {
    p.kill();
    processes.delete(id);
    return { success: true };
  }
  return { error: 'Process not found' };
});

// 2. LSP (Language Server Protocol) Integration
ipcMain.handle('lsp-check', async (event, filePath: string) => {
  try {
    const ts = require('typescript');
    const program = ts.createProgram([filePath], { noEmit: true, allowJs: true, jsx: ts.JsxEmit.ReactJSX });
    const diagnostics = ts.getPreEmitDiagnostics(program);
    let results = [];
    for (const diag of diagnostics) {
      if (diag.file) {
        let { line } = ts.getLineAndCharacterOfPosition(diag.file, diag.start!);
        let message = ts.flattenDiagnosticMessageText(diag.messageText, "\n");
        results.push(`Satır ${line + 1}: ${message}`);
      }
    }
    return { diagnostics: results.length ? results.join('\n') : 'LSP: Hata bulunamadı, kod temiz.' };
  } catch (e) {
    return { error: String(e) };
  }
});

// 3. RAG (Vector-like Semantic Chunk Search)
interface Chunk { path: string; start: number; end: number; text: string; }
let ragChunks: Chunk[] = [];
ipcMain.handle('build-rag', async (event, dir: string) => {
  ragChunks = [];
  const files = await getProjectMapRecursively(dir, dir);
  for (const rel of files) {
    const full = path.join(dir, rel);
    try {
      const text = await fs.readFile(full, 'utf-8');
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i += 30) {
        ragChunks.push({ path: rel, start: i + 1, end: Math.min(i + 30, lines.length), text: lines.slice(i, i + 30).join('\n') });
      }
    } catch (e) { }
  }
  return { success: true, chunks: ragChunks.length };
});
ipcMain.handle('rag-search', (event, query: string) => {
  const keywords = query.toLowerCase().split(/\W+/).filter(w => w.length > 2);
  const scored = ragChunks.map(chunk => {
    let score = 0;
    const lower = chunk.text.toLowerCase();
    keywords.forEach(kw => {
      let idx = -1;
      while ((idx = lower.indexOf(kw, idx + 1)) !== -1) score++;
    });
    return { chunk, score };
  }).filter(c => c.score > 0).sort((a, b) => b.score - a.score).slice(0, 3);
  return { results: scored.map(s => `Dosya: ${s.chunk.path} (Satır ${s.chunk.start}-${s.chunk.end})\n\`\`\`\n${s.chunk.text}\n\`\`\``) };
});

// Rust projesi doğrulama (cargo check)
ipcMain.handle('cargo-check', async (event, projectDir: string) => {
  try {
    const { stdout, stderr } = await execAsync(
      'cargo check --message-format=json',
      { cwd: projectDir, shell: 'powershell.exe', maxBuffer: 1024 * 1024 * 20 }
    ).catch(e => e); // cargo check hata varsa exit code != 0 döner, yine de stdout'u almak istiyoruz

    const lines = (stdout || '').split('\n').filter((l: string) => l.trim());
    const diagnostics: string[] = [];

    for (const line of lines) {
      try {
        const msg = JSON.parse(line);
        if (msg.reason === 'compiler-message' && msg.message) {
          const level = msg.message.level; // "error" | "warning" | "note"
          const text = msg.message.message;
          const span = msg.message.spans?.[0];
          const location = span ? `${span.file_name}:${span.line_start}:${span.column_start}` : '?';
          if (level === 'error' || level === 'warning') {
            diagnostics.push(`[${level.toUpperCase()}] ${location} — ${text}`);
          }
        }
      } catch (e) { /* JSON olmayan satırları atla */ }
    }

    return {
      success: diagnostics.filter(d => d.startsWith('[ERROR]')).length === 0,
      diagnostics: diagnostics.length ? diagnostics.join('\n') : 'cargo check: Hata veya uyarı yok, kod temiz.'
    };
  } catch (error) {
    return { error: String(error) };
  }
});

ipcMain.handle('run-sub-agent', async (event, role: string, task: string, contextData: string, requestedModel: string) => {
  try {
    const rolePrompts: Record<string, string> = {
      architect: 'Sen bir yazılım mimarısın. Sadece plan ve spesifikasyon üret, kod yazma.',
      coder: 'Sen uzman bir yazılım geliştiricisisin. İstenilen görevleri en ince ayrıntısına kadar eksiksiz yap.',
      tester: 'Sen bir kod denetçisisin. Verilen kodu ELEŞTİREL incele, çalışmayan/eksik kısımları belirt.'
    };
    
    const sysPrompt = rolePrompts[role] || 'Sen yardımcı bir yazılım ajanısın.';
    const subAgentMessages = [
      { role: 'system', content: sysPrompt },
      { role: 'user', content: `${task}\n\n---BAĞLAM (MEVCUT DURUM)---\n${contextData || '(yok)'}` }
    ];

    let defaultLocalModel = sagentSettings.apiModel;
    if (!sagentSettings.apiProvider || sagentSettings.apiProvider === 'local') {
      const loaded = await getLoadedLocalModel();
      if (loaded) {
        defaultLocalModel = loaded;
      } else if (!defaultLocalModel) {
        defaultLocalModel = await getFallbackModel();
      }
    }

    let url = 'http://127.0.0.1:1234/v1/chat/completions';
    let headers: any = { 'Content-Type': 'application/json' };
    let body: any = {
      model: requestedModel || defaultLocalModel || 'local-model',
      messages: subAgentMessages,
      temperature: 0.2,
      stream: false,
      max_tokens: 8192,
      n_ctx: 81920,
      num_ctx: 81920
    };

    if (sagentSettings.apiProvider === 'openai') {
      url = 'https://api.openai.com/v1/chat/completions';
      headers['Authorization'] = `Bearer ${sagentSettings.apiKey}`;
      body.model = requestedModel || sagentSettings.apiModel || 'gpt-4o';
    } else if (sagentSettings.apiProvider === 'anthropic') {
      url = 'https://api.anthropic.com/v1/messages';
      headers['x-api-key'] = sagentSettings.apiKey;
      headers['anthropic-version'] = '2023-06-01';
      body = {
        model: requestedModel || sagentSettings.apiModel || 'claude-3-5-sonnet-20240620',
        max_tokens: 8192,
        system: sysPrompt,
        messages: [{ role: 'user', content: `${task}\n\n---BAĞLAM---\n${contextData || '(yok)'}` }]
      };
    } else if (sagentSettings.apiProvider === 'gemini') {
      url = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
      headers['Authorization'] = `Bearer ${sagentSettings.apiKey}`;
      body.model = requestedModel || sagentSettings.apiModel || 'gemini-1.5-pro';
    }

        if (!sagentSettings.apiProvider || sagentSettings.apiProvider === 'local') {
      body.model = await ensureSingleLocalModel(body.model);
    }
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body)
    });

    const data = await response.json();
    let text = '';
    
    if (sagentSettings.apiProvider === 'anthropic') {
      text = data.content?.map((c: any) => c.text || '').join('\n') || '';
    } else {
      text = data.choices?.[0]?.message?.content || '';
    }

    if (!text && data.error) {
       return { error: data.error.message || JSON.stringify(data.error) };
    }

    return { success: true, result: text };
  } catch (error) {
    return { error: String(error) };
  }
});

// 4. Chat History Persistence
function getSessionsDir() {
  const dir = path.join(app.getPath('userData'), 'sessions');
  if (!fsSync.existsSync(dir)) {
    fsSync.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

ipcMain.handle('get-sessions', async () => {
  try {
    const dir = getSessionsDir();
    const files = await fs.readdir(dir);
    const sessions = [];
    for (const file of files) {
      if (file.endsWith('.json')) {
        try {
          const content = await fs.readFile(path.join(dir, file), 'utf-8');
          const data = JSON.parse(content);
          sessions.push({
            id: data.id,
            title: data.title,
            createdAt: data.createdAt,
            updatedAt: data.updatedAt
          });
        } catch (e) { /* ignore invalid json */ }
      }
    }
    return sessions.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  } catch (error) {
    console.error('get-sessions error:', error);
    return [];
  }
});

ipcMain.handle('get-session', async (event, id: string) => {
  try {
    const dir = getSessionsDir();
    const filePath = path.join(dir, `${id}.json`);
    if (!fsSync.existsSync(filePath)) return null;
    const content = await fs.readFile(filePath, 'utf-8');
    return JSON.parse(content);
  } catch (error) {
    console.error('get-session error:', error);
    return null;
  }
});

ipcMain.handle('save-session', async (event, session: any) => {
  try {
    const dir = getSessionsDir();
    if (!session.id) session.id = crypto.randomUUID();
    const filePath = path.join(dir, `${session.id}.json`);
    await fs.writeFile(filePath, JSON.stringify(session, null, 2), 'utf-8');
    return { success: true, id: session.id };
  } catch (error) {
    console.error('save-session error:', error);
    return { error: String(error) };
  }
});

ipcMain.handle('delete-session', async (event, id: string) => {
  try {
    const dir = getSessionsDir();
    const filePath = path.join(dir, `${id}.json`);
    if (fsSync.existsSync(filePath)) {
      await fs.unlink(filePath);
    }
    return { success: true };
  } catch (error) {
    console.error('delete-session error:', error);
    return { error: String(error) };
  }
});
