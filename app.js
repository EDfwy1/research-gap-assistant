/**
 * app.js — M1–M5 主逻辑。
 *
 * M1：四步 UI、上传校验、Key、同意、费用预估、mock 主线。
 * M2：PDF 解析、按页分块、逐篇抽取、JSON 校验重试、429/5xx 退避、
 *     401/403 暂停、并发 3、费用累加与 ¥30 硬上限。
 * M3：综合前判重、主题簇、G1/G2、冲突排除、合并、排序、选题、证据校验、排除台账。
 * M4：结果页、PDF 查看器（canvas + 文本层等价高亮）、自动推进、未导出提醒。
 * M5：Markdown / Word(.docx) / CSV×3 正式导出、GB/T 7714-2015 引用；
 *     综合阶段显示已用时间与预计时长，并记录综合用时。
 *
 * 本文件不调用真实 DeepSeek API，除非用户点击「测试连接」或在真实模式开始分析。
 * Key 只存在 localStorage；不写入日志/导出；动态文本全部转义后渲染。
 */

import { parsePdfFile, chunkPages, openPdfDocument, renderPdfPage } from './pdf.js';
import {
  MODELS,
  HARD_CAP_CNY,
  SOFT_CAP_CNY,
  CostTracker,
  BudgetError,
  LlmError,
  extractChunk,
  mergeExtractions,
  estimateBatchCost,
  testConnection,
  synthesizeGapsAndTopics,
  normalizeForMatch,
  extractDoiFromText
} from './llm.js';
import {
  createMockPapers,
  mockSampleFiles,
  buildMockSynthesis
} from './mock.js';
import {
  findDuplicatePapers,
  buildSynthesisMessages,
  validateSynthesisShape,
  processSynthesis,
  collectEvidenceFailures,
  getPaperCluster,
  dimensionLabel
} from './gaps.js';
import {
  buildMarkdownReport,
  buildCsvText,
  buildDocxBlob,
  sanitizeFileName,
  timestampForFile,
  DOCX_CDN,
  DOCX_VERSION
} from './export.js';

const MOCK = new URLSearchParams(location.search).get('mock') === '1';

const CONSENT_VERSION = '2026-11-29-v1';
const KEY_STORAGE = 'rgmvp_api_key';
const MAX_FILES = 60;
const MAX_FILE_BYTES = 30 * 1024 * 1024;
const MAX_TOTAL_BYTES = 500 * 1024 * 1024;
const MIN_TEXT_RATIO = 0.6;
const PAGE_NAMES = { 1: 'upload', 2: 'review', 3: 'gaps', 4: 'topics' };

const state = {
  mock: MOCK,
  step: 1,
  maxStep: 1,
  key: '',
  keyValid: false,
  runKey: '',
  consent: false,
  consentAt: null,
  files: [],
  running: false,
  paused: false,
  cancelled: false,
  stopReason: null,
  budgetStopped: false,
  phase: 'idle',
  runToken: 0,
  runStartedAt: 0,
  runEndedAt: 0,
  papers: [],
  gaps: [],
  topics: [],
  clusters: [],
  exclusions: [],
  synthesisStats: null,
  synthesisError: null,
  synthStartedAt: 0,
  synthEndedAt: 0,
  synthElapsedSec: null,
  synthTimerId: null,
  synthTimingLogged: false,
  batch: null,
  counts: null,
  logs: [],
  costTracker: null,
  spent: 0,
  exported: false,
  exportedKinds: [],
  filter: 'all',
  exclusionFilter: 'all',
  expanded: {},
  abortController: null,
  resumeWaiters: [],
  testBusy: false,
  conn: 'disconnected',
  focusGapId: null,
  viewer: null
};

let fileSeq = 0;
let toastTimer = null;
let currentModalDismiss = null;
let viewerSeq = 0;
let docxLoadPromise = null;
const pdfDocCache = new Map();

