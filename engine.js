(() => {
  'use strict';
  if (globalThis.READX_ENGINE) return;
  const MAX_BATCH_ITEMS = 24;
  const cache = new Map();
  const waiting = new Map();
  const failed = new Map();
  let paused = true;
  let generation = 0;
  let revision;
  let targetLanguage = 'zh-CN';
  let timer = null;
  let busy = false;
  let stoppedBy = null;
  function keyFor(source, context) { return JSON.stringify(['readx', context, source, targetLanguage, 'readx-web-3']); }
  const traditionalMarkers = /[簡體語譯為開啟頁麼點擊標籤關閉關設檢連線儲務鑰緩輸內對話產資權當預變數錯誤敗試網絡問題項臺灣後發現與時間會員檔選擇刪幫關於]/;
  const simplifiedMarkers = /[简体语译为开启页么点击标签关闭关设检连线储务钥缓输内对话产资权当预变数错误败试网络问题项台湾后发现与时间会认档选择删帮关]/;
  const englishWords = new Set(['a','an','and','are','as','at','back','be','by','cancel','check','clear','click','close','create','delete','edit','for','from','help','home','in','is','learn','loading','more','new','next','no','of','on','open','or','previous','save','search','settings','submit','the','to','with','yes','account','access','have','you','your','dont','cant','wont','isnt','arent','doesnt','didnt','couldnt','shouldnt','wouldnt','im','ive','ill','youre','youll','youve','weve','its','thats','theres','heres','whats','lets']);
  function looksEnglish(text) {
    const normalized = text.replace(/[’‘]/g, "'").replace(/[“”]/g, '"');
    if (/[^\x00-\x7F]/.test(normalized)) return false;
    const words = normalized.toLowerCase().replace(/([a-z])'([a-z])/g, '$1$2').match(/[a-z]+/g) || [];
    const matches = words.filter(word => englishWords.has(word)).length;
  return words.length === 1 ? matches === 1 : matches >= 2;
  }
  function eligible(text) {
    if (text.length < 2 || !/\p{L}/u.test(text) ||
        /https?:\/\/|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|\b(?:sk-|ghp_|github_pat_)[\w-]+|[A-Za-z0-9_-]{35,}/.test(text)) return false;
    if (!/^[\p{Script=Han}\p{P}\p{N}\p{Z}\s]+$/u.test(text)) {
      return targetLanguage !== 'en' || !looksEnglish(text);
    }
    if (targetLanguage === 'zh-CN') return traditionalMarkers.test(text);
    if (targetLanguage === 'zh-TW') return simplifiedMarkers.test(text);
    return true;
  }
  function partsFor(source) {
    const parts = [];
    while (source.length > 1500) {
      const boundary = source.lastIndexOf(' ', 1399);
      const end = boundary > 700 ? boundary + 1 : 1400;
      parts.push(source.slice(0, end));
      source = source.slice(end);
    }
    parts.push(source);
    return parts;
  }
  function schedule() { if (timer === null && !busy && !paused) timer = setTimeout(flush, 180); }
  async function flush() {
    timer = null;
    if (busy || paused) return;
    const group = [];
    for (const [key, job] of waiting) {
      if (group.length >= MAX_BATCH_ITEMS) break;
      group.push({ key, ...job });
    }
    if (!group.length) return;
    busy = true;
    const epoch = generation;
    let reply;
    try {
      reply = await chrome.runtime.sendMessage({ type: 'translate', revision,
        items: group.map(({ source, context }) => ({ source, context })) });
    } catch { /* Report a sanitized connection error below. */ }
    if (epoch !== generation) return;
    busy = false;
    for (let i = 0; i < group.length; i++) {
      const job = group[i];
      const row = reply?.items?.[i];
      if (row?.target && row.source === job.source && row.context === job.context) {
        cache.set(job.key, row.target); job.resolve({ target: row.target });
      } else {
        const error = row?.error || reply?.error || 'NETWORK_ERROR';
        const failure = row?.diagnostic ? { error, diagnostic: row.diagnostic } : { error };
        if (error !== 'INVALID_TRANSLATION' && error !== 'BATCH_TIMEOUT') {
          stoppedBy ||= error === 'TIMEOUT' ? { ...failure, error: 'TIMEOUT_DEFERRED' } : failure;
        }
        failed.set(job.key, failure); job.resolve(failure);
      }
      waiting.delete(job.key);
    }
    if (stoppedBy) {
      for (const [key, job] of waiting) { failed.set(key, stoppedBy); job.resolve(stoppedBy); }
      waiting.clear();
    } else if (waiting.size) schedule();
  }
  function enqueue(source, context) {
    if (paused || !eligible(source)) return Promise.resolve({});
    const key = keyFor(source, context);
    if (cache.has(key)) return Promise.resolve({ target: cache.get(key) });
    if (failed.has(key) || stoppedBy) return Promise.resolve(failed.get(key) || stoppedBy);
    if (waiting.has(key)) return waiting.get(key).promise;
    if (waiting.size >= 600) return Promise.resolve({ error: 'OVERFLOW' });
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    waiting.set(key, { source, context, promise, resolve }); schedule(); return promise;
  }
  globalThis.READX_ENGINE = {
    eligible(source) { return partsFor(source).some(part => eligible(part.trim())); },
    start(nextRevision, nextLanguage = 'zh-CN') {
      if (revision !== nextRevision || targetLanguage !== nextLanguage) cache.clear();
      revision = nextRevision;
      targetLanguage = nextLanguage;
      paused = false;
    },
    clearMemory() { cache.clear(); },
    stop({ clearCache = false } = {}) {
      paused = true; generation++; busy = false; failed.clear(); stoppedBy = null;
      if (clearCache) cache.clear();
      clearTimeout(timer); timer = null;
      for (const job of waiting.values()) job.resolve({});
      waiting.clear();
    },
    async translate(source, context) {
      if (source.length <= 1500) return enqueue(source, context);
      // A DOM segment is committed only if every eligible chunk has settled successfully.
      const results = await Promise.all(partsFor(source).map(async part => {
        const core = part.trim();
        const result = await enqueue(core, context);
        return { ...result, text: result.target ? part.replace(core, () => result.target) : part };
      }));
      const failure = results.find(result => result.error);
      if (failure) {
        const { error, diagnostic } = failure;
        return { error, diagnostic };
      }
      return results.some(result => result.target) ? { target: results.map(result => result.text).join('') } : {};
    }
  };
})();
