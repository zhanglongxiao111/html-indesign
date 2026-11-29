# html-indesign 库设计规范

## 1. 项目目标

`html-indesign` 当前是一个分页 HTML 与 Adobe InDesign 双向转换库；架构目标是固定分页文档的多格式翻译库。HTML 与 InDesign 是当前产品化主线，PPTX 等后续格式必须通过统一语义模型和格式适配器接入，不能另起一套两两互转链路。

长期目标：

```text
Paged HTML <-> InDesign Document
```

当前基础目标：

```text
Paged HTML
-> Browser Layout Snapshot
-> InDesign Build Instructions
-> InDesign Document
```

当前不做任意长网页自动分页，也不做模板选择或母版推理。HTML 必须已经分页，每个 HTML 页面对应一个 InDesign 页面。浏览器负责计算每页内部布局，InDesign 页面使用相同物理尺寸承接布局结果。

## 2. 核心原则

### 2.1 页面一对一

HTML 中的每个页面容器对应一个 InDesign 页面。

推荐页面结构：

```html
<main class="deck">
  <section class="page" data-page="cover">
    ...
  </section>
  <section class="page" data-page="agenda">
    ...
  </section>
</main>
```

页面必须声明物理尺寸：

```css
.page {
  width: 528mm;
  height: 297mm;
  position: relative;
  overflow: hidden;
}
```

转换时不做任意 fit-to-page 视觉适配。页面尺寸由明确模式决定：

| 模式 | InDesign 坐标单位 | 页面尺寸来源 | 用途 |
| ---- | ----------------- | ------------ | ---- |
| `print` | `mm` | HTML 声明的物理尺寸 | 需要保留纸张、打印或毫米制尺寸的文档 |
| `presentation` | `pt` | 浏览器捕获像素，或显式 `targetSize` | 屏幕演示、PDF 放映、希望 CSS 视觉 px 直接对齐 ID 坐标的文档 |

`presentation` 模式下，浏览器视觉 CSS px 映射为 InDesign point。默认目标尺寸等于捕获到的 HTML 页面像素；也可以指定等比例目标尺寸，例如 2560x1440。指定目标尺寸时只允许同宽高比缩放，元素坐标、线宽、圆角、字号和间距随同一比例进入 InDesign。

`print` 模式仍按物理尺寸换算：

```text
mmPerPxX = pageWidthMm / pageRect.widthPx
mmPerPxY = pageHeightMm / pageRect.heightPx
```

### 2.2 浏览器布局为页内坐标真相

库不重新实现 flex、grid、flow、absolute、relative、table layout 等浏览器布局算法。Chromium 渲染后的每个可映射元素 bounding box 是页内坐标真相。

### 2.3 样式资源优先

CSS 不应直接编译为散落的 InDesign 局部 override。转换应优先创建或复用 InDesign 样式资源：

- 色板：`swatches`
- 字体和复合字体：`fonts`、`compositeFonts`
- 段落样式：`paragraphStyles`
- 字符样式：`characterStyles`
- 对象样式：`objectStyles`
- 框架样式：`frameStyles`
- 表格样式和单元格样式：`tableStyles`、`cellStyles`

元素应引用样式资源。仅当某些样式不能稳定归并为资源时，才允许生成局部 override，并必须记录 warning。

稳定 token 到 InDesign 面板显示名的映射由语义库负责。未声明项目语义库时使用 `presets/<profile>/semantic-preset.json`；作者包声明 `semanticPreset` 后，只使用项目语义库快照，标准语义库不再参与合并。`src/semantic-preset/` 是该能力的库级 API 边界，未来 `indesign-cli` 插件也必须调用这些 API，而不是通过 shell 调 npm scripts。

### 2.4 尽量 native，必要时 fallback

转换优先生成可编辑 InDesign 对象：

- 文本 -> `TextFrame`
- 图片、PDF、PSD、AI、SVG -> `GraphicFrame` + linked placed asset
- 色块、边框、线条 -> InDesign page item
- 表格 -> InDesign table

当 CSS 效果无法可靠映射为 native InDesign 对象时，允许 fallback。fallback 不得静默发生，必须进入报告。

两种输出偏好：

| 模式 | 目标 | 策略 |
| ---- | ---- | ---- |
| `editable-first` | 最大化 InDesign 可编辑性 | 优先 native 对象，允许视觉近似 |
| `fidelity-first` | 最大化视觉还原 | 复杂效果允许局部栅格化 |

默认模式为 `editable-first`。

## 3. 总体架构

库级架构以统一语义模型为中心，而不是以某一种输入或输出格式为中心。

```text
HTML Adapter
  - browser snapshot
  - CSS/style/resource extraction
  - data-id semantic extraction
  |
  v
Semantic Model
  - document/page/parentPage
  - layers/styles/assets/guides
  - items/labels/layout metadata
  - source package and semantic preset metadata
  ^
  |
InDesign Adapter
  - html_indesign label reader/writer
  - InDesign object snapshot
  - parent page/style/layer extraction

Semantic Reconstruction
  - observed model to author semantic model
  - inference evidence/confidence/unresolved report

Semantic Model -> HTML Writer -> fixed semantic HTML
Semantic Model -> Instruction Compiler -> InDesign Build Instructions -> InDesign Executor
```

当前主线是：

```text
Paged HTML -> HTML Adapter -> Semantic Model -> InDesign Writer -> InDesign Build Instructions -> InDesign Executor
InDesign Snapshot -> InDesign Adapter -> Semantic Model -> Semantic Reconstruction -> HTML Writer -> Fixed Semantic HTML / Author Package
IDML Archive -> IDML Adapter -> InDesign Snapshot Normalizer (observation) -> Semantic Model -> IDML Preview HTML Writer -> Fixed-layout Preview Package
```

`Build Instructions` 只是 InDesign 执行器消费的命令格式，不是长期事实模型。反向导出、回环校验、模板/母版保真都必须以 `Semantic Model` 和标签协议为依据。

### 3.1 多格式演进和字段注册表

未来 PPTX、PDF 页面包或其他分页文档格式只能作为格式适配器接入：

```text
HTML Adapter -> Semantic Model -> InDesign Writer
InDesign Adapter -> Semantic Model -> Semantic Reconstruction -> HTML Writer
PPTX Adapter -> Semantic Model -> HTML/InDesign/PPTX Writers
```

字段边界必须由协议字段注册表统一管理。当前字段事实源是 `PROTOCOL_FIELD_REGISTRY.md` 及其生成来源 `src/protocol/` registry；本文、`SEMANTIC_PROTOCOL.md`、`LABEL_PROTOCOL.md` 和 `REVERSE_EXPORT.md` 只保留原则、边界和关键示例，不维护重复静态字段表。

新增字段必须先确认属于哪一类：

| 字段类别 | 说明 |
| -------- | ---- |
| canonical field | HTML、InDesign、未来 PPTX 都应理解的通用分页文档事实 |
| source metadata | 作者源码包、原始 DOM、InDesign 对象 ID 等来源追踪信息 |
| format extension | 仅某个格式原生拥有的能力，如 InDesign PDF place preference、PPTX placeholder |
| observation field | 反向导出看到但未通过白名单复核的线索 |
| retired field | 已退役字段，只能进入观察、迁移报告或历史文档 |