/* ---------------- 基础工具 ---------------- */

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtSize(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '0 KB';
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

function fmtCNY(value) {
  return `¥${(Number(value) || 0).toFixed(2)}`;
}

function nowIso() {
  return new Date().toISOString();
}

function fmtDateTime(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  return date.toLocaleString('zh-CN', { hour12: false });
}

function fmtDuration(ms) {
  const n = Number(ms) || 0;
  if (n <= 0) return '—';
  const seconds = Math.round(n / 1000);
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${minutes} 分 ${rest} 秒`;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* ---------------- 综合阶段计时（M5 性能提示） ---------------- */

function synthElapsedSeconds() {
  if (state.synthStartedAt) {
    const end = state.synthEndedAt || Date.now();
    return Math.max(0, Math.round((end - state.synthStartedAt) / 1000));
  }
  return state.synthElapsedSec;
}

function synthLiveText() {
  return `已用 ${fmtDuration(synthElapsedSeconds() * 1000)}，预计 1–3 分钟`;
}

function updateSynthElapsedDisplay() {
  const el = document.getElementById('synthElapsed');
  if (el) {
    if (state.phase === 'synth' && state.synthStartedAt) {
      el.textContent = synthLiveText();
    } else if (state.synthElapsedSec !== null) {
      el.textContent = `${state.synthElapsedSec} 秒`;
    } else {
      el.textContent = '—';
    }
  }
  const progressText = document.getElementById('progressText');
  if (progressText && state.phase === 'synth' && state.synthStartedAt) {
    progressText.textContent = `抽取完成，正在生成缺口与选题（${synthLiveText()}）`;
  }
  const notice = $('#synthNotice');
  if (notice && state.phase === 'synth' && state.synthStartedAt && !notice.classList.contains('hidden')) {
    notice.textContent = `抽取完成；正在调用 ${MODELS.synth} 判重、归并主题簇并生成缺口与选题…${synthLiveText()}。`;
  }
}

function startSynthesisTimer() {
  if (state.synthTimerId) {
    clearInterval(state.synthTimerId);
    state.synthTimerId = null;
  }
  state.synthStartedAt = Date.now();
  state.synthEndedAt = 0;
  state.synthElapsedSec = null;
  state.synthTimingLogged = false;
  state.synthTimerId = setInterval(updateSynthElapsedDisplay, 1000);
  updateSynthElapsedDisplay();
}

/** 幂等：第一次调用记录结束时间与用时；后续调用只刷新显示。 */
function stopSynthesisTimer() {
  if (state.synthTimerId) {
    clearInterval(state.synthTimerId);
    state.synthTimerId = null;
  }
  if (state.synthStartedAt && !state.synthEndedAt) {
    state.synthEndedAt = Date.now();
    state.synthElapsedSec = Math.max(0, Math.round((state.synthEndedAt - state.synthStartedAt) / 1000));
    if (state.batch) state.batch.synthesisSeconds = state.synthElapsedSec;
  }
  updateSynthElapsedDisplay();
}

function resetSynthesisTimer() {
  if (state.synthTimerId) {
    clearInterval(state.synthTimerId);
    state.synthTimerId = null;
  }
  state.synthStartedAt = 0;
  state.synthEndedAt = 0;
  state.synthElapsedSec = null;
  state.synthTimingLogged = false;
}

function sanitizeError(err) {
  let message = err && err.message ? String(err.message) : String(err || '未知错误');
  if (state.key) message = message.split(state.key).join('***');
  if (state.runKey) message = message.split(state.runKey).join('***');
  return message.slice(0, 300);
}

function toast(message) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = String(message || '');
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3200);
}

/* ---------------- 排除台账 ---------------- */

function addExclusion({ objectType, objectId, reasonCode, reasonText, stage, objectLabel }) {
  const record = {
    id: `EX-${state.exclusions.length + 1}`,
    objectType: objectType || 'gap',
    objectId: String(objectId == null ? '' : objectId),
    reasonCode: reasonCode || 'unknown',
    reasonText: String(reasonText == null ? '' : reasonText),
    stage: stage || 'gap',
    objectLabel: objectLabel || String(objectId == null ? '' : objectId)
  };
  state.exclusions.push(record);
  return record;
}

function reindexExclusions() {
  state.exclusions.forEach((record, index) => {
    record.id = `EX-${index + 1}`;
  });
}

function exclusionTypeLabel(type) {
  if (type === 'paper') return '文献';
  if (type === 'gap') return '缺口';
  if (type === 'topic') return '选题';
  return type || '未知';
}

function exclusionStageLabel(stage) {
  const map = {
    validate: '上传校验',
    parse: '解析',
    extract: '抽取/判重',
    gap: '缺口',
    topic: '选题'
  };
  return map[stage] || stage || '—';
}

/* ---------------- 弹窗 ---------------- */

function openModal({ title, html = '', bodyEl = null, actions = null, onDismiss = null }) {
  $('#modalTitle').textContent = title || '';
  const body = $('#modalBody');
  body.innerHTML = '';
  if (bodyEl instanceof Node) body.appendChild(bodyEl);
  else body.innerHTML = html;

  const box = $('#modalActions');
  box.innerHTML = '';
  const list = Array.isArray(actions) && actions.length
    ? actions
    : [{ label: '知道了', cls: 'primary' }];

  list.forEach((action) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn ' + (action.cls || 'secondary');
    btn.textContent = action.label;
    btn.addEventListener('click', () => {
      closeModal(true);
      if (typeof action.onClick === 'function') action.onClick();
    });
    box.appendChild(btn);
  });

  currentModalDismiss = typeof onDismiss === 'function' ? onDismiss : null;
  $('#modal').classList.remove('hidden');
}

function closeModal(fromAction = false) {
  $('#modal').classList.add('hidden');
  const dismiss = currentModalDismiss;
  currentModalDismiss = null;
  if (!fromAction && typeof dismiss === 'function') dismiss();
}

function confirmDialog({ title, html, confirmLabel = '确认', cancelLabel = '取消', danger = false }) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    openModal({
      title,
      html,
      onDismiss: () => done(false),
      actions: [
        { label: cancelLabel, cls: 'secondary', onClick: () => done(false) },
        { label: confirmLabel, cls: danger ? 'danger-ghost' : 'primary', onClick: () => done(true) }
      ]
    });
  });
}

function showBlock(title, html, focusSelector) {
  openModal({ title, html, actions: [{ label: '知道了', cls: 'primary' }] });
  if (focusSelector) {
    const el = $(focusSelector);
    if (el && typeof el.focus === 'function') {
      setTimeout(() => el.focus(), 60);
    }
  }
}

/* ---------------- Key ---------------- */

const CONN_STATES = {
  disconnected: { text: '未连接', cls: 'neutral', title: '未填写有效 Key；连接状态未知。' },
  unverified: { text: '未验证', cls: 'neutral', title: '已填写 Key，尚未测试连接。' },
  testing: { text: '连接中…', cls: 'neutral', title: '正在向 api.deepseek.com 发送一次最小请求。' },
  connected: { text: '已连接', cls: 'ok', title: '最近一次测试连接成功（HTTP 200）。' },
  failed: { text: '连接失败', cls: 'bad', title: '最近一次测试连接失败；修改 Key 后可重试。' }
};

function renderConnBadge() {
  const el = $('#connBadge');
  if (!el) return;
  if (state.mock) {
    el.classList.add('hidden');
    return;
  }
  const conf = CONN_STATES[state.conn] || CONN_STATES.disconnected;
  el.textContent = conf.text;
  el.className = `badge ${conf.cls}`;
  el.title = conf.title;
}

function setConnState(next) {
  if (!CONN_STATES[next]) return;
  state.conn = next;
  renderConnBadge();
}

function loadStoredKey() {
  try {
    return localStorage.getItem(KEY_STORAGE) || '';
  } catch (err) {
    return '';
  }
}

function storeKey(value) {
  try {
    if (value) localStorage.setItem(KEY_STORAGE, value);
    else localStorage.removeItem(KEY_STORAGE);
  } catch (err) {
    /* localStorage 不可用时静默；Key 仍只在内存 */
  }
}

function renderKeyStatus() {
  const el = $('#keyStatus');
  if (!el) return;
  if (state.mock) {
    el.textContent = state.key
      ? '已保存到本机浏览器（示例模式无需 Key）。'
      : '示例模式无需 Key；「测试连接」不会发起请求。';
    el.className = 'hint';
    return;
  }
  if (!state.key) {
    el.textContent = '尚未填写';
    el.className = 'hint';
  } else if (state.keyValid) {
    el.textContent = 'Key 格式有效；已保存到本机浏览器 localStorage。';
    el.className = 'hint ok-text';
  } else {
    el.textContent = 'Key 格式无效：应以 sk- 开头。';
    el.className = 'hint danger-text';
  }
}

function onKeyInput() {
  const value = $('#keyInput').value.trim();
  state.key = value;
  state.keyValid = /^sk-\S+$/.test(value);
  storeKey(state.keyValid ? value : '');
  renderKeyStatus();
  // Key 变化后重置连接状态：有效 Key 为「未验证」，空/无效 Key 为「未连接」；
  // 同时清除上一次的红色「连接失败」。
  setConnState(state.keyValid ? 'unverified' : 'disconnected');
  renderStartHint();
}

function clearKey() {
  state.key = '';
  state.keyValid = false;
  storeKey('');
  const input = $('#keyInput');
  if (input) input.value = '';
  const result = $('#testResult');
  if (result) {
    result.textContent = '';
    result.className = 'test-result hidden';
  }
  setConnState('disconnected');
  renderKeyStatus();
  renderStartHint();
  toast('已清除本机保存的 Key。');
}

function renderTestResult(kind, text) {
  const el = $('#testResult');
  if (!el) return;
  el.className = 'test-result ' + kind;
  el.textContent = text;
  el.classList.remove('hidden');
}

function updateTestButton() {
  const btn = $('#testKeyBtn');
  if (!btn) return;
  btn.textContent = state.testBusy ? '测试中…' : '测试连接';
  btn.setAttribute('aria-busy', state.testBusy ? 'true' : 'false');
}

async function testKey() {
  if (state.testBusy) {
    toast('正在测试连接，请稍候。');
    return;
  }
  if (state.mock) {
    renderTestResult('idle', '示例模式不发起真实请求；请点右上角「切换到真实模式」后再测试连接。');
    openModal({
      title: '示例模式不发起真实请求',
      html: '<p>示例模式（<code>?mock=1</code>）不会调用 DeepSeek API。</p><p>请去掉 URL 中的 <code>?mock=1</code>，或点右上角「切换到真实模式」，再测试连接。</p>',
      actions: [{ label: '知道了', cls: 'primary' }]
    });
    return;
  }
  if (!state.key) {
    renderTestResult('bad', '请先填写 DeepSeek API Key（sk- 开头）。');
    $('#keyInput').focus();
    return;
  }
  if (!state.keyValid) {
    renderTestResult('bad', 'Key 格式无效：应以 sk- 开头。');
    $('#keyInput').focus();
    return;
  }

  const testedKey = state.key;
  state.testBusy = true;
  updateTestButton();
  setConnState('testing');
  renderTestResult('idle', '正在向 api.deepseek.com 发送一次最小请求…');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const result = await testConnection(testedKey, { signal: controller.signal });
    if (state.key === testedKey) setConnState('connected');
    const content = String(result.content || '').slice(0, 80);
    renderTestResult(
      'ok',
      `连接成功：HTTP ${result.status}，${result.latencyMs} ms，finish_reason=${result.finishReason || '—'}。\n模型回复：${content}`
    );
  } catch (err) {
    // 仅当 Key 未在测试期间被修改时才标记失败；修改 Key 会重置状态，不能覆盖。
    if (state.key === testedKey) setConnState('failed');
    if (err && err.code === 'aborted') {
      renderTestResult('bad', '连接测试超时（20 秒）或已取消；请检查网络与 CORS。');
    } else if (err instanceof LlmError && err.status === 401) {
      renderTestResult('bad', 'HTTP 401：Key 无效或复制不完整。请检查 Key。');
    } else if (err instanceof LlmError && err.status === 402) {
      renderTestResult('bad', 'HTTP 402：余额不足。请充值后再试。');
    } else if (err instanceof LlmError && err.status === 403) {
      renderTestResult('bad', 'HTTP 403：Key 无权限。请检查 Key。');
    } else if (err instanceof LlmError && err.status === 429) {
      renderTestResult('bad', 'HTTP 429：请求过多或限流，稍后再试。');
    } else if (err instanceof LlmError && err.code === 'network') {
      renderTestResult('bad', '网络请求失败：无法连接 DeepSeek。可能是断网或 CORS；请检查网络与服务端跨域配置。');
    } else {
      renderTestResult('bad', '连接失败：' + sanitizeError(err));
    }
  } finally {
    clearTimeout(timer);
    state.testBusy = false;
    updateTestButton();
  }
}

/* ---------------- 同意 ---------------- */

function renderConsent() {
  const box = $('#consentCheck');
  if (box) box.checked = state.consent;
  const el = $('#consentStatus');
  if (!el) return;
  el.textContent = state.consent
    ? `已勾选；开始时记录同意版本 ${CONSENT_VERSION} 与时间。`
    : '未勾选；未勾选不能开始分析。';
  el.className = state.consent ? 'hint ok-text' : 'hint';
}

function onConsentChange() {
  state.consent = Boolean($('#consentCheck').checked);
  renderConsent();
  renderStartHint();
}

/* ---------------- 文件校验 ---------------- */

function simpleHash(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

async function hashFile(file) {
  try {
    if (window.crypto && window.crypto.subtle && typeof file.arrayBuffer === 'function') {
      const buffer = await file.arrayBuffer();
      const digest = await window.crypto.subtle.digest('SHA-256', buffer);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch (err) {
    /* 回退到轻量哈希 */
  }
  return 'fallback-' + simpleHash(
    `${file.name}|${file.size}|${file.lastModified || 0}|${file.type || ''}`
  );
}

function recomputeFileStatuses() {
  const seen = new Map();
  let okCount = 0;
  for (const file of state.files) {
    file.status = file.baseStatus || 'ok';
    file.reason = file.baseReason || '';
    if (file.status === 'rejected') continue;
    if (!file.hash) {
      file.status = 'checking';
      file.reason = '正在校验哈希…';
      continue;
    }
    if (okCount >= MAX_FILES) {
      file.status = 'rejected';
      file.reason = `超过本批 ${MAX_FILES} 篇上限`;
      continue;
    }
    if (seen.has(file.hash)) {
      file.status = 'excluded';
      file.reason = `与「${seen.get(file.hash)}」重复（哈希相同）`;
      continue;
    }
    file.status = 'ok';
    file.reason = '';
    okCount += 1;
    seen.set(file.hash, file.name);
  }
}

async function addFiles(fileList) {
  if (state.running) {
    toast('运行中不能修改文件清单。');
    return;
  }
  const list = Array.from(fileList || []);
  if (!list.length) return;

  const added = [];
  for (const file of list) {
    const id = `F${Date.now()}-${++fileSeq}`;
    const record = {
      id,
      name: file.name || '未命名.pdf',
      size: file.size || 0,
      file,
      hash: '',
      status: 'checking',
      reason: '',
      baseStatus: 'ok',
      baseReason: '',
      isMock: false
    };
    if (!record.name.toLowerCase().endsWith('.pdf')) {
      record.baseStatus = 'rejected';
      record.baseReason = '仅支持 PDF 文件';
      record.status = 'rejected';
      record.reason = record.baseReason;
    } else if (record.size > MAX_FILE_BYTES) {
      record.baseStatus = 'rejected';
      record.baseReason = '文件超过 30MB';
      record.status = 'rejected';
      record.reason = record.baseReason;
    }
    state.files.push(record);
    added.push(record);
  }

  recomputeFileStatuses();
  renderUpload();

  for (const record of added) {
    if (record.baseStatus !== 'ok') continue;
    if (!state.files.includes(record)) continue;
    try {
      record.hash = await hashFile(record.file);
    } catch (err) {
      record.baseStatus = 'rejected';
      record.baseReason = '无法读取文件进行哈希校验';
    }
    if (!state.files.includes(record)) continue;
    recomputeFileStatuses();
    renderUpload();
  }

  toast(`已加入 ${list.length} 个文件。`);
}

function removeFile(id) {
  if (state.running) {
    toast('运行中不能修改文件清单。');
    return;
  }
  state.files = state.files.filter((file) => file.id !== id);
  recomputeFileStatuses();
  renderUpload();
}

function clearFiles() {
  if (state.running) {
    toast('运行中不能修改文件清单。');
    return;
  }
  state.files = [];
  renderUpload();
  toast('已清空文件清单。');
}

function loadMockSample({ silent = false } = {}) {
  if (!state.mock) {
    toast('示例文献只在 ?mock=1 示例模式可用。');
    return;
  }
  if (state.running) {
    toast('运行中不能修改文件清单。');
    return;
  }
  state.files = mockSampleFiles.map((file, index) => ({
    ...file,
    id: `M${index + 1}`,
    file: null,
    status: 'ok',
    reason: '',
    baseStatus: 'ok',
    baseReason: ''
  }));
  recomputeFileStatuses();
  renderUpload();
  if (!silent) toast('已载入 5 篇示例文献（不解析 PDF，不调用 API）。');
}

/* ---------------- 启动条件 ---------------- */

function evaluateStart() {
  const accepted = state.files.filter((file) => file.status === 'ok').length;
  const totalCount = state.files.length;
  const totalBytes = state.files.reduce((sum, file) => sum + (file.size || 0), 0);
  const checking = state.files.some((file) => file.status === 'checking');
  const duplicates = state.files.filter(
    (file) => file.status === 'excluded' && /重复/.test(file.reason || '')
  ).length;

  let fileBlock = '';
  if (checking) fileBlock = '正在校验文件哈希，请稍候。';
  else if (!totalCount) fileBlock = '请选择 PDF 文献。';
  else if (totalCount > MAX_FILES) fileBlock = `本批最多 60 篇，请移除 ${totalCount - MAX_FILES} 篇。`;
  else if (totalBytes > MAX_TOTAL_BYTES) fileBlock = '合计超过 500MB，请减少文献。';
  else if (accepted === 0) fileBlock = '没有可分析的文献；请检查格式/文本层。';

  let prereqBlock = '';
  if (state.running) prereqBlock = '正在分析，请稍候。';
  else if (!state.consent) prereqBlock = '请先阅读并勾选数据发送告知。';
  else if (!state.mock && !state.keyValid) prereqBlock = '请填写有效 API Key（sk- 开头）。';

  let warn = '';
  if (accepted > 0 && state.mock) {
    warn = `示例模式：${accepted} 篇内置文献（不占 30 篇下限）。`;
  } else if (accepted > 0 && accepted < 10) {
    warn = `样本不足（${accepted} 篇），结论代表性有限。`;
  } else if (accepted >= 10 && accepted < 30) {
    warn = `少于建议的 30 篇（当前 ${accepted} 篇）；仍可继续。`;
  } else if (accepted >= 30) {
    warn = '数量符合建议范围。';
  }

  return { accepted, totalCount, totalBytes, checking, duplicates, fileBlock, prereqBlock, warn };
}

function renderStartHint() {
  const ev = evaluateStart();
  const el = $('#startHint');
  if (el) {
    el.textContent = ev.prereqBlock
      || (ev.fileBlock ? '请先处理校验清单中的问题。' : '可以开始。分析前会再次确认预估费用与硬上限。');
    el.className = (ev.prereqBlock || ev.fileBlock) ? 'hint danger-text' : 'hint';
  }
  const btn = $('#startBtn');
  if (btn) {
    btn.textContent = state.running ? '运行中…' : '开始分析';
    btn.setAttribute('aria-disabled', state.running ? 'true' : 'false');
  }
}

/* ---------------- 渲染：上传 ---------------- */

function renderMode() {
  const badge = $('#modeBadge');
  if (badge) {
    badge.textContent = state.mock ? '示例模式' : '真实模式';
    // 模式徽标始终为灰色 neutral；绿色只用于连接徽标的「已连接」。
    badge.className = 'badge neutral';
    badge.title = '当前运行模式由 URL 决定；请用右侧按钮切换';
  }
  const switcher = $('#modeSwitchBtn');
  if (switcher) {
    switcher.textContent = state.mock ? '切换到真实模式' : '切换到示例模式';
    switcher.title = state.mock
      ? '打开 index.html（真实模式）'
      : '打开 index.html?mock=1（示例模式）';
    switcher.setAttribute('aria-label', switcher.textContent);
  }
  const notice = $('#noticeBar');
  if (notice) {
    notice.textContent = state.mock
      ? '示例模式：使用内置 5 篇模拟文献与确定性综合结果，不调用 DeepSeek API，不产生费用。真实模式请打开 index.html（去掉 ?mock=1），或点右上角「切换到真实模式」。'
      : '真实模式：将调用 DeepSeek API（费用自付）。示例模式请打开 index.html?mock=1，或点右上角「切换到示例模式」。Key 只保存在本机浏览器 localStorage。';
  }
  const hint = $('#modeHint');
  if (hint) {
    hint.textContent = state.mock
      ? '示例模式使用 5 篇内置文献走通四步流程；不解析真实 PDF、不调用 API。'
      : '一次分析 30–60 篇 PDF；少于 10 篇会提示样本不足。Key 只保存在本机浏览器。';
  }
  const sampleBtn = $('#loadSampleBtn');
  if (sampleBtn) sampleBtn.classList.toggle('hidden', !state.mock);
  const uploadHint = $('#uploadHint');
  if (uploadHint) {
    uploadHint.textContent = state.mock
      ? '示例模式可点击「载入 5 篇示例文献」；也可上传 PDF，仅做校验并模拟抽取。'
      : '仅支持 PDF；同名不同文件按 SHA-256 哈希去重。文本层检测在真实解析时进行。';
  }
  const consentText = $('#consentText');
  if (consentText) {
    consentText.textContent = state.mock
      ? '我确认：示例模式不会发送数据；正式模式会把 PDF 文本发送至 DeepSeek API；我只上传公开发表论文，不上传未公开或涉密材料。'
      : '我确认：正式模式会把 PDF 文本发送至 DeepSeek API；我只上传公开发表论文，不上传未公开或涉密材料。';
  }
  const status = $('#statusMode');
  if (status) {
    status.textContent = `研究缺口挖掘助手 · MVP v0.7 · ${state.mock ? '示例模式（?mock=1）' : '真实模式'} · M1–M5`;
  }
  renderConnBadge();
}

function renderFileList() {
  const list = $('#fileList');
  if (!list) return;
  if (!state.files.length) {
    list.innerHTML = '<div class="empty-mini">暂无文件</div>';
    return;
  }
  list.innerHTML = state.files.map((file) => {
    let badge = '<span class="badge neutral">校验中</span>';
    if (file.status === 'ok') badge = '<span class="badge ok">通过</span>';
    else if (file.status === 'excluded') badge = '<span class="badge warn">排除</span>';
    else if (file.status === 'rejected') badge = '<span class="badge bad">拒绝</span>';
    const mockTag = file.isMock ? ' <span class="badge neutral">示例</span>' : '';
    const reason = file.reason ? ` <span class="muted tiny">${esc(file.reason)}</span>` : '';
    return `<div class="file-row${file.status === 'checking' ? ' checking' : ''}">
      <div class="file-name" title="${esc(file.name)}">${esc(file.name)}${mockTag}</div>
      <div class="muted">${fmtSize(file.size)}</div>
      <div>${badge}${reason}</div>
      <div class="row-end"><button class="btn ghost small" data-action="remove-file" data-id="${esc(file.id)}" type="button">移除</button></div>
    </div>`;
  }).join('');
}

function renderUpload() {
  const keyInput = $('#keyInput');
  if (keyInput && keyInput.value !== state.key) keyInput.value = state.key;

  renderKeyStatus();
  renderConsent();
  renderFileList();

  const ev = evaluateStart();
  const summary = $('#fileSummary');
  if (summary) {
    summary.textContent = state.files.length
      ? `共 ${state.files.length} 篇 · 通过 ${ev.accepted} · 排除 ${state.files.filter((f) => f.status === 'excluded').length} · 拒绝 ${state.files.filter((f) => f.status === 'rejected').length}`
      : '尚未选择文件';
  }

  const validation = $('#validationMsg');
  if (validation) {
    let message = '';
    let cls = 'hint';
    if (ev.fileBlock) {
      message = ev.fileBlock;
      cls = 'hint danger-text';
    } else if (ev.duplicates) {
      message = `已合并 ${ev.duplicates} 篇重复文献。`;
      cls = 'hint warn-text';
    } else if (ev.warn) {
      message = ev.warn;
      cls = 'hint warn-text';
    }
    validation.textContent = message;
    validation.className = cls;
  }

  const estimate = estimateBatchCost(ev.accepted);
  const costValue = $('#costValue');
  if (costValue) {
    costValue.textContent = `${fmtCNY(estimate.low)}–${fmtCNY(estimate.high)}`;
    costValue.classList.toggle('warn-text', estimate.high > HARD_CAP_CNY);
  }
  const costBasis = $('#costBasis');
  if (costBasis) {
    costBasis.textContent = ev.accepted
      ? `按 ${ev.accepted} 篇可分析文献估算；硬上限 ¥${HARD_CAP_CNY}/批。`
      : '尚未选择可分析文献。';
  }

  renderStartHint();

  const runPanel = $('#runPanel');
  if (runPanel) {
    const showRun = state.running || state.logs.length > 0 || (state.maxStep >= 2 && state.papers.length > 0);
    runPanel.classList.toggle('hidden', !showRun);
  }
}

/* ---------------- 渲染：运行 ---------------- */

function computeCounts() {
  const total = state.papers.length;
  const ok = state.papers.filter((p) => p.status === 'ok').length;
  const failed = state.papers.filter((p) => p.status === 'failed').length;
  const excluded = state.papers.filter((p) => p.status === 'excluded').length;
  const parsed = state.papers.filter((p) => p.parseStatus === 'ok').length;
  return { total, ok, failed, excluded, processed: ok + failed + excluded, parsed };
}

function updateRunCounts() {
  const counts = computeCounts();
  state.counts = counts;
  if (state.batch) {
    state.batch.counts = {
      total: counts.total,
      ok: counts.ok,
      failed: counts.failed,
      excluded: counts.excluded
    };
    state.batch.cost.actualCNY = state.costTracker ? state.costTracker.spent : 0;
  }
  state.spent = state.costTracker ? state.costTracker.spent : 0;
  return counts;
}

function phaseLabel() {
  if (state.paused && state.running) return '已暂停';
  switch (state.phase) {
    case 'parse': return '解析中';
    case 'extract': return '抽取中';
    case 'synth': return '综合中';
    case 'done': return '已完成';
    case 'gaps_empty': return '无缺口';
    case 'synth_failed': return '综合失败';
    case 'budget': return '预算已暂停';
    case 'stopped': return '已暂停';
    case 'cancelled': return '已取消';
    default: return '准备中';
  }
}

function phaseBadgeClass() {
  if (state.phase === 'done') return 'ok';
  if (state.phase === 'budget' || state.phase === 'synth_failed') return 'bad';
  if (state.phase === 'stopped' || state.phase === 'cancelled' || state.phase === 'gaps_empty') return 'warn';
  if (state.paused) return 'warn';
  return 'neutral';
}

function renderLog() {
  const el = $('#runLog');
  if (!el) return;
  el.innerHTML = state.logs.length
    ? state.logs.map((line) => `<div>${esc(line)}</div>`).join('')
    : '<div class="muted">暂无日志</div>';
}

function pushLog(message) {
  const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  state.logs.unshift(`[${time}] ${message}`);
  if (state.logs.length > 100) state.logs.length = 100;
  renderLog();
}

function renderRun() {
  const counts = state.counts || computeCounts();
  const total = counts.total;
  let pct = 0;

  if (state.mock) {
    if (state.phase === 'synth') pct = 100;
    else pct = total ? Math.round(((counts.ok + counts.failed + counts.excluded) / total) * 100) : 0;
  } else if (state.phase === 'parse') {
    pct = total ? Math.min(20, Math.round(((counts.parsed + counts.excluded) / total) * 20)) : 0;
  } else if (state.phase === 'extract') {
    const valid = counts.parsed;
    const extracted = counts.ok + counts.failed;
    pct = valid ? Math.min(100, 20 + Math.round((extracted / valid) * 80)) : 20;
  } else if (state.phase === 'synth') {
    pct = 100;
  } else {
    pct = total ? Math.round((counts.processed / total) * 100) : 0;
  }
  if (state.phase === 'done' || state.phase === 'gaps_empty') pct = 100;

  const bar = $('#progressBar');
  if (bar) bar.style.width = `${pct}%`;
  const progressText = $('#progressText');
  if (progressText) {
    if (state.phase === 'parse') progressText.textContent = `解析 ${counts.parsed + counts.excluded} / ${total}`;
    else if (state.phase === 'synth') {
      progressText.textContent = state.synthStartedAt
        ? `抽取完成，正在生成缺口与选题（${synthLiveText()}）`
        : '抽取完成，正在生成缺口与选题';
    } else progressText.textContent = `完成 ${counts.processed} / ${total}`;
  }
  const pctEl = $('#progressPct');
  if (pctEl) pctEl.textContent = `${pct}%`;

  const setText = (id, value) => {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
  };
  setText('doneCount', counts.ok);
  setText('failCount', counts.failed);
  setText('excludedCount', counts.excluded);
  setText('parsedCount', counts.parsed);
  setText('runCost', fmtCNY(state.costTracker ? state.costTracker.spent : 0));

  let eta = '—';
  if (state.phase === 'synth') {
    eta = '约 1–3 分钟';
  } else if (state.running && counts.processed > 0 && counts.processed < total) {
    const elapsed = (Date.now() - (state.runStartedAt || Date.now())) / 1000;
    const remain = total - counts.processed;
    eta = `约 ${Math.max(1, Math.ceil((elapsed / counts.processed) * remain))} 秒`;
  }
  setText('eta', eta);
  updateSynthElapsedDisplay();

  const phase = $('#runPhase');
  if (phase) {
    phase.textContent = phaseLabel();
    phase.className = `badge ${phaseBadgeClass()}`;
  }

  const pause = $('#pauseBtn');
  const cancel = $('#cancelBtn');
  if (pause) {
    pause.classList.toggle('hidden', !state.running);
    pause.textContent = state.paused ? '继续' : '暂停';
    pause.disabled = !state.running || state.budgetStopped;
  }
  if (cancel) {
    cancel.classList.toggle('hidden', !state.running);
    cancel.disabled = !state.running;
  }
  renderLog();
}

/* ---------------- 渲染：步骤 / 未导出 ---------------- */

function renderStepper() {
  $$('.step').forEach((btn) => {
    const step = Number(btn.dataset.step);
    btn.classList.toggle('active', step === state.step);
    btn.classList.toggle('done', step < state.maxStep || (step === state.maxStep && step < state.step));
    const locked = step > state.maxStep;
    btn.setAttribute('aria-disabled', locked ? 'true' : 'false');
    btn.title = locked ? '请先完成当前步骤' : '查看该步骤';
  });
}

function renderUnsaved() {
  const bar = $('#unsavedBar');
  if (!bar) return;
  const show = state.maxStep >= 2 && !state.exported;
  bar.classList.toggle('hidden', !show);
  if (!show) return;
  const textEl = bar.querySelector('.unsaved-text');
  if (textEl) {
    textEl.textContent = state.maxStep >= 3
      ? '结果尚未导出；关闭或刷新页面会丢失结果。'
      : '抽取结果尚未导出；关闭或刷新页面会丢失结果。';
  }
  const btn = $('#goExportBtn');
  if (btn) {
    const target = state.maxStep >= 4 ? 4 : 2;
    btn.textContent = target === 4 ? '去导出' : '查看抽取结果';
    btn.dataset.go = String(target);
  }
}

/* ---------------- 渲染：抽取核对 ---------------- */

function statusBadge(status) {
  switch (status) {
    case 'ok': return '<span class="badge ok">抽取完成</span>';
    case 'failed': return '<span class="badge bad">失败</span>';
    case 'excluded': return '<span class="badge warn">已排除</span>';
    default: return '<span class="badge neutral">等待中</span>';
  }
}

function matchBadge(matchStatus) {
  if (matchStatus === 'matched') return '<span class="badge ok">原文命中</span>';
  if (matchStatus === 'page_only') return '<span class="badge warn">仅页码</span>';
  if (matchStatus === 'failed') return '<span class="badge bad">未定位</span>';
  return '<span class="badge neutral">未校验</span>';
}

function renderBatchMeta() {
  const el = $('#batchMeta');
  if (!el) return;
  const consent = state.batch && state.batch.consent ? state.batch.consent : null;
  const actual = state.costTracker ? state.costTracker.spent : 0;
  el.innerHTML = [
    `<span>来源 <b>${state.mock ? '示例模式' : '上传'}</b></span>`,
    `<span>同意版本 <b>${esc(consent ? consent.version : '—')}</b></span>`,
    `<span>同意时间 <b>${esc(consent ? fmtDateTime(consent.at) : '—')}</b></span>`,
    `<span>抽取模型 <b>${esc(MODELS.extract)}</b></span>`,
    `<span>综合模型 <b>${esc(MODELS.synth)}</b></span>`,
    `<span>实际费用 <b>${fmtCNY(actual)}</b>${state.mock ? '（示例，未调用 API）' : ''}</span>`
  ].join('');
}

function paperCluster(paper) {
  return getPaperCluster(paper.id, state.clusters);
}

function renderPaperCard(paper) {
  const open = Boolean(state.expanded[paper.id]);
  const cls = paper.status === 'failed' ? ' failed' : paper.status === 'excluded' ? ' excluded' : '';
  const title = paper.title || paper.fileName;
  const authors = paper.authors && paper.authors.length ? paper.authors.join('、') : '未识别';
  const cluster = paperCluster(paper);
  const sub = paper.status === 'ok' && paper.extraction
    ? `${authors} · ${paper.year || '未识别'} · ${paper.extraction.method}`
    : `${paper.fileName} · ${fmtSize(paper.fileSize || paper.size || 0)}`;
  const brief = paper.status === 'ok' && paper.extraction
    ? paper.extraction.findings
    : (paper.failReason || '等待处理');

  let detail = '';
  if (paper.status === 'ok' && paper.extraction) {
    const extraction = paper.extraction;
    const evidence = (extraction.evidence || []).map((item) => (
      `<button class="evidence-row" data-action="view-evidence" data-paper-id="${esc(paper.id)}" data-page="${esc(item.pageNo)}" data-quote="${esc(item.quote)}" type="button">
        <span class="q">「${esc(item.quote)}」</span>
        <span class="src">PDF 第 ${esc(item.pageNo)} 页 · ${matchBadge(item.matchStatus)}</span>
      </button>`
    )).join('');
    detail = `<dl class="field-grid">
      <dt>题名</dt><dd>${esc(title)}</dd>
      <dt>作者</dt><dd>${esc(authors)}</dd>
      <dt>年份</dt><dd>${esc(paper.year || '未识别')}</dd>
      <dt>DOI</dt><dd>${esc(paper.doi || '未识别')}</dd>
      <dt>主题簇</dt><dd>${esc(cluster ? `${cluster.id} ${cluster.name}` : '未识别')}</dd>
      <dt>研究问题</dt><dd>${esc(extraction.researchQuestion)}</dd>
      <dt>方法</dt><dd>${esc(extraction.method)}</dd>
      <dt>数据/样本</dt><dd>${esc(extraction.dataSample)}</dd>
      <dt>主要结论</dt><dd>${esc(extraction.findings)}</dd>
      <dt>作者自述局限</dt><dd>${esc((extraction.limitations || []).join('；') || '未识别')}</dd>
      <dt>未来方向</dt><dd>${esc((extraction.futureWork || []).join('；') || '未识别')}</dd>
      <dt>页数 / 分块</dt><dd>${esc(paper.pageCount || 0)} 页 / ${esc((paper.chunks || []).length)} 段</dd>
      <dt>Token 用量</dt><dd>输入 ${esc(paper.tokenUsage ? paper.tokenUsage.input : 0)} / 输出 ${esc(paper.tokenUsage ? paper.tokenUsage.output : 0)}</dd>
      <dt>本篇费用</dt><dd>${fmtCNY(paper.costCNY || 0)}${state.mock ? '（示例，未产生费用）' : ''}</dd>
    </dl>
    <div class="evidence-list">${evidence || '<p class="muted tiny">无证据句</p>'}</div>`;
  } else {
    detail = `<p class="muted">${esc(paper.failReason || '尚未处理')}</p><p class="hint">单篇重跑（P1）后续实现；当前可重新开始整批。</p>`;
  }

  return `<div class="paper-card${cls}${open ? ' open' : ''}">
    <div class="paper-head">
      <div>
        <div class="paper-title">${esc(paper.id)} · ${esc(title)}</div>
        <div class="paper-sub">${esc(sub)}</div>
      </div>
      <div>${statusBadge(paper.status)}</div>
    </div>
    <div class="paper-brief">${esc(brief)}</div>
    <div class="paper-actions">
      <button class="btn ghost small" data-action="toggle-paper" data-id="${esc(paper.id)}" type="button">${open ? '收起' : '展开核对'}</button>
    </div>
    <div class="paper-detail">${detail}</div>
  </div>`;
}

function renderPaperList() {
  const el = $('#paperList');
  if (!el) return;
  let list = state.papers;
  if (state.filter === 'failed') list = state.papers.filter((p) => p.status === 'failed');
  else if (state.filter === 'excluded') list = state.papers.filter((p) => p.status === 'excluded');
  if (!list.length) {
    el.innerHTML = '<div class="empty"><h3>没有符合条件的文献</h3><p>切换筛选条件试试。</p></div>';
    return;
  }
  el.innerHTML = list.map((paper) => renderPaperCard(paper)).join('');
}

function renderReview() {
  renderBatchMeta();
  const counts = updateRunCounts();
  const summary = $('#reviewSummary');
  if (summary) {
    summary.innerHTML = [
      `<span>文献 <b>${counts.total}</b></span>`,
      `<span>成功 <b>${counts.ok}</b></span>`,
      `<span>失败 <b>${counts.failed}</b></span>`,
      `<span>排除 <b>${counts.excluded}</b></span>`,
      `<span>主题簇 <b>${state.clusters.length}</b></span>`,
      `<span>缺口 <b>${state.gaps.length}</b></span>`,
      `<span>选题 <b>${state.topics.length}</b></span>`
    ].join('');
  }
  $$('.chip-btn[data-filter]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.filter === state.filter);
  });

  const notice = $('#synthNotice');
  if (notice) {
    let message = '';
    let cls = 'notice-inline';
    if (state.phase === 'synth') {
      message = state.synthStartedAt
        ? `抽取完成；正在调用 ${MODELS.synth} 判重、归并主题簇并生成缺口与选题…${synthLiveText()}。`
        : `抽取完成；正在调用 ${MODELS.synth} 判重、归并主题簇并生成缺口与选题…`;
    } else if (state.phase === 'synth_failed') {
      const used = state.synthElapsedSec !== null ? `（综合用时 ${state.synthElapsedSec} 秒后停止计时）` : '';
      message = `综合失败，缺口与选题未生成：${state.synthesisError || '未知原因'}${used}。抽取结果可继续核对，排除台账记录在缺口页。`;
      cls += ' pdf-status-bad';
    } else if (state.synthesisStats && state.maxStep >= 3) {
      const s = state.synthesisStats;
      const used = state.synthElapsedSec !== null ? ` · 综合用时 ${state.synthElapsedSec} 秒` : '';
      message = `已自动生成：缺口 ${state.gaps.length}（G1 ${state.gaps.filter((g) => g.type === 'G1').length} / G2 ${state.gaps.filter((g) => g.type === 'G2').length}）· 选题 ${state.topics.length} · 排除 ${state.exclusions.length}${used}。`;
    }
    notice.textContent = message;
    notice.className = message ? cls : 'notice-inline hidden';
    if (!message) notice.classList.add('hidden');
  }

  renderPaperList();
  const next = $('#nextGapsBtn');
  if (next) {
    const canNext = state.maxStep >= 3;
    next.setAttribute('aria-disabled', canNext ? 'false' : 'true');
    next.title = canNext ? '查看研究缺口' : '完成分析后可用';
  }
}

/* ---------------- 渲染：缺口 / 选题 / 排除台账 ---------------- */

function overviewItem(label, value) {
  return `<div class="overview-item"><span class="k">${esc(label)}</span><span class="v">${esc(value)}</span></div>`;
}

function renderBatchOverview() {
  const el = $('#batchOverview');
  if (!el) return;
  if (!state.batch) {
    el.innerHTML = '<p class="muted">尚未开始分析。</p>';
    return;
  }
  const counts = computeCounts();
  const batch = state.batch;
  const consent = batch.consent || {};
  const duration = state.runEndedAt && state.runStartedAt
    ? fmtDuration(state.runEndedAt - state.runStartedAt)
    : '—';
  const stats = state.synthesisStats;
  const items = [
    overviewItem('批次编号', batch.id || '—'),
    overviewItem('来源模式', state.mock ? '示例模式（内置数据）' : '上传 PDF'),
    overviewItem('开始时间', fmtDateTime(batch.createdAt)),
    overviewItem('自动阶段耗时', duration),
    overviewItem('综合用时', state.synthElapsedSec === null ? '—' : `${state.synthElapsedSec} 秒`),
    overviewItem('文献', `总数 ${counts.total} · 成功 ${counts.ok} · 失败 ${counts.failed} · 排除 ${counts.excluded}`),
    overviewItem('主题簇', String(state.clusters.length)),
    overviewItem('缺口', `共 ${state.gaps.length} · G1 ${state.gaps.filter((g) => g.type === 'G1').length} · G2 ${state.gaps.filter((g) => g.type === 'G2').length}`),
    overviewItem('选题', String(state.topics.length)),
    overviewItem('排除台账', `${state.exclusions.length} 条`),
    overviewItem('抽取 / 综合模型', `${MODELS.extract} / ${MODELS.synth}`),
    overviewItem('实际费用', `${fmtCNY(state.costTracker ? state.costTracker.spent : 0)}${state.mock ? '（示例，未调用 API）' : ''}`),
    overviewItem('数据发送同意', consent.version ? `${consent.version} · ${fmtDateTime(consent.at)}` : '—')
  ];
  if (stats) {
    items.push(overviewItem(
      '综合统计',
      `候选 ${stats.candidateCount} · 合并后 ${stats.mergedGapCount} · 0选题隐藏 ${stats.hiddenNoTopic} · 选题截断 ${stats.topicCapDropped}`
    ));
  }
  el.innerHTML = `<div class="overview-grid">${items.join('')}</div>`;
}

function renderClusters() {
  const list = $('#clusterList');
  const summary = $('#clusterSummary');
  if (summary) summary.textContent = state.clusters.length ? `${state.clusters.length} 个簇` : '尚无主题簇';
  if (!list) return;
  if (!state.clusters.length) {
    list.innerHTML = '<p class="muted">尚无主题簇。</p>';
    return;
  }
  list.innerHTML = state.clusters.map((cluster) => {
    const members = cluster.paperIds.map((id) => {
      const paper = state.papers.find((p) => p.id === id);
      return `${id} ${paper ? (paper.title || paper.fileName) : ''}`.trim();
    }).join('；');
    const dims = cluster.coverage
      ? Object.keys(cluster.coverage)
        .map((key) => `${dimensionLabel(key)} ${(cluster.coverage[key] || []).length}`)
        .join(' · ')
      : '';
    return `<div class="cluster-card">
      <div class="cluster-head"><span class="badge strong">${esc(cluster.id)}</span><b>${esc(cluster.name)}</b><span class="muted small">${cluster.paperIds.length} 篇</span></div>
      <div class="cluster-members">${esc(members)}</div>
      ${dims ? `<div class="cluster-dims">覆盖计数：${esc(dims)}</div>` : ''}
    </div>`;
  }).join('');
}

function renderGapCard(gap) {
  const typeBadge = gap.type === 'G1'
    ? '<span class="badge strong">强证据 · 作者自述</span>'
    : '<span class="badge weak">弱证据 · 跨文献推断</span>';
  const evidence = (gap.evidence || []).map((item) => {
    const paper = state.papers.find((p) => p.id === item.paperId);
    const title = paper ? (paper.title || paper.fileName) : item.paperId;
    return `<button class="evidence-row" data-action="view-evidence" data-paper-id="${esc(item.paperId)}" data-page="${esc(item.pageNo)}" data-quote="${esc(item.quote)}" type="button">
      <span class="q">「${esc(item.quote)}」</span>
      <span class="src">${esc(item.paperId)} · ${esc(title)} · PDF 第 ${esc(item.pageNo)} 页 · ${matchBadge(item.matchStatus)}</span>
    </button>`;
  }).join('');

  const blankDims = (gap.blankDimensions || []).map((key) => dimensionLabel(key)).join('、');
  return `<div class="gap-card" id="gap-${esc(gap.id)}">
    <div class="gap-meta">${typeBadge}<span class="badge neutral">${esc(gap.themeClusterId)} ${esc(gap.clusterName || '')}</span><span class="badge neutral">支撑 ${gap.supportPaperIds.length} 篇</span><span class="gap-rank">排序 #${gap.rank}</span></div>
    <h3>${esc(gap.id)} · ${esc(gap.statement)}</h3>
    <div class="gap-cluster-line">支撑文献：${esc(gap.supportPaperIds.join('、'))}${gap.mergedFrom > 1 ? ` · 由 ${gap.mergedFrom} 个候选合并` : ''}${gap.type === 'G2' && blankDims ? ` · 空白维度：${esc(blankDims)}` : ''}</div>
    <p class="gap-blank">${esc(gap.blankReason)}</p>
    <div class="evidence-list">${evidence || '<p class="muted tiny">无证据</p>'}</div>
  </div>`;
}

function renderGaps() {
  renderBatchOverview();
  renderClusters();

  const g1 = state.gaps.filter((gap) => gap.type === 'G1');
  const g2 = state.gaps.filter((gap) => gap.type === 'G2');
  const g1Count = $('#g1Count');
  const g2Count = $('#g2Count');
  if (g1Count) g1Count.textContent = String(g1.length);
  if (g2Count) g2Count.textContent = String(g2.length);

  const list1 = $('#gapListG1');
  const list2 = $('#gapListG2');
  if (list1) {
    list1.innerHTML = g1.length
      ? g1.map((gap) => renderGapCard(gap)).join('')
      : '<div class="empty"><h3>没有强证据缺口</h3><p>作者自述局限/未来方向中未找到可定位证据。</p></div>';
  }
  if (list2) {
    list2.innerHTML = g2.length
      ? g2.map((gap) => renderGapCard(gap)).join('')
      : '<div class="empty"><h3>没有弱证据缺口</h3><p>未达到同簇 ≥3 篇、四维空档与无冲突的门槛。</p></div>';
  }
  const empty = $('#gapEmpty');
  if (empty) empty.classList.toggle('hidden', state.gaps.length > 0);

  renderExclusions();
}

function renderExclusions() {
  const list = $('#excludedList');
  const summary = $('#exclusionSummary');
  if (!list) return;
  const records = state.exclusionFilter === 'all'
    ? state.exclusions
    : state.exclusions.filter((record) => record.objectType === state.exclusionFilter);

  if (summary) {
    const paperCount = state.exclusions.filter((r) => r.objectType === 'paper').length;
    const gapCount = state.exclusions.filter((r) => r.objectType === 'gap').length;
    const topicCount = state.exclusions.filter((r) => r.objectType === 'topic').length;
    summary.textContent = state.exclusions.length
      ? `共 ${state.exclusions.length} 条 · 文献 ${paperCount} · 缺口 ${gapCount} · 选题 ${topicCount}`
      : '无排除记录';
  }

  $$('.chip-btn[data-exclusion-filter]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.exclusionFilter === state.exclusionFilter);
  });

  if (!records.length) {
    list.innerHTML = '<div class="ledger-empty">没有符合条件的排除记录。</div>';
    return;
  }
  const rows = records.map((record) => `<div class="ledger-row">
    <span class="ledger-id">${esc(record.id)}</span>
    <span>${esc(exclusionTypeLabel(record.objectType))}</span>
    <span class="ledger-object">${esc(record.objectId)}${record.objectLabel && record.objectLabel !== record.objectId ? `<br><span class="muted tiny">${esc(record.objectLabel)}</span>` : ''}</span>
    <span class="ledger-reason">${esc(record.reasonText)}</span>
    <span class="ledger-code">${esc(record.reasonCode)}</span>
    <span>${esc(exclusionStageLabel(record.stage))}</span>
  </div>`).join('');
  list.innerHTML = `<div class="ledger-row head"><span>编号</span><span>类型</span><span>对象</span><span>原因文本</span><span>原因码</span><span>阶段</span></div>${rows}`;
}

function renderTopicCard(topic, gap) {
  const evidence = (topic.evidence || []).map((item) => {
    const paper = state.papers.find((p) => p.id === item.paperId);
    const title = paper ? (paper.title || paper.fileName) : item.paperId;
    return `<button class="evidence-row" data-action="view-evidence" data-paper-id="${esc(item.paperId)}" data-page="${esc(item.pageNo)}" data-quote="${esc(item.quote)}" type="button">
      <span class="q">「${esc(item.quote)}」</span>
      <span class="src">${esc(item.paperId)} · ${esc(title)} · PDF 第 ${esc(item.pageNo)} 页 · ${matchBadge(item.matchStatus)}</span>
    </button>`;
  }).join('');
  return `<div class="topic-card">
    <h4>${esc(topic.id)} · ${esc(topic.title)}</h4>
    <dl class="topic-fields">
      <dt>研究问题</dt><dd>${esc(topic.researchQuestion)}</dd>
      <dt>方法设想</dt><dd>${esc(topic.methodIdea)}</dd>
      <dt>所需数据</dt><dd>${esc(topic.dataNeeded)}</dd>
      <dt>对应缺口</dt><dd>${esc(topic.gapId)} · ${esc(gap ? gap.statement : '对应缺口未找到')}</dd>
    </dl>
    <div class="evidence-list">${evidence || '<p class="muted tiny">无证据</p>'}</div>
    <div class="topic-actions">
      <button class="btn ghost small" data-action="goto-gap" data-gap-id="${esc(topic.gapId)}" type="button">回到对应缺口</button>
    </div>
  </div>`;
}

function renderTopics() {
  const summary = $('#topicSummary');
  const evidenceCount = state.gaps.reduce((sum, gap) => sum + (gap.evidence || []).length, 0);
  if (summary) {
    summary.innerHTML = [
      `<span>缺口 <b>${state.gaps.length}</b></span>`,
      `<span>选题 <b>${state.topics.length}</b></span>`,
      `<span>缺口证据 <b>${evidenceCount}</b></span>`,
      `<span>参考文献 <b>${state.papers.filter((p) => p.status === 'ok').length}</b></span>`
    ].join('');
  }

  const list = $('#topicList');
  if (list) {
    if (!state.topics.length) {
      list.innerHTML = `<div class="empty"><h3>没有可生成的选题</h3><p>${state.maxStep >= 3 ? '没有缺口生成满足实质要求的选题；请查看缺口页的排除台账。' : '完成分析后自动生成缺口与选题。'}</p></div>`;
    } else {
      const groups = new Map();
      state.topics.forEach((topic) => {
        if (!groups.has(topic.gapId)) groups.set(topic.gapId, []);
        groups.get(topic.gapId).push(topic);
      });
      let html = '';
      state.gaps.forEach((gap) => {
        const topics = groups.get(gap.id) || [];
        if (!topics.length) return;
        const badge = gap.type === 'G1'
          ? '<span class="badge strong">强证据</span>'
          : '<span class="badge weak">弱证据</span>';
        html += `<div class="topic-group">
          <div class="topic-group-head">
            <h3>${esc(gap.id)} · ${esc(gap.statement)} ${badge}</h3>
            <button class="btn ghost small" data-action="goto-gap" data-gap-id="${esc(gap.id)}" type="button">查看缺口与证据</button>
          </div>`;
        html += topics.map((topic) => renderTopicCard(topic, gap)).join('');
        html += '</div>';
      });
      list.innerHTML = html;
    }
  }

  const note = $('#exportNote');
  if (note) {
    if (state.maxStep < 3) {
      note.textContent = '完成分析后可用；缺口与选题会自动生成。';
    } else if (!state.gaps.length && !state.topics.length) {
      note.textContent = '没有可导出的缺口或选题；请查看缺口页的排除台账。';
    } else {
      note.textContent = `本批：缺口 ${state.gaps.length} · 选题 ${state.topics.length} · 缺口证据 ${evidenceCount} · 参考文献 ${state.papers.filter((p) => p.status === 'ok').length}。四种载体使用同一份数据。`;
    }
  }

  const enabled = state.maxStep >= 3 && (state.gaps.length > 0 || state.topics.length > 0);
  ['exportMdBtn', 'exportWordBtn', 'exportCsvGapBtn', 'exportCsvEvidenceBtn', 'exportCsvTopicBtn'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.setAttribute('aria-disabled', enabled ? 'false' : 'true');
  });
  renderExportStatus();
}

function renderExportStatus() {
  const el = $('#exportStatus');
  if (!el) return;
  if (!state.exportedKinds.length) {
    el.textContent = state.maxStep >= 3 ? '尚未导出' : '尚未生成结果';
    el.className = 'muted';
    return;
  }
  el.textContent = `已导出：${state.exportedKinds.join('、')}`;
  el.className = 'export-status-ok';
}

/* ---------------- 页面切换 ---------------- */

function showPage(step) {
  state.step = step;
  $$('.page').forEach((page) => page.classList.add('hidden'));
  const el = document.getElementById(`page-${PAGE_NAMES[step]}`);
  if (el) el.classList.remove('hidden');
  if (step === 1) renderUpload();
  if (step === 2) renderReview();
  if (step === 3) renderGaps();
  if (step === 4) renderTopics();
  renderStepper();
  renderUnsaved();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function goStep(step) {
  if (step > state.maxStep) {
    toast(state.maxStep < 2 ? '请先完成上传与分析。' : '请先完成分析，结果会自动生成。');
    return;
  }
  showPage(step);
}

function focusGap(gapId) {
  state.focusGapId = gapId;
  if (state.maxStep >= 3) {
    showPage(3);
    setTimeout(() => {
      const el = document.getElementById(`gap-${gapId}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.classList.add('focus');
        setTimeout(() => el.classList.remove('focus'), 2400);
      }
      state.focusGapId = null;
    }, 80);
  }
}

