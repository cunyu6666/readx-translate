'use strict';
const editor = document.querySelector('#dictionary');
const save = document.querySelector('#save');
const status = document.querySelector('#status');
chrome.storage.local.get({ customDictionary: {} }).then(settings => {
  editor.value = Object.entries(settings.customDictionary || {}).map(([source, target]) => `${source} = ${target}`).join('\n');
  save.disabled = false;
  status.textContent = '打开网页，点击工具栏的 ReadX 图标开启翻译；开启后新页面会自动翻译。';
}).catch(() => { status.textContent = '读取设置失败，请重新打开设置。'; });
save.addEventListener('click', async () => {
  const customDictionary = Object.create(null);
  const lines = editor.value.split('\n');
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim();
    if (!line) continue;
    const separator = line.indexOf('=');
    if (separator <= 0 || !line.slice(separator + 1).trim()) {
      status.textContent = `第 ${index + 1} 行格式有误，请使用：原文 = 中文`;
      return;
    }
    const source = line.slice(0, separator).trim();
    const target = line.slice(separator + 1).trim();
    if (source.length > 1500 || target.length > 1500) {
      status.textContent = `第 ${index + 1} 行过长，请使用界面短语。`;
      return;
    }
    customDictionary[source] = target;
  }
  save.disabled = true;
  try {
    await chrome.storage.local.set({ customDictionary });
    status.textContent = `已保存 ${Object.keys(customDictionary).length} 条词条，应用到已开启翻译的页面`;
  } catch { status.textContent = '保存失败，请重试。'; }
  finally { save.disabled = false; }
});

const providers = globalThis.READX_PROVIDERS;
const targetLanguage = document.querySelector('#target-language');
const languageStatus = document.querySelector('#language-status');
const provider = document.querySelector('#provider');
const activeProvider = document.querySelector('#active-provider');
const endpoint = document.querySelector('#endpoint');
const endpointHint = document.querySelector('#endpoint-hint');
const model = document.querySelector('#model');
const keyInput = document.querySelector('#api-key');
const saveModel = document.querySelector('#save-model');
const checkModel = document.querySelector('#check-model');
const removeKey = document.querySelector('#remove-key');
const modelSection = document.querySelector('#model-section');
const modelStatus = document.querySelector('#model-status');
const validation = document.querySelector('#key-validation');
const returnEntry = document.querySelector('#return-entry');
const returnHint = document.querySelector('#return-hint');
const returnPage = document.querySelector('#return-page');
const params = new URLSearchParams(location.hash.slice(1));
const sourceTab = params.has('tab') ? Number(params.get('tab')) : null;
const source = params.get('source');
const hasSource = Number.isInteger(sourceTab) && Boolean(source);
let settings = null;
let busy = '';
let sourceRevision = 0;
const errorMessage = globalThis.READX_ERROR_MESSAGE;

for (const [id, preset] of Object.entries(providers.presets)) {
  provider.add(new Option(preset.label, id));
}

