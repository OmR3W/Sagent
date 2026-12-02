// Sağlayıcı adaptörleri: tek bir mesaj formatını (src/types.ts Message) OpenAI-uyumlu,
// Ollama (/api/chat) ve Anthropic akışlarına çevirir. Electron'a bağımlı değildir.
import { Agent } from 'undici';
import type { Message, SagentSettings, ToolCall } from '../../src/types.ts';
import { t } from '../i18n.ts';

export interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

const ROLE_KEY = { subagent: 'subagentModel', summary: 'summaryModel', commit: 'commitModel' } as const;
/** Claude Code ajan dosyalarındaki takma adlar; Anthropic dışında anlamsız, rol ayarı geçerli olur. */
const CLAUDE_ALIAS: Record<string, string> = { haiku: 'claude-haiku-4-5-20251001', sonnet: 'claude-sonnet-5', opus: 'claude-opus-5-5' };

/** Görev modeli: ajan dosyasının model: alanı > rol ayarı; undefined = ana model (inherit de öyle). */
export function roleModel(role: keyof typeof ROLE_KEY, fromAgent: string | undefined, s: Partial<SagentSettings>): string | undefined {
  const a = fromAgent?.trim();
  const m = a === 'inherit' ? undefined : a && !(a in CLAUDE_ALIAS) ? a : a && s.apiProvider === 'anthropic' ? CLAUDE_ALIAS[a] : s[ROLE_KEY[role]]?.trim();
  return m && m !== s.apiModel ? m : undefined;
}

export interface LlmConfig {
  kind: 'openai' | 'ollama' | 'anthropic';
  url: string;
  model: string;
  apiKey?: string;
  temperature?: number;
  maxTokens: number;
  /** OpenAI-uyumlu llama.cpp sunucusu: return_progress ile istem işleme ilerlemesi akar. */
  promptProgress?: boolean;
  /** OpenAI-uyumlu: usage için stream_options gönder (her sunucu tanımıyor). */
  streamUsage?: boolean;
  /** OpenAI'ın yeni modelleri max_tokens yerine bunu ister. */
  maxTokensField?: 'max_tokens' | 'max_completion_tokens';
  reasoningEffort?: string;
  /** llama.cpp: sohbet şablonuna değişkenler (ör. enable_thinking: false). */
  templateKwargs?: Record<string, unknown>;
  /** Ollama: num_ctx, num_gpu vb. */
  options?: Record<string, unknown>;
  think?: boolean;
  /** json: araçlar sisteme yazılır, çıktı şemayla kısıtlı tek JSON nesnesi olur (Ollama format / OpenAI-uyumlu response_format). */
  toolFormat?: 'native' | 'json';
  /** Araç sonucundan sonraki turlarda temperature (döngü seçer). */
  toolTemperature?: number;
  /** Yerel modeller: düşünme yalnız komut/tarayıcı sonucunu yorumlarken açık, diğer adımlarda kapalı (döngü seçer). */
  stepThinking?: boolean;
}

/** Düşünmeyi kapatır: Ollama'da think, llama.cpp'de şablonun enable_thinking değişkeni. */
export function withoutThinking(cfg: LlmConfig): LlmConfig {
  return cfg.kind === 'ollama' ? { ...cfg, think: false } : { ...cfg, templateKwargs: { ...cfg.templateKwargs, enable_thinking: false } };
}

export interface LlmResult {
  text: string;
  reasoning: string;
  toolCalls: ToolCall[];
  promptTokens?: number;
  /** Sunucunun önbellekten okuduğu prompt token'ı (yalnız bildiren sağlayıcılar: OpenAI, Anthropic). */
  cachedTokens?: number;
  /** Sunucunun bildirdiği üretilen token (düşünme dahil) ve üretim süresi (Ollama ölçer). */
  outputTokens?: number;
  genMs?: number;
  /** Sunucunun ölçtüğü istem işleme süresi (Ollama; promptTokens o sürede işlenen token). */
  prefillMs?: number;
  finish?: string;
}

export interface LlmDelta {
  text?: string;
  reasoning?: string;
  /** Araç argümanları akarken ilerleme (büyük write_file'larda arayüz donmuş görünmesin). */
  toolProgress?: { name: string; chars: number };
  /** İstem işleme ilerlemesi (önbellekten gelenler hariç): done / total token. */
  prefill?: { done: number; total: number };
  status?: string;
}

