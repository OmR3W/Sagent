/**
 * Stream Handler — Proper SSE parsing with \n\n event boundaries.
 * Fixes the stream buffer parsing bug where partial JSON was silently dropped.
 */
import type { StreamDelta } from '../types';

export interface SSEEvent {
  data: string;
}

/**
 * Parse SSE chunk buffer into complete events.
 * SSE events are separated by \n\n. Returns parsed events and remaining buffer.
 */
export function parseSSEBuffer(buffer: string): { events: SSEEvent[]; remaining: string } {
  const events: SSEEvent[] = [];
  const parts = buffer.split('\n\n');
  const remaining = parts.pop() || ''; // last part may be incomplete

  for (const part of parts) {
    const lines = part.split('\n');
    for (const line of lines) {
      if (line.startsWith('data: ') && line.trim() !== 'data: [DONE]') {
        events.push({ data: line.substring(6) });
      }
    }
  }

  return { events, remaining };
}

/** Extract delta content from an SSE data payload (OpenAI format) */
export function parseDelta(jsonStr: string): StreamDelta | null {
  try {
    const data = JSON.parse(jsonStr);
    return {
      content: data.choices?.[0]?.delta?.content || '',
      reasoning: data.choices?.[0]?.delta?.reasoning || data.choices?.[0]?.delta?.reasoning_content || '',
      finishReason: data.choices?.[0]?.finish_reason || null,
      toolCallDeltas: data.choices?.[0]?.delta?.tool_calls || undefined,
    };
  } catch {
    return null;
  }
}

export function extractThinkingTokens(content: string): { thinking: string; cleaned: string } {
  const thinkMatches = [...content.matchAll(/<think>([\s\S]*?)<\/think>/g)];
  if (thinkMatches.length > 0) {
    const combinedThinking = thinkMatches.map(m => m[1].trim()).join('\n\n---\n\n');
    const cleaned = content.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
    return { thinking: combinedThinking, cleaned };
  }
  return { thinking: '', cleaned: content };
}

/** Check if content indicates the stream hit token limit */
export function hitTokenLimit(content: string): boolean {
  return content.includes('[SİSTEM UYARISI]: Model maksimum Token sınırına ulaştığı için kesildi.');
}

/** Check if reasoning has tool calls that should be rescued */
export function hasToolsInReasoning(reasoning: string): boolean {
  return /<(execute|read_file|read_lines|list_dir|search_ext|web_search|delegate_task|replace|search|save_file|append_file|delete_file|rename_file|read_outline|map_project|update_memory|read_browser|lsp_check|build_rag|rag_search|spawn_command|send_input|restore_file|cargo_check)[\s>]/g.test(reasoning);
}