function feedback(text, tone = '') {
  modelStatus.dataset.tone = tone;
  modelStatus.textContent = text;
}
function resolvedEndpoint() {
  try { return providers.resolveEndpoint(provider.value, endpoint.value.trim()); }
  catch { return ''; }
}
function syncModelControls() {
  const id = provider.value;
  const preset = providers.presets[id];
  const profile = settings?.profiles[id];
  const savedKey = Boolean(profile?.hasKey);
  const target = resolvedEndpoint();
  const retainsKey = savedKey && target === profile.endpoint;
  const pendingChange = id !== settings?.activeProvider || model.value.trim() !== profile?.model ||
    !retainsKey || Boolean(keyInput.value.trim());
  const locked = !settings || Boolean(busy);
  const needsKey = Boolean(settings && !retainsKey && !keyInput.value.trim());
  validation.hidden = !needsKey;
  if (needsKey) keyInput.setAttribute('aria-invalid', 'true');
  else keyInput.removeAttribute('aria-invalid');
  saveModel.disabled = locked || needsKey || !target || !model.value.trim();
  saveModel.textContent = busy === 'save' ? '正在保存…' : id === settings?.activeProvider ? '保存模型配置' : '保存并启用';
  checkModel.disabled = locked || pendingChange;
  removeKey.disabled = locked || !savedKey;
  provider.disabled = keyInput.readOnly = model.readOnly = locked;
  targetLanguage.disabled = locked;
  endpoint.readOnly = locked || Boolean(preset.endpoint);
  keyInput.placeholder = retainsKey ? '已保存，留空保留现有密钥' : '粘贴所选服务商的 API Key';
  document.querySelector('#key-state').textContent = retainsKey ? '此服务商的密钥已保存。' :
    savedKey ? '此地址与已保存的地址不同，请填写对应的密钥。' : '尚未保存密钥。';
}
async function readModel() {
  const reply = await chrome.runtime.sendMessage({ type: 'config:read' });
  // A background worker from before multi-provider support replies without profiles.
  if (!reply || reply.error || !reply.profiles) throw new Error();
  return reply;
}
function renderUsage(reply) {
  document.querySelector('#cache-info').textContent = `语境缓存 ${reply.count} 条 · 翻译请求 ${reply.usage.calls} 次 · 输入 ${reply.usage.input} / 输出 ${reply.usage.output} tokens`;
}
function showProvider() {
  const id = provider.value;
  const preset = providers.presets[id];
  const profile = settings?.profiles[id];
  endpoint.value = profile?.endpoint || preset.endpoint;
  model.value = profile?.model || preset.model;
  keyInput.value = '';
  const example = preset.format === 'chat' ? 'https://api.example.com/v1/chat/completions' : 'https://api.example.com/v1/messages';
  endpoint.placeholder = preset.endpoint ? '' : example;
  endpointHint.hidden = Boolean(preset.endpoint);
  endpointHint.textContent = preset.endpoint ? '' : `完整 HTTPS 请求地址，例如 ${example}`;
  syncModelControls();
}
function renderSettings(reply, selected = reply.activeProvider) {
  settings = reply;
  targetLanguage.value = reply.targetLanguage || 'zh-CN';
  provider.value = selected;
  activeProvider.textContent = `当前服务商：${providers.presets[reply.activeProvider].label}`;
  showProvider();
  renderUsage(reply);
}
function showReturn(valid) {
  const hasKey = Boolean(settings?.profiles[settings.activeProvider]?.hasKey);
  returnEntry.hidden = !hasSource;
  returnPage.hidden = !hasKey || !valid;
  returnHint.textContent = valid
    ? hasKey ? '返回后请点击工具栏 ReadX 图标开启翻译。开启后，新页面会自动翻译。' : '保存后可返回原标签页，再点击工具栏 ReadX 图标。'
    : '原标签页已关闭或发生变化。请打开要翻译的网页，再点击工具栏 ReadX 图标。';
}
async function refreshSource() {
  if (!hasSource) return;
  const request = ++sourceRevision;
  const reply = await chrome.runtime.sendMessage({ type: 'source:check', tabId: sourceTab, source }).catch(() => null);
  if (request === sourceRevision) showReturn(reply?.ok === true);
}
returnPage.addEventListener('click', async () => {
  returnPage.disabled = true;
  ++sourceRevision;
  const reply = await chrome.runtime.sendMessage({ type: 'source:return', tabId: sourceTab, source }).catch(() => null);
  if (!reply?.ok) showReturn(false);
  returnPage.disabled = false;
});
if (hasSource) {
  window.addEventListener('focus', refreshSource);
  chrome.tabs.onUpdated.addListener((tabId, change) => { if (tabId === sourceTab && change.status) refreshSource(); });
  chrome.tabs.onRemoved.addListener(tabId => { if (tabId === sourceTab) refreshSource(); });
}
syncModelControls();
readModel().then(reply => {
  renderSettings(reply);
  if (reply.profiles[reply.activeProvider]?.hasKey && !hasSource) modelSection.open = false;
  refreshSource();
}).catch(() => feedback('读取模型配置失败。如果刚更新过 ReadX，请在 chrome://extensions 点击 ReadX 的「重新加载」，再打开设置。', 'error'));
for (const field of [endpoint, keyInput, model]) field.addEventListener('input', () => { feedback(''); syncModelControls(); });
provider.addEventListener('change', () => { feedback(''); showProvider(); });
targetLanguage.addEventListener('change', async () => {
  if (busy || !settings || targetLanguage.value === settings.targetLanguage) return;
  const selected = targetLanguage.value;
  busy = 'language';
  syncModelControls();
  languageStatus.dataset.tone = '';
  languageStatus.textContent = '正在保存目标语言…';
  try {
    const reply = await chrome.runtime.sendMessage({ type: 'preferences:save', targetLanguage: selected });
    if (!reply?.ok) throw new Error(reply?.error);
    settings = { ...settings, targetLanguage: selected };
    languageStatus.dataset.tone = 'saved';
    languageStatus.textContent = '目标语言已保存，已开启的页面会按新语言重新翻译。';
  } catch {
    targetLanguage.value = settings.targetLanguage || 'zh-CN';
    languageStatus.dataset.tone = 'error';
    languageStatus.textContent = '保存目标语言失败，请重试。';
  } finally { busy = ''; syncModelControls(); }
});

