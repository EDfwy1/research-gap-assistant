/**
 * mock.js — 示例模式（?mock=1）内置 fixtures。
 *
 * 本模块不调用任何 API。5 篇示例文献带有题录、抽取结果与页面文本；
 * buildMockSynthesis() 返回与真实 deepseek-v4-pro 输出同 schema 的综合结果，
 * 由 gaps.js 走同一套 M3 校验/合并/排序/选题逻辑，确保 mock 与真实路径一致。
 *
 * 示例综合数据刻意包含：
 * - 同 mergeGroup 的两个 G1 候选（验证合并与证据并集）；
 * - 一个 G2 候选（四维中数据来源无人覆盖）；
 * - 支撑文献不足 3 篇、冲突文献、证据无法定位、0 选题各一个（验证排除台账）。
 */

function makePages(pageCount, evidencePage, quote) {
  const pages = [];
  for (let i = 1; i <= pageCount; i++) {
    pages.push({
      pageNo: i,
      text: i === evidencePage
        ? `（示例页 ${i}）本文在讨论部分指出：${quote} 其余段落为示例文本，用于演示证据定位。`
        : `（示例页 ${i}）示例文献第 ${i} 页的模拟文本。示例模式不解析真实 PDF，不调用 DeepSeek API。`
    });
  }
  return pages;
}