export interface LlmRequest {
  system: string;
  messages: Message[];
  tools: ToolDef[];
  signal: AbortSignal;
  onDelta: (d: LlmDelta) => void;
  /** Özet gibi yan çağrılar için çıktı sınırı. */
  maxTokens?: number;
  /** Çıktının uyması gereken JSON şeması (sunucu dilbilgisine çevirir). */
  format?: Record<string, unknown>;
}

const newId = () => `call_${Math.random().toString(36).slice(2, 11)}`;

/** Modelin göreceği metin: kullanıcı mesajına @ ile eklenen dosyalar ve eski oturumların 'system' kayıtları dahil. */
const textOf = (m: Message) => (m.attached ? `${m.content}\n\n${m.attached}` : m.content) || '';
const imagesOf = (m: Message) => m.images ?? (m.image ? [m.image] : []);

// ---------- Akış okuma ----------

async function* readLines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const dec = new TextDecoder();
  let buf = '';
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      yield buf.slice(0, i).replace(/\r$/, '');
      buf = buf.slice(i + 1);
    }
  }
  if (buf.trim()) yield buf;
}

async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  for await (const line of readLines(body)) {
    if (line.startsWith('data:')) yield line.slice(5).trim();
  }
}

/** İçerikteki <think>…</think> bloğunu reasoning'e ayırır. Bazı şablonlar açılış etiketini
 * prompt'a koyar, model sadece kapanışı yazar; o durumda kapanıştan öncesi düşüncedir. */
export function splitThink(raw: string): { text: string; reasoning: string } {
  const t = raw.trimStart();
  if (t.startsWith('<think>')) {
    const end = t.indexOf('</think>');
    return end < 0 ? { text: '', reasoning: t.slice(7) } : { reasoning: t.slice(7, end), text: t.slice(end + 8).trimStart() };
  }
  if ('<think>'.startsWith(t) && t) return { text: '', reasoning: '' }; // etiket henüz yarım geldi
  const end = raw.indexOf('</think>');
  if (end >= 0 && !raw.slice(0, end).includes('<think>')) return { reasoning: raw.slice(0, end), text: raw.slice(end + 8).trimStart() };
  return { text: raw, reasoning: '' };
}

/** Ham içeriği biriktirip <think> ayrımına göre sadece yeni kısımları yayar. */
function thinkStream(onDelta: (d: LlmDelta) => void) {
  let raw = '',
    sentText = 0,
    sentReason = 0;
  return {
    push(chunk: string) {
      raw += chunk;
      const { text, reasoning } = splitThink(raw);
      if (reasoning.length > sentReason) {
        onDelta({ reasoning: reasoning.slice(sentReason) });
        sentReason = reasoning.length;
      }
      if (text.length > sentText) {
        onDelta({ text: text.slice(sentText) });
        sentText = text.length;
      }
    },
    result: () => splitThink(raw),
  };
}

/** Sunucu araç çağrısını ayrıştıramayıp metne bıraktıysa (Hermes/Qwen formatı): <tool_call>{"name":…,"arguments":…}</tool_call> */
export function extractTextToolCalls(text: string): { text: string; calls: ToolCall[] } {
  const calls: ToolCall[] = [];
  const rest = text.replace(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g, (whole, body: string) => {
    try {
      const j = JSON.parse(body);
      if (typeof j?.name !== 'string') return whole;
      const args = typeof j.arguments === 'string' ? JSON.parse(j.arguments) : (j.arguments ?? j.parameters ?? {});
      calls.push({ id: newId(), name: j.name, args });
      return '';
    } catch {
      return whole;
    }
  });
  return { text: calls.length ? rest.trim() : text, calls };
}

function parseArgs(json: string): Record<string, any> {
  if (!json.trim()) return {};
  try {
    const v = JSON.parse(json);
    return v && typeof v === 'object' ? v : { __invalid: json };
  } catch {
    return { __invalid: json };
  }
}

// ---------- HTTP ----------

/** Node fetch'in (undici) 300 sn başlık/gövde sınırı yavaş yerel prefill'i ve Ollama'nın tek parça araç çağrısını
 *  "fetch failed" ile keser; süreyi biz yönetiyoruz (iptal + loop.ts'teki boşta bekçisi). */
