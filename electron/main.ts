import { app, BrowserWindow, ipcMain, dialog, Notification, desktopCapturer } from 'electron'
import { join, dirname } from 'node:path'
import path from 'node:path'
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import ignoreLib from 'ignore'
import { exec, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import crypto from 'node:crypto'
import { NATIVE_TOOL_SCHEMA } from '../src/services/toolSchema'
import { LMStudioClient } from '@lmstudio/sdk'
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
  } catch {}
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
  } catch {}
  return 'local-model';
}

let mainWindow: BrowserWindow | null = null;
let activeController: AbortController | null = null;
let activeRequestId = 0;
let persistentWorkingDir: string = '';
let lmsClientInstance: LMStudioClient | null = null;
let browserInstance: import('puppeteer').Browser | null = null;
let browserPage: import('puppeteer').Page | null = null;
const BROWSER_VIEWPORT = { width: 900, height: 600 };

async function getBrowserPage() {
  if (!browserInstance || !browserInstance.connected) {
    const puppeteer = await import('puppeteer');
    browserInstance = await puppeteer.default.launch({ headless: true });
  }
  if (!browserPage || browserPage.isClosed()) {
    browserPage = await browserInstance.newPage();
    await browserPage.setViewport(BROWSER_VIEWPORT);
  }
  return browserPage;
}

function getLmsClient(): LMStudioClient {
  if (!lmsClientInstance) {
    lmsClientInstance = new LMStudioClient();
  }
  return lmsClientInstance;
}

async function buildSdkMessages(client: LMStudioClient, msgs: any[]): Promise<any[]> {
  const result: any[] = [];
  for (const m of msgs) {
    if (m.image && typeof m.image === 'string') {
      const match = /^data:image\/(\w+);base64,(.+)$/.exec(m.image);
      if (match) {
        try {
          const [, ext, b64] = match;
          const handle = await client.files.prepareImageBase64(`sagent-image.${ext}`, b64);
          result.push({ role: m.role, content: m.content, images: [handle] });
          continue;
        } catch (e) {
          console.error('[Sagent] Görsel SDK\'ya hazırlanamadı:', e);
        }
      }
    }
    result.push({ role: m.role, content: m.content });
  }
  return result;
}

/** openai/gemini/custom_openai/ollama/local(native-tools) — hepsi OpenAI'ın
 * image_url content-block formatını konuşuyor. Görseli olan mesajları o formata çevirir,
 * olmayanları düz string content olarak bırakır (gereksiz yere her mesajı array'e çevirmemek için). */
function toOpenAIVisionMessages(msgs: any[]): any[] {
  return msgs.map((m: any) => {
    if (m.image && typeof m.image === 'string' && m.image.startsWith('data:image/')) {
      return {
        role: m.role,
        content: [
          { type: 'text', text: m.content || '' },
          { type: 'image_url', image_url: { url: m.image } },
        ],
      };
    }
    return { role: m.role, content: m.content };
  });
}

