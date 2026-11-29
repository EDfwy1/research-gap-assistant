# 研究缺口挖掘助手

**公网演示：** <https://EDfwy1.github.io/research-gap-assistant/>  
**仓库：** <https://github.com/EDfwy1/research-gap-assistant>  
**当前版本：** v0.8（M1–M5）

浏览器端 MVP：上传 30–60 篇 PDF，抽取证据，识别研究缺口，生成候选选题，导出 Markdown / Word / CSV。

## 快速开始

1. 打开公网演示网址。
2. 填入你自己的 DeepSeek API Key（`sk-` 开头），点「测试连接」。
3. 上传 30–60 篇 PDF，点「开始分析」。
4. 在「研究缺口」「选题与导出」页查看结果并导出。

**不想填 Key？** 在网址后加 `?mock=1` 进入示例模式：使用 5 篇内置模拟文献，不调用 API、不产生费用。

## 功能

- 上传校验、SHA-256 去重、数量与体积限制
- PDF 解析、分页分块、逐篇结构化抽取
- JSON 校验与失败重试、并发 3、费用累加与 ¥30 硬上限
- 判重、主题簇、G1/G2 研究缺口、冲突排除、合并排序、候选选题
- 真实 PDF 查看器与证据高亮
- Markdown / Word(.docx) / CSV×3 导出
- 真实模式 / 示例模式切换；模式徽标为绿底白字

## 测试状态

- **Word 专项独立 Test**：20 个用例，17 PASS / 0 FAIL / 3 N/A（Word/WPS 实际打开、58 篇真实 API、大文档排版）。
- **M1–M5 主线**：已由用户逐项手动验证（上传、抽取、缺口/选题、证据高亮、Markdown/CSV/Word 导出）。
- **尚未完成**：A1/A2/A7 真实 58 篇 API 验收、A4 同学独立试用、GitHub Pages 域名下真实 CORS 验证、M6/P1。
- 完整报告：[TEST-REPORT.md](TEST-REPORT.md)。

## 限制

- 纯前端、无账号、无云端保存；关闭或刷新页面后结果不保留
- 浏览器直连 DeepSeek；若部署域名被 CORS 拦截，连接测试会失败，需要加代理
- M6 加固与 P1（单篇重跑、卡片折叠）尚未实现
- 仅用于已公开发表的文献；请勿上传未公开或涉密材料

## 本地运行

```bash
python3 -m http.server 8765
```

打开 `http://127.0.0.1:8765/`。

## 隐私

- 本仓库不含任何 API Key。
- 用户 Key 只存浏览器 `localStorage`，只发送到 `api.deepseek.com`。
- 请勿提交任何 Key、Token、文献全文或未公开材料。

## 仓库结构

```text
index.html          页面结构与 CSP
styles.css          样式
app.js              状态、上传校验、运行控制、结果页、查看器、事件
pdf.js              PDF.js 解析、分页分块
llm.js              DeepSeek 调用、JSON 校验、重试、费用
gaps.js             判重、主题簇、G1/G2、冲突、合并、排序、选题
export.js           Markdown / Word / CSV 导出
mock.js             示例模式 fixtures
TEST-REPORT.md      测试报告
```