function renderAll() {
  renderMode();
  renderKeyStatus();
  renderConsent();
  renderUpload();
  renderStepper();
  renderUnsaved();
  if (state.maxStep >= 2) renderReview();
  renderGaps();
  renderTopics();
  if (state.logs.length || state.running) renderRun();
}

/* ---------------- PDF 查看器 / 证据高亮 ---------------- */

function pageTextFor(paper, pageNo) {
  if (!paper || !Array.isArray(paper.pages)) return '';
  const page = paper.pages.find((item) => item.pageNo === pageNo);
  return page ? String(page.text || '') : '';
}

function buildTextHighlightHtml(text, quote) {
  const raw = String(text || '');
  const q = String(quote || '').trim();
  if (!q) return { html: `<p>${esc(raw)}</p>`, matched: false };

  const exact = raw.indexOf(q);
  if (exact >= 0) {
    return {
      html: `<p>${esc(raw.slice(0, exact))}<mark>${esc(q)}</mark>${esc(raw.slice(exact + q.length))}</p>`,
      matched: true
    };
  }

  const quoteNorm = normalizeForMatch(q);
  if (!quoteNorm) return { html: `<p>${esc(raw)}</p>`, matched: false };

  let norm = '';
  const map = [];
  let offset = 0;
  for (const ch of raw) {
    const n = normalizeForMatch(ch);
    for (const c of n) {
      norm += c;
      map.push(offset);
    }
    offset += ch.length;
  }
  const pos = norm.indexOf(quoteNorm);
  if (pos < 0) return { html: `<p>${esc(raw)}</p>`, matched: false };

  const start = map[pos];
  const end = pos + quoteNorm.length < map.length
    ? map[pos + quoteNorm.length]
    : raw.length;
  return {
    html: `<p>${esc(raw.slice(0, start))}<mark>${esc(raw.slice(start, end))}</mark>${esc(raw.slice(end))}</p>`,
    matched: true
  };
}

