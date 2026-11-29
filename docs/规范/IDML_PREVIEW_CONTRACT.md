# IDML → 固定版式预览 HTML 契约（issue #42）

本规范定义 `@sa/html-indesign` 的**无 InDesign、无浏览器、零外部依赖** `.idml` 转固定版式视觉预览 HTML 链路，面向服务端按需预览（如 SA-AIAPP 素材库在 Linux Docker 内由 Python `subprocess` 调用）。

## 1. 架构定位与运行边界

```text
.idml (OCF ZIP)
  -> src/adapters/idml/              （纯 Node 零依赖，产出与 JSX 同形 reverse-snapshot + sidecar meta）
  -> src/reverse-pipeline/idml-preview.js （母版继承链叠加、OverrideList 排除、编组展平、串接去重、z 序重排）
  -> reverseSnapshotToSemanticModel({ mode: 'observation' })
  -> src/writers/html/idml-preview-writer.js
  -> manifest.json + styles.css + pages/<pageNo>.html
```

硬边界：

- **不依赖 Adobe InDesign、不依赖 `indesign-cli`、不依赖 Edge/Chromium/Playwright**；运行时加载第三方 `node_modules` 数量为 **0**（只使用 Node.js `>=20.18.1` 内置模块）。
- **不访问外链文件，不发起任何网络请求**；`LinkResourceURI` 按 IDML 原文保留在 `manifest.json` 和占位节点属性中。
- **支持 `storytold/indd-utils` 与 Adobe InDesign 导出的 OCF IDML**；单部件 XML 损坏（`xmlErrors > 0`）局部降级为结构化警告，不影响健康页面的解析与产出。

## 2. CLI 调用与退出码

### 2.1 调用方式

```bash
# 通过 npm bin（推荐）
html-indesign idml-to-html --input <file.idml> --out <dir>

# 直接调用脚本（无 npm / 无 node_modules 的精简容器环境）
node scripts/cli.js idml-to-html --input <file.idml> --out <dir>
node scripts/idml-to-html.js --input <file.idml> --out <dir>
```

参数：

- `-i, --input <file.idml>`（必填）：输入 `.idml` 文件路径（支持 `--input=<path>`）。
- `-o, --out <dir>`（必填）：输出目录，不存在时自动创建；重复写入前会清理目录内旧的 `pages/<数字>.html`。
- `-h, --help`：输出帮助信息并退出 `0`。
- `-v, --version`：输出转换器版本号并退出 `0`。

### 2.2 退出码语义

| 退出码 | `status` | 含义 | 落盘产物 |
| ------ | -------- | ---- | -------- |
| `0` | `"ok"` | 完全成功，无任何警告 | 完整落盘 |
| `2` | `"partial"` | 部分成功，存在结构化警告（如缺失/未映射字体、不支持特效、损坏 XML 部件等） | 健康页面与清单完整落盘，调用方可展示预览并提示警告 |
| `1` | `"error"` | 彻底失败（输入缺失、非 ZIP、`designmap.xml` 损坏、无有效页面、安全门禁拦截等） | 不产出不完整预览 |

### 2.3 stdout JSON Envelope

CLI 在所有运行路径（成功、部分成功、失败）均向 `stdout` 输出**单条可解析 JSON**，供 Python `subprocess.run(..., capture_output=True, text=True)` 直接 `json.loads()`：

成功 / 部分成功（退出码 `0` 或 `2`）：

```json
{
  "ok": true,
  "status": "partial",
  "exitCode": 2,
  "converterVersion": "0.2.17",
  "inputSha256": "<64-hex>",
  "outDir": "/tmp/preview-out",
  "durationMs": 420,
  "peakRssMb": 115.9,
  "files": {
    "manifest": "/tmp/preview-out/manifest.json",
    "styles": "/tmp/preview-out/styles.css",
    "pagesDir": "/tmp/preview-out/pages",
    "pages": ["/tmp/preview-out/pages/1.html"]
  },
  "counts": {
    "pages": 90,
    "spreads": 90,
    "assetSlots": 254,
    "fonts": 7,
    "warnings": 20
  },
  "warnings": [
    {
      "code": "IDML_FONT_UNMAPPED",
      "count": 6,
      "pages": [1, 2, 3],
      "sampleMessage": "Font \"...\" is not in FONT_POLICY mapping; emitted original name with fallback stack."
    }
  ]
}
```

失败（退出码 `1`）：

```json
{
  "ok": false,
  "status": "error",
  "exitCode": 1,
  "converterVersion": "0.2.17",
  "durationMs": 4,
  "error": {
    "code": "ZIP_NOT_FOUND",
    "message": "Not a ZIP archive (end of central directory missing)"
  }
}
```