const PAPER_TEMPLATES = [
  {
    id: 'MOCK-P1',
    fileName: '示例01_人工智能技术对制造业就业结构的影响.pdf',
    title: '人工智能技术对制造业就业结构的影响：基于省级面板数据的分析',
    authors: ['李强', '王敏'],
    year: 2022,
    doi: null,
    meta: { sourceType: 'journal', journal: '中国工业经济', volume: null, issue: null, pages: null, publisher: null, place: null },
    pageCount: 12,
    status: 'pending',
    parseStatus: 'ok',
    failReason: null,
    retryCount: 0,
    tokenUsage: { input: 12000, output: 1800 },
    costCNY: 0,
    chunks: [{ index: 0, pageStart: 1, pageEnd: 12, summary: '示例单块' }],
    extraction: {
      title: '人工智能技术对制造业就业结构的影响：基于省级面板数据的分析',
      authors: ['李强', '王敏'],
      year: 2022,
      doi: null,
      meta: { sourceType: 'journal', journal: '中国工业经济', volume: null, issue: null, pages: null, publisher: null, place: null },
      researchQuestion: 'AI 技术应用如何影响制造业就业结构？',
      method: '省级面板固定效应模型',
      dataSample: '2015–2022 年 30 个省份规模以上工业企业数据',
      findings: 'AI 应用提高了高技能岗位占比，但对一线工人的替代效应在短期内不显著。',
      limitations: ['样本仅覆盖规模以上企业，未追踪个体工人的职业转换。'],
      futureWork: ['未来可对一线工人开展五年期追踪。'],
      evidence: [
        { pageNo: 8, quote: '样本仅覆盖规模以上企业，未追踪个体工人的职业转换。', charStart: null, charEnd: null, matchStatus: 'matched' }
      ]
    }
  },
  {
    id: 'MOCK-P2',
    fileName: '示例02_生成式人工智能与青年就业.pdf',
    title: '生成式人工智能与青年就业：任务暴露度的视角',
    authors: ['周宁', '陈可'],
    year: 2024,
    doi: null,
    meta: { sourceType: 'journal', journal: '社会学研究', volume: null, issue: null, pages: null, publisher: null, place: null },
    pageCount: 15,
    status: 'pending',
    parseStatus: 'ok',
    failReason: null,
    retryCount: 0,
    tokenUsage: { input: 14000, output: 2100 },
    costCNY: 0,
    chunks: [{ index: 0, pageStart: 1, pageEnd: 15, summary: '示例单块' }],
    extraction: {
      title: '生成式人工智能与青年就业：任务暴露度的视角',
      authors: ['周宁', '陈可'],
      year: 2024,
      doi: null,
      meta: { sourceType: 'journal', journal: '社会学研究', volume: null, issue: null, pages: null, publisher: null, place: null },
      researchQuestion: '生成式 AI 对不同任务暴露度岗位的青年就业有何影响？',
      method: '任务暴露度指数 + 双重差分',
      dataSample: '招聘平台 2019–2025 年岗位数据',
      findings: '高任务暴露度岗位的招聘需求下降，但复合技能岗位需求上升。',
      limitations: ['未区分不同学历青年的异质性影响。'],
      futureWork: ['后续可按学历与专业分组验证。'],
      evidence: [
        { pageNo: 6, quote: '未区分不同学历青年的异质性影响。', charStart: null, charEnd: null, matchStatus: 'matched' }
      ]
    }
  },
  {
    id: 'MOCK-P3',
    fileName: '示例03_工业机器人应用与劳动力需求.pdf',
    title: '工业机器人应用与劳动力需求：来自企业层面的证据',
    authors: ['王海', '刘芳'],
    year: 2021,
    doi: null,
    meta: { sourceType: 'journal', journal: '数量经济技术经济研究', volume: null, issue: null, pages: null, publisher: null, place: null },
    pageCount: 18,
    status: 'pending',
    parseStatus: 'ok',
    failReason: null,
    retryCount: 0,
    tokenUsage: { input: 16000, output: 2400 },
    costCNY: 0,
    chunks: [{ index: 0, pageStart: 1, pageEnd: 18, summary: '示例单块' }],
    extraction: {
      title: '工业机器人应用与劳动力需求：来自企业层面的证据',
      authors: ['王海', '刘芳'],
      year: 2021,
      doi: null,
      meta: { sourceType: 'journal', journal: '数量经济技术经济研究', volume: null, issue: null, pages: null, publisher: null, place: null },
      researchQuestion: '工业机器人应用如何影响企业劳动力需求？',
      method: '企业层面面板回归',
      dataSample: '工业企业数据库与机器人进口数据',
      findings: '机器人密度每提高 10%，routine 岗位需求下降约 2.1%。',
      limitations: ['未观察工人从 routine 岗位流向何处。'],
      futureWork: ['需要个体层面的职业流动数据。'],
      evidence: [
        { pageNo: 9, quote: '未观察工人从 routine 岗位流向何处。', charStart: null, charEnd: null, matchStatus: 'matched' }
      ]
    }
  },
  {
    id: 'MOCK-P4',
    fileName: '示例04_平台经济中的就业质量.pdf',
    title: '平台经济中的就业质量：算法管理与劳动权益',
    authors: ['赵敏'],
    year: 2023,
    doi: null,
    meta: { sourceType: 'journal', journal: '社会', volume: null, issue: null, pages: null, publisher: null, place: null },
    pageCount: 14,
    status: 'pending',
    parseStatus: 'ok',
    failReason: null,
    retryCount: 0,
    tokenUsage: { input: 13000, output: 1950 },
    costCNY: 0,
    chunks: [{ index: 0, pageStart: 1, pageEnd: 14, summary: '示例单块' }],
    extraction: {
      title: '平台经济中的就业质量：算法管理与劳动权益',
      authors: ['赵敏'],
      year: 2023,
      doi: null,
      meta: { sourceType: 'journal', journal: '社会', volume: null, issue: null, pages: null, publisher: null, place: null },
      researchQuestion: '算法管理如何影响平台从业者的就业质量与劳动权益？',
      method: '混合方法：问卷 + 深度访谈',
      dataSample: '6 个城市 820 名平台从业者',
      findings: '算法管理提高了接单效率，但增加了工作强度与收入波动。',
      limitations: ['样本以骑手为主，未覆盖其他平台职业。'],
      futureWork: ['可扩展到网约车、家政等平台。'],
      evidence: [
        { pageNo: 11, quote: '样本以骑手为主，未覆盖其他平台职业。', charStart: null, charEnd: null, matchStatus: 'matched' }
      ]
    }
  },
  {
    id: 'MOCK-P5',
    fileName: '示例05_职业教育与技能错配.pdf',
    title: '职业教育与技能错配：基于专业设置的文本分析',
    authors: ['孙丽', '黄伟'],
    year: 2022,
    doi: null,
    meta: { sourceType: 'journal', journal: '教育研究', volume: null, issue: null, pages: null, publisher: null, place: null },
    pageCount: 13,
    status: 'pending',
    parseStatus: 'ok',
    failReason: null,
    retryCount: 0,
    tokenUsage: { input: 11500, output: 1700 },
    costCNY: 0,
    chunks: [{ index: 0, pageStart: 1, pageEnd: 13, summary: '示例单块' }],
    extraction: {
      title: '职业教育与技能错配：基于专业设置的文本分析',
      authors: ['孙丽', '黄伟'],
      year: 2022,
      doi: null,
      meta: { sourceType: 'journal', journal: '教育研究', volume: null, issue: null, pages: null, publisher: null, place: null },
      researchQuestion: '职业教育专业设置与产业需求之间的技能错配程度如何？',
      method: '文本分析 + 区域匹配指数',
      dataSample: '全国高职院校专业目录',
      findings: '专业设置与产业需求的匹配度在区域间差异显著。',
      limitations: ['未检验课程调整对就业结果的影响。'],
      futureWork: ['未来可做课程改革的追踪评估。'],
      evidence: [
        { pageNo: 7, quote: '未检验课程调整对就业结果的影响。', charStart: null, charEnd: null, matchStatus: 'matched' }
      ]
    }
  }
];