function normalizedItemIndexes(items, quote) {
  const quoteNorm = normalizeForMatch(quote);
  if (!quoteNorm) return null;
  let norm = '';
  const map = [];
  items.forEach((item, index) => {
    for (const ch of item.str) {
      const n = normalizeForMatch(ch);
      for (const c of n) {
        norm += c;
        map.push(index);
      }
    }
  });
  const pos = norm.indexOf(quoteNorm);
  if (pos < 0) return null;
  const end = Math.min(norm.length, pos + quoteNorm.length);
  const indexes = new Set();
  for (let i = pos; i < end; i += 1) {
    if (map[i] !== undefined) indexes.add(map[i]);
  }
  return indexes;
}

function showPdfStatus(kind, text) {
  const el = $('#pdfStatus');
  if (!el) return;
  if (!text) {
    el.textContent = '';
    el.className = 'notice-inline hidden';
    return;
  }
  el.textContent = text;
  el.className = `notice-inline ${kind === 'ok' ? 'pdf-status-ok' : 'pdf-status-bad'}`;
  el.classList.remove('hidden');
}

function setLocationBadge(kind, text) {
  const el = $('#pdfLocationBadge');
  if (!el) return;
  el.textContent = text;
  el.className = 'badge ' + (kind === 'ok' ? 'ok' : kind === 'bad' ? 'warn' : 'neutral');
}

