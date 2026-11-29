/**
 * export.js — M5 四种载体的数据格式化。
 *
 * - Markdown：批次概览、缺口、选题、证据、排除台账、参考文献。
 * - CSV ×3：缺口表、证据表、选题表；UTF-8 BOM 由调用方写入。
 * - Word：真实 .docx，使用 docx UMD（调用方按需从 CDN 加载并传入）。
 * - GB/T 7714-2015 引用；元数据缺失用「未识别」并标注降级。
 *
 * 本模块不访问 DOM，可在 Node 中单测；下载动作留在 app.js。
 */

export const DOCX_VERSION = '8.5.0';
export const DOCX_CDN = `https://cdn.jsdelivr.net/npm/docx@${DOCX_VERSION}/build/index.umd.js`;
export const CSV_BOM = '﻿';

const SOURCE_LABELS = Object.freeze({
  journal: '期刊论文',
  conference: '会议论文',
  thesis: '学位论文',
  book: '专著',
  unknown: '其他'
});

const SOURCE_CODES = Object.freeze({
  journal: 'J',
  conference: 'C',
  thesis: 'D',
  book: 'M',
  unknown: 'Z'
});

function text(value) {
  return String(value == null ? '' : value).trim();
}

function isMissing(value) {
  const s = text(value);
  return !s || s === '未识别';
}

