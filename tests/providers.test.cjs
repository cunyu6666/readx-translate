const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const loadSource = name => readFileSync(resolve(__dirname, '..', name), 'utf8');
const item = { source: 'An example', context: 'global:page' };
const miniMaxOrigin = 'https://api.minimax.cn/*';
const admin = { id: 'readx', url: 'chrome-extension://readx/popup.html' };
const tab = { id: 'readx', frameId: 0, documentLifecycle: 'active', url: 'https://example.com/',
  tab: { id: 1 } };

function worker(store = {}, grants = []) {
  const requests = [];
  const permissions = new Set([miniMaxOrigin, ...grants]);
  const storage = {
    setAccessLevel: async () => {},
    get: async keys => structuredClone(Array.isArray(keys)
      ? Object.fromEntries(keys.map(key => [key, store[key]]))
      : Object.fromEntries(Object.entries(keys).map(([key, fallback]) => [key, store[key] ?? fallback]))),
    set: async values => Object.assign(store, structuredClone(values))
  };
  const event = { addListener() {} };
  let onMessage;
  const ctx = vm.createContext({
    URL, AbortController, AbortSignal, setTimeout, crypto,
    chrome: {
      storage: { local: storage, onChanged: event },
      permissions: { contains: async ({ origins }) => origins.every(origin => permissions.has(origin)) },
      runtime: { id: 'readx', getURL: name => `chrome-extension://readx/${name}`, onInstalled: event,
        onMessage: { addListener(handler) { onMessage = handler; } } },
      action: { onClicked: event },
      contextMenus: { onClicked: event },
      tabs: { onUpdated: event, onRemoved: event, query: async () => [] }
    }
  });
  ctx.importScripts = (...names) => names.forEach(name => vm.runInContext(loadSource(name), ctx));
  let respondToFetch = ({ body }) => {
    const anthropic = Boolean(body.system);
    const { items } = JSON.parse(body.messages.at(-1).content);
    const content = JSON.stringify({ translations: items.map(({ id }) => ({ id, text: '示例' })) });
    return anthropic ? { content: [{ type: 'text', text: content }], usage: { input_tokens: 3, output_tokens: 2 } }
      : { choices: [{ message: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 2 } };
  };
  ctx.fetch = async (url, init) => {
    const request = { ...init, url, body: JSON.parse(init.body) };
    requests.push(request);
    const json = await respondToFetch(request);
    return { ok: true, json: async () => json };
  };
  vm.runInContext(loadSource('background.js'), ctx);
  function send(message, sender = admin) {
    return new Promise(resolve => {
      if (!onMessage(message, sender, value => resolve(structuredClone(value)))) resolve(undefined);
    });
  }
  const state = () => send({ type: 'state:read' }, tab);
  return {
    permissions, send, state, requests, setResponse: respond => { respondToFetch = respond; },
    save: config => send({ type: 'config:save', ...config }),
    async translate(revision) {
      return send({ type: 'translate', items: [item], revision: revision ?? (await state()).revision }, tab);
    }
  };
}

test('existing MiniMax credentials and default-model cache survive upgrading and switching back', async () => {
  const legacy = { endpoint: 'https://api.minimax.cn/anthropic', model: 'MiniMax-M3', apiKey: 'old-key' };
  const cached = JSON.stringify(['readx', item.context, item.source, 'zh-CN', 'readx-web-2']);
  const storage = { modelConfig: legacy, translationCacheV2: [[cached, '旧译文']] };
  const app = worker(storage, ['https://api.openai.com/*']);
  const read = await app.send({ type: 'config:read' });
  assert.equal(read.activeProvider, 'minimax');
  assert.deepEqual(read.profiles.minimax, { endpoint: 'https://api.minimax.cn/anthropic/v1/messages',
    model: 'MiniMax-M3', hasKey: true });
  assert.equal(await app.send({ type: 'config:read' }, tab), undefined);
  assert.equal((await app.translate()).items[0].target, '旧译文');
  const revision = (await app.state()).revision;

  assert.deepEqual(await app.save({ provider: 'openai', model: 'gpt-4.1-mini', apiKey: 'openai-key' }), { ok: true });
  assert.deepEqual(await app.translate(revision), { ok: false, error: 'SETTINGS_CHANGED' });
  assert.equal(app.requests.length, 0);
  assert.equal((await app.translate()).items[0].target, '示例');
  assert.equal(app.requests[0].url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(app.requests[0].headers.Authorization, 'Bearer openai-key');
  assert.equal(app.requests[0].body.max_completion_tokens, 4096);
  assert.deepEqual(storage.modelUsage, { calls: 1, input: 3, output: 2 });
  assert.equal(storage.modelConfig, null);
  assert.deepEqual(await app.save({ provider: 'minimax', model: 'MiniMax-M3' }), { ok: true });
  assert.equal((await app.translate()).items[0].target, '旧译文');
  assert.equal(app.requests.length, 1);
  assert.equal(storage.providerSettings.profiles.minimax.apiKey, 'old-key');
});

test('Anthropic and MiniMax use different authentication, with a shared Messages response parser', async () => {
  const app = worker({ modelConfig: { model: 'MiniMax-legacy', apiKey: 'minimax-key' } }, ['https://api.anthropic.com/*']);
  assert.equal((await app.translate()).items[0].target, '示例');
  assert.equal(app.requests[0].headers.Authorization, 'Bearer minimax-key');
  assert.equal(app.requests[0].body.model, 'MiniMax-legacy');

  assert.deepEqual(await app.save({ provider: 'anthropic', model: 'claude-text', apiKey: 'anthropic-key' }), { ok: true });
  const check = await app.send({ type: 'model:check', provider: 'anthropic', model: 'claude-text',
    endpoint: 'https://api.anthropic.com/v1/messages' });
  assert.deepEqual(check, { ok: true, translation: '示例' });
  assert.equal(app.requests[1].headers['x-api-key'], 'anthropic-key');
  assert.equal(app.requests[1].headers['anthropic-dangerous-direct-browser-access'], 'true');
  assert.equal(app.requests[1].headers.Authorization, undefined);
  assert.equal(JSON.parse(app.requests[1].body.messages[0].content).items[0].source, 'Save changes');

  assert.deepEqual(await app.save({ provider: 'minimax', removeKey: true }), { ok: true });
  const read = await app.send({ type: 'config:read' });
  assert.equal(read.activeProvider, 'anthropic');
  assert.equal(read.profiles.minimax.hasKey, false);
  assert.equal(read.profiles.anthropic.hasKey, true);
});

test('a custom endpoint needs its own permission and key, even on the same host', async () => {
  const app = worker();
  const provider = 'custom-chat';
  const endpoint = 'https://gateway.example.com/team-a/v1/chat/completions';
  const first = { provider, endpoint, model: 'translator', apiKey: 'team-a-key' };
  assert.equal((await app.save(first)).error, 'API_PERMISSION_REQUIRED');
  app.permissions.add('https://gateway.example.com/*');
  for (const invalid of [endpoint + '?key=credential', endpoint.replace('https:', 'http:'),
    endpoint.replace('https://', 'https://user:password@'), endpoint.replace('chat/completions', 'messages')]) {
    assert.equal((await app.save({ ...first, endpoint: invalid })).error, 'INVALID_ENDPOINT');
  }
  assert.deepEqual(await app.save(first), { ok: true });
  const switchedEndpoint = endpoint.replace('team-a', 'team-b');
  assert.equal((await app.save({ provider, model: first.model, endpoint: switchedEndpoint })).error, 'NOT_CONFIGURED');
  assert.equal((await app.translate()).items[0].target, '示例');
  assert.equal(app.requests[0].url, endpoint);
  assert.equal(app.requests[0].redirect, 'error');

  assert.deepEqual(await app.save({ ...first, endpoint: switchedEndpoint, apiKey: 'team-b-key' }), { ok: true });
  app.permissions.delete('https://gateway.example.com/*');
  assert.equal((await app.translate()).items[0].error, 'API_PERMISSION_REQUIRED');
  assert.equal(app.requests.length, 1);
});

test('OpenAI-style truncated and malformed responses surface translation failures', async () => {
  const app = worker({}, ['https://api.deepseek.com/*']);
  await app.save({ provider: 'deepseek', model: 'deepseek-flash', apiKey: 'deepseek-key' });
  app.setResponse(() => ({ choices: [{ finish_reason: 'length', message: { content: 'unfinished' } }] }));
  assert.equal((await app.translate()).items[0].error, 'TRUNCATED');
  app.setResponse(() => ({ choices: [{ message: { content: null } }] }));
  assert.equal((await app.translate()).items[0].error, 'INVALID_RESPONSE');
});

test('switching providers aborts an active batch and leaves the new batch intact', async () => {
  const app = worker({ modelConfig: { apiKey: 'minimax-key' } }, ['https://api.openai.com/*']);
  const started = Promise.withResolvers();
  app.setResponse(({ signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    started.resolve(signal);
  }));
  const oldTranslation = app.translate();
  const signal = await started.promise;
  await app.save({ provider: 'openai', model: 'gpt-4.1-mini', apiKey: 'openai-key' });
  assert.equal(signal.aborted, true);

  app.setResponse(() => ({ choices: [{ message: { content: '{"translations":[{"id":"0","text":"新译文"}]}' } }] }));
  const newTranslation = app.translate();
  assert.equal((await oldTranslation).items[0].error, 'SETTINGS_CHANGED');
  assert.equal((await newTranslation).items[0].target, '新译文');
  assert.equal(app.requests.length, 2);
});

test('each built-in preset translates through its declared protocol and options', async () => {
  const ctx = vm.createContext({ URL });
  vm.runInContext(loadSource('providers.js'), ctx);
  for (const [provider, preset] of Object.entries(ctx.READX_PROVIDERS.presets)) {
    if (!preset.endpoint) continue;
    const origin = `https://${new URL(preset.endpoint).hostname}/*`;
    const app = worker({}, [origin]);
    assert.deepEqual(await app.save({ provider, model: preset.model, apiKey: 'test-key' }), { ok: true });
    assert.equal((await app.translate()).items[0].target, '示例');
    const request = app.requests[0];
    assert.equal(request.url, preset.endpoint);
    assert.equal(request.body.model, preset.model);
    assert.equal(request.body.stream, false);
    assert.equal(Boolean(request.body.system), preset.format === 'messages');
    for (const [key, value] of Object.entries(preset.options || {})) {
      assert.equal(JSON.stringify(request.body[key]), JSON.stringify(value));
    }
  }
});

test('different models use separate caches and switching back restores the right cache', async () => {
  const app = worker({}, ['https://api.openai.com/*']);
  await app.save({ provider: 'openai', model: 'first-model', apiKey: 'test-key' });
  await app.translate();
  await app.save({ provider: 'openai', model: 'second-model' });
  await app.translate();
  assert.equal(app.requests.length, 2);
  await app.save({ provider: 'openai', model: 'first-model' });
  await app.translate();
  assert.equal(app.requests.length, 2);
  assert.equal((await app.send({ type: 'config:read' })).count, 2);
});

test('custom endpoints preserve trailing slashes in saved settings and outgoing requests', async () => {
  const app = worker({}, ['https://gateway.example.com/*']);
  for (const [provider, path] of [
    ['custom-chat', 'chat/completions/'],
    ['custom-messages', 'messages/']
  ]) {
    const endpoint = `https://gateway.example.com/v1/${path}`;
    await app.save({ provider, endpoint, model: 'translator', apiKey: 'test-key' });
    const read = await app.send({ type: 'config:read' });
    assert.equal(read.profiles[provider].endpoint, endpoint);
    assert.equal((await app.translate()).items[0].target, '示例');
    assert.equal(app.requests.at(-1).url, endpoint);
  }
});