async function writeModel(remove = false) {
  if (busy || (remove ? removeKey.disabled : saveModel.disabled)) return;
  const id = provider.value;
  const target = resolvedEndpoint();
  busy = remove ? 'remove' : 'save'; syncModelControls();
  feedback(remove ? '正在删除密钥…' : '正在保存配置…');
  try {
    if (!remove && !await chrome.permissions.request(providers.permission(target))) {
      throw new Error('API_PERMISSION_REQUIRED');
    }
    const reply = await chrome.runtime.sendMessage({ type: 'config:save', provider: id, endpoint: target, model: model.value,
      ...(remove ? { removeKey: true } : { apiKey: keyInput.value }) });
    if (!reply?.ok) throw new Error(reply?.error);
    renderSettings(await readModel(), id);
    feedback(remove ? '已删除密钥。已翻译页面仍可恢复原文。'
      : '配置已保存。请回到网页点击 ReadX 图标开启翻译；开启后新页面会自动翻译。', 'saved');
    refreshSource();
  } catch (error) {
    feedback(remove ? '删除失败，请重试。' : `未保存。${errorMessage(error.message)}`, 'error');
  } finally { busy = ''; syncModelControls(); }
}
document.querySelector('#model-form').addEventListener('submit', event => { event.preventDefault(); writeModel(); });
removeKey.addEventListener('click', () => writeModel(true));
checkModel.addEventListener('click', async () => {
  if (checkModel.disabled) return;
  busy = 'check'; syncModelControls(); feedback('正在检查连接，只发送一条示例文案…');
  try {
    const reply = await chrome.runtime.sendMessage({ type: 'model:check', provider: provider.value,
      endpoint: resolvedEndpoint(), model: model.value.trim() });
    feedback(reply.ok ? `连接成功：Save changes → ${reply.translation}` : errorMessage(reply.error), reply.ok ? 'saved' : 'error');
  } catch { feedback('连接检查失败，请重试。', 'error'); }
  finally { busy = ''; syncModelControls(); }
});
document.querySelector('#clear-cache').addEventListener('click', async () => {
  try {
    const reply = await chrome.runtime.sendMessage({ type: 'cache:clear' });
    if (!reply.ok) throw new Error();
    status.textContent = '缓存已清空。可回到原页面，从 ReadX 图标的右键菜单重试。';
    readModel().then(renderUsage).catch(() => {});
  } catch { status.textContent = '清空缓存失败，请重试。'; }
});

const notice = document.querySelector('#translation-notice');
const retryPage = document.querySelector('#retry-page');
const retryHint = document.querySelector('#retry-hint');
let issue = null;
let dismissedIssue = '';
let issueRevision = 0;
const issueId = record => record ? `${record.tabId}:${record.time}` : '';
async function readTranslationStatus() {
  const request = ++issueRevision;
  const reply = await chrome.runtime.sendMessage({ type: 'status:read' }).catch(() => null);
  if (request !== issueRevision || !reply || reply.error) return;
  const next = reply.status;
  if (issueId(issue) === issueId(next)) return;
  issue = next;
  notice.hidden = !issue || issueId(issue) === dismissedIssue;
  retryHint.textContent = ''; retryPage.disabled = false;
  if (issue) {
    document.querySelector('#translation-notice-text').textContent = errorMessage(issue.code);
    document.querySelector('#translation-notice-time').textContent = new Date(issue.time).toLocaleString('zh-CN');
  }
}
retryPage.addEventListener('click', async () => {
  if (!issue) return;
  const { tabId, time } = issue;
  retryPage.disabled = true;
  retryHint.textContent = '正在通知原页面重试…';
  const reply = await chrome.runtime.sendMessage({ type: 'status:retry', tabId, time }).catch(() => null);
  if (issue?.tabId !== tabId || issue?.time !== time) return;
  retryHint.textContent = reply?.ok ? '原页面正在重试。' : '无法重试原页面。请回到目标网页，从 ReadX 图标的右键菜单重试。';
  retryPage.disabled = false;
});
document.querySelector('#edit-model').addEventListener('click', () => { modelSection.open = true; keyInput.focus(); });
document.querySelector('#dismiss-issue').addEventListener('click', () => { dismissedIssue = issueId(issue); notice.hidden = true; });
readTranslationStatus();
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && Object.keys(changes).some(key => key.startsWith('translationStatus:'))) readTranslationStatus();
});
