import { app, BrowserWindow, crashReporter, ipcMain, dialog, nativeTheme, Notification, safeStorage, shell } from 'electron';
import { installCrashLog } from './crash.ts';
import path from 'node:path';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { LMStudioClient } from '@lmstudio/sdk';
import {
  DEFAULT_SETTINGS,
  type AgentEvent,
  type Goal,
  type McpServerStatus,
  type Message,
  type PermissionDecision,
  type PermissionMode,
  type PermissionRequest,
  type PluginOp,
  type PluginsState,
  type SagentSettings,
} from '../src/types.ts';
import { chat as llmChat, ollama, roleModel, type LlmConfig } from './agent/llm.ts';
import {
  cleanCompletion,
  COMMIT_SYSTEM,
  commitPrompt,
  COMPLETE_SYSTEM,
  cleanNextEdit,
  EDIT_SYSTEM,
  editPrompt,
  FIM_STOP,
  fimMultiline,
  fimPrompt,
  NEXT_EDIT_SYSTEM,
  nextEditPrompt,
  stripFence,
  type InlineEditRequest,
  type NextEditRequest,
} from './agent/assist.ts';
import { chatMarkdown, compactNow, contextReport, pastChatText, resultCapFor, reviewText, runAgent, runningCalls, sideQuestion } from './agent/loop.ts';
import { fold, searchChat } from '../src/text.ts';
import {
  activeMcpConfigs,
  closeMcp,
  type ElicitPrompt,
  loginMcp,
  logoutMcp,
  mcpComplete,
  mcpMentions,
  mcpPrompts,
  mcpResources,
  setMcpElicitHandler,
  setMcpSamplingHandler,
  syncMcp,
} from './agent/mcp.ts';
import { elicitContent } from './agent/elicit.ts';
import {
  authenticate as acpAuthenticate,
  authMethods as acpAuthMethods,
  closeAcp,
  connect as acpConnect,
  customAgents,
  REGISTRY_URL,
  registryAgents,
  runAcp,
  type AcpAgent,
} from './agent/acp.ts';
import type { ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import { setMcpAuthStore } from './agent/mcpAuth.ts';
import { editPermission, editSettings, loadHooks, runHooks, settingsPath as claudeSettings, type Hook, type SettingsScope } from './agent/hooks.ts';
import { parseRules, type Rule } from './agent/rules.ts';
import { appendNote, initText, memoryDir, noteFile, type NoteTarget } from './agent/memory.ts';
import { specText } from './agent/spec.ts';
import { browserAccess, cancelPick, openPreview, pickElement, registerPreviewScheme, setupBrowser } from './browser.ts';
import { closeLsp, closeLspDocs, lspAccess, lspRequest, lspServers, lspStatus, lspSync, setApplyEditListener, setDiagnosticsListener } from './agent/lsp.ts';
import { createAgent, loadAgents, loadOutputStyles, loadSkills } from './agent/skills.ts';
import {
  addMarketplace,
  enabledPlugins,
  installedPlugins,
  installPlugin,
  listMarketplaces,
  pluginLspServers,
  pluginSummary,
  removeMarketplace,
  setPluginEnabled,
  uninstallPlugin,
  updateMarketplace,
} from './agent/plugins.ts';
import { dueJobs, intervalCron } from './agent/cron.ts';
import {
  addCron,
  checkpointFiles,
  decode,
  encode,
  finishedNotes,
  isBinary,
  isInside,
  killAllBackground,
  listTasks,
  loadCheckpoints,
  newChat,
  resolveShell,
  rewind,
  saveCheckpoints,
  stopTask,
  toPosix,
  turnBase,
  type ChatState,
} from './agent/tools.ts';
import { git, reviewDiff } from './git.ts';
import { killTerminals, registerIde } from './ide.ts';
import { t, setLang } from './i18n.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let settings: SagentSettings = { ...DEFAULT_SETTINGS };
let mainWindow: BrowserWindow | null = null;

/** Ajanın son kullandığı model (LM Studio'da yüklü örneğin kimliği) ve Ollama seçenekleri: tamamlama aynı modeli yeniden yükletmesin. */
let agentModel = '';
let agentOllamaOptions: Record<string, unknown> = {};
/** "Diğer modelleri boşalt" tamamlama ve görev modellerini boşaltmasın. */
const isKeptModel = (name: string) =>
  [settings.autocompleteModel, settings.subagentModel, settings.summaryModel, settings.commitModel].some(k => !!k && (name === k || name === `${k}:latest`));

const isLocalProvider = () => !settings.apiProvider || settings.apiProvider === 'local';

/** LM Studio, Ollama ve llama.cpp sunucusunun adresi. localPort 0 ise sağlayıcının varsayılan portu kullanılır. */
function localBaseUrl(): string {
  let port = settings.localPort;
  // Eski sağlayıcının varsayılan portu kazara kalmışsa (örn. LM Studio 1234 Ollama'dayken) varsayılana dön
  if (settings.apiProvider === 'ollama' && port === 1234) port = 0;
  if (settings.apiProvider === 'local' && port === 11434) port = 0;
  const effectivePort = port || ({ ollama: 11434, llamacpp: 8080 } as Record<string, number>)[settings.apiProvider] || 1234;
  return `http://127.0.0.1:${effectivePort}`;
}

// ---------- LM Studio ----------

let lmsClientInstance: LMStudioClient | null = null;
function getLmsClient(): LMStudioClient {
  lmsClientInstance ??= new LMStudioClient({ baseUrl: localBaseUrl().replace(/^http/, 'ws') });
  return lmsClientInstance;
}

// Context/GPU ayarı değişince bir sonraki istekte model yeniden yüklenir.
let localModelDirty = false;
// Bizim yüklediğimiz modellerde istenen context. LM Studio modelin sınırına kırpabilir; kırpılmış
// değeri "uyuşmazlık" sayıp her mesajda yeniden yüklememek için tutulur.
const requestedCtx = new Map<string, number>();

/**
 * Yerel modeli ayarlardaki context/GPU tercihiyle hazırlar. Ayar "otomatik" ise LM Studio'da yüklü olana dokunulmaz.
 * role: görev modeli; ana modelin yanına yüklenir, başka modeli boşaltmaz.
 */
async function prepareLocalModel(status: (t: string) => void, role?: string): Promise<{ id: string; ctx: number }> {
  const client = getLmsClient();
  const loaded = await client.llm.listLoaded();
  const want = role || settings.apiModel || loaded[0]?.modelKey || (await client.system.listDownloadedModels('llm'))[0]?.modelKey;
  if (!want) throw new Error(t("LM Studio'da indirilmiş model yok. Önce LM Studio'dan bir model indir."));

  let current = loaded.find(m => m.identifier === want || m.modelKey === want);
  const wantCtx = settings.contextLength || 0;
  const ctxMismatch = async () => requestedCtx.get(current!.identifier) !== wantCtx && (await current!.getContextLength()) !== wantCtx;
  if (current && ((localModelDirty && !role) || (wantCtx && (await ctxMismatch())))) {
    await current.unload();
    current = undefined;
  }
  if (settings.unloadOtherModels && !role) {
    for (const m of loaded) {
      if (m.identifier !== want && m.modelKey !== want && !isKeptModel(m.modelKey) && !isKeptModel(m.identifier)) await m.unload().catch(() => {});
    }
  }
  if (!current) {
    status(t('Model yükleniyor: {0}…', want));
    const config: { contextLength?: number; gpu?: { ratio: number | 'max' | 'off' } } = {};
    if (wantCtx) config.contextLength = wantCtx;
    const g = settings.gpuOffload;
    if (g && g !== 'auto') config.gpu = { ratio: g === 'max' || g === 'off' ? g : Number(g) };
    current = await client.llm.load(want, { config });
    requestedCtx.set(current.identifier, wantCtx);
  }
  if (!role) {
    localModelDirty = false;
    agentModel = current.identifier;
  }
  return { id: current.identifier, ctx: await current.getContextLength() };
}

// ---------- Ollama ----------

function findMatchingOllamaModel(available: string[], want?: string): string | null {
  if (!want?.trim()) return null;
  const clean = want.trim();
  // 1. Tam eşleşme (ör. qwen27b:latest veya qwen27b)
  const exact = available.find(m => m === clean || m === `${clean}:latest` || `${m}:latest` === clean);
  if (exact) return exact;
  // 2. Büyük/küçük harf duyarsız
  const lower = clean.toLowerCase();
  const caseInsensitive = available.find(m => m.toLowerCase() === lower || m.toLowerCase() === `${lower}:latest` || `${m.toLowerCase()}:latest` === lower);
  if (caseInsensitive) return caseInsensitive;
  // 3. Normalleştirilmiş eşleşme (boşluksuz, noktasız örn. "Qwen 3.8 27B" -> "qwen27b", "qwen" & "27b")
  const norm = lower.replace(/[^a-z0-9]/g, '');
  const tokens = lower.split(/[^a-z0-9]+/).filter(Boolean);
  const tokenMatch = available.find(m => {
    const mNorm = m.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (mNorm === norm || mNorm.startsWith(norm) || norm.startsWith(mNorm)) return true;
    const sigTokens = tokens.filter(t => t.length > 1);
    return sigTokens.length > 0 && sigTokens.every(t => mNorm.includes(t));
  });
  if (tokenMatch) return tokenMatch;
  // 4. Kısmi eşleşme: tokenlardan en az biri
  const partial = available.find(m => {
    const mNorm = m.toLowerCase();
    return tokens.some(t => t.length >= 3 && mNorm.includes(t));
  });
  if (partial) return partial;
  return null;
}

/** Ollama kapalıysa `ollama serve`i arka planda başlatır (terminal gerekmesin) ve yanıt verene kadar bekler. */
let ollamaStarting: Promise<void> | null = null;
function ensureOllama(status: (t: string) => void): Promise<void> {
  const base = localBaseUrl();
  const up = (url = base) =>
    fetch(`${url}/api/version`, { signal: AbortSignal.timeout(1500) }).then(
      r => r.ok,
      () => false,
    );
  return (ollamaStarting ??= (async () => {
    if (await up()) return;
    // Varsayılan portta (11434) zaten açıksa ve yerel ayar kazara başka porta kaldıysa kontrol et
    if (base !== 'http://127.0.0.1:11434' && (await up('http://127.0.0.1:11434'))) return;
    status(t('Ollama başlatılıyor…'));
    const exe =
      [path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Ollama', 'ollama.exe'), '/Applications/Ollama.app/Contents/Resources/ollama'].find(f =>
        fsSync.existsSync(f),
      ) ?? 'ollama';
    const port = settings.localPort && settings.localPort !== 1234 ? settings.localPort : undefined;
    const env = port ? { ...process.env, OLLAMA_HOST: `127.0.0.1:${port}` } : process.env;
    await new Promise<void>((ok, fail) => {
      // Windows'ta detached: true ayrı bir konsol penceresi açar; arka planda penceresiz çalıştırmak için Windows'ta detached false olmalı
      const p = spawn(exe, ['serve'], { detached: process.platform !== 'win32', stdio: 'ignore', windowsHide: true, env });
      p.once('spawn', () => {
        p.unref();
        ok();
      });
      p.once('error', e =>
        fail((e as NodeJS.ErrnoException).code === 'ENOENT' ? new Error(t('Ollama kurulu değil. https://ollama.com/download adresinden indirip kur.')) : e),
      );
    });
    for (let i = 0; i < 180; i++) {
      // ilk açılışta GPU taraması 20+ sn sürebiliyor
      await new Promise(r => setTimeout(r, 500));
      if (await up()) return;
    }
    throw new Error(t('Ollama başlatıldı ama 90 sn içinde yanıt vermedi ({0}).', base));
  })().finally(() => {
    ollamaStarting = null;
  }));
}

async function prepareOllama(status: (t: string) => void, role?: string): Promise<{ model: string; ctx: number; options: Record<string, unknown> }> {
  const base = localBaseUrl();
  await ensureOllama(status);
  const available = await ollama.models(base);
  if (!available.length) throw new Error(t('Ollama\'da model yok. Ayarlar → Model\'deki "Model indir" ile bir model indir.'));

  let model: string | null = null;
  const requested = role || settings.apiModel;
  if (requested) {
    model = findMatchingOllamaModel(available, requested);
    if (!model && role) {
      throw new Error(t('Ollama\'da "{0}" modeli bulunamadı. Yüklü modeller: {1}', role, available.join(', ')));
    }
  }
  if (!model) {
    model = available[0];
  }

  // Ayarlardaki geçersiz model adını tespit edilen geçerli modelle güncelle
  if (!role && settings.apiModel !== model) {
    settings.apiModel = model;
    saveSettings();
  }

  const same = (name: string) => name === model || name === `${model}:latest`;

  const options: Record<string, unknown> = {};
  if (settings.contextLength) options.num_ctx = settings.contextLength;
  const g = settings.gpuOffload;
  if (g === 'max') options.num_gpu = 999;
  else if (g === 'off') options.num_gpu = 0;
  else if (g && g !== 'auto') {
    const { blocks } = await ollama.info(base, model);
    if (blocks) options.num_gpu = Math.round(Number(g) * (blocks + 1));
  }

  const loaded = await ollama.loaded(base);
  if (settings.unloadOtherModels && !role) {
    for (const m of loaded) if (!same(m.name) && !isKeptModel(m.name)) await ollama.load(base, m.name, {}, 0).catch(() => {});
  }
  // Aynı ayarlarla yüklüyse Ollama dokunmaz; ayar farklıysa yeniden yükler.
  if (!loaded.some(m => same(m.name)) || localModelDirty) status(t('Model yükleniyor: {0}…', model));
  await ollama.load(base, model, options);
  if (!role) {
    localModelDirty = false;
    agentModel = model;
    agentOllamaOptions = options;
  }
  const ctx = (await ollama.loaded(base)).find(m => same(m.name))?.context_length || settings.contextLength || 4096;
  return { model, ctx, options };
}

// ---------- Sağlayıcı seçimi ----------

/** Aynı anda çalışan sohbetler modeli iki kez yüklemesin / birbirinin altından boşaltmasın: hazırlık sırayla. */
let llmLock: Promise<unknown> = Promise.resolve();
function resolveLlm(status: (t: string) => void, model?: string): Promise<{ llm: LlmConfig; ctx: number }> {
  const p = llmLock.then(() => prepareLlm(status, model));
  llmLock = p.catch(() => {});
  return p;
}

async function prepareLlm(status: (t: string) => void, model?: string): Promise<{ llm: LlmConfig; ctx: number }> {
  const r = await providerLlm(status, model);
  const { toolFormat, toolTemperature } = settings;
  return { ...r, llm: { ...r.llm, toolFormat, toolTemperature: r.llm.temperature === undefined ? undefined : toolTemperature } };
}

/** llama.cpp sunucusu mu (/props'ta build_info var): öyleyse istem işleme ilerlemesi istenir. Başka sunucular
 *  bilinmeyen alanı reddedebileceği için yalnız ona gönderilir. Adres başına bir kez yoklanır. */
const llamaCpp = new Map<string, Promise<boolean>>();
function isLlamaCpp(base: string, apiKey?: string): Promise<boolean> {
  if (!llamaCpp.has(base)) {
    llamaCpp.set(
      base,
      fetch(`${base}/props`, { headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {}, signal: AbortSignal.timeout(2000) })
        .then(r => (r.ok ? r.json() : null))
        .then((j: any) => !!j?.build_info)
        .catch(() => false)
        .then(yes => {
          if (!yes) llamaCpp.delete(base);
          return yes;
        }),
    ); // sunucu henüz açık değilse sonra yine yoklanır
  }
  return llamaCpp.get(base)!;
}

/** model: görev modeli (aynı sağlayıcıda); yoksa ayardaki ana model. */
async function providerLlm(status: (t: string) => void, role?: string): Promise<{ llm: LlmConfig; ctx: number }> {
  const s = { ...settings, apiModel: role || settings.apiModel };
  const temperature = s.temperature ?? 0.3;
  const effort = s.reasoningMode && s.reasoningMode !== 'off' ? s.reasoningMode : undefined;
  const out = (ctx: number) => Math.min(s.maxOutputTokens || 8192, Math.floor(ctx / 2));

  switch (s.apiProvider) {
    case 'ollama': {
      const { model, ctx, options } = await prepareOllama(status, role);
      return {
        ctx,
        llm: {
          kind: 'ollama',
          url: `${localBaseUrl()}/api/chat`,
          model,
          temperature,
          maxTokens: out(ctx),
          options,
          think: s.reasoningMode === 'off' ? false : undefined,
          stepThinking: s.reasoningMode !== 'off',
        },
      };
    }
    case 'llamacpp': {
      // Context ve GPU ayarı llama-server başlatılırken verilir (-c, -ngl); burada yalnız okunur.
      const r = await fetch(`${localBaseUrl()}/props`, { signal: AbortSignal.timeout(5000) });
      if (!r.ok) throw new Error(t("{0} bir llama.cpp sunucusu değil (/props: HTTP {1}). Ayarlar'da portu kontrol et.", localBaseUrl(), r.status));
      const props = (await r.json()) as { model_alias?: string; default_generation_settings?: { n_ctx?: number } };
      const ctx = props.default_generation_settings?.n_ctx || 32_768;
      return {
        ctx,
        llm: {
          kind: 'openai',
          url: `${localBaseUrl()}/v1/chat/completions`,
          model: s.apiModel || props.model_alias || 'default',
          temperature,
          maxTokens: out(ctx),
          streamUsage: true,
          promptProgress: true,
          templateKwargs: s.reasoningMode === 'off' ? { enable_thinking: false } : undefined,
          stepThinking: s.reasoningMode !== 'off',
        },
      };
    }
    case 'anthropic': {
      const ctx = 200_000;
      return {
        ctx,
        llm: {
          kind: 'anthropic',
          url: 'https://api.anthropic.com/v1/messages',
          apiKey: s.apiKey,
          model: s.apiModel || 'claude-sonnet-5',
          temperature,
          maxTokens: out(ctx),
        },
      };
    }
    case 'openai': {
      const ctx = s.contextLength || 128_000;
      const model = s.apiModel || 'gpt-4o';
      const reasoning = /^(o\d|gpt-5)/.test(model);
      return {
        ctx,
        llm: {
          kind: 'openai',
          url: 'https://api.openai.com/v1/chat/completions',
          apiKey: s.apiKey,
          model,
          maxTokens: out(ctx),
          streamUsage: true,
          maxTokensField: 'max_completion_tokens',
          temperature: reasoning ? undefined : temperature,
          reasoningEffort: reasoning ? effort : undefined,
        },
      };
    }
    case 'gemini': {
      const ctx = s.contextLength || 128_000;
      return {
        ctx,
        llm: {
          kind: 'openai',
          url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
          apiKey: s.apiKey,
          model: s.apiModel || 'gemini-2.5-pro',
          temperature,
          maxTokens: out(ctx),
          streamUsage: true,
        },
      };
    }
    case 'custom_openai': {
      const ctx = s.contextLength || 32_768;
      let url = (s.apiBaseUrl || '').trim().replace(/\/+$/, '');
      if (!url) throw new Error(t("Özel sağlayıcı için Ayarlar'dan API adresi gir."));
      if (!url.includes('/chat/completions')) url += url.endsWith('/v1') ? '/chat/completions' : '/v1/chat/completions';
      const promptProgress = await isLlamaCpp(url.replace(/\/v1\/chat\/completions$|\/chat\/completions$/, ''), s.apiKey);
      return {
        ctx,
        llm: { kind: 'openai', url, apiKey: s.apiKey || undefined, model: s.apiModel || 'default', temperature, maxTokens: out(ctx), promptProgress },
      };
    }
    default: {
      const { id, ctx } = await prepareLocalModel(status, role);
      return {
        ctx,
        llm: {
          kind: 'openai',
          url: `${localBaseUrl()}/v1/chat/completions`,
          model: id,
          temperature,
          maxTokens: out(ctx),
          streamUsage: true,
          reasoningEffort: s.reasoningMode === 'off' ? 'none' : effort,
        },
      };
    }
  }
}

/** undefined: görev için ayrı model yok, çağıran ana modeli kullanır. */
async function roleLlm(
  role: 'subagent' | 'summary' | 'commit',
  status: (t: string) => void,
  fromAgent?: string,
): Promise<{ llm: LlmConfig; ctx: number } | undefined> {
  const model = roleModel(role, fromAgent, settings);
  return model ? resolveLlm(status, model) : undefined;
}

function describeError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  const detail = `${msg} ${(e as { cause?: { code?: string } })?.cause?.code ?? ''}`;
  if (/ECONNREFUSED|fetch failed|Failed to connect|connect ECONN/i.test(detail)) {
    if (settings.apiProvider === 'ollama') return t('Ollama\'ya bağlanılamadı ({0}). Alttaki "AI\'ı başlat" ile yeniden dene.', localBaseUrl());
    if (settings.apiProvider === 'llamacpp')
      return t(
        "llama.cpp sunucusuna bağlanılamadı ({0}). llama-server'ı bu portla başlat (ör. llama-server -m model.gguf --port {1}).",
        localBaseUrl(),
        new URL(localBaseUrl()).port,
      );
    if (isLocalProvider()) return t('LM Studio sunucusuna bağlanılamadı ({0}). LM Studio\'da Developer sekmesinden "Start Server" de.', localBaseUrl());
    return t('Sunucuya bağlanılamadı: {0}', msg);
  }
  if (/does not support tools|tools? (is|are) not supported|tool.{0,20}not supported/i.test(msg)) {
    return t(
      'Bu model araç çağırmayı (tool calling) desteklemiyor. Ajan için araç destekli bir model seç (ör. Qwen 2.5/3 Coder, Llama 3.1+, Mistral, GPT-OSS).',
    );
  }
  // Ollama / llama.cpp: istem (sistem istemi + araçlar dahil) context'e sığmıyor; Ollama'nın varsayılanı 4096
  const over = /(\d+) tokens\) exceeds the available context size \((\d+) tokens/.exec(msg);
  if (over) {
    return t(
      "İstem modelin context'ine sığmıyor ({0} token, context {1}). {2} (ajan için en az 16K önerilir).",
      over[1],
      over[2],
      settings.apiProvider === 'llamacpp' ? t("llama-server'ı daha büyük -c ile başlat") : t("Ayarlar → Donanım'dan context uzunluğunu büyüt"),
    );
  }
  if (/HTTP 40[13]/.test(msg)) return t('API anahtarı geçersiz ya da yetkisiz: {0}', msg);
  return msg;
}