const noTimeout = new Agent({ headersTimeout: 0, bodyTimeout: 0 });

async function post(url: string, headers: Record<string, string>, body: unknown, req: LlmRequest): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: req.signal,
      dispatcher: noTimeout as never, // undici ve Node'un undici-types'ı aynı arayüzün iki kopyası
    });
    if (res.ok && res.body) return res;
    const text = await res.text().catch(() => '');
    // llama.cpp model yüklenirken 503 "Loading model" döner: yükleme bitene kadar (Esc'e dek) bekle, deneme sayılmaz.
    if (res.status === 503 && /loading model/i.test(text)) {
      req.onDelta({ status: t('Model sunucuda yükleniyor, hazır olunca istek gönderilecek…') });
      attempt--;
      await sleep(2, req.signal);
      continue;
    }
    const retryable = res.status === 429 || res.status === 529 || res.status >= 500;
    if (!retryable || attempt >= 3) throw new Error(`HTTP ${res.status}: ${text.slice(0, 800) || res.statusText}`);
    const wait = Math.min(60, Number(res.headers.get('retry-after')) || 2 ** (attempt + 1));
    req.onDelta({ status: t('Sunucu meşgul ({0}), {1} sn sonra tekrar denenecek…', res.status, wait) });
    await sleep(wait, req.signal);
  }
}

const sleep = (sec: number, signal: AbortSignal) =>
  new Promise((r, j) => {
    const t = setTimeout(r, sec * 1000);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        j(signal.reason);
      },
      { once: true },
    );
  });

// ---------- OpenAI-uyumlu (LM Studio, OpenAI, Gemini, özel) ----------

const TOOL_IMAGES = '[Images from the tool results above]';

export function toOpenAI(system: string, messages: Message[]): unknown[] {
  const out: unknown[] = [{ role: 'system', content: system }];
  let shots: string[] = [];
  const flush = () => {
    if (shots.length)
      out.push({ role: 'user', content: [{ type: 'text', text: TOOL_IMAGES }, ...shots.map(url => ({ type: 'image_url', image_url: { url } }))] });
    shots = [];
  };
  for (const m of messages) {
    if (m.role !== 'tool') flush();
    if (m.role === 'tool') {
      out.push({ role: 'tool', tool_call_id: m.toolCallId, content: m.content });
      shots.push(...imagesOf(m));
    } else if (m.role === 'assistant') {
      out.push({
        role: 'assistant',
        content: m.content || '',
        ...(m.toolCalls?.length
          ? {
              tool_calls: m.toolCalls.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })),
            }
          : {}),
      });
    } else {
      const imgs = imagesOf(m);
      out.push({
        role: 'user',
        content: imgs.length ? [{ type: 'text', text: textOf(m) }, ...imgs.map(url => ({ type: 'image_url', image_url: { url } }))] : textOf(m),
      });
    }
  }
  flush();
  return out;
}

