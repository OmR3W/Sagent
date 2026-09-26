// Sağlayıcı adaptörleri: tek bir mesaj formatını (src/types.ts Message) OpenAI-uyumlu,
// Ollama (/api/chat) ve Anthropic akışlarına çevirir. Electron'a bağımlı değildir.
import type { Message, ToolCall } from '../../src/types.ts';

export interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface LlmConfig {
  kind: 'openai' | 'ollama' | 'anthropic';
  url: string;
  model: string;
  apiKey?: string;
  temperature?: number;
  maxTokens: number;
  /** OpenAI-uyumlu: usage için stream_options gönder (her sunucu tanımıyor). */
  streamUsage?: boolean;
  /** OpenAI'ın yeni modelleri max_tokens yerine bunu ister. */
  maxTokensField?: 'max_tokens' | 'max_completion_tokens';
  reasoningEffort?: string;
  /** Ollama: num_ctx, num_gpu vb. */
  options?: Record<string, unknown>;
  think?: boolean;
}

export interface LlmResult {
  text: string;
  reasoning: string;
  toolCalls: ToolCall[];
  promptTokens?: number;
  finish?: string;
}

export interface LlmDelta {
  text?: string;
  reasoning?: string;
  /** Araç argümanları akarken ilerleme (büyük write_file'larda arayüz donmuş görünmesin). */
  toolProgress?: { name: string; chars: number };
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
  let raw = '', sentText = 0, sentReason = 0;
  return {
    push(chunk: string) {
      raw += chunk;
      const { text, reasoning } = splitThink(raw);
      if (reasoning.length > sentReason) { onDelta({ reasoning: reasoning.slice(sentReason) }); sentReason = reasoning.length; }
      if (text.length > sentText) { onDelta({ text: text.slice(sentText) }); sentText = text.length; }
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
    } catch { return whole; }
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

async function post(url: string, headers: Record<string, string>, body: unknown, req: LlmRequest): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: req.signal,
    });
    if (res.ok && res.body) return res;
    const text = await res.text().catch(() => '');
    const retryable = res.status === 429 || res.status === 529 || res.status >= 500;
    if (!retryable || attempt >= 3) throw new Error(`HTTP ${res.status}: ${text.slice(0, 800) || res.statusText}`);
    const wait = Math.min(60, Number(res.headers.get('retry-after')) || 2 ** (attempt + 1));
    req.onDelta({ status: `Sunucu meşgul (${res.status}), ${wait} sn sonra tekrar denenecek…` });
    await new Promise((r, j) => {
      const t = setTimeout(r, wait * 1000);
      req.signal.addEventListener('abort', () => { clearTimeout(t); j(req.signal.reason); }, { once: true });
    });
  }
}

// ---------- OpenAI-uyumlu (LM Studio, OpenAI, Gemini, özel) ----------

export function toOpenAI(system: string, messages: Message[]): unknown[] {
  const out: unknown[] = [{ role: 'system', content: system }];
  for (const m of messages) {
    if (m.role === 'tool') {
      out.push({ role: 'tool', tool_call_id: m.toolCallId, content: m.content });
    } else if (m.role === 'assistant') {
      out.push({
        role: 'assistant',
        content: m.content || '',
        ...(m.toolCalls?.length ? {
          tool_calls: m.toolCalls.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })),
        } : {}),
      });
    } else {
      const imgs = imagesOf(m);
      out.push({
        role: 'user',
        content: imgs.length
          ? [{ type: 'text', text: textOf(m) }, ...imgs.map(url => ({ type: 'image_url', image_url: { url } }))]
          : textOf(m),
      });
    }
  }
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
  if (cfg.reasoningEffort) body.reasoning_effort = cfg.reasoningEffort;

  const res = await post(cfg.url, cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}, body, req);
  const think = thinkStream(req.onDelta);
  let reasoning = '', promptTokens: number | undefined, finish: string | undefined;
  const acc: { id: string; name: string; json: string }[] = [];

  for await (const data of sseData(res.body!)) {
    if (data === '[DONE]') break;
    let j: any;
    try { j = JSON.parse(data); } catch { continue; }
    if (j.error) throw new Error(j.error.message || JSON.stringify(j.error));
    if (j.usage?.prompt_tokens) promptTokens = j.usage.prompt_tokens;
    const ch = j.choices?.[0];
    if (!ch) continue;
    const d = ch.delta ?? {};
    const r = d.reasoning_content ?? d.reasoning;
    if (typeof r === 'string' && r) { reasoning += r; req.onDelta({ reasoning: r }); }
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
    finish,
  };
}

