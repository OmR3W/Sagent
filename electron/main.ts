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
import { splitLeadingCd, andToPowerShell } from './shell'
const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

const execAsync = promisify(exec)

const isLocalProvider = () => !sagentSettings.apiProvider || sagentSettings.apiProvider === 'local';

/** LM Studio ve Ollama'nın adresi. localPort 0 ise sağlayıcının varsayılan portu kullanılır. */
function localBaseUrl(): string {
  const port = sagentSettings.localPort || (sagentSettings.apiProvider === 'ollama' ? 11434 : 1234);
  return `http://127.0.0.1:${port}`;
}

/** Ayarlardaki maks çıktı; context elle seçildiyse onun yarısını geçmez. */
function maxOutputTokens(): number {
  const max = sagentSettings.maxOutputTokens || 8192;
  return sagentSettings.contextLength ? Math.min(max, Math.floor(sagentSettings.contextLength / 2)) : max;
}

// Context/GPU ayarı değişince bir sonraki istekte model yeniden yüklenir.
let localModelDirty = false;
// Bizim yüklediğimiz modellerde istenen context. LM Studio modelin sınırına kırpabilir; kırpılmış
// değeri "uyuşmazlık" sayıp her mesajda yeniden yüklememek için tutulur.
const requestedCtx = new Map<string, number>();

/** Yerel modeli ayarlardaki context/GPU tercihiyle hazırlar ve kullanılacak model kimliğini döner.
 * Ayar "otomatik" ise LM Studio'da yüklü olana dokunulmaz. */
