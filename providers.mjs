/**
 * Provider adapters for the local Browser Agent proxy.
 *
 * The extension always speaks an OpenAI-compatible "chat/completions" dialect
 * (messages with tool_calls + tool messages, image_url content parts).
 * Supported upstreams:
 *   - "openai":    any OpenAI-compatible /chat/completions endpoint
 *                  (OpenAI, OpenRouter, DeepSeek, Groq, Together, Mistral, xAI,
 *                   TokenHarbor, Ollama, LM Studio, vLLM, llama.cpp, ...)
 *   - "anthropic": Anthropic's native /messages API (converted to/from OpenAI shape)
 */

function parseDataUrl(url) {
  if (typeof url !== 'string') return null;
  const match = url.match(/^data:([^;,]+);base64,(.*)$/s);
  if (!match) return null;
  return { mediaType: match[1] || 'image/jpeg', data: match[2] };
}

/** Convert OpenAI-style messages into Anthropic Messages API messages. */
export function toAnthropicMessages(messages) {
  const out = [];
  const push = (role, blocks) => {
    if (!blocks || blocks.length === 0) return;
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };

  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || typeof m !== 'object') continue;

    if (m.role === 'user') {
      const blocks = [];
      if (typeof m.content === 'string') {
        blocks.push({ type: 'text', text: m.content });
      } else if (Array.isArray(m.content)) {
        for (const part of m.content) {
          if (!part) continue;
          if (part.type === 'text') {
            blocks.push({ type: 'text', text: String(part.text == null ? '' : part.text) });
          } else if (part.type === 'image_url') {
            const url = part.image_url && typeof part.image_url === 'object' ? part.image_url.url : part.image_url;
            const data = parseDataUrl(url);
            if (data) {
              blocks.push({ type: 'image', source: { type: 'base64', media_type: data.mediaType, data: data.data } });
            } else if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
              blocks.push({ type: 'image', source: { type: 'url', url } });
            }
          }
        }
      }
      push('user', blocks);
    } else if (m.role === 'assistant') {
      const blocks = [];
      if (typeof m.content === 'string' && m.content) {
        blocks.push({ type: 'text', text: m.content });
      } else if (Array.isArray(m.content)) {
        for (const part of m.content) {
          if (part && part.type === 'text' && part.text) blocks.push({ type: 'text', text: String(part.text) });
        }
      }
      if (Array.isArray(m.tool_calls)) {
        for (const tc of m.tool_calls) {
          if (!tc) continue;
          const fn = tc.function || {};
          let input = {};
          try {
            input = typeof fn.arguments === 'string' ? JSON.parse(fn.arguments || '{}') : fn.arguments || {};
          } catch (_) {
            input = {};
          }
          if (!input || typeof input !== 'object' || Array.isArray(input)) input = {};
          blocks.push({
            type: 'tool_use',
            id: tc.id || 'toolu_' + Math.random().toString(36).slice(2),
            name: fn.name || 'unknown',
            input,
          });
        }
      }
      push('assistant', blocks);
    } else if (m.role === 'tool') {
      const content = typeof m.content === 'string' ? m.content : JSON.stringify(m.content == null ? '' : m.content);
      push('user', [{ type: 'tool_result', tool_use_id: m.tool_call_id || '', content }]);
    }
  }
  return out;
}

/** Convert OpenAI-style tool definitions into Anthropic tool definitions. */
export function toAnthropicTools(tools) {
  if (!Array.isArray(tools)) return [];
  return tools
    .filter((t) => t && t.function)
    .map((t) => ({
      name: t.function.name,
      description: t.function.description || '',
      input_schema: t.function.parameters || { type: 'object', properties: {} },
    }));
}

/** Build an Anthropic /messages request body from the internal OpenAI-style payload. */
export function toAnthropicRequest(payload) {
  const messages = Array.isArray(payload.messages) ? payload.messages : [];
  const systemTexts = messages
    .filter((m) => m && m.role === 'system')
    .map((m) => {
      if (typeof m.content === 'string') return m.content;
      if (Array.isArray(m.content)) {
        return m.content
          .filter((p) => p && p.type === 'text')
          .map((p) => p.text || '')
          .join('\n');
      }
      return '';
    })
    .filter(Boolean);

  const body = {
    model: payload.model,
    max_tokens: Number.isFinite(payload.max_tokens) ? payload.max_tokens : 4096,
    messages: toAnthropicMessages(messages),
  };
  if (systemTexts.length) body.system = systemTexts.join('\n\n');
  if (typeof payload.temperature === 'number') body.temperature = payload.temperature;

  const tools = toAnthropicTools(payload.tools);
  if (tools.length && payload.tool_choice !== 'none') {
    body.tools = tools;
    if (payload.tool_choice === 'required') body.tool_choice = { type: 'any' };
    else if (payload.tool_choice === 'auto' || !payload.tool_choice) body.tool_choice = { type: 'auto' };
  }
  return body;
}

/** Convert an Anthropic /messages response into an OpenAI-style chat completion. */
export function fromAnthropicResponse(data) {
  const blocks = data && Array.isArray(data.content) ? data.content : [];
  const textParts = [];
  const toolCalls = [];
  for (const block of blocks) {
    if (!block) continue;
    if (block.type === 'text' && typeof block.text === 'string') {
      textParts.push(block.text);
    } else if (block.type === 'tool_use') {
      toolCalls.push({
        id: block.id || 'toolu_' + Math.random().toString(36).slice(2),
        type: 'function',
        function: {
          name: block.name || '',
          arguments: JSON.stringify(block.input == null ? {} : block.input),
        },
      });
    }
  }
  const message = {
    role: 'assistant',
    content: textParts.join('\n') || (toolCalls.length ? null : ''),
  };
  if (toolCalls.length) message.tool_calls = toolCalls;

  const stop = data && data.stop_reason;
  const finishReason = stop === 'tool_use' ? 'tool_calls' : stop === 'max_tokens' ? 'length' : 'stop';
  const usage = (data && data.usage) || {};
  return {
    id: (data && data.id) || 'chatcmpl-anthropic',
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: (data && data.model) || '',
    choices: [{ index: 0, message, finish_reason: finishReason }],
    usage: {
      prompt_tokens: usage.input_tokens || 0,
      completion_tokens: usage.output_tokens || 0,
      total_tokens: (usage.input_tokens || 0) + (usage.output_tokens || 0),
    },
  };
}

/** Build the concrete HTTP request (url, headers, JSON body) for the configured provider. */
export function buildUpstreamRequest({ provider, baseUrl, apiKey, payload }) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  if (provider === 'anthropic') {
    return {
      url: base + '/messages',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: toAnthropicRequest(payload),
    };
  }
  return {
    url: base + '/chat/completions',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + apiKey,
    },
    body: payload,
  };
}

/** Convert an upstream success response into OpenAI-style shape for the extension. */
export function parseUpstreamResponse(provider, data) {
  if (provider === 'anthropic') return fromAnthropicResponse(data);
  return data;
}