function clearHighlightLayer() {
  const layer = $('#pdfHighlightLayer');
  if (layer) layer.innerHTML = '';
}

function closeViewer() {
  const overlay = $('#pdfOverlay');
  if (overlay) overlay.classList.add('hidden');
  if (state.viewer && state.viewer.renderTask) {
    try {
      state.viewer.renderTask.cancel();
    } catch (err) {
      /* 忽略 */
    }
    state.viewer.renderTask = null;
  }
  state.viewer = null;
  clearHighlightLayer();
  const fallback = $('#pdfFallback');
  if (fallback) {
    fallback.innerHTML = '';
    fallback.classList.add('hidden');
  }
  const stage = $('#pdfStage');
  if (stage) stage.classList.remove('hidden');
  showPdfStatus('', '');
}

async function getPdfDoc(paper) {
  if (!paper || !paper.fileRef) throw new Error('找不到原文件句柄');
  if (!pdfDocCache.has(paper.id)) {
    const promise = openPdfDocument(paper.fileRef);
    pdfDocCache.set(paper.id, promise);
  }
  try {
    return await pdfDocCache.get(paper.id);
  } catch (err) {
    pdfDocCache.delete(paper.id);
    throw err;
  }
}

function destroyPdfDocs() {
  for (const value of pdfDocCache.values()) {
    Promise.resolve(value)
      .then((doc) => {
        if (doc && typeof doc.destroy === 'function') doc.destroy();
      })
      .catch(() => {});
  }
  pdfDocCache.clear();
}

function renderMockOrFallbackViewer(paper, pageNo, quote, label) {
  const stage = $('#pdfStage');
  const fallback = $('#pdfFallback');
  if (stage) stage.classList.add('hidden');
  if (fallback) fallback.classList.remove('hidden');

  const text = pageTextFor(paper, pageNo);
  clearHighlightLayer();
  if (!text) {
    if (fallback) {
      fallback.innerHTML = `<p>${esc(quote || '页面文本不可用。')}</p><p class="hint">未找到该页解析文本；仅显示证据句。</p>`;
    }
    setLocationBadge('bad', '仅页级定位');
    showPdfStatus('bad', `仅页级定位：未找到 PDF 第 ${pageNo} 页的文本层内容。`);
    return;
  }

  const highlighted = buildTextHighlightHtml(text, quote || '');
  if (fallback) {
    fallback.innerHTML = `${highlighted.html}<p class="hint">${esc(label)}</p>`;
  }
  if (!quote) {
    setLocationBadge('neutral', '页面文本');
    showPdfStatus('', '');
  } else if (highlighted.matched) {
    setLocationBadge('ok', '已高亮原句');
    showPdfStatus('ok', `已在 PDF 第 ${pageNo} 页的文本层匹配原句并高亮。`);
  } else {
    setLocationBadge('bad', '仅页级定位');
    showPdfStatus('bad', `仅页级定位：原句未能在 PDF 第 ${pageNo} 页文本中匹配；已定位到该页。`);
  }
}

function cancelViewerRender(viewer) {
  if (!viewer || !viewer.renderTask) return Promise.resolve();
  const previous = viewer.renderTask;
  viewer.renderTask = null;
  try {
    previous.cancel();
  } catch (err) {
    /* 忽略 */
  }
  return Promise.resolve(previous.promise).catch(() => {});
}

async function renderViewerPage() {
  const viewer = state.viewer;
  if (!viewer) return;
  const { paper, pageNo, quote, token } = viewer;
  const total = Math.max(1, Number(viewer.total) || 1);
  const clamped = Math.min(total, Math.max(1, Number(pageNo) || 1));
  viewer.pageNo = clamped;

  const title = $('#pdfTitle');
  const meta = $('#pdfMeta');
  const input = $('#pdfPageInput');
  const totalEl = $('#pdfPageTotal');
  const prev = $('#pdfPrevBtn');
  const next = $('#pdfNextBtn');
  if (title) title.textContent = paper ? (paper.title || paper.fileName) : 'PDF 查看器';
  if (meta) meta.textContent = `${paper ? paper.fileName : '未知文献'} · ${paper ? paper.id : ''} · PDF 第 ${clamped} 页`;
  if (input) {
    input.value = String(clamped);
    input.max = String(total);
  }
  if (totalEl) totalEl.textContent = String(total);
  if (prev) prev.disabled = clamped <= 1;
  if (next) next.disabled = clamped >= total;

  // 快速翻页时取消上一次仍在进行的 canvas 渲染，避免同一 canvas 渲染重叠。
  const cancelPrevious = cancelViewerRender(viewer);

  if (state.mock || !paper || !paper.fileRef) {
    await cancelPrevious;
    const label = state.mock
      ? '示例模式：模拟页面（未加载真实 PDF；高亮为等价的可见高亮）。'
      : '原文件句柄不可用，已显示解析文本（请重新选择文件以使用 canvas 渲染）。';
    renderMockOrFallbackViewer(paper, clamped, quote, label);
    return;
  }

  const stage = $('#pdfStage');
  const fallback = $('#pdfFallback');
  if (stage) stage.classList.remove('hidden');
  if (fallback) fallback.classList.add('hidden');
  clearHighlightLayer();
  setLocationBadge('neutral', '加载中');
  showPdfStatus('', '');

  try {
    await cancelPrevious;
    if (!state.viewer || state.viewer.token !== token) return;
    const doc = await getPdfDoc(paper);
    if (!state.viewer || state.viewer.token !== token) return;
    const canvas = $('#pdfCanvas');
    let myTask = null;
    const result = await renderPdfPage(doc, clamped, canvas, {
      onRenderTask: (task) => {
        myTask = task;
        viewer.renderTask = task;
      }
    });
    if (viewer.renderTask === myTask) viewer.renderTask = null;
    if (!state.viewer || state.viewer.token !== token) return;

    const layer = $('#pdfHighlightLayer');
    if (layer) layer.innerHTML = '';
    if (!quote) {
      setLocationBadge('neutral', '页面');
      showPdfStatus('', '');
      return;
    }

    const indexes = normalizedItemIndexes(result.items, quote);
    if (indexes && indexes.size) {
      if (layer) {
        layer.innerHTML = Array.from(indexes).map((index) => {
          const item = result.items[index];
          const x = Number.isFinite(item.x) ? item.x : 0;
          const y = Number.isFinite(item.y) ? item.y : 0;
          const w = Number.isFinite(item.w) ? item.w : 1;
          const h = Number.isFinite(item.h) ? item.h : 1;
          return `<div class="pdf-hl" style="left:${x}px;top:${y}px;width:${w}px;height:${h}px"></div>`;
        }).join('');
      }
      setLocationBadge('ok', '已高亮原句');
      showPdfStatus('ok', `已在 PDF 第 ${clamped} 页的文本层匹配原句并高亮。`);
    } else if (normalizeForMatch(result.pageText).includes(normalizeForMatch(quote))) {
      setLocationBadge('bad', '仅页级定位');
      showPdfStatus('bad', `仅页级定位：原句已在本页文本中匹配，但无法计算文本层高亮区域；已定位到 PDF 第 ${clamped} 页。`);
    } else {
      setLocationBadge('bad', '仅页级定位');
      showPdfStatus('bad', `仅页级定位：原句未能在 PDF 第 ${clamped} 页文本中匹配；已定位到该页。`);
    }
  } catch (err) {
    if (!state.viewer || state.viewer.token !== token) return;
    viewer.renderTask = null;
    if (err && err.name === 'RenderingCancelledException') return;
    renderMockOrFallbackViewer(
      paper,
      clamped,
      quote,
      `PDF 渲染组件加载/渲染失败（${sanitizeError(err)}）；已回退显示解析文本。`
    );
    showPdfStatus('bad', `PDF 渲染失败，已回退到解析文本；${normalizeForMatch(pageTextFor(paper, clamped)).includes(normalizeForMatch(quote)) ? '原句已匹配' : '仅页级定位'}。`);
  }
}

