# @ebook-reader/m0a — M0a 可行性原型

M0a 可行性验证门（V1 编码闭环 / V2–V5 浏览器能力探针 / V6 运行时能力 / V7 状态模型）的最小可运行原型。
不冻结公开接口；本目录只用于证伪关键假设并产出可复核证据。

- 运行环境：Node ≥ 26（本机验证 v26.15.1）、TypeScript 5.9.2、Playwright 1.59.1（chromium；webkit 二进制见“WebKit 说明”）。单元测试在 Node 22.14.0 / 24.1.0 下 7 项编码用例失败（`windows-1252` 映射与 `gbk` 四字节随 Node 的 TextDecoder 行为不同），见 `evidence/leader-reverify/unit-note.md`。
- 构建产物：`dist/`（ESM，入口 `dist/index.js`）。
- 只读参考：`../epubjs/`；独立验证资产：`verify/`（Tester 所有，Coder 不修改）。

## 构建与验证命令

```sh
pnpm --dir . build            # tsc -p tsconfig.build.json → dist/
pnpm --dir . typecheck        # tsc -p tsconfig.type-tests.json --noEmit
node --test tests/*.test.mjs  # 单元测试（131 项）
node scripts/collect-node-probe.mjs --out evidence/node-probe.json                  # V6 Node 侧 TextDecoder probe
node scripts/run-browser-checks.mjs --browser=chromium --suite=all --evidence=evidence  # V2–V7 浏览器套件
node scripts/run-browser-checks.mjs --browser=webkit   --suite=all --evidence=evidence  # 同上（真 WebKit）
node verify/run-independent.mjs --dist dist --out evidence/independent-run         # Tester 独立 V1/V7 验证（只读调用）
```

浏览器套件命令的退出码：0 = 请求的套件全部通过且无页面/控制台错误；1 = 任一断言失败、页面或非预期控制台错误；2 = playwright 缺失、浏览器未知或**浏览器无法启动**。
套件名：`all`（probe, v2, v3, v4, v5, v7）或单个 `probe`/`v2`/`v3`/`v4`/`v5`/`v7`（别名 `render`/`pagination`/`geometry`/`highlight`/`selection`/`v6`→probe）。

浏览器套件由 `browser/index.html` + `browser/harness.mjs` 驱动：`scripts/run-browser-checks.mjs` 用 `http.createServer` 在 `127.0.0.1` 随机端口提供本目录静态文件（结束即关闭），Playwright 打开 `/browser/index.html`，调用 `window.__m0a.runSuiteToSlot(name, { browser })`，结果写入 `evidence/coder-browser-<browser>/`。
`browser/checks.html` 为早期单页探针（保留作参考，不再由 `run-browser-checks.mjs` 驱动）。

## 公开导出面（`dist/index.js`）

独立验证只需依赖以下导出；名字与签名在 M0a 期间保持稳定。

### 入口与书籍层

| 导出 | 说明 |
|---|---|
| `openBook(source, options?)` | 打开一本书，返回 `Promise<OpenedBook>`（实现 `BookHandle` 并扩展 `documents`/`navigation`/`summary`/`section()`/`zipNames`/`zipNameWarnings`/`archivePaths`/`diagnostics`）；支持 `zip` + OPF 完整链路、编码闭环、TOC。 |
| `readerFactory` | 单例工厂：`readerFactory.openBook(source, options?)` 与 `readerFactory.open({ source, container, config? })`（浏览器端，返回 `Reader`）。 |

`BookSource` 支持：

- `{ type: 'arrayBuffer', data: ArrayBuffer }`（完整 EPUB/ZIP）
- `{ type: 'base64', data: string }`
- `{ type: 'opf', xml: string, baseUrl?: string }`（无归档，仅 OPF/文档解码）

其余 `url`/`directory`/`json` 在 M0a 中以 `UNSUPPORTED_FORMAT` 拒绝。

### `BookOpenOptions`（`openBook` 第二个参数 / `config.book`）

| 选项 | 类型 | 默认 | 语义 |
|---|---|---|---|
| `defaultEncoding` | `string` | `'utf-8'` | 无 override / BOM / 声明 / hint 时的最终回退编码；如 `'gbk'`（规范化 `gb18030`）。 |
| `encodingOverrides` | `Record<string, string>` | `{}` | 按归档路径覆盖探测结果（`source: 'override'`），优先级最高，高于 BOM/声明。 |
| `lenientDecoding` | `boolean` | `false` | 默认严格：非法字节抛 `DECODE_FAILED`；`true` 时以 U+FFFD 替换并记录 `replacementCount`/`warnings`。**并在声明 UTF-8 但字节实际为 GBK 时**：若 UTF-8 宽松解码产生 ≥ 4 个 U+FFFD 且 GB18030 宽松解码的替换数严格更少，则改用 GB18030 文本并在 `warnings` 记录一条 `lenient recovery: ...`（保留声明 label，`source` 不变）。仅在 lenient 模式生效。 |
| `zipNameFallback` | `'cp437' \| 'gbk'` | `'cp437'` | 无 bit11 / 无有效 `0x7075` 的 ZIP 文件名解码回退；`'gbk'` 为显式有损回退，每条命中追加 warning 到 `summary.encodings` 与 `zipNameWarnings`。 |
| `maxUncompressedBytes` | `number` | 实现默认上限 | 单条目解压大小上限，防止 zip bomb。 |

### 编码闭环（V1）

- 解码：`decodeText`, `decodeXmlLike`, `decodeHtml`, `decodeCss`, `DecodeFailedError`, `UnsupportedEncodingError`
- 探测：`detectBom`, `detectEncoding`, `looksLikeUtf16`, `sniffXmlDeclBytes`, `sniffMetaBytes`, `sniffCssCharsetBytes`
- 标签/表：`resolveLabel`, `cp437Decode`, `iso88591Decode`, `canonicalizeLabel`；类型 `ResolvedLabel`, `CustomCodec`
- 投递规范化：`normalizeDelivery`, `normalizeXmlDelivery`, `normalizeHtmlDelivery`, `stripCssCharset`, `parseTagAttributes`；类型 `TagAttribute`
- ZIP：`parseZip`, `MiniZip`, `ZipError`, `crc32`, `decodeZipName`, `decodeZipNameWithRecovery`, `parseExtraFields`, `ensureKnownZipFallback`；类型 `ZipNameFallback`, `ZipNameSource`, `ZipNameResult`, `ExtraField`
- 探测类型：`BomEncoding`, `BomInfo`, `Detection`, `DetectOptions`, `MetaSniff`