格式能力差异必须进入能力矩阵表达为 `native`、`lossless`、`approximate`、`fallback`、`observe-only` 或 `unsupported`。不得因为 InDesign 或 PPTX 某个格式缺能力，就把 canonical 字段改名、拆散或静默丢弃。

退役模型路径必须由 registry lifecycle 管理。`migration.from` 只记录当前字段从哪个旧路径迁移而来，不能替代 retired lifecycle；任何文档、描述或测试中称为 retired 的 model path，都必须在 `src/protocol/fields/retired.js` 有正式 retired entry，并能通过 registry 查询、生成文档和测试验证。

### 3.2 模块职责

| 层级 | 职责 | 典型模块 |
| ---- | ---- | -------- |
| HTML Adapter | 加载 HTML，等待资源，读取浏览器布局，抽取 `data-id-*`、CSS、资源 | `src/adapters/html/*` |
| Semantic Model | 保存双向共享事实：页面、母版、样式、图层、对象、资源、标签、网格 | `src/semantic-model/*` |
| InDesign Adapter / Writer | 从 InDesign 标签和对象生成模型；把模型转为执行指令和标签 | `src/adapters/indesign/*`、`src/writers/indesign/*` |
| IDML Adapter | 纯 Node 零依赖读取 `.idml` 到同形 reverse-snapshot 与 sidecar 元数据，支撑无 InDesign 预览路径 | `src/adapters/idml/*` |
| HTML to InDesign Pipeline | 串接 HTML snapshot、语义模型归一化、样式合成和 InDesign writer，生成可执行 instructions | `src/indesign-pipeline/*`、`src/style-synthesis/*` |
| Semantic Reconstruction | 从观察模型重建可编辑作者语义模型，输出证据、置信度和 unresolved 报告 | `src/semantic-reconstruction/*` |
| HTML Writer | 从模型生成固定语义 HTML 或 observation HTML | `src/writers/html/*` |
| InDesign Executor | 只执行已验证 instructions，创建 InDesign 原生对象 | `_indesign_scripts/*` |

ExtendScript 不负责 HTML 解析、CSS cascade、浏览器 layout 或语义推理。

共享 helper 语义必须有一个可执行事实源。资产路径、表格宽度归一化、边框可见性、instruction 文本归一化等跨层语义只能在 `src/shared/`、`src/style-synthesis/` 或明确归属的 `src/writers/*` 模块中保留一个 canonical 实现；其他层只能调用它，不能通过改名、局部复制或脚本端兜底保留第二套可运行语义。

### 3.3 InDesign CLI 插件边界

`src/indesign-cli-plugin/` 是面向 `indesign-cli` 的正式使用入口，只做协议适配、参数校验、产物登记和 host action 编排。插件工具以 `html.*` 命名，第一版只暴露作者包检查、编译指令、构建 InDesign 文件、反向导出 HTML 作者包。

内部质量门禁不进入插件工具目录。`audit:roundtrip`、`audit:effective-diff`、`audit:conversion-gate`、二次回环和视觉/结构诊断继续作为本仓库测试命令使用，用来验证插件和转换链路可靠性，但不面向最终使用者。

插件不得直接调用 InDesign COM。所有真实 InDesign 执行通过 `script.run` host action 交给 `indesign-cli`；插件只生成位于项目输出目录内的 JSX、instructions 和报告。

反向导出、插件反向导出和真实 E2E 必须共享同一组 `src/writers/html/audit/` 作者包审核门禁。脚本和插件只负责参数、路径、输出登记和退出码，不得在脚本端或插件端保留一套更弱或更强的 author audit 逻辑。

### 3.4 架构护栏和过程材料

`.superpowers/` 只能作为本地 scratch 和临时执行上下文，不属于版本库长期过程材料。需要保留的审计报告、外部咨询、实施计划或用户反馈必须进入 `docs/AI协作/`、`docs/review/`、`docs/bugfix/` 或 `docs/superpowers/` 的对应目录；`.superpowers/` 下文件不得被 Git 跟踪。

架构 guardrail baseline 只能记录经明确批准的历史债务。G1/G2/G4/G5/G6/G7/G8 等 baseline 不能通过新增 exemption、改名或扩大扫描跳过范围静默变绿；新增违规必须让测试失败，直到修复代码或在同一轮给出明确批准、证据和可审计原因。

## 4. 建筑汇报映射范围

建筑设计汇报的核心内容不只是文字和网页图片。库必须把 InDesign 中实际常见的对象体系作为一等模型处理，尤其是图纸 PDF、PSD、AI、SVG 和高分辨率图片的置入。

| 类别 | 建筑汇报常见内容 | InDesign 目标 | 关键映射字段 |
| ---- | ---------------- | ------------- | ------------ |
| Document | 汇报册、方案文本、展板 | document preferences | 页面尺寸、页数、对页、出血、颜色策略 |
| Page | 封面、目录、章节页、图文页 | page / spread | 尺寸、顺序、页面标签、bleed |
| Layer | 底图、图纸、分析叠加、标注、文字 | InDesign layer 或 z-order group | layer name、zIndex、锁定/可见性 |
| Swatch | 品牌色、分析分区色、线色 | swatch | RGB/CMYK、tint、opacity |
| Typography | 标题、正文、图注、指标数字 | paragraph/character styles | 字体、复合字体、字号、行距、字距、列表 |
| Text Frame | 标题框、正文框、图注框 | TextFrame | bounds、inset、columns、vertical justification、overset |
| Graphic Frame | 图片框、图纸框、PSD/AI/SVG 框 | Rectangle/Oval/Polygon + placed graphic | frame bounds、object style、fitting、crop |
| Placed Asset | JPG、PNG、TIFF、PDF、PSD、AI、SVG | linked/imported graphic | file path、type、page/artboard/layer comp、link status |
| Vector Shape | 线、箭头、分区色块、分析标注 | Line/Rectangle/Oval/Polygon/Path | fill、stroke、arrowhead、path points、opacity |
| Table | 面积表、经济技术指标、对比表 | InDesign table | table/cell styles、row/column strokes、cell inset |
| Group | 案例卡片、指标组、图例组 | group | child items、transform、label |
| Compatibility Blocker | 尚未实现的复杂阴影、滤镜、mask、canvas | 不生成假成功对象 | stable code、source element、suggested fix、rule ref |

## 5. Canonical Mapping Model

内部语义模型必须把“文档、页面、母版、样式、资源、框架、置入内容、标签”拆开。HTML -> InDesign 和 InDesign -> HTML 必须使用同一组语义字段。

模型不是 InDesign build instructions。instructions 可以从模型派生，但不能反过来成为唯一事实来源。

完整字段清单、当前路径、生命周期和 HTML/InDesign/PPTX 读写持久化能力由 `PROTOCOL_FIELD_REGISTRY.md` 生成并维护。本章只描述模型边界和关键结构规则，不能作为第二份字段事实源。

### 5.1 模型域