async function openaiChat(cfg: LlmConfig, req: LlmRequest): Promise<LlmResult> {
  const body: Record<string, unknown> = {
    model: cfg.model,
    messages: toOpenAI(req.system, req.messages),
    stream: true,
    [cfg.maxTokensField ?? 'max_tokens']: req.maxTokens ?? cfg.maxTokens,
  };
  if (cfg.temperature !== undefined) body.temperature = cfg.temperature;
  if (req.tools.length) body.tools = req.tools.map(t => ({ type: 'function', function: t }));
  if (cfg.streamUsage) body.stream_options = { include_usage: true };
  if (cfg.promptProgress) body.return_progress = true;
  if (cfg.reasoningEffort) body.reasoning_effort = cfg.reasoningEffort;
  if (cfg.templateKwargs) body.chat_template_kwargs = cfg.templateKwargs;
  if (req.format) body.response_format = { type: 'json_schema', json_schema: { name: 'action', schema: req.format } };

  const res = await post(cfg.url, cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}, body, req);
  const think = thinkStream(req.onDelta);
  let reasoning = '',
    promptTokens: number | undefined,
    cachedTokens: number | undefined,
    outputTokens: number | undefined,
    finish: string | undefined;
  const acc: { id: string; name: string; json: string }[] = [];

  for await (const data of sseData(res.body!)) {
    if (data === '[DONE]') break;
    let j: any;
    try {
      j = JSON.parse(data);
    } catch {
      continue;
    }
    if (j.error) throw new Error(j.error.message || JSON.stringify(j.error));
    const pp = j.prompt_progress; // llama.cpp: {total, cache, processed, time_ms}
    if (pp?.total > pp?.cache) req.onDelta({ prefill: { done: pp.processed - pp.cache, total: pp.total - pp.cache } });
    if (j.usage?.prompt_tokens) {
      promptTokens = j.usage.prompt_tokens;
      cachedTokens = j.usage.prompt_tokens_details?.cached_tokens;
      outputTokens = j.usage.completion_tokens;
    }
    const ch = j.choices?.[0];
    if (!ch) continue;
    const d = ch.delta ?? {};
    const r = d.reasoning_content ?? d.reasoning;
    if (typeof r === 'string' && r) {
      reasoning += r;
      req.onDelta({ reasoning: r });
    }
    if (typeof d.content === 'string' && d.content) think.push(d.content);
    for (const tc of d.tool_calls ?? []) {
      const slot = (acc[tc.index ?? acc.length] ??= { id: '', name: '', json: '' });
      if (tc.id) slot.id = tc.id;
      if (tc.function?.name) slot.name += tc.function.name;
      if (tc.function?.arguments) {
        slot.json += tc.function.arguments;
        req.onDelta({ toolProgress: { name: slot.name, chars: slot.json.length } });
      }
    }
    if (ch.finish_reason) finish = ch.finish_reason;
  }

  const split = think.result();
  return {
    text: split.text,
    reasoning: reasoning + split.reasoning,
    toolCalls: acc.filter(Boolean).map(a => ({ id: a.id || newId(), name: a.name, args: parseArgs(a.json) })),
    promptTokens,
    cachedTokens,
    outputTokens,
    finish,
  };
}

// ---------- Ollama (/api/chat, NDJSON) ----------

export function toOllama(system: string, messages: Message[]): unknown[] {
  const out: unknown[] = [{ role: 'system', content: system }];
  let shots: string[] = [];
  const flush = () => {
    if (shots.length) out.push({ role: 'user', content: TOOL_IMAGES, images: shots.map(u => u.replace(/^data:[^,]*,/, '')) });
    shots = [];
  };
  for (const m of messages) {
    if (m.role !== 'tool') flush();
    if (m.role === 'tool') {
      out.push({ role: 'tool', content: m.content, tool_name: m.name });
      shots.push(...imagesOf(m));
    } else if (m.role === 'assistant') {
      out.push({
        role: 'assistant',
        content: m.content || '',
        ...(m.toolCalls?.length ? { tool_calls: m.toolCalls.map(c => ({ function: { name: c.name, arguments: c.args } })) } : {}),
      });
    } else {
      const imgs = imagesOf(m).map(u => u.replace(/^data:[^,]*,/, ''));
      out.push({ role: 'user', content: textOf(m), ...(imgs.length ? { images: imgs } : {}) });
    }
  }
  flush();
  return out;
}

async function ollamaChat(cfg: LlmConfig, req: LlmRequest): Promise<LlmResult> {
  const body: Record<string, unknown> = {
    model: cfg.model,
    messages: toOllama(req.system, req.messages),
    stream: true,
    options: { temperature: cfg.temperature, num_predict: req.maxTokens ?? cfg.maxTokens, ...cfg.options },
  };
  if (req.tools.length) body.tools = req.tools.map(t => ({ type: 'function', function: t }));
  if (cfg.think !== undefined) body.think = cfg.think;

  const res = await post(cfg.url, {}, body, req);
  const think = thinkStream(req.onDelta);
  let reasoning = '',
    promptTokens: number | undefined,
    outputTokens: number | undefined,
    genMs: number | undefined,
    prefillMs: number | undefined,
    finish: string | undefined;
  const toolCalls: ToolCall[] = [];

  for await (const line of readLines(res.body!)) {
    if (!line.trim()) continue;
    const j = JSON.parse(line);
    if (j.error) throw new Error(j.error);
    const m = j.message ?? {};
    if (m.thinking) {
      reasoning += m.thinking;
      req.onDelta({ reasoning: m.thinking });
    }
    if (m.content) think.push(m.content);
    for (const tc of m.tool_calls ?? []) {
      const a = tc.function?.arguments;
      toolCalls.push({ id: tc.id || newId(), name: tc.function?.name ?? '', args: typeof a === 'string' ? parseArgs(a) : (a ?? {}) });
    }
    if (j.done) {
      promptTokens = j.prompt_eval_count;
      outputTokens = j.eval_count;
      genMs = j.eval_duration && j.eval_duration / 1e6;
      prefillMs = j.prompt_eval_duration && j.prompt_eval_duration / 1e6;
      finish = j.done_reason;
    }
  }

  const split = think.result();
  return { text: split.text, reasoning: reasoning + split.reasoning, toolCalls, promptTokens, outputTokens, genMs, prefillMs, finish };
}

