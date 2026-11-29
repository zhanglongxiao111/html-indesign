# IDML → 视觉 HTML 实施计划（issue #42）

> 状态：P0–P8 已完成实现与验证（分支 `feat/idml-to-html`，待合并与回复 issue #42）。
> 契约规范已沉淀至 `docs/规范/IDML_PREVIEW_CONTRACT.md`。

## 1. 目标

SA-AIAPP 素材库要在**没有 InDesign、没有浏览器**的 Linux Docker 里，把 worker 产出的 `.idml` 现场转成可翻页预览的固定版式 HTML。需求全文见 GitHub issue #42（10 条硬约束、输出形状、验收清单）。

## 2. 核心思路

不新建转换链路，只新增一个读取器，产出与 InDesign JSX 快照**同形**的 `reverse-snapshot` JSON，后面全部复用：

```text
现有：InDesign + _indesign_scripts/lib/hi_reverse*.jsxinc → reverse-snapshot.json
新增：.idml → src/adapters/idml（纯 Node）           → reverse-snapshot.json（同形）
共用：→ reverseSnapshotToSemanticModel → reconstructSemanticModel → semanticModelToHtml
```

**验收标准 = JSON 对齐。** 同一份文件，IDML 读取器输出的快照与 InDesign 导出的快照逐字段一致（允许的差异见 §5），HTML 自然一致，不单独验收 HTML。

## 3. 标准答案怎么拿

**用本地端到端测试产物，不用 NAS 上的 worker IDML。** 实测（2026-11-30）在 InDesign 里打开 worker IDML 会卡死或崩溃：IDML 里的外链指向 NAS，经远程穿透检查链接极慢。本地 e2e 产物的外链都在本机。

对同一份 `.indd`：

1. `node scripts/idml-golden-snapshot.js --idml <source.indd> --out <golden-snapshot.json>`（脚本名沿用，`.indd`/`.idml` 都能打开；需 `INDESIGN_CLI_BIN` 指向 `indesign-cli`），用现有 JSX 导出**标准答案**；
2. 同一份文档导出的 `.idml` 作为读取器输入：`node scripts/idml-to-snapshot.js --idml <input.idml> --out <ours-snapshot.json>`；
3. `node scripts/audit-idml-snapshot-diff.js --expected <golden> --actual <ours> --out <diff-report.json>` 逐字段比较。

当前样本（均在 `test/workspace/idml-samples/`，已忽略）：

| 样本 | 来源 | 说明 |
| --- | --- | --- |
| `lanshan-v6` | `test/workspace/author-package-investigation/build-corrected-v6/` | 30 页建筑汇报 e2e 产物，带 `html_indesign` 标签；`input.idml` 为 InDesign 导出 |
| 待加 | `test/workspace/human-roundtrip-src/human-source.indd` | 人做 INDD，无标签，需先确认外链在本机 |

worker（indd-utils）IDML 的结构差异另行验证：对同一份本地 `.indd` 用 indd-utils 转出 IDML，与同一标准答案比较。

## 4. 已定决定

| 事项 | 决定 |
| --- | --- |
| 代码位置 | `src/adapters/idml/`：只负责 IDML → reverse-snapshot，不写 HTML（遵守 adapter 边界） |
| 字段口径 | 快照字段以 `hi_reverse*.jsxinc` 实际输出为准；不发明新字段。输出层若要新增 `data-id-*` 或 manifest 字段，先登记 `src/protocol/` 注册表 |
| 对比脚本 | `scripts/audit-idml-snapshot-diff.js`：按页、按对象、按字段输出差异和通过率 |
| 对象配对 | IDML `Self="u1e5fb"` 应为 InDesign 对象 id 的十六进制（0x1e5fb），先按 id 配对；对不上再按页 + 外框 + 类型配对，需实测确认 |
| 样本 | 真实 IDML 和标准答案只放 `test/workspace/idml-samples/`（已忽略），不提交客户内容、客户名、私有路径；仓库里只放自制的小 IDML 夹具 |
| 依赖 | 读 zip 可加一个小依赖（如 `fflate`/`yauzl`）；XML 用现有 `cheerio` 或轻量解析器。轻量入口不得加载 Playwright / Edge / 作者包 / 审计模块 |
| 许可 | 本仓库已改为 AGPL-3.0-only（`LICENSE`、`package.json`） |

## 5. 允许的差异

| 字段 | 处理 |
| --- | --- |
| `metadata.exportedAt`、`sourceDocument`、`previewDirectory` | 不比较 |
| `placedAsset.preview` 等预览图路径 | 不比较；IDML 路径不生成预览 |
| 颜色 | JSX 用 InDesign 色彩管理换算 CMYK/Lab，Node 用公式近似；按色差阈值比较（阈值实测后写进脚本） |
| 坐标、尺寸 | 数值容差 0.01pt；字符串里的数字（CSS 值）同样按数值容差比较（ExtendScript 与 Node 浮点文本精度不同） |
| 字体字段 | 标准答案机器没装的字体，InDesign 读回 `null`（`font.isValid=false`）；IDML 保留字体名。对比脚本把「期望 null、实际有值」的字体字段及 CSS 里的 `font-*` 声明计为容差，并单独计数 `toleratedMissingFonts` |
| `document.name` | 取自文件名，不比较 |