| 模型域 | 职责 |
| ------ | ---- |
| Document / Page | 文档级设置、页面顺序、页面尺寸、单位策略、页面标签、边距和参考线 |
| ParentPage | InDesign 母版页与 HTML 跨页重复模板，不承载页面结构模板 |
| Style | 色板、字体、段落样式、字符样式、对象样式、框架样式、表格样式和单元格样式 |
| Asset | 原始资源、可置入路径、资源类型、链接状态和资源级诊断 |
| PageItem | 文本、图框、形状、线、表格、组和 fallback 对象 |
| Label | HTML `data-id-*` 与 InDesign `html_indesign` 标签的可回读协议事实 |

字段新增、改名、退役和格式能力变更必须先进入 registry，再由 `PROTOCOL_FIELD_REGISTRY.md` 反映到规范读者可见的字段清单。

### 5.2 页面和母版边界

母版页只承载跨页重复结构：页码、页眉页脚、章节标识、固定装饰线、永远重复的背景元素和页面参考线。

“左文右图”“四图矩阵”“指标卡片区”等页面结构模板属于 HTML/Agent 侧布局约束，记录在 PageModel 的 `layout`，不默认导出为 InDesign 母版。

反向导出时不得把 InDesign 母版对象机械等同为 HTML 模板内容。母版对象按用途分层处理：

| 母版对象类型 | HTML/模型处理 |
| ------------ | ------------- |
| 稳定重复且可见的内容，如页码、页眉页脚、章节标识、固定装饰线、重复背景 | 进入 `ParentPageModel.items`，作者包目标结构中应写入 `templates/*.html`，页面通过 `parentPageId` 引用 |
| 页面参考线、边距、主网格 | 进入 `PageModel.guides`、`margins`、`grid` 或母版 guide，不生成可打印对象 |
| 只用于人类套模板的空图片框、空 PDF 框、空版式框 | 不作为可见 HTML 内容输出；可作为观察到的布局候选、区域线索或报告项保留 |
| “右侧大图区域”“卡片区”“双图区”等可重复页面区域 | 作为 HTML/Agent 侧布局约束或 `layout` 语义处理，不默认成为 InDesign 母版可见对象 |
| 实际置入了图片、PDF、PSD、AI、SVG 的图框 | 作为页面内容处理；只有同一资源和同一位置跨页稳定重复时，才可提升为母版内容 |

换言之，模板只承载稳定重复层；页面结构模板负责约束 Agent 可以在何处组织内容；空占位框默认只是线索，不是内容。

### 5.3 样式引用

样式引用必须能区分稳定 token 和 InDesign 显示名。推荐结构为 `{ "token": "page-title", "displayName": "页面标题" }`；仅写字符串属于历史简写，只能作为迁移输入，不能作为双向协议的唯一表达。

### 5.4 GraphicFrameModel 与 PlacedGraphicModel

图形框和置入内容必须分开建模。InDesign 中 frame bounds 和 graphic content transform 是两个不同层级。

图形框负责页面内位置、框自身样式、裁切和 fitting 策略；置入内容负责资源引用、PDF 页码、AI/SVG 画板、PSD layer comp、内容缩放、偏移和旋转。`data-id-pdf-page`、`asset.placement.pageNumber`、InDesign PDF place preference 之间的字段事实和格式能力以 `PROTOCOL_FIELD_REGISTRY.md` 为准。

### 5.5 LabelModel

标签协议详见 `LABEL_PROTOCOL.md`。模型层只要求标签可序列化、可验证、可回写。

## 6. 输入约束

### 6.1 页面容器

页面容器必须满足：

- 能被选择器识别，默认 `[data-page], .page`。
- 有明确物理宽高，推荐 `mm`。
- 不依赖浏览器滚动区域表达分页。
- 页面内部溢出默认视为错误或 warning。

页面级 `padding` 映射为 InDesign 页边距。若页面使用绝对定位且不能通过 padding 表达边距，可用 `data-id-margin="top right bottom left"` 声明非视觉页边距。页面级主网格必须通过可解析的 CSS Grid 或 `data-id-grid="12"` / `data-id-grid="12x9"` 声明，编译为 InDesign 原生参考线，不生成可打印对象。

边距和主网格也是 Agent 作者侧规则，不只是输出到 InDesign 的辅助信息。新写分页 HTML 时，每个页面必须有可识别页边距和主网格规则。网格对齐校验的对象是承担网格放置的块（带 `--grid-col`/`--grid-row`、`grid-item` 类名或显式 `grid-column`/`grid-row` 的元素，哪怕不是 InDesign 对象的包裹元素也会被量，条目标 `block: true`）与没有放置祖先的可映射元素，两者都应优先贴合页边距、列线、行线、gutter 两侧或 baseline；块内内容不参与校验，块套块只量最外层。CSS Grid 的 `gap` 等同于 InDesign 常见的带间距网格，适合表达建筑汇报里的图文列、卡片阵列、图纸区和标注区。嵌套在卡片、图例、表格内部的文字可以服从局部节奏，不强制贴页面主网格。

页面可以同时声明输出参考线和作者侧吸附网格：

| 属性 | 用途 |
| ---- | ---- |
| `data-id-grid="12x6"` | 描述 12 列、6 个粗行模块主网格，适合建筑汇报默认参考线 |
| `data-id-grid="12"` | 只描述 12 列主网格，不生成粗行参考线 |
| `data-id-grid="12x9"` | 描述 12 列、9 行主网格，生成带 gutter 的 InDesign 页面参考线 |
| `data-id-column-gutter` / `data-id-row-gutter` | 声明主网格栏间距和行间距；这是协议字段，`data-id-column-gap` / `data-id-row-gap` 不再作为等价别名读取 |
| `data-id-baseline="4mm"` | 声明作者侧 baseline / 模数行，用于 HTML 排版与校验；默认不全量生成可见参考线 |
| `data-id-baseline-guides="all"` | 显式要求把每条 baseline 也输出为 InDesign 可见参考线，通常只用于调试 |
| `data-id-snap-grid="2mm"` | 描述次级微调模数；不能单独满足页面主网格规则 |
| `data-id-snap-grid-x` / `data-id-snap-grid-y` | 分别声明水平和垂直方向的作者侧模数 |
| `data-id-guide-mode="used-snap"` | 兼容/调试模式：InDesign 参考线来自实际顶层排版对象边缘和页边距，不作为建筑汇报默认规则 |

作者侧检查器 `validateAuthoringRules` 负责在快照层检查这些约束：

| 代码 | 等级 | 含义 |
| ---- | ---- | ---- |
| `PAGE_MARGIN_RULE_MISSING` | error | 页面缺少边距规则 |
| `PAGE_GRID_RULE_MISSING` | error | 页面缺少网格规则 |
| `PAGE_GRID_RULE_INVALID` | error | 网格声明不可解析 |
| `GRID_ALIGNMENT_OFF` | warning | 承担网格放置的块（含非 InDesign 对象的包裹元素）或没有放置祖先的元素边缘未贴合声明网格；块内内容不参与校验 |
| `SEMANTIC_TOKEN_MISSING` | warning | 可映射元素缺少稳定语义 token |
| `GRAPHIC_ASSET_REFERENCE_MISSING` | error | 图形角色没有写在持有资源路径的元素上 |
| `TEXT_CONTAINER_HAS_CHILD_OBJECTS` | error | 复合布局容器被错误声明为文本对象，会与子文字重复 |
| `ASSET_LAYER_LIST_DELIMITED` | warning | `data-id-visible-layers` / `data-id-hidden-layers` 用了旧的 `\|`、`,` 拼接写法；按旧规则拆分读取，含 `\|` 或 `,` 的图层名会被拆错，`suggestedFix` 给出拆分结果的 JSON 数组供核对改写 |
| `ASSET_LAYER_LIST_INVALID` | error | 图层名单以 `[` 开头但不是 JSON 字符串数组；该名单不参与编译 |
| `ITEM_ID_DUPLICATED` | error | 同一页两个及以上对象 id 相同；由 lint 对同一快照跑 compile 的 `snapshotToSemanticModel` 得出，判重范围与 compile 一致（同页，跨页不报） |