编码优先级：`override > BOM > 声明（XML decl / meta charset / meta http-equiv / CSS @charset）> 引用文档 hint > defaultEncoding > utf-8`。
严格模式 ISO-8859-1 按 1:1 映射（不混入 windows-1252）；`gbk` 规范化为 `gb18030`；UTF-32 BOM 不会被误按 UTF-16 解码。
CSS 无有效字节 0 `@charset` 时继承引用它的首个 spine 文档编码（记为 `hint`）。
`.html/.htm` 章节按 HTML 投递（`decodeHtml`，meta sniff）。

### `EncodingDiagnostic`（`summary.encodings[path]`）

```ts
interface EncodingDiagnostic {
  declared: string | null;   // 文件内声明的原始标签；无声明为 null
  codec: string;             // 实际使用的规范 codec（如 utf-8、gb18030、iso-8859-1）
  source: EncodingSource;    // override | bom | xml-decl | meta-charset | meta-http-equiv
                             // | css-charset | hint | default
  replacementCount: number;  // lenient 模式下产生的 U+FFFD 数量；严格模式恒为 0
  warnings: readonly string[]; // 冲突、回退、zip 名恢复、lenient GBK 恢复等可观察告警
  fallbackUsed: boolean;     // 请求的 label 非原生支持、经受控别名/表回退时为 true
}
```

### ZIP 文件名诊断

`openBook` 的实现对象额外暴露 `zipNames: ZipNameEntryDiagnostic[]`（`rawNameHex`、`decoded`、`source`、`codec`、`warnings`），用于验证 bit11 / `0x7075`（CRC 校验）/ CP437 / GBK 回退链路。
`zipNameFallback: 'cp437'`（默认）解码 GBK 旧名会得到乱码但不报错；Tester 用例 `zip-gbk-legacy` 在默认 cp437 下期望被拒绝（结果 `RESOURCE_MISSING` 类错误），传 `zipNameFallback: 'gbk'` 时成功并在 `summary.encodings`/`zipNameWarnings` 注入 warning，见 `evidence/independent-run/summary.txt`。

### V7 状态模型与事件

- `ReaderStateMachine`, `StateError`, `SelectionHandle`, `createDisposable`, `createEventBus`
- 只读事件总线 `ReadonlyEventBus`：`on/once/off/onAny/size`，**无 `emit`**
- `ReaderStateMachine`：`open()` 在首个 location displayed 后 resolve；`display()` 串行（新导航中止旧导航）；`dispose()` 幂等、可并发 `await`，取消在途操作并只发一次 `reader:disposed`
- 类型：`ReaderStatus`, `StateErrorCode`, `StateEventMap`, `ReaderDriver`, `DriverSession`, `DisplayedLocationLike`, `ReadonlyEventBus`

### 错误与共享类型

- `ReaderErrorImpl`, `readerError`, `toReaderError`；`ReaderErrorCode`：`OPEN_FAILED | INVALID_ARCHIVE | MISSING_OPF | INVALID_CFI | RESOURCE_MISSING | MISSING_SECTION | FONT_FAILED | REQUEST_TIMEOUT | STORAGE_FULL | UNSUPPORTED_FORMAT | UNSUPPORTED_ENCODING | DECODE_FAILED | ABORTED | DISPOSED | SELECTION_UNSUPPORTED`
- `makeRect`；类型 `EncodingDiagnostic`, `EncodingSource`, `DocKind`, `DecodeOptions`, `DecodeResult`, `CoordinateSpace`, `Rect`, `ViewTransform`, `ContentPoint`, `Disposable`
- 书籍层类型：`BookSource`, `BookOpenOptions`, `LocationIndex`, `BookEventMap`, `BookHandle`, `BookSummary`, `BookMetadata`, `SpineItem`, `ManifestItem`, `LayoutMode`, `Direction`, `NavItem`, `NavigationMap`, `SectionHandle`, `OpenedBook`, `SectionView`

### 渲染 / 布局 / 几何 / 高亮（V2–V5 原型构件）

- 文档投递：`prepareDocument`, `loadSandboxedIframe`, `rewriteCssUrls`, `rewriteXhtmlUrls`, `resolveArchivePath`, `normalizeArchivePath`, `mimeForPath`；类型 `PreparedDocument`, `ResourceSource`
- DOM 摘要：`digestDocument`, `sameDigest`, `contentRootOf`；类型 `DomDigest`
- CFI-lite：`cfiFromTextNode`, `resolveCfiLite`, `rangeFromCfiLite`
- 分页：`applyColumnsPagination`, `removePagination`, `measureColumns`, `goToColumnPage`, `currentColumnPage`, `columnAxisOf`, `columnPageForRect`, `applyScrolledMode`, `measureScrolled`, `scrollContentTo`, `parseViewportMeta`, `applyFixedScale`, `hasColumnsInjection`, `waitForStableLayout`, `nextFrame`, `delay`；类型 `ColumnsOptions`, `ColumnsMeasurement`, `PageBoundary`, `ColumnAxis`, `ScrolledMeasurement`, `BookViewport`, `FixedScaleResult`
- 双页跨页：`DEFAULT_MIN_SPREAD_WIDTH`（800）, `resolveTwoPageSpread`, `spreadCountOf`, `spreadPhysicalStart`, `spreadPagesOf`, `spreadForPhysicalPage`, `columnPageForRectAt`, `spreadTwoPage`/`spreadPages`（`ColumnsMeasurement` 可选字段）；类型 `SpreadLayoutMode`
- 选区几何：`transformForIframe`, `contentRectsFromRange`, `contentRectsFromSelection`, `toHostRects`, `boundingBox`, `anchorPointForRects`, `contentViewportRectInHost`, `clipRectToRect`, `findTextRange`, `hostPointToContentPoint`, `contentPointToHostPoint`, `caretRangeAtContentPoint`, `hitTestAnnotationRanges`, `computeViewTransform`, `contentClientToHost`, `hostClientToContentClient`, `transformRect`, `visualViewportVisibleRect`, `hostLayoutPointToVisual`, `visualPointToHostLayout`, `clampPointToRect`；类型 `AnnotationRangeEntry`, `IframeGeometryMetrics`, `HostViewport`
- 高亮：`supportsCssHighlights`, `setCssHighlight`, `removeCssHighlight`, `hasCssHighlight`, `clearCssHighlights`, `OverlayRenderer`, `hitTest`, `contentPoint`；类型 `OverlayEntry`
- 类型（Reader）：`Reader`, `ReaderFactory`, `OpenReaderInput`, `ReaderOptions`, `ReaderLayoutSettings`, `StyleOverrideLevel`, `ThemeDefinitionLike`, `ReaderRenditionOptions`, `RenderedLocation`, `ContentHandle`, `FlowMode`, `SpreadMode`, `ThemeController`, `ReaderThemeOptions`, `AnnotationController`, `AnnotationLike`, `AnnotationInputLike`, `AnnotationDraftInput`, `AnnotationEventMap`, `SelectionMenuController`, `SelectionActionLike`, `ReaderEventMap`

