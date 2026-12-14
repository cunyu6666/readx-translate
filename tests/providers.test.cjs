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
const messagesResponse = translations => ({ content: [
  { type: 'text', text: JSON.stringify({ translations }) }
], usage: { input_tokens: 3, output_tokens: 2 } });

function worker(store = {}, grants = [], abortSignal = AbortSignal) {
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
    URL, AbortController, AbortSignal: abortSignal, setTimeout, crypto,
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
  let rejectRequest;
  ctx.fetch = async (url, init) => {
    const request = { ...init, url, body: JSON.parse(init.body) };
    requests.push(request);
    const rejection = rejectRequest?.(request);
    if (rejection) return { ok: false, status: rejection.status, json: async () => rejection.body };
    const json = await respondToFetch(request);
    return { ok: true, json: typeof json === 'function' ? json : async () => json };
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
    setHTTPError: reject => { rejectRequest = reject; },
    save: config => send({ type: 'config:save', ...config }),
    async translate(revision) {
      return send({ type: 'translate', items: [item], revision: revision ?? (await state()).revision }, tab);
    }
  };
}

async function pageEngine(app) {
  const timers = [];
  const ctx = vm.createContext({
    setTimeout: callback => timers.push(callback), clearTimeout() {},
    chrome: { runtime: { sendMessage: message => app.send(message, tab) } }
  });
  vm.runInContext(loadSource('dictionary.js'), ctx);
  vm.runInContext(loadSource('engine.js'), ctx);
  const engine = ctx.READX_ENGINE;
  engine.start((await app.state()).revision);
  return { engine, async drain() { while (timers.length) await timers.shift()(); } };
}

test('existing MiniMax credentials and default-model cache survive upgrading and switching back', async () => {
  const legacy = { endpoint: 'https://api.minimax.cn/anthropic', model: 'MiniMax-M3', apiKey: 'old-key' };
  const cached = JSON.stringify(['readx', item.context, item.source, 'zh-CN', 'readx-web-3']);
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
  assert.equal(app.requests[0].body.max_completion_tokens, 8192);
  assert.deepEqual(storage.modelUsage, { calls: 1, input: 3, output: 2 });
  assert.equal(storage.modelConfig, null);
  assert.deepEqual(await app.save({ provider: 'minimax', model: 'MiniMax-M3' }), { ok: true });
  assert.equal((await app.translate()).items[0].target, '旧译文');
  assert.equal(app.requests.length, 1);
  assert.equal(storage.providerSettings.profiles.minimax.apiKey, 'old-key');
});

test('target language is configurable, prompted explicitly, and separated in cache', async () => {
  const store = { modelConfig: { apiKey: 'test-key' } };
  const app = worker(store);
  let read = await app.send({ type: 'config:read' });
  assert.equal(read.targetLanguage, 'zh-CN');
  assert.equal(read.enabled, false);

  await app.translate();
  assert.match(app.requests[0].body.system, /natural Simplified Chinese/);
  assert.match(app.requests[0].body.system, /Never output Traditional Chinese variants/);

  assert.deepEqual(await app.send({ type: 'preferences:save', targetLanguage: 'invalid' }), { ok: true });
  read = await app.send({ type: 'config:read' });
  assert.equal(read.targetLanguage, 'zh-CN');

  assert.deepEqual(await app.send({ type: 'preferences:save', targetLanguage: 'zh-TW' }), { ok: true });
  read = await app.send({ type: 'config:read' });
  assert.equal(read.targetLanguage, 'zh-TW');
  await app.translate();
  assert.match(app.requests[1].body.system, /natural Traditional Chinese/);
  assert.match(app.requests[1].body.system, /Never output Simplified Chinese variants/);
  assert.deepEqual(store.translationCacheV2.map(([key]) => JSON.parse(key)[3]), ['zh-CN', 'zh-TW']);
  const state = await app.state();
  assert.equal(state.enabled, false);
  assert.equal(state.targetLanguage, 'zh-TW');
});