> 运行时易变字段（`durationMs`、`peakRssMb`、宿主机绝对路径 `outDir`/`files`）只出现在 CLI `stdout`，**严禁写入落盘 `manifest.json`**，以保障落盘产物逐字节确定性。

## 3. 输出目录结构

```text
<outDir>/
  manifest.json      # 确定性元数据、跨页、页面、图框槽位、字体与警告清单
  styles.css         # 共享基础版式样式与文档样式表（所有页面共用）
  pages/
    1.html           # 1-based 顺序页码对应的固定版式 HTML 片段（<section class="page">...</section>）
    2.html
    ...
```

前端集成建议：

- `pages/<pageNo>.html` 是不含 `<html>/<head>/<body>` 的 `<section class="page">` 片段，方便按页懒加载或分页拼装。
- 渲染时建议在独立 `iframe`（`sandbox=""` 或最小权限）或 Shadow DOM 中加载 `styles.css` 与目标页片段，并用 `transform: scale(...)` 等比缩放 `.page`（其固有宽高为 `pageSize.width` × `pageSize.height` `px`，1pt = 1px）。

## 4. `manifest.json` 契约

| 字段 | 类型 | 说明 |
| ---- | ---- | ---- |
| `schemaVersion` | `number` | 当前为 `1` |
| `converterVersion` | `string` | 转换器版本（取自 `package.json` `version`），供服务端作缓存键 |
| `inputSha256` | `string` | 输入 `.idml` 原始字节流的 SHA-256（小写 64 位十六进制），供服务端作缓存键 |
| `status` | `"ok" \| "partial"` | 无警告为 `"ok"`，存在任一警告为 `"partial"` |
| `pageSize` | `object` | `{ width, height, unit: "pt", uniform: boolean }`，取首页尺寸并标记全书页面是否等大 |
| `counts` | `object` | `{ pages, spreads, assetSlots, fonts, warnings }`（`warnings` 为各警告 `count` 总和） |
| `spreads[]` | `array` | 跨页清单：`{ index, id, pageNos: number[] }`；对页文档同一跨页含多个 `pageNo` |
| `pages[]` | `array` | 每页元数据：`{ pageNo, pageLabel, spreadIndex, width, height, masterName, file, itemCount, assetSlotCount }` |
| `assetSlots[]` | `array` | 全书所有可替换图框占位清单（详见 §5） |
| `fonts[]` | `array` | 实际渲染页面使用到的字体清单（详见 §7） |
| `warnings[]` | `array` | 按 `code` 聚合且确定性排序的警告列表：`{ code, count, pages: number[], sampleMessage }` |

## 5. 可替换图框占位与分辨率无关裁切

图框（含置入图片、PDF、EPS、AI、SVG 等）一律输出为带 `id-asset-slot` 的 `<figure>`，内部 `<img>` 的 `src` 固定为空字符串 `""`，绝不内联或引用外部文件：

```html
<figure class="id-object id-asset-slot"
        data-id-role="graphic"
        data-item-id="10115"
        data-asset-slot="p3-s1"
        data-link-uri="file://host/share/render.jpg"
        data-file-name="render.jpg"
        data-page-no="3"
        data-graphic-type="Image"
        style="left:378.4252px;top:430.9162px;width:540px;height:385.4617px;z-index:2">
  <img class="id-asset-slot-img"
       src=""
       alt="render.jpg"
       style="position:absolute;left:0%;top:-2.7339%;width:100%;height:102.7339%;max-width:none;max-height:none;object-fit:fill">
</figure>
```

对应的 `manifest.json` `assetSlots[]` 条目：

| 字段 | 说明 |
| ---- | ---- |
| `slotId` | 确定性槽位标识，格式 `p<pageNo>-s<页内序号>`（与 `data-asset-slot` 对应） |
| `itemId` | IDML 原始对象十进制 ID |
| `source` / `masterName` | `"page"` 或 `"master"`；母版来源时带母版显示名 |
| `pageNo` / `pageLabel` | 1-based 顺序页码与文档显示页码 |
| `linkResourceUri` | IDML `<Link LinkResourceURI="..."/>` **原文**（不校验存在性、不改写路径；内嵌图为空字符串） |
| `fileName` | 解码后的文件名（从 URI 提取） |
| `graphicType` / `imageTypeName` | 图形类型（`Image`/`PDF`/`EPS`/`SVG` 等）与格式名（`JPEG`/`PNG`/`Adobe PDF` 等） |
| `pdfPageNumber` | 置入 PDF/AI 时的页码（1-based），非 PDF 为 `null` |
| `storedState` | IDML 记录的链接状态（如 `Normal`/`Embedded`） |
| `frame` | 图框在页面坐标系下的外框 `{ x, y, width, height }`（pt） |
| `cropped` | 内容是否超出或偏离图框 |
| `placementPct` | **相对图框尺寸的百分比**（已直接写入 `<img style>`）：`leftPct = (content.x - frame.x) / frame.width * 100`，`topPct = (content.y - frame.y) / frame.height * 100`，`widthPct = content.width / frame.width * 100`，`heightPct = content.height / frame.height * 100` |
| `crop` | **相对图片自身尺寸的可见裁切区百分比**：`leftPct = (frame.x - content.x) / content.width * 100`，`topPct = (frame.y - content.y) / content.height * 100`，`widthPct = frame.width / content.width * 100`，`heightPct = frame.height / content.height * 100` |