// 为每篇示例文献生成可展示的页面文本（1-based 页码）。
PAPER_TEMPLATES.forEach((p) => {
  const quote = (p.extraction.evidence[0] && p.extraction.evidence[0].quote) || '';
  const evidencePage = (p.extraction.evidence[0] && p.extraction.evidence[0].pageNo) || 1;
  p.pages = makePages(p.pageCount, evidencePage, quote);
});

export const mockPapers = PAPER_TEMPLATES;

export const mockSampleFiles = PAPER_TEMPLATES.map((p, i) => ({
  id: `MOCK-F${i + 1}`,
  name: p.fileName,
  size: Math.round((1.2 + i * 0.18) * 1024 * 1024),
  hash: `mock-sha256-${String(i + 1).padStart(2, '0')}`,
  isMock: true,
  status: 'ok',
  reason: '',
  baseStatus: 'ok',
  baseReason: ''
}));

const Q = {
  P1: '样本仅覆盖规模以上企业，未追踪个体工人的职业转换。',
  P2: '未区分不同学历青年的异质性影响。',
  P3: '未观察工人从 routine 岗位流向何处。',
  P4: '样本以骑手为主，未覆盖其他平台职业。',
  P5: '未检验课程调整对就业结果的影响。'
};

/**
 * 与真实综合输出同 schema 的示例结果。
 * 由 gaps.processSynthesis 统一处理，不直接展示未校验数据。
 */