| `ASSET_FILE_NOT_FOUND` 等构建指令校验码 | error | 作者包 lint 对同一快照跑 compile 的 `compileDocument` + `validateInstructions`，资源文件缺失等在 lint 报出，条目带 `pageId`、`itemId`、`sourceFile`、`src`、`path`、`usages[]` |

lint 走 compile 同一条路径（`src/authoring/compile-precheck.js`），编译选项与 `html.compile_instructions` 共用 `src/authoring/compile-options.js` 的 `authorPackageCompileOptions`（默认 `unitMode`/`targetSize`、同一份语义库 `styleNameMap`、以作者包入口目录为资源基准）。compile 会拒绝的输入在 lint 就报 error：语义模型阶段标 `stage: "semantic-model"`，构建指令校验阶段标 `stage: "instructions"`，不再等到 `html.build_indesign` 的 compile 阶段。只传 `htmlPath`、没有作者包时拿不到语义库，只做语义模型阶段。只取决于构建参数的失败（`targetSize` 比例不符、`unitMode: "print"` 下的混合页面尺寸）不归 lint：lint 用默认 `presentation`/`same`，两者都不会触发。

普通模式下，网格偏移和语义 token 缺失先作为 warning；`strict` 模式会把 warning 提升为 error。每条 `GRID_ALIGNMENT_OFF` 携带 `edges`、`edgeOffsets`、`suggestedFix`；块级条目另带 `block: true`、`blockOf`、`blockOfCount`。结果里的 `gridIgnoredCount`/`gridOffCount`/`gridBlockOffCount`/`gridCheckedCount`/`gridShieldedCount`/`gridBlockCheckedCount`/`gridBlockSkippedCount`/`gridSkippedCount` 记录豁免数、报错数与各类元素的核查覆盖情况。

lint 还接受 `lintProfile`（与 `deck.config.json` 的语义 `profile` 无关），取值 `default`（默认）或 `reverse-export`。`reverse-export` 只改变一件事：带观察态标记的对象，其 `GRID_ALIGNMENT_OFF` 降为 `notices[]` 里的提示，strict 也不提升。降级数由 `gridObservedDowngradedCount` 与一条 `GRID_OBSERVED_DOWNGRADED` 汇总警告（`strictBlocking: false`）显式报告。非观察态对象和其他规则不变。判定口径见 `AGENT_HTML_AUTHORING_GUIDE.md` 网格一节。

### 6.2 可映射元素

不是所有 DOM 节点都生成 InDesign 对象。默认采集以下元素：

| HTML 元素或属性 | 默认映射 |
| --------------- | -------- |
| `h1`-`h6` | 文本框 + 段落样式 |
| `p` | 文本框 + 段落样式 |
| `ul` / `ol` / `li` | 文本框 + 列表段落样式 |
| `img` | linked placed raster asset |
| `figure` | 图片框、说明文本或组合对象 |
| `figcaption` | 文本框 + caption 段落样式 |
| `object[type="application/pdf"]` | placed PDF |
| `embed[type="application/pdf"]` | placed PDF |
| `a[href$=".pdf"]` with `[data-id-object]` | placed PDF |
| `table` | InDesign table |
| 简单内联 `svg` | native Rectangle / Oval / Line / Polygon / Path |
| 外部 SVG 资源 | linked placed vector |
| `canvas` | 当前阻断并提示先静态化为 SVG 或原生结构 |
| `[data-id-object]` | 强制生成 InDesign 对象 |
| `[data-id-ignore]` | 不生成对象 |

布局容器默认不生成对象，除非它有可见背景、边框、transform，或显式声明 `[data-id-object]`。阴影、clip、mask 等可见事实必须进入兼容审计；当前无法可靠原生化时阻断，不能用普通矩形冒充成功。

### 6.3 建筑资产输入约定

建筑汇报中图纸和设计资产应显式声明资源语义，避免把 PDF、PSD、AI、SVG 全部退化成普通网页图片。

```html
<object data="drawings/site-plan.pdf"
        type="application/pdf"
        data-id-object
        data-id-asset-kind="pdf"
        data-id-pdf-page="3"
        data-id-crop="trim"
        data-id-fit="contain"></object>

<img src="renders/lobby.psd"
     data-id-object
     data-id-asset-kind="psd"
     data-id-layer-comp="presentation">

<img src="diagrams/axon.ai"
     data-id-object
     data-id-asset-kind="ai"
     data-id-artboard="2">
```

| 属性 | 含义 |
| ---- | ---- |
| `data-id-asset-kind` | 显式资源类型：`raster`、`pdf`、`psd`、`ai`、`svg` |
| `data-id-pdf-page` | PDF 页码 |
| `data-id-crop` | PDF crop box：`media`、`crop`、`bleed`、`trim`、`art` |
| `data-id-artboard` | AI/SVG 画板或导入区域 |
| `data-id-layer-comp` | PSD layer comp |
| `data-id-visible-layers` / `data-id-hidden-layers` | PDF/AI 置入文件里要显示 / 隐藏的图层，值是 JSON 字符串数组，逐字写图层名，例如 `data-id-visible-layers='["合并底图\|PM-隔断","标注"]'`（反向导出写成 `"[&quot;…&quot;]"`，两种写法等价）。图层名本身可以含 `\|`、逗号、引号，所以不能用分隔符拼接；旧包里 `a\|b` 这种拼接值仍按 `\|`、`,` 拆开读取，但 lint 报 `ASSET_LAYER_LIST_DELIMITED` 要求改写 |
| `data-id-fit` | `cover`、`contain`、`fill`、`none`、`manual`；`manual` 表示使用已登记的内容 bounds、缩放和偏移精确保留手工裁切，不再由通用 fitting 重新计算 |
| `data-id-preserve-vector` | 是否优先保留矢量 |

历史字段 `data-id-page` 曾被用作 PDF 页码。新 HTML 必须使用 `data-id-pdf-page`；读取层不得把 `data-id-page` 当作 PDF 页码参与编译，只能把它记录为无效观察字段或迁移问题，避免和页面容器标记 `data-page` 混淆。

### 6.4 CSS 支持范围

库应尽最大可能支持常见 CSS，但必须区分支持等级：

| 等级 | 含义 |
| ---- | ---- |
| `native` | 可稳定映射到 InDesign native 样式或对象 |
| `approximate` | 可近似映射，可能有视觉偏差 |
| `fallback` | 使用 raster/vector fallback |
| `unsupported` | 记录 warning 或 error |

## 7. Layout Snapshot

浏览器快照是 HTML 到 InDesign 的中间事实层。它只描述浏览器渲染结果，不包含 InDesign 具体操作。