### `readerFactory.open({ source, container, config? })` 返回的 `Reader`

- 字段：`book`（`OpenedBook`）、`container`、`iframe`（sandbox 仅 `allow-same-origin`）、`events`（`ReadonlyEventBus<ReaderEventMap>`）、`themes`（`register/registerMany/select/update/override/removeOverride/setFontSize/setFontFamily/followSystem`）、`annotations`（`add/remove/get/list/setVisible/hitTest/renderer: 'css-highlight' | 'overlay'`）、`selection`、`lastLocation`、`effectiveLayout`（`'reflowable' | 'pre-paginated'`）、`declaredLayout`、`layoutBasis`（判定依据文本）、`viewportMeta`、`flow`（`'paginated' | 'scrolled'`）、`hasColumns`。
- 方法：`display(cfi | {page} | {index,href})`、`next()`/`prev()`（返回是否移动；到边界返回 `false` 且不越界）、`resize(w?, h?)`、`setFlow(flow)`、`setLayout(layout)`、`setSpread(spread)`、`setDirection(dir)`、`setLayoutSettings(settings)`、`currentLocation()`、`getRange(cfiRange)`、`contents()`（`ContentHandle[]`：`sectionIndex/href/root/writingMode/cfiFromRange/cfiFromNode/range/addStylesheet/addStylesheetRules/addClass/removeClass/dispose`）、`pagination()`、`scrolled()`、`fixed()`、`dispose()`（幂等，并发调用均 resolve）。
- 事件：`reader:ready/disposed/error`、`rendition:started/rendered/displayed/relocated/layoutChanged/resized/destroyed`。`rendition:layoutChanged` 在 `setFlow/setTheme/select/resize/setLayoutSettings` 等布局操作时触发（`open()` 期间的首次应用早于调用方可订阅，故订阅后的首次显式操作即可观察到）。
- 主题：内置 `default`（无覆盖，出版方 CSS 生效）、`sepia`、`dark`；非 default 主题通过低特异性 `:where()` 规则注入，不压过出版方元素级 CSS。
- 外链样式表：`openReader` 把 `<link rel="stylesheet" href="blob:...">` 按原顺序内联为 `<style data-m0a-inline-css>`（携带已改写 URL 的 CSS 文本），因为 sandboxed blob XHTML 文档无法可靠 fetch 同源 blob 样式表；`<link>` 非正文节点，不影响 DOM 摘要。

## 行为边界（M0a 原型范围）