export function buildMockSynthesis() {
  const data = {
    themeClusters: [
      {
        id: 'TC-01',
        name: 'AI 与制造业就业',
        paperIds: ['MOCK-P1', 'MOCK-P3', 'MOCK-P5'],
        coverage: {
          object: ['MOCK-P1', 'MOCK-P3'],
          method: ['MOCK-P1', 'MOCK-P5'],
          data: ['MOCK-P3'],
          context: []
        }
      },
      {
        id: 'TC-02',
        name: '青年与平台就业',
        paperIds: ['MOCK-P2', 'MOCK-P4'],
        coverage: {
          object: ['MOCK-P2', 'MOCK-P4'],
          method: ['MOCK-P2'],
          data: ['MOCK-P4'],
          context: ['MOCK-P2']
        }
      }
    ],
    gapCandidates: [
      {
        candidateId: 'C1',
        type: 'G1',
        themeClusterId: 'TC-01',
        statement: '制造业一线工人的长期职业转换缺乏追踪证据',
        blankReason: '现有研究多使用企业或省级面板，未追踪个体工人在被替代后的去向。',
        mergeGroup: 'MG-1',
        supportPaperIds: ['MOCK-P1'],
        evidence: [
          { paperId: 'MOCK-P1', pageNo: 8, quote: Q.P1, section: 'limitations' }
        ],
        conflictPaperIds: []
      },
      {
        candidateId: 'C8',
        type: 'G1',
        themeClusterId: 'TC-01',
        statement: '个体工人被替代后的职业流向尚未被观察',
        blankReason: '企业层面研究无法回答工人流向何处。',
        mergeGroup: 'MG-1',
        supportPaperIds: ['MOCK-P3'],
        evidence: [
          { paperId: 'MOCK-P3', pageNo: 9, quote: Q.P3, section: 'limitations' }
        ],
        conflictPaperIds: []
      },
      {
        candidateId: 'C2',
        type: 'G1',
        themeClusterId: 'TC-02',
        statement: '生成式 AI 对青年就业的异质性影响尚未验证',
        blankReason: '既有研究未按学历、专业与技能分组检验影响差异。',
        mergeGroup: 'MG-2',
        supportPaperIds: ['MOCK-P2'],
        evidence: [
          { paperId: 'MOCK-P2', pageNo: 6, quote: Q.P2, section: 'limitations' }
        ],
        conflictPaperIds: []
      },
      {
        candidateId: 'C3',
        type: 'G2',
        themeClusterId: 'TC-01',
        statement: 'AI 就业影响研究普遍缺少个体层面的职业流动追踪',
        blankReason: '三篇文献分别使用企业、省级与院校数据，四维矩阵中「数据来源」未覆盖个体职业流动。',
        mergeGroup: 'MG-3',
        supportPaperIds: ['MOCK-P1', 'MOCK-P3', 'MOCK-P5'],
        evidence: [
          { paperId: 'MOCK-P1', pageNo: 8, quote: Q.P1, section: 'limitations' },
          { paperId: 'MOCK-P3', pageNo: 9, quote: Q.P3, section: 'limitations' },
          { paperId: 'MOCK-P5', pageNo: 7, quote: Q.P5, section: 'limitations' }
        ],
        dimensionCoverage: {
          object: ['MOCK-P1', 'MOCK-P5'],
          method: ['MOCK-P1', 'MOCK-P3'],
          data: [],
          context: ['MOCK-P3']
        },
        conflictPaperIds: []
      },
      {
        candidateId: 'C4',
        type: 'G2',
        themeClusterId: 'TC-02',
        statement: '平台从业者心理健康与算法管理的关系',
        blankReason: '仅两篇文献涉及该主题。',
        mergeGroup: 'MG-4',
        supportPaperIds: ['MOCK-P2', 'MOCK-P4'],
        evidence: [
          { paperId: 'MOCK-P2', pageNo: 6, quote: Q.P2, section: 'limitations' },
          { paperId: 'MOCK-P4', pageNo: 11, quote: Q.P4, section: 'limitations' }
        ],
        dimensionCoverage: { object: ['MOCK-P2'], method: [], data: ['MOCK-P4'], context: [] },
        conflictPaperIds: []
      },
      {
        candidateId: 'C5',
        type: 'G1',
        themeClusterId: 'TC-02',
        statement: '平台从业者的长期心理健康追踪尚未开展',
        blankReason: '作者提出需要长期追踪。',
        mergeGroup: 'MG-5',
        supportPaperIds: ['MOCK-P4'],
        evidence: [
          { paperId: 'MOCK-P4', pageNo: 11, quote: '平台从业者的长期心理健康追踪尚未开展。', section: 'limitations' }
        ],
        conflictPaperIds: []
      },
      {
        candidateId: 'C6',
        type: 'G2',
        themeClusterId: 'TC-01',
        statement: 'AI 对就业质量的影响缺少跨行业比较',
        blankReason: '四维中应用情境无人覆盖。',
        mergeGroup: 'MG-6',
        supportPaperIds: ['MOCK-P1', 'MOCK-P3', 'MOCK-P5'],
        evidence: [
          { paperId: 'MOCK-P1', pageNo: 8, quote: Q.P1, section: 'limitations' },
          { paperId: 'MOCK-P3', pageNo: 9, quote: Q.P3, section: 'limitations' },
          { paperId: 'MOCK-P5', pageNo: 7, quote: Q.P5, section: 'limitations' }
        ],
        dimensionCoverage: { object: ['MOCK-P1'], method: ['MOCK-P3'], data: [], context: [] },
        conflictPaperIds: ['MOCK-P4'],
        conflictReason: 'MOCK-P4 已明确研究平台从业者的就业质量与算法管理'
      },
      {
        candidateId: 'C7',
        type: 'G1',
        themeClusterId: 'TC-02',
        statement: '平台职业类型的扩展研究尚待开展',
        blankReason: '作者建议扩展到网约车、家政等平台。',
        mergeGroup: 'MG-7',
        supportPaperIds: ['MOCK-P4'],
        evidence: [
          { paperId: 'MOCK-P4', pageNo: 11, quote: Q.P4, section: 'future_work' }
        ],
        conflictPaperIds: []
      }
    ],
    topics: [
      {
        candidateGapId: 'C1',
        title: '制造业一线工人 AI 暴露度与职业转换的五年追踪研究',
        researchQuestion: 'AI 暴露度如何影响一线工人的职业转换路径与收入轨迹？',
        methodIdea: '多期面板 + 事件史分析。',
        dataNeeded: '制造业企业—工人匹配面板',
        evidence: [{ paperId: 'MOCK-P1', pageNo: 8, quote: Q.P1 }]
      },
      {
        candidateGapId: 'C8',
        title: '人机协作岗位的技能重构路径：基于典型企业的纵向案例',
        researchQuestion: '人机协作如何改变岗位任务与技能要求？',
        methodIdea: '纵向多案例研究。',
        dataNeeded: '4 家制造企业 3 年访谈记录',
        evidence: [{ paperId: 'MOCK-P3', pageNo: 9, quote: Q.P3 }]
      },
      {
        candidateGapId: 'C2',
        title: '生成式 AI 对青年就业的异质性影响：基于任务暴露度的准实验',
        researchQuestion: '不同学历与专业的青年在生成式 AI 冲击下就业结果有何差异？',
        methodIdea: '双重差分 + 任务暴露度指数。',
        dataNeeded: '招聘平台岗位与简历数据',
        evidence: [{ paperId: 'MOCK-P2', pageNo: 6, quote: Q.P2 }]
      },
      {
        candidateGapId: 'C3',
        title: 'AI 就业冲击下个体职业流动的追踪研究：基于企业—社保匹配数据',
        researchQuestion: '被 AI 替代的工人流向哪些岗位，收入与技能如何变化？',
        methodIdea: '企业—个体匹配面板 + 事件史分析。',
        dataNeeded: '企业用工数据与社保个体记录',
        evidence: [{ paperId: 'MOCK-P3', pageNo: 9, quote: Q.P3 }]
      }
    ]
  };
  return JSON.parse(JSON.stringify(data));
}

/** 返回深拷贝的示例文献，状态重置为 pending。 */
export function createMockPapers() {
  return JSON.parse(JSON.stringify(PAPER_TEMPLATES)).map((p) => ({ ...p, status: 'pending' }));
}

/** 按 id 查找示例页面文本。 */
export function mockPagesForPaper(paperId) {
  const p = PAPER_TEMPLATES.find((x) => x.id === paperId);
  return p ? JSON.parse(JSON.stringify(p.pages)) : [];
}