async function ollamaGet(base: string, p: string, body?: unknown): Promise<any> {
  const res = await fetch(
    base + p,
    body === undefined
      ? { signal: AbortSignal.timeout(5000) }
      : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), dispatcher: noTimeout as never },
  ); // büyük model yüklemesi 300 sn'yi aşabilir
  if (!res.ok) throw new Error(`Ollama ${p}: HTTP ${res.status} ${await res.text().catch(() => '')}`);
  return res.json();
}

export const ollama = {
  models: async (base: string): Promise<string[]> => ((await ollamaGet(base, '/api/tags')).models ?? []).map((m: any) => m.name),
  loaded: async (base: string): Promise<{ name: string; context_length?: number }[]> => (await ollamaGet(base, '/api/ps')).models ?? [],
  /** Katman sayısı (GPU oranını num_gpu'ya çevirmek için) ve modelin desteklediği en büyük context. */
  info: async (base: string, model: string): Promise<{ blocks: number; maxCtx: number }> => {
    const info = (await ollamaGet(base, '/api/show', { model })).model_info ?? {};
    const pick = (suffix: string) => Number(Object.entries(info).find(([k]) => k.endsWith(suffix))?.[1]) || 0;
    return { blocks: pick('.block_count'), maxCtx: pick('.context_length') };
  },
  /** Boş prompt modeli sadece belleğe yükler. keep_alive 0 ise boşaltır. */
  load: (base: string, model: string, options: Record<string, unknown>, keepAlive?: number) =>
    ollamaGet(base, '/api/generate', { model, prompt: '', options, ...(keepAlive !== undefined ? { keep_alive: keepAlive } : {}) }),
  /** Modeli indirir; Ollama satır satır JSON ilerleme akıtır ({status, total, completed} ya da {error}). */
  pull: async (base: string, model: string, onProgress: (p: { status: string; total?: number; completed?: number }) => void, signal: AbortSignal) => {
    const res = await fetch(`${base}/api/pull`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model }),
      signal,
      dispatcher: noTimeout as never,
    });
    if (!res.ok || !res.body) throw new Error(`Ollama /api/pull: HTTP ${res.status} ${await res.text().catch(() => '')}`);
    let buf = '';
    for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
      buf += chunk;
      const lines = buf.split('\n');
      buf = lines.pop()!;
      for (const l of lines) {
        if (!l.trim()) continue;
        const p = JSON.parse(l);
        if (p.error) throw new Error(p.error);
        onProgress(p);
      }
    }
  },
};

// ---------- Anthropic ----------

export function toAnthropic(messages: Message[]): { role: string; content: any[] }[] {
  const out: { role: string; content: any[] }[] = [];
  const push = (role: string, blocks: any[]) => {
    if (!blocks.length) return;
    const last = out[out.length - 1];
    if (last?.role === role) last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };
  for (const m of messages) {
    if (m.role === 'tool') {
      const shots = imagesOf(m).flatMap(url => {
        const im = /^data:(image\/[\w+.-]+);base64,(.+)$/.exec(url);
        return im ? [{ type: 'image', source: { type: 'base64', media_type: im[1], data: im[2] } }] : [];
      });
      const content = shots.length ? [{ type: 'text', text: m.content || t('(boş)') }, ...shots] : m.content || t('(boş)');
      push('user', [{ type: 'tool_result', tool_use_id: m.toolCallId, content, ...(m.meta?.isError ? { is_error: true } : {}) }]);
    } else if (m.role === 'assistant') {
      const blocks: any[] = m.content ? [{ type: 'text', text: m.content }] : [];
      for (const c of m.toolCalls ?? []) blocks.push({ type: 'tool_use', id: c.id, name: c.name, input: c.args });
      push('assistant', blocks.length ? blocks : [{ type: 'text', text: t('(boş)') }]);
    } else {
      const blocks: any[] = [];
      for (const url of imagesOf(m)) {
        const im = /^data:(image\/[\w+.-]+);base64,(.+)$/.exec(url);
        if (im) blocks.push({ type: 'image', source: { type: 'base64', media_type: im[1], data: im[2] } });
      }
      blocks.push({ type: 'text', text: textOf(m) || t('(boş)') });
      push('user', blocks);
    }
  }
  return out;
}