建议结构：

```json
{
  "metadata": {
    "source": "input.html",
    "capturedAt": "ISO-8601",
    "viewport": { "width": 1920, "height": 1080 }
  },
  "pages": [
    {
      "id": "page-1",
      "index": 0,
      "widthMm": 528,
      "heightMm": 297,
      "rectPx": { "x": 0, "y": 0, "width": 1995, "height": 1123 },
      "elements": []
    }
  ],
  "assets": [],
  "warnings": []
}
```

元素快照字段：

```json
{
  "id": "el-42",
  "tagName": "h1",
  "role": "text",
  "pageIndex": 0,
  "rectPx": { "x": 120, "y": 80, "width": 600, "height": 90 },
  "rectMm": { "x": 31.76, "y": 21.14, "width": 158.74, "height": 23.76 },
  "zIndex": 10,
  "text": "标题",
  "computedStyle": {},
  "classList": ["page-title"],
  "data": {}
}
```

快照必须采集：

- 页面 box。
- 可映射元素 box。
- computed style。
- DOM class、id、data attributes。
- 伪元素 `::before` / `::after` 的可见内容和样式。
- list marker / CSS counters 的可见结果。
- 图片、PDF、PSD、AI、SVG 原始路径、自然尺寸、置入选项和 object-fit 结果。
- transform 后的边界和原始 transform。
- clip / overflow 影响。
- 元素层级。

## 8. 样式映射

### 8.1 色板 Swatches

CSS 颜色应映射为 InDesign 色板。

来源：

- CSS custom properties，例如 `--color-primary: #ff7832`
- `color`
- `background-color`
- `border-color`
- `text-decoration-color`
- SVG fill/stroke

命名规则：

| CSS 来源 | InDesign 色板名 |
| -------- | --------------- |
| `--color-primary` | `color-primary` |
| class 内匿名颜色 | `auto-color-<hash>` |
| inline 匿名颜色 | `auto-color-<hash>` |

颜色值当前使用 RGB hex。后续可扩展 CMYK、Spot、Tint。

### 8.2 字体与复合字体

CSS 字体族应映射到 InDesign 字体资源。中文项目必须支持复合字体。

来源：

- `font-family`
- `font-weight`
- `font-style`
- CSS token，例如 `--font-title`
- `@font-face`

映射目标：

- InDesign font family。
- InDesign font style。
- composite font。
- CJK、Latin、数字、标点的相对字号和字重。

当浏览器字体与 InDesign 字体无法精确匹配时，必须记录 warning，并使用配置中的 font fallback。

### 8.3 段落样式 Paragraph Styles

块级文本优先映射为段落样式。

默认产生段落样式的元素：

- `h1`-`h6`
- `p`
- `li`
- `figcaption`
- `blockquote`
- `[data-id-paragraph-style]`

CSS 到段落样式的核心映射：

| CSS | InDesign |
| --- | -------- |
| `font-family` | applied font |
| `font-size` | point size |
| `font-weight` | font style / synthetic mapping |
| `font-style` | font style |
| `line-height` | leading |
| `color` | fill color swatch |
| `text-align` | justification |
| `letter-spacing` | tracking |
| `margin-top` | space before |
| `margin-bottom` | space after |
| `text-indent` | first line indent |
| `padding-left` on text block | left indent if semantically text padding |
| `list-style-*` | bullets and numbering |
| `break-inside` / `orphans` / `widows` | keep options, when feasible |

段落样式命名：

| 来源 | 样式名 |
| ---- | ------ |
| `.page-title` | `page-title` |
| `[data-id-paragraph-style="hero-title"]` | `hero-title` |
| 无 class 但样式重复 | `auto-paragraph-<hash>` |

### 8.4 字符样式 Character Styles

局部文本样式映射为字符样式。

默认产生字符样式的元素：

- `span`
- `strong`
- `b`
- `em`
- `i`
- `mark`
- `sup`
- `sub`
- `[data-id-character-style]`

CSS 到字符样式的核心映射：

| CSS | InDesign |
| --- | -------- |
| `font-family` | applied font |
| `font-size` | point size override |
| `font-weight` | font style |
| `font-style` | font style |
| `color` | fill color swatch |
| `letter-spacing` | tracking |
| `vertical-align: super/sub` | position / baseline shift |
| `text-decoration` | underline / strikethrough |
| `text-transform` | capitalization where feasible |

字符样式必须应用到文本 run，而不是拆成多个独立文本框，除非布局或 fallback 要求。

### 8.5 对象样式 Object Styles

可见容器、图片框、形状和线条优先映射为对象样式。

CSS 到对象样式的核心映射：

| CSS | InDesign |
| --- | -------- |
| `background-color` | fill color |
| `border-color` | stroke color |
| `border-width` | stroke weight |
| `border-style` | stroke type approximation |
| `border-radius` | corner radius |
| `opacity` | blending opacity |
| `box-shadow` | 当前 compatibility blocked；实现可验证的 native/fallback 前不得静默省略 |
| `mix-blend-mode` | approximate or fallback |
| `overflow: hidden` | clipping frame |
| `clip-path` | 当前 compatibility blocked；作者改用基础 SVG path/polygon 或外部 SVG |

对象样式命名与段落样式相同，优先使用 class 或 `data-id-object-style`。`data-id-style` 只允许在编译层已经确定样式种类的上下文中作为简写，不能作为未知类型样式的通用兜底。

### 8.6 框架样式 Frame Styles

框架样式是语义层概念，编译到 InDesign 时落在对象样式、text frame preferences 或 fitting options 上。

映射：

| CSS | InDesign |
| --- | -------- |
| `padding` on text frame | inset spacing |
| `display:flex; align-items:center` on text frame | vertical justification approximation |
| `column-count` | text column count |
| `column-gap` | text column gutter |
| `object-fit: cover` | fill proportionally / crop |
| `object-fit: contain` | fit proportionally |
| `object-position` | content alignment |

### 8.7 表格和单元格样式

HTML table 应优先映射为 InDesign table。

映射目标：

- table style
- header cell style
- body cell style
- row / column stroke
- cell fill
- cell inset
- cell text paragraph style

复杂 CSS table 无法 native 映射时，可退化为 grouped frames 或 raster fallback。

## 9. 元素映射

### 9.1 文本

文本元素生成 InDesign `TextFrame`。

处理规则：

- 使用浏览器 box 决定 text frame 几何位置。
- 使用段落样式和字符样式表达格式。
- 保留换行和段落结构。
- 支持 `::before` / `::after` 和 list marker 的文本内容。
- 构建后必须检查 overset text。

文本 1:1 风险：

- 浏览器和 InDesign 字体引擎不同。
- 同名字体可能不同。
- line-height、tracking、CJK 标点处理可能不同。

因此文本必须在执行后进入验证报告。

### 9.2 置入资源和图形框

图片、图纸 PDF、PSD、AI、SVG 都生成 `GraphicFrameModel + PlacedGraphicModel`，再由执行器创建 InDesign 图形框并置入资源。

核心规则：

- 浏览器 box 映射到 frame bounds。
- `object-fit` / `data-id-fit` 映射到 placed content fitting。
- `object-position` 映射到 content alignment。
- 资源必须解析为本地可置入路径。
- 默认保留 link，不嵌入资产。
- 缺失资源必须报错。