业务层只需通过 `data-asset-slot` 或 `data-link-uri` 将 `<img class="id-asset-slot-img">` 的 `src` 替换为任意分辨率的同宽高比 WebP 缩略图（如 480px 或 1200px），由于 `placementPct` 与原图实际像素无关且父 `<figure>` 设置了 `overflow: hidden`，裁切与缩放位置始终准确。

## 6. 页面身份、跨页、母版与编组

- **页面身份**：每页同时携带 1-based 顺序页码 `data-page-no`（与 worker `page_no` 及文件名 `pages/<pageNo>.html` 一致）和显示页码 `data-page-label`（与 worker `page_label` 一致，如罗马数字或章节前缀）。
- **跨页归属**：保留每页 `data-spread-index` 与 `manifest.spreads[]`，前端可按需选择单页或双页对开展示。
- **母版叠加**：按母版继承链（最外层祖先 → 直接母版）叠加至页面：
  - 母版元素标记 `class="... id-master-item"`、`data-source="master"`、`data-master-name="<母版名>"`。
  - 自动解析页面 `OverrideList`（成对 `[masterSelf, pageSelf | "n"]`），已在页面覆盖或隐藏的母版元素不重复渲染。
  - 自动过滤完全落在母版粘贴板外（与页面矩形无交集）的备注或参考对象。
  - 同图层内母版元素严格排在页面对象下方；跨图层按文档图层从底到顶排序。
- **编组展平**：预览前递归展平所有 `<Group>`（含混合图文编组）为精确 z 序的叶子对象，不丢失组内文字/表格，也不重复计数图框槽位。

## 7. 字体策略与色彩换算

- **字体映射**：参照 `docs/规范/FONT_POLICY.md` 将常见中英文字体及复合字体映射为浏览器安全字体栈，**不嵌入任何字体文件**。
- **字体清单与状态**：`manifest.fonts[]` 记录每个实际使用的字体及其 `status`：
  - `"mapped"`：在 `Fonts.xml` 声明（或为复合字体）且命中策略表；
  - `"unmapped"`：在 `Fonts.xml` 声明但未命中策略表，保留原字体名 + 中英文兜底栈，并发出 `IDML_FONT_UNMAPPED` 警告；
  - `"missing_in_idml"`：文本引用但 `Fonts.xml` 未声明，发出 `IDML_FONT_MISSING` 警告。
- **色彩换算**：RGB 直接换算；CMYK 依据 `designmap.xml` 的 `CMYKProfile` 选择内置 9×9×9×9 4D 采样表（`Japan Color 2001 Coated` / `U.S. Web Coated (SWOP) v2`）做四线性插值近似 Adobe ACE 色彩管理，无需 ICC 外部库。

## 8. 安全与确定性保证

- **安全门禁（`assertSafePreviewOutput`）**：落盘前逐一扫描 `styles.css` 与全部 `pages/*.html`：
  - 文本与属性值全量 HTML 转义；字体名剥离 `;{}<>` 与 `url(`/`expression(` 防止 CSS 注入。
  - 禁止 `<script>`、`<iframe>`、`<object>`、`<embed>`、`<link>`、`<meta>`、`<base>`、`<form>`、`<foreignObject>`。
  - 禁止任意标签上的 `on*` 事件属性。
  - 禁止 CSS `@import`、`expression(`、外部 `url(http(s):|file:|//...)` 及 HTML 属性中的 `javascript:`/`vbscript:`/`data:text/html` 或外部加载 URL（`data-link-uri` 仅作为非可执行数据属性保存原样链接）。
  - 门禁命中立即抛 `IDML_PREVIEW_UNSAFE_OUTPUT`（退出码 `1`），绝不落盘不安全内容。
- **逐字节确定性**：同一份 `.idml` 在同一 `converterVersion` 下重复运行，`manifest.json`、`styles.css` 和所有 `pages/<pageNo>.html` 逐字节完全一致（SHA-256 相同），不依赖时间戳、绝对路径或运行顺序。

## 9. 警告码与错误码参考

