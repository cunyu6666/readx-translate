(() => {
  'use strict';
  if (globalThis.__readxLoaded) return;
  globalThis.__readxLoaded = true;
  const attributes = ['placeholder', 'title', 'aria-label', 'alt'];
  const isDevin = location.hostname === 'app.devin.ai';
  // Reading pages include prose; Devin keeps authored content in its original language.
  const excluded = 'script,style,noscript,template,textarea,input,pre,code,kbd,samp,svg,math,[contenteditable]:not([contenteditable="false"]),[translate="no"],.notranslate,.monaco-editor,.cm-editor,[data-readx-ignore],[data-devin-zh-ignore]'
    + (isDevin ? ',.prose,.markdown,[data-message-author-role]' : '');
  const textRecords = new Map();
  const attributeRecords = new Map();
  let enabled = false;
  let dictionary = new Map();
  let pending = new Set();
  let timer = null;
  let epoch = 0;
  const engine = globalThis.READX_ENGINE;
  let translationRevision;

  function contextFor(element) {
    const nav = element?.closest('nav,aside,[role="navigation"],[aria-label="Session navigation"]');
    const isLinear = location.hostname === 'linear.app' || location.hostname.endsWith('.linear.app');
    if (nav) return isLinear ? 'linear:navigation' : 'global:navigation';
    const region = element?.closest('[role="dialog"],[role="alertdialog"]') ? 'dialog' : element?.closest('button,[role="button"],input,select,textarea') ? 'control' : 'page';
    if (isDevin) {
      const segments = location.pathname.split('/');
      const page = ['security','review','wiki','customize','automations','settings','sessions'].find(route => segments.includes(route)) || 'workspace';
      return `${page}:${region}`;
    }
    return `${isLinear ? 'linear' : 'global'}:${region}`;
  }
  let scan = null;
  function blocked(element) {
    return !element || Boolean(element.closest(excluded));
  }
  function segment(current, context, valid, apply) {
    if (!current) return;
    const core = current.trim();
    const source = core.replace(/\s+/g, ' ');
    const local = current.length <= 1500 ? dictionary.get(source) : undefined;
    if (local === undefined && !engine.eligible(source)) return;
    const request = epoch;
    const batch = scan;
    if (batch) batch.total++;
    const result = local === undefined ? engine.translate(source, context) : Promise.resolve({ target: local });
    const settled = result.then(({ target, error, diagnostic }) => {
      if (!isCurrent(request)) return;
      if (valid()) {
        if (error === 'SETTINGS_CHANGED') { cancel(); return; }
        if (target !== undefined) {
          const translated = current.replace(core, () => target);
          if (translated !== current) apply(translated);
          if (batch) batch.success++;
          else if (pageStatus.state === 'empty') publish('done');
        } else if (error) {
          if (batch) {
            batch.failed++;
            batch.errors[error] = (batch.errors[error] || 0) + 1;
            if (diagnostic && !batch.diagnostics.has(diagnostic.id)) {
              batch.diagnostics.set(diagnostic.id, diagnostic);
              if (batch.diagnostics.size > 8) batch.diagnostics.delete(batch.diagnostics.keys().next().value);
            }
            if (!batch.code || batch.code === 'OVERFLOW' ||
                (error === 'TIMEOUT' && ['BATCH_TIMEOUT', 'TIMEOUT_DEFERRED'].includes(batch.code)) ||
                (batch.code === 'INVALID_TRANSLATION' && error !== 'OVERFLOW')) batch.code = error;
          } else if (!pageStatus.code) {
            showFailure({ code: error, failed: 1, errors: { [error]: 1 },
              diagnostics: diagnostic ? new Map([[diagnostic.id, diagnostic]]) : new Map() }, hasTranslations());
          }
        }
      }
      if (batch) { batch.settled++; updateProgress(batch); }
    });
    if (batch) batch.jobs.push(settled);
  }
  function updateText(node) {
    if (blocked(node.parentElement)) return;
    const current = node.nodeValue;
    if (current === textRecords.get(node)?.translated) return;
    textRecords.delete(node);
    const context = contextFor(node.parentElement);
    segment(current, context, () => node.isConnected && node.nodeValue === current &&
      !blocked(node.parentElement) && contextFor(node.parentElement) === context, translated => {
      textRecords.set(node, { original: current, translated });
      node.nodeValue = translated;
    });
  }
  function attributesBlocked(element) {
    // Placeholder hints can be translated without touching input values.
    return element.matches('textarea,input')
      ? Boolean(element.parentElement?.closest(excluded) || element.closest('[translate="no"],.notranslate,[data-readx-ignore],[data-devin-zh-ignore]'))
      : blocked(element);
  }
  function updateAttributes(element) {
    if (attributesBlocked(element)) return;
    for (const name of attributes) {
      const current = element.getAttribute(name);
      const records = attributeRecords.get(element);
      if (current === records?.get(name)?.translated) continue;
      records?.delete(name);
      const context = contextFor(element);
      segment(current, context, () => element.isConnected && element.getAttribute(name) === current &&
        !attributesBlocked(element) && contextFor(element) === context, translated => {
        if (!attributeRecords.has(element)) attributeRecords.set(element, new Map());
        attributeRecords.get(element).set(name, { original: current, translated });
        element.setAttribute(name, translated);
      });
    }
  }
  function walk(root) {
    if (!root.isConnected) return;
    if (root.nodeType === Node.TEXT_NODE) { updateText(root); return; }
    if (root.nodeType !== Node.ELEMENT_NODE || blocked(root)) {
      if (root.nodeType === Node.ELEMENT_NODE && root.matches('textarea,input')) updateAttributes(root);
      return;
    }
    updateAttributes(root);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (node.nodeType === Node.ELEMENT_NODE && blocked(node)) {
          if (node.matches('textarea,input')) updateAttributes(node);
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.nodeType === Node.TEXT_NODE) updateText(node);
      else updateAttributes(node);
    }
  }
  function prune() {
    for (const node of textRecords.keys()) if (!node.isConnected) textRecords.delete(node);
    for (const node of attributeRecords.keys()) if (!node.isConnected) attributeRecords.delete(node);
  }
  function flush() {
    timer = null;
    if (!enabled) { pending.clear(); return; }
    const roots = [...pending];
    pending.clear();
    const pendingRoots = new Set(roots);
    for (const root of roots) {
      // A pending ancestor already covers this subtree.
      let ancestor = root.parentNode;
      while (ancestor && !pendingRoots.has(ancestor)) ancestor = ancestor.parentNode;
      if (!ancestor) walk(root);
    }
    prune();
  }
  function schedule(node) {
    if (blocked(node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement) &&
        !node.matches?.('textarea,input')) return;
    pending.add(node);
    if (!scan && timer === null) timer = setTimeout(flush, 60);
  }
  const observer = new MutationObserver(mutations => {
    if (!enabled) return;
    for (const mutation of mutations) {
      if (mutation.type === 'characterData') {
        const record = textRecords.get(mutation.target);
        if (!record || mutation.target.nodeValue !== record.translated) schedule(mutation.target);
      } else if (mutation.type === 'attributes') {
        const record = attributeRecords.get(mutation.target)?.get(mutation.attributeName);
        if (!record || mutation.target.getAttribute(mutation.attributeName) !== record.translated) schedule(mutation.target);
      } else {
        for (const node of mutation.addedNodes) schedule(node);
        if (mutation.removedNodes.length) prune();
      }
    }
  });
  function restore() {
    observer.disconnect();
    if (timer !== null) clearTimeout(timer);
    timer = null;
    pending.clear();
    for (const [node, record] of textRecords) {
      if (node.isConnected && node.nodeValue === record.translated) node.nodeValue = record.original;
    }
    for (const [element, records] of attributeRecords) {
      if (!element.isConnected) continue;
      for (const [name, record] of records) {
        if (element.getAttribute(name) === record.translated) element.setAttribute(name, record.original);
      }
    }
    textRecords.clear();
    attributeRecords.clear();
  }
  let activated = false;
  let runStarted = 0;
  const route = () => location.pathname + location.search + (/^#!?\//.test(location.hash) ? location.hash : '');
  let lastRoute = route();
  // getRandomValues also works on ordinary, non-secure HTTP pages.
  const newSource = () => Array.from(crypto.getRandomValues(new Uint8Array(18)), byte => byte.toString(16).padStart(2, '0')).join('');
  let sourceToken = newSource();
  let pageStatus = { state: 'idle', sequence: 0 };
  let lastIssue = null;
  const isCurrent = request => activated && request === epoch && route() === lastRoute;
  const hasTranslations = () => textRecords.size > 0 || [...attributeRecords.values()].some(records => records.size);

  function publish(state, { code, keepIssue = false } = {}) {
    if (code || !keepIssue) lastIssue = code || null;
    pageStatus = { type: 'status:report', sequence: pageStatus.sequence + 1, state, code, keepIssue };
    chrome.runtime.sendMessage(pageStatus).catch(() => {});
  }

  let toast, toastView, title, detail, actions, progress, toastTimer;
  let dismissed = false;
  function hideToast() {
    clearTimeout(toastTimer);
    if (toast) toast.hidden = true;
  }
  function makeToast() {
    toast = document.createElement('div');
    toast.setAttribute('data-readx-ignore', '');
    toast.setAttribute('translate', 'no');
    toast.className = 'notranslate';
    toast.hidden = true;
    const root = toast.attachShadow({ mode: 'closed' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`
      :host{all:initial!important;position:fixed!important;right:24px!important;bottom:24px!important;z-index:2147483647!important;width:min(350px,calc(100vw - 48px))!important;pointer-events:none!important}
      :host([hidden]){display:none!important}
      @media(max-width:430px){:host{right:16px!important;bottom:16px!important;width:calc(100vw - 32px)!important}}
      section{box-sizing:border-box;pointer-events:auto;padding:16px 18px;border:1px solid #e8e6dc;border-radius:14px;background:#faf9f5;color:#141413;box-shadow:0 10px 30px #14141324;font:13px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
      [data-issue]{border-color:#ebcfb9;border-left:3px solid #d97757}p{margin:0}.title{font:500 16px/1.4 ui-serif,Georgia,"Songti SC","Noto Serif CJK SC","Source Han Serif SC",serif;color:#141413}[data-issue] .title{color:#8a4b1f}.detail{margin-top:4px;color:#5e5d59}
      progress{appearance:none;display:block;width:100%;height:3px;margin:12px 0 0;border:0;border-radius:3px;overflow:hidden;background:#e8e6dc}progress[hidden]{display:none}progress::-webkit-progress-bar{background:#e8e6dc}progress::-webkit-progress-value{background:#d97757}progress:indeterminate{background:linear-gradient(90deg,#e8e6dc 0 33%,#d97757 33% 63%,#e8e6dc 63%)}
      .actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:12px;color:#73726c}button{font-family:inherit;font-size:12px;font-weight:600;line-height:1.4;border:1px solid #d1cfc5;border-radius:8px;padding:6px 11px;cursor:pointer;color:#141413;background:transparent}button:hover{background:#f0eee6}button:first-child:not(:only-child){color:#faf9f5;background:#141413;border-color:#141413}button:focus-visible{outline:2px solid #d97757;outline-offset:2px}
      textarea{box-sizing:border-box;width:100%;min-height:100px;margin-top:8px;padding:6px;border:1px solid #d1cfc5;border-radius:6px;background:#fff;color:#141413;font:12px monospace}
    `);
    root.adoptedStyleSheets = [sheet];
    toastView = document.createElement('section');
    const live = document.createElement('div');
    live.setAttribute('role', 'status');
    live.setAttribute('aria-live', 'polite');
    live.setAttribute('aria-atomic', 'true');
    title = document.createElement('p'); title.className = 'title';
    detail = document.createElement('p'); detail.className = 'detail';
    live.append(title, detail);
    progress = document.createElement('progress'); progress.setAttribute('aria-label', '首轮翻译段落处理进度');
    actions = document.createElement('div'); actions.className = 'actions';
    toastView.append(live, progress, actions);
    root.append(toastView);
    (document.body || document.documentElement).append(toast);
  }
  function toastButton(label, run) {
    const button = document.createElement('button');
    button.type = 'button'; button.textContent = label;
    button.addEventListener('click', () => run(button));
    actions.append(button);
  }
  async function copyDiagnostic(button, report) {
    try {
      await navigator.clipboard.writeText(report);
      if (button.isConnected) button.textContent = '已复制';
    } catch {
      if (!button.isConnected) return;
      const field = document.createElement('textarea');
      field.readOnly = true;
      field.value = report;
      field.setAttribute('aria-label', 'ReadX 诊断信息');
      // Keep the selection inside the closed shadow root.
      button.after(field);
      field.select();
      let copied = false;
      try { copied = Boolean(document.execCommand?.('copy')); } catch { /* Offer manual copying below. */ }
      if (copied) {
        field.remove();
        button.textContent = '已复制';
        button.focus();
      } else {
        button.textContent = '请手动复制';
        button.disabled = true;
      }
    }
  }
  function dismissToast() { dismissed = true; hideToast(); }
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && toast && !toast.hidden && !event.defaultPrevented) dismissToast();
  });
  function showToast(heading, description, { working = false, report, duration = 0 } = {}) {
    if (dismissed) return;
    if (!toast?.isConnected) makeToast();
    clearTimeout(toastTimer);
    toast.hidden = false;
    toastView.toggleAttribute('data-issue', Boolean(report));
    title.textContent = heading; detail.textContent = description;
    progress.hidden = !working; progress.removeAttribute('value');
    progress.setAttribute('aria-label', '首轮翻译段落处理进度');
    actions.replaceChildren();
    if (report) {
      toastButton('重试', () => start('retry'));
      toastButton('复制诊断', button => copyDiagnostic(button, report));
      toastButton('打开设置', () => {
        const current = pageStatus.sequence;
        chrome.runtime.sendMessage({ type: 'settings:open', source: sourceToken }).then(reply => {
          if (!reply?.ok) throw new Error();
        }).catch(() => { if (pageStatus.sequence === current) detail.textContent = '未能打开设置。请右键点击 ReadX 图标，再选择「ReadX 设置」。'; });
      });
    }
    toastButton('关闭', dismissToast);
    if (duration) toastTimer = setTimeout(hideToast, duration);
  }
  function updateProgress(batch, force = false) {
    if (!batch.visible || !toast?.isConnected || toast.hidden || !batch.total) return;
    const now = performance.now();
    if (!force && now - batch.updated < 200) return;
    batch.updated = now;
    progress.max = batch.total; progress.value = batch.settled;
    progress.setAttribute('aria-valuetext', `已处理 ${batch.settled} / ${batch.total} 段`);
    batch.counter.textContent = `已处理 ${batch.settled} / ${batch.total} 段`;
  }
  function stop({ original = false, clearCache = false } = {}) {
    epoch++; enabled = false; scan = null;
    observer.disconnect(); clearTimeout(timer); timer = null; pending.clear();
    engine.stop({ clearCache });
    if (original) restore();
  }
  function cancel(clearCache = false) {
    const show = !dismissed && Boolean(scan?.visible || (pageStatus.state === 'working' && toast && !toast.hidden));
    stop({ clearCache });
    if (pageStatus.state !== 'working') return;
    publish('cancelled', { keepIssue: true });
    hideToast();
    if (show) showToast('翻译已取消', '已翻译的内容仍保留；可从工具栏右键菜单重试，或点击图标恢复原文。', { duration: 3000 });
  }
  async function start(mode = 'initial') {
    if (!activated) return;
    const visible = mode === 'initial' || mode === 'retry';
    const retry = mode === 'retry';
    stop({ original: !retry });
    hideToast(); dismissed = false;
    const request = epoch;
    runStarted = Date.now();
    // Count occurrences in this synchronous scan: one text node or whitelisted attribute per segment.
    const batch = { visible, total: 0, settled: 0, success: 0, failed: 0, updated: 0, jobs: [],
      errors: {}, diagnostics: new Map() };
    scan = batch;
    publish('working', { keepIssue: retry || mode === 'dictionary' });
    if (visible) {
      showToast(retry ? '正在重试…' : '正在翻译…', '再次点击工具栏 ReadX 图标，可取消并恢复原文。', { working: true });
      progress.removeAttribute('aria-valuetext');
      batch.counter = document.createElement('span');
      batch.counter.setAttribute('aria-hidden', 'true');
      actions.prepend(batch.counter);
    }
    try {
      const settings = await chrome.runtime.sendMessage({ type: 'state:read' });
      if (!isCurrent(request)) return;
      if (!settings || settings.error) throw new Error();
      if (!settings.configured && retry) { batch.code = 'NOT_CONFIGURED'; finish(batch, retry); return; }
      if (!document.body && document.readyState === 'loading') {
        await new Promise(resolve => document.addEventListener('DOMContentLoaded', resolve, { once: true }));
      }
      if (!isCurrent(request)) return;
      if (document.body) {
        if (retry && translationRevision !== settings.revision) restore();
        translationRevision = settings.revision;
        dictionary = new Map(settings.targetLanguage === 'zh-CN' ? Object.entries(globalThis.READX_DICTIONARY) : []);
        for (const [source, target] of Object.entries(settings.customDictionary || {})) {
          if (typeof target === 'string' && source.trim() && target.trim()) dictionary.set(source.trim().replace(/\s+/g, ' '), target.trim());
        }
        enabled = true;
        engine.start(settings.revision, settings.targetLanguage || 'zh-CN');
        observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: attributes });
        walk(document.body);
        updateProgress(batch, true);
        await Promise.all(batch.jobs);
      }
      if (isCurrent(request)) finish(batch, retry);
    } catch {
      if (isCurrent(request)) { batch.code = 'NETWORK_ERROR'; finish(batch, retry); }
    }
  }
  function showFailure(batch, partial) {
    publish(partial ? 'partial' : 'error', { code: batch.code });
    const heading = partial ? '部分翻译未完成' : '翻译未完成';
    const count = batch.failed ? ` · ${batch.failed} 段待重试` : '';
    const unsent = batch.errors.TIMEOUT_DEFERRED;
    const description = globalThis.READX_ERROR_MESSAGE(batch.code) +
      (unsent && batch.code !== 'TIMEOUT_DEFERRED' ? `另有 ${unsent} 段尚未发送。` : '');
    const version = chrome.runtime.getManifest().version;
    const report = JSON.stringify({
      version, status: partial ? 'partial' : 'error', error: batch.code,
      segments: { scanned: batch.total, translated: batch.success, failed: batch.failed },
      errors: batch.errors, batches: [...batch.diagnostics.values()].map(({ provider, model, attempts }) => ({ provider, model, attempts }))
    }, null, 2);
    showToast(heading + count, description, { report: `ReadX 诊断\n${report}` });
  }
  function finish(batch, retry) {
    scan = null;
    if (enabled && pending.size && timer === null) timer = setTimeout(flush, 60);
    if (batch.code) {
      const partial = batch.success > 0 || hasTranslations();
      showFailure(batch, partial);
    } else {
      const done = batch.success > 0 || hasTranslations();
      publish(done ? 'done' : 'empty');
      const heading = batch.success ? `已翻译 ${batch.success} 段` : retry && done ? '重试完成' : '这个页面没有需要翻译的文字';
      if (batch.visible) showToast(heading, '再次点击工具栏 ReadX 图标，即可恢复原文。', { duration: done ? 4000 : 3000 });
    }
  }
  function syncRoute() {
    if (route() === lastRoute) return;
    lastRoute = route(); sourceToken = newSource();
    if (activated) start('route');
  }
  async function autoStart() {
    if (activated) return;
    let settings;
    try { settings = await chrome.runtime.sendMessage({ type: 'state:read' }); }
    catch { return; }
    if (!settings?.enabled || !settings.configured || activated) return;
    syncRoute();
    activated = true;
    start('auto');
  }
  chrome.runtime.onMessage.addListener((message, _sender, respond) => {
    if (message?.type === 'page:status') {
      respond({ current: route() === lastRoute && message.sequence === pageStatus.sequence });
      return;
    }
    if (message?.type === 'page:source') {
      respond({ valid: route() === lastRoute && message.source === sourceToken });
      return;
    }
    if (message?.type === 'page:enable') {
      if (!activated) {
        syncRoute();
        activated = true;
        start('auto');
      }
      respond({ ok: true });
    } else if (message?.type === 'page:disable') {
      if (activated) {
        activated = false;
        stop({ original: true });
        hideToast();
        dismissed = false;
        publish('restored');
      }
      respond({ ok: true });
    } else if (message?.type === 'page:toggle') {
      if (activated) {
        const working = pageStatus.state === 'working';
        activated = false; stop({ original: true });
        hideToast(); dismissed = false;
        publish(working ? 'cancelled' : 'restored');
        if (!working) showToast('已恢复原文', '再次点击 ReadX 图标可重新翻译。', { duration: 1500 });
        respond({ ok: true });
      } else if (message.canStart) {
        syncRoute(); activated = true; start(); respond({ ok: true });
      } else {
        syncRoute(); respond({ needsKey: true, source: sourceToken });
      }
    } else if (message?.type === 'retry') {
      const valid = activated && route() === lastRoute &&
        (!message.code || (pageStatus.state !== 'working' && message.code === lastIssue));
      if (valid) start('retry');
      respond({ ok: valid });
    } else if (message?.type === 'page:invalidate') {
      if (activated && runStarted <= message.before) cancel(Boolean(message.clearCache));
      else if (message.clearCache) engine.clearMemory();
      respond({ ok: true });
    } else if (message?.type === 'state:refresh') {
      if (activated && (enabled || scan)) { syncRoute(); start('dictionary'); }
      respond({ ok: true });
    }
  });
  // Avoid applying results to nodes reused by a new SPA route before the next scan.
  setInterval(syncRoute, 500);
  window.addEventListener('popstate', syncRoute);
  window.addEventListener('pagehide', () => {
    activated = false; stop({ original: true }); hideToast();
    sourceToken = newSource();
    pageStatus = { state: 'idle', sequence: pageStatus.sequence + 1 };
  });
  window.addEventListener('pageshow', () => { autoStart(); });
  autoStart();
})();