async function anthropicChat(cfg: LlmConfig, req: LlmRequest): Promise<LlmResult> {
  const messages = toAnthropic(req.messages);
  // Önbellek: sistem + son mesaj. Ajan döngüsünde her tur öncekinin üzerine eklendiği için ucuzlar.
  const lastBlocks = messages[messages.length - 1]?.content;
  if (lastBlocks?.length) lastBlocks[lastBlocks.length - 1] = { ...lastBlocks[lastBlocks.length - 1], cache_control: { type: 'ephemeral' } };

  const body: Record<string, unknown> = {
    model: cfg.model,
    max_tokens: req.maxTokens ?? cfg.maxTokens,
    system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
    messages,
    stream: true,
  };
  if (cfg.temperature !== undefined) body.temperature = cfg.temperature;
  if (req.tools.length) body.tools = req.tools.map(t => ({ name: t.name, description: t.description, input_schema: t.parameters }));

  const res = await post(cfg.url, { 'x-api-key': cfg.apiKey ?? '', 'anthropic-version': '2023-06-01' }, body, req);
  let text = '',
    reasoning = '',
    promptTokens: number | undefined,
    cachedTokens: number | undefined,
    outputTokens: number | undefined,
    finish: string | undefined;
  const blocks: Record<number, { id: string; name: string; json: string }> = {};

  for await (const data of sseData(res.body!)) {
    let j: any;
    try {
      j = JSON.parse(data);
    } catch {
      continue;
    }
    if (j.type === 'error') throw new Error(j.error?.message || JSON.stringify(j.error));
    if (j.type === 'message_start') {
      const u = j.message?.usage ?? {};
      promptTokens = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
      cachedTokens = u.cache_read_input_tokens;
    } else if (j.type === 'content_block_start' && j.content_block?.type === 'tool_use') {
      blocks[j.index] = { id: j.content_block.id, name: j.content_block.name, json: '' };
    } else if (j.type === 'content_block_delta') {
      const d = j.delta ?? {};
      if (d.type === 'text_delta') {
        text += d.text;
        req.onDelta({ text: d.text });
      } else if (d.type === 'thinking_delta') {
        reasoning += d.thinking;
        req.onDelta({ reasoning: d.thinking });
      } else if (d.type === 'input_json_delta' && blocks[j.index]) {
        blocks[j.index].json += d.partial_json;
        req.onDelta({ toolProgress: { name: blocks[j.index].name, chars: blocks[j.index].json.length } });
      }
    } else if (j.type === 'message_delta') {
      if (j.usage?.output_tokens) outputTokens = j.usage.output_tokens;
      if (j.delta?.stop_reason) finish = j.delta.stop_reason === 'max_tokens' ? 'length' : j.delta.stop_reason;
    }
  }

  return {
    text,
    reasoning,
    toolCalls: Object.values(blocks).map(b => ({ id: b.id, name: b.name, args: parseArgs(b.json) })),
    promptTokens,
    cachedTokens,
    outputTokens,
    finish,
  };
}

// ---------- Katı JSON araç çağrısı ----------
// Model her turda bir JSON nesnesi yazar: {"say": "kısa not", "araç_adı": {argümanlar}} ya da {"final_answer": "metin"}.
// Karar ilk anahtarda verilir: "say" ile başlayan yanıt dilbilgisi gereği bir araç çağrısıyla biter. Modeller native
// moddaki gibi önce ne yapacağını söylemek ister; "say" olmadan bunu yanıt anahtarıyla yapıp turu erken bitiriyorlardı (ölçüldü).
// Şema sunucuya gider; llama.cpp tabanlı sunucular onu dilbilgisine çevirir, böylece bozuk JSON, uydurma araç adı ve
// eksik zorunlu parametre üretilemez. Sunucu şemayı yok sayarsa sistem talimatı aynı biçimi ister.