// ---------- Ollama (/api/chat, NDJSON) ----------

export function toOllama(system: string, messages: Message[]): unknown[] {
  const out: unknown[] = [{ role: 'system', content: system }];
  for (const m of messages) {
    if (m.role === 'tool') {
      out.push({ role: 'tool', content: m.content, tool_name: m.name });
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
  let reasoning = '', promptTokens: number | undefined, finish: string | undefined;
  const toolCalls: ToolCall[] = [];

  for await (const line of readLines(res.body!)) {
    if (!line.trim()) continue;
    const j = JSON.parse(line);
    if (j.error) throw new Error(j.error);
    const m = j.message ?? {};
    if (m.thinking) { reasoning += m.thinking; req.onDelta({ reasoning: m.thinking }); }
    if (m.content) think.push(m.content);
    for (const tc of m.tool_calls ?? []) {
      const a = tc.function?.arguments;
      toolCalls.push({ id: tc.id || newId(), name: tc.function?.name ?? '', args: typeof a === 'string' ? parseArgs(a) : (a ?? {}) });
    }
    if (j.done) { promptTokens = j.prompt_eval_count; finish = j.done_reason; }
  }

  const split = think.result();
  return { text: split.text, reasoning: reasoning + split.reasoning, toolCalls, promptTokens, finish };
}

async function ollamaGet(base: string, p: string, body?: unknown): Promise<any> {
  const res = await fetch(base + p, body === undefined
    ? { signal: AbortSignal.timeout(5000) }
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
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
      push('user', [{ type: 'tool_result', tool_use_id: m.toolCallId, content: m.content || '(boş)', ...(m.meta?.isError ? { is_error: true } : {}) }]);
    } else if (m.role === 'assistant') {
      const blocks: any[] = m.content ? [{ type: 'text', text: m.content }] : [];
      for (const c of m.toolCalls ?? []) blocks.push({ type: 'tool_use', id: c.id, name: c.name, input: c.args });
      push('assistant', blocks.length ? blocks : [{ type: 'text', text: '(boş)' }]);
    } else {
      const blocks: any[] = [];
      for (const url of imagesOf(m)) {
        const im = /^data:(image\/[\w+.-]+);base64,(.+)$/.exec(url);
        if (im) blocks.push({ type: 'image', source: { type: 'base64', media_type: im[1], data: im[2] } });
      }
      blocks.push({ type: 'text', text: textOf(m) || '(boş)' });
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
  let text = '', reasoning = '', promptTokens: number | undefined, finish: string | undefined;
  const blocks: Record<number, { id: string; name: string; json: string }> = {};

  for await (const data of sseData(res.body!)) {
    let j: any;
    try { j = JSON.parse(data); } catch { continue; }
    if (j.type === 'error') throw new Error(j.error?.message || JSON.stringify(j.error));
    if (j.type === 'message_start') {
      const u = j.message?.usage ?? {};
      promptTokens = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
    } else if (j.type === 'content_block_start' && j.content_block?.type === 'tool_use') {
      blocks[j.index] = { id: j.content_block.id, name: j.content_block.name, json: '' };
    } else if (j.type === 'content_block_delta') {
      const d = j.delta ?? {};
      if (d.type === 'text_delta') { text += d.text; req.onDelta({ text: d.text }); }
      else if (d.type === 'thinking_delta') { reasoning += d.thinking; req.onDelta({ reasoning: d.thinking }); }
      else if (d.type === 'input_json_delta' && blocks[j.index]) {
        blocks[j.index].json += d.partial_json;
        req.onDelta({ toolProgress: { name: blocks[j.index].name, chars: blocks[j.index].json.length } });
      }
    } else if (j.type === 'message_delta' && j.delta?.stop_reason) {
      finish = j.delta.stop_reason === 'max_tokens' ? 'length' : j.delta.stop_reason;
    }
  }

  return {
    text,
    reasoning,
    toolCalls: Object.values(blocks).map(b => ({ id: b.id, name: b.name, args: parseArgs(b.json) })),
    promptTokens,
    finish,
  };
}

// ---------- Giriş noktası ----------

export async function chat(cfg: LlmConfig, req: LlmRequest): Promise<LlmResult> {
  const r = cfg.kind === 'ollama' ? await ollamaChat(cfg, req)
    : cfg.kind === 'anthropic' ? await anthropicChat(cfg, req)
    : await openaiChat(cfg, req);
  if (!r.toolCalls.length && r.text.includes('<tool_call>')) {
    const { text, calls } = extractTextToolCalls(r.text);
    return { ...r, text, toolCalls: calls };
  }
  return r;
}