- `openBook` 仅打开完整 `arrayBuffer`/`base64` 归档或 OPF 源；`url`/`directory` 源未实现。
- `Reader` 当前渲染首个 spine 章节（M0A 范围）；`display({ page })` 仅在当前章节内翻页。
- 固定版式判定：`declaredLayout` 取 OPF `rendition:layout`；`effectiveLayout` 若 OPF 为 `pre-paginated` 则沿用；否则若章节 XHTML 有 `<meta name="viewport" content="width=W, height=H">` 则判为 `pre-paginated`，`layoutBasis` 记录 `chapter meta viewport WxH (opf rendition:layout=reflowable)`。**fixture `fixed.epub` 的 OPF 声明 `reflowable` 但章节 viewport meta 为 `800x1200`**：实现按 viewport meta 判为 `pre-paginated`（未走 CSS columns，iframe 整体 `scale(0.4)`），与“OPF 声明优先”的字面读法不一致，以 `layoutBasis` 可供审计。
- `coverUrl()` 返回 `null`；`generateLocations()` 返回按 spine 起点估算的最小索引（非最终 CFI 实现）。
- 浏览器端 `readerFactory.open` 需要真实 DOM（Playwright/浏览器环境），Node 下只验证 `openBook`/`readerFactory.openBook` 与纯函数。
- 多栏分页轴：`columnAxisOf(doc)` 依计算样式判定 `horizontal-ltr`（`scrollX` 正向）/`horizontal-rtl`（Chromium/WebKit 负向 `scrollX`）/`vertical`（`scrollY` 正向，`column-width = height`）；`columnPageForRect` 使用当前已滚到的栏页为基准，避免重复叠加 scroll 偏移。
- Scrolled 翻页轴：`scrolledAxisOf(doc)` 依计算样式判定；`horizontal-tb`（含 `direction: rtl`，RTL 只影响行内方向）沿纵向 `scrollTop`；竖排（`vertical-rl`/`sideways-rl`）沿横向负向 `scrollLeft`，`vertical-lr` 正向；`scrolledOffset`/`scrollScrolledTo` 做归一化偏移。`display(page)`/`next()`/`prev()`/`display(cfi)` 与 `currentLocation()` 均使用同一轴。scrolled 模式下 `currentLocation()` 的 `cfi` **非 null**：为视口顶部首个可见文本字符的 cfi-lite 锚点（`findScrolledAnchor`），并在 `_scrolledAnchorOffset` 记录其视口前缘偏移；`page`/`totalPages` 仍按 `ceil(scrollExtent / viewExtent)` 计算。`applyRendition(restoreCfi)` 在 scrolled 分支恢复同一 cfi 时把锚点放回原视口偏移（`pos = scrolledOffset + rectLead - keepOffset`），非恢复或跨 flow 时 `keepOffset = 0`（对齐视口前缘），`restoreCfi` 为 null 不滚动；`scheduleRemeasure()` 在 scrolled+reflowable 下走 fast 路径（跳过 `waitForStableLayout`），公开 `applyRendition` 恢复后若下一帧 extent 变化再补一次恢复。
- `setDirection('ltr' | 'rtl')`：显式方向写入内容文档 `documentElement.style.direction` 并重排（`applyRendition`），paginated 轴（`columnAxisOf`）与 scrolled 轴随之生效；未显式指定时保留出版方自身的 `dir`/`writing-mode`。非法值抛 `ReaderError(UNSUPPORTED_FORMAT)`。
- `annotations.add` 兼容两种输入：原型形状 `{ id, ranges: Range[], color?, sectionIndex?, href? }` 与接口草案 v1.2 `AnnotationInput { type, cfiRange, href, text, color? }`（用 `cfi-lite` 解析 Range，缺 `id` 时由 `cfiRange|href` 生成稳定 `ann-<fnv1a>`）；非法输入或无法解析的 `cfiRange` 抛 `ReaderError`（`UNSUPPORTED_FORMAT`/`INVALID_CFI`），不抛裸 `TypeError`。
- `selection`（`SelectionMenuController` 原型级）：`registerAction(action, {replace?})` 保存动作并返回 `{ dispose() }`（重复 id 且非 replace 抛 `ReaderError(UNSUPPORTED_FORMAT)`，原动作保留）、`unregisterAction(id)`、`listActions()`、`setEnabled(bool)`、`open()`/`close()`/`isOpen`；无菜单 UI。
  - **上下文与失效语义**（v7 套件实测）：选区建立时创建 `SelectionContext`（`id`, `signal`, `cfiRange`=`<startCfi>..<endCfi>`, `anchor`=`{startCfi,endCfi,href,sectionIndex,spansPages}`, `text`, `isAlive()`, `range()`, `rects()`）；`range()` 返回选区 Range 的克隆，上下文失效后返回 `null`。失效触发：翻页（`next/prev/display`）与重排（`setTheme`/`setFontSize`/`setFlow` 等）→ `selection:invalidated.reason = 'page-change'`；`selection.clear()`、iframe 内空白点击（选区折叠）→ reason `'selection-clear'`；宿主空白处点击（host 捕获 `pointerdown`/`mousedown`，target 非 iframe）只在菜单打开时关闭菜单（`menu:close { reason: 'outside' }`），不销毁选区上下文；`dispose()` → reason `'dispose'`。失效时：`signal.aborted === true`、`isAlive() === false`、`range() === null`，依次触发 `selection:clear` → `reader:events` 的 `selection:invalidated { id, reason: 'selection-clear' | 'page-change' | 'section-unload' | 'dispose' }` → `selection:change(null)` → 若菜单打开则 `selection:menu:close { reason: 'page-change' | 'selection-clear' | 'destroy' }`。重复失效（旧 ctx 上再次 clear）为 no-op。
  - **方向与重复选区**：`selectionKeyOf` 含 `anchor/focus` 方向（`forward` / `backward`）；反向重新选择同一范围会替换 ctx（旧 ctx 失效并触发 `selection:invalidated`），`direction` 字段反映真实方向。空文本选区不建立上下文。
  - **异步动作闭环**：`invoke(target)`（原型扩展，非草案字段）接受已注册 action id 或带 `run` 的内联 `SelectionAction`。`SelectionAction.run(ctx)` 可返回 Promise；resolve 后若 `ctx` 已失效或已被新选区替换，则不再更新菜单状态（不重发 `selection:menu:open`）。`closeOnRun` 默认 `true`：run resolve 后关闭菜单（`menu:close { reason: 'action' }`）；`closeOnRun: false` 时保持打开并刷新 `selection:menu:open { ctx, actions, source: 'selection' }`。`run` 抛错时发 `selection:action:error` 且 `invoke` 本身 resolve（不 reject）；无 live ctx 时 `invoke` reject `ABORTED`，未知 target reject `UNSUPPORTED_FORMAT`。
  - `open()` 为 async，从当前 live 原生选区重建 ctx（无 live ctx 时）并返回 `Promise<boolean>`（置 `isOpen` 并发 `selection:menu:open`）；`close()`/`setEnabled(false)` 在菜单打开时发 `selection:menu:close { reason: 'outside' }`。`SelectionMenuController` 原型扩展 `context`、`invoke`、`dispose` 不在草案 v1.2 中，属实现附加（类型测试 T19–T28 只约束草案共有核心面可赋值）。
  - WebKit 差异：sandboxed iframe 内不派发 `selectionchange`，实现以 rAF 轮询原生选区作为兜底。
- 契约简化（Leader 裁定，M0a 接口未冻结）：`RenderedLocation` 为扁平 `{ index, href, cfi, page, totalPages, percentage }`，与草案嵌套 `{ start, end, atStart, atEnd }` 不一致，原型允许简化，不改。

### 双页跨页（`setSpread` 与 `config.rendition.spread`）

- 草案 `SpreadMode = 'none' | 'auto' | 'both' | 'landscape' | 'portrait'`；Expert 复审提到的 `'always'` 在草案中对应 `'both'`（恒双页），实现与草案一致。
- `resolveTwoPageSpread(spread, width, height, minWidth = 800)`：`none`→false；`both`→true；`landscape`→`width > height`；`portrait`→`height >= width`（相等算 portrait）；`auto`→`width >= minWidth`。非法模式 `setSpread` 抛 `ReaderError(UNSUPPORTED_FORMAT)`。
- 两页时页宽为 `floor(containerWidth / 2)`；LTR 下物理页 `2k` 在左半、`2k+1` 在右半（`scrollX` 正向），RTL 下 `2k` 在右半、`2k+1` 在左半（`scrollX` 负向），按 spread 步进（`next`/`prev`/`display({page})` 以 spread 为单位）。物理页数为奇数时最后一个 spread 按浏览器 clamp 从 `total-2` 开始显示 `[total-2, total-1]`；`spreadForPhysicalPage` 把 `total-2`/`total-1` 都映射到最后一个 spread。
- 竖排（`vertical-*`/`sideways-*`）与 scrolled 模式不启用双页（保持单页矩阵）。
- 实测几何与顺序见 `evidence/coder-browser-<browser>/suite-v3.json` 的 `spread` 字段与 `spread-ltr.*`/`spread-rtl.*` 检查项（LTR/RTL：pageWidth 320、spreadPages 4、overflow 0；`modes.resolveSpread` 记录 `auto@500→two`、`auto@1000→single`、`landscape→two`、`portrait→single`、`none→single`、`both→two`；`auto` 默认 `minWidth` 在 `resolveTwoPageSpread` 函数默认参数处为 800，而 `Reader` 实例层 `_spreadMinWidth` 缺省为 `DEFAULT_MIN_SPREAD_WIDTH`（800），二者一致）。

### 晚加载字体与媒体内容重测

