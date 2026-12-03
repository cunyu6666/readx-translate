'use strict';
const editor = document.querySelector('#dictionary');
const save = document.querySelector('#save');
const status = document.querySelector('#status');
chrome.storage.local.get({ customDictionary: {} }).then(settings => {
  editor.value = Object.entries(settings.customDictionary || {}).map(([source, target]) => `${source} = ${target}`).join('\n');
  save.disabled = false;
  status.textContent = '打开网页，点击工具栏的 ReadX 图标即可翻译。';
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

const endpoint = document.querySelector('#endpoint');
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
let hasKey = null;
let busy = '';
let sourceRevision = 0;
const errorMessage = globalThis.READX_ERROR_MESSAGE;

function feedback(text, tone = '') {
  modelStatus.dataset.tone = tone;
  modelStatus.textContent = text;
}
function syncModelControls() {
  const needsKey = hasKey === false && !keyInput.value.trim();
  validation.hidden = !needsKey;
  if (needsKey) keyInput.setAttribute('aria-invalid', 'true');
  else keyInput.removeAttribute('aria-invalid');
  saveModel.disabled = hasKey === null || Boolean(busy) || needsKey;
  saveModel.textContent = busy === 'save' ? '正在保存…' : '保存模型配置';
  checkModel.disabled = removeKey.disabled = !hasKey || Boolean(busy);
  keyInput.readOnly = model.readOnly = hasKey === null || Boolean(busy);
}
function setKeyState(value) {
  hasKey = value;
  keyInput.placeholder = hasKey ? '已保存，留空保留现有密钥' : '粘贴 MiniMax API Key';
  document.querySelector('#key-state').textContent = hasKey ? '密钥已保存，仅扩展后台可读取。' : '尚未保存密钥。';
  syncModelControls();
}
async function readModel() {
  const reply = await chrome.runtime.sendMessage({ type: 'config:read' });
  if (!reply || reply.error) throw new Error();
  return reply;
}
function renderUsage(reply) {
  document.querySelector('#cache-info').textContent = `语境缓存 ${reply.count} 条 · 翻译请求 ${reply.usage.calls} 次 · 输入 ${reply.usage.input} / 输出 ${reply.usage.output} tokens`;
}
function showReturn(valid) {
  returnEntry.hidden = !hasSource;
  returnPage.hidden = !hasKey || !valid;
  returnHint.textContent = valid
    ? hasKey ? '返回后请点击工具栏 ReadX 图标。保存配置不会自动翻译。' : '保存后可返回原标签页，再点击工具栏 ReadX 图标。'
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
  endpoint.value = reply.endpoint; model.value = reply.model;
  setKeyState(reply.hasKey); renderUsage(reply);
  if (reply.hasKey && !hasSource) modelSection.open = false;
  refreshSource();
}).catch(() => feedback('读取模型配置失败，请重新打开设置。', 'error'));
for (const field of [keyInput, model]) field.addEventListener('input', () => { feedback(''); syncModelControls(); });

async function writeModel(remove = false) {
  if (busy || (remove ? !hasKey : saveModel.disabled)) return;
  busy = remove ? 'remove' : 'save'; syncModelControls();
  feedback(remove ? '正在删除密钥…' : '正在保存配置…');
  try {
    const reply = await chrome.runtime.sendMessage({ type: 'config:save', endpoint: endpoint.value, model: model.value,
      ...(remove ? { removeKey: true } : { apiKey: keyInput.value }) });
    if (!reply?.ok) {
      if (reply?.error === 'NOT_CONFIGURED') setKeyState(false);
      throw new Error(reply?.error);
    }
    keyInput.value = '';
    setKeyState(!remove);
    feedback(remove ? '已删除密钥。已翻译页面仍可恢复原文。'
      : '配置已保存。请回到网页点击 ReadX 图标，保存不会自动翻译。', 'saved');
    refreshSource();
  } catch (error) {
    feedback(remove ? '删除失败，请重试。' : `未保存。${errorMessage(error.message)}`, 'error');
  } finally { busy = ''; syncModelControls(); }
}
document.querySelector('#model-form').addEventListener('submit', event => { event.preventDefault(); writeModel(); });
removeKey.addEventListener('click', () => writeModel(true));
checkModel.addEventListener('click', async () => {
  if (busy || !hasKey) return;
  busy = 'check'; syncModelControls(); feedback('正在检查连接，只发送一条示例文案…');
  try {
    const reply = await chrome.runtime.sendMessage({ type: 'model:check' });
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