// ---------- Ayarlar ----------

function encryptString(plainText: string): string {
  if (!plainText) return '';
  return safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(plainText).toString('base64') : plainText;
}

function decryptString(cipherText: string): string {
  if (!cipherText || !safeStorage.isEncryptionAvailable()) return cipherText;
  try {
    return safeStorage.decryptString(Buffer.from(cipherText, 'base64'));
  } catch {
    return cipherText; // şifrelenmemiş ya da işletim sistemi parolası değişmiş
  }
}

const settingsPath = () => path.join(app.getPath('userData'), 'sagent_settings.json');

function loadSettings() {
  try {
    if (!fsSync.existsSync(settingsPath())) return;
    const parsed = JSON.parse(fsSync.readFileSync(settingsPath(), 'utf-8'));
    if (parsed.apiKey) parsed.apiKey = decryptString(parsed.apiKey);
    // Eski sürümün varsayılanları ajan için çok düşüktü; kullanıcı seçimi sayılmaz.
    if (parsed.maxAgentTurns === 15) delete parsed.maxAgentTurns;
    if (parsed.commandTimeoutSec === 45) delete parsed.commandTimeoutSec;
    for (const k of Object.keys(parsed)) if (!(k in DEFAULT_SETTINGS)) delete parsed[k];
    settings = { ...settings, ...parsed };
  } catch (e) {
    console.error('Ayarlar yüklenemedi:', e);
  }
}

function saveSettings() {
  try {
    const toSave = { ...settings, apiKey: encryptString(settings.apiKey) };
    fsSync.writeFileSync(settingsPath(), JSON.stringify(toSave, null, 2), 'utf-8');
  } catch (e) {
    console.error('Ayarlar kaydedilemedi:', e);
  }
}

