const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

// Only the DOM surface used by the content script is needed for this fixture.
function element() {
  const attributes = new Map();
  return {
    nodeType: 1, isConnected: true, hidden: false,
    closest: () => null, matches: () => false,
    getAttribute: name => attributes.get(name) ?? null,
    setAttribute: (name, value) => attributes.set(name, value),
    removeAttribute: name => attributes.delete(name),
    append() {}, prepend() {}, replaceChildren() {}, toggleAttribute() {}, addEventListener() {},
    attachShadow: () => element()
  };
}

function page() {
  const paragraph = element();
  paragraph.setAttribute('title', 'Read more');
  const text = { nodeType: 3, isConnected: true, parentElement: paragraph, nodeValue: 'Hello world' };
  const requests = [];
  let revision = 'first';
  let onMessage;
  let finished;
  const ctx = vm.createContext({
    console, crypto, performance,
    // Timers and mutation callbacks are unnecessary for this synchronous page fixture.
    setTimeout() {}, clearTimeout() {}, setInterval() {},
    location: { hostname: 'example.com', pathname: '/', search: '', hash: '' },
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3 },
    NodeFilter: { SHOW_ELEMENT: 1, SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
    MutationObserver: class { observe() {} disconnect() {} },
    CSSStyleSheet: class { replaceSync() {} },
    window: { addEventListener() {} },
    document: {
      body: element(), createElement: element, addEventListener() {},
      createTreeWalker() {
        const nodes = [paragraph, text];
        return { currentNode: null, nextNode() { this.currentNode = nodes.shift(); return Boolean(this.currentNode); } };
      }
    },
    READX_DICTIONARY: {},
    READX_ENGINE: {
      eligible: source => /[a-z]/i.test(source),
      start() {}, stop() {}, clearMemory() {},
      translate: async source => {
        requests.push({ revision, source });
        return { target: revision === 'first' ? '旧译文' : '新译文' };
      }
    },
    chrome: { runtime: {
      onMessage: { addListener: handler => { onMessage = handler; } },
      sendMessage: async message => {
        if (message.type === 'state:read') return { configured: true, revision };
        if (message.type === 'status:report' && message.state === 'done') finished?.();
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
    text, paragraph, requests, send, run,
    changeProvider() {
      revision = 'second';
      send({ type: 'page:invalidate', clearCache: true, before: Date.now() + 1 });
    }
  };
}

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
