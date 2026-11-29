# 测试报告（交付汇总）

| 项目 | 内容 |
| --- | --- |
| 报告版本 | v1.0（交付汇总） |
| 日期 | 2026-11-29 |
| 被测版本 | MVP v0.8 |
| 公网地址 | <https://EDfwy1.github.io/research-gap-assistant/> |
| 仓库 | <https://github.com/EDfwy1/research-gap-assistant> |
| 需求依据 | `04-PRD.md` v0.5；`06-MVP/DEV-PLAN.md` v0.2 |
| 说明 | 本报告为交付汇总。独立 Test 的原始报告为 Word 专项（20 例：17 PASS / 0 FAIL / 3 N/A）；M1–M4 与 Markdown/CSV 主要为 Dev 自检 + 用户手动验证，**未完成独立 Test 全量回归**。 |

## 1. 结论摘要

- M1–M5 主线已由用户逐项手动验证：上传/抽取、缺口/选题、证据高亮、Markdown/CSV/Word 导出。
- Word 专项独立 Test：20 例，17 PASS，0 FAIL，3 N/A（Word/WPS 实际打开、58 篇真实 API、大文档排版）。
- 未完成：A1/A2/A7 真实 58 篇 API 验收、A4 同学独立试用、GitHub Pages 域名下真实 CORS 验证、M6/P1。
- 交付状态：**有条件交付**。功能主线可用；正式验收需补齐上述项。

## 2. 测试矩阵

| 范围 | 方法 | 结果 | 证据 |
| --- | --- | --- | --- |
| M1 上传/Key/同意/费用 | Dev 自检 + 用户手动 | 通过 | Dev 记录；用户确认 |
| M2 PDF 解析/抽取/重试/费用 | Dev 自检（fake fetch）+ 用户手动 | 通过（未接真实 API） | Dev 记录；用户确认 |
| M3 缺口/选题/排除台账 | 主会话 mock 烟测 + 用户手动 | 通过（独立 Test 未完成） | mock：缺口 3（G1 2 / G2 1）、选题 4、排除 4；用户确认 |
| M4 查看器/证据高亮 | Dev 自检 31/31 真实 PDF（fake API）+ 用户手动 | 通过 | 10 篇真实 PDF，页码/高亮 9/10 + 1 篇正确降级；用户确认 |
| M5 Markdown/CSV | 主会话实测 + 用户手动 | 通过 | MD 147 行；CSV×3 带 BOM；用户确认 |
| M5 Word(.docx) | 独立 Test 20 例 | 17 PASS / 0 FAIL / 3 N/A | 原始报告与证据见下 |
| 公网部署 | GitHub Pages + curl | 200，v0.8 | Actions 部署成功；站点返回 v0.8 |

## 3. 独立 Test（Word）摘要

- 用例：20；PASS 17；FAIL 0；N/A 3。
- 覆盖：真实 .docx（非 HTML 改后缀）、zip/XML 结构、文本与章节、中文、计数与四载体一致性、GB/T 7714 降级格式、特殊字符与 XML 注入、CDN 失败降级、Key 不泄露。
- N/A：Word/WPS 实际打开（用户已手动验证）、58 篇真实 API、大文档排版。
- 原始报告：`tests/report.md`（Word 专项 v0.4）。
- 证据目录：`tests/evidence/word-v06/`（docx、md、csv、截图、CDP JSON、unzip/xmllint/textutil 输出）。

## 4. 未覆盖与风险

| 项 | 状态 | 影响 |
| --- | --- | --- |
| A1/A2/A7 真实 58 篇 API | 未执行 | 真实 API 质量、证据回溯、费用与 15 分钟目标未验收 |
| A4 同学独立试用 | 未满足 | 课程验收证据缺失 |
| GitHub Pages 域名 CORS | 待用户点「测试连接」 | 若 Failed to fetch，真实模式在公网不可用，需要代理 |
| M6 异常/安全加固、P1 单篇重跑/折叠 | 未实现 | 部分错误路径与交互增强缺失 |
| Word/WPS 实际打开 | 用户已手动验证 | Test 侧 N/A |
| 58 篇 Word 大文档 | 未测试 | 分页、列宽、打开性能未知 |

## 5. 复现方式

```text
公网：https://EDfwy1.github.io/research-gap-assistant/
示例：https://EDfwy1.github.io/research-gap-assistant/?mock=1
本地：python3 -m http.server 8765 --directory 06-MVP
```

真实模式需用户自备 DeepSeek API Key（BYOK）；Key 只存浏览器 `localStorage`，只发送到 `api.deepseek.com`。

## 6. 结论

**有条件交付。** 功能主线经用户验证，Word 专项独立 Test 无失败；但正式验收需补齐：

1. 用真实 Key 跑 30–60 篇（A1/A2/A7）；
2. 1 名同学独立试用（A4）；
3. 在 GitHub Pages 域名下确认 CORS；
4. 如需课程最终验收，再由用户对选题（A3）评分并签字。