function yearOf(paper) {
  const n = Number(paper && paper.year);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function sourceTypeOf(paper) {
  const meta = (paper && paper.meta) || {};
  if (SOURCE_CODES[meta.sourceType]) return meta.sourceType;
  if (text(meta.journal)) return 'journal';
  return 'unknown';
}

function formatAuthors(authors) {
  const list = (Array.isArray(authors) ? authors : []).map((item) => text(item)).filter(Boolean);
  if (!list.length) return { value: '未识别', degraded: true };
  const latin = list.every((item) => /^[A-Za-z0-9 .'\-]+$/.test(item));
  if (list.length > 3) {
    return { value: `${list.slice(0, 3).join(', ')}${latin ? ', et al' : ', 等'}`, degraded: false };
  }
  return { value: list.join(', '), degraded: false };
}

/**
 * GB/T 7714-2015 降级格式。
 * 缺失字段一律输出「未识别」，并在末尾标注降级说明，避免假装完整。
 */
export function formatGbT7714(paper, index = 1) {
  const p = paper || {};
  const type = sourceTypeOf(p);
  const code = SOURCE_CODES[type] || 'Z';
  const meta = p.meta || {};
  const authors = formatAuthors(p.authors);
  const title = text(p.title);
  const year = yearOf(p);
  let degraded = authors.degraded || isMissing(title) || !year;
  let body = '';

  if (type === 'journal') {
    const journal = text(meta.journal);
    const volume = text(meta.volume);
    const issue = text(meta.issue);
    const pages = text(meta.pages);
    if (isMissing(journal) || isMissing(volume) || isMissing(issue) || isMissing(pages)) degraded = true;
    body = `${journal || '未识别'}, ${year || '未识别'}, ${volume || '未识别'}(${issue || '未识别'}): ${pages || '未识别'}.`;
  } else if (type === 'conference') {
    const journal = text(meta.journal);
    const place = text(meta.place);
    const pages = text(meta.pages);
    if (isMissing(journal) || isMissing(pages)) degraded = true;
    body = `${journal || '会议名称未识别'}${place ? `, ${place}` : ''}, ${year || '未识别'}: ${pages || '未识别'}.`;
  } else if (type === 'thesis') {
    const place = text(meta.place);
    const publisher = text(meta.publisher);
    if (isMissing(place) || isMissing(publisher)) degraded = true;
    body = `${place || '未识别'}: ${publisher || '未识别'}, ${year || '未识别'}.`;
  } else if (type === 'book') {
    const place = text(meta.place);
    const publisher = text(meta.publisher);
    if (isMissing(place) || isMissing(publisher)) degraded = true;
    body = `${place || '未识别'}: ${publisher || '未识别'}, ${year || '未识别'}.`;
  } else {
    degraded = true;
    body = `${year || '未识别'}.`;
  }

  const doi = text(p.doi);
  const doiPart = doi ? ` DOI: ${doi}.` : '';
  const degradedNote = degraded ? '（元数据未识别，已按降级格式输出）' : '';
  return `[${index}] ${authors.value}. ${title || '未识别'}[${code}]. ${body}${doiPart}${degradedNote}`;
}

function paperTitleMap(papers) {
  const map = new Map();
  (Array.isArray(papers) ? papers : []).forEach((paper) => {
    map.set(paper.id, paper.title || paper.fileName || paper.id);
  });
  return map;
}

function uniqueEvidence(gaps) {
  const seen = new Set();
  const out = [];
  (Array.isArray(gaps) ? gaps : []).forEach((gap) => {
    (gap.evidence || []).forEach((item) => {
      const key = `${gap.id}|${item.paperId}|${item.pageNo}|${text(item.quote)}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ gap, item });
    });
  });
  return out;
}

function evidenceCount(gaps) {
  let count = 0;
  (Array.isArray(gaps) ? gaps : []).forEach((gap) => {
    count += Array.isArray(gap.evidence) ? gap.evidence.length : 0;
  });
  return count;
}

function mdInline(value) {
  return text(value).replace(/\r?\n/g, ' ').replace(/\|/g, '\\|');
}

function mdCell(value) {
  return mdInline(value).replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function formatDuration(ms) {
  const total = Number(ms);
  if (!Number.isFinite(total) || total <= 0) return '—';
  const seconds = Math.round(total / 1000);
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest ? `${minutes} 分 ${rest} 秒` : `${minutes} 分`;
}

function batchRows(ctx) {
  const batch = ctx.batch || {};
  const counts = ctx.counts || {};
  const consent = batch.consent || {};
  const synthesisSeconds = Number.isFinite(Number(ctx.synthesisSeconds)) && ctx.synthesisSeconds !== null
    ? Number(ctx.synthesisSeconds)
    : null;
  return [
    ['批次编号', batch.id || '—'],
    ['来源模式', ctx.mode || (batch.sourceMode === 'sample' ? '示例模式' : '真实模式')],
    ['导出时间', ctx.exportedAt || '—'],
    ['自动阶段耗时', formatDuration(ctx.runDurationMs)],
    ['综合用时', synthesisSeconds === null ? '—' : `${synthesisSeconds} 秒`],
    ['文献总数', String(counts.total || 0)],
    ['成功', String(counts.ok || 0)],
    ['失败', String(counts.failed || 0)],
    ['排除', String(counts.excluded || 0)],
    ['缺口数', String((ctx.gaps || []).length)],
    ['选题数', String((ctx.topics || []).length)],
    ['证据条数', String(evidenceCount(ctx.gaps))],
    ['文献去重后', String((ctx.papers || []).length)],
    ['抽取模型', (batch.model && batch.model.extract) || '—'],
    ['综合模型', (batch.model && batch.model.synth) || '—'],
    ['费用（人民币）', Number(ctx.cost || 0).toFixed(2)],
    ['数据发送同意', consent.version ? `${consent.version} · ${consent.at || '—'}` : '—']
  ];
}

export function buildMarkdownReport(ctx) {
  const papers = Array.isArray(ctx.papers) ? ctx.papers : [];
  const gaps = Array.isArray(ctx.gaps) ? ctx.gaps : [];
  const topics = Array.isArray(ctx.topics) ? ctx.topics : [];
  const clusters = Array.isArray(ctx.clusters) ? ctx.clusters : [];
  const exclusions = Array.isArray(ctx.exclusions) ? ctx.exclusions : [];
  const titleMap = paperTitleMap(papers);
  const lines = [];

  lines.push('# 研究缺口与选题报告');
  lines.push('');
  lines.push('## 一、批次概览');
  lines.push('');
  lines.push('| 项目 | 内容 |');
  lines.push('| --- | --- |');
  batchRows(ctx).forEach(([key, value]) => lines.push(`| ${mdCell(key)} | ${mdCell(value)} |`));
  lines.push('');

  lines.push('## 二、主题簇');
  lines.push('');
  if (!clusters.length) lines.push('（无）');
  clusters.forEach((cluster) => {
    const members = cluster.paperIds.map((id) => `${id} ${titleMap.get(id) || ''}`.trim()).join('；');
    lines.push(`- **${mdInline(cluster.id)} ${mdInline(cluster.name)}**（${cluster.paperIds.length} 篇）：${mdInline(members)}`);
  });
  lines.push('');

  lines.push('## 三、研究缺口');
  lines.push('');
  if (!gaps.length) lines.push('（无满足门槛的缺口）');
  ['G1', 'G2'].forEach((type) => {
    const group = gaps.filter((gap) => gap.type === type);
    if (!group.length) return;
    lines.push(`### ${type === 'G1' ? '强证据缺口（G1，作者自述）' : '弱证据缺口（G2，跨文献推断）'}`);
    lines.push('');
    group.forEach((gap) => {
      lines.push(`#### ${mdInline(gap.id)} ${mdInline(gap.statement)}`);
      lines.push('');
      lines.push(`- 类型：${gap.type === 'G1' ? '强证据（作者自述）' : '弱证据（跨文献推断）'}`);
      lines.push(`- 主题簇：${mdInline(gap.themeClusterId)} ${mdInline(gap.clusterName || '')}`);
      lines.push(`- 支撑文献数：${gap.supportPaperIds.length}`);
      lines.push(`- 支撑文献：${mdInline(gap.supportPaperIds.join('、'))}`);
      if (gap.type === 'G2') {
        lines.push(`- 空白维度：${mdInline((gap.blankDimensions || []).join('、') || '未识别')}`);
      }
      lines.push(`- 空白说明：${mdInline(gap.blankReason)}`);
      lines.push(`- 排序：第 ${gap.rank} 位；首次出现序号 ${gap.firstSeenOrder}`);
      lines.push('- 证据：');
      (gap.evidence || []).forEach((item) => {
        lines.push(`  - [${mdInline(item.paperId)} ${mdInline(titleMap.get(item.paperId) || '')} 第 ${item.pageNo} 页] ${mdInline(item.quote)}`);
      });
      lines.push('');
    });
  });

  lines.push('## 四、候选选题');
  lines.push('');
  if (!topics.length) lines.push('（无候选选题）');
  gaps.forEach((gap) => {
    const group = topics.filter((topic) => topic.gapId === gap.id);
    if (!group.length) return;
    lines.push(`### ${mdInline(gap.id)} ${mdInline(gap.statement)}`);
    lines.push('');
    group.forEach((topic) => {
      lines.push(`#### ${mdInline(topic.id)} ${mdInline(topic.title)}`);
      lines.push('');
      lines.push(`- 对应缺口：${mdInline(topic.gapId)}`);
      lines.push(`- 研究问题：${mdInline(topic.researchQuestion)}`);
      lines.push(`- 方法设想：${mdInline(topic.methodIdea)}`);
      lines.push(`- 所需数据：${mdInline(topic.dataNeeded)}`);
      lines.push('- 证据：');
      (topic.evidence || []).forEach((item) => {
        lines.push(`  - [${mdInline(item.paperId)} ${mdInline(titleMap.get(item.paperId) || '')} 第 ${item.pageNo} 页] ${mdInline(item.quote)}`);
      });
      lines.push('');
    });
  });

  lines.push('## 五、证据汇总');
  lines.push('');
  const evidence = uniqueEvidence(gaps);
  if (!evidence.length) {
    lines.push('（无）');
  } else {
    lines.push('| 缺口 | 文献 | 页码 | 原文 | 定位 |');
    lines.push('| --- | --- | --- | --- | --- |');
    evidence.forEach(({ gap, item }) => {
      lines.push(`| ${mdCell(gap.id)} | ${mdCell(`${item.paperId} ${titleMap.get(item.paperId) || ''}`)} | ${item.pageNo} | ${mdCell(item.quote)} | ${mdCell(item.matchStatus || '')} |`);
    });
  }
  lines.push('');

  lines.push('## 六、排除台账');
  lines.push('');
  if (!exclusions.length) {
    lines.push('（无）');
  } else {
    lines.push('| 编号 | 对象类型 | 对象 | 原因码 | 原因文本 | 阶段 |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    exclusions.forEach((record) => {
      lines.push(`| ${mdCell(record.id)} | ${mdCell(objectTypeLabel(record.objectType))} | ${mdCell(`${record.objectId} ${record.objectLabel || ''}`)} | ${mdCell(record.reasonCode)} | ${mdCell(record.reasonText)} | ${mdCell(record.stage)} |`);
    });
  }
  lines.push('');

  lines.push('## 七、参考文献');
  lines.push('');
  if (!papers.length) {
    lines.push('（无）');
  } else {
    papers.forEach((paper, index) => {
      lines.push(formatGbT7714(paper, index + 1));
      lines.push('');
    });
  }

  return lines.join('\n');
}

function objectTypeLabel(type) {
  if (type === 'paper') return '文献';
  if (type === 'gap') return '缺口';
  if (type === 'topic') return '选题';
  return type || '未知';
}

export function csvEscape(value) {
  return `"${String(value == null ? '' : value).replace(/"/g, '""')}"`;
}

export function rowsToCsv(rows) {
  return (Array.isArray(rows) ? rows : []).map((row) => row.map(csvEscape).join(',')).join('\r\n');
}

export function withBom(csvText) {
  return `${CSV_BOM}${csvText}`;
}

export function buildCsvTables(ctx) {
  const papers = Array.isArray(ctx.papers) ? ctx.papers : [];
  const gaps = Array.isArray(ctx.gaps) ? ctx.gaps : [];
  const topics = Array.isArray(ctx.topics) ? ctx.topics : [];
  const titleMap = paperTitleMap(papers);

  const gapRows = [[
    '缺口编号', '类型', '主题簇编号', '主题簇名称', '缺口陈述', '空白说明',
    '支撑文献数', '支撑文献编号', '支撑文献题名', '空白维度', '排序', '首次出现序号', '合并来源数'
  ]];
  gaps.forEach((gap) => {
    gapRows.push([
      gap.id,
      gap.type,
      gap.themeClusterId,
      gap.clusterName || '',
      gap.statement,
      gap.blankReason,
      String(gap.supportPaperIds.length),
      gap.supportPaperIds.join('；'),
      gap.supportPaperIds.map((id) => titleMap.get(id) || id).join('；'),
      (gap.blankDimensions || []).join('；'),
      String(gap.rank),
      String(gap.firstSeenOrder),
      String(gap.mergedFrom || 1)
    ]);
  });

  const evidenceRows = [[
    '缺口编号', '类型', '文献编号', '文献题名', '页码', '原文句', '定位状态', '证据分区'
  ]];
  gaps.forEach((gap) => {
    (gap.evidence || []).forEach((item) => {
      evidenceRows.push([
        gap.id,
        gap.type,
        item.paperId,
        titleMap.get(item.paperId) || '',
        String(item.pageNo),
        item.quote,
        item.matchStatus || '',
        item.section || ''
      ]);
    });
  });

  const topicRows = [[
    '选题编号', '缺口编号', '缺口陈述', '题目', '研究问题', '方法设想', '所需数据',
    '证据文献编号', '证据文献题名', '证据页码', '证据原文'
  ]];
  topics.forEach((topic) => {
    const gap = gaps.find((item) => item.id === topic.gapId);
    const evidence = topic.evidence || [];
    topicRows.push([
      topic.id,
      topic.gapId,
      gap ? gap.statement : '',
      topic.title,
      topic.researchQuestion,
      topic.methodIdea,
      topic.dataNeeded,
      evidence.map((item) => item.paperId).join('；'),
      evidence.map((item) => titleMap.get(item.paperId) || '').join('；'),
      evidence.map((item) => String(item.pageNo)).join('；'),
      evidence.map((item) => item.quote).join('；')
    ]);
  });

  return { gapRows, evidenceRows, topicRows };
}

export function buildCsvText(ctx, kind) {
  const tables = buildCsvTables(ctx);
  if (kind === 'gap') return withBom(rowsToCsv(tables.gapRows));
  if (kind === 'evidence') return withBom(rowsToCsv(tables.evidenceRows));
  if (kind === 'topic') return withBom(rowsToCsv(tables.topicRows));
  throw new Error(`未知 CSV 类型：${kind}`);
}

function docxText(docx, value, options = {}) {
  const { TextRun } = docx;
  const fontName = options.font || 'Microsoft YaHei';
  return new TextRun({
    text: text(value) || ' ',
    // 同时设置 ascii/eastAsia，确保中文在 Word/WPS 中按预期字体显示。
    font: { ascii: fontName, eastAsia: fontName, hAnsi: fontName, cs: fontName },
    bold: Boolean(options.bold),
    italics: Boolean(options.italics),
    size: options.size,
    color: options.color
  });
}

function docxPara(docx, value, options = {}) {
  const { Paragraph } = docx;
  return new Paragraph({
    children: [docxText(docx, value, options)],
    heading: options.heading,
    spacing: options.spacing,
    alignment: options.alignment,
    bullet: options.bullet
  });
}

function docxTable(docx, rows, { header = true } = {}) {
  const { Table, TableRow, TableCell, Paragraph, WidthType, AlignmentType } = docx;
  const tableRows = rows.map((row, rowIndex) => new TableRow({
    tableHeader: header && rowIndex === 0,
    children: row.map((cell) => new TableCell({
      children: [new Paragraph({
        children: [docxText(docx, cell, { bold: header && rowIndex === 0, size: 20 })]
      })],
      width: { size: 100 / Math.max(1, row.length), type: WidthType.PERCENTAGE },
      alignment: AlignmentType.LEFT
    }))
  }));
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: tableRows
  });
}

export function buildDocxDocument(ctx, docx) {
  if (!docx || !docx.Document || !docx.Packer) {
    throw new Error('docx 库未加载');
  }
  const { Document, Paragraph, HeadingLevel, AlignmentType } = docx;
  const papers = Array.isArray(ctx.papers) ? ctx.papers : [];
  const gaps = Array.isArray(ctx.gaps) ? ctx.gaps : [];
  const topics = Array.isArray(ctx.topics) ? ctx.topics : [];
  const clusters = Array.isArray(ctx.clusters) ? ctx.clusters : [];
  const exclusions = Array.isArray(ctx.exclusions) ? ctx.exclusions : [];
  const titleMap = paperTitleMap(papers);
  const children = [];

  children.push(new Paragraph({
    children: [docxText(docx, '研究缺口与选题报告', { bold: true, size: 36 })],
    heading: HeadingLevel.TITLE,
    alignment: AlignmentType.CENTER
  }));
  children.push(docxPara(docx, ctx.mock ? '示例模式报告（内置模拟文献，未调用 API）' : '真实模式报告', {
    italics: true,
    alignment: AlignmentType.CENTER,
    spacing: { after: 160 }
  }));

  children.push(docxPara(docx, '一、批次概览', { heading: HeadingLevel.HEADING_1 }));
  children.push(docxTable(docx, batchRows(ctx).map(([key, value]) => [key, value])));

  children.push(docxPara(docx, '二、主题簇', { heading: HeadingLevel.HEADING_1 }));
  if (!clusters.length) {
    children.push(docxPara(docx, '（无）'));
  } else {
    clusters.forEach((cluster) => {
      const members = cluster.paperIds.map((id) => `${id} ${titleMap.get(id) || ''}`.trim()).join('；');
      children.push(docxPara(docx, `${cluster.id} ${cluster.name}（${cluster.paperIds.length} 篇）：${members}`, {
        bullet: { level: 0 }
      }));
    });
  }

  children.push(docxPara(docx, '三、研究缺口', { heading: HeadingLevel.HEADING_1 }));
  if (!gaps.length) {
    children.push(docxPara(docx, '（无满足门槛的缺口）'));
  } else {
    ['G1', 'G2'].forEach((type) => {
      const group = gaps.filter((gap) => gap.type === type);
      if (!group.length) return;
      children.push(docxPara(docx, type === 'G1' ? '强证据缺口（G1，作者自述）' : '弱证据缺口（G2，跨文献推断）', {
        heading: HeadingLevel.HEADING_2
      }));
      group.forEach((gap) => {
        children.push(docxPara(docx, `${gap.id} ${gap.statement}`, { heading: HeadingLevel.HEADING_3 }));
        children.push(docxPara(docx, `类型：${gap.type === 'G1' ? '强证据（作者自述）' : '弱证据（跨文献推断）'}`));
        children.push(docxPara(docx, `主题簇：${gap.themeClusterId} ${gap.clusterName || ''}`));
        children.push(docxPara(docx, `支撑文献数：${gap.supportPaperIds.length}；支撑文献：${gap.supportPaperIds.join('、')}`));
        if (gap.type === 'G2') {
          children.push(docxPara(docx, `空白维度：${(gap.blankDimensions || []).join('、') || '未识别'}`));
        }
        children.push(docxPara(docx, `空白说明：${gap.blankReason}`));
        children.push(docxPara(docx, '证据：'));
        (gap.evidence || []).forEach((item) => {
          children.push(docxPara(
            docx,
            `[${item.paperId} ${titleMap.get(item.paperId) || ''} 第 ${item.pageNo} 页] ${item.quote}`,
            { bullet: { level: 0 } }
          ));
        });
      });
    });
  }

  children.push(docxPara(docx, '四、候选选题', { heading: HeadingLevel.HEADING_1 }));
  if (!topics.length) {
    children.push(docxPara(docx, '（无候选选题）'));
  } else {
    gaps.forEach((gap) => {
      const group = topics.filter((topic) => topic.gapId === gap.id);
      if (!group.length) return;
      children.push(docxPara(docx, `${gap.id} ${gap.statement}`, { heading: HeadingLevel.HEADING_2 }));
      group.forEach((topic) => {
        children.push(docxPara(docx, `${topic.id} ${topic.title}`, { heading: HeadingLevel.HEADING_3 }));
        children.push(docxPara(docx, `对应缺口：${topic.gapId}`));
        children.push(docxPara(docx, `研究问题：${topic.researchQuestion}`));
        children.push(docxPara(docx, `方法设想：${topic.methodIdea}`));
        children.push(docxPara(docx, `所需数据：${topic.dataNeeded}`));
        children.push(docxPara(docx, '证据：'));
        (topic.evidence || []).forEach((item) => {
          children.push(docxPara(
            docx,
            `[${item.paperId} ${titleMap.get(item.paperId) || ''} 第 ${item.pageNo} 页] ${item.quote}`,
            { bullet: { level: 0 } }
          ));
        });
      });
    });
  }

  children.push(docxPara(docx, '五、证据汇总', { heading: HeadingLevel.HEADING_1 }));
  const evidence = uniqueEvidence(gaps);
  if (!evidence.length) {
    children.push(docxPara(docx, '（无）'));
  } else {
    children.push(docxTable(docx, [
      ['缺口', '文献', '页码', '原文', '定位'],
      ...evidence.map(({ gap, item }) => [
        gap.id,
        `${item.paperId} ${titleMap.get(item.paperId) || ''}`,
        String(item.pageNo),
        item.quote,
        item.matchStatus || ''
      ])
    ]));
  }

  children.push(docxPara(docx, '六、排除台账', { heading: HeadingLevel.HEADING_1 }));
  if (!exclusions.length) {
    children.push(docxPara(docx, '（无）'));
  } else {
    children.push(docxTable(docx, [
      ['编号', '对象类型', '对象', '原因码', '原因文本', '阶段'],
      ...exclusions.map((record) => [
        record.id,
        objectTypeLabel(record.objectType),
        `${record.objectId} ${record.objectLabel || ''}`,
        record.reasonCode,
        record.reasonText,
        record.stage
      ])
    ]));
  }

  children.push(docxPara(docx, '七、参考文献（GB/T 7714-2015）', { heading: HeadingLevel.HEADING_1 }));
  if (!papers.length) {
    children.push(docxPara(docx, '（无）'));
  } else {
    papers.forEach((paper, index) => {
      children.push(docxPara(docx, formatGbT7714(paper, index + 1)));
    });
  }

  return new Document({
    styles: {
      default: {
        document: {
          run: {
            font: { ascii: 'Microsoft YaHei', eastAsia: 'Microsoft YaHei', hAnsi: 'Microsoft YaHei' },
            size: 21
          }
        }
      }
    },
    sections: [{
      properties: {},
      children
    }]
  });
}

export async function buildDocxBlob(ctx, docx) {
  const doc = buildDocxDocument(ctx, docx);
  return docx.Packer.toBlob(doc);
}

export function sanitizeFileName(name) {
  const s = text(name)
    .replace(/[\\/:*?"<>|\r\n]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '');
  return (s || '未命名').slice(0, 100);
}

export function timestampForFile(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
}

export { SOURCE_LABELS };