// ---------- Pencere ----------

/** Tema ve yakınlaştırma; sayfa temayı prefers-color-scheme ile görür, başlık çubuğu düğmeleri burada boyanır. */
function applyLook() {
  if (!mainWindow) return;
  const frame = nativeTheme.shouldUseDarkColors ? '#0f1012' : '#e8e9ed';
  mainWindow.setBackgroundColor(frame);
  mainWindow.setTitleBarOverlay({ color: frame, symbolColor: nativeTheme.shouldUseDarkColors ? '#a2a5ad' : '#555a63' });
  mainWindow.webContents.setZoomLevel(settings.zoom ?? 0);
}
nativeTheme.on('updated', applyLook); // 'system' seçiliyken işletim sistemi değişti

function createWindow() {
  const isDev = !!process.env.VITE_DEV_SERVER_URL;
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    title: 'Sagent',
    backgroundColor: '#0f1012',
    // Başlık çubuğu uygulamanın (App.tsx .titlebar); pencere düğmelerini işletim sistemi çizer.
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0f1012', symbolColor: '#a2a5ad', height: 40 },
    webPreferences: {
      preload: path.join(__dirname, isDev ? '../public/preload.js' : '../dist/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true, // tarayıcı paneli; misafir ayarları browser.ts'te sıkılaştırılır
    },
  });
  setupBrowser(mainWindow);
  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
    mainWindow.webContents.openDevTools();
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }
  // Sohbet ve önizlemedeki bağlantılar uygulamadan çıkarmasın: http(s) sistem tarayıcısında açılır, gerisi engellenir.
  const external = (url: string) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
  };
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (url !== mainWindow?.webContents.getURL()) {
      e.preventDefault();
      external(url);
    }
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    external(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('did-start-loading', killTerminals); // yenilemede eski terminaller kalmasın
  mainWindow.webContents.on('did-finish-load', applyLook);
  nativeTheme.themeSource = settings.theme ?? 'dark';
  applyLook();
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

/** sagent -p "istem" [--permission-mode <mod>] [--cwd <klasör>] [--model <ad>]: pencere açılmaz, yanıt stdout'a, araçlar ve hatalar
 *  stderr'e akar; onay gereken adım reddedilir. Borulanan girdi istemle birleşir (cat x | sagent -p "özetle"). Çıkış kodu: 0 tamam, 1 hata, 2 kullanım. */
async function runHeadless(argv: string[]): Promise<number> {
  const flag = (...names: string[]) => {
    const eq = argv.find(a => names.some(n => a.startsWith(`${n}=`))); // --ad=değer (bin/sagent.mjs URL'leri böyle geçirir)
    if (eq) return eq.slice(eq.indexOf('=') + 1);
    const i = argv.findIndex(a => names.includes(a)),
      v = argv[i + 1] ?? '';
    return i < 0 ? undefined : v.startsWith('--') ? '' : v; // "-p --cwd x": istem stdin'den
  };
  const err = (t: string) => process.stderr.write(`${t}\n`);
  const modes: PermissionMode[] = ['default', 'acceptEdits', 'auto', 'plan', 'bypass'];
  let mode = (flag('--permission-mode') ?? settings.permissionMode ?? 'default') as PermissionMode;
  if (!modes.includes(mode)) {
    err(t('Geçersiz izin modu: {0} ({1})', mode, modes.join(', ')));
    return 2;
  }
  const root = path.resolve(flag('--cwd') || process.cwd());
  const model = flag('--model');
  const dirs = argv.flatMap((a, i) => (a === '--add-dir' && argv[i + 1] ? [path.resolve(root, argv[i + 1])] : []));
  if (model) settings.apiModel = model; // yalnız bu çalıştırma; ayarlar diske yazılmaz
  // CI için (ör. GitHub Action): sağlayıcı ve adres bayrakla, anahtar ortam değişkeniyle (bayrak günlüğe düşer)
  const provider = flag('--provider'),
    baseUrl = flag('--base-url');
  if (provider) settings.apiProvider = provider;
  if (baseUrl) settings.apiBaseUrl = baseUrl;
  if (process.env.SAGENT_API_KEY) settings.apiKey = process.env.SAGENT_API_KEY;
  if (argv.includes('--sandbox')) settings.sandbox = true;
  // borulanan girdi: bin/sagent.mjs geçici dosyaya yazar (Windows'ta Electron stdin okuyamıyor); istemle birleşir
  const stdinFile = flag('--stdin-file');
  const piped = stdinFile ? (await fs.readFile(stdinFile, 'utf8')).trim() : '';
  const prompt = [flag('-p', '--print')?.trim(), piped].filter(Boolean).join('\n\n');
  if (!prompt) {
    err(
      t(
        'Kullanım: sagent -p "istem" [--permission-mode default|acceptEdits|auto|plan|bypass] [--cwd klasör] [--add-dir klasör]… [--model ad] [--provider ad] [--base-url adres] [--sandbox]',
      ),
    );
    return 2;
  }

  const chatId = crypto.randomUUID();
  const shown = new Set<string>();
  let failed = false,
    endsWithNewline = true,
    wrote = false;
  const out = (t: string) => {
    if (!wrote) t = t.trimStart(); // yanıtın başındaki boş satırlar
    if (!t) return;
    process.stdout.write(t);
    wrote = true;
    endsWithNewline = t.endsWith('\n');
  };
  await agentRun(
    { chatId, root, dirs, messages: [], userMessage: { id: crypto.randomUUID(), role: 'user', content: prompt } },
    ev => {
      if (ev.type === 'text') out(ev.delta);
      else if (ev.type === 'error') {
        failed = true;
        err(`Hata: ${ev.message}`);
      } else if (ev.type === 'info') err(ev.message);
      else if (ev.type === 'messages') {
        for (const c of ev.messages.flatMap(m => m.toolCalls ?? [])) {
          if (shown.has(c.id)) continue;
          shown.add(c.id);
          if (!endsWithNewline) out('\n');
          err(`● ${c.name}(${JSON.stringify(c.args).slice(0, 160)})`);
        }
      }
    },
    {
      ask: async req => {
        err(t('Onay gerekiyordu, reddedildi: {0}{1} (--permission-mode ile izin ver)', req.title, req.command ? ` — ${req.command}` : ''));
        return { allow: false };
      },
      mode: {
        get: () => mode,
        set: m => {
          mode = m;
        },
      },
    },
  );
  if (!endsWithNewline) out('\n');
  await endSession(chatId, 'other');
  return failed ? 1 : 0;
}

registerPreviewScheme(); // ready'den önce olmalı

/** Çökme kaydı açıksa yazıcı; kapalıyken null (arayüzden gelen hatalar da yok sayılır). */
let crashWrite: ReturnType<typeof installCrashLog> | null = null;
ipcMain.on('crash-log', (_e, kind, message, stack) => crashWrite?.(String(kind), String(message), stack ? String(stack) : undefined));

app.whenReady().then(async () => {
  setLang(app.getLocale());
  loadSettings();
  if (settings.crashReports)
    crashWrite = installCrashLog({ app, crashReporter }, path.join(app.getPath('userData'), 'crashes'), () => ({
      version: app.getVersion(),
      electron: process.versions.electron,
      node: process.versions.node,
      os: `${process.platform} ${os.release()}`,
      provider: settings.apiProvider,
      model: settings.apiModel,
    }));
  setMcpAuthStore({ file: path.join(app.getPath('userData'), 'mcp-auth.json'), encrypt: encryptString, decrypt: decryptString });
  if (process.argv.some(a => /^(-p|--print)(=|$)/.test(a))) {
    const code = await runHeadless(process.argv).catch(e => {
      process.stderr.write(`${t('Hata: {0}', describeError(e))}\n`);
      return 1;
    });
    shutdown();
    app.exit(code);
    return;
  }
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

let sessionsEnded = false;
app.on('before-quit', e => {
  // Önce SessionEnd hook'ları (en çok 10 sn); bitince çıkış yeniden başlar.
  if (!sessionsEnded && [...sessionHooks.values()].some(s => s.hooks.some(h => h.event === 'SessionEnd'))) {
    e.preventDefault();
    sessionsEnded = true;
    Promise.all([...sessionHooks.keys()].map(id => endSession(id, 'prompt_input_exit'))).finally(() => app.quit());
    return;
  }
  shutdown();
});

function shutdown() {
  killAllBackground(); // önce: sonraki iptallerin süreç öldürmesi de beklemeli olur
  for (const r of runs.values()) r.controller.abort();
  killTerminals();
  closeMcp();
  closeLsp();
  closeAcp();
}

// ---------- Ajan ----------

const chats = new Map<string, ChatState>();
/** Sohbet başına çalışan ajan: farklı sohbetler aynı anda çalışabilir. queue: çalışırken yazılan mesajlar tur aralarında eklenir. */
type Run = { controller: AbortController; queue?: Message[] };
const runs = new Map<string, Run>();
const pendingAsks = new Map<string, (d: PermissionDecision) => void>();

const chatLoads = new Map<string, Promise<void>>();
const checkpointFile = (chatId: string) => path.join(app.getPath('userData'), 'checkpoints', `${String(chatId).replace(/[^\w-]/g, '')}.json`);

/** Sohbet durumu; ilk kullanımda diskteki kontrol noktaları yüklenir (uygulama yeniden açılınca da kod geri alınabilsin). */
async function getChat(chatId: string, root: string): Promise<ChatState> {
  let chat = chats.get(chatId);
  if (!chat || chat.root !== root) {
    chat = newChat(root);
    chats.set(chatId, chat);
    chatLoads.set(chatId, loadCheckpoints(chat, checkpointFile(chatId)));
  }
  await chatLoads.get(chatId);
  return chat;
}

/** SessionStart'ı çalışmış sohbetler: SessionEnd hook'u sohbet temizlenince ya da uygulama kapanırken çalışır. */
const sessionHooks = new Map<string, { hooks: Hook[]; root: string }>();
function endSession(chatId: string, reason: string): Promise<unknown> {
  const s = sessionHooks.get(chatId);
  sessionHooks.delete(chatId);
  return s
    ? runHooks(
        s.hooks,
        'SessionEnd',
        { session_id: chatId, cwd: s.root, permission_mode: settings.permissionMode ?? 'default', reason },
        { root: s.root, signal: AbortSignal.timeout(10_000), names: [reason] },
      ).catch(() => {})
    : Promise.resolve();
}
ipcMain.on('agent-end', (_e, chatId: string, reason: string) => {
  chats.get(chatId)?.crons.splice(0);
  void endSession(chatId, reason);
});

const persistCheckpoints = (chatId: string, chat: ChatState) =>
  saveCheckpoints(chat, checkpointFile(chatId)).catch(err => console.error('Kontrol noktaları kaydedilemedi:', err));

function setMode(mode: PermissionMode) {
  settings.permissionMode = mode;
  saveSettings();
  mainWindow?.webContents.send('agent-event', null, { type: 'mode', mode } satisfies AgentEvent);
}

function startRun(chatId: string): Run {
  runs.get(chatId)?.controller.abort();
  const run: Run = { controller: new AbortController() };
  runs.set(chatId, run);
  taskbar();
  return run;
}

function endRun(chatId: string, run: Run) {
  if (runs.get(chatId) === run) runs.delete(chatId);
  taskbar();
  if (mainWindow && !mainWindow.isFocused()) mainWindow.flashFrame(true); // bitti: görev çubuğunda yanıp söner (odaklanınca durur)
}

/** Görev çubuğu: ajan çalışırken belirsiz ilerleme, onay beklerken sarı ve yanıp sönme; pencere başka yerdeyken de görünür. */
function taskbar() {
  if (!mainWindow) return;
  if (pendingAsks.size) mainWindow.setProgressBar(1, { mode: 'paused' });
  else if (runs.size) mainWindow.setProgressBar(2, { mode: 'indeterminate' });
  else mainWindow.setProgressBar(-1);
  if (pendingAsks.size && !mainWindow.isFocused()) mainWindow.flashFrame(true);
}

/** @ ile eklenen dosyaları, geçmiş sohbetleri ve editör bağlamını mesaja gömer; eklenen dosyalar "okunmuş" sayılır (düzenlenebilsinler). */
async function expandAttachments(msg: Message, chat: ChatState): Promise<Message> {
  if (msg.attached) return msg;
  const rel = (abs: string) => (isInside(chat.root, abs) ? toPosix(path.relative(chat.root, abs)) : abs);
  const parts: string[] = [];
  for (const f of msg.attachedFiles ?? []) {
    const abs = path.resolve(chat.root, f);
    try {
      const st = await fs.stat(abs);
      if (!st.isFile()) continue;
      const text = decode(await fs.readFile(abs)).text;
      chat.reads.set(abs, st.mtimeMs);
      parts.push(
        `<file path="${rel(abs)}">\n${text.length > 50_000 ? text.slice(0, 50_000) + '\n… [truncated; use read_file with offset for the rest]' : text}\n</file>`,
      );
    } catch {
      /* silinmiş dosya: atla */
    }
  }
  const out = parts.length ? [`The user attached these files:\n${parts.join('\n')}`] : [];
  // ponytail: sohbet başına sabit pay (bağlamın ~%20'si, en çok 12k karakter); daha uzunsa özet modeliyle özetlenebilir.
  const chatChars = Math.round(Math.min(12_000, (settings.contextLength || 32_768) * 0.7));
  const past: string[] = [];
  for (const c of msg.attachedChats ?? []) {
    try {
      const s = JSON.parse(await fs.readFile(sessionFile(c.id), 'utf-8'));
      past.push(
        `<past_chat title="${String(s.title ?? c.title).replace(/"/g, "'")}" updated="${s.updatedAt}">\n${pastChatText(s.messages ?? [], chatChars)}\n</past_chat>`,
      );
    } catch {
      /* silinmiş sohbet: atla */
    }
  }
  const resources = await mcpMentions(msg.content);
  if (resources.length) out.push(`The user referenced these MCP resources:\n${resources.join('\n')}`);
  if (past.length) out.push(`The user referenced these earlier chats for context (they are not part of this conversation):\n${past.join('\n')}`);
  const review = /^\/review(?:\s+([\s\S]*))?$/.exec(msg.content.trim());
  if (review) {
    const r = await reviewDiff(chat.root, review[1] ?? '');
    if ('error' in r) throw new Error(`/review: ${r.error}`);
    // ponytail: bağlamın ~%45'i (en çok 60k karakter); sığmayan dosyaları model kendisi okur.
    out.push(reviewText(r, Math.round(Math.min(60_000, (settings.contextLength || 32_768) * 0.45 * 3.5))));
  }
  const init = /^\/init(?:\s+([\s\S]*))?$/.exec(msg.content.trim());
  if (init) out.push(await initText(chat.root, init[1]?.trim() ?? ''));
  const spec = /^\/spec(?:\s+([\s\S]*))?$/.exec(msg.content.trim());
  if (spec) out.push(await specText(chat.root, spec[1] ?? ''));
  const ide = msg.ide;
  if (ide) {
    const file = rel(path.resolve(chat.root, ide.path));
    out.push(
      ide.text
        ? `The user selected lines ${ide.startLine}-${ide.endLine} of ${file} in the editor (may include unsaved changes):\n<selection>\n${ide.text}\n</selection>`
        : `The user has ${file} open in the editor. This may or may not be related to the current task.`,
    );
  }
  if (msg.notes?.length)
    out.push(`The user just added these notes to their memory files (they apply from now on):\n${msg.notes.map(n => `- ${n}`).join('\n')}`);
  const el = msg.element;
  if (el) {
    out.push(`The user picked this element in the browser panel (${el.url}):
selector: ${el.selector}
box: ${el.rect.width}×${el.rect.height} at (${el.rect.x}, ${el.rect.y})${el.text ? `\ntext: ${el.text}` : ''}
computed style: ${Object.entries(el.styles)
      .map(([k, v]) => `${k}: ${v}`)
      .join('; ')}
<html>
${el.html}
</html>
Find the source that renders it before changing it.`);
  }
  return out.length ? { ...msg, attached: out.join('\n\n') } : msg;
}

// ---------- Editör: Tab tamamlama ve Ctrl+K ----------

async function postJson(url: string, body: unknown, signal: AbortSignal, headers: Record<string, string> = {}): Promise<any> {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}`);
  return res.json();
}

/** Yerelde FIM (Ollama suffix, LM Studio/özel sunucuda ham şablon), bulutta sohbet modeliyle tamamlama. */
async function fillInMiddle(prefix: string, suffix: string, signal: AbortSignal): Promise<string> {
  const s = settings;
  const model = s.autocompleteModel || agentModel || s.apiModel;
  const sample = { temperature: 0.1, max: fimMultiline(prefix) ? 256 : 64 };
  if (s.apiProvider === 'ollama') {
    if (!model) return '';
    const j = await postJson(
      `${localBaseUrl()}/api/generate`,
      {
        model,
        prompt: prefix,
        suffix,
        stream: false,
        options: { ...(model === agentModel ? agentOllamaOptions : {}), temperature: sample.temperature, num_predict: sample.max, stop: FIM_STOP },
      },
      signal,
    );
    return j.response ?? '';
  }
  if (s.apiProvider === 'llamacpp') {
    // Yerel /infill: modelin kendi FIM belirteçleriyle kurulur, şablon tahmini gerekmez.
    const j = await postJson(
      `${localBaseUrl()}/infill`,
      { input_prefix: prefix, input_suffix: suffix, n_predict: sample.max, temperature: sample.temperature, stop: FIM_STOP },
      signal,
    );
    return j.content ?? '';
  }
  if (isLocalProvider() || s.apiProvider === 'custom_openai') {
    const base = isLocalProvider()
      ? localBaseUrl()
      : (s.apiBaseUrl || '')
          .trim()
          .replace(/\/+$/, '')
          .replace(/\/chat\/completions$/, '')
          .replace(/\/v1$/, '');
    const j = await postJson(
      `${base}/v1/completions`,
      {
        ...(model ? { model } : {}),
        prompt: fimPrompt(model, prefix, suffix),
        max_tokens: sample.max,
        temperature: sample.temperature,
        stop: FIM_STOP,
        stream: false,
      },
      signal,
      s.apiKey && !isLocalProvider() ? { Authorization: `Bearer ${s.apiKey}` } : {},
    );
    return j.choices?.[0]?.text ?? '';
  }
  const { llm } = await resolveLlm(() => {});
  const r = await llmChat(
    { ...llm, model: s.autocompleteModel || llm.model, temperature: sample.temperature, reasoningEffort: undefined },
    {
      system: COMPLETE_SYSTEM,
      messages: [{ role: 'user', content: `${prefix}<CURSOR>${suffix}` }],
      tools: [],
      signal,
      onDelta() {},
      maxTokens: sample.max,
    },
  );
  return stripFence(r.text);
}

let completing: AbortController | null = null;
ipcMain.handle('complete', async (_e, prefix: string, suffix: string) => {
  completing?.abort();
  if (settings.autocomplete === false) return { text: '' };
  const ctl = (completing = new AbortController());
  try {
    return { text: cleanCompletion(await fillInMiddle(prefix, suffix, ctl.signal), suffix, prefix) };
  } catch (err) {
    if (ctl.signal.aborted) return { text: '' };
    const msg = describeError(err);
    return {
      text: '',
      error: /does not support insert/i.test(msg)
        ? t("Tamamlama: bu model FIM (insert) desteklemiyor. Ayarlar → Editör'den bir kod modeli seç.")
        : `Tamamlama: ${msg}`,
    };
  } finally {
    if (completing === ctl) completing = null;
  }
});

let inlineEditing: AbortController | null = null;
ipcMain.handle('inline-edit', async (_e, req: InlineEditRequest) => {
  inlineEditing?.abort();
  const ctl = (inlineEditing = new AbortController());
  try {
    const { llm } = await resolveLlm(() => {});
    const r = await llmChat(llm, { system: EDIT_SYSTEM, messages: [{ role: 'user', content: editPrompt(req) }], tools: [], signal: ctl.signal, onDelta() {} });
    return { text: stripFence(r.text) };
  } catch (err) {
    return ctl.signal.aborted ? { text: null } : { error: describeError(err) };
  } finally {
    if (inlineEditing === ctl) inlineEditing = null;
  }
});
ipcMain.on('inline-edit-stop', () => inlineEditing?.abort());

/** Sonraki düzenleme tahmini: son düzenlemelere bakıp imleç çevresindeki bölgeyi yeniden yazar. */
let predicting: AbortController | null = null;
ipcMain.handle('predict-edit', async (_e, req: NextEditRequest) => {
  predicting?.abort();
  if (!settings.nextEdit) return { text: null };
  const ctl = (predicting = new AbortController());
  try {
    const { llm } = await resolveLlm(() => {});
    const r = await llmChat(
      { ...llm, temperature: 0.1, reasoningEffort: undefined },
      {
        system: NEXT_EDIT_SYSTEM,
        messages: [{ role: 'user', content: nextEditPrompt(req) }],
        tools: [],
        signal: ctl.signal,
        onDelta() {},
        maxTokens: 600,
      },
    );
    return { text: cleanNextEdit(r.text) };
  } catch (err) {
    return ctl.signal.aborted ? { text: null } : { text: null, error: describeError(err) };
  } finally {
    if (predicting === ctl) predicting = null;
  }
});

/** Git paneli: hazırlanan değişikliklerden (yoksa tümünden) commit mesajı. */
ipcMain.handle('git-commit-message', async (_e, root: string) => {
  const staged = (await git(root, ['diff', '--cached'])).out;
  const diff = staged.trim() ? staged : (await git(root, ['diff'])).out;
  const status = (await git(root, staged.trim() ? ['diff', '--cached', '--name-status'] : ['status', '--short'])).out;
  if (!status.trim()) return { error: t('Commit edilecek değişiklik yok.') };
  try {
    const { llm } = (await roleLlm('commit', () => {})) ?? (await resolveLlm(() => {}));
    const r = await llmChat(llm, {
      system: COMMIT_SYSTEM,
      messages: [{ role: 'user', content: commitPrompt(status, diff, (await git(root, ['log', '--format=%s', '-10'])).out) }],
      tools: [],
      signal: AbortSignal.timeout(180_000),
      onDelta() {},
    });
    return { text: stripFence(r.text).trim() };
  } catch (err) {
    return { error: describeError(err) };
  }
});

/** Menüler açılırken MCP sunucuları bağlanır; yavaş olan (ilk npx indirmesi) menüyü en çok 2 sn bekletir, sonraki açılışta gelir. */
const mcpWarm = (root: string | null) => Promise.race([mcpSync(root).catch(() => {}), new Promise(r => setTimeout(r, 2000))]);

ipcMain.handle('list-skills', async (_e, root: string | null) => {
  const [skills] = await Promise.all([loadSkills(root), mcpWarm(root)]);
  return [...skills.filter(s => s.user).map(({ name, description, hint }) => ({ name, description, hint })), ...mcpPrompts()];
});

ipcMain.handle('mcp-resources', async (_e, root: string | null) => {
  await mcpWarm(root);
  return mcpResources();
});
ipcMain.handle('mcp-complete', (_e, name: string, args: string[]) => mcpComplete(name, args).catch(() => []));

/** Reddedilen proje hook yapılandırmaları: bu oturumda tekrar sorulmaz. */
const hooksDenied = new Set<string>();

/**
 * .claude/settings*.json hook'ları ve izin kuralları. Kullanıcınınkiler hep geçerli; projenin hook'ları ve allow
 * kuralları (klonlanan depo komut çalıştırabilir / kendine izin verebilir) içerik başına bir kez onaylanır.
 */
async function approvedSettings(
  root: string,
  ask: (req: PermissionRequest) => Promise<PermissionDecision>,
  emit: (ev: AgentEvent) => void,
): Promise<{ hooks: Hook[]; rules: Rule[] }> {
  const { hooks, rules, projectKey, errors } = await loadHooks(root);
  if (errors.length) emit({ type: 'info', message: t('Claude ayarları okunamadı:\n{0}', errors.join('\n')) });
  if (!projectKey || settings.permissionMode === 'bypass' || (settings.hooksApproved ?? []).includes(projectKey)) return { hooks, rules };
  if (!hooksDenied.has(projectKey)) {
    const list = [
      ...hooks.filter(h => h.scope === 'project').map(h => `${h.event}${h.matcher ? ` [${h.matcher}]` : ''}: ${h.command}`),
      ...rules.filter(r => r.scope === 'project' && r.kind === 'allow').map(r => t('izin: {0}', r.text)),
    ];
    const d = await ask({
      id: crypto.randomUUID(),
      tool: 'hooks',
      title: t("Bu projenin hook'ları ve izin kuralları uygulansın mı? (.claude/settings.json)"),
      command: list.join('\n'),
    });
    if (d.allow) {
      settings.hooksApproved = [...(settings.hooksApproved ?? []), projectKey];
      saveSettings();
      return { hooks, rules };
    }
    hooksDenied.add(projectKey);
  }
  return { hooks: hooks.filter(h => h.scope === 'user'), rules: rules.filter(r => r.scope === 'user' || r.kind !== 'allow') };
}

/** Claude Code gibi: kişisel dosya (settings.local.json, CLAUDE.local.md) depoya girmesin; zaten yok sayılıyorsa dokunulmaz. */
async function excludeLocal(project: string, rel: string) {
  const r = await git(project, ['check-ignore', '-v', '-n', rel]); // "::" = eşleşen kalıp yok
  const exclude = r.out.startsWith('::') && (await git(project, ['rev-parse', '--path-format=absolute', '--git-path', 'info/exclude'])).out.trim();
  if (exclude) await fs.mkdir(path.dirname(exclude), { recursive: true }).then(() => fs.appendFile(exclude, `\n${rel}\n`));
}

/** "#" notu: seçilen hafıza dosyasının sonuna eklenir. */
ipcMain.handle('memory-note', async (_e, root: string | null, target: NoteTarget, text: string) => {
  if (!text.trim() || (target !== 'user' && !root)) return { error: t('Önce bir proje aç.') };
  try {
    const file = await noteFile(root ?? '', target);
    const created = !fsSync.existsSync(file);
    await appendNote(file, text);
    if (created && target === 'local' && root) await excludeLocal(root, 'CLAUDE.local.md');
    return { label: target === 'user' ? '~/.claude/CLAUDE.md' : toPosix(path.relative(root!, file)) };
  } catch (e) {
    return { error: describeError(e) };
  }
});

/** Seçili çıktı stili: Claude ayar dosyalarındaki "outputStyle" (Claude Code ile ortak); yoksa ya da "default" ise yok. */
async function styleOf(project: string | null) {
  const name = (await loadHooks(project)).outputStyle?.toLowerCase();
  return name && name !== 'default' ? (await loadOutputStyles(project)).find(s => s.name.toLowerCase() === name) : undefined;
}

/** /output-style: stiller ve seçili olan. */
ipcMain.handle('output-styles', async (_e, root: string | null) => ({
  current: (await styleOf(root))?.name ?? 'default',
  styles: [
    { name: 'default', description: t("Sagent'ın normal kodlama talimatları") },
    ...(await loadOutputStyles(root)).map(({ name, description, scope }) => ({ name, description, scope })),
  ],
}));

/** Seçim projenin yerel ayarına (settings.local.json), proje yoksa kullanıcı ayarına yazılır; yeni sohbet turunda geçerli. */
ipcMain.handle('output-style-set', async (_e, root: string | null, name: string) => {
  const style =
    name.toLowerCase() === 'default' ? { name: 'default' } : (await loadOutputStyles(root)).find(s => s.name.toLowerCase() === name.trim().toLowerCase());
  if (!style) return { error: t('Böyle bir çıktı stili yok: {0}', name) };
  try {
    const file = root ? claudeSettings('local', root) : claudeSettings('user', '');
    await editSettings(file, j => {
      j.outputStyle = style.name;
    });
    if (root) await excludeLocal(root, '.claude/settings.local.json');
    return { name: style.name };
  } catch (e) {
    return { error: describeError(e) };
  }
});

/** /agents: alt ajanlar (yerleşik, proje, kullanıcı, plugin). */
ipcMain.handle('subagents', async (_e, root: string | null) =>
  (await loadAgents(root)).map(({ name, description, tools, model, scope, file }) => ({ name, description, tools, model, scope, file })),
);

ipcMain.handle(
  'subagent-create',
  async (_e, root: string | null, scope: 'project' | 'user', def: { name: string; description: string; tools?: string; model?: string; prompt: string }) => {
    if (scope === 'project' && !root) return { error: t('Önce bir proje aç.') };
    try {
      return { file: await createAgent(path.join(scope === 'user' ? os.homedir() : root!, '.claude', 'agents'), def) };
    } catch (e) {
      return { error: describeError(e) };
    }
  },
);

/** Silinen alt ajan çöp kutusuna gider; yalnız listedeki proje/kullanıcı dosyaları. */
ipcMain.handle('subagent-delete', async (_e, root: string | null, file: string) => {
  const a = (await loadAgents(root)).find(x => x.file === file && x.scope !== 'plugin');
  if (!a) return { error: t('Alt ajan bulunamadı.') };
  try {
    await shell.trashItem(file);
    return {};
  } catch (e) {
    return { error: describeError(e) };
  }
});

/** /memory: hafıza dosyasının yolu (editörde açılır); yoksa boş oluşturulur. auto = otomatik hafızanın MEMORY.md'si. */
ipcMain.handle('memory-file', async (_e, root: string | null, target: NoteTarget | 'auto') => {
  if (target !== 'user' && !root) return { error: t('Önce bir proje aç.') };
  try {
    const file = target === 'auto' ? path.join(await memoryDir(root!), 'MEMORY.md') : await noteFile(root ?? '', target);
    const created = !fsSync.existsSync(file);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, '', { flag: 'a' });
    if (created && target === 'local' && root) await excludeLocal(root, 'CLAUDE.local.md');
    return { file };
  } catch (e) {
    return { error: describeError(e) };
  }
});

/**
 * Kullanıcının kendi eklediği/sildiği kural. Proje allow kuralları onay anahtarına girdiği için önceki içerik onaylıysa
 * (ya da onaylanacak bir şey yoksa) yeni anahtar da onaylı sayılır; onaylanmamış proje hook'ları böyle aklanmaz.
 */
async function editRule(project: string, scope: SettingsScope, kind: Rule['kind'], text: string, add: boolean) {
  const before = (await loadHooks(project)).projectKey;
  const trusted = !before || (settings.hooksApproved ?? []).includes(before);
  const file = claudeSettings(scope, project);
  const created = !fsSync.existsSync(file);
  await editPermission(file, kind, text, add);
  if (created && scope === 'local') await excludeLocal(project, '.claude/settings.local.json');
  const after = (await loadHooks(project)).projectKey;
  if (trusted && after && !(settings.hooksApproved ?? []).includes(after)) {
    settings.hooksApproved = [...(settings.hooksApproved ?? []), after];
    saveSettings();
  }
}

/** Ayarlar → İzin kuralları: üç dosyadaki kurallar (proje yoksa sadece kullanıcınınki). */
ipcMain.handle('permissions-get', async (_e, root: string | null) => {
  const scopes: SettingsScope[] = root ? ['local', 'project', 'user'] : ['user'];
  return Promise.all(
    scopes.map(async scope => {
      const file = claudeSettings(scope, root ?? '');
      const text = await fs.readFile(file, 'utf8').catch(() => '{}');
      try {
        const p = JSON.parse(text)?.permissions ?? {};
        const list = (k: Rule['kind']) => (Array.isArray(p[k]) ? p[k].filter((t: unknown) => typeof t === 'string') : []);
        return { scope, file, allow: list('allow'), ask: list('ask'), deny: list('deny') };
      } catch (err) {
        return { scope, file, allow: [], ask: [], deny: [], error: describeError(err) };
      }
    }),
  );
});

ipcMain.handle('permissions-edit', async (_e, root: string | null, scope: SettingsScope, kind: Rule['kind'], text: string, add: boolean) => {
  const rule = text.trim();
  if (add && !parseRules({ [kind]: [rule] }, 'user').length)
    return { error: t('Geçersiz kural: {0} (örn. Bash(npm run test:*), Read(./.env), WebFetch(domain:github.com))', rule) };
  if (scope !== 'user' && !root) return { error: t('Önce bir proje aç.') };
  try {
    await editRule(root ?? '', scope, kind, rule, add);
    return { ok: true };
  } catch (err) {
    return { error: describeError(err) };
  }
});

// ---------- Dış ajanlar (ACP) ----------

const registryFile = () => path.join(app.getPath('userData'), 'acp-registry.json');
let registry: Promise<{ reg: unknown; error?: string }> | null = null;
/** Kayıt defteri uygulama açılışında bir kez indirilir (Yenile ile tekrar); çevrimdışıyken son kopya kullanılır. */
function loadRegistry(force = false) {
  if (!registry || force)
    registry = (async () => {
      try {
        const r = await fetch(REGISTRY_URL, { signal: AbortSignal.timeout(15_000) });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const reg = await r.json();
        await fs.writeFile(registryFile(), JSON.stringify(reg)).catch(() => {});
        return { reg };
      } catch (err) {
        const reg = await fs.readFile(registryFile(), 'utf8').then(JSON.parse, () => null);
        return { reg, error: reg ? undefined : t('Ajan kayıt defteri alınamadı: {0}', describeError(err)) };
      }
    })();
  return registry;
}

async function acpAgents(force = false): Promise<{ agents: AcpAgent[]; error?: string }> {
  const { reg, error } = await loadRegistry(force);
  const custom = customAgents(settings.acpAgents);
  return { agents: [...custom.agents, ...registryAgents(reg, path.join(app.getPath('userData'), 'acp-agents'))], error: custom.error ?? error };
}

const findAgent = async (id: string) => {
  const a = (await acpAgents()).agents.find(x => x.id === id);
  if (!a) throw new Error(t('Ajan bulunamadı: {0}', id));
  return a;
};

/** Terminal girişi: komut kullanıcının kabuğunda (Sagent terminali) çalışacak tek satır olarak. */
function shellLine(cmd: string, args: string[], env: Record<string, string>): string {
  if (resolveShell(settings.shell) === 'powershell') {
    const q = (x: string) => `'${x.replace(/'/g, "''")}'`;
    return [...Object.entries(env).map(([k, v]) => `$env:${k}=${q(v)}; `), `& ${[cmd, ...args].map(q).join(' ')}`].join('');
  }
  const q = (x: string) => (/^[\w@%+=:,./-]+$/.test(x) ? x : `'${x.replace(/'/g, "'\\''")}'`);
  return [...Object.entries(env).map(([k, v]) => `${k}=${q(v)}`), ...[cmd, ...args].map(q)].join(' ');
}