export function actionSchema(tools: ToolDef[]): Record<string, unknown> {
  const obj = (properties: Record<string, unknown>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
  return {
    type: 'object',
    anyOf: [
      ...tools.map(t => obj({ say: { type: 'string' }, [t.name]: { additionalProperties: false, ...t.parameters } })),
      obj({ final_answer: { type: 'string' } }),
    ],
  };
}

const jsonToolPrompt = (tools: ToolDef[]) => `# Tools
${tools.map(t => `## ${t.name}\n${t.description}\nargs schema: ${JSON.stringify(t.parameters)}`).join('\n\n')}

# Output format
Every reply is exactly one JSON object, and nothing else:
- call a tool: {"say": "<one short sentence telling the user what you are doing>", "<tool name>": {<arguments>}}
- answer the user (when you are done, or to ask a question): {"final_answer": "<markdown>"}
Call one tool at a time; its result comes in the next message.
"final_answer" ends your turn and nothing runs after it; while work remains, call a tool.`;

/** Geçmiş aynı biçimde: araç çağrıları JSON, sonuçlar kullanıcı mesajı; ardışık aynı rollü mesajlar birleşir (rol sırası katı şablonlar için).
 * say geçmişe yazılmaz: çıktı `{"say": "` ile başlamaya zorlanınca model önceki mesajını birebir kopyalayıp döngüye giriyordu (Ollama qwen, 2/2). */
function jsonHistory(messages: Message[]): Message[] {
  const out: Message[] = [];
  for (const m of messages) {
    const next: Message =
      m.role === 'assistant'
        ? {
            role: 'assistant',
            content: m.toolCalls?.length
              ? m.toolCalls.map(c => (c.args.__invalid !== undefined ? String(c.args.__invalid) : JSON.stringify({ [c.name]: c.args }))).join('\n')
              : JSON.stringify({ final_answer: m.content }),
          }
        : { role: 'user', content: m.role === 'tool' ? `[${m.name} result]\n${m.content}` : textOf(m), images: imagesOf(m) };
    const last = out.at(-1);
    if (last?.role === next.role) {
      last.content += `\n\n${next.content}`;
      last.images = [...(last.images ?? []), ...(next.images ?? [])];
    } else out.push(next);
  }
  return out;
}

const ESC: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' };

/** Kapanmamış olabilecek JSON dizesinin çözülmüş hali; yarım kaçış dizisi bir sonraki parçaya kalır. */
export function partialString(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '"') break;
    if (s[i] !== '\\') {
      out += s[i];
      continue;
    }
    const n = s[i + 1];
    if (n === undefined || (n === 'u' && i + 6 > s.length)) break;
    if (n === 'u') {
      out += String.fromCharCode(parseInt(s.slice(i + 2, i + 6), 16));
      i += 5;
    } else {
      out += ESC[n] ?? n;
      i++;
    }
  }
  return out;
}