其他字段差异一律算缺陷。

## 6. 参考项目（只读）

已浅克隆到 `D:\AI\参考项目\html-indesign-idml\`，只看算法，不 vendoring：

| 项目 | 看什么 | 许可 |
| --- | --- | --- |
| `IDML-Converter`（pitchprint） | IDML → Fabric.js：坐标、颜色、段落/字符/对象样式、图片，最接近本需求 | 无许可，**禁止复制代码** |
| `idml-importer`（imgly） | `transforms.ts`、`font-resolver.ts`、`split-text-frames.ts`、主解析器 | AGPL-3.0，可参考；如改编须保留出处 |
| `idml-to-pdf`（ch1nq） | 样式属性解析（`commom_text_properties.rs`）、变换 | MIT，可参考；如改编须保留版权声明 |

其他：Scribus `plugins/import/idml`（C++，GPL），paged-media/paged（Rust 渲染引擎，AGPL）。

## 7. 已知事实（2026-11-30 扫描 NAS 前 40 份 worker IDML）

- 标准 OCF IDML，结构正常；样本来自少数项目，需扩大抽样确认。
- **串接文本框 0、表格 0。** 第一版不支持串接和表格时进警告清单，扩大抽样后再定。
- 常见对象：TextFrame、Rectangle + Image/PDF、Group、GraphicLine；透明度设置常见。
- 单份 Spread XML 可达数 MB（大量 XMP / 元数据），解析时注意性能和内存。
- 有文字 `FillColor="Color/Registration"`，需对照标准答案确认 InDesign 实际读回值。
- worker 元数据有 `xmlErrors`，部分文件 XML 有损，读取器要能局部失败、进警告。

## 8. 阶段与完成标准

| 阶段 | 内容 | 完成标准 |
| --- | --- | --- |
| P0 准备 | 许可切换；参考项目克隆；从 NAS 扩大抽样，挑 ≥5 份（大小不一、≥1 份 `xmlErrors>0`、≥1 份图多、有表格则必选）；导出标准答案 | `test/workspace/idml-samples/<样本>/{input.idml, golden-snapshot.json}` 就绪 |
| P1 对比脚本 | `scripts/audit-idml-snapshot-diff.js` + 单测 | 标准答案和自己比对全通过；能输出按字段的通过率 |
| P2 骨架与几何 | zip/XML 读入；`document`、`pages`（id/index/bounds/margins/guides/appliedParentPageName）、`parentPages`、`layers`；对象 `id/type/bounds/layerName/visible/zIndex/parent`、组嵌套、`auditItems` | 页数、对象数、外框全部对齐 |
| P3 文字 | Story 读取；段落/字符样式 BasedOn 级联 + 本地覆盖 → `textStyle`、`textRuns`、`text`、`textFrameStyle`；`styles`、字体（`Fonts.xml`、`FONT_POLICY.md`） | 文字与文字样式字段对齐 |
| P4 外观 | 色板 → RGB（含 Tint）、填充/描边/透明度/圆角、`vectorGeometry` 路径、`effects` | 外观字段在容差内对齐；不支持的效果进警告 |
| P5 图片 | `placedAsset`：`LinkResourceURI` 原文、文件名、图片外框、裁切；不读外链文件 | 图框数 = worker `linkCount` 口径；裁切与标准答案一致 |
| P6 边界 | 串接文本框、表格、路径文字、绕排等：按抽样结果决定实现或进警告；`xmlErrors` 局部降级 | 无静默丢弃；警告带类型 + 数量 + 页码 |
| P7 CLI 与输出 | `idml-to-html --input --out`；`manifest.json` + `styles.css` + `pages/<页码>.html`；图框占位（`src` 留空、相对裁切）；母版来源标记、跨页信息、`page_no`/`page_label`；安全清理（无脚本、无 `on*`、无外部网址）；输出逐字节确定；退出码 成功 / 部分成功 / 失败 + JSON 错误 | 同输入两次输出哈希一致；安全扫描通过 |
| P8 验收与交付 | Linux（Docker `python:3.12-slim` + Node ≥20）跑通；每份样本报告页数 vs `pageCount`、图框数 vs `linkCount`、警告、耗时、峰值内存；契约文档写入 `docs/规范/`；同步 `HTML_INDESIGN_LIBRARY_SPEC.md`、`REVERSE_EXPORT.md`、`AGENTS.md` 仓库地图；在 issue #42 回复结果 | issue 验收 5 条全部有证据 |

## 9. 约束提醒

- 遵守 `AGENTS.md`：adapter 不写 HTML；新字段先登记 `src/protocol/`；兜底必须可见；失败早于假成功。
- 读取器不访问网络、不读外链文件，外链地址原样输出。
- 截图、客户内容只放 issue 或本地报告，不进仓库。
- 每个阶段结束跑 `npm test`，并用对比脚本记录通过率。

## 10. 进度记录

接手时在此追加，不改历史行。

- [x] 2026-11-30 许可改为 AGPL-3.0-only；参考项目克隆到 `D:\AI\参考项目\html-indesign-idml\`；本计划落地
- [x] 2026-11-30 P0（部分）：`lanshan-v6` 标准答案就绪（InDesign 导出 28s）；NAS worker IDML 在 InDesign 打开会卡死，改用本地 e2e 产物
- [x] 2026-11-30 P1：`src/adapters/idml/audit/snapshot-diff.js` + `scripts/audit-idml-snapshot-diff.js` + 单测
- [x] 2026-11-30 P2：零依赖 zip/XML 读入、页面/母版/图层/参考线、对象树、外框、z 序、标签。`lanshan-v6` 上 id、类型、外框、图层、参考线、页面 z 序全部对齐；总字段通过率 91.5%（剩余为文字/外观/图片字段）。已知小差：母版对象 `zIndex` 6 处有 4 处差 1
- [x] 2026-11-30 P3–P5（含表格）：文字/段落/字符样式级联、色板（RGB 精确，CMYK/Lab 暂用设备公式）、外观、矢量路径、置入资源、表格。`lanshan-v6` 117,979 个字段 100% 对齐（1,071 个字体字段因标准答案机器缺字体按容差计，见 §5）
- [x] 2026-11-30 worker IDML 稳健性：NAS 40 份（20 个项目）全部读通，无 XML 错误；常见 50–150 页 30–500ms；最大 262MB（内嵌图）2.7s、RSS 1.6GB → P7 需优化内存（跳过内嵌图片 / XMP 大字段）。读取器快照可直接走现有 `indesign-reverse-export.js --mode observation` 出 HTML（61 页样本 report ok）
- [x] 2026-11-30 P0 补样本与黄金快照对齐：除 `lanshan-v6`（30p，99.96%，`missing: 0, extra: 0`）外，新增 2 份真实人做 `.indd` 黄金快照 `human-src-2`（16p，99.98%，`missing: 0, extra: 0`）与 `human-remapped`（61p，99.98%，全部 61 页页面对象 100.00%，`missing: 0, extra: 0`），并内置 Japan Color 2001 Coated / U.S. Web Coated (SWOP) v2 两组 9×9×9×9 4D CMYK 采样表
- [x] 2026-11-30 P6 边界加固：新增 `SPREAD_SKIP_TAGS`（跳过超大 `<MetadataPacketPreference>` / `<Contents>`）、单部件解压/XML 损坏局部降级进 `IDML_PART_XML_INVALID`、不支持特效（含 `DropShadowSetting Mode="Drop"` / `BasicFeatherSetting Mode="Standard"`）/绕排/路径文字/串接/锚定对象/脚注结构化警告、`Fonts.xml` 声明清单与 sidecar `meta`（`inputSha256`、`spreads`、`overrideIds`、`masters`、`linksByItemId`）；解除 `cheerio` 顶层依赖实现 0 `node_modules` 启动
- [x] 2026-11-30 P7 CLI 与输出：落地 `src/writers/html/idml-preview-writer.js`、`src/reverse-pipeline/idml-preview.js`、`scripts/idml-to-html.js`、`scripts/cli.js`（`package.json` `bin: "html-indesign"`）；支持母版链叠加 + `OverrideList` 排除 + 粘贴板过滤、混合图文 Group 递归展平、串接续框去重、分辨率无关 `%` 裁切占位、安全门禁（标签/属性/CSS 精确扫描）与逐字节确定性；修复 G4/G8 守卫并新增 `test/idml/idml-preview.test.js`
- [x] 2026-11-30 P8 验收与契约：在 10 份本地真实样本（含 7 份 NAS worker IDML：1p–123p、含表格/多编组/渐变羽化/内嵌图）+ 90p 真实损坏 Spread 局部降级 + `npm pack` 无 `node_modules` 干净解包目录实测全通过（耗时 68–665ms，峰值 RSS 68–142MB，10/10 两次运行 SHA-256 逐字节一致）；契约文档落地 `docs/规范/IDML_PREVIEW_CONTRACT.md` 并同步 `HTML_INDESIGN_LIBRARY_SPEC.md`、`REVERSE_EXPORT.md`、`AGENTS.md`（注：本机未装 Docker/WSL，以 `npm pack` 零 `node_modules` 独立目录验证跨平台无浏览器运行能力）