function openViewer({ paperId, page, quote }) {
  const paper = state.papers.find((p) => p.id === paperId);
  const total = Math.max(1, Number(paper && (paper.pageCount || (paper.pages && paper.pages.length))) || 1);
  const pageNo = Math.min(total, Math.max(1, Number(page) || 1));
  viewerSeq += 1;
  state.viewer = {
    paperId,
    paper,
    pageNo,
    quote: String(quote || ''),
    total,
    token: viewerSeq
  };
  const overlay = $('#pdfOverlay');
  if (overlay) overlay.classList.remove('hidden');
  const stage = $('#pdfStage');
  if (stage) stage.scrollTop = 0;
  renderViewerPage();
}

function viewerStep(delta) {
  if (!state.viewer) return;
  const next = state.viewer.pageNo + delta;
  if (next < 1 || next > state.viewer.total) return;
  state.viewer.pageNo = next;
  state.viewer.token += 1;
  renderViewerPage();
}

function viewerJump(value) {
  if (!state.viewer) return;
  const n = Number(value);
  if (!Number.isInteger(n)) {
    $('#pdfPageInput').value = String(state.viewer.pageNo);
    return;
  }
  const clamped = Math.min(state.viewer.total, Math.max(1, n));
  state.viewer.pageNo = clamped;
  state.viewer.token += 1;
  renderViewerPage();
}

/* ---------------- 导出 ---------------- */

function buildExportContext() {
  return {
    batch: state.batch,
    counts: computeCounts(),
    papers: state.papers.filter((paper) => paper.status === 'ok'),
    gaps: state.gaps.slice(),
    topics: state.topics.slice(),
    clusters: state.clusters.slice(),
    exclusions: state.exclusions.slice(),
    cost: state.costTracker ? state.costTracker.spent : 0,
    mode: state.mock ? '示例模式' : '真实模式',
    exportedAt: new Date().toISOString(),
    runDurationMs: state.runStartedAt && state.runEndedAt ? state.runEndedAt - state.runStartedAt : 0,
    synthesisSeconds: state.synthElapsedSec,
    mock: state.mock
  };
}

function canExport() {
  return state.maxStep >= 3 && (state.gaps.length > 0 || state.topics.length > 0);
}

function markExported(kind) {
  if (!state.exportedKinds.includes(kind)) state.exportedKinds.push(kind);
  state.exported = true;
  renderUnsaved();
  renderExportStatus();
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = sanitizeFileName(filename);
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function downloadText(text, filename, mime) {
  downloadBlob(new Blob([text], { type: mime || 'text/plain;charset=utf-8' }), filename);
}

function exportMarkdown() {
  if (!canExport()) {
    showBlock('暂无可导出结果', '<p>请先完成分析，并确认至少有一个满足门槛的缺口或选题。</p>');
    return;
  }
  try {
    const ctx = buildExportContext();
    const text = buildMarkdownReport(ctx);
    downloadText(text, `研究缺口报告_${timestampForFile()}.md`, 'text/markdown;charset=utf-8');
    markExported('Markdown');
    toast('已导出 Markdown。');
  } catch (err) {
    showBlock(
      'Markdown 导出失败',
      `<p>${esc(sanitizeError(err))}</p><p>网页结果已保留；可重试或改用 CSV。</p>`
    );
  }
}

function exportCsv(kind) {
  if (!canExport()) {
    showBlock('暂无可导出结果', '<p>请先完成分析，并确认至少有一个满足门槛的缺口或选题。</p>');
    return;
  }
  const names = {
    gap: `缺口表_${timestampForFile()}.csv`,
    evidence: `证据表_${timestampForFile()}.csv`,
    topic: `选题表_${timestampForFile()}.csv`
  };
  const labels = { gap: '缺口表', evidence: '证据表', topic: '选题表' };
  try {
    const text = buildCsvText(buildExportContext(), kind);
    downloadText(text, names[kind], 'text/csv;charset=utf-8');
    markExported(`CSV-${labels[kind]}`);
    toast(`已导出 CSV：${labels[kind]}（UTF-8 BOM）。`);
  } catch (err) {
    showBlock(
      'CSV 导出失败',
      `<p>${esc(sanitizeError(err))}</p><p>网页结果已保留；可重试或改用 Markdown。</p>`
    );
  }
}

function loadDocxLib() {
  if (window.docx && window.docx.Document && window.docx.Packer) return Promise.resolve(window.docx);
  if (docxLoadPromise) return docxLoadPromise;
  docxLoadPromise = new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const timer = setTimeout(() => {
      docxLoadPromise = null;
      finish(reject, new Error(`加载 docx ${DOCX_VERSION} 超时（20 秒）；请检查网络后重试`));
    }, 20000);
    const script = document.createElement('script');
    script.src = DOCX_CDN;
    script.async = true;
    script.crossOrigin = 'anonymous';
    script.onload = () => {
      if (window.docx && window.docx.Document && window.docx.Packer) {
        finish(resolve, window.docx);
      } else {
        docxLoadPromise = null;
        finish(reject, new Error(`docx ${DOCX_VERSION} 已加载但未找到 Document/Packer`));
      }
    };
    script.onerror = () => {
      docxLoadPromise = null;
      finish(reject, new Error(`无法从 CDN 加载 docx ${DOCX_VERSION}`));
    };
    document.head.appendChild(script);
  });
  return docxLoadPromise;
}

async function exportWord() {
  if (!canExport()) {
    showBlock('暂无可导出结果', '<p>请先完成分析，并确认至少有一个满足门槛的缺口或选题。</p>');
    return;
  }
  const btn = $('#exportWordBtn');
  if (btn) {
    btn.setAttribute('aria-busy', 'true');
    btn.textContent = '正在生成 Word…';
  }
  try {
    const docx = await loadDocxLib();
    const blob = await buildDocxBlob(buildExportContext(), docx);
    downloadBlob(blob, `研究缺口报告_${timestampForFile()}.docx`);
    markExported('Word');
    toast('已导出 Word（.docx）。');
  } catch (err) {
    showBlock(
      'Word 生成失败',
      `<p>${esc(sanitizeError(err))}</p><p>网页结果已保留；可先导出 Markdown（.md，内容与 Word 一致），或检查网络后重试。</p><p class="hint">docx 版本：${esc(DOCX_VERSION)}。</p>`
    );
  } finally {
    if (btn) {
      btn.removeAttribute('aria-busy');
      btn.textContent = '导出 Word (.docx)';
    }
  }
}

/* ---------------- 运行控制 ---------------- */

function shouldStop(token) {
  return state.runToken !== token || state.cancelled || Boolean(state.stopReason);
}

function isRunActive(token) {
  return state.runToken === token && !state.cancelled && !state.stopReason;
}

function waitIfPaused() {
  if (!state.paused || state.cancelled || state.stopReason) return Promise.resolve();
  return new Promise((resolve) => {
    state.resumeWaiters.push(resolve);
  });
}

function resumeAll() {
  const waiters = state.resumeWaiters;
  state.resumeWaiters = [];
  waiters.forEach((resolve) => resolve());
}

function togglePause() {
  if (!state.running) {
    toast('当前没有正在运行的分析。');
    return;
  }
  if (state.budgetStopped) {
    toast('费用硬上限已暂停，不提供继续超限。');
    return;
  }
  if (state.paused) {
    state.paused = false;
    resumeAll();
    pushLog('已继续分析。');
    toast('已继续分析。');
  } else {
    state.paused = true;
    pushLog('已暂停；当前请求完成后停止发起新请求。');
    toast('已暂停。');
  }
  renderRun();
  renderStartHint();
}

function cancelRun() {
  if (!state.running) {
    toast('当前没有正在运行的分析。');
    return;
  }
  confirmDialog({
    title: '取消本次分析？',
    html: '<p>取消后本次结果不保留；已产生的 API 费用仍会计入。</p><p>文件清单与同意勾选会保留。</p>',
    confirmLabel: '确认取消',
    cancelLabel: '继续分析',
    danger: true
  }).then((ok) => {
    if (!ok) return;
    state.cancelled = true;
    state.paused = false;
    resumeAll();
    if (state.abortController) {
      try {
        state.abortController.abort();
      } catch (err) {
        /* 忽略 */
      }
    }
    toast('已取消本次分析；文件清单保留。');
    setTimeout(() => resetAll({ keepFiles: true, keepConsent: true }), 0);
  });
}

function markPaperExcluded(paper, reason) {
  paper.status = 'excluded';
  paper.parseStatus = 'excluded';
  paper.failReason = reason;
  addExclusion({
    objectType: 'paper',
    objectId: paper.id,
    reasonCode: 'parse_excluded',
    reasonText: reason,
    stage: 'parse',
    objectLabel: paper.fileName
  });
  pushLog(`${paper.id} 已排除：${reason}`);
}

function parseErrorMessage(err) {
  const name = err && err.name ? err.name : '';
  const message = err && err.message ? String(err.message) : '';
  if (name === 'PasswordException' || /password/i.test(message)) {
    return '文件受密码保护，无法解析';
  }
  if (name === 'InvalidPDFException' || /invalid pdf/i.test(message)) {
    return '文件无法解析或已损坏';
  }
  if (/worker|fake worker/i.test(message)) {
    return 'PDF 解析组件加载失败（CDN/Worker）；请检查网络后重试';
  }
  return `解析失败：${sanitizeError(err)}`;
}

function assignPaperMetadata(paper) {
  const extraction = paper.extraction || {};
  const title = extraction.title && extraction.title !== '未识别' ? extraction.title : '';
  paper.title = title;
  paper.authors = Array.isArray(extraction.authors) ? extraction.authors : [];
  paper.year = extraction.year || null;
  const firstPages = (paper.pages || []).slice(0, 3).map((p) => p.text || '').join('\n');
  paper.doi = extraction.doi || extractDoiFromText(firstPages);
  paper.meta = extraction.meta || {
    sourceType: 'unknown',
    journal: null,
    volume: null,
    issue: null,
    pages: null,
    publisher: null,
    place: null
  };
}

async function processPaper(paper, token) {
  if (shouldStop(token)) return;
  await waitIfPaused();
  if (shouldStop(token)) return;

  try {
    const parts = [];
    let input = 0;
    let output = 0;
    let cost = 0;

    for (const chunk of paper.chunks) {
      if (shouldStop(token)) return;
      await waitIfPaused();
      if (shouldStop(token)) return;

      const result = await extractChunk({
        apiKey: state.runKey,
        paperId: paper.id,
        pages: paper.pages,
        pageStart: chunk.pageStart,
        pageEnd: chunk.pageEnd,
        costTracker: state.costTracker,
        signal: state.abortController ? state.abortController.signal : undefined,
        onRetry: (info) => pushLog(
          `${paper.id} 重试第 ${info.attempt} 次：${info.error.code || 'retry'}，等待 ${info.delay}ms`
        )
      });

      if (!isRunActive(token)) return;
      parts.push(result.extraction);
      input += result.usage.input;
      output += result.usage.output;
      cost += result.costCNY;
      updateRunCounts();
      renderRun();
    }

    if (!isRunActive(token)) return;
    paper.extraction = mergeExtractions(parts);
    assignPaperMetadata(paper);
    paper.tokenUsage = { input, output };
    paper.costCNY = cost;
    paper.status = 'ok';
    pushLog(`${paper.id} 抽取完成：${paper.pageCount} 页，输入 ${input} tokens / 输出 ${output} tokens / ${fmtCNY(cost)}。`);
  } catch (err) {
    if (!isRunActive(token)) return;
    if (err instanceof BudgetError || (err instanceof LlmError && err.pause)) {
      if (!state.stopReason) state.stopReason = err;
      if (state.abortController) {
        try {
          state.abortController.abort();
        } catch (abortErr) {
          /* 忽略 */
        }
      }
      throw err;
    }
    paper.status = 'failed';
    paper.failReason = sanitizeError(err);
    pushLog(`${paper.id} 抽取失败：${paper.failReason}`);
  }

  if (!isRunActive(token)) return;
  updateRunCounts();
  renderRun();
}

async function runPool(items, concurrency, worker, token) {
  let next = 0;
  const runners = [];
  const count = Math.min(concurrency, items.length);
  for (let i = 0; i < count; i += 1) {
    runners.push((async () => {
      while (true) {
        if (shouldStop(token)) return;
        const index = next;
        next += 1;
        if (index >= items.length) return;
        await worker(items[index], index);
        if (shouldStop(token)) return;
      }
    })());
  }
  const results = await Promise.allSettled(runners);
  const rejected = results.find((result) => result.status === 'rejected');
  if (rejected && !shouldStop(token)) throw rejected.reason;
}

