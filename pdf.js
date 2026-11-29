/**
 * pdf.js — pdfjs-dist 3.11.174 解析与分块。
 *
 * 版本锁定：3.11.174（见 README）。CDN：
 *   https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js
 *   https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js
 *
 * 页码统一使用 1-based；页面文本按页保存，供证据定位与分块抽取使用。
 */

export const PDFJS_VERSION = '3.11.174';
const PDFJS_ROOT = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}/`;
const PDFJS_BASE = `${PDFJS_ROOT}build/`;

let pdfjsPromise = null;

/**
 * 按需加载 PDF.js UMD 构建（仅真实模式解析时使用；mock 模式不会触发）。
 * 返回 window.pdfjsLib，并配置 workerSrc。
 */
export function loadPdfJs() {
  if (typeof window !== 'undefined' && window.pdfjsLib) {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_BASE + 'pdf.worker.min.js';
    return Promise.resolve(window.pdfjsLib);
  }
  if (!pdfjsPromise) {
    pdfjsPromise = new Promise((resolve, reject) => {
      if (typeof document === 'undefined') {
        reject(new Error('当前环境没有 document，无法加载 PDF.js'));
        return;
      }
      const script = document.createElement('script');
      script.src = PDFJS_BASE + 'pdf.min.js';
      script.async = true;
      script.crossOrigin = 'anonymous';
      script.onload = () => {
        if (!window.pdfjsLib) {
          reject(new Error('PDF.js 已加载但未找到 pdfjsLib'));
          return;
        }
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_BASE + 'pdf.worker.min.js';
        resolve(window.pdfjsLib);
      };
      script.onerror = () => reject(new Error('无法从 CDN 加载 PDF.js，请检查网络或 CSP 配置'));
      document.head.appendChild(script);
    });
  }
  return pdfjsPromise;
}

function isCjk(code) {
  return (
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0x3040 && code <= 0x30ff) ||
    (code >= 0xac00 && code <= 0xd7af)
  );
}

function isPrintableOrCjk(code) {
  if (code >= 0x20 && code <= 0x7e) return true;
  if (code >= 0x00a0 && code <= 0x024f) return true;
  if (code >= 0x3000 && code <= 0x303f) return true;
  if (code >= 0xff00 && code <= 0xffef) return true;
  return isCjk(code);
}

/** 粗估 token：CJK 字符按 1 token，其他字符按 4 字符 1 token。 */
export function estimateTokens(text) {
  const s = String(text || '');
  let cjk = 0;
  let other = 0;
  for (const ch of s) {
    const code = ch.codePointAt(0);
    if (isCjk(code)) cjk += 1;
    else other += 1;
  }
  return Math.ceil(cjk * 1.0 + other / 4);
}

/** 文本层质量：非空白字符中可打印/CJK 的比例。 */
export function charStats(text) {
  let total = 0;
  let printable = 0;
  for (const ch of String(text || '')) {
    if (/\s/.test(ch)) continue;
    total += 1;
    if (isPrintableOrCjk(ch.codePointAt(0))) printable += 1;
  }
  return { total, printable, ratio: total ? printable / total : 0 };
}

/**
 * 解析单个 PDF。
 * 返回 { pageCount, pages:[{pageNo,text}], fullText, textRatio, tokenEstimate, tooLong }。
 * - pageCount > 1200：返回 tooLong=true，由调用方排除，不再逐页读取。
 * - 加密/损坏由 pdfjs 抛错，调用方按错误类型排除。
 */
export async function parsePdfFile(file, { onPage } = {}) {
  const pdfjsLib = await loadPdfJs();
  const buffer = await file.arrayBuffer();
  const data = new Uint8Array(buffer);
  const loadingTask = pdfjsLib.getDocument({
    data,
    isEvalSupported: false,
    cMapUrl: `${PDFJS_ROOT}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${PDFJS_ROOT}standard_fonts/`
  });
  const doc = await loadingTask.promise;
  const pageCount = doc.numPages;

  if (pageCount > 1200) {
    await doc.destroy();
    return { pageCount, pages: [], fullText: '', textRatio: 0, tokenEstimate: 0, tooLong: true };
  }

  const pages = [];
  try {
    for (let i = 1; i <= pageCount; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      const text = content.items
        .map((item) => (typeof item.str === 'string' ? item.str : ''))
        .join(' ')
        .replace(/[ \t]+/g, ' ')
        .trim();
      pages.push({ pageNo: i, text });
      if (typeof onPage === 'function') onPage(i, pageCount);
      page.cleanup();
    }
  } finally {
    await doc.destroy();
  }

  const fullText = pages.map((p) => p.text).join('\n\n');
  const stats = charStats(fullText);
  return {
    pageCount,
    pages,
    fullText,
    textRatio: stats.ratio,
    tokenEstimate: estimateTokens(fullText),
    tooLong: false
  };
}

/**
 * M4 PDF 查看器：打开并缓存一个 PDF 文档（供逐页渲染）。
 * 调用方负责在重置/离开时 doc.destroy()。
 */
export async function openPdfDocument(file) {
  const pdfjsLib = await loadPdfJs();
  const buffer = await file.arrayBuffer();
  const data = new Uint8Array(buffer);
  const loadingTask = pdfjsLib.getDocument({
    data,
    isEvalSupported: false,
    cMapUrl: `${PDFJS_ROOT}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${PDFJS_ROOT}standard_fonts/`
  });
  return loadingTask.promise;
}

/**
 * 将指定页渲染到 canvas，并返回文本块的页面坐标（CSS 像素）。
 * 文本块用于「等价的可见高亮」：在 canvas 上覆盖半透明矩形。
 *
 * 返回 { page, viewport, items:[{str,x,y,w,h}], pageText, scale, dpr }。
 */
export async function renderPdfPage(doc, pageNo, canvas, { scale = 1.35, onRenderTask } = {}) {
  const pdfjsLib = await loadPdfJs();
  const page = await doc.getPage(pageNo);
  const viewport = page.getViewport({ scale });
  const dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);

  canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
  canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
  canvas.style.width = `${viewport.width}px`;
  canvas.style.height = `${viewport.height}px`;

  const context = canvas.getContext('2d');
  context.save();
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.restore();

  const renderTask = page.render({
    canvasContext: context,
    viewport,
    transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null
  });
  if (typeof onRenderTask === 'function') onRenderTask(renderTask);
  try {
    await renderTask.promise;
  } catch (err) {
    page.cleanup();
    throw err;
  }

  const textContent = await page.getTextContent();
  const items = [];
  for (const item of textContent.items) {
    if (!item || typeof item.str !== 'string' || !item.str.trim()) continue;
    const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
    const fontHeight = Math.hypot(tx[2], tx[3]) || (item.height || 10) * scale;
    const width = (item.width || 0) * scale;
    items.push({
      str: item.str,
      x: tx[4],
      y: tx[5] - fontHeight,
      w: Math.max(width, 1),
      h: Math.max(fontHeight * 1.2, 1)
    });
  }
  const pageText = textContent.items
    .map((item) => (item && typeof item.str === 'string' ? item.str : ''))
    .join(' ');

  page.cleanup();
  return { page, viewport, items, pageText, scale, dpr };
}

/**
 * 按页分块：单块最多 80k tokens，且最多 600 页。
 * 单页超过 token 上限时该页独占一块（无法再按页拆分）。
 */
export function chunkPages(pages, { maxTokens = 80000, maxPages = 600 } = {}) {
  const list = (Array.isArray(pages) ? pages : []).filter(
    (p) => p && Number.isInteger(p.pageNo)
  );
  if (!list.length) return [];

  const chunks = [];
  let current = null;

  for (const page of list) {
    const tokens = estimateTokens(page.text);
    const extraPages = current ? page.pageNo - current.pageStart + 1 : 0;
    if (!current || current.tokens + tokens > maxTokens || extraPages > maxPages) {
      if (current) chunks.push(current);
      current = {
        index: chunks.length,
        pageStart: page.pageNo,
        pageEnd: page.pageNo,
        tokens,
        pages: [page]
      };
    } else {
      current.pageEnd = page.pageNo;
      current.tokens += tokens;
      current.pages.push(page);
    }
  }
  if (current) chunks.push(current);

  return chunks.map((c, index) => ({
    index,
    pageStart: c.pageStart,
    pageEnd: c.pageEnd,
    tokenEstimate: c.tokens,
    pageCount: c.pages.length,
    pages: c.pages
  }));
}