ipcMain.handle('acp-agents', async (_e, force?: boolean) => {
  const { agents, error } = await acpAgents(force);
  return { agents: agents.map(a => ({ id: a.id, name: a.name, description: a.description, version: a.version })), error };
});

ipcMain.handle('acp-auth-methods', async (_e, id: string) => {
  try {
    const c = await acpConnect(await findAgent(id), () => {});
    return { methods: acpAuthMethods(c).map(m => ({ id: m.id, name: m.name, description: m.description, terminal: !!m.terminal })) };
  } catch (err) {
    return { error: describeError(err) };
  }
});

/** Ajan kendisi giriş yapar (tarayıcı açabilir) ya da terminal yöntemiyse terminalde çalışacak komut döner. */
ipcMain.handle('acp-authenticate', async (_e, id: string, methodId: string) => {
  try {
    const c = await acpConnect(await findAgent(id), () => {});
    const m = acpAuthMethods(c).find(x => x.id === methodId);
    if (!m) return { error: t('Giriş yöntemi yok: {0}', methodId) };
    if (m.terminal) return { command: shellLine(m.terminal.cmd, m.terminal.args, m.terminal.env) };
    await acpAuthenticate(c, methodId);
    return { ok: true };
  } catch (err) {
    return { error: describeError(err) };
  }
});