- 晚加载字体：`open()` 后监听布局签名（`document.fonts` 快照 + 关键几何）与 `loadingdone`/`loadingerror`（rAF 轮询兜底），字体生效后自动 `scheduleRemeasure()`：重新应用 `applyRendition(lastLocation.cfi)` 并 `commitLocation()`，发 `rendition:relocated`。翻页/页数按新度量更新，当前 CFI/page 锚点保持（`suite-v3.json` 的 `lateFontReal` 字段：Chromium 约 150ms、WebKit 约 300ms 内完成重测，页数变化而锚点页不变）。**scrolled 模式**：不再依赖引擎 scroll anchoring——`lastLocation.cfi` 为视口顶部首个可见文本字符的锚点，`_scrolledAnchorOffset` 记录其视口前缘偏移，重排（含删 face 回退与再加载）后主动把同一锚点放回原视口偏移；`scheduleRemeasure()` 对 scrolled+reflowable 走 fast 路径（跳过稳定性等待，使锚点在下一帧内恢复）。Tester 第四轮 `late-font-scrolled`（`evidence/coder-browser-round3/suite-v3x-{chromium,webkit}.json`）：WebKit phase1 `anchorDrift 6` / `scrollAfter 933`、phase2 `anchorDrift 6` / `scrollAfter 838`（修复前 drift 189/95、scrollAfter 750）；Chromium phase1/2 `anchorDrift 4/4`、`scrollAfter 935/840`；两引擎 `anchoredToAnchor: true`（容差 = 行高 + 8px）。
- 媒体内容（无尺寸图片加载后高度变化、宽表格、float/clear）：paginated 与 scrolled 均不产生溢出页（`overflowPages 0`），`next`/`prev` 可达边界，CFI round-trip 通过（`suite-v3.json` 的 `mediaPaginated`/`mediaScrolled` 字段）。

### M0a 专用测试钩子（非公开 API）

- V5 overlay 回退路径通过**非公开**测试钩子强制触发，仅用于 M0a 证据，不属于公开导出或长期契约：在宿主 `window` 上设置 `window.__m0aDisableCssHighlights = true`（或宿主 `document.documentElement` 带 `data-m0a-disable-css-highlights` 属性）后 `readerFactory.open(...)`，该实例 `annotations.renderer === 'overlay'`（即便引擎支持 CSS.highlights），新加批注自动走 `OverlayRenderer`；删除该全局并关闭读者后恢复默认。M0b 不应依赖此钩子。
- 实测（`suite-v5.json` 的 `overlayFallback` 字段，Chromium+WebKit）：`renderer 'overlay'`、A/B 重叠批注生成 overlay 层（`divsTrackTextRects` 与文本矩形误差 ≤2px）、`hitTest` A-only/B-only/重叠均命中对应批注、删 A 后 B 仍渲染且仍命中、`select('sepia')`/`setFontSize(20→16)`/`setFlow` 往返后 digest 与 CFI 不变且命中仍正确、正文 `bodyElements`/`textNodes` 计数不变。

### 导航串行化

- `next()`/`prev()`/`display(...)` 严格入队串行（`enqueueNav`），不做取消：每个调用在自己那次提交完成后 resolve；`next/next/display` 与 `next/prev/next` 均按调用顺序逐页推进。
- `dispose()` 在排队/执行期间：在途与后续排队导航 reject `ReaderError('DISPOSED')`（code `DISPOSED`），`dispose()` 幂等；dispose 之后调用 `next`/`prev`/`display` 返回 rejected Promise（`DISPOSED`），`getRange` 同步抛 `DISPOSED`。实测见 `suite-v7.json` 的 `serial` 与 `dispose` 字段。

## 浏览器套件说明（`browser/`）

| 文件 | 套件 | 内容 |
|---|---|---|
| `browser/probe.mjs` | `probe`（V6） | 17 个 `vectors.json` label 的原生 `TextDecoder` / `api.resolveLabel` / `api.decodeText` 逐项比对；windows-1251、未知 label `UnsupportedEncodingError`、四字节 GB18030、ISO-8859-1 0x80、GBK 四字节；CSS Highlights 能力；`openBook(reflow-zh)` 基本读取面。 |
| `browser/render.mjs` | `v2` | `render.epub`：iframe sandbox 严格等于 `allow-same-origin`、书内 script/onclick 不执行、出版方 CSS 颜色/背景 blob、图片加载、自闭合 span、跨 flow/theme/font 的 DOM 摘要不变、sepia 生效且不动 DOM、并发 `dispose()` 均 resolve。 |
| `browser/pagination.mjs` | `v3` | **207 项**（Chromium/WebKit 均 207/207）。8 格矩阵（zh/en/ar-rtl/vertical/late-font/render/fixed × paginated/scrolled）：原生 columns 注入、页数与几何一致、无溢出页、每页边界 CFI round-trip、`display(cfi)` 落在边界页且 `getRange` 矩形在当前页内、`next/prev` 全序列与边界停止、fixed 无 columns + scale 0.4 + 缩放后几何、`rendition:layoutChanged`。**Round 4 新增 83 项**：`lateFontReal`（真实内嵌未声明字体晚加载后自动重测，锚点保持，10 项）、`mediaPaginated`（18 项）与 `mediaScrolled`（15 项，无尺寸图片高度变化/宽表格/float+clear 的几何、溢出 0、CFI round-trip、next/prev 边界）、`spread-ltr`/`spread-rtl` 双页矩阵各 20 项（页宽减半、左右内容顺序、spread 步进、RTL 顺序、`display(cfi)`/`next`/`prev`、边界、溢出 0、`setSpread` 非法模式拒绝）。 |
| `browser/geometry.mjs` | `v4` | Tester `probeSelection` 等价场景（host scroll/iframe scroll/border/scale 组合）误差 ≤ 容差且无重复叠加 scroll；VisualViewport 合成样例 math 往返（桌面无真实 pinch）；真实 reader 选区 rect 误差；翻页后选区稳定；fixed 缩放后几何。 |
| `browser/highlight.mjs` | `v5` | **55 项**（Chromium/WebKit 均 55/55）。`highlight.epub` `#hl1` 上 A=[0,8)、B=[4,12) 部分重叠：CSS Custom Highlight 路径（`setCssHighlight`/`hasCssHighlight`/`removeCssHighlight`）、overlay 路径（`OverlayRenderer` 矩形数、删 A 留 B、不改 DOM）、`hitTest`（A-only/B-only/重叠）、theme/字体/flow 往返后 digest 与 CFI 不变且仍命中、Reader `annotations` 控制器（add/remove/hitTest/registry 或 overlay 元素、DOM 不变）。**Round 4 新增 19 项 `overlayFallback`**：经 M0a 专用非公开钩子强制 `renderer === 'overlay'`，end-to-end 验证 A/B 重叠批注叠加、`hitTest` 命中、删 A 后 B 仍命中、theme/fontSize/flow 重排后仍命中且 digest/CFI/正文 DOM 节点数不变（`suite-v5.json` 的 `overlayFallback` 字段）。 |

