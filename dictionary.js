(() => {
  const englishWords = new Set([
    'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'have', 'in', 'is',
    'of', 'on', 'or', 'the', 'to', 'with', 'you', 'your', 'yes', 'no',
    'access', 'account', 'back', 'cancel', 'changes', 'check', 'clear', 'click', 'close',
    'create', 'delete', 'edit', 'help', 'home', 'learn', 'loading', 'more', 'new', 'next',
    'open', 'previous', 'results', 'save', 'search', 'settings', 'submit',
    "don't", "can't", "won't", "isn't", "aren't", "doesn't", "didn't", "couldn't",
    "shouldn't", "wouldn't", "i'm", "i've", "i'll", "you're", "you'll", "you've",
    "we've", "it's", "that's", "there's", "here's", "what's", "let's"
  ]);
  globalThis.READX_LOOKS_ENGLISH = text => {
    const normalized = text.replace(/[’‘]/g, "'").replace(/[“”]/g, '"');
    if (/[^\x00-\x7F]/.test(normalized)) return false;
    const words = normalized.toLowerCase().match(/[a-z]+(?:'[a-z]+)*/g) || [];
    // One borrowed word like "account" is weak evidence in a longer label.
    if (words.length === 1) return englishWords.has(words[0]);
    return words.filter(word => englishWords.has(word)).length >= 2;
  };
})();

globalThis.READX_DICTIONARY = Object.freeze({
  "Save": "保存",
  "Cancel": "取消",
  "Settings": "设置",
  "Search": "搜索",
  "Next": "下一步",
  "Previous": "上一步",
  "Close": "关闭"
});

globalThis.READX_ERROR_TEXT = Object.freeze({
  NOT_CONFIGURED: '请先在设置中保存所选供应商的 API Key。',
  AUTH_OR_NETWORK_BLOCKED: '接口拒绝访问，请检查密钥、账户权限或公司网络策略。',
  NETWORK_ERROR: '无法连接翻译接口，请检查网络后重试。',
  RATE_LIMIT: '翻译请求太频繁，请稍后重试。',
  TIMEOUT: '翻译请求超时，请稍后重试。',
  BATCH_TIMEOUT: '部分请求超时。可重试未完成的段落。',
  TIMEOUT_DEFERRED: '接口超时后翻译已暂停，这些段落尚未发送。可点击重试继续。',
  INVALID_RESPONSE: '模型未返回可读取的译文。请在设置中检查连接，或更换模型后重试。',
  INVALID_TRANSLATION: '部分译文缺失或未能保留原文中的数字、占位符等内容。可重试未完成的段落。',
  TRUNCATED: '模型输出被截断，请重试。',
  INVALID_ENDPOINT: '请输入所选协议的完整 HTTPS 请求地址。',
  API_PERMISSION_REQUIRED: '请在设置中保存配置，并允许 ReadX 访问该接口域名。',
  CACHE_WRITE_FAILED: '未能保存译文缓存，请重试。',
  SETTINGS_CHANGED: '模型配置已更改，请重试。',
  OVERFLOW: '待翻译内容较多，部分文字未入队。重试可继续翻译剩余内容。'
});
globalThis.READX_ERROR_MESSAGE = code => Object.hasOwn(globalThis.READX_ERROR_TEXT, code)
  ? globalThis.READX_ERROR_TEXT[code]
  : /^HTTP_5\d\d$/.test(code) ? '翻译服务暂时不可用，请稍后重试。'
    : /^HTTP_\d{3}$/.test(code) ? '翻译接口未接受请求，请检查模型配置或稍后重试。'
      : '操作未完成，请稍后重试。';
