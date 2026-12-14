const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

// Only the DOM surface used by the content script is needed for this fixture.
function element(tag, elements = []) {
  const attributes = new Map();
  const events = new Map();
  const node = {
    tag,
    nodeType: 1, isConnected: true, hidden: false,
    closest: () => null, matches: () => false,
    getAttribute: name => attributes.get(name) ?? null,
    setAttribute: (name, value) => attributes.set(name, value),
    removeAttribute: name => attributes.delete(name),
    append() {}, prepend() {}, replaceChildren() {}, toggleAttribute() {}, after() {},
    select() { this.selected = true; },
    addEventListener: (type, handler) => events.set(type, handler),
    click: () => events.get('click')(),
    attachShadow: () => element()
  };
  elements.push(node);
  return node;
}

function page({ failure, clipboard = true } = {}) {
  const paragraph = element();
  paragraph.setAttribute('title', 'Read more');
  const text = { nodeType: 3, isConnected: true, parentElement: paragraph, nodeValue: 'Hello world' };
  const requests = [];
  const elements = [];
  const copied = [];
  const starts = [];
  let revision = 'first';
  let onMessage;
  let finished;
  const ctx = vm.createContext({
    console, crypto, performance,
    navigator: clipboard ? { clipboard: { writeText: async value => copied.push(value) } } : {},
    // Timers and mutation callbacks are unnecessary for this synchronous page fixture.
    setTimeout() {}, clearTimeout() {}, setInterval() {},
    location: { hostname: 'example.com', pathname: '/', search: '', hash: '' },
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3 },
    NodeFilter: { SHOW_ELEMENT: 1, SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
    MutationObserver: class { observe() {} disconnect() {} },
    CSSStyleSheet: class { replaceSync() {} },
    window: { addEventListener() {} },
    document: {
      body: element(), createElement: tag => element(tag, elements), addEventListener() {},
      createTreeWalker() {
        const nodes = [paragraph, text];
        return { currentNode: null, nextNode() { this.currentNode = nodes.shift(); return Boolean(this.currentNode); } };
      }
    },
    READX_DICTIONARY: {},
    READX_ERROR_MESSAGE: code => code,
    READX_ENGINE: {
      eligible: source => /[a-z]/i.test(source),
      start: (...args) => starts.push(args), stop() {}, clearMemory() {},
      translate: async source => {
        requests.push({ revision, source });
        if (failure) return failure;
        return { target: revision === 'first' ? '旧译文' : '新译文' };
      }
    },
    chrome: { runtime: {
      getManifest: () => ({ version: '2.2.0' }),
      onMessage: { addListener: handler => { onMessage = handler; } },
      sendMessage: async message => {
        if (message.type === 'state:read') return { configured: true, revision, enabled: false, targetLanguage: 'zh-CN' };
        if (message.type === 'status:report' && ['done', 'error'].includes(message.state)) finished?.(message);
      }
    } }
  });
  vm.runInContext(readFileSync(resolve(__dirname, '..', 'content.js'), 'utf8'), ctx);
  function send(message) { onMessage(message, {}, () => {}); }
  function run(message) {
    const done = new Promise(resolve => { finished = resolve; });
    send(message);
    return done;
  }
  return {
    text, paragraph, requests, elements, copied, starts, send, run,
    changeProvider() {
      revision = 'second';
      send({ type: 'page:invalidate', clearCache: true, before: Date.now() + 1 });
    }
  };
}

test('global enable translates the page and disable restores it', async () => {
  const app = page();
  await app.run({ type: 'page:enable' });
  assert.equal(app.text.nodeValue, '旧译文');
  assert.equal(app.paragraph.getAttribute('title'), '旧译文');
  assert.deepEqual(app.starts[0], ['first', 'zh-CN']);

  app.send({ type: 'page:disable' });
  assert.equal(app.text.nodeValue, 'Hello world');
  assert.equal(app.paragraph.getAttribute('title'), 'Read more');
});

test('retry translates text and attributes again after a provider change', async () => {
  const app = page();
  await app.run({ type: 'page:toggle', canStart: true });
  assert.equal(app.text.nodeValue, '旧译文');
  assert.equal(app.paragraph.getAttribute('title'), '旧译文');
  assert.equal(app.requests.length, 2);

  await app.run({ type: 'retry' });
  assert.equal(app.requests.length, 2);
  app.changeProvider();
  await app.run({ type: 'retry' });
  assert.equal(app.requests.length, 4);
  assert.deepEqual(app.requests.slice(2), [
    { revision: 'second', source: 'Read more' },
    { revision: 'second', source: 'Hello world' }
  ]);
  assert.equal(app.text.nodeValue, '新译文');
  assert.equal(app.paragraph.getAttribute('title'), '新译文');

  app.send({ type: 'page:toggle' });
  assert.equal(app.text.nodeValue, 'Hello world');
  assert.equal(app.paragraph.getAttribute('title'), 'Read more');
});

test('provider retry preserves page edits made since the previous translation', async () => {
  const app = page();
  await app.run({ type: 'page:toggle', canStart: true });
  app.changeProvider();
  app.text.nodeValue = 'Changed by the page';
  await app.run({ type: 'retry' });
  assert.equal(app.requests.at(-1).source, 'Changed by the page');
  app.send({ type: 'page:toggle' });
  assert.equal(app.text.nodeValue, 'Changed by the page');
});

test('copying an error exports one diagnostic per batch and has a manual fallback', async () => {
  const failure = { error: 'TRUNCATED', diagnostic: { id: 'batch-id', provider: 'minimax',
    model: 'MiniMax-M3', attempts: [{ items: 2, maxTokens: 8192, reason: 'OUTPUT_TRUNCATED' }] } };
  for (const clipboard of [true, false]) {
    const app = page({ failure, clipboard });
    const status = await app.run({ type: 'page:toggle', canStart: true });
    assert.equal(status.code, 'TRUNCATED');
    const button = app.elements.find(node => node.tag === 'button' && node.textContent === '复制诊断');
    await button.click();
    const field = app.elements.find(node => node.tag === 'textarea');
    if (clipboard) assert.equal(button.textContent, '已复制');
    else assert.ok(field.readOnly && field.selected);
    const report = app.copied[0] || field.value;
    const data = JSON.parse(report.split('\n').slice(1).join('\n'));
    assert.deepEqual(data.errors, { TRUNCATED: 2 });
    assert.equal(data.batches.length, 1);
    assert.equal(data.batches[0].attempts[0].reason, 'OUTPUT_TRUNCATED');
    assert.doesNotMatch(report, /Hello world|Read more|example\.com|batch-id/);
  }
});