| `browser/selection.mjs` | `v7`（别名 `selection`） | **47 项**（Chromium/WebKit 均 47/47）。`SelectionContext` 生命周期与异步动作闭环：上下文创建/字段/`range()` 克隆/几何/方向（含反向重选替换 ctx）/折叠选区清空；翻页、`setFontSize`、`setFlow` 重排、iframe 内空白点击、宿主空白点击、`clear()` 的失效（`signal.aborted`、`isAlive()===false`、`range()===null`、事件顺序与 `menu:close` reason）；`registerAction` 重复 id 抛错且保留原动作、`replace:true` 替换、handle.dispose() 注销、`unregisterAction`/`listActions`、`setEnabled`、`open()`/`isOpen`；`closeOnRun` 默认 true 与 false；同步/异步 `run`，异步 run 期间失效后 resolve 不再更新菜单；`run` 抛错走 `selection:action:error`；无 live ctx/未知 target 的 reject；`next/next/display` 与 `next/prev/next` 串行化；`dispose()` 期间/之后排队导航 reject `ReaderError(DISPOSED)`、`getRange` 同步抛 `DISPOSED`、dispose 幂等并失效选区。 |
### WebKit 说明与未验证项

- WebKit（Playwright 26.4，`webkit-2272`）已安装到本机缓存（下载 zip 校验通过；Playwright 内置解压在 `libwebrtc.dylib` 处停滞，改为手工 `unzip` 到 `~/Library/Caches/ms-playwright/webkit-2272` 并写 `INSTALLATION_COMPLETE`）。`node scripts/run-browser-checks.mjs --browser=webkit --suite=all --evidence=evidence` 实测 **exit 0**：probe 24/24、v2 19/19、v3 207/207、v4 27/27、v5 55/55、v7 47/47，pageErrors 0、consoleErrors 0、blockedScriptMessages 6、截图 23；`cssHighlightsSupported: true`（`Highlight` 构造函数与 `CSS.highlights` registry 均存在，Safari/605.1.15 26.4）。Tester 第三轮套件（`node verify/browser/run-round3.mjs --browser chromium --browser webkit --out evidence/coder-browser-round3`，exit 0）两引擎 v3x 18/18、v7 15/15、v5overlay 13/13，pageErrors 0。
- WebKit 兼容差异（已修实现）：WebKit 对竖排 `writing-mode: vertical-rl` 文本中的**折叠 Range**（offset..offset）返回空 `getClientRects()`（Chromium 返回 caret 矩形），导致 `reader.getRange(cfi).getClientRects()` 无法定位当前页。已在 `src/web/reader-factory.ts` 增加 `expandRangeForCfi`：`getRange` 与 `contents().range()` 返回从 CFI offset 起的单字符非折叠 Range（`startOffset` 不变、`cfiFromRange` 往返不变）；修复后 WebKit v3 124/124，Chromium 与 Node 单测回归通过。未改动套件断言。
- overlay 回退路径：`annotations.renderer` 在支持 CSS.highlights 的引擎上默认走 `css-highlight`；两个引擎的自动回退由上述 M0a 专用测试钩子强制走通（`suite-v5.json` 的 `overlayFallback`，同时验证 `cssSupportedEngine: true` 下渲染器切为 `overlay`，没有 CSS highlight 样式被写入）。`supportsCssHighlights === false` 的“引擎本身不支持”分支仍无法在本地两引擎直接触发（以钩子等价覆盖）。
- V6 真实 iOS 设备 / WKWebView / 真实 pinch-zoom 下的 `VisualViewport` 数学无法在本机合成验证；现有真机 Safari（含真实 pinch）、真机 WKWebView 与 iOS 18.5 模拟器实测结果见 `evidence/ios-device/`。`ios-probe/v6-probe.mjs` 的 CSS Highlight 判定已修正：`HighlightRegistry` 不是 `Map` 子类，旧探针用 `CSS.highlights instanceof Map` 误判为“无 registry”而走 overlay 回退；现改为检测 `CSS.highlights.set/get/delete` 方法并输出 `registryKind`（`"[object HighlightRegistry]"`），`pass = registered && removed && rangeRects > 0`，`registeredByStyle` 仅诊断不作为 pass 条件；真机 Safari/WKWebView 与模拟器均走 `path: "css-highlight"`（`*-csshl.json`，见下）。overlay 回退路径仍由 V5 强制钩子双引擎覆盖（`suite-v5.json` 的 `overlayFallback`）。
- 兼容性注意（V4）：套件期望公式按 Tester `probeSelection` 使用未缩放 `border`；Chromium/WebKit 对带 border 的缩放 iframe 把内容原点放在 `border * scale` 处，二者在 `border=6, scale=1.5` 时相差 3 CSS px。套件如实记录 `errorPx`（0 / 0.6 / 3）与 `borderScaleTerm`，断言容差为 `2 + |border*(scale-1)|` CSS px（未改动 `verify/`）。

## 证据