async function prepareLocalModel(requested?: string): Promise<string> {
  const client = getLmsClient();
  const loaded = await client.llm.listLoaded();
  const want = requested || sagentSettings.apiModel || loaded[0]?.modelKey
    || (await client.system.listDownloadedModels('llm'))[0]?.modelKey;
  if (!want) throw new Error('LM Studio\'da indirilmiş model yok. Önce LM Studio\'dan bir model indir.');

  let current = loaded.find(m => m.identifier === want || m.modelKey === want);
  const wantCtx = sagentSettings.contextLength || 0;
  const ctxMismatch = async () => requestedCtx.get(current!.identifier) !== wantCtx && (await current!.getContextLength()) !== wantCtx;
  if (current && (localModelDirty || (wantCtx && (await ctxMismatch())))) {
    await current.unload();
    current = undefined;
  }
  if (sagentSettings.unloadOtherModels) {
    for (const m of loaded) {
      if (m.identifier !== want && m.modelKey !== want) await m.unload().catch(() => {});
    }
  }
  if (!current) {
    const config: { contextLength?: number; gpu?: { ratio: number | 'max' | 'off' } } = {};
    if (wantCtx) config.contextLength = wantCtx;
    const g = sagentSettings.gpuOffload;
    if (g && g !== 'auto') config.gpu = { ratio: g === 'max' || g === 'off' ? g : Number(g) };
    current = await client.llm.load(want, { config });
    requestedCtx.set(current.identifier, wantCtx);
  }
  localModelDirty = false;
  return current.identifier;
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
    lmsClientInstance = new LMStudioClient({ baseUrl: localBaseUrl().replace(/^http/, 'ws') });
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
  localPort: 0, // 0 = sağlayıcının varsayılanı (LM Studio 1234, Ollama 11434)
  temperature: 0.3,
  autoDevServer: true,
  autoGitCommit: false,
  useNativeTools: false,
  reasoningMode: 'low',
  contextLength: 0, // 0 = otomatik (LM Studio'da yüklü ayar)
  gpuOffload: 'auto', // 'auto' | 'max' | 'off' | '0.25' | '0.5' | '0.75'
  maxOutputTokens: 8192,
  unloadOtherModels: true,
  maxAgentTurns: 15,
  commandTimeoutSec: 45,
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
    if (isLocalProvider()) {
      targetModel = await prepareLocalModel();
    }

    let url = `${localBaseUrl()}/v1/chat/completions`;
    let headers: any = { 'Content-Type': 'application/json' };
    let body: any = {
      model: targetModel || 'local-model',
      messages,
      temperature: sagentSettings.temperature ?? 0.3, // USE SETTING
      stream: true,
      max_tokens: maxOutputTokens(),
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
    if (isLocalProvider() && !sagentSettings.useNativeTools) {
      try {
        const lmsClient = getLmsClient();
        const model = await lmsClient.llm.model(targetModel);
        const sdkMessages = await buildSdkMessages(lmsClient, messages);
        const prediction = model.respond(sdkMessages as any, {
          signal: activeController?.signal,
          temperature: sagentSettings.temperature ?? 0.3,
          maxTokens: maxOutputTokens(),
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
      body.model = sagentSettings.apiModel || 'gemini-2.5-pro';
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
      body.model = sagentSettings.apiModel || 'llama3';
    } else if (sagentSettings.apiProvider === 'anthropic') {
      url = 'https://api.anthropic.com/v1/messages';
      headers['x-api-key'] = sagentSettings.apiKey;
      headers['anthropic-version'] = '2023-06-01';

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
        model: sagentSettings.apiModel || 'claude-sonnet-5',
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
        max_tokens: maxOutputTokens(),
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
    let anthropicBuf = '';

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
        // Bir SSE satırı iki ağ paketine bölünebilir; yarım kalan son satır bir sonraki pakete taşınır.
        anthropicBuf += chunk;
        const lines = anthropicBuf.split('\n');
        anthropicBuf = lines.pop() ?? '';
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

    const response = await fetch(`${localBaseUrl()}/v1/models`, { method: 'GET' });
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
    // "app_" öneki "app_config_<zaman>" yedeğini de yakalardı; zaman damgasına sabitle.
    const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`^${escape(parsed.name)}_\\d{4}-\\d{2}-\\d{2}T[\\d-]+Z${escape(parsed.ext)}$`);
    const backups = files.filter(f => re.test(f)).sort();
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
    fsSync.writeFileSync(filePath, content, 'utf-8');
    return { success: true };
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
  const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
  try {
    await win.loadURL(url);
    // JS render işlemini bekle
    await new Promise(resolve => setTimeout(resolve, 2000));
    const content = await win.webContents.executeJavaScript('document.body.innerText');
    return { content: content.substring(0, 8000) };
  } catch (error) {
    return { error: String(error) };
  } finally {
    win.destroy();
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
    const mRes = await fetch(`${localBaseUrl()}/v1/models`);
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
    if ((key === 'contextLength' || key === 'gpuOffload') && sagentSettings[key] !== value) localModelDirty = true;
    if (key === 'localPort' || key === 'apiProvider') lmsClientInstance = null; // yeni adresle yeniden bağlan
    sagentSettings[key] = value;
  }
  saveSettings();
  return { success: true };
});

/** Geçmiş bütçesi için gerçek context uzunluğu (token). Bilinmiyorsa 0. */
ipcMain.handle('get-context-length', async () => {
  if (sagentSettings.contextLength) return sagentSettings.contextLength;
  if (!isLocalProvider()) return 0;
  try {
    const loaded = await getLmsClient().llm.listLoaded();
    const m = loaded.find(l => l.modelKey === sagentSettings.apiModel || l.identifier === sagentSettings.apiModel) || loaded[0];
    return m ? await m.getContextLength() : 0;
  } catch { return 0; }
});

/** Ayarlar ekranı için: indirilmiş modelin desteklediği en büyük context. */
ipcMain.handle('get-model-max-context', async (_event, modelKey: string) => {
  if (!isLocalProvider() || !modelKey) return 0;
  try {
    const models = await getLmsClient().system.listDownloadedModels('llm');
    return models.find(m => m.modelKey === modelKey)?.maxContextLength || 0;
  } catch { return 0; }
});

ipcMain.handle('show-notification', (event, title: string, body: string) => {
  if (sagentSettings.notificationsEnabled && Notification.isSupported()) {
    new Notification({ title, body }).show();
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

/** Komutu PowerShell 5.1 için hazırlar; baştaki `cd` kalıcı çalışma dizinini günceller. */
function prepareShellCommand(command: string, cwd: string): { cmd: string; cwd: string } | { error: string; cwd: string } {
  let effectiveCwd = persistentWorkingDir || cwd;
  const { cd, rest } = splitLeadingCd(command);
  if (cd) {
    const newCwd = path.resolve(effectiveCwd, cd);
    if (!fsSync.existsSync(newCwd)) return { error: `Dizin bulunamadı: ${newCwd}`, cwd: effectiveCwd };
    effectiveCwd = persistentWorkingDir = newCwd;
  }
  return { cmd: andToPowerShell(rest), cwd: effectiveCwd };
}

ipcMain.handle('run-command', async (event, command: string, cwd: string) => {
  const prep = prepareShellCommand(command, cwd);
  if ('error' in prep) return prep;
  if (!prep.cmd) return { stdout: 'Dizin değiştirildi.', stderr: '', cwd: prep.cwd };
  try {
    const { stdout, stderr } = await execAsync(prep.cmd, {
      cwd: prep.cwd, shell: 'powershell.exe', timeout: (sagentSettings.commandTimeoutSec || 45) * 1000, maxBuffer: 1024 * 1024 * 20,
    });
    return { stdout, stderr, cwd: prep.cwd };
  } catch (error: any) {
    // Başarısız komutun çıktısı da modele lazım (derleme hataları vs.)
    return { error: String(error), stdout: error?.stdout || '', stderr: error?.stderr || '', cwd: prep.cwd };
  }
});

// Arka plan süreçleri (dev server vb.). Çıktının son kısmı tutulur, ajan send_input ile okur/yazar.
const processes = new Map<string, { proc: import('node:child_process').ChildProcess; out: string; code: number | null }>();
const PROC_OUT_MAX = 20000;

/** Sürecin yeni çıktısını `ms` kadar (ya da süreç bitene kadar) toplar. */
function collectOutput(id: string, ms: number): Promise<{ output: string; exited: boolean; code: number | null }> {
  const entry = processes.get(id)!;
  const start = entry.out.length;
  return new Promise(resolve => {
    const done = () => resolve({ output: entry.out.slice(start), exited: entry.code !== null, code: entry.code });
    const t = setTimeout(done, ms);
    entry.proc.once('close', () => { clearTimeout(t); done(); });
  });
}

ipcMain.handle('spawn-command', async (event, command: string, cwd: string, id: string) => {
  const prep = prepareShellCommand(command, cwd);
  if ('error' in prep) return prep;
  if (!prep.cmd) return { success: true, id, output: 'Dizin değiştirildi.', exited: true, cwd: prep.cwd };
  const proc = spawn(prep.cmd, { cwd: prep.cwd, shell: 'powershell.exe' });
  const entry = { proc, out: '', code: null as number | null };
  processes.set(id, entry);
  const append = (d: Buffer) => { entry.out = (entry.out + d.toString()).slice(-PROC_OUT_MAX); };
  proc.stdout.on('data', append);
  proc.stderr.on('data', append);
  proc.on('close', code => { entry.code = code ?? -1; });
  const first = await collectOutput(id, 3000);
  return { success: true, id, cwd: prep.cwd, ...first };
});

ipcMain.handle('send-input', async (event, id: string, input: string) => {
  const entry = processes.get(id);
  if (!entry) return { error: `Süreç bulunamadı: ${id}` };
  if (entry.code !== null) return { error: `Süreç zaten bitti (çıkış kodu ${entry.code}).`, output: entry.out.slice(-4000) };
  entry.proc.stdin?.write(input + '\n');
  return { success: true, ...(await collectOutput(id, 1500)) };
});

ipcMain.handle('kill-process', (event, id: string) => {
  const entry = processes.get(id);
  if (!entry) return { error: 'Process not found' };
  entry.proc.kill();
  processes.delete(id);
  return { success: true };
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

    let url = `${localBaseUrl()}/v1/chat/completions`;
    let headers: any = { 'Content-Type': 'application/json' };
    let body: any = {
      model: isLocalProvider() ? await prepareLocalModel(requestedModel) : (requestedModel || sagentSettings.apiModel || 'local-model'),
      messages: subAgentMessages,
      temperature: 0.2,
      stream: false,
      max_tokens: maxOutputTokens(),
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
        model: requestedModel || sagentSettings.apiModel || 'claude-sonnet-5',
        max_tokens: maxOutputTokens(),
        system: sysPrompt,
        messages: [{ role: 'user', content: `${task}\n\n---BAĞLAM---\n${contextData || '(yok)'}` }]
      };
    } else if (sagentSettings.apiProvider === 'gemini') {
      url = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
      headers['Authorization'] = `Bearer ${sagentSettings.apiKey}`;
      body.model = requestedModel || sagentSettings.apiModel || 'gemini-2.5-pro';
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
      body.model = requestedModel || sagentSettings.apiModel || 'llama3';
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