### 9.1 警告码（触发 `status: "partial"` / 退出码 `2`）

| 警告码 | 含义 | 降级策略 |
| ------ | ---- | -------- |
| `IDML_PART_XML_INVALID` | 单个 Spread/Story/资源 XML 损坏或解压异常 | 跳过损坏部件，其余健康页面照常输出 |
| `IDML_PART_MISSING` | `designmap.xml` 引用的部件在 ZIP 中缺失 | 跳过缺失部件并记录 |
| `IDML_FONT_UNMAPPED` | 字体未收录于 `FONT_POLICY` 映射表 | 保留原字体名并追加安全兜底字体栈 |
| `IDML_FONT_MISSING` | 文本引用了 `Fonts.xml` 未声明的字体 | 追加安全兜底字体栈 |
| `IDML_EFFECT_UNSUPPORTED` | 投影、内外发光、斜面浮雕、基本/定向羽化等不支持特效 | 近似渲染主图形，省略该特效 |
| `IDML_GROUP_COMPOSITING_APPROXIMATED` | 多子项编组设置了组级透明度或混合模式 | 将组级 `opacity`/`blendMode` 递归下推到各子项近似呈现，并显式记录警告 |
| `IDML_TABLE_MIXED_TEXT_APPROXIMATED` | 同一文本框内混排正文与表格 | 按故事先后顺序同时输出表前正文、表格与表后正文，并显式记录近似警告 |
| `IDML_MULTIPLE_TABLES_IN_STORY_OMITTED` | 同一 Story 内包含 2 个及以上表格 | 渲染首个表格并显式报告后续表格被省略的数量与页码 |
| `IDML_ROTATED_TEXT_APPROXIMATED` | 文本框携带旋转/斜切/翻转 `ItemTransform` | 按轴对齐外框输出可读文本并显式报告旋转角度降级 |
| `IDML_MULTI_PARAGRAPH_STYLE_APPROXIMATED` | 同一文本框包含多个不同对齐/缩进/段间距的段落 | 字符级样式逐段保留，段落级盒模型沿用首段并显式报告近似警告 |
| `IDML_TEXT_WRAP_UNSUPPORTED` | 文本绕排（`TextWrapPreference`） | 固定定位输出，不重排绕排文字 |
| `IDML_TEXT_ON_PATH_UNSUPPORTED` | 路径文字（`TextPath`） | 保留路径外框并记警告 |
| `IDML_THREADED_TEXT_APPROXIMATED` | 串接文本框（无排版引擎无法精确重折行分框） | 首页/首框保留故事文本，续框保留框体样式并清空重复文本 |
| `IDML_ANCHORED_OBJECT_UNSUPPORTED` | 锚定内联对象 | 记警告，主体文字照常输出 |
| `IDML_TEXT_VARIABLE_UNSUPPORTED` | 无 `ResultText` 缓存值的文本变量实例 | 有 `ResultText` 时直接展示缓存文本，缺失时记警告并省略不可见控制符 |
| `IDML_FOOTNOTE_UNSUPPORTED` | 脚注 | 记警告 |

### 9.2 致命错误码（触发 `status: "error"` / 退出码 `1`）

| 错误码 | 含义 |
| ------ | ---- |
| `INVALID_ARGUMENTS` / `UNKNOWN_COMMAND` | 缺少 `--input`/`--out` 或未知参数/子命令 |
| `IDML_INPUT_NOT_FOUND` | 输入文件不存在 |
| `ZIP_NOT_FOUND` / `ZIP_CENTRAL_DIRECTORY_INVALID` / `ZIP_LOCAL_HEADER_INVALID` | 输入不是有效 ZIP 压缩包 |
| `IDML_DESIGNMAP_INVALID` | 缺少或无法解析 `designmap.xml` |
| `IDML_NO_PAGES` | 文档没有可渲染的有效页面 |
| `IDML_PREVIEW_UNSAFE_OUTPUT` | 安全门禁拦截了不安全 HTML/CSS 输出 |

## 10. Linux Docker 部署说明

在 `python:3.12-slim` + Node.js `>=20.18.1` 镜像中集成时：

- 本转换链路**零 `node_modules` 依赖**，无需安装 Playwright、Chromium 或系统字体；
- 若通过 npm 安装 `@sa/html-indesign`，建议设置 `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` 或使用 `--omit=all` / 直接解压发布包运行 `node scripts/cli.js idml-to-html`；
- 常见 16–123 页建筑画册 IDML（0.2–3.7 MB）实测耗时 **68–660 ms**、峰值内存 **68–145 MB RSS**；极端含 200MB+ 未压缩内嵌位图的大文件耗时约 **3.4 s**、峰值内存约 **1.4 GB RSS**（建议服务端按需加内存上限与超时保护）。