| 资产类型 | HTML 来源 | InDesign 目标 | 必须支持 | 可后置 |
| -------- | --------- | ------------- | -------- | ------ |
| JPG/PNG/TIFF/WEBP | `img` | linked image | 透明、裁切、cover/contain、link status | ICC profile |
| PDF 图纸 | `object` / `embed` / 显式 data 属性 | placed PDF | page number、crop box、scale、vector preservation | PDF layer visibility |
| AI | `img` / `object` + `data-id-asset-kind="ai"` | placed AI/PDF-compatible asset | artboard/page、scale、crop、vector preservation | AI layer visibility |
| PSD | `img` + `data-id-asset-kind="psd"` | placed PSD | transparency、scale、crop、link status | layer comp、layer visibility |
| Inline SVG | `path/circle/ellipse/rect/line/polyline/polygon` | native vector object / native group | viewBox 或 rendered viewport、fill、stroke、opacity、基础 path geometry | 更多 path 命令和 SVG 效果 |
| External SVG | `img` / `object` / 显式资源路径 | linked placed SVG | 原位路径、scale、crop、vector preservation | SVG layer visibility |
| Canvas | `canvas` | compatibility blocker | source element、stable error、static conversion guidance | 明确设计并实现后的可审计 fallback |

PDF 图纸必须作为一等资源处理。它不是“图片截图”，默认应作为 linked PDF 置入，并保留页码、crop box、矢量属性和 link。

InDesign 反向导出 PDF/AI 置入资源时，必须读取实际图形对象的置入页码、crop box、图层显隐和内容裁切几何。生成 HTML 预览图时，优先由 InDesign 导出当前图框的实际可见结果，因此预览必须反映该链接在 InDesign 中指定的页码、crop box、图层显隐、缩放和裁切。作者 HTML 必须写出 `data-id-pdf-page`，反向再导出 InDesign 时必须把该值恢复为 PDF place preference；历史 `data-id-page` 只作无效观察字段或迁移问题，不作为读取兜底。

PSD 和 AI 也应优先保留为 linked placed asset。只有在 InDesign 置入失败、浏览器效果无法表达或用户选择 `fidelity-first` 局部栅格化时，才生成 fallback。

### 9.3 背景和形状

带可见背景、边框或装饰效果的容器生成 shape/object frame。

处理规则：

- 纯背景色 -> rectangle + fill swatch。
- border -> stroke。
- border-radius -> corner radius。
- 单色透明度渐变 -> InDesign gradient feather。
- 多色渐变、复杂 shadow、filter 和 mask -> compatibility blocked；不得静默降级为普通填充。

### 9.4 SVG

外部 SVG 优先保留为 linked vector resource。简单内联 SVG 当前直接拆成 native vector：`circle/ellipse` -> Oval，`rect` -> Rectangle 或圆角 Path，`line` -> GraphicLine，`polyline/polygon/path` -> 原生 Path；多个基础图元形成 native group。缺少 `viewBox` 时使用浏览器实际 rendered viewport 作为用户坐标范围；百分比和带单位的 SVG 长度使用浏览器 DOM 已解析的用户坐标，不再自行猜算。

内联 SVG path 当前只接受 `M/L/C/Z`（含相对命令）。基础图元缺少有效尺寸/坐标，或出现 `use`、SVG text/image、transform、clip、mask、filter、paint server 和其他 path 命令时，返回 `HTML_INLINE_SVG_UNSUPPORTED`；作者应修正基础几何、拆成已支持图元，或改为外部 SVG 资源。隐藏的辅助/元数据元素不参与判断。严禁跳过不支持的可见元素后输出残缺图形，也不自动栅格化来掩盖损失。支持的内联 SVG 返回 `HTML_INLINE_SVG_NORMALIZED`。

### 9.5 矢量标注和分析图形

建筑汇报中的线、箭头、分区色块、图例、圈注、路径标注应尽量映射为 native vector objects，而不是直接 raster。

| HTML/CSS/SVG 来源 | InDesign 目标 | 关键字段 |
| ----------------- | ------------- | -------- |
| CSS border line | Line / Rectangle stroke | stroke swatch、weight、style |
| absolutely positioned line | Line | x1/y1/x2/y2、stroke、arrowhead |
| SVG `line` / `polyline` | Line / Path | points、stroke、dash、arrowhead |
| SVG `rect` / `circle` / `ellipse` | Rectangle / Oval | fill、stroke、opacity |
| SVG `polygon` / `path` | Polygon / Path | path points、fill rule、stroke |
| zoning overlay | Rectangle/Polygon | fill swatch、opacity、blend |
| callout / arrow | Line + text/group | arrowhead、label、group |

复杂 SVG 应作为外部 linked vector resource；不能可靠拆解的内联 SVG 必须在 compile 前阻断。

### 9.6 Canvas 和复杂视觉

`canvas`、CSS filter、复杂 mask、`clip-path`、多色渐变和仅由伪元素绘制的形状，当前没有经过验证的自动 fallback，必须由统一 compatibility audit 阻断。消息至少记录：

- stable code 和具体不支持事实。
- pageId、itemId 或 sourcePath。
- `suggestedFix`。
- `ruleRef`。

作者可把复杂视觉显式保存为外部 SVG/图片资源后重新 lint；CLI 不得在作者未选择 fallback 的情况下自动制造派生文件。

### 9.7 Transform、Layers 和层级

必须采集并处理：

- `z-index`
- DOM paint order
- `opacity`
- `transform`
- stacking context
- `data-id-layer`

InDesign instructions 应明确元素顺序、zIndex 和目标 layer。建议默认层：

| layer | 用途 |
| ----- | ---- |
| `background` | 底色、底图 |
| `drawing` | 图纸 PDF、AI、CAD 导出图 |
| `image` | 效果图、照片、渲染图 |
| `annotation` | 箭头、线、分区、图例、标注 |
| `text` | 标题、正文、图注、指标 |
| `overlay` | 需要置顶的强调元素 |

无法 native 表达的 transform 使用 fallback。

## 10. Build Instructions

Build instructions 是 InDesign executor 的唯一输入。它应包含页面、样式资源、资源文件和对象列表。

建议结构：

```json
{
  "metadata": {
    "source": "input.html",
    "mode": "editable-first",
    "protocolVersion": 1
  },
  "document": {
    "id": "architecture-report",
    "unitMode": "presentation",
    "coordinateUnit": "pt",
    "labels": [
      {
        "protocol": "html-indesign",
        "version": 1,
        "kind": "document",
        "id": "architecture-report",
        "source": "html-to-indesign"
      }
    ],
    "pages": [
      {
        "id": "page-1",
        "width": 528,
        "height": 297,
        "margins": { "top": 14, "right": 16, "bottom": 10, "left": 18 },
        "labels": [
          {
            "protocol": "html-indesign",
            "version": 1,
            "kind": "page",
            "id": "page-1",
            "source": "html-to-indesign"
          }
        ],
        "guides": [
          {
            "orientation": "vertical",
            "position": 60,
            "source": "grid",
            "labels": [
              {
                "protocol": "html-indesign",
                "version": 1,
                "kind": "guide",
                "id": "page-1-grid-x-01",
                "source": "html-to-indesign"
              }
            ]
          }
        ]
      }
    ]
  },
  "styles": {
    "swatches": {},
    "fonts": {},
    "compositeFonts": {},
    "paragraphStyles": {},
    "characterStyles": {},
    "objectStyles": {},
    "frameStyles": {},
    "tableStyles": {},
    "cellStyles": {}
  },
  "assets": [],
  "layers": [
    {
      "token": "text",
      "displayName": "文字",
      "labels": [
        {
          "protocol": "html-indesign",
          "version": 1,
          "kind": "layer",
          "id": "layer-text",
          "source": "html-to-indesign"
        }
      ]
    }
  ],
  "pages": [
    {
      "id": "page-1",
      "items": []
    }
  ],
  "warnings": []
}
```