function buildMockPapers() {
  const accepted = state.files.filter((file) => file.status === 'ok');
  const templates = createMockPapers();
  if (!accepted.length) return templates;
  return accepted.map((file, index) => {
    const template = templates[index % templates.length];
    return {
      ...template,
      id: `MOCK-P${index + 1}`,
      fileName: file.name,
      fileSize: file.size
    };
  });
}

function dedupeBeforeSynthesis() {
  const analyzed = state.papers.filter((paper) => paper.status === 'ok');
  const { kept, duplicates } = findDuplicatePapers(analyzed);
  duplicates.forEach(({ paper, original, reason }) => {
    paper.status = 'excluded';
    paper.failReason = `重复文献：与 ${original.id} 重复（${reason}）`;
    addExclusion({
      objectType: 'paper',
      objectId: paper.id,
      reasonCode: 'duplicate_paper',
      reasonText: paper.failReason,
      stage: 'extract',
      objectLabel: paper.title || paper.fileName
    });
    pushLog(`${paper.id} 判重排除：${paper.failReason}`);
  });
  reindexExclusions();
  updateRunCounts();
  renderRun();
  return kept;
}

function finalizeSynthesis(result, synthesisCost) {
  state.clusters = result.clusters;
  state.gaps = result.gaps;
  state.topics = result.topics;
  result.exclusions.forEach((record) => {
    addExclusion({
      objectType: record.objectType,
      objectId: record.objectId,
      reasonCode: record.reasonCode,
      reasonText: record.reasonText,
      stage: record.stage,
      objectLabel: record.objectLabel
    });
  });
  reindexExclusions();
  stopSynthesisTimer();
  if (!state.synthTimingLogged && state.synthElapsedSec !== null) {
    state.synthTimingLogged = true;
    pushLog(`综合用时 ${state.synthElapsedSec} 秒。`);
  }
  state.synthesisStats = result.stats;
  state.synthesisError = null;
  state.running = false;
  state.paused = false;
  state.phase = result.gaps.length ? 'done' : 'gaps_empty';
  state.maxStep = 4;
  state.runEndedAt = Date.now();
  if (state.batch) {
    state.batch.status = 'done';
    state.batch.synthStatus = 'ok';
    state.batch.synthesisCostCNY = synthesisCost || 0;
    state.batch.synthesisSeconds = state.synthElapsedSec;
  }
  updateRunCounts();
  renderAll();
  if (!result.gaps.length) {
    showPage(3);
    openModal({
      title: '未发现满足门槛的缺口',
      html: `<p>本批已排除 <b>${state.exclusions.length}</b> 条对象；没有满足证据门槛的缺口，因此不生成选题。</p><p>可查看排除台账，或补充同主题文献后重新分析。</p>`,
      actions: [
        { label: '查看排除台账', cls: 'primary' },
        { label: '返回抽取核对', cls: 'secondary', onClick: () => showPage(2) }
      ]
    });
    return;
  }

  showPage(2);
  const g1 = state.gaps.filter((g) => g.type === 'G1').length;
  const g2 = state.gaps.filter((g) => g.type === 'G2').length;
  toast(`分析完成：缺口 ${state.gaps.length}（G1 ${g1} / G2 ${g2}）· 选题 ${state.topics.length}。`);
}

function handleSynthesisFailure(err) {
  stopSynthesisTimer();
  if (!state.synthTimingLogged && state.synthElapsedSec !== null) {
    state.synthTimingLogged = true;
    pushLog(`综合失败，计时已停止；综合用时 ${state.synthElapsedSec} 秒。`);
  }
  if (err instanceof BudgetError || (err instanceof LlmError && err.pause)) {
    if (!state.stopReason) state.stopReason = err;
    handleStop();
    return;
  }
  const message = sanitizeError(err);
  state.synthesisError = message;
  state.running = false;
  state.paused = false;
  state.phase = 'synth_failed';
  state.runEndedAt = Date.now();
  state.maxStep = Math.max(state.maxStep, 2);
  if (state.batch) {
    state.batch.status = 'error';
    state.batch.synthStatus = 'failed';
  }
  addExclusion({
    objectType: 'gap',
    objectId: 'SYNTH',
    reasonCode: 'synth_failed',
    reasonText: `综合失败：${message}`,
    stage: 'gap',
    objectLabel: '综合阶段'
  });
  reindexExclusions();
  updateRunCounts();
  renderAll();
  showPage(2);
  openModal({
    title: '综合失败，缺口与选题未生成',
    html: `<p>${esc(message)}</p><p>抽取结果已保留，可继续核对；本批已标记为综合失败。排除台账记录为 SYNTH / synth_failed。</p>`,
    actions: [
      { label: '查看抽取结果', cls: 'primary' },
      {
        label: '查看排除台账',
        cls: 'secondary',
        onClick: () => {
          if (state.maxStep >= 3) showPage(3);
          else toast('排除台账在缺口页；本批当前为综合失败，资格未生成。');
        }
      }
    ]
  });
}

async function runSynthesisPhase(token, { mock }) {
  if (!isRunActive(token)) return;
  state.phase = 'synth';
  updateRunCounts();
  renderRun();
  renderAll();
  pushLog(mock ? '开始示例综合：走同一套 M3 校验、合并、排序与选题逻辑。' : `开始综合：调用 ${MODELS.synth} 生成主题簇、缺口与选题。`);

  const kept = dedupeBeforeSynthesis();
  if (!isRunActive(token)) return;
  if (!kept.length) {
    state.stopReason = new LlmError('判重后没有可用于综合的文献。', { code: 'no_valid', pause: true });
    handleStop();
    return;
  }

  startSynthesisTimer();

  if (mock) {
    try {
      const raw = buildMockSynthesis();
      const result = processSynthesis({ papers: kept, synthesis: raw });
      if (!isRunActive(token)) return;
      finalizeSynthesis(result, 0);
    } catch (err) {
      handleSynthesisFailure(err);
    }
    return;
  }

  const messages = buildSynthesisMessages({ papers: kept });
  const paperIds = kept.map((paper) => paper.id);
  const validate = (raw) => validateSynthesisShape(raw, paperIds);
  let synthesisCost = 0;

  try {
    let result = await synthesizeGapsAndTopics({
      apiKey: state.runKey,
      messages,
      repairBuilder: (reason) => buildSynthesisMessages({ papers: kept, repairReason: reason }),
      validate,
      costTracker: state.costTracker,
      signal: state.abortController ? state.abortController.signal : undefined,
      onRetry: (info) => pushLog(`综合重试第 ${info.attempt} 次：${info.error.code || 'retry'}，等待 ${info.delay}ms`)
    });
    synthesisCost += result.costCNY;

    const failures = collectEvidenceFailures(result.data, kept);
    if (failures.length) {
      pushLog(`综合证据定位失败 ${failures.length} 条，按 PRD 重试 1 次。`);
      const detail = failures.slice(0, 10).map((item) => (
        `${item.context}：${item.paperId || '?'} 第 ${item.pageNo || '?'} 页「${String(item.quote || '').slice(0, 40)}」（${item.reason}）`
      )).join('；');
      const repairMessages = buildSynthesisMessages({
        papers: kept,
        repairReason: `以下证据未能在对应页文本中匹配，请改用文献摘要 evidence 中逐字存在、页码正确的原文，或删除该证据：${detail}`
      });
      const second = await synthesizeGapsAndTopics({
        apiKey: state.runKey,
        messages: repairMessages,
        validate,
        costTracker: state.costTracker,
        signal: state.abortController ? state.abortController.signal : undefined,
        onRetry: (info) => pushLog(`综合证据修复重试第 ${info.attempt} 次：${info.error.code || 'retry'}，等待 ${info.delay}ms`)
      });
      synthesisCost += second.costCNY;
      result = second;
    }

    if (!isRunActive(token)) return;
    const processed = processSynthesis({ papers: kept, synthesis: result.data });
    finalizeSynthesis(processed, synthesisCost);
  } catch (err) {
    if (!isRunActive(token)) return;
    handleSynthesisFailure(err);
  }
}

async function runMock(token) {
  state.phase = 'extract';
  state.runStartedAt = Date.now();
  state.papers = buildMockPapers();
  state.total = state.papers.length;
  updateRunCounts();
  renderRun();
  pushLog(`示例模式：${state.papers.length} 篇内置文献；不调用 DeepSeek API，费用 ¥0。`);

  for (const paper of state.papers) {
    if (!isRunActive(token)) return;
    await waitIfPaused();
    if (!isRunActive(token)) return;
    await delay(260);
    if (!isRunActive(token)) return;
    paper.status = 'ok';
    paper.costCNY = 0;
    updateRunCounts();
    pushLog(`${paper.id} 抽取完成（示例）：${paper.pageCount} 页。`);
    renderRun();
  }

  await runSynthesisPhase(token, { mock: true });
}

async function runReal(token) {
  state.phase = 'parse';
  state.runStartedAt = Date.now();
  const accepted = state.files.filter((file) => file.status === 'ok');
  state.papers = accepted.map((file, index) => ({
    id: `P${index + 1}`,
    batchId: state.batch ? state.batch.id : null,
    fileName: file.name,
    fileHash: file.hash,
    fileRef: file.file,
    fileSize: file.size,
    fileAvailable: true,
    title: '',
    authors: [],
    year: null,
    doi: null,
    meta: { sourceType: 'unknown', journal: null, volume: null, issue: null, pages: null, publisher: null, place: null },
    pageCount: 0,
    parseStatus: 'pending',
    status: 'pending',
    failReason: null,
    retryCount: 0,
    tokenUsage: { input: 0, output: 0 },
    costCNY: 0,
    chunks: [],
    pages: [],
    extraction: null
  }));
  state.total = state.papers.length;
  state.abortController = new AbortController();
  updateRunCounts();
  renderRun();
  pushLog(`开始解析 ${state.papers.length} 篇 PDF。`);

  for (const paper of state.papers) {
    if (!isRunActive(token)) return;
    await waitIfPaused();
    if (!isRunActive(token)) return;

    try {
      const parsed = await parsePdfFile(paper.fileRef);
      if (!isRunActive(token)) return;

      paper.pageCount = parsed.pageCount;
      paper.pages = parsed.pages;

      if (parsed.tooLong) {
        markPaperExcluded(paper, '文献超过 1200 页，已排除');
      } else if (!parsed.pageCount) {
        markPaperExcluded(paper, 'PDF 没有可解析页面，已排除');
      } else if (parsed.textRatio < MIN_TEXT_RATIO) {
        markPaperExcluded(
          paper,
          `未检测到有效文字层（可打印/CJK 比例 ${(parsed.textRatio * 100).toFixed(1)}%）；本期不支持 OCR`
        );
      } else {
        paper.parseStatus = 'ok';
        paper.chunks = chunkPages(parsed.pages, { maxTokens: 80000, maxPages: 600 });
        if (!paper.chunks.length) {
          markPaperExcluded(paper, '未获取到可抽取的文本块，已排除');
        } else {
          pushLog(`${paper.id} 解析完成：${paper.pageCount} 页，${paper.chunks.length} 个分块。`);
        }
      }
    } catch (err) {
      if (!isRunActive(token)) return;
      markPaperExcluded(paper, parseErrorMessage(err));
    }

    if (!isRunActive(token)) return;
    updateRunCounts();
    renderRun();
  }

  if (state.runToken !== token || state.cancelled) return;
  if (state.stopReason) {
    handleStop();
    return;
  }

  const valid = state.papers.filter((paper) => paper.status === 'pending' && paper.parseStatus === 'ok');
  if (!valid.length) {
    state.stopReason = new LlmError('全部文献不可用；请检查格式、文本层或页数。', {
      code: 'no_valid',
      pause: true
    });
    handleStop();
    return;
  }

  state.phase = 'extract';
  updateRunCounts();
  renderRun();
  pushLog(`开始逐篇抽取：${valid.length} 篇，并发 3。`);

  try {
    await runPool(valid, 3, (paper) => processPaper(paper, token), token);
  } catch (err) {
    if (!state.stopReason) state.stopReason = err;
  }

  if (state.runToken !== token || state.cancelled) return;
  if (state.stopReason) {
    handleStop();
    return;
  }

  await runSynthesisPhase(token, { mock: false });
}