/** dirs: ek çalışma klasörleri (verilmezse ayarlardaki çok köklü çalışma alanı). */
/** Projenin çalışma alanına eklenmiş klasörler (Dosyalar sekmesi → +). */
/** Ajan komutlarının kum havuzu (yalnız Windows). Git Bash orada çalışmadığı için kabuk PowerShell olur. */
/** codebase_search: embedding modeli seçiliyse açık. Adres boşsa yerel sağlayıcının sunucusu, değilse Ollama'nın varsayılanı. */
const semanticConfig = () =>
  settings.embedModel?.trim()
    ? {
        url:
          settings.embedUrl?.trim() || (['local', 'ollama', 'llamacpp'].includes(settings.apiProvider || 'local') ? localBaseUrl() : 'http://127.0.0.1:11434'),
        model: settings.embedModel.trim(),
        dir: path.join(app.getPath('userData'), 'semantic'),
      }
    : undefined;
const sandboxOn = () => !!settings.sandbox && process.platform === 'win32';
const agentShell = () => (sandboxOn() ? 'powershell' : resolveShell(settings.shell));
const workspaceDirs = (project: string) => Object.entries(settings.workspaceFolders ?? {}).find(([k]) => path.relative(k, project) === '')?.[1] ?? [];

type RunArgs = { chatId: string; root: string; project?: string; messages: Message[]; userMessage: Message; goal?: Goal; dirs?: string[] };
/** Arayüzsüz çalıştırma (sagent -p): onay soruları yanıtlayan, izin modu ayara yazılmayan, tarayıcısız. */
type Headless = { ask: (req: PermissionRequest) => Promise<PermissionDecision>; mode: { get(): PermissionMode; set(m: PermissionMode): void } };