- `evidence/coder-browser-chromium/browser.json`：Chromium 汇总（版本、逐套件 passed/failed、pageErrors、consoleErrors、被 sandbox 拦截的书内脚本消息数、截图列表）；`suite-<name>.json`（probe/v2/v3/v4/v5/v7）为逐套件明细；`screenshots/` 为 23 张截图。
- `evidence/coder-browser-webkit/browser.json`：WebKit 汇总（同结构，exit 0）；`suite-<name>.json` 与 `screenshots/`（23 张）。
- `evidence/coder-browser-round3/`：Coder 自检 Round 3 / 第四轮 Tester 套件（`run-round3.mjs`，exit 0）：`suite-v3x-{chromium,webkit}.json`（各 18/18）、`suite-v7-*`（15/15）、`suite-v5overlay-*`（13/13）、`round3-summary.json`；`late-font-scrolled` 关键值见上文“晚加载字体”节。`evidence/coder-browser-webkit/round3-regress/` 为同轮 `run-browser.mjs`（两引擎各 31/31）、`run-independent.mjs`（45 pass / 1 info）输出及修复前基线 `baseline-round3/`（WebKit v3x 17/18，仅 `late-font-scrolled` 失败）。
- `verify/evidence/20261225-m0a-reverify3/`：Tester 第四轮复验目录，结论与逐项证据见该目录 `REPORT.md`。
- `evidence/node-probe.json`：Node 侧 `TextDecoder` label 解析与解码向量结果（17/17）。
- `evidence/independent-run/`：Tester 独立 verifier 的 `run.json` 与 `summary.txt`（45 pass / 0 fail / 1 info）。
- `evidence/leader-reverify/`：Leader 复审前自验日志（`leader-commands.log`、`run.json`、`browser.json`、`round3/4-summary.json`、`suite-*.json`）；`unit-note.md` 与 `unit-node{26,24,22}.log` 记录正确单元命令 `node --test tests/*.test.mjs` 在 Node 26.15.1 为 131/131 RC=0、Node 24.1.0 / 22.14.0 为 124/131 的差异（`leader-commands.log` 第 5 行的 RC=1 是误把类型夹具 `tests/type-tests.ts` 交给 Node 所致）。
- `evidence/final-20261225/summary.md`：本轮每条验证命令、退出码、关键输出与未验证项（含 `unit-test.log`）。
- `evidence/independent-browser/browser.json`：Tester 独立浏览器探针运行记录（其 `checks.html` 报错未完成，见上）。
- `fixtures/`：由 `python3 -I scripts/gen-fixtures.py --out fixtures` 生成的确定性样本与 `manifest.json`。
- `evidence/ios-device/iphone17-ios27/safari.json`：**真机 Safari** 结果（`设备名已脱敏`，iPhone 18,3，iOS 27.2.1，UDID `REDACTED-UDID`，`mode: "safari"`，`auto: false`，`pass: true`）。UA：`Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Mobile/15E148 Safari/604.1`。逐项：`textdecoder` pass（原生 14/17，`api.resolveLabel`/`decodeText` 19/19）；`cssHighlights` pass——**旧探针误判（`CSS.highlights instanceof Map`；`HighlightRegistry` 非 `Map` 子类）**：当时记录 `hasHighlight=true`、`hasCtor=true`、`hasRegistry=false`、`registered/removed` 为 `false`、`path: "overlay"`（`overlayFallback: {elements: 1, rects: 1}`）；cssHighlights 结论以修正后的 `safari-csshl.json` 为准（见下）；`render` pass（`sandbox: "allow-same-origin"` 且严格等于该值、书内脚本未执行 `parent`/`win` 均为 `undefined`、出版方 CSS 颜色与背景 blob 生效、图片加载、`digest.before` 与主题/流切换后 `sameTheme`/`sameFlow` 均 `true`）；`encodedEpubs` pass（`enc-gbk` → `gb18030`、`enc-shift-jis` → `shift_jis`，标题匹配、无 U+FFFD、锚点存在）；`geometry` `before-pinch`（`scale: 1`）→ `after-pinch`（`scale: 2.2656`，`visualViewport` 177×333、offset 131/214，`transform` matrix `[1,0,0,1,-105,474.765625]`，`pinchObserved: true`——该结果由用户在 Safari 中真实双指放大后手动点“提交结果”产生）。注意：UA 自报 `iPhone OS 18_7`、`Version/27.2`，与设备 `devicectl` 报告的 iOS 27.2.1 并存，据实记录。
- `evidence/ios-device/ios18-sim/ios-safari-sim.json` 与 `ios18-sim/wkwebview-sim.json`：**iOS 18.5 模拟器**（iPhone 16，UDID `REDACTED-SIM-UDID`；UA 自报 `iPhone OS 18_2`）上 Safari 与 M0aProbe WKWebView 的实测（均 `pass: true`，四项内容同真机 Safari；`geometry.after`/`pinchObserved` 为 `null`，模拟器无真实双指 pinch）。其中 `cssHighlights` 的 `hasRegistry: false` / `path: "overlay"` 是旧探针误判（`CSS.highlights instanceof Map`），cssHighlights 结论以 `ios-safari-sim-csshl.json` / `wkwebview-sim-csshl.json` 为准（见下）。
- `evidence/ios-device/iphone17-ios27/wkwebview.json`：**真机 M0aProbe WKWebView** 结果（`设备名已脱敏`，iOS 27.2.1，UDID `REDACTED-UDID`，`mode: "wkwebview"`，`auto: true`，`pass: true`）。UA：`Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148`（无 Safari 段），`hasWKMessageHandlers: true`。逐项：`textdecoder` pass（原生 14/17，api 19/19）；`cssHighlights` pass——**旧探针误判（`CSS.highlights instanceof Map`；`HighlightRegistry` 非 `Map` 子类）**：当时记录 `hasCtor: true`、`hasRegistry: false`、`path: "overlay"`（`overlayFallback: {elements: 1, rects: 1}`）；cssHighlights 结论以修正后的 `wkwebview-csshl.json` 为准（见下）；`render` pass（`sandbox: "allow-same-origin"` 且严格等于该值、书内脚本未执行、主题/流切换后 `sameTheme`/`sameFlow` 均 `true`）；`encodedEpubs` pass（`enc-gbk` → `gb18030`、`enc-shift-jis` → `shift_jis`，标题匹配、无 U+FFFD、锚点存在）；`geometry` 仅 `before-pinch`（`scale: 1`），`after`/`pinchObserved` 为 `null`（真机 WKWebView 无 pinch 采集）。
- `evidence/ios-device/iphone17-ios27/safari-csshl.json`：**真机 Safari（修正探针，CSS Highlight 主路径证据）**（`_receivedAt` `2026-12-25T09:58:56Z`，`mode: "safari"`，`auto: true`，`pass: true`，UA 同 `safari.json`）。`cssHighlights` pass：`hasCtor: true`、`hasRegistry: true`、`registryKind: "[object HighlightRegistry]"`、`apiSupportsCssHighlights: true`、`registered: true`、`removed: true`、`rangeRects: 1`、`path: "css-highlight"`、`registeredByStyle: "rgb(255, 255, 255)"`（`registeredByStyle` 仅诊断，不作为 pass 条件）；`textdecoder` pass（native 14/17，api 19/19）；`render` pass；`encodedEpubs` pass；`geometry` 仅 `before-pinch`（`scale: 1`），`after`/`pinchObserved` 为 `null`（auto 运行，无 pinch 数据；真实 pinch 证据仍在 `safari.json`）。
- `evidence/ios-device/iphone17-ios27/wkwebview-csshl.json`：**真机 M0aProbe WKWebView（修正探针，CSS Highlight 主路径证据）**（`_receivedAt` `2026-12-25T09:59:24Z`，`mode: "wkwebview"`，`auto: true`，`pass: true`，UA 同 `wkwebview.json`）。`cssHighlights` pass：`hasCtor: true`、`hasRegistry: true`、`registryKind: "[object HighlightRegistry]"`、`apiSupportsCssHighlights: true`、`registered: true`、`removed: true`、`rangeRects: 1`、`path: "css-highlight"`、`registeredByStyle: "rgb(255, 255, 255)"`；其余三项 `textdecoder`/`render`/`encodedEpubs` 均 pass；`geometry` 仅 `before-pinch`，无 `after`/`pinchObserved`（真机 WKWebView 无 pinch 采集）。
- `evidence/ios-device/ios18-sim/ios-safari-sim-csshl.json` 与 `wkwebview-sim-csshl.json`：**iOS 18.5 模拟器（修正探针，CSS Highlight 主路径证据）**（`_receivedAt` `2026-12-25T10:00:53Z` / `2026-12-25T10:01:18Z`，`auto: true`，均 `pass: true`）。`cssHighlights` pass：`hasCtor: true`、`hasRegistry: true`、`registryKind: "[object HighlightRegistry]"`、`registered: true`、`removed: true`、`rangeRects: 1`、`path: "css-highlight"`、`registeredByStyle: "rgb(0, 0, 0)"`；其余三项 pass；`geometry` 仅 `before-pinch`。
- `_screens/safari*.png`：真机 iPhone 截屏（早期 Safari 只开首页 / 主屏时保存）。