function handleStop() {
  stopSynthesisTimer();
  if (state.synthElapsedSec !== null && !state.synthTimingLogged) {
    state.synthTimingLogged = true;
    pushLog(`综合计时停止；综合用时 ${state.synthElapsedSec} 秒。`);
  }
  state.running = false;
  state.paused = false;
  state.runEndedAt = Date.now();
  const stop = state.stopReason;
  const isBudget = stop instanceof BudgetError || (stop && stop.code === 'budget');
  const isKey = stop instanceof LlmError && (stop.status === 401 || stop.status === 403);
  const isNetwork = stop instanceof LlmError && stop.code === 'network';
  if (isBudget) state.budgetStopped = true;
  if (state.batch) state.batch.status = 'paused';
  state.phase = isBudget ? 'budget' : 'stopped';
  state.maxStep = Math.max(state.maxStep, 2);
  const counts = updateRunCounts();
  renderAll();
  showPage(2);

  if (isBudget) {
    openModal({
      title: '已达到费用硬上限，已暂停',
      html: `<p>${esc(stop.message)}</p><p>已完成 <b>${counts.ok}</b> 篇抽取。预算保护已停止后续调用，<b>不提供「继续超限」</b>。</p>`,
      actions: [
        { label: '查看已抽取结果', cls: 'primary' },
        { label: '放弃本次', cls: 'danger-ghost', onClick: () => resetAll({ keepFiles: true, keepConsent: true }) }
      ]
    });
    return;
  }

  if (isKey) {
    openModal({
      title: 'Key 无效或无权限，已暂停',
      html: `<p>DeepSeek 返回 HTTP ${esc(stop.status)}。请返回上传页检查 Key；<b>401/403 不重试</b>。</p><p>已完成 <b>${counts.ok}</b> 篇抽取。</p>`,
      actions: [
        {
          label: '返回上传检查 Key',
          cls: 'primary',
          onClick: () => {
            state.stopReason = null;
            resetAll({ keepFiles: true, keepConsent: true });
          }
        },
        { label: '查看已抽取结果', cls: 'secondary' }
      ]
    });
    return;
  }

  if (isNetwork) {
    openModal({
      title: '网络中断或无法连接 DeepSeek，已暂停',
      html: `<p>${esc(stop.message)}</p><p>已完成的抽取结果可查看；请检查网络后重新开始。</p>`,
      actions: [
        {
          label: '返回上传',
          cls: 'primary',
          onClick: () => {
            state.stopReason = null;
            resetAll({ keepFiles: true, keepConsent: true });
          }
        },
        { label: '查看已抽取结果', cls: 'secondary' }
      ]
    });
    return;
  }

  openModal({
    title: '运行已暂停',
    html: `<p>${esc(stop && stop.message ? stop.message : '本批没有可继续处理的文献。')}</p><p>已完成 <b>${counts.ok}</b> 篇抽取。</p>`,
    actions: [
      { label: '查看已抽取结果', cls: 'primary' },
      {
        label: '返回上传',
        cls: 'secondary',
        onClick: () => {
          state.stopReason = null;
          resetAll({ keepFiles: true, keepConsent: true });
        }
      }
    ]
  });
}

function beginRun() {
  const accepted = state.files.filter((file) => file.status === 'ok');
  const estimate = estimateBatchCost(accepted.length);

  state.runToken += 1;
  const token = state.runToken;
  state.running = true;
  state.paused = false;
  state.cancelled = false;
  state.stopReason = null;
  state.budgetStopped = false;
  state.phase = state.mock ? 'extract' : 'parse';
  state.runKey = state.key;
  state.papers = [];
  state.gaps = [];
  state.topics = [];
  state.clusters = [];
  state.exclusions = [];
  state.synthesisStats = null;
  state.synthesisError = null;
  resetSynthesisTimer();
  state.logs = [];
  state.counts = { total: accepted.length, ok: 0, failed: 0, excluded: 0, processed: 0, parsed: 0 };
  state.costTracker = state.mock ? null : new CostTracker({ cap: HARD_CAP_CNY, softCap: SOFT_CAP_CNY });
  state.spent = 0;
  state.exported = false;
  state.exportedKinds = [];
  state.maxStep = Math.max(state.maxStep, 1);
  state.runStartedAt = Date.now();
  state.runEndedAt = 0;
  state.consentAt = state.consentAt || nowIso();
  state.abortController = null;
  state.exclusionFilter = 'all';
  state.filter = 'all';
  state.expanded = {};
  state.batch = {
    id: `B${Date.now()}`,
    createdAt: nowIso(),
    status: 'running',
    sourceMode: state.mock ? 'sample' : 'upload',
    consent: { version: CONSENT_VERSION, at: state.consentAt },
    counts: { total: accepted.length, ok: 0, failed: 0, excluded: 0 },
    cost: {
      estimatedLow: estimate.low,
      estimatedHigh: estimate.high,
      actualCNY: 0
    },
    model: { extract: MODELS.extract, synth: MODELS.synth },
    priceSnapshotAt: nowIso()
  };

  const panel = $('#runPanel');
  if (panel) panel.classList.remove('hidden');
  renderUpload();
  renderRun();
  pushLog(`开始分析：${accepted.length} 篇；预估 ${fmtCNY(estimate.low)}–${fmtCNY(estimate.high)}，硬上限 ¥${HARD_CAP_CNY}。`);

  const promise = state.mock ? runMock(token) : runReal(token);
  promise.catch((err) => {
    if (!isRunActive(token)) return;
    state.stopReason = err;
    handleStop();
  });
}

async function startAnalysis() {
  if (state.running) {
    toast('正在分析，请稍候。');
    return;
  }
  const ev = evaluateStart();
  if (ev.fileBlock) {
    showBlock('无法开始', `<p>${esc(ev.fileBlock)}</p>`, '#fileList');
    return;
  }
  if (ev.prereqBlock) {
    if (!state.consent) {
      showBlock('请先勾选数据发送告知', '<p>未勾选不能开始分析。</p>', '#consentCheck');
      return;
    }
    if (!state.mock && !state.keyValid) {
      showBlock('请填写有效 Key', '<p>Key 应以 <code>sk-</code> 开头，并只保存在本机浏览器。</p>', '#keyInput');
      return;
    }
    showBlock('暂时无法开始', `<p>${esc(ev.prereqBlock)}</p>`);
    return;
  }

  const estimate = estimateBatchCost(ev.accepted);
  if (!state.mock && estimate.high > HARD_CAP_CNY) {
    const ok = await confirmDialog({
      title: '预估费用上限超过 ¥30',
      html: `<p>本批预估 <b>${fmtCNY(estimate.low)}–${fmtCNY(estimate.high)}</b>，上限超过 ¥30 硬上限。</p><p>运行中达到上限会立即暂停，<b>不提供继续超限</b>。是否开始？</p>`,
      confirmLabel: '开始（按硬上限保护）',
      cancelLabel: '返回调整',
      danger: true
    });
    if (!ok) return;
  }

  state.consentAt = nowIso();
  beginRun();
}

/* ---------------- 重置 ---------------- */

function resetAll({ keepFiles = false, keepConsent = false } = {}) {
  state.runToken += 1;
  if (state.abortController) {
    try {
      state.abortController.abort();
    } catch (err) {
      /* 忽略 */
    }
  }
  closeViewer();
  destroyPdfDocs();
  state.resumeWaiters = [];
  state.running = false;
  state.paused = false;
  state.cancelled = false;
  state.stopReason = null;
  state.budgetStopped = false;
  state.phase = 'idle';
  state.runKey = '';
  state.abortController = null;
  state.papers = [];
  state.gaps = [];
  state.topics = [];
  state.clusters = [];
  state.exclusions = [];
  state.synthesisStats = null;
  state.synthesisError = null;
  resetSynthesisTimer();
  state.logs = [];
  state.batch = null;
  state.counts = null;
  state.spent = 0;
  state.costTracker = null;
  state.exported = false;
  state.exportedKinds = [];
  state.maxStep = 1;
  state.step = 1;
  state.filter = 'all';
  state.exclusionFilter = 'all';
  state.expanded = {};
  state.consentAt = null;
  state.focusGapId = null;
  state.runEndedAt = 0;
  if (!keepFiles) state.files = [];
  if (!keepConsent) state.consent = false;

  const panel = $('#runPanel');
  if (panel) panel.classList.add('hidden');
  const testResult = $('#testResult');
  if (testResult) {
    testResult.textContent = '';
    testResult.className = 'test-result hidden';
  }
  renderAll();
  showPage(1);
}

function toggleMode() {
  if (state.running) {
    toast('运行中不能切换模式；请先完成或取消本次分析。');
    return;
  }
  window.location.href = state.mock ? 'index.html' : 'index.html?mock=1';
}

function askRestart() {
  if (state.running) {
    confirmDialog({
      title: '运行中，重新开始？',
      html: '<p>当前分析会停止，结果不保留。</p>',
      confirmLabel: '停止并重新开始',
      cancelLabel: '继续分析',
      danger: true
    }).then((ok) => {
      if (ok) resetAll();
    });
    return;
  }
  if (state.maxStep <= 1 && !state.files.length) {
    resetAll();
    return;
  }
  confirmDialog({
    title: '重新开始？',
    html: '<p>当前文件清单、结果与同意勾选会被清空；Key 保留在本机浏览器。</p>',
    confirmLabel: '确认重新开始',
    cancelLabel: '取消',
    danger: true
  }).then((ok) => {
    if (ok) resetAll();
  });
}

/* ---------------- 事件绑定 ---------------- */

function onDrop(event) {
  event.preventDefault();
  const zone = $('#dropzone');
  if (zone) zone.classList.remove('drag');
  addFiles(event.dataTransfer ? event.dataTransfer.files : null);
}

function bindEvents() {
  document.addEventListener('click', (event) => {
    const stepBtn = event.target.closest('.step');
    if (stepBtn) {
      goStep(Number(stepBtn.dataset.step));
      return;
    }

    const chip = event.target.closest('.chip-btn[data-filter]');
    if (chip) {
      state.filter = chip.dataset.filter || 'all';
      renderReview();
      return;
    }

    const exclusionChip = event.target.closest('.chip-btn[data-exclusion-filter]');
    if (exclusionChip) {
      state.exclusionFilter = exclusionChip.dataset.exclusionFilter || 'all';
      renderExclusions();
      return;
    }

    const el = event.target.closest('[data-action], button');
    if (!el) return;

    const action = el.dataset.action;
    if (action === 'remove-file') {
      removeFile(el.dataset.id);
      return;
    }
    if (action === 'toggle-paper') {
      state.expanded[el.dataset.id] = !state.expanded[el.dataset.id];
      renderReview();
      return;
    }
    if (action === 'view-evidence') {
      openViewer({
        paperId: el.dataset.paperId,
        page: el.dataset.page,
        quote: el.dataset.quote
      });
      return;
    }
    if (action === 'goto-gap') {
      focusGap(el.dataset.gapId);
      return;
    }

    switch (el.id) {
      case 'modeSwitchBtn':
        toggleMode();
        break;
      case 'restartBtn':
      case 'restartBtn2':
        askRestart();
        break;
      case 'testKeyBtn':
        testKey();
        break;
      case 'clearKeyBtn':
        clearKey();
        break;
      case 'loadSampleBtn':
        loadMockSample();
        break;
      case 'clearFilesBtn':
        clearFiles();
        break;
      case 'startBtn':
        startAnalysis();
        break;
      case 'pauseBtn':
        togglePause();
        break;
      case 'cancelBtn':
        cancelRun();
        break;
      case 'backUploadBtn':
        goStep(1);
        break;
      case 'nextGapsBtn':
        if (state.maxStep >= 3) goStep(3);
        else toast('请先完成分析；缺口与选题会自动生成。');
        break;
      case 'backReviewBtn':
        goStep(2);
        break;
      case 'nextTopicsBtn':
        if (state.maxStep >= 4) goStep(4);
        else toast('选题尚未生成；请先完成分析。');
        break;
      case 'backGapsBtn':
        goStep(3);
        break;
      case 'exportMdBtn':
        exportMarkdown();
        break;
      case 'exportWordBtn':
        exportWord();
        break;
      case 'exportCsvGapBtn':
        exportCsv('gap');
        break;
      case 'exportCsvEvidenceBtn':
        exportCsv('evidence');
        break;
      case 'exportCsvTopicBtn':
        exportCsv('topic');
        break;
      case 'pdfCloseBtn':
        closeViewer();
        break;
      case 'pdfPrevBtn':
        viewerStep(-1);
        break;
      case 'pdfNextBtn':
        viewerStep(1);
        break;
      case 'goExportBtn':
        goStep(Number(el.dataset.go) || 2);
        break;
      default:
        break;
    }
  });

  const keyInput = $('#keyInput');
  if (keyInput) keyInput.addEventListener('input', onKeyInput);

  const consentCheck = $('#consentCheck');
  if (consentCheck) consentCheck.addEventListener('change', onConsentChange);

  const fileInput = $('#fileInput');
  if (fileInput) {
    fileInput.addEventListener('change', () => {
      addFiles(fileInput.files);
      fileInput.value = '';
    });
  }

  const dropzone = $('#dropzone');
  if (dropzone && fileInput) {
    dropzone.addEventListener('click', () => fileInput.click());
    dropzone.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        fileInput.click();
      }
    });
    dropzone.addEventListener('dragover', (event) => {
      event.preventDefault();
      dropzone.classList.add('drag');
    });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('drag'));
    dropzone.addEventListener('drop', onDrop);
  }

  const pdfPageInput = $('#pdfPageInput');
  if (pdfPageInput) {
    pdfPageInput.addEventListener('change', () => viewerJump(pdfPageInput.value));
    pdfPageInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        viewerJump(pdfPageInput.value);
      }
    });
  }

  const modal = $('#modal');
  if (modal) {
    modal.addEventListener('click', (event) => {
      if (event.target === modal) closeModal(false);
    });
  }

  const overlay = $('#pdfOverlay');
  if (overlay) {
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) closeViewer();
    });
  }

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (modal && !modal.classList.contains('hidden')) {
      closeModal(false);
      return;
    }
    if (overlay && !overlay.classList.contains('hidden')) closeViewer();
  });

  window.addEventListener('beforeunload', (event) => {
    if ((state.running || state.maxStep >= 2) && !state.exported) {
      event.preventDefault();
      event.returnValue = '';
      return '';
    }
    return undefined;
  });
}

/* ---------------- 初始化 ---------------- */

function init() {
  bindEvents();
  state.key = loadStoredKey();
  state.keyValid = /^sk-\S+$/.test(state.key);
  // 页面加载时只按本地 Key 推断状态，不自动发起连接测试。
  state.conn = state.keyValid ? 'unverified' : 'disconnected';
  const keyInput = $('#keyInput');
  if (keyInput) keyInput.value = state.key;
  renderMode();
  if (state.mock) loadMockSample({ silent: true });
  renderAll();
  showPage(1);
  const boot = $('#bootWarning');
  if (boot) boot.classList.add('hidden');
}

init();