const FENCE = /^\s*(?:```(?:json)?\s*)?/;
const TEXT_START = /^\{\s*"(?:final_answer|say)"\s*:\s*"/;
// say'den sonra ya da (alan sırası serbest sunucularda) doğrudan gelen araç anahtarı
const TOOL_START = /^\{\s*(?:"say"\s*:\s*"(?:[^"\\]|\\.)*"\s*,\s*)?"([^"]+)"\s*:\s*\{/;

/** Akan JSON'dan arayüze: yanıt/say metni çözülerek akar, araç çağrısı ilerleme olarak görünür. */
function actionStream(onDelta: (d: LlmDelta) => void) {
  let raw = '',
    sent = 0;
  return {
    push(chunk: string) {
      raw += chunk;
      const body = raw.replace(FENCE, '');
      const t = TEXT_START.exec(body);
      const text = t ? partialString(body.slice(t[0].length)) : '';
      if (text.length > sent) {
        onDelta({ text: text.slice(sent) });
        sent = text.length;
      }
      const tool = TOOL_START.exec(body);
      if (tool) onDelta({ toolProgress: { name: tool[1], chars: body.length } });
    },
    /** Akışta görünmemiş metin (ör. araç anahtarından sonra gelen say) sonda gönderilir. */
    flush(text: string) {
      if (text.length > sent) onDelta({ text: text.slice(sent) });
    },
  };
}

/** Modelin JSON çıktısı → metin ya da tek araç çağrısı. Şema uygulanmamışsa {"name","arguments"} gibi
 * bildik biçimler, JSON'dan önce yazılmış düz yazı ve düz metin de kabul edilir. */
export function parseAction(raw: string): { text: string; toolCalls: ToolCall[] } {
  const body = raw
    .replace(FENCE, '')
    .replace(/\s*```\s*$/, '')
    .trim();
  let j: any,
    lead = '';
  try {
    j = JSON.parse(body);
  } catch {
    const a = body.indexOf('{');
    try {
      const k = a > 0 ? JSON.parse(body.slice(a, body.lastIndexOf('}') + 1)) : undefined;
      // yalnız biçimin kendi anahtarları: düz yanıttaki bir JSON örneği araç çağrısı sanılmasın
      if (k && ('say' in k || 'final_answer' in k)) {
        j = k;
        lead = body
          .slice(0, a)
          .replace(/```(?:json)?\s*$/, '')
          .trim();
      }
    } catch {
      /* aşağıda */
    }
  }
  const withLead = (s: string) => [lead, s].filter(Boolean).join('\n\n');
  if (j && typeof j === 'object' && !Array.isArray(j)) {
    const say = typeof j.say === 'string' ? j.say : '';
    const keys = Object.keys(j).filter(k => k !== 'say');
    const name: unknown = keys.length === 1 ? keys[0] : (j.tool ?? j.name);
    const args: unknown = keys.length === 1 ? j[keys[0]] : name === 'final_answer' ? j.text : (j.args ?? j.arguments ?? j.parameters ?? {});
    if (name === 'final_answer') return { text: withLead(typeof args === 'string' ? args : ''), toolCalls: [] };
    if (typeof name === 'string') {
      return {
        text: withLead(say),
        toolCalls: [
          { id: newId(), name, args: args && typeof args === 'object' && !Array.isArray(args) ? (args as Record<string, any>) : { __invalid: body } },
        ],
      };
    }
  }
  // çıktı sınırında kesilmiş yanıt ya da araç çağrısı
  const t = TEXT_START.exec(body);
  const text = t ? partialString(body.slice(t[0].length)) : '';
  const tool = TOOL_START.exec(body);
  if (tool) return { text, toolCalls: [{ id: newId(), name: tool[1], args: { __invalid: body } }] };
  return { text: t ? text : raw.trim(), toolCalls: [] };
}

async function jsonToolChat(cfg: LlmConfig, req: LlmRequest): Promise<LlmResult> {
  const stream = actionStream(req.onDelta);
  // LM Studio'da düşünme açıkken şema zorlaması tutarsız (boş çıktı / şemasız yanıt); ölçüldü, kapatılır.
  if (cfg.reasoningEffort) cfg = { ...cfg, reasoningEffort: 'none' };
  const r = await (cfg.kind === 'ollama' ? ollamaChat : openaiChat)(cfg, {
    ...req,
    system: `${req.system}\n\n${jsonToolPrompt(req.tools)}`,
    messages: jsonHistory(req.messages),
    tools: [],
    // Ollama 0.33'ün şema dönüştürücüsü dize argümanlarını bozuyor (kaçışlı tırnak, tekrar); şemasız talimat daha
    // temiz çıktı verdi (qwen 27b: şemalı 1/3, şemasız 2/3, kalan hata aşağıdaki ayrıştırıcıyla kurtarılıyor).
    format: cfg.kind === 'ollama' ? undefined : actionSchema(req.tools),
    onDelta: d => (d.text ? stream.push(d.text) : req.onDelta(d)),
  });
  const action = parseAction(r.text);
  stream.flush(action.text);
  return { ...r, ...action };
}

// ---------- Giriş noktası ----------

export async function chat(cfg: LlmConfig, req: LlmRequest): Promise<LlmResult> {
  const r =
    cfg.toolFormat === 'json' && req.tools.length && cfg.kind !== 'anthropic'
      ? await jsonToolChat(cfg, req)
      : cfg.kind === 'ollama'
        ? await ollamaChat(cfg, req)
        : cfg.kind === 'anthropic'
          ? await anthropicChat(cfg, req)
          : await openaiChat(cfg, req);
  if (!r.toolCalls.length && r.text.includes('<tool_call>')) {
    const { text, calls } = extractTextToolCalls(r.text);
    return { ...r, text, toolCalls: calls };
  }
  return r;
}