## iOS 真机 / 模拟器 V6 探针（`ios-probe/`、`scripts/ios-device-run.mjs`）

- 仅服务 `browser/ dist/ fixtures/ ios-probe/`，`0.0.0.0:0` 随机端口，`POST /__result` 落盘 `evidence/ios-device/<device>/<browser>.json`，到达或超时（exit 3）后退出。同一服务可多次运行，用不同 `--browser` 标签区分落盘文件名；旧探针产物（`safari.json` 含真实 pinch 保留为 pinch 证据、`wkwebview.json`、`ios-safari-sim.json`、`wkwebview-sim.json`）保留未覆盖，其 `cssHighlights.hasRegistry: false` / `path: "overlay"` 为旧探针误判（`CSS.highlights instanceof Map`；`HighlightRegistry` 非 `Map` 子类），cssHighlights 结论以 `*-csshl.json` 为准。
- 模拟器 Safari：`node scripts/ios-device-run.mjs --mode=simulator --device=ios18-sim --browser=ios-safari-sim --auto --timeout=240` → `xcrun simctl openurl <udid> '<打印的 127.0.0.1 URL>'`。
- 模拟器 WKWebView：`xcodebuild -project ios-probe/M0aProbe.xcodeproj -scheme M0aProbe -destination 'platform=iOS Simulator,id=<udid>' -derivedDataPath ios-probe/build build` → `xcrun simctl install <udid> ios-probe/build/Build/Products/Debug-iphonesimulator/M0aProbe.app` → 启动 `--mode=wkwebview --device=ios18-sim --browser=wkwebview-sim --auto` 服务 → `xcrun simctl launch <udid> com.ebookreader.m0aprobe --url '<打印的 URL>'`。
- 真机 Safari：Mac 端 `node scripts/ios-device-run.mjs --mode=safari --device=iphone17-ios27 --browser=safari [--auto] --timeout=900` 打印 LAN URL（`http://192.0.2.10:<port>/ios-probe/index.html?mode=safari&device=iphone17-ios27&browser=safari[&auto=1]`）。**打开指定 URL 必须用**：`xcrun devicectl device process launch --terminate-existing --payload-url '<LAN URL>' com.apple.mobilesafari`；`--urls` 参数会被忽略（Safari 只开首页，这就是早先“无 POST”的原因）。`--auto` 页面约 2–4 秒自动运行并提交；非 auto 页面需人工点“运行本机探针”→ 双指放大使 `#live-scale` 变化 → 点“提交结果”。若弹“允许本地网络”点“允许”。
- 真机 pinch 证据已完成：用户真实双指放大后手动提交，服务已正常退出（exit 0），结果在 `iphone17-ios27/safari.json`。
- 真机 WKWebView（已完成）：① `DEVELOPMENT_TEAM=REDACTEDTEAM xcodebuild -project ios-probe/M0aProbe.xcodeproj -scheme M0aProbe -destination 'id=REDACTED-UDID' -derivedDataPath ios-probe/build -allowProvisioningUpdates -allowProvisioningDeviceRegistration build`（新登录账号为个人团队 `REDACTEDTEAM`；工程默认 `REDACTEDTEAM` 无账号会报 `No Account for Team`，需命令行覆盖）exit 0；② `xcrun devicectl device install app --device REDACTED-UDID ios-probe/build/Build/Products/Debug-iphoneos/M0aProbe.app`；③ 用户在手机“设置 → 通用 → VPN与设备管理”信任开发者；④ `node scripts/ios-device-run.mjs --mode=wkwebview --device=iphone17-ios27 --browser=wkwebview --auto --timeout=900`，再 `xcrun devicectl device process launch --device REDACTED-UDID com.ebookreader.m0aprobe --url '<LAN URL>'` → POST、exit 0。
- 修正探针（`ios-probe/v6-probe.mjs`，`hasRegistry` 改测 `CSS.highlights.set/get/delete` + 输出 `registryKind`）在真机与模拟器的重跑命令（输出用新文件名，不覆盖旧文件）：真机 Safari `node scripts/ios-device-run.mjs --mode=safari --device=iphone17-ios27 --browser=safari-csshl --auto --timeout=900` → `xcrun devicectl device process launch --terminate-existing --payload-url '<LAN URL>' com.apple.mobilesafari`（需 Safari 前台，`--auto` 自动运行并 POST）；真机 WKWebView `--mode=wkwebview --device=iphone17-ios27 --browser=wkwebview-csshl --auto --timeout=900` → `xcrun devicectl device process launch --device REDACTED-UDID com.ebookreader.m0aprobe --url '<LAN URL>'`；模拟器 Safari `--mode=simulator --device=ios18-sim --browser=ios-safari-sim-csshl --auto --timeout=240` → `xcrun simctl openurl <udid> '<打印的 127.0.0.1 URL>'`；模拟器 WKWebView `--mode=wkwebview --device=ios18-sim --browser=wkwebview-sim-csshl --auto` → `xcrun simctl launch <udid> com.ebookreader.m0aprobe --url '<打印的 URL>'`。
- 未验证：真机 WKWebView 与模拟器的 pinch 几何（真机 pinch 只在 Safari 采集）；`*-csshl.json` 为 `--auto` 运行，无 pinch 数据。CSS Highlight 主路径已由真机 Safari/WKWebView 与模拟器 `*-csshl.json` 验证（`path: "css-highlight"`，`registered/removed/rangeRects` 均通过）；overlay 回退由 V5 强制钩子双引擎覆盖（`suite-v5.json` 的 `overlayFallback`）。
