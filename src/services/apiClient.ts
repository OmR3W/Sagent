/**
 * API Client — Provider-based URL/header/body builder.
 * Supports: local (LM Studio), ollama, openai, gemini, anthropic, custom_openai.
 */
import type { SagentSettings } from '../types';

interface APIConfig {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

export function buildStreamRequest(settings: SagentSettings, messages: unknown[], model: string): APIConfig {
  const port = settings.localPort || 1234;
  const temp = settings.temperature ?? 0.3;

  const base: APIConfig = {
    url: `http://127.0.0.1:${port}/v1/chat/completions`,
    headers: { 'Content-Type': 'application/json' },
    body: {
      model: model || 'local-model',
      messages,
      temperature: temp,
      stream: true,
      max_tokens: 8192,
    },
  };

  switch (settings.apiProvider) {
    case 'openai':
      base.url = 'https://api.openai.com/v1/chat/completions';
      base.headers['Authorization'] = `Bearer ${settings.apiKey}`;
      base.body.model = model || settings.apiModel || 'gpt-4o';
      break;

    case 'gemini':
      base.url = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
      base.headers['Authorization'] = `Bearer ${settings.apiKey}`;
      base.body.model = model || settings.apiModel || 'gemini-2.5-flash';
      break;

    case 'anthropic': {
      base.url = 'https://api.anthropic.com/v1/messages';
      base.headers['x-api-key'] = settings.apiKey;
      base.headers['anthropic-version'] = '2023-06-01';
      base.headers['anthropic-beta'] = 'prompt-caching-2024-07-31';

      let systemPrompt = '';
      const anthropicMessages = (messages as { role: string; content: string }[]).filter(m => {
        if (m.role === 'system') { systemPrompt = m.content; return false; }
        return true;
      });

      base.body = {
        model: model || settings.apiModel || 'claude-sonnet-4-20250514',
        messages: anthropicMessages,
        ...(systemPrompt ? {
          system: [{
            type: 'text',
            text: systemPrompt,
            cache_control: { type: 'ephemeral' },
          }],
        } : {}),
        max_tokens: 8192,
        stream: true,
      };
      break;
    }

    case 'custom_openai':
      base.url = settings.apiBaseUrl || 'https://api.groq.com/openai/v1/chat/completions';
      base.headers['Authorization'] = `Bearer ${settings.apiKey}`;
      base.body.model = model || settings.apiModel || 'llama-3.3-70b-versatile';
      break;

    case 'ollama':
      base.url = `http://127.0.0.1:${settings.localPort || 11434}/v1/chat/completions`;
      base.body.model = model || settings.apiModel || 'llama3';
      break;

    default: // 'local'
      base.body.model = model || 'local-model';
      break;
  }

  return base;
}

export function buildSubAgentRequest(
  settings: SagentSettings,
  role: string,
  task: string,
  contextData: string,
  requestedModel: string,
): APIConfig {
  const rolePrompts: Record<string, string> = {
    architect: 'Sen bir yazılım mimarısın. Sadece plan ve spesifikasyon üret, kod yazma.',
    coder: 'Sen uzman bir yazılım geliştiricisisin. İstenilen görevleri eksiksiz yap.',
    tester: 'Sen bir kod denetçisisin. Verilen kodu ELEŞTİREL incele.',
  };
  const sysPrompt = rolePrompts[role] || 'Sen yardımcı bir yazılım ajanısın.';
  const subMessages = [
    { role: 'system', content: sysPrompt },
    { role: 'user', content: `${task}\n\n---BAĞLAM---\n${contextData || '(yok)'}` },
  ];

  const config = buildStreamRequest(settings, subMessages, requestedModel);
  config.body.stream = false;
  config.body.temperature = 0.2;
  return config;
}