对象项示例：

```json
{
  "id": "title-1",
  "type": "TEXT",
  "bounds": { "x": 15, "y": 20, "width": 200, "height": 30 },
  "paragraphStyle": { "token": "page-title", "displayName": "页面标题" },
  "runs": [
    { "text": "标题", "characterStyle": null }
  ],
  "labels": [
    {
      "protocol": "html-indesign",
      "version": 1,
      "kind": "item",
      "id": "title-1",
      "source": "html-to-indesign",
      "role": "text",
      "semantic": "page-title"
    }
  ],
  "zIndex": 10
}
```

图形置入项示例：

```json
{
  "id": "site-plan",
  "type": "GRAPHIC",
  "role": "graphic",
  "bounds": { "x": 15, "y": 35, "width": 240, "height": 180 },
  "objectStyle": { "token": "drawing-frame", "displayName": "图纸图框" },
  "frameStyle": { "token": "pdf-contain", "displayName": "PDF 等比置入" },
  "placed": {
    "assetId": "asset-site-plan-pdf",
    "fit": "contain",
    "position": "center",
    "pageNumber": 3,
    "crop": "trim",
    "preserveVector": true
  },
  "layer": "drawing",
  "labels": [
    {
      "protocol": "html-indesign",
      "version": 1,
      "kind": "item",
      "id": "site-plan",
      "source": "html-to-indesign",
      "role": "graphic",
      "semantic": "drawing-frame"
    }
  ],
  "zIndex": 20
}
```

前向导出的 instructions 必须承载完整标签，或承载足以由 executor 确定性生成完整 `html_indesign` 标签的稳定字段。文档、页面、母版页、样式、图层、参考线和页面对象都必须能写出协议标签；紧凑 `pageItem.label` 不能替代 JSON 脚本标签。

## 11. InDesign 执行器要求

执行器职责：

- 创建或复用文档。
- 创建页面并设置物理尺寸。
- 应用页面边距和原生参考线。
- 创建或复用 layers。
- 创建 swatches。
- 创建 fonts / composite font references。
- 创建 paragraph / character / object / table / cell styles。
- 按页面创建对象。
- 应用样式资源。
- place 图片、PDF、PSD、AI、SVG 和 fallback 资源。
- 设置 PDF 页码、crop box、AI artboard、PSD layer comp 等置入选项。
- 设置对象层级。
- 检查 overset text。
- 写入结构化执行报告。

执行器不负责：

- HTML 解析。
- CSS cascade。
- 浏览器 layout。
- 语义推理。
- 模板选择。

## 12. 反向转换

反向转换是长期主线，不再只是预留接口。

目标：

```text
InDesign Document
-> InDesign Reverse Snapshot
-> Semantic Model
-> Paged HTML/CSS
```

反向转换规范见 `REVERSE_EXPORT.md`。

反向转换必须保留：

- InDesign 页面尺寸。
- 页面标签、母版引用、页面结构模板信息。
- page items 的 geometry。
- applied styles。
- style definitions。
- swatches。
- layers。
- guides。
- placed assets。
- graphic frame 与 placed content transform。
- text runs 和字符样式范围。
- object fitting。
- z-order。
- `html_indesign` 标签。

正向生成的 InDesign 必须写入完整 JSON 脚本标签：

```js
target.insertLabel("html_indesign", JSON.stringify({
  protocol: "html-indesign",
  version: 1,
  kind: "item",
  id: "title-1",
  role: "text",
  semantic: "page-title"
}));
```

紧凑 `pageItem.label` 只能作为人类面板和旧调试兜底，不能替代 `html_indesign` JSON 标签。

标签写入失败不得静默吞掉。文档、页面、母版、核心页面对象、样式 token 和图层 token 的标签写入失败是 error；旧兼容标签或非核心诊断标签写入失败至少写入 warning 和执行报告。

反向导出有四种模式：

| 模式 | 用途 |
| ---- | ---- |
| `structured` | 读取本项目生成或人工按协议打标签的 InDesign |
| `inferred` | 读取弱标签 InDesign 或旧 blueprint，并输出带置信度与证据的推断 HTML |
| `observation` | 导出未标注 InDesign 为低语义观察 HTML，供 Agent 补标签 |

## 13. API 设计

库应暴露纯 Node API，CLI 只是薄封装。

建议 API：

```js
const {
  renderSnapshot,
  validateAuthoringRules,
  snapshotToSemanticModel,
  compileStyles,
  compileInstructions,
  exportInDesignToHtml
} = require('html-indesign');

const snapshot = await renderSnapshot({
  htmlPath: 'deck.html',
  pageSelector: '[data-page], .page',
  mode: 'editable-first'
});

const authoring = validateAuthoringRules(snapshot, {
  strict: false
});

const instructions = compileInstructions(snapshot, {
  assetRoot: 'assets',
  styleNaming: 'class-first'
});

const reverse = await exportInDesignToHtml({
  mode: 'structured',
  outDir: 'test/workspace/reverse-export'
});
```

CLI：

```bash
html-indesign snapshot deck.html --out test/workspace/snapshot.json
html-indesign lint-authoring deck.html --strict
html-indesign model deck.html --out test/workspace/model.json
html-indesign compile deck.html --out test/workspace/instructions.json
html-indesign build test/workspace/instructions.json
html-indesign reverse --mode structured --out test/workspace/reverse-export
html-indesign reverse --mode inferred --blueprint test/artifacts/blueprint.json --out test/workspace/reverse-blueprint
html-indesign reverse --mode observation --out test/workspace/reverse-observed
```

## 14. 验证和报告

每次转换应输出结构化报告。

报告内容：

- 页面数量。
- 页面尺寸。
- 采集元素数量。
- 生成 native 对象数量。
- fallback 数量。
- linked assets 数量和缺失数量。
- unsupported CSS 列表。
- 缺失字体。
- 缺失图片。
- PDF/AI/PSD/SVG 置入失败。
- raster fallback 资源路径。
- overset text。
- 页面溢出元素。
- 导出验证结果。

错误等级：

| 等级 | 含义 |
| ---- | ---- |
| `error` | 无法继续或输出不可用 |
| `warning` | 可继续，但有视觉或可编辑性风险 |
| `info` | 转换说明 |

## 15. 测试策略

必须建立三类测试：

### 15.1 Node 单元测试

覆盖：