/** root: sohbetin çalıştığı klasör (worktree olabilir); project: açık proje (MCP ve hook onayı onun adına). */
ipcMain.handle('agent-run', (e, args: RunArgs) =>
  agentRun(args, ev => {
    if (!e.sender.isDestroyed()) e.sender.send('agent-event', args.chatId, ev);
  }),
);

async function agentRun({ chatId, root, project = root, messages, userMessage, goal, dirs }: RunArgs, emit: (ev: AgentEvent) => void, headless?: Headless) {
  const run = startRun(chatId);
  const { controller } = run;
  const queue: Message[] = (run.queue = []);
  const getMode = headless?.mode.get ?? (() => settings.permissionMode ?? 'default');
  const changeMode = headless?.mode.set ?? setMode;
  // signal: arka plan alt ajanında görevin sinyali (çalışma bitse de soru açık kalır).
  const ask =
    headless?.ask ??
    ((req: PermissionRequest, signal: AbortSignal = controller.signal) =>
      new Promise<PermissionDecision>(resolve => {
        if (signal.aborted) return resolve({ allow: false });
        pendingAsks.set(req.id, resolve);
        taskbar();
        signal.addEventListener(
          'abort',
          () => {
            if (!pendingAsks.delete(req.id)) return;
            taskbar();
            emit({ type: 'ask_cancel', id: req.id });
            resolve({ allow: false });
          },
          { once: true },
        );
        emit({ type: 'permission', request: req });
      }));
  const chat = await getChat(chatId, root);
  // ponytail: sistem istemindeki klasör satırı sohbet başında kurulur; sonradan eklenen klasörü izinler hemen, istem yeni sohbette görür
  chat.dirs = (dirs ?? workspaceDirs(project)).filter(d => fsSync.existsSync(d) && path.relative(d, root) !== '');
  chat.sandbox = sandboxOn();
  chat.project = path.relative(project, root) ? project : undefined;
  chat.headless = !!headless;
  wakers.set(chatId, message => emit({ type: 'wake', root, project, message }));
  try {
    if (settings.chatAgent) {
      // dış ajan (ACP): model ve hook'lar ajanın kendisinde; Sagent'ın MCP sunucuları ajana verilir
      const agent = (await acpAgents()).agents.find(a => a.id === settings.chatAgent);
      if (!agent) throw new Error(t('Ajan bulunamadı: {0} (Ayarlar → Ajanlar)', settings.chatAgent));
      if (goal) emit({ type: 'info', message: t('/goal yalnız Sagent ajanında çalışır; {0} hedefi denetlemez.', agent.name) });
      const result = await runAcp({
        agent,
        chatId,
        chat,
        transcript: messages,
        userMessage: await expandAttachments(userMessage, chat),
        history: ms =>
          ms.length ? `Earlier conversation in this chat, before you joined (for context):\n<past_chat>\n${pastChatText(ms, 12_000)}\n</past_chat>` : '',
        signal: controller.signal,
        emit,
        ask,
        getMode,
        setMode: changeMode,
        drain: () => queue.splice(0),
        shell: agentShell(),
        mcpServers: await activeMcpConfigs(project || null, mcpFile(), mcpApproved),
      });
      return { messages: result, queued: queue };
    }
    emit({ type: 'status', text: t('MCP sunucuları hazırlanıyor…') });
    const problems = (await mcpSync(project))
      .filter(st => st.state === 'pending' || st.state === 'failed' || st.state === 'needs-auth')
      .map(st =>
        st.state === 'pending'
          ? t('{0}: proje MCP sunucusu onay bekliyor (Ayarlar → MCP)', st.name)
          : st.state === 'needs-auth'
            ? t('{0}: MCP sunucusu giriş bekliyor (Ayarlar → MCP → Giriş yap)', st.name)
            : t('{0}: MCP sunucusu bağlanamadı ({1})', st.name, st.error?.split('\n')[0]),
      )
      .filter(p => !mcpReported.has(p));
    problems.forEach(p => mcpReported.add(p));
    if (problems.length) emit({ type: 'info', message: problems.join('\n') });
    const user = await expandAttachments(userMessage, chat); // @sunucu:uri anmaları bağlı MCP sunucularından okunur
    emit({ type: 'status', text: t('Model hazırlanıyor…') });
    const { llm, ctx } = await resolveLlm(text => emit({ type: 'status', text }));
    const { hooks, rules } = await approvedSettings(project, ask, emit);
    sessionHooks.set(chatId, { hooks, root });
    // Arka plan görevi ajan boştayken biterse sohbet bildirimle yeniden başlar (çalışırken tur arasında eklenir).
    chat.onTaskDone = () => {
      if (runs.has(chatId)) return;
      const notes = finishedNotes(chat, resultCapFor(ctx));
      if (notes.length) emit({ type: 'wake', root, project, message: { id: crypto.randomUUID(), role: 'user', content: notes.join('\n\n'), auto: 'task' } });
    };
    const result = await runAgent({
      chat,
      llm,
      ctx,
      shell: agentShell(),
      maxTurns: settings.maxAgentTurns || 50,
      timeoutSec: settings.commandTimeoutSec || 120,
      transcript: messages,
      userMessage: user,
      signal: controller.signal,
      emit,
      ask,
      getMode,
      setMode: changeMode,
      describeError,
      hooks,
      rules,
      allowRule: rule => editRule(project, 'local', 'allow', rule, true),
      sessionId: chatId,
      lsp: settings.lsp === false ? undefined : lspAccess([root, ...chat.dirs], (await lspConfig(project)).servers, (settings.lspWaitSec || 10) * 1000),
      drain: () => queue.splice(0),
      compact: settings.promptProfile === 'compact',
      roleLlm: (role, model) => roleLlm(role, text => emit({ type: 'status', text }), model),
      goal: goal && { ...goal, maxChecks: settings.goalMaxChecks || 10 },
      browser: headless ? undefined : browserAccess(!!settings.vision, [root, ...chat.dirs]),
      search: { provider: settings.searchProvider, url: settings.searchUrl, key: settings.searchKey },
      semantic: semanticConfig(),
      memoryDir: settings.autoMemory === false ? undefined : await memoryDir(root),
      repoMapTokens: settings.repoMapTokens ?? 1024,
      style: await styleOf(project),
    });
    return { messages: result, queued: queue }; // eklenemeden kalanlar (durdurma vb.) giriş kutusuna döner
  } catch (err) {
    if (!controller.signal.aborted) emit({ type: 'error', message: describeError(err) });
    return { messages: [...messages, userMessage], queued: queue };
  } finally {
    endRun(chatId, run);
    if (!controller.signal.aborted) chat.onTaskDone?.(); // son turdan sonra biten görev; durdurulduysa bir sonraki mesajla gider
    await persistCheckpoints(chatId, chat);
  }
}

ipcMain.on('agent-stop', (_e, chatId: string) => runs.get(chatId)?.controller.abort());
ipcMain.on('agent-stop-call', (_e, callId: string) => runningCalls.get(callId)?.abort());

/** Tasarım modu: tarayıcıda tıklanan öğe (Esc ya da iptal = null). */
ipcMain.handle('browser-pick', () => pickElement(!!settings.vision));
ipcMain.on('browser-pick-cancel', () => cancelPick());
/** Dosyayı tarayıcı panelinde canlı önizler (editördeki Önizle, URL çubuğuna yazılan yol). */
ipcMain.handle('browser-preview', (_e, file: string) => openPreview(file));

/** Çalışırken yazılan mesaj sıraya girer; false = bu sohbette çalışan ajan yok. */
ipcMain.handle('agent-queue', async (_e, chatId: string, root: string, msg: Message) => {
  const run = runs.get(chatId);
  if (!run?.queue) return false;
  const m = await expandAttachments(msg, await getChat(chatId, root));
  if (runs.get(chatId) !== run) return false;
  run.queue.push(m);
  return true;
});

/** Zamanlanmış istemler (/loop, cron_create): sohbeti son çalıştığı pencerede uyandırır; ajan çalışıyorsa renderer bitince başlatır. */
const wakers = new Map<string, (m: Message) => void>();
setInterval(() => {
  for (const [chatId, chat] of chats)
    for (const j of dueJobs(chat.crons, new Date())) wakers.get(chatId)?.({ id: crypto.randomUUID(), role: 'user', content: j.prompt, auto: 'schedule' });
}, 10_000);

/** /loop: istemi aralıkla yeniden çalıştırır; ilk çalıştırmayı renderer hemen yapar. */
ipcMain.handle('cron-loop', async (_e, chatId: string, root: string, spec: string, prompt: string) => {
  const iv = intervalCron(spec);
  if (!iv) return { error: t('Geçersiz aralık "{0}" (ör. 30s, 5m, 2h, 1d).', spec) };
  const job = addCron(await getChat(chatId, root), iv.cron, prompt, true);
  return typeof job === 'string' ? { error: job } : { id: job.id, every: iv.every };
});

/** /tasks: sohbetin arka plan komutları, alt ajanları ve zamanlanmış istemleri. */
ipcMain.handle('agent-tasks', async (_e, chatId: string, root: string) => listTasks(await getChat(chatId, root)));
ipcMain.handle('agent-task-stop', async (_e, chatId: string, root: string, id: string) => stopTask(await getChat(chatId, root), id));

ipcMain.on('agent-permission', (_e, id: string, decision: PermissionDecision) => {
  pendingAsks.get(id)?.(decision);
  pendingAsks.delete(id);
  taskbar();
});

ipcMain.handle('agent-rewind', async (_e, chatId: string, root: string, messageId: string) => {
  const chat = await getChat(chatId, root);
  const restored = await rewind(chat, messageId);
  await persistCheckpoints(chatId, chat);
  return { restored };
});

/** Zaman çizelgesi: kullanıcı mesajı başına ajanın değiştirdiği dosyalar. */
ipcMain.handle('agent-checkpoints', async (_e, chatId: string, root: string) => checkpointFiles(await getChat(chatId, root)));
ipcMain.handle('agent-turn-base', async (_e, chatId: string, root: string, paths: string[]) => turnBase(await getChat(chatId, root), paths));