let sagentSettings: Record<string, any> = {
  autoApprove: false,
  apiProvider: 'local', // 'local', 'openai', 'gemini', 'anthropic', 'custom_openai', 'ollama'
  apiBaseUrl: '',
  apiKey: '',
  apiModel: '',
  lastProjectPath: '',
  notificationsEnabled: true,
  localPort: 1234,
  temperature: 0.3,
  autoDevServer: true,
  autoGitCommit: false,
  useNativeTools: false,
  reasoningMode: 'low',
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
ipcMain.handle('chat-stream-start', async (event, messages, requestId: number, disableNativeTools?: boolean) => {
  try {
    activeRequestId = requestId;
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

    // Anthropic hariç tüm sağlayıcılar OpenAI'ın image_url formatını konuşuyor.
    // Anthropic'in kendi görsel formatı, aşağıdaki anthropic bloğunda ayrıca ele alınıyor.
    if (sagentSettings.apiProvider !== 'anthropic') {
      body.messages = toOpenAIVisionMessages(body.messages);
    }

    const effectiveUseNativeTools = sagentSettings.useNativeTools && !disableNativeTools;

    // Anthropic hariç tüm sağlayıcılar OpenAI'ın tools/tool_choice formatını kullanıyor
    // (gemini ve custom_openai da OpenAI-uyumluluk endpoint'i üzerinden konuşuyor).
    // Anthropic'in şeması (input_schema, tool_use content block'ları) ve stream formatı
    // tamamen farklı — o, ayrı bir iş olarak bilerek dışarıda bırakıldı.
    if (sagentSettings.apiProvider !== 'anthropic' && effectiveUseNativeTools) {
      body.tools = NATIVE_TOOL_SCHEMA;
      body.tool_choice = 'auto';
    }

    // Güvenilir iptal (abort) için: useNativeTools KAPALIYKEN, yerel model isteklerini
    // ham fetch/SSE yerine LM Studio'nun kendi SDK'sı (WebSocket kontrol kanalı) üzerinden
    // yürütüyoruz. OpenAI-uyumlu REST endpoint'inin abort sinyalini prefill aşamasında
    // güvenilir şekilde işlemediği bilinen bir LM Studio davranışı/hatası.
    // useNativeTools AÇIKKEN aşağıdaki eski fetch tabanlı yol kullanılmaya devam ediyor
    // (tool_calls şeması SDK'nın tool modeliyle henüz eşleştirilmedi — ayrı bir iş).
    if ((!sagentSettings.apiProvider || sagentSettings.apiProvider === 'local') && !sagentSettings.useNativeTools) {
      try {
        const lmsClient = getLmsClient();
        const model = await lmsClient.llm.model(targetModel);
        const sdkMessages = await buildSdkMessages(lmsClient, messages);
        const prediction = model.respond(sdkMessages as any, {
          signal: activeController?.signal,
          temperature: sagentSettings.temperature ?? 0.3,
          maxTokens: 8192,
        } as any);

        for await (const fragment of prediction as any) {
          if (requestId !== activeRequestId) break;
          const fragmentContent: string = (fragment as any).content || '';
          const reasoningType: string = (fragment as any).reasoningType || 'none';
          if (!fragmentContent) continue;
          if (reasoningType === 'none') {
            const chunk = `data: {"choices":[{"delta":{"content":${JSON.stringify(fragmentContent)}}}]}`;
            event.sender.send('chat-stream-chunk', { requestId, chunk: chunk + '\n\n' });
          } else if (reasoningType === 'reasoning') {
            const rchunk = `data: {"choices":[{"delta":{"reasoning":${JSON.stringify(fragmentContent)}}}]}`;
            event.sender.send('chat-stream-chunk', { requestId, chunk: rchunk + '\n\n' });
          }
          // reasoningType 'reasoningStartTag' / 'reasoningEndTag' fragmentleri kasıtlı olarak atlanıyor
          // (bunlar <think> etiketinin kendisi, ne gerçek cevaba ne reasoning'e dahil edilmemeli).
        }

        if (requestId === activeRequestId) {
          event.sender.send('chat-stream-chunk', { requestId, chunk: '[DONE]' });
        }
        activeController = null;
        return { success: true };
      } catch (error: any) {
        if (error?.name === 'AbortError' || activeController?.signal?.aborted) {
          event.sender.send('chat-stream-chunk', { requestId, chunk: '[DONE]' });
          return { success: true };
        }
        console.error('LM Studio SDK Error:', error);
        event.sender.send('chat-stream-chunk', { requestId, chunk: '[ERROR]' });
        activeController = null;
        throw error;
      }
    }

    if (sagentSettings.apiProvider === 'openai') {
      url = 'https://api.openai.com/v1/chat/completions';
      headers['Authorization'] = `Bearer ${sagentSettings.apiKey}`;
      body.model = sagentSettings.apiModel || 'gpt-4o';
    } else if (sagentSettings.apiProvider === 'gemini') {
      url = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
      headers['Authorization'] = `Bearer ${sagentSettings.apiKey}`;
      body.model = sagentSettings.apiModel || 'gemini-1.5-pro-latest';
    } else if (sagentSettings.apiProvider === 'custom_openai') {
      let baseUrl = sagentSettings.apiBaseUrl || 'https://api.groq.com/openai/v1/chat/completions';
      // Kullanıcı sadece base URL yazmışsa (örn: http://localhost:5001), endpoint path'i ekle
      if (baseUrl && !baseUrl.includes('/chat/completions')) {
        baseUrl = baseUrl.replace(/\/+$/, '') + '/v1/chat/completions';
      }
      url = baseUrl;
      if (sagentSettings.apiKey && sagentSettings.apiKey.length > 10) {
        headers['Authorization'] = `Bearer ${sagentSettings.apiKey}`;
      }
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
          return;
        }

        let content: any = m.content;
        if (m.image && typeof m.image === 'string') {
          const imgMatch = /^data:image\/(\w+);base64,(.+)$/.exec(m.image);
          if (imgMatch) {
            const [, ext, b64] = imgMatch;
            content = [
              { type: 'text', text: m.content || '' },
              { type: 'image', source: { type: 'base64', media_type: `image/${ext}`, data: b64 } },
            ];
          }
        }

        if (m.role === lastRole && anthropicMessages.length > 0 && typeof content === 'string' && typeof anthropicMessages[anthropicMessages.length - 1].content === 'string') {
          // İkisi de düz metinse eskisi gibi birleştir. Görsel varsa (array content),
          // birleştirmeye çalışmadan ayrı bir mesaj olarak ekle — Anthropic'in content
          // block dizisiyle string'i birbirine eklemek geçersiz olur.
          anthropicMessages[anthropicMessages.length - 1].content += '\n\n' + content;
        } else {
          anthropicMessages.push({ role: m.role, content });
          lastRole = m.role;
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
      console.log(`\n[SAGENT DEBUG] API İsteği Başlıyor -> URL: ${url}`);
      console.log(`[SAGENT DEBUG] Payload (Body) Boyutu: ${(JSON.stringify(body).length / 1024).toFixed(2)} KB`);
      console.log(`[SAGENT DEBUG] Kullanılan Model: ${body.model}`);

      response = await fetch(url, {
        method: 'POST',
        headers,
        signal: activeController?.signal,
        body: JSON.stringify(body),
      });

      console.log(`[SAGENT DEBUG] API Yanıt Durumu: ${response.status} ${response.statusText}`);

      if (response.status === 429 && retryCount < maxRetries) {
        const errText = await response.text();
        
        let waitTimeSec = 20; // Varsayılan bekleme
        const match = errText.match(/try again in ([\d.]+)s/i);
        if (match && match[1]) {
          waitTimeSec = Math.ceil(parseFloat(match[1])) + 2; 
        } else if (response.headers.get('retry-after')) {
          const ra = response.headers.get('retry-after');
          if (ra) waitTimeSec = parseInt(ra, 10);
        }

        const initialNotify = `data: {"choices":[{"delta":{"content":${JSON.stringify(`\n\n[API KOTASI (429)] - Bekleniyor: ${waitTimeSec}... `)}}}]}`;
        event.sender.send('chat-stream-chunk', { requestId, chunk: initialNotify + '\n\n' });
        
        for (let i = waitTimeSec - 1; i >= 0; i--) {
          if (activeController?.signal?.aborted) break;
          await new Promise<void>(resolve => setTimeout(resolve, 1000));
          if (activeController?.signal?.aborted) break;
          
          if (i > 0) {
            const tickChunk = `data: {"choices":[{"delta":{"content":${JSON.stringify(`${i}... `)}}}]}`;
            event.sender.send('chat-stream-chunk', { requestId, chunk: tickChunk + '\n\n' });
          } else {
            const tickChunk = `data: {"choices":[{"delta":{"content":${JSON.stringify(`Deneniyor!\n\n`)}}}]}`;
            event.sender.send('chat-stream-chunk', { requestId, chunk: tickChunk + '\n\n' });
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
      event.sender.send('chat-stream-chunk', { requestId, chunk: fakeErrorChunk + '\n\n' });
      event.sender.send('chat-stream-chunk', { requestId, chunk: '[DONE]' });
      activeController = null;
      return { success: false, error: errText };
    }

    if (!response.body) return { error: 'No stream body' };

    // @ts-ignore Node 18+ fetch body is readable stream
    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");

    let chunkCount = 0;
    let totalBytes = 0;

    while (true) {
      if (requestId !== activeRequestId) break;
      const { done, value } = await reader.read();
      if (requestId !== activeRequestId) break;
      if (done) {
        console.log(`[SAGENT DEBUG] Stream Bitti. Toplam Chunk: ${chunkCount}, Toplam Byte: ${totalBytes}`);
        break;
      }
      
      chunkCount++;
      totalBytes += value?.length || 0;
      
      const chunk = decoder.decode(value, { stream: true });

      if (sagentSettings.apiProvider === 'anthropic') {
        const lines = chunk.split('\n');
        for (const line of lines) {
          if (line.startsWith('data: ') && line.trim() !== 'data: [DONE]') {
            try {
              const data = JSON.parse(line.substring(6));
              if (data.type === 'content_block_delta' && data.delta && data.delta.text) {
                const fakeOpenAIChunk = `data: {"choices":[{"delta":{"content":${JSON.stringify(data.delta.text)}}}]}`;
                event.sender.send('chat-stream-chunk', { requestId, chunk: fakeOpenAIChunk + '\n\n' });
              }
            } catch { }
          }
        }
      } else {
        event.sender.send('chat-stream-chunk', { requestId, chunk });
      }
    }

    if (requestId === activeRequestId) {
      event.sender.send('chat-stream-chunk', { requestId, chunk: '[DONE]' });
    }
    activeController = null;
    return { success: true };
  } catch (error: any) {
    if (error.name === 'AbortError') {
      event.sender.send('chat-stream-chunk', { requestId, chunk: '[DONE]' });
      return { success: true };
    }
    console.error('LLM API Error:', error);
    event.sender.send('chat-stream-chunk', { requestId, chunk: '[ERROR]' });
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
      // Özel endpoint'e gerçek bağlantı kontrolü yap (KoboldCpp gibi yerel sunucularda API key olmayabilir)
      let modelsUrl = sagentSettings.apiBaseUrl || '';
      modelsUrl = modelsUrl.replace(/\/+$/, '');
      if (modelsUrl.includes('/chat/completions')) {
        modelsUrl = modelsUrl.replace('/chat/completions', '/models');
      } else {
        modelsUrl += '/v1/models';
      }
      try {
        const r = await fetch(modelsUrl, { method: 'GET', signal: AbortSignal.timeout(3000) });
        if (r.ok) {
          const d = await r.json();
          const modelId = d.data?.[0]?.id || sagentSettings.apiModel || 'Custom API';
          return { connected: true, model: modelId };
        }
      } catch {}
      // Endpoint modeller listesi vermediyse ama URL var, yine de bağlı say
      return { connected: !!sagentSettings.apiBaseUrl, model: sagentSettings.apiModel || 'Custom API' };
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
    const buf = await fs.readFile(path);
    let content: string;
    if (buf.length >= 2 && buf[0] === 0xFF && buf[1] === 0xFE) {
      content = buf.toString('utf16le').slice(1);
    } else if (buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) {
      content = buf.toString('utf-8').slice(1);
    } else {
      content = buf.toString('utf-8');
    }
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
    const dir = path.dirname(filePath);
    if (dir && !fsSync.existsSync(dir)) {
      fsSync.mkdirSync(dir, { recursive: true });
    }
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
    const dir = path.dirname(filePath);
    if (dir && !fsSync.existsSync(dir)) {
      fsSync.mkdirSync(dir, { recursive: true });
    }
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

const SEARCH_BINARY_EXTS = ['.png', '.jpg', '.jpeg', '.gif', '.mp4', '.pdf', '.zip', '.exe', '.ttf', '.woff', '.woff2', '.eot', '.svg', '.ico', '.pyc', '.rlib', '.dll', '.so', '.o', '.bin'];

/** Proje kökündeki .gitignore'u okuyup gerçek bir Ignore nesnesi kurar.
 * .gitignore yoksa bile en azından node_modules/.git hep atlanır. */
async function loadIgnoreRules(baseDir: string) {
  const ig = ignoreLib();
  ig.add(['node_modules', '.git']);
  try {
    const gitignoreContent = await fs.readFile(path.join(baseDir, '.gitignore'), 'utf-8');
    ig.add(gitignoreContent);
  } catch { /* .gitignore yok, sorun değil, varsayılanlarla devam */ }
  return ig;
}

function toRelPosix(baseDir: string, fullPath: string): string {
  return path.relative(baseDir, fullPath).split(path.sep).join('/');
}

async function searchFilesRecursively(dir: string, keyword: string, ext: string | undefined, ig: ReturnType<typeof ignoreLib>, baseDir: string, results: string[] = [], currentDepth: number = 0) {
  if (currentDepth > 8) return results;
  try {
    const files = await fs.readdir(dir);
    for (const file of files) {
      const fullPath = path.join(dir, file);
      const relPath = toRelPosix(baseDir, fullPath);
      if (relPath && ig.ignores(relPath)) continue;
      const stat = await fs.stat(fullPath);
      if (stat.isDirectory()) {
        await searchFilesRecursively(fullPath, keyword, ext, ig, baseDir, results, currentDepth + 1);
      } else if (stat.isFile()) {
        if (ext && !fullPath.endsWith(ext)) continue;
        const fileExt = path.extname(file).toLowerCase();
        if (SEARCH_BINARY_EXTS.includes(fileExt)) continue;
        try {
          const content = await fs.readFile(fullPath, 'utf-8');
          if (content.includes(keyword)) {
            results.push(fullPath);
          }
        } catch { /* ignore */ }
      }
    }
  } catch { }
  return results;
}

ipcMain.handle('search-dir', async (event, dir: string, keyword: string, ext?: string) => {
  try {
    const ig = await loadIgnoreRules(dir);
    const results = await searchFilesRecursively(dir, keyword, ext, ig, dir);
    return { results };
  } catch (error) {
    return { error: String(error) };
  }
});

async function getProjectMapRecursively(dir: string, baseDir: string, ig: ReturnType<typeof ignoreLib>, results: string[] = [], currentDepth: number = 0) {
  if (currentDepth > 5) return results; // Güvenlik limiti: Max 5 derinlik
  try {
    const files = await fs.readdir(dir);
    const binaryExts = ['.png', '.jpg', '.jpeg', '.gif', '.mp4', '.pdf', '.zip', '.exe', '.ttf', '.woff', '.woff2', '.eot', '.svg', '.ico', '.pyc'];
    for (const file of files) {
      const fullPath = path.join(dir, file);
      const relPath = toRelPosix(baseDir, fullPath);
      if (relPath && ig.ignores(relPath)) continue;
      const stat = await fs.stat(fullPath);
      if (stat.isDirectory()) {
        await getProjectMapRecursively(fullPath, baseDir, ig, results, currentDepth + 1);
      } else {
        const ext = path.extname(file).toLowerCase();
        if (!binaryExts.includes(ext)) {
          results.push(fullPath.replace(baseDir + path.sep, ''));
        }
      }
    }
  } catch { }
  return results;
}

ipcMain.handle('map-project', async (event, dir: string) => {
  try {
    const ig = await loadIgnoreRules(dir);
    const map = await getProjectMapRecursively(dir, dir, ig);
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
    const toSave = { ...sagentSettings };
    if (toSave.apiKey) toSave.apiKey = encryptString(toSave.apiKey);
    fsSync.writeFileSync(settingsPath, JSON.stringify(toSave, null, 2), 'utf-8');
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
  } catch {}
  return [];
});

ipcMain.handle('set-setting', (_event, key: string, value: any) => {
  if (key in sagentSettings) {
    sagentSettings[key] = value;
  }
  saveSettings();
  return { success: true };
});

ipcMain.handle('show-notification', (event, title: string, body: string) => {
  if (sagentSettings.notificationsEnabled && Notification.isSupported()) {
    new Notification({ title, body }).show();
  }
});

ipcMain.handle('git-log', async (event, dir: string) => {
  try {
    // Format string boşluk içermiyor, hiçbir shell'de tırnak gerektirmiyor (Windows/Powershell/cmd dahil).
    const { stdout } = await execAsync('git log --pretty=format:%h%x1f%ci%x1f%s -n 30', { cwd: dir });
    if (!stdout.trim()) return { commits: [] };
    const commits = stdout.split('\n').filter(Boolean).map(line => {
      const [hash, date, ...msgParts] = line.split('\x1f');
      return { hash, date, message: msgParts.join('\x1f') };
    });
    return { commits };
  } catch (error) {
    return { error: String(error) };
  }
});

ipcMain.handle('git-restore-to-commit', async (event, dir: string, hash: string) => {
  try {
    if (!/^[0-9a-fA-F]{4,40}$/.test(hash)) {
      return { error: 'Geçersiz commit hash formatı.' };
    }
    // Kaydedilmemiş değişiklikler varsa önce stash'e alınır, sessizce kaybolmazlar.
    await execAsync('git stash push -u -m "Sagent-oto-yedek-geri-donmeden-once"', { cwd: dir }).catch(() => {});
    await execAsync(`git reset --hard ${hash}`, { cwd: dir });
    return { success: true };
  } catch (error) {
    return { error: String(error) };
  }
});

ipcMain.handle('capture-window', async (event, titleQuery: string) => {
  try {
    const sources = await desktopCapturer.getSources({
      types: ['window'],
      thumbnailSize: { width: 1280, height: 800 },
    });
    if (!titleQuery || !titleQuery.trim()) {
      return { error: 'Boş sorgu. Açık pencereler: ' + sources.map(s => s.name).join(', ') };
    }
    const match = sources.find(s => s.name.toLowerCase().includes(titleQuery.toLowerCase()));
    if (!match) {
      return { error: `"${titleQuery}" içeren bir pencere bulunamadı. Açık pencereler: ${sources.map(s => s.name).join(', ')}` };
    }
    const dataUrl = match.thumbnail.toDataURL();
    if (!dataUrl || match.thumbnail.isEmpty()) {
      return { error: `"${match.name}" penceresi bulundu ama görüntüsü boş geldi (simge durumuna küçültülmüş olabilir).` };
    }
    return { success: true, screenshot: dataUrl, windowName: match.name };
  } catch (error) {
    return { error: String(error) };
  }
});


ipcMain.handle('browser-action', async (event, action: string, params: { url?: string; x?: string; y?: string; text?: string }) => {
  try {
    if (action === 'close') {
      if (browserPage && !browserPage.isClosed()) await browserPage.close();
      browserPage = null;
      if (browserInstance) await browserInstance.close();
      browserInstance = null;
      return { success: true };
    }

    const page = await getBrowserPage();

    switch (action) {
      case 'launch':
        if (!params.url) return { error: 'launch için url gerekli.' };
        await page.goto(params.url, { waitUntil: 'networkidle2', timeout: 15000 });
        break;
      case 'click': {
        const x = parseInt(params.x || '0', 10);
        const y = parseInt(params.y || '0', 10);
        await page.mouse.click(x, y);
        await new Promise(r => setTimeout(r, 400)); // olası animasyon/yükleme için kısa bekleme
        break;
      }
      case 'type':
        if (params.text === undefined) return { error: 'type için text gerekli.' };
        await page.keyboard.type(params.text);
        break;
      case 'scroll_down':
        await page.evaluate(() => window.scrollBy(0, 400));
        break;
      case 'scroll_up':
        await page.evaluate(() => window.scrollBy(0, -400));
        break;
      default:
        return { error: `Bilinmeyen browser_action: ${action}` };
    }

    const screenshot = await page.screenshot({ encoding: 'base64', type: 'png' });
    return { success: true, screenshot: `data:image/png;base64,${screenshot}`, url: page.url() };
  } catch (error) {
    return { error: String(error) };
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

// 3. RAG (Embedding tabanlı semantik arama, embedding modeli yoksa anahtar-kelimeye düşer)
interface Chunk { path: string; start: number; end: number; text: string; vector?: number[]; }
let ragChunks: Chunk[] = [];

function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/** LM Studio'da yüklü bir embedding modeli varsa metinleri vektöre çevirir.
 * Yoksa (ya da herhangi bir hata olursa) hepsi için null döner — çağıran taraf
 * bunu "anahtar-kelime aramasına düş" sinyali olarak kullanır. */
async function embedTextsIfPossible(texts: string[]): Promise<Array<number[] | null>> {
  try {
    const client = getLmsClient();
    const loaded = await client.embedding.listLoaded();
    if (!loaded || loaded.length === 0) return texts.map(() => null);
    const model = loaded[0];
    const BATCH = 64;
    const results: Array<number[] | null> = [];
    for (let i = 0; i < texts.length; i += BATCH) {
      const batch = texts.slice(i, i + BATCH);
      const embedded = await model.embed(batch);
      for (const e of embedded) results.push(e.embedding);
    }
    return results;
  } catch (e) {
    console.error('[Sagent] Embedding hesaplanamadı, anahtar-kelime aramasına düşülüyor:', e);
    return texts.map(() => null);
  }
}

ipcMain.handle('build-rag', async (event, dir: string) => {
  ragChunks = [];
  const ig = await loadIgnoreRules(dir);
  const files = await getProjectMapRecursively(dir, dir, ig);
  for (const rel of files) {
    const full = path.join(dir, rel);
    try {
      const text = await fs.readFile(full, 'utf-8');
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i += 30) {
        ragChunks.push({ path: rel, start: i + 1, end: Math.min(i + 30, lines.length), text: lines.slice(i, i + 30).join('\n') });
      }
    } catch { }
  }

  const vectors = await embedTextsIfPossible(ragChunks.map(c => c.text));
  let embeddedCount = 0;
  vectors.forEach((v, i) => {
    if (v) { ragChunks[i].vector = v; embeddedCount++; }
  });

  return {
    success: true,
    chunks: ragChunks.length,
    embedded: embeddedCount,
    mode: embeddedCount > 0 ? 'semantic' : 'keyword',
  };
});

ipcMain.handle('rag-search', async (event, query: string) => {
  const hasVectors = ragChunks.some(c => c.vector);

  if (hasVectors) {
    try {
      const [queryVector] = await embedTextsIfPossible([query]);
      if (queryVector) {
        const scored = ragChunks
          .filter(c => c.vector)
          .map(chunk => ({ chunk, score: cosineSimilarity(queryVector, chunk.vector!) }))
          .sort((a, b) => b.score - a.score)
          .slice(0, 5);
        return { results: scored.map(s => `Dosya: ${s.chunk.path} (Satır ${s.chunk.start}-${s.chunk.end}) [benzerlik: ${s.score.toFixed(2)}]\n\`\`\`\n${s.chunk.text}\n\`\`\``) };
      }
    } catch { /* embed başarısız olursa aşağıdaki anahtar-kelime yoluna düş */ }
  }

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
    const { stdout } = await execAsync(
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
      } catch { /* JSON olmayan satırları atla */ }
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
    } else if (sagentSettings.apiProvider === 'custom_openai') {
      let baseUrl = sagentSettings.apiBaseUrl || 'https://api.groq.com/openai/v1/chat/completions';
      if (baseUrl && !baseUrl.includes('/chat/completions')) {
        baseUrl = baseUrl.replace(/\/+$/, '') + '/v1/chat/completions';
      }
      url = baseUrl;
      if (sagentSettings.apiKey && sagentSettings.apiKey.length > 10) {
        headers['Authorization'] = `Bearer ${sagentSettings.apiKey}`;
      }
      body.model = requestedModel || sagentSettings.apiModel || 'llama-3.3-70b-versatile';
    } else if (sagentSettings.apiProvider === 'ollama') {
      url = `http://127.0.0.1:${sagentSettings.localPort || 11434}/v1/chat/completions`;
      body.model = requestedModel || sagentSettings.apiModel || 'llama3';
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
        } catch { /* ignore invalid json */ }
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