- 页面识别。
- 作者侧边距、网格和语义 token 校验。
- mm/px 坐标换算。
- CSS token 到 swatch。
- CSS class 到 paragraph/object style。
- asset kind detection。
- graphic frame 与 placed content 分离。
- text run 到 character style。
- element filtering。
- fallback decision。
- retired model path lifecycle、`migration.from` 与 retired registry 的分工。
- reverse export、plugin reverse export 和 E2E 对同一作者包审核门禁的共享调用。
- 架构 baseline ratchet，确保新增 exemption 或同义 helper 重复不会静默通过。

### 15.2 浏览器快照测试

使用固定 HTML 样例和 Playwright/Chromium，验证：

- 页面 box 尺寸。
- 元素 rect。
- z-index。
- pseudo elements。
- image object-fit。
- PDF/object/embed 元素 box。
- table layout。

### 15.3 真实 InDesign 端到端测试

少量高价值样例通过 `indesign-cli` 执行：

- 纯文本页。
- 图文混排页。
- 表格页。
- 图纸 PDF 置入页。
- PSD 透明图置入页。
- AI/SVG 矢量置入页。
- SVG / canvas fallback 页。
- 中英混排和复合字体页。

执行后验证：

- 无 overset text。
- 页面数量正确。
- 页面尺寸正确。
- 样式资源存在。
- linked assets 存在且状态正常。
- 导出 PDF/IDML 可验证。

## 16. 与现有代码的关系

当前实现已按多格式边界落位：

| 当前文件 | 当前角色 |
| -------- | ------ |
| `src/adapters/html/` | HTML Adapter：浏览器快照、样式读取、资源发现、HTML snapshot -> semantic model |
| `src/style-synthesis/` | Style Synthesis：HTML snapshot 样式事实 -> semantic model styles |
| `src/writers/indesign/` | InDesign Writer：semantic model -> instructions、instructions 校验 |
| `src/adapters/indesign/` | InDesign Adapter：reverse snapshot -> semantic model、标签白名单、历史 blueprint 迁移 |
| `src/semantic-reconstruction/` | Semantic Reconstruction：observed model -> reconstructed author model、证据、置信度和 unresolved 报告 |
| `src/writers/html/` | HTML Writer：reverse author package、visual HTML、source/visual audit |
| `_indesign_scripts/build_from_instructions.jsx` | 保留为 InDesign executor，减少业务逻辑 |
| `_indesign_scripts/extract_blueprint.jsx` | 历史 blueprint 观察抽取；其输出只是迁移输入，必须通过 `src/adapters/indesign/normalizer/blueprint-migration.js` 归一化为 semantic model |
| `test/artifacts/*.json` | 继续作为真实 InDesign 样式和模板样本 |
| `test/reference/` | 继续作为旧模板和反向生成参考样本 |

旧根层 blueprint 模板脚本和 `historicalTemplate` 公共出口已经退役。旧 blueprint 只能作为迁移输入进入 `src/adapters/indesign/normalizer/blueprint-migration.js`，再通过统一语义模型和 writer 输出；不得恢复旧模板 HTML 生成、旧槽位 validator、旧 builder 或公共 wrapper。新的浏览器驱动转换代码放在 `src/adapters/html/*`，HTML snapshot 到 InDesign instructions 的高层编排放在 `src/indesign-pipeline/*`，样式合成放在 `src/style-synthesis/*`，InDesign 写出代码放在 `src/writers/indesign/*`，反向导出归一化放在 `src/adapters/indesign/*`，HTML 写出和审核放在 `src/writers/html/*`。

Blueprint 观察清单：`_indesign_scripts/extract_blueprint.jsx` 保留为历史 InDesign 模板的观察/迁移抽取脚本，不属于当前 authoring、HTML-to-InDesign build 或结构化输出路径。其 `blueprint.json` 输出不得直接进入作者包或构建 instructions；只能作为 historical blueprint input，经 `blueprintMigrationToSemanticModel` 与反向流水线转换、复核和报告后，才可进入当前结构化 HTML 或后续 InDesign 输出。

当前模块布局：

```text
src/
  semantic-model/
    index.js
    layout.js
    validator.js
  semantic-reconstruction/
    index.js
    reconstruct.js
  indesign-pipeline/
    index.js
  style-synthesis/
    index.js
    box-model.js
    effect-style-mapping.js
    style-identities.js
    text-style-mapping.js
  adapters/
    html/
      reader/browser-snapshot.js
      reader/style-reader.js
      normalizer/snapshot-to-model.js
    indesign/
      reader/snapshot-reader.js
      normalizer/snapshot-to-model.js
      normalizer/blueprint-migration.js
    pptx/
      contracts.js
      capabilities.js
  writers/
    indesign/
      instruction-writer.js
      instructions-validator.js
    html/
      visual-html-writer.js
      author-package-writer.js
      audit/
        source-roundtrip-diff.js
        visual-geometry-audit.js
  protocol/
    index.js
    fields/
    validators/
    scanners/
  shared/
    style-utils.js
    labels.js
    nas-paths.js
    report.js
    geometry.js
    assets.js
```

`src/indesign-pipeline/index.js` 是 HTML snapshot 到 InDesign instructions 的高层编排入口，可以串接 HTML adapter、统一语义模型、`src/style-synthesis/` 和 InDesign writer。`src/writers/indesign/` 只负责把 Semantic Model 派生为 InDesign instructions 并校验 instructions，不得反向读取 HTML adapter。新增双向能力必须围绕 Semantic Model、Semantic Reconstruction、协议字段注册表和标签协议实现，不得重新引入旧目录 facade 或绕过 adapter/writer 边界。

## 17. 非目标

当前明确不做：

- 任意长网页自动分页。
- 自动模板选择。
- 从普通未标注 InDesign 自动推理完美语义。
- 把页面结构模板自动推理成 InDesign 母版。
- 完整浏览器 CSS 到 InDesign 的无损 native 映射承诺。
- 完整交互网页转换。
- JavaScript 动态应用状态转换，除非页面在快照前已经稳定渲染。
- CAD/DWG 原生解析。CAD 图纸应先由外部流程导出为 PDF/AI/SVG/图片。
- Photoshop/Illustrator 内部图层的完整编辑重建。当前以 linked placement 为主。

当前可以做：

- 分页 HTML 一页对一页转换。
- Chromium 页内布局测量。
- 样式资源映射。
- 元素 geometry 映射。
- 图片、PDF、PSD、AI、SVG linked placement。
- native 优先转换。
- fidelity fallback。
- 结构化验证报告。

## 18. 成功标准

一次完整转换应满足：

- HTML 页面数量等于 InDesign 页面数量。
- 每页物理尺寸一致。
- 可映射元素的位置和尺寸按页面坐标稳定落到 InDesign。
- CSS 颜色归并为 swatches。
- 文本块优先使用 paragraph styles。
- 局部文字优先使用 character styles。
- 可见框架优先使用 object/frame styles。
- 图片、PDF、PSD、AI、SVG 作为 linked placed assets 置入，除非明确 fallback。
- 图形框和置入内容的 fitting/crop/scale/offset 语义分离且可追踪。
- 图纸 PDF 支持页码和 crop box。
- 建筑分析标注优先使用 native vector objects。
- 不支持或 fallback 的内容有明确报告。
- 输出 InDesign 文档可导出并验证。