ipcMain.handle('agent-compact', async (_e, chatId: string, root: string, messages: Message[], focus?: string) => {
  const run = startRun(chatId);
  const { signal } = run.controller;
  try {
    // PreCompact: onay sormadan, yalnız onaylı (ya da kullanıcı) hook'lar.
    const h = await loadHooks(root);
    const hooks =
      !h.projectKey || settings.permissionMode === 'bypass' || (settings.hooksApproved ?? []).includes(h.projectKey)
        ? h.hooks
        : h.hooks.filter(x => x.scope === 'user');
    const pre = await runHooks(
      hooks,
      'PreCompact',
      { session_id: chatId, cwd: root, permission_mode: settings.permissionMode ?? 'default', trigger: 'manual', custom_instructions: focus ?? '' },
      { root, signal, names: ['manual'] },
    );
    const { llm, ctx } = (await roleLlm('summary', () => {})) ?? (await resolveLlm(() => {}));
    return { notices: pre.notices, messages: await compactNow(messages, llm, ctx, (await getChat(chatId, root)).cpt, signal, focus) };
  } catch (err) {
    return { error: signal.aborted ? 'Durduruldu.' : describeError(err) };
  } finally {
    endRun(chatId, run);
  }
});

/** /btw yan soruları: sohbet başına bir tane, ana ajandan bağımsız (onu durdurmaz). */
const btws = new Map<string, AbortController>();

ipcMain.handle(
  'agent-btw',
  async (
    e,
    { chatId, root, project = root, messages, question }: { chatId: string; root: string; project?: string; messages: Message[]; question: string },
  ) => {
    btws.get(chatId)?.abort();
    const controller = new AbortController();
    btws.set(chatId, controller);
    const sender = e.sender;
    try {
      const { llm, ctx } = await resolveLlm(() => {});
      const text = await sideQuestion({
        chat: await getChat(chatId, root),
        llm,
        ctx,
        shell: agentShell(),
        timeoutSec: settings.commandTimeoutSec || 120,
        lsp: settings.lsp !== false,
        browser: settings.vision ? 'vision' : 'text',
        semantic: semanticConfig(),
        compact: settings.promptProfile === 'compact',
        rules: (await loadHooks(project)).rules, // araç listesini yalnız deny kuralları daraltır; onay gerekmez
        style: await styleOf(project),
        mode: settings.permissionMode ?? 'default',
        transcript: messages,
        question,
        signal: controller.signal,
        onText: text => {
          if (!sender.isDestroyed()) sender.send('agent-event', chatId, { type: 'btw', text } satisfies AgentEvent);
        },
      });
      return { text };
    } catch (err) {
      return controller.signal.aborted ? {} : { error: describeError(err) };
    } finally {
      if (btws.get(chatId) === controller) btws.delete(chatId);
    }
  },
);

ipcMain.on('agent-btw-stop', (_e, chatId: string) => btws.get(chatId)?.abort());

/** /context: bağlamın dökümü. Model yüklenmez: ctx son turdan (yoksa ayardan) gelir. */
ipcMain.handle(
  'agent-context',
  async (
    _e,
    {
      chatId,
      root,
      project = root,
      messages,
      usage,
    }: { chatId: string; root: string; project?: string; messages: Message[]; usage?: { contextTokens?: number; promptTokens?: number } | null },
  ) => {
    if (settings.chatAgent) return { error: t('Bu sohbeti dış ajan (ACP) yürütüyor; bağlamı onun içinde.') };
    try {
      const ctx = usage?.contextTokens || settings.contextLength || (settings.apiProvider === 'anthropic' ? 200_000 : 32_768);
      const text = await contextReport({
        chat: await getChat(chatId, root),
        shell: agentShell(),
        timeoutSec: settings.commandTimeoutSec || 120,
        lsp: settings.lsp !== false,
        browser: settings.vision ? 'vision' : 'text',
        semantic: semanticConfig(),
        compact: settings.promptProfile === 'compact',
        rules: (await loadHooks(project)).rules,
        style: await styleOf(project),
        mode: settings.permissionMode ?? 'default',
        transcript: messages,
        ctx,
        reserved: Math.min(settings.maxOutputTokens || 8192, Math.floor(ctx / 2)),
        memoryDir: settings.autoMemory === false ? undefined : await memoryDir(root),
        measured: usage?.promptTokens,
      });
      return {
        text:
          usage?.contextTokens || settings.contextLength ? text : t('{0}\n(Bağlam boyu tahmini: model henüz yüklenmedi ve ayarda bağlam boyu otomatik.)', text),
      };
    } catch (e) {
      return { error: describeError(e) };
    }
  },
);

/** /export: sohbet Markdown olarak; dosya adı verilmezse kaydetme penceresi. */
ipcMain.handle('chat-export', async (e, { root, messages, file }: { root: string | null; messages: Message[]; file?: string }) => {
  try {
    const stamp = new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-');
    let target = file ? path.resolve(root ?? app.getPath('documents'), file) : undefined;
    if (!target) {
      const win = BrowserWindow.fromWebContents(e.sender);
      const opts = { defaultPath: path.join(root ?? app.getPath('documents'), t('sohbet-{0}.md', stamp)), filters: [{ name: 'Markdown', extensions: ['md'] }] };
      const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
      if (r.canceled || !r.filePath) return {};
      target = r.filePath;
    }
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, chatMarkdown(messages));
    return { file: target };
  } catch (err) {
    return { error: describeError(err) };
  }
});

// ---------- MCP ----------

const mcpFile = () => path.join(app.getPath('userData'), 'mcp.json');
/** Aynı MCP uyarısını her mesajda tekrarlamamak için. */
const mcpReported = new Set<string>();
const mcpApproved = (key: string) => (settings.mcpApproved ?? []).includes(key);

function mcpSync(root: string | null): Promise<McpServerStatus[]> {
  return syncMcp(root || null, mcpFile(), mcpApproved);
}

ipcMain.handle('mcp-status', (_e, root: string | null) => mcpSync(root));

ipcMain.handle('mcp-get-config', () => fs.readFile(mcpFile(), 'utf-8').catch(() => ''));

ipcMain.handle('mcp-set-config', async (_e, text: string) => {
  try {
    if (text.trim()) {
      const servers = JSON.parse(text)?.mcpServers;
      if (servers !== undefined && (typeof servers !== 'object' || Array.isArray(servers))) throw new Error(t('"mcpServers" bir nesne olmalı'));
    }
    await fs.writeFile(mcpFile(), text, 'utf-8');
    mcpReported.clear();
    return { ok: true };
  } catch (err) {
    return { error: (err as Error).message };
  }
});

ipcMain.handle('mcp-approve', (_e, root: string, key: string) => {
  settings.mcpApproved = [...new Set([...(settings.mcpApproved ?? []), key])];
  saveSettings();
  return mcpSync(root);
});

ipcMain.handle('mcp-reconnect', (_e, root: string | null, name: string) => {
  closeMcp(name);
  mcpReported.clear();
  return mcpSync(root);
});

/** Süren OAuth girişi (tarayıcıda bekleniyor); İptal ile durdurulur. */
let mcpLogin: AbortController | undefined;

ipcMain.handle('mcp-login', async (_e, root: string | null, name: string) => {
  mcpLogin?.abort();
  const ac = (mcpLogin = new AbortController());
  let error: string | undefined;
  try {
    await loginMcp(name, url => shell.openExternal(url), ac.signal);
  } catch (err) {
    error = (err as Error).message;
  } finally {
    if (mcpLogin === ac) mcpLogin = undefined;
  }
  mcpReported.clear();
  return { servers: await mcpSync(root), error };
});

ipcMain.handle('mcp-login-cancel', () => mcpLogin?.abort());

ipcMain.handle('mcp-logout', async (_e, root: string | null, name: string) => {
  await logoutMcp(name);
  return mcpSync(root);
});