test('language filtering does not skip French or Simplified Chinese sources', async () => {
  const app = worker({ modelConfig: { apiKey: 'test-key' } });
  const revision = (await app.state()).revision;
  const translate = source => app.send({ type: 'translate',
    items: [{ source, context: item.context }], revision }, tab);

  assert.equal((await translate('配置')).items[0].target, null);
  assert.equal(app.requests.length, 0);
  assert.equal((await translate('成員')).items[0].target, '示例');
  assert.equal(app.requests.length, 1);

  await app.send({ type: 'preferences:save', targetLanguage: 'zh-TW' });
  assert.equal((await translate('关闭')).items[0].target, '示例');
  assert.equal(app.requests.length, 2);
  assert.equal((await translate('默认')).items[0].target, '示例');
  assert.equal(app.requests.length, 3);
  assert.equal((await translate('配置')).items[0].target, null);
  assert.equal(app.requests.length, 3);
  assert.equal((await translate('Search results')).items[0].target, '示例');
  assert.equal(app.requests.length, 4);
  const traditionalInput = JSON.parse(app.requests.at(-1).body.messages.at(-1).content);
  assert.deepEqual(traditionalInput.glossary, {});

  await app.send({ type: 'preferences:save', targetLanguage: 'en' });
  assert.equal((await translate('Recherche')).items[0].target, '示例');
  assert.equal(app.requests.length, 5);
  assert.equal((await translate('Im Warenkorb')).items[0].target, '示例');
  assert.equal(app.requests.length, 6);
  assert.equal((await translate('Accedi al tuo account')).items[0].target, '示例');
  assert.equal(app.requests.length, 7);
  assert.equal((await translate('Search')).items[0].target, null);
  assert.equal((await translate('Account')).items[0].target, null);
  assert.equal((await translate('You don’t have access')).items[0].target, null);
  const { engine } = await pageEngine(app);
  engine.start(revision, 'en');
  for (const label of ['Search results', 'Save changes']) {
    assert.equal(engine.eligible(label), false, label);
    assert.equal((await translate(label)).items[0].target, null, label);
  }
  assert.equal(engine.eligible('Accedi al tuo account'), true);
  assert.equal(app.requests.length, 7);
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

test('invalid rows stay untranslated while valid rows and later batches are cached', async () => {
  const store = { modelConfig: { apiKey: 'test-key' } };
  const app = worker(store);
  app.setResponse(({ body }) => {
    const { items } = JSON.parse(body.messages[0].content);
    const rows = items.filter(({ source }) => source !== 'Missing row')
      .map(({ id, source }) => ({ id, text: source === 'Found 12 results' ? '找到 21 条结果' : '译文' }));
    const duplicate = items.find(({ source }) => source === 'Duplicate row');
    if (duplicate) rows.push({ id: duplicate.id, text: '第二条译文' });
    return messagesResponse(rows.reverse());
  });

  const { engine, drain } = await pageEngine(app);
  const sources = ['Valid row', 'Found 12 results', 'Hello {name}', 'Missing row', 'Duplicate row',
    ...Array.from('abcdefghijklmnopqrst', letter => `Another row ${letter}`)];
  const pending = sources.map(source => engine.translate(source, item.context));
  await drain();
  const results = structuredClone(await Promise.all(pending));
  assert.deepEqual(results[0], { target: '译文' });
  assert.ok(results.slice(1, 5).every(row => row.error === 'INVALID_TRANSLATION'));
  const diagnostic = results[1].diagnostic;
  assert.ok(results.slice(1, 5).every(row => row.diagnostic.id === diagnostic.id));
  assert.deepEqual(diagnostic.attempts[0].validation, {
    NUMBER_MISMATCH: 1, PLACEHOLDER_MISMATCH: 1, MISSING_ID: 1, DUPLICATE_ID: 1
  });
  assert.doesNotMatch(JSON.stringify(diagnostic), /Found 12 results|Hello \{name\}|找到|test-key|minimax\.cn/);
  assert.deepEqual(results.at(-1), { target: '译文' });
  assert.equal(app.requests.length, 2);
  assert.deepEqual(store.translationCacheV2.map(([key]) => JSON.parse(key)[2]), [sources[0], ...sources.slice(5)]);

  engine.stop();
  engine.start((await app.state()).revision);
  app.setResponse(() => messagesResponse([{ id: '0', text: '找到 12 条结果' }]));
  const retried = engine.translate(sources[1], item.context);
  await drain();
  assert.equal((await retried).target, '找到 12 条结果');
  assert.equal(app.requests.length, 3);
});

test('truncated and malformed batches split once and retain a readable half', async () => {
  for (const stopReason of ['max_tokens', 'end_turn']) {
    const store = { modelConfig: { apiKey: 'test-key' } };
    const app = worker(store);
    const items = ['One', 'Two', 'Three', 'Four'].map(source => ({ ...item, source }));
    const sizes = [];
    app.setResponse(({ body }) => {
      const { items } = JSON.parse(body.messages[0].content);
      sizes.push(items.length);
      if (items.length === 4 || items[0].source === 'Three') {
        return { stop_reason: stopReason, content: [{ type: 'text', text: '{"translations":' }],
          usage: { input_tokens: 3, output_tokens: 2 } };
      }
      return messagesResponse(items.map(({ id, source }) => ({ id, text: `译文 ${source}` })));
    });
    const { revision } = await app.state();
    const result = await app.send({ type: 'translate', items, revision }, tab);
    assert.deepEqual(sizes, [4, 2, 2]);
    assert.deepEqual(result.items.map(row => row.target), ['译文 One', '译文 Two', null, null]);
    assert.equal(result.items[2].error, 'INVALID_TRANSLATION');
    const { attempts } = result.items[2].diagnostic;
    assert.deepEqual(attempts.map(attempt => attempt.items), [4, 2, 2]);
    const reason = stopReason === 'max_tokens' ? 'OUTPUT_TRUNCATED' : 'INVALID_MODEL_JSON';
    assert.deepEqual(attempts.map(attempt => attempt.reason), [reason, undefined, reason]);
    assert.ok(attempts.every(attempt => attempt.maxTokens === 8192 && attempt.outputTokens === 2));
    assert.equal(store.translationCacheV2.length, 2);
    assert.deepEqual(store.modelUsage, { calls: 3, input: 9, output: 6 });
  }
});

test('shifted response IDs trigger batch recovery instead of caching mismatched translations', async () => {
  const store = { modelConfig: { apiKey: 'test-key' } };
  const app = worker(store);
  const items = ['Title', 'Subtitle', 'Caption', 'Label'].map(source => ({ ...item, source }));
  app.setResponse(({ body }) => {
    const { items: requested } = JSON.parse(body.messages[0].content);
    return messagesResponse(requested.map(({ id, source }) => ({
      id: requested.length === items.length ? String(Number(id) + 1) : id,
      text: `译文 ${source}`
    })));
  });
  const { revision } = await app.state();
  const result = await app.send({ type: 'translate', items, revision }, tab);
  assert.equal(app.requests.length, 3);
  assert.deepEqual(result.items.map(row => row.target), items.map(({ source }) => `译文 ${source}`));
  assert.deepEqual(store.translationCacheV2.map(([key, text]) => [JSON.parse(key)[2], text]),
    items.map(({ source }) => [source, `译文 ${source}`]));
});

test('unreadable responses stop after one split without submitting the backlog', async () => {
  const app = worker({ modelConfig: { apiKey: 'test-key' } });
  const items = Array.from('abcdefghijklmnopqrstuvwx', letter => ({
    ...item, source: `Row ${letter}: ${'Example text. '.repeat(60)}`
  }));
  app.setResponse(() => messagesResponse([{ id: 'unmatched', text: '译文' }]));
  const { revision } = await app.state();
  const result = await app.send({ type: 'translate', items, revision }, tab);
  assert.equal(app.requests.length, 3);
  assert.ok(JSON.parse(app.requests[0].body.messages[0].content).items.length < items.length);
  assert.deepEqual(result.items.map(({ source, context, target, error }) => ({ source, context, target, error })),
    items.map(row => ({ ...row, target: null, error: 'INVALID_RESPONSE' })));
  assert.equal(new Set(result.items.map(row => row.diagnostic.id)).size, 1);
  assert.deepEqual(result.items[0].diagnostic.attempts.map(attempt => attempt.reason), Array(3).fill('UNKNOWN_ID'));
  assert.equal((await app.send({ type: 'config:read' })).count, 0);

  app.setResponse(() => null);
  assert.equal((await app.translate()).items[0].error, 'INVALID_RESPONSE');

  app.setResponse(() => messagesResponse([{ id: '0', text: '保存更改 42' }]));
  const check = await app.send({ type: 'model:check', provider: 'minimax', model: 'MiniMax-M3',
    endpoint: 'https://api.minimax.cn/anthropic/v1/messages' });
  assert.deepEqual(check, { ok: false, error: 'INVALID_RESPONSE' });
});

test('a timeout with a readable half preserves its translations and shrinks later requests', async () => {
  const store = {};
  const app = worker(store, ['https://gateway.example.com/*']);
  await app.save({ provider: 'custom-chat', endpoint: 'https://gateway.example.com/v1/chat/completions',
    model: 'deepseek-v4.1-flash', apiKey: 'test-key' });
  const { engine, drain } = await pageEngine(app);
  const sources = Array.from('abcdefghijklmnopqrstuvwxyz', letter => [`First paragraph ${letter}`, `Extra paragraph ${letter}`]).flat();
  const sizes = [];
  app.setResponse(({ body }) => {
    const { items } = JSON.parse(body.messages.at(-1).content);
    sizes.push(items.length);
    if (sizes.length <= 2) throw new DOMException('Test deadline', 'TimeoutError');
    const content = JSON.stringify({ translations: items.map(({ id }) => ({ id, text: '示例' })) });
    return { choices: [{ message: { content }, finish_reason: 'stop' }] };
  });
  const jobs = sources.map(source => engine.translate(source, item.context));
  await drain();
  const results = await Promise.all(jobs);
  assert.deepEqual(sizes.slice(0, 3), [24, 12, 12]);
  assert.ok(sizes.length > 3 && sizes.slice(3).every(size => size <= 12));
  assert.ok(results.slice(0, 12).every(row => row.error === 'BATCH_TIMEOUT'));
  assert.ok(results.slice(12).every(row => row.target === '示例'));
  assert.equal(store.translationCacheV2.length, 40);
  const { attempts } = results[0].diagnostic;
  assert.deepEqual(Array.from(attempts, attempt => attempt.reason), ['TIMEOUT', 'TIMEOUT', undefined]);
  assert.ok(attempts.every(attempt => attempt.timeoutMs === 25000 && attempt.maxTokens === 8192));
});

test('persistent gateway timeouts distinguish the attempted batch from the unsent backlog', async () => {
  const app = worker({ modelConfig: { apiKey: 'test-key' } });
  const { engine, drain } = await pageEngine(app);
  const sources = Array.from('abcdefghijklmnopqrstuvwxyz', letter => `Example paragraph ${letter}`);
  app.setHTTPError(() => ({ status: 504, body: {} }));
  const jobs = sources.map(source => engine.translate(source, item.context));
  await drain();
  const results = await Promise.all(jobs);
  assert.equal(app.requests.length, 3);
  assert.ok(results.slice(0, 24).every(row => row.error === 'TIMEOUT'));
  assert.ok(results.slice(24).every(row => row.error === 'TIMEOUT_DEFERRED'));
  assert.ok(results[24].diagnostic.attempts.every(attempt => attempt.reason === 'TIMEOUT' && attempt.httpStatus === 504));
});

test('a deadline reached while receiving the response body reports a timeout', async () => {
  const deadline = new AbortController();
  const app = worker({ modelConfig: { apiKey: 'test-key' } }, [], {
    any: AbortSignal.any, timeout: () => deadline.signal
  });
  app.setResponse(() => () => {
    deadline.abort(new DOMException('Test deadline', 'TimeoutError'));
    throw new DOMException('Body read aborted', 'AbortError');
  });
  const { error, diagnostic } = (await app.translate()).items[0];
  assert.equal(error, 'TIMEOUT');
  assert.equal(diagnostic.attempts[0].reason, 'TIMEOUT');
  assert.ok(diagnostic.attempts[0].elapsedMs >= 0);
});

test('model batches use an estimated output budget instead of an input character limit', async () => {
  const app = worker({ modelConfig: { apiKey: 'test-key' } });
  const { revision } = await app.state();
  const translate = source => app.send({
    type: 'translate', revision,
    items: Array.from('abcdefghijklmnopqrst', letter => ({ ...item, source: `${letter}: ${source}` }))
  }, tab);
  const english = await translate('English sentence. '.repeat(70));
  assert.ok(english.items.every(row => row.target === '示例'));
  const requestItems = ({ body }) => JSON.parse(body.messages[0].content).items;
  const englishBatches = app.requests.map(requestItems);
  assert.equal(englishBatches.flat().length, 20);
  assert.ok(englishBatches[0].reduce((sum, { source }) => sum + source.length, 0) > 6500);

  // Similar character counts can have different estimated output costs.
  const japanese = await translate('これはテスト用の文章です。'.repeat(90));
  assert.ok(japanese.items.every(row => row.target === '示例'));
  const japaneseBatches = app.requests.slice(englishBatches.length).map(requestItems);
  assert.ok(japaneseBatches[0].length < englishBatches[0].length);
});

test('short labels share a larger batch and truncation shrinks later requests', async () => {
  const app = worker({ modelConfig: { apiKey: 'test-key' } });
  const sizes = [];
  app.setResponse(({ body }) => {
    const { items } = JSON.parse(body.messages[0].content);
    sizes.push(items.length);
    if (items.length > 12) return { stop_reason: 'max_tokens' };
    return messagesResponse(items.map(({ id }) => ({ id, text: '标签' })));
  });
  const { revision } = await app.state();
  for (const prefix of ['Title', 'Label']) {
    const items = Array.from('abcdefghijklmnopqrstuvwx', letter => ({ ...item, source: `${prefix} ${letter}` }));
    const result = await app.send({ type: 'translate', items, revision }, tab);
    assert.ok(result.items.every(row => row.target === '标签'));
  }
  assert.deepEqual(sizes, [24, 12, 12, 12, 12]);

  await app.save({ provider: 'minimax', model: 'another-model', apiKey: 'test-key' });
  const current = await app.state();
  const items = Array.from('abcdefghijklmnopqrstuvwx', letter => ({ ...item, source: `Other ${letter}` }));
  await app.send({ type: 'translate', items, revision: current.revision }, tab);
  assert.deepEqual(sizes.slice(-3), [24, 12, 12]);
});

test('larger batches include all matching custom glossary entries', async () => {
  const items = [];
  const matchedTerms = {};
  for (const letter of 'abcdefghijklmnopqrstuv') {
    const terms = [`ReadX ${letter} alpha`, `ReadX ${letter} beta`];
    for (const term of terms) matchedTerms[term] = `术语 ${term}`;
    items.push({ ...item, source: `Compare ${terms.join(' and ')}` });
  }
  const app = worker({ modelConfig: { apiKey: 'test-key' },
    customDictionary: { ...matchedTerms, Unused: '无关词条' } });
  const { revision } = await app.state();
  const result = await app.send({ type: 'translate', items, revision }, tab);
  assert.ok(result.items.every(row => row.target === '示例'));
  assert.equal(app.requests.length, 1);
  const { glossary } = JSON.parse(app.requests[0].body.messages[0].content);
  assert.deepEqual(glossary, matchedTerms);
});

test('a provider rejecting the higher output limit falls back for the active model', async () => {
  const app = worker({}, ['https://api.openai.com/*']);
  await app.save({ provider: 'openai', model: 'limited-model', apiKey: 'test-key' });
  app.setHTTPError(({ body }) => {
    if (body.model === 'limited-model' && body.max_completion_tokens > 4096) {
      return { status: 400, body: {
        error: { param: 'max_completion_tokens', message: 'Expected a value less than or equal to 4096.' }
      } };
    }
  });
  assert.equal((await app.translate()).items[0].target, '示例');
  assert.deepEqual(app.requests.map(({ body }) => body.max_completion_tokens), [8192, 4096]);
  assert.deepEqual(app.requests[0].body.messages, app.requests[1].body.messages);

  const { revision } = await app.state();
  const items = Array.from('abcdefghijklmnopqrst', letter => ({
    ...item, source: `Row ${letter} ${'English sentence. '.repeat(70)}`
  }));
  const result = await app.send({ type: 'translate', items, revision }, tab);
  assert.ok(result.items.every(row => row.target === '示例'));
  const later = app.requests.slice(2);
  assert.ok(later.every(({ body }) => body.max_completion_tokens === 4096));
  assert.ok(JSON.parse(later[0].body.messages.at(-1).content).items.length < 8);

  await app.save({ provider: 'openai', model: 'wide-model' });
  assert.equal((await app.translate()).items[0].target, '示例');
  assert.equal(app.requests.at(-1).body.max_completion_tokens, 8192);
});

test('unrelated bad requests do not lower the output limit or retry', async () => {
  const app = worker({ modelConfig: { apiKey: 'test-key' } });
  const providerMessage = 'Unknown model. Private gateway detail.';
  app.setHTTPError(() => ({ status: 400, body: { error: { message: providerMessage } } }));
  const { error, diagnostic } = (await app.translate()).items[0];
  assert.equal(error, 'HTTP_400');
  assert.equal(diagnostic.attempts[0].httpStatus, 400);
  assert.equal(diagnostic.attempts[0].reason, 'HTTP_400');
  assert.ok(!JSON.stringify(diagnostic).includes(providerMessage));
  assert.deepEqual(app.requests.map(({ body }) => body.max_tokens), [8192]);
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
    assert.equal(request.body[preset.tokenLimit || 'max_tokens'], 8192);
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
