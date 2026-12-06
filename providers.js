'use strict';

// Presets are independent of the wire format, as in CC Switch.
globalThis.READX_PROVIDERS = (() => {
  const defaultId = 'minimax';
  const outputTokenLimit = 8192;
  const presets = Object.freeze({
    minimax: { label: 'MiniMax (China)', format: 'messages', auth: 'bearer',
      endpoint: 'https://api.minimax.cn/anthropic/v1/messages', model: 'MiniMax-M3' },
    anthropic: { label: 'Anthropic', format: 'messages',
      endpoint: 'https://api.anthropic.com/v1/messages', model: 'claude-haiku-5-5' },
    openai: { label: 'OpenAI', format: 'chat', tokenLimit: 'max_completion_tokens',
      endpoint: 'https://api.openai.com/v1/chat/completions', model: 'gpt-4.1-mini' },
    deepseek: { label: 'DeepSeek', format: 'chat', options: { thinking: { type: 'disabled' } },
      endpoint: 'https://api.deepseek.com/chat/completions', model: 'deepseek-flash' },
    qwen: { label: 'Qwen (DashScope China)', format: 'chat', options: { enable_thinking: false },
      endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', model: 'qwen-plus' },
    kimi: { label: 'Kimi (Global)', format: 'chat', options: { reasoning_effort: 'low' },
      endpoint: 'https://api.moonshot.ai/v1/chat/completions', model: 'kimi-k3.1-pro' },
    gemini: { label: 'Google Gemini', format: 'chat',
      endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', model: 'gemini-3.8-flash' },
    'custom-chat': { label: '自定义 · OpenAI Chat Completions', format: 'chat', endpoint: '', model: '' },
    'custom-messages': { label: '自定义 · Anthropic Messages', format: 'messages', endpoint: '', model: '' }
  });

  function resolveEndpoint(id, value) {
    if (!Object.hasOwn(presets, id)) throw new Error('INVALID_ENDPOINT');
    const preset = presets[id];
    if (preset.endpoint) return preset.endpoint;
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.username || url.password || url.href.includes('?') || url.href.includes('#')) {
        throw new Error();
      }
      const suffix = preset.format === 'messages' ? '/messages' : '/chat/completions';
      const path = url.pathname.replace(/\/+$/, '');
      if (!path.endsWith(suffix)) throw new Error();
      return url.href;
    } catch {
      throw new Error('INVALID_ENDPOINT');
    }
  }

  function permission(endpoint) {
    return { origins: [`https://${new URL(endpoint).hostname}/*`] };
  }

  function request(cfg, system, input, maxTokens = outputTokenLimit) {
    const preset = presets[cfg.provider];
    const headers = { 'Content-Type': 'application/json' };
    const messages = [{ role: 'user', content: input }];
    const body = { model: cfg.model, stream: false, max_tokens: maxTokens };
    if (preset.format === 'messages') {
      headers['anthropic-version'] = '2023-06-01';
      if (preset.auth === 'bearer') headers.Authorization = `Bearer ${cfg.apiKey}`;
      else headers['x-api-key'] = cfg.apiKey;
      if (cfg.provider === 'anthropic') headers['anthropic-dangerous-direct-browser-access'] = 'true';
      body.system = system;
      body.messages = messages;
      if (cfg.provider === 'minimax') body.temperature = 1;
    } else {
      headers.Authorization = `Bearer ${cfg.apiKey}`;
      body.messages = [{ role: 'system', content: system }, ...messages];
      if (preset.tokenLimit) {
        body[preset.tokenLimit] = body.max_tokens;
        delete body.max_tokens;
      }
      Object.assign(body, preset.options);
    }
    return { headers, body: JSON.stringify(body) };
  }

  function response(id, body) {
    if (presets[id].format === 'messages') return body;
    const choice = body?.choices?.[0];
    const content = choice?.message?.content;
    return {
      stop_reason: choice?.finish_reason === 'length' ? 'max_tokens' : choice?.finish_reason,
      content: typeof content === 'string' ? [{ type: 'text', text: content }] : undefined,
      usage: { input_tokens: body?.usage?.prompt_tokens, output_tokens: body?.usage?.completion_tokens }
    };
  }

  return { defaultId, outputTokenLimit, presets, resolveEndpoint, permission, request, response };
})();