// MCP sunucusunun kullanıcıya sorusu (elicitation): renderer'da pencere açılır, yanıt burada şemaya göre doğrulanır.
type ElicitReply = ElicitResult;
const elicits = new Map<string, { req: ElicitPrompt; done(r: ElicitReply): void }>();
setMcpElicitHandler(
  (req, signal) =>
    new Promise(resolve => {
      if (signal.aborted || !mainWindow) return resolve({ action: 'cancel' });
      const id = crypto.randomUUID();
      const onAbort = () => done({ action: 'cancel' });
      const done = (r: ElicitReply) => {
        elicits.delete(id);
        signal.removeEventListener('abort', onAbort);
        toRenderer('mcp-elicit-done', id);
        resolve(r);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      elicits.set(id, { req, done });
      toRenderer('mcp-elicit', { id, ...req });
      if (Notification.isSupported() && !mainWindow.isFocused())
        new Notification({ title: t('{0} bir şey soruyor', req.server), body: req.message.slice(0, 200) }).show();
    }),
);

/** MCP sampling: sunucu, aracı çalışırken ana modelle üretir (yerel modelde ücretsiz). */
setMcpSamplingHandler(async (req, signal) => {
  const { llm } = await resolveLlm(() => {});
  const r = await llmChat(
    { ...llm, temperature: req.temperature ?? llm.temperature },
    {
      system: req.system ?? '',
      messages: req.messages,
      tools: [],
      signal,
      onDelta: () => {},
      maxTokens: Math.min(req.maxTokens, llm.maxTokens),
    },
  );
  return { text: r.text, model: llm.model, truncated: r.finish === 'length' };
});

/** Renderer yeniden yüklenirse açık sorular kaybolmasın. */
ipcMain.handle('mcp-elicit-pending', () => [...elicits].map(([id, q]) => ({ id, ...q.req })));

ipcMain.handle('mcp-elicit-reply', (_e, id: string, action: ElicitReply['action'], raw?: Record<string, unknown>) => {
  const q = elicits.get(id);
  if (!q) return {};
  if (action !== 'accept') q.done({ action });
  else if ('url' in q.req) {
    shell.openExternal(q.req.url); // http(s) olduğu mcp.ts'de denetlendi
    q.done({ action: 'accept' });
  } else {
    const r = elicitContent(q.req.fields, raw ?? {});
    if ('error' in r) return { error: r.error };
    q.done({ action: 'accept', content: r.content });
  }
  return {};
});

// ---------- Plugin'ler (Claude Code ile ortak depo: ~/.claude/plugins) ----------

ipcMain.handle('plugins-state', async (_e, root: string | null): Promise<PluginsState> => {
  const [markets, installed] = await Promise.all([listMarketplaces(), installedPlugins(root)]);
  const src = (s: any) => (typeof s !== 'object' || !s ? '' : s.source === 'github' ? s.repo : (s.url ?? s.path ?? ''));
  return {
    marketplaces: markets.map(m => ({
      name: m.name,
      source: String(src(m.source)),
      error: m.error,
      plugins: m.plugins.map(p => ({
        name: p.name,
        description: String(p.description ?? ''),
        category: typeof p.category === 'string' ? p.category : undefined,
        installed: installed.some(i => i.id === `${p.name}@${m.name}`),
      })),
    })),
    installed: await Promise.all(
      installed.map(async p => ({
        id: p.id,
        name: p.name,
        marketplace: p.marketplace,
        version: p.version,
        description: p.description,
        enabled: p.enabled,
        summary: await pluginSummary(p).catch(() => null),
      })),
    ),
  };
});

ipcMain.handle('plugin-op', async (_e, root: string | null, op: PluginOp, arg: string) => {
  try {
    if (op === 'add-marketplace') await addMarketplace(arg);
    else if (op === 'update-marketplace') await updateMarketplace(arg);
    else if (op === 'remove-marketplace') await removeMarketplace(arg);
    else if (op === 'install') await installPlugin(arg);
    else if (op === 'uninstall') await uninstallPlugin(arg);
    else if (op === 'enable' || op === 'disable') await setPluginEnabled(arg, op === 'enable');
    else throw new Error(t('Bilinmeyen işlem: {0}', op));
  } catch (err) {
    return { error: (err as Error).message };
  }
  if (!op.endsWith('marketplace')) {
    // plugin'in MCP/LSP sunucuları gelsin ya da kapansın
    pluginLsp = null;
    closeLsp();
    mcpReported.clear();
    mcpSync(root).catch(() => {});
  }
  return {};
});

// ---------- Bağlantı, ayarlar, modeller ----------

type ModelList = { data?: { id: string }[] };

ipcMain.handle('check-connection', async () => {
  try {
    const p = settings.apiProvider;
    if (p === 'openai' || p === 'gemini' || p === 'anthropic') {
      const name = { openai: 'OpenAI API', gemini: 'Gemini API', anthropic: 'Anthropic API' }[p];
      return { connected: !!settings.apiKey, model: settings.apiModel || name };
    }
    if (p === 'custom_openai') {
      let modelsUrl = (settings.apiBaseUrl || '').replace(/\/+$/, '');
      modelsUrl = modelsUrl.includes('/chat/completions')
        ? modelsUrl.replace('/chat/completions', '/models')
        : modelsUrl + (modelsUrl.endsWith('/v1') ? '/models' : '/v1/models');
      try {
        const r = await fetch(modelsUrl, { signal: AbortSignal.timeout(3000), headers: settings.apiKey ? { Authorization: `Bearer ${settings.apiKey}` } : {} });
        if (r.ok) return { connected: true, model: settings.apiModel || ((await r.json()) as ModelList).data?.[0]?.id || 'Custom API' };
      } catch {
        /* model listesi vermeyen sunucu */
      }
      return { connected: !!settings.apiBaseUrl, model: settings.apiModel || 'Custom API' };
    }
    const response = await fetch(`${localBaseUrl()}/v1/models`, { signal: AbortSignal.timeout(3000) });
    if (!response.ok) return { connected: false };
    const data = (await response.json()) as ModelList;
    const ids = data.data?.map(d => d.id) ?? [];
    let model = settings.apiModel;
    if (settings.apiProvider === 'ollama' && ids.length) {
      const match = findMatchingOllamaModel(ids, settings.apiModel) || ids[0];
      if (match) {
        model = match;
        if (settings.apiModel !== match) {
          settings.apiModel = match;
          saveSettings();
        }
      }
    }
    return { connected: true, model: model || ids[0] || 'Local Model' };
  } catch {
    return { connected: false };
  }
});

/** Alt çubuktaki "AI'ı başlat": Ollama'yı açar ve modeli belleğe yükler; ilk mesaj beklemesin. */
ipcMain.handle('start-ai', async () => {
  try {
    await resolveLlm(() => {});
    return {};
  } catch (e) {
    return { error: describeError(e) };
  }
});

/** "AI'ı durdur": Ollama'yı (tepsi uygulaması ve model süreçleri dahil) kapatır, bellek/VRAM boşalır. */
ipcMain.handle(
  'stop-ai',
  () =>
    new Promise<void>(done => {
      const p =
        process.platform === 'win32'
          ? spawn('taskkill', ['/F', '/T', '/IM', 'ollama app.exe', '/IM', 'ollama.exe'], { windowsHide: true })
          : spawn('pkill', ['-i', '-x', 'ollama']);
      p.on('close', () => done()).on('error', () => done());
    }),
);

ipcMain.handle('get-settings', () => settings);
ipcMain.on('set-lang', (_e, l: string) => setLang(l));

ipcMain.handle('set-setting', (_e, key: string, value: unknown) => {
  if (key in DEFAULT_SETTINGS) {
    const k = key as keyof SagentSettings;
    if ((k === 'contextLength' || k === 'gpuOffload') && settings[k] !== value) localModelDirty = true;
    if (k === 'localPort' || k === 'apiProvider') lmsClientInstance = null; // yeni adresle yeniden bağlan
    if ((k === 'lsp' || k === 'lspServers') && settings[k] !== value) closeLsp(); // yeni yapılandırmayla yeniden başlasın
    if (k === 'acpAgents' && settings[k] !== value) for (const a of customAgents(settings.acpAgents).agents) closeAcp(a.id); // tanımı değişen özel ajan yeniden başlasın
    (settings as unknown as Record<string, unknown>)[k] = value;
    saveSettings();
    if (k === 'theme') nativeTheme.themeSource = settings.theme ?? 'dark';
    if (k === 'theme' || k === 'zoom') applyLook();
  }
  return { success: true };
});

let pullAbort: AbortController | null = null;
ipcMain.handle('ollama-pull', async (_e, name: string) => {
  pullAbort?.abort();
  const ac = (pullAbort = new AbortController());
  const send = (p: { status: string; total?: number; completed?: number }) => mainWindow?.webContents.send('ollama-pull-progress', p);
  try {
    await ensureOllama(t => send({ status: t }));
    await ollama.pull(localBaseUrl(), name.trim(), send, ac.signal);
    return { ok: true };
  } catch (e) {
    return { error: ac.signal.aborted ? t('İndirme durduruldu (Ollama kaldığı yerden sürdürür).') : (e as Error).message };
  } finally {
    if (pullAbort === ac) pullAbort = null;
  }
});
ipcMain.on('ollama-pull-stop', () => pullAbort?.abort());

/** Model önerisi için bellek: NVIDIA ekran kartı varsa VRAM, yoksa sistem RAM'i (GB). */
ipcMain.handle('model-memory', async () => {
  const vram = await new Promise<number>(ok =>
    execFile('nvidia-smi', ['--query-gpu=memory.total', '--format=csv,noheader,nounits'], { windowsHide: true, timeout: 5000 }, (err, out) =>
      ok(
        err
          ? 0
          : Math.max(
              0,
              ...out
                .split('\n')
                .map(Number)
                .filter(n => n > 0),
            ) / 1024,
      ),
    ),
  );
  return { vram, ram: os.totalmem() / 1024 ** 3 };
});

ipcMain.handle('get-local-models', async () => {
  try {
    if (settings.apiProvider === 'ollama') {
      const names = await ollama.models(localBaseUrl()).catch(() => []);
      if (names.length) return names.map(id => ({ id }));
    }
    const res = await fetch(`${localBaseUrl()}/v1/models`, { signal: AbortSignal.timeout(3000) });
    if (res.ok) return ((await res.json()) as ModelList).data ?? [];
  } catch {
    /* sunucu kapalı */
  }
  return [];
});

/** Ayarlar ekranı için: modelin desteklediği en büyük context. */
ipcMain.handle('get-model-max-context', async (_e, modelKey: string) => {
  if (!modelKey) return 0;
  try {
    if (settings.apiProvider === 'ollama') return (await ollama.info(localBaseUrl(), modelKey)).maxCtx;
    if (!isLocalProvider()) return 0;
    const models = await getLmsClient().system.listDownloadedModels('llm');
    return models.find(m => m.modelKey === modelKey)?.maxContextLength || 0;
  } catch {
    return 0;
  }
});

ipcMain.handle('show-notification', (_e, title: string, body: string) => {
  if (settings.notificationsEnabled && Notification.isSupported()) new Notification({ title, body }).show();
});

// ---------- Dosyalar ----------

ipcMain.handle('select-folder', async () => {
  if (!mainWindow) return null;
  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory'] });
  return canceled ? null : filePaths[0];
});

ipcMain.handle('list-dir', async (_e, dir: string) => {
  try {
    const items = await fs.readdir(dir, { withFileTypes: true });
    return items.map(item => ({ name: item.name, isDirectory: item.isDirectory() }));
  } catch (error) {
    return { error: String(error) };
  }
});

ipcMain.handle('read-file', async (_e, file: string) => {
  try {
    const buf = await fs.readFile(file);
    if (isBinary(buf)) return { error: t('İkili dosya; editörde açılamaz.') };
    return { content: decode(buf).text };
  } catch (error) {
    return { error: String(error) };
  }
});

/** Dosyanın mevcut kodlaması (UTF-8 BOM / UTF-16) korunur. */
ipcMain.handle('write-file', async (_e, file: string, content: string) => {
  try {
    const enc = await fs.readFile(file).then(
      b => decode(b).enc,
      () => 'utf8' as const,
    );
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, encode(content, enc));
    return { success: true };
  } catch (error) {
    return { error: String(error) };
  }
});

registerIde(() => resolveShell(settings.shell));

// ---------- Dil sunucuları (LSP) ----------

const toRenderer = (channel: string, ...args: unknown[]) => {
  if (mainWindow && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send(channel, ...args);
};
setDiagnosticsListener((file, diags) => toRenderer('lsp-diagnostics', file, diags));
setApplyEditListener(edit => toRenderer('lsp-apply-edit', edit));
ipcMain.on('lsp-reset', () => closeLspDocs());
/** Etkin plugin'lerin LSP sunucuları; proje ya da plugin değişince yeniden okunur. */
let pluginLsp: { root: string | null; servers: Promise<Record<string, unknown>> } | null = null;
function lspConfig(root: string | null) {
  if (!pluginLsp || pluginLsp.root !== root) {
    const servers = enabledPlugins(root)
      .then(ps => Promise.all(ps.map(p => pluginLspServers(p).catch(() => ({})))))
      .then(
        l => Object.assign({}, ...l),
        () => ({}),
      );
    pluginLsp = { root, servers };
  }
  return pluginLsp.servers.then(extra => lspServers(settings.lspServers, extra));
}
// roots: editörün çalışma alanı klasörleri, ilki proje (plugin sunucuları ondan).
ipcMain.on('lsp-sync', (_e, roots: string[], file: string, text: string | null) => {
  if (roots[0] && settings.lsp !== false)
    lspConfig(roots[0])
      .then(c => lspSync(roots, file, text, c.servers))
      .catch(() => {});
});
ipcMain.handle('lsp-status', async () => lspStatus(await lspConfig(pluginLsp?.root ?? null)));
ipcMain.handle('lsp-request', async (_e, roots: string[], file: string, method: string, params: unknown, text: string | null) =>
  roots[0] && settings.lsp !== false ? lspRequest(roots, file, method, params, text, (await lspConfig(roots[0])).servers) : null,
);

// ---------- Oturumlar ----------

function getSessionsDir() {
  const dir = path.join(app.getPath('userData'), 'sessions');
  fsSync.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Oturum kimliği dosya adı olur; dizin dışına çıkamasın. */
const sessionFile = (id: string) => path.join(getSessionsDir(), `${String(id).replace(/[^\w-]/g, '')}.json`);

ipcMain.handle('get-sessions', async () => {
  try {
    const dir = getSessionsDir();
    const sessions = [];
    for (const file of await fs.readdir(dir)) {
      if (!file.endsWith('.json')) continue;
      try {
        const data = JSON.parse(await fs.readFile(path.join(dir, file), 'utf-8'));
        sessions.push({
          id: data.id,
          title: data.title,
          createdAt: data.createdAt,
          updatedAt: data.updatedAt,
          totalTokens: data.totalTokens ?? 0,
          project: data.project ?? data.worktree?.project,
        });
      } catch {
        /* bozuk dosya */
      }
    }
    return sessions.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  } catch (error) {
    console.error('get-sessions error:', error);
    return [];
  }
});

/** Sohbet geçmişinde arama: başlık ya da görünen mesaj metni (harf/aksan duyarsız). */
// ponytail: her aramada bütün oturum dosyaları okunur; yüzlerce büyük oturumda yavaşlarsa dizin tutulur.
ipcMain.handle('search-sessions', async (_e, query: string) => {
  const q = String(query ?? '').trim();
  if (!q) return [];
  const dir = getSessionsDir();
  const out = [];
  for (const file of await fs.readdir(dir)) {
    if (!file.endsWith('.json')) continue;
    try {
      const s = JSON.parse(await fs.readFile(path.join(dir, file), 'utf-8'));
      const { hits, count } = searchChat(s.messages ?? [], q, 3);
      if (count || fold(s.title ?? '').includes(fold(q))) out.push({ id: s.id, title: s.title, updatedAt: s.updatedAt, hits, count });
    } catch {
      /* bozuk dosya */
    }
  }
  return out.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
});

ipcMain.handle('get-session', async (_e, id: string) => {
  try {
    return JSON.parse(await fs.readFile(sessionFile(id), 'utf-8'));
  } catch {
    return null;
  }
});

ipcMain.handle('save-session', async (_e, session: { id?: string }) => {
  try {
    session.id ||= crypto.randomUUID();
    await fs.writeFile(sessionFile(session.id), JSON.stringify(session, null, 2), 'utf-8');
    return { success: true, id: session.id };
  } catch (error) {
    console.error('save-session error:', error);
    return { error: String(error) };
  }
});

ipcMain.handle('delete-session', async (_e, id: string) => {
  try {
    await fs.rm(sessionFile(id), { force: true });
    await fs.rm(checkpointFile(id), { force: true });
    chats.delete(id);
    chatLoads.delete(id);
    return { success: true };
  } catch (error) {
    return { error: String(error) };
  }
});
