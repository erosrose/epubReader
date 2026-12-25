# M0a 可行性门禁（V1–V7）独立验证报告（Tester）

- **runId**：`20261225-m0a-independent`
- **日期**：2026-12-25
- **工作区**：`/Users/<redacted>/workbench/workspace/products/ebookReader/new-reader/m0a`
- **被测版本**：Coder 交付的 `dist/`（`dist/index.js` 等，非 git 仓库，无 commit 可引用）+ `node_modules/playwright@1.59.1`（复用 Coder 已安装依赖，未联网安装）
- **运行环境**：macOS Darwin 25.6.0；Node `v26.15.1`（ICU 78.3）；Python `3.14.10`；Chromium `147.0.7727.15`（Playwright chromium-1217）；WebKit `26.4`（Playwright 1.59.1 `webkit-2272`，用户授权后由 Coder 联网补装，**本报告未发起任何安装**，复用已装二进制）
- **写入范围**：仅 `new-reader/m0a/verify/**`。Coder 的 `src/ dist/ browser/ scripts/ tests/ fixtures/ evidence/`、`docs/`、`epubjs/` 均未修改（只读对比 `evidence/coder-browser-chromium/`、`evidence/final-20261225/`、`fixtures/epub/fixed.epub`、`fixtures/epub/rtl-ar.epub` 作为对照）。
- **原则**：V1/V7 只调用 `dist` 公开导出；浏览器侧只用公开 `readerFactory.open` + `dist` 公开几何/布局辅助函数；期望值由独立 oracle / 浏览器自身布局计算，不读取 Coder 断言为通过依据。

---

## 1. 结论摘要

| 门禁项 | 独立结论 | 依据（本报告后续章节） |
|---|---|---|
| V1 编码闭环（E-1401~E-1408） | **通过** | 36 fixture / 42 run 全通过（独立 oracle） |
| V2 原生渲染纵切 | **通过** | 6/6；文本节点数与全文逐字不变；sandbox 仅 `allow-same-origin` |
| V3 分页矩阵（含 fixed） | **失败（2 处真实缺陷）** | 9 项中 7 通过；`multi-rtl-scrolled`、`vertical-scrolled` 失败；fixed 1/1 通过 |
| V4 选区几何 + selection 契约 | **条件通过** | 几何公式独立复核 0.00px（Coder 报告的 3px 为其探针公式近似，**非实现缺陷**）；`selection.registerAction` 缺失；`setDirection('rtl')` 未生效 |
| V5 高亮 A/B | **条件通过** | CSS Highlight 注册/移除/hitTest/DOM 不变 6/6 通过；接口草案 `AnnotationInput` 形状调用抛 `TypeError` |
| V6 真机与能力 | **阻塞（部分验证）** | Node/Chromium/WebKit `26.4` label 矩阵与 `CSS.highlights` 已测；真实 iOS Safari 两代 / 真实 WebView / 真实 pinch 未验证 |
| V7 API 状态模型 | **运行面通过，契约有条件** | `readerFactory.open`/`openBook`、EventBus 无 `emit`、`dispose` 双调用 resolve 通过；`RenderedLocation` 实际为扁平结构，与接口草案不一致 |

**门禁建议**：**有条件通过（不建议直接按“全部通过”放行）**。
1. V3 的 2 处 scrolled 模式缺陷（RTL 横向、竖排 scrollLeft 符号）属于生产实现缺陷，需 Coder 修复后用同一命令复验；
2. V4/V5/V7 的接口契约漂移（`selection.registerAction`、`setDirection`、`annotations.add` 输入形状、`RenderedLocation` 嵌套结构）需 Leader/架构判定是原型简化还是必须对齐 `interfaces.draft.ts v1.2`；
3. V6 真机未验证，按 `milestone-plan-v1.md §3.0` 不能计为通过（WebKit 26.4 桌面引擎已实跑，但不等同于两代 iOS Safari 真机与真实 App WebView）。

---

## 2. 命令与退出码（本机实际执行）

| # | 命令 | 退出码 | 关键输出 | 证据文件 |
|---|---|---|---|---|
| 1 | `python3 -I verify/gen_extra_fixtures.py --out verify/fixtures` | 0 | 生成 `v3-multi.epub`(6733B)、`v3-rtl.epub`(6753B)、`v3-vertical.epub`(6775B) | `verify/fixtures/v3-*.epub` |
| 2 | `node verify/run-independent.mjs --dist "$(pwd)/dist" --out "$(pwd)/verify/evidence/20261225-m0a-independent"` | 0 | `counts: {"pass":45,"info":1}`（V1 42 + V7 3 pass，1 info，fail 0） | `run.json`、`summary.txt`、`stdout.txt` |
| 3 | `node verify/browser/run-browser.mjs --browser chromium --browser webkit --out "$(pwd)/verify/evidence/20261225-m0a-independent"` | 0 | Chromium `147.0.7727.15` 与 WebKit `26.4` 均启动成功（WebKit 二进制由 Coder 按用户授权补装后此脚本自动复用；此前两次运行因缺 `webkit-2272/pw_run.sh` 记为 `launched:false`，现已重试成功），各完成 10 组几何场景 + 5 个套件（v2/v3/v3fixed/v4/v5） | `browser.json`、`browser.stdout.txt`、`browser-chromium-probes.png`、`browser-webkit-probes.png`、`suite-{v2,v3,v3fixed,v4,v5}-{chromium,webkit}.json` |
| 4 | `node verify/node_v6_probe.mjs --out verify/evidence/20261225-m0a-independent` | 0 | Node 26.15.1 逐 label TextDecoder 矩阵 | `v6-node.json`、`v6-node.stdout.txt` |

阶段 1 已执行且本次未改动：`python3 -I verify/gen_fixtures.py --out verify/fixtures --oracle verify/oracle.json`（exit 0，36 fixture）、`python3 -I verify/selfcheck_fixtures.py ...`（exit 0，36/36）。

退出码说明：Node 断言有 fail 时为 1（本次 0）；浏览器脚本正常完成为 0（WebKit 未启动按记录处理，不伪装通过）；playwright 缺失时为 2（本次未触发）。

---

## 3. 计数总表

| 套件 | 总数 | 通过 | 失败 | pageErrors | 备注 |
|---|---|---|---|---|---|
| Node V1 编码（36 fixture / 42 run） | 42 | 42 | 0 | — | 独立 `oracle.json` |
| Node V7 运行断言 + API 面 | 4 | 3 | 0 | — | 另有 1 条 info（导出面） |
| Chromium 几何矩阵（V4/V6） | 10 场景 | 10 | 0 | 0 | expectedB 最大误差 `1.5e-6 px` |
| 浏览器 v2 | 6 | 6 | 0 | 0 | |
| 浏览器 v3（分页矩阵） | 9 | 7 | 2 | 0 | 失败见 §5 |
| 浏览器 v3fixed | 1 | 1 | 0 | 0 | |
| 浏览器 v4 | 5 | 3 | 2 | 0 | 失败见 §6 |
| 浏览器 v5 | 7 | 6 | 1 | 0 | 失败见 §7 |
| 浏览器合计 | 28 | 23 | 5 | 0 | |
| WebKit `26.4` 几何矩阵 | 10 场景 | 10 | 0 | 0 | expectedB 最大误差 `1.5e-6 px` |
| WebKit `26.4` 浏览器 v2/v3/v3fixed/v4/v5 | 28 | 23 | 5 | 0 | 与 Chromium **完全相同的 5 个失败项**（见 §8.2） |

---

## 4. V1 编码闭环（Node，42/42 通过）

命令：`node verify/run-independent.mjs --dist "$(pwd)/dist" --out .../20261225-m0a-independent`（RC=0）。
入口：`dist/index.js` 的 `openBook`（或 `readerFactory.openBook`）；每次调用加载 `verify/fixtures/<id>.epub` 的 `ArrayBuffer`，按 `oracle.json` 的 options 调用并逐项比较预期。

覆盖（全部 PASS，详见 `run.json` 的 42 条 V1 记录）：

- 正常路径（14 fixture）：`enc-utf8 / enc-utf8-bom / enc-utf16le-bom / enc-utf16be-bom / enc-gbk / enc-gb18030 / enc-big5 / enc-shift-jis / enc-euc-jp / enc-euc-kr / enc-iso-8859-1 / enc-windows-1252 / html-meta-charset / html-meta-http-equiv`：title/TOC/正文/CSS 文本逐字匹配，无 U+FFFD，`encodings[path]` 的 declared/codec/source 命中。
- 边界：`enc-iso-c1`（0x80–0x9F 全 32 字节，允许 iso-8859-1 严格映射或 windows-1252 WHATWG 映射之一）、`enc-gb18030`（四字节 𝄞 `94 32 be 34`、U+10FFFF、U+0081）、`conflict-bom-utf8-decl-gbk` / `conflict-bom-utf16le-decl-gbk`（BOM 胜出、source=bom、warnings≥1）、`nodecl-utf8` / `nodecl-gbk`（默认严格拒绝，`defaultEncoding:'gbk'` 成功）、`override-priority` / `override-beats-bom`（source=override 优先于声明/BOM）、`css-late-charset` / `css-bom-utf8`（解码后不含原 `@charset`，字体名正确）。
- 失败路径：`utf32le-bom` / `utf32be-bom`（未按 UTF-16 接受，按预期错误类拒绝）、`invalid-gbk` / `invalid-utf8` / `decl-utf8-actually-gbk` / `decl-utf8-gbk-bytes`（严格拒绝；lenient 成功且 replacementCount≥1、warnings≥1）、`decl-unknown-label`（拒绝）。
- ZIP 文件名：`zip-bit11`（bit11 → UTF-8，成功）、`zip-7075-valid`（0x7075 CRC 通过才采用，成功）、`zip-7075-badcrc`（CRC 错，拒绝，未误用 0x7075）、`zip-cp437-legacy`（默认 CP437 解码 `OEBPS/café.xhtml`，成功）、`zip-gbk-legacy`（默认 `cp437` 拒绝 `RESOURCE_MISSING`；`zipNameFallback:'gbk'` 成功且 `warningsMin` 命中）、`zip-utf8-nobit11`（拒绝，不被当作 UTF-8 静默接受）。

观察（非失败，记录留给 Leader 判断）：

1. `zip-gbk-legacy` 在 `zipNameFallback:'gbk'` 下，每个文件路径的 `EncodingDiagnostic.warnings` 都追加了同一条显式回退告警（`zip-name: entry decoded with explicit fallback (gbk), lossy legacy path (entry: <path>)`），即告警按“路径诊断”重复出现；无独立的 zip 诊断字段（与 `PLAN.md` 记录的可测性缺口一致）。
2. 未单独断言 `zipNameFallback` 之外的回退信号（无 UTF-8 回退选项，`source` 枚举无 `probe`）。

---

## 5. V3 分页矩阵（Chromium，9 项：7 通过 / 2 失败；fixed 1/1）

用例 fixture：`verify/fixtures/v3-multi.epub`（LTR 40 段，中文）、`v3-rtl.epub`（章节 `<html dir="rtl" lang="ar">`）、`v3-vertical.epub`（章节 `<html style="writing-mode:vertical-rl">`）；fixed 用 Coder 的 `fixtures/epub/fixed.epub`（只读，经 `/coder-fixtures/` 只读路由提供）。

通过项（详情见 `suite-v3.json`）：

- `multi-paginated`：`totalPages=28`，`next()` 逐步翻页 27 次全部唯一，CFI 往返 `getRange(cfi)` → `contents()[0].cfiFromRange(range) === cfi` 27/27 通过，`prev()` 从 27 回 26；首翻 `scrollLeft=300`；`hasColumnsInjection=true`。
- `multi-scrolled`：`totalPages=24`，`next()` 推进 1→23（页序递增），`hasColumns=false`，`scrollHeight 3543 > clientHeight 150`；按原型设计 scrolled 下 `cfi=null`（记录，不判失败）。
- `multi-rtl-paginated`：`direction=rtl`，`totalPages=28`，首翻 `scrollLeft=-300`（负方向），CFI 往返 27/27 通过，`prev()` 27→26。
- `vertical-paginated`：`writingMode=vertical-rl`，`totalPages=21`，首翻 `scrollTop=150`，CFI 往返 20/20 通过。
- `reflow-paginated` / `reflow-scrolled`（`enc-utf8` 单页）：总页数 1，属单页不适用翻页，记录 `note` 后按通过处理。
- `coder-rtl-ar-scrolled`（Coder 的 `rtl-ar.epub`）：`direction=rtl`、`totalPages=1`、`next()` 返回 false（未要求多页，故未计失败）——与下面 RTL scrolled 缺陷同源，作旁证。
- `v3fixed`：`hasColumnsInjection=false`、`totalPages=1`、`next()` 返回 false、`fixed={scale:0.125, left:100, top:0, hostWidth:300, hostHeight:150, bookWidth:800, bookHeight:1200}`、iframe `matrix(0.125, 0, 0, 0.125, 0, 0)` —— 固定版式走 viewport 缩放、无 CSS columns。

### 失败 1：`multi-rtl-scrolled` —— RTL 内容 scrolled 模式被按“横向溢出”处理，无法滚动

- **最小复现**：`open(v3-rtl.epub)` → `setFlow('scrolled')` → `currentLocation()`；再 `next()`。
- **预期**：`direction=rtl` 且 `writing-mode` 为默认水平横排时，块轴仍是纵向；`scrollHeight(3543) > clientHeight(150)` 应产生多页（≈24 页），`next()` 应向下推进。
- **实际**（`suite-v3.json` 的 `multi-rtl-scrolled`）：
  - `direction="rtl"`，`writingMode="horizontal-tb"`；
  - `totalPages=1`；`next()` 返回 `false`（`turns=1`），页序 `[]`；
  - 滚动几何 `scrollWidth=300, clientWidth=300, scrollHeight=3543, clientHeight=150, scrollX=0, scrollY=26`（内容明显纵向溢出却未识别）。
  - Coder 的 `rtl-ar.epub` 同样：`scrollHeight=1677, clientHeight=150` 但 `totalPages=1`、`next()=false`。
- **判断**：**实现缺陷**。`dist/web/reader-factory.js` 中 scrolled 位置计算使用 `height` 字段把 `rtl` 并入 `horizontal`（`const horizontal = vertical || rtl`），`next()/prev()` 在 scrolled 分支对 rtl 也按 `scrollLeft ± clientWidth` 处理；对 `horizontal-tb` 文本，RTL 只影响行内方向，块轴仍为纵向。RTL **paginated** 正常（见上），故缺陷限定于 scrolled 分支。

### 失败 2：`vertical-scrolled` —— 竖排 scrolled 的 `next()` 返回 true 但页面不前进

- **最小复现**：`open(v3-vertical.epub)` → `setFlow('scrolled')` → `currentLocation()`；再 `next()`。
- **预期**：`writing-mode: vertical-rl`、`scrollWidth=6238 > clientWidth=300`，`totalPages=21`，`next()` 应沿横向（负方向）推进页。
- **实际**：`totalPages=21` 初始正确，但 `next()` 返回 `true` 后 `scrollLeft` 仍为 0、`page` 仍为 0（`turns=1`，`stuckPageAt=0`，`pageSeq=[0]`，`firstTurnScrollLeft=0, firstTurnScrollTop=0`）。
- **判断**：**实现缺陷**。`vertical-rl` 在 Chromium 中溢出方向为负 scrollLeft（初始 0，向左增大为负值），`next()` 以 `s.scrollLeft + s.clientWidth` 判断与 `scrollTo(scrollLeft + clientWidth)` 递增，在负向滚动模型下 `scrollTo(+300)` 被钳回 0；`prev()` 的 `scrollLeft <= 1` 直接返回 false。paginated 竖排正常（见上）。

---

## 6. V4 选区几何与 selection 契约（Chromium，3 通过 / 2 失败）

### 6.1 几何：对 Coder 报告“border=6/scale=1.5 仍有 3px 误差”的独立判定

**判定：实现公式正确，3px 来自“未缩放边框”的探针假设，不是实现缺陷。**

- 合成矩阵（`verify/browser/checks.html` 的 `geometryScenario`，10 场景；`browser.json` → `browsers.chromium.geometry`）：iframe 置于 `host(scrollTop)>wrapper(scale)>iframe(border)`，对同一文本取 `Range.getClientRects()`，并与**非 iframe 的镜像元素**（同位置、同边框、同 `transform:scale`、同内部偏移、浏览器自身布局）的真值比较：
  - 公式 B = `iframeRect + (clientLeft + padding) * scale + contentRect * scale`（`computeViewTransform` 的实现公式）：10/10 场景误差 **0.00 px**（最大 `1.5e-6 px` 浮点舍入）。
  - 公式 A = `iframeRect + border + contentRect * scale`（假定边框不随 scale 缩放）：误差 = `border*(scale-1)`：`border-6-scale-1.5 → 3.00px`、`border-4-scale-1.5 → 2.00px`、`scale-0.85 → 0.60px`、`scale-1.25-border-6 → 1.50px`，其余 0.00px。
- 真实 reader（`enc-utf8`）：`transformForIframe` 矩阵 `[1,0,0,1,0,0]`，`toHostRects` 与独立真值（iframeRect + contentRect）误差 **0.00 px**；`hostPointToContentPoint` → `contentPointToHostPoint` 往返误差 **0 px**。
- 对照：Coder 的 `evidence/coder-browser-chromium/suite-v4.json` 中 `borderScaleTerm = border*(scale-1)` 也被 Coder 以“tolerance + borderScaleTerm”形式显式记录（如 `120,200,4,0.85` 的 `errorPx=0.60`、`borderScaleTerm=0.60`），与本独立结果一致。

### 6.2 失败项

- **失败 3：`setDirection-applies-rtl`**（契约偏差/选项未实现）
  - 复现：`reader.setDirection('rtl')` → 读 `iframe.contentDocument.documentElement` 的 `getComputedStyle().direction`。
  - 预期：`rtl`（`interfaces.draft.ts v1.2` 的 `setDirection(direction: Direction): Promise<void>` 为运行时方向切换）。
  - 实际：仍为 `ltr`。`dist/web/reader-factory.js` 的 `setDirection` 仅赋值 `_direction` 并 emit `rendition:layoutChanged`，未改写文档方向或重排。RTL **内容**（`dir="rtl"` 章节）的 paginated 行为正常（见 §5）。
- **失败 4：`selection-registerAction-contract`**（契约偏差/占位实现）
  - 复现：`Object.keys(reader.selection)`、`typeof reader.selection.registerAction`。
  - 预期：存在 `registerAction`（接口草案 v1.2 的 `SelectionContext`/动作注册）。
  - 实际：`keys = events,setEnabled,isOpen,open,close,dispose`，`registerAction=undefined`；`open()` 为返回 `false` 的占位实现。`selection-context-exists` 单独通过（对象存在）。

---

## 7. V5 高亮 A/B（Chromium，6 通过 / 1 失败）

- `cfi-from-range`：`cfiA = cfi-lite:/2/2|0:0`，`cfiB = cfi-lite:/2/2|0:4`（`cfi-lite` 格式，非标准 EPUB CFI）。
- **失败 5：`annotations-add-interface-draft-shape`**（契约偏差，抛非类型化 `TypeError`）
  - 复现：按 `interfaces.draft.ts v1.2` 的 `AnnotationInput` 调用 `reader.annotations.add({type:'highlight', cfiRange: cfiA, href:'chapter1.xhtml', text:'第一段', color:'#ff0'})`。
  - 预期：接受该输入，或至少返回/抛出明确 `ReaderError`。
  - 实际：`TypeError: ranges is not iterable (cannot read property undefined)` —— 原型 `annotations.add(input)` 期望 `{id, ranges:[Range], color, sectionIndex?, href?}`（`dist/web/reader-factory.js` `createAnnotations` 直接使用 `input.ranges`）。Coder 自己的 `suite-v5.json` 用 `ann-A/ann-B` 走的是原型形状。
- 原型形状下通过（证明渲染能力本身成立）：
  - `add-annotations-prototype-shape`：`{id:'hl-a', ranges:[rangeA]}`、`{id:'hl-b', ranges:[rangeB]}`；`renderer='css-highlight'`。
  - `css-highlight-registry`：`CSS.highlights.has('m0a-hl-a')=true`、`has('m0a-hl-b')=true`、`style[data-m0a-highlight]` 数量 2。
  - `dom-text-unchanged-after-add`：文本节点 2→2，拼接文本逐字相等（无 DOM 包裹）。
  - `remove-one-keeps-other`：删除 `hl-a` 后 list 仅剩 `hl-b`；`hasA=false, hasB=true`，节点数 2。
  - `hit-test`：命中 `hl-b` 矩形内返回 `hl-b`，外返回 `null`。
- 未覆盖：overlay 渲染器回退路径（Chromium `CSS.highlights` 可用，原型走 css-highlight；`OverlayRenderer` 代码存在，独立验证未在浏览器触发；Coder 套件有 overlay 用例，但不作为本报告证据）。

---

## 8. V6 能力矩阵（Node + Chromium；真机未验证）

`browser.json`（Chromium `147.0.7727.15`）与 `v6-node.json`（Node `v26.15.1`，ICU 78.3）：

| label | Node 支持 | Node 样本 | Chromium 支持 | Chromium 样本 |
|---|---|---|---|---|
| `utf-8` | 是 | 中 | 是 | 中 |
| `utf-16le` | 是 | 中 | 是 | A |
| `utf-16be` | 是 | 中 | 是 | A |
| `gbk` | 是 | 书名 | 是 | 书名 |
| `gb18030` | 是 | 𝄞（四字节） | 是 | 𝄞（四字节） |
| `big5` | 是 | 書名 | 是 | 書名 |
| `shift_jis` | 是 | 書名 | 是 | 書名 |
| `euc-jp` | 是 | 書名 | 是 | 書名 |
| `euc-kr` | 是 | 제목 | 是 | 제목 |
| `iso-8859-1` | 是 | €Ÿ（WHATWG windows-1252 映射） | 是 | €Ÿ |
| `windows-1252` | 是 | €Ÿ | 是 | €Ÿ |
| `windows-1251` | 是 | Аа | 是 | Аа |
| `x-unknown-enc` | 否（构造抛 RangeError） | — | 否（构造抛 RangeError） | — |

- Chromium DOM 能力：`CSS.highlights=true`、`Highlight` 构造器 `true`、`HighlightRegistry=true`；`pageErrors=[]`。
- Node 无 DOM/CSS，`CSS.highlights` 不适用（`v6-node.json` 记 `cssHighlights:false` 并标注）。
- **WebKit `26.4`（Playwright 1.59.1 `webkit-2272`，由 Coder 按用户授权联网补装；本脚本在二进制就绪后重试成功）**：
  - TextDecoder 矩阵与 Chromium 完全一致：12 个 label 全部支持，样本一致（`gb18030 → 𝄞`、`iso-8859-1/windows-1252 → €Ÿ`）；`x-unknown-enc` 构造抛 `RangeError: Bad value`；`pageErrors=[]`。
  - DOM 能力：`CSS.highlights=true`、`Highlight` 构造函数 `true`、`HighlightRegistry=true`（Safari 26.4 已支持 CSS Custom Highlight API）。
  - 几何矩阵（`browser.json` → `browsers.webkit.geometry`）：10 场景 `expectedB` 误差全部 **0.00px**（最大 `1.5e-6`）；`expectedA` 同样 `border-6/scale-1.5 → 3.00px`、`border-4/scale-1.5 → 2.00px`、`scale-0.85 → 0.60px`、`scale-1.25/border-6 → 1.50px` —— 与 Chromium 数值一致，证明 `(clientLeft+padding)*scale` 是两引擎共有的布局事实。
  - 套件（`suite-*-webkit.json`）：v2 6/6、v3 7/9、v3fixed 1/1、v4 3/5、v5 6/7。**失败项与 Chromium 完全相同**：
    - `multi-rtl-scrolled`（`direction=rtl`、`scrollHeight=3543 > clientHeight=150`、`totalPages=1`、`next()=false`）；
    - `vertical-scrolled`（`totalPages=21`、`next()` 后 `scrollLeft=0`、`page=0`）；
    - `setDirection-applies-rtl`（`direction=ltr`）；`selection-registerAction-contract`（`undefined`）；
    - `annotations-add-interface-draft-shape`（WebKit 错误文案为 `Spread syntax requires ...iterable not be null or undefined`，Chromium 为 `ranges is not iterable`，同一根因）。
    - 通过的差异细节：WebKit paginated 页数为 25（Chromium 28）、竖排 19（Chromium 21）——字体度量不同导致页数不同，但页序递增、CFI 往返 24/24、18/18 全部闭合；RTL paginated 首翻 `scrollLeft=-300`；fixed `scale=0.125`、`matrix(0.125,...)`、`hasColumns=false`；v5 原型形状 `renderer=css-highlight`、registry 命中、DOM 节点 2→2、hitTest 正确。
- **未验证（不计通过）**：真实 iOS Safari 两代设备；真实 App WebView（WKWebView 等）；真实双指 pinch 的 `VisualViewport`（仅桌面合成/几何公式覆盖）；旧引擎无 CSS Highlight 的 overlay 回退（WebKit 26.4 走的是 css-highlight 路径，未在旧 WebKit 触发 overlay 回退）。

---

## 9. V7 API 状态模型（运行断言 3 通过 + 1 info）

- `factory-methods`：`readerFactory.open=true`、`openBook=true`。
- `eventbus-readonly`：`hasEmit=false`（成员 `on,once,off,onAny,size` 等）。
- `dispose-idempotent`：并发调用两次均 `fulfilled`。
- API surface（info）：`dist/index.js` 导出包含 `openBook`、`readerFactory`、`decodeText/decodeXmlLike/...`、`parseZip/MiniZip`、`ReaderStateMachine/createEventBus`、geometry/columns/fixed/highlight 等；未导出 Coder 的 `scripts/` 内部模块。

契约漂移记录（原型可运行，但与接口草案不一致）：

- `currentLocation()` 返回**扁平** `{index, href, cfi, page, totalPages, percentage}`，而非 `RenderedLocation {start:{cfi,...}, end, atStart, atEnd}`；`cfi` 为 `cfi-lite:/...` 格式，scrolled 模式为 `null`（paginated 有值）。
- 错误类：V1 错误码/错误类断言全部通过（`RESOURCE_MISSING`、`DECODE_FAILED` 类等），`ReaderErrorImpl/toReaderError` 已导出。

---

## 10. 与 Coder 证据的差异

| 项 | Coder 证据（`evidence/coder-browser-chromium/`、`evidence/final-20261225/`） | 本次独立证据 | 差异说明 |
|---|---|---|---|
| Node V1/V7 | `evidence/independent-run/run.json`：pass 45 / info 1 | `run.json`：pass 45 / info 1 | 一致（同一独立 oracle；我重新执行得相同计数） |
| Chromium v2/v3/v4/v5 | 19/19、124/124、27/27、36/36，pageErrors 0 | 我的 28 项中 23 通过 / 5 失败 | 差异非覆盖冲突：我的新增/不同判据发现 Coder 套件未覆盖的 4 个契约漂移 + 2 个 scrolled 缺陷（Coder v3 仅覆盖 `rtl-ar-paginated` 与 `vertical-zh-paginated`，**未覆盖 RTL/竖排的 scrolled**） |
| V4 border+scale | Coder 以 `error<=2+borderScaleTerm` 记录（如 0.60 + 0.60） | 我的公式 B（实测 content-box 原点）与镜像真值 0.00px；公式 A 偏差 3.00px = border*(scale-1) | **结论一致**：实现公式正确，3px 是“边框未缩放”近似公式的差，不是实现 bug；Coder 文档中的“border*scale 记录”与我的独立推导吻合 |
| V5 注释 | Coder v5 用 `ann-A`/`ann-B`（原型 `{id,ranges}`） | 原型形状同样通过；另测接口草案 `{type,cfiRange,href,text}` 抛 `TypeError` | 我补充了接口草案形状的独立失败证据 |
| V7/位置形状 | Coder 套件未将扁平 `RenderedLocation` 记为失败 | 我记录为契约漂移（`hasNestedStart=false`、`flatShape=true`） | 需 Leader 判定原型是否允许简化 |
| WebKit | 此前启动失败（`webkit-2272/pw_run.sh` 不存在），exit 2；Coder 随后按用户授权补装并跑 Coder 自己的 WebKit 套件 | 补装后独立重跑：WebKit `26.4` 启动成功，几何 10/10（B=0.00px）、套件 28 项 23 通过 / 5 失败（失败项与 Chromium 相同） | Coder 的 WebKit 套件结果未作为本报告通过依据；本报告只采用独立 `run-browser.mjs --browser webkit` 的输出 |
| fixed-layout | Coder v3/v4 覆盖 fixed 缩放 | 独立 `v3fixed`：`hasColumnsInjection=false`、`totalPages=1`、`next()=false`、`scale=0.125`、矩阵 `matrix(0.125,...)` | 一致 |

---

## 11. 失败清单（最小复现、预期 vs 实际、归类）

| # | 用例 | 最小复现 | 预期 | 实际 | 归类 |
|---|---|---|---|---|---|
| F1 | `multi-rtl-scrolled` | `v3-rtl.epub` → `setFlow('scrolled')` → `currentLocation()` / `next()` | `totalPages≈24`、`next()` 向下推进 | `totalPages=1`、`next()=false`、`scrollHeight=3543 > clientHeight=150` 未识别；Coder `rtl-ar.epub` 同现象 | **生产缺陷**（`reader-factory` scrolled 分支把 `rtl` 并入 `horizontal`，按 `scrollLeft` 判断/滚动） |
| F2 | `vertical-scrolled` | `v3-vertical.epub` → `setFlow('scrolled')` → `next()` | `next()` 后 `scrollLeft` 负向变化、`page` 前进 | `next()` 返回 `true` 但 `scrollLeft=0`、`page=0`（`scrollWidth=6238 > clientWidth=300`）；`prev()` 首调即 false | **生产缺陷**（`next()/prev()` 未处理 `vertical-rl` 负向 `scrollLeft` 模型） |
| F3 | `setDirection-applies-rtl` | `reader.setDirection('rtl')` → 读文档 computed `direction` | `rtl` | `ltr`（仅存 `_direction` + emit 事件，未应用） | 契约偏差/选项占位（`interfaces.draft.ts` 为运行时切换） |
| F4 | `selection-registerAction-contract` | `typeof reader.selection.registerAction` | function | `undefined`（keys: `events,setEnabled,isOpen,open,close,dispose`） | 契约偏差/占位实现 |
| F5 | `annotations-add-interface-draft-shape` | `annotations.add({type:'highlight', cfiRange, href, text, color})` | 接受或抛类型化 `ReaderError` | 抛 `TypeError: ranges is not iterable` | 契约偏差（输入形状按原型 `{id,ranges}`；Coder v5 也按此形状） |

测试自身修正记录（非产品缺陷，已在本轮修复后重跑）：V3 初始 `reflow-*` 单页用例误把 `totalPages=1` 当失败（已改记“不适用”）；V4 初始镜像块级段落与 Range 行框字体不一致造成 156px 假失败（已改为 iframe 无变换真值 + 独立合成矩阵）；WebKit 缺二进制仅记录不伪装通过。

---

## 12. 未验证 / 降级项

1. **WebKit/Safari 引擎**：**已执行**（Playwright WebKit `26.4`，Safari 26 引擎桌面版）。此前因二进制缺失两次记 `launched:false`，Coder 按用户授权联网补装后第三次重跑成功；本报告未联网、未发起安装。注意：Playwright WebKit 不等于真机 Safari，见第 2 项。
2. **V6 真机**：两代 iOS Safari、真实 App WebView、真实 pinch-zoom 的 `VisualViewport`、旧 WebKit 无 CSS Highlight 的 overlay 回退——均未验证，按门禁要求不能计通过。
3. **V3 其他变体**：晚加载 `@font-face`、图片/表格/浮动元素、双页 spread、跨章双页、混合方向章节、固定版式多页，本独立套件未覆盖（Coder 套件部分覆盖，不作为本报告通过依据）。
4. **V5 overlay 回退**：未在浏览器独立触发（仅验证 CSS Highlight 路径 + `hitTest`）。
5. **文件系统/服务副作用**：全部在标准输出与 `verify/evidence/20261225-m0a-independent/` 内写入临时 fixture/证据；静态 HTTP 服务器仅监听 `127.0.0.1` 临时端口，运行结束即关闭；未修改 Coder 文件、未提交/推送、未联网、未派生 Agent。

---

## 13. 证据文件清单（`new-reader/m0a/verify/evidence/20261225-m0a-independent/`）

- `run.json` / `summary.txt` / `stdout.txt` — Node V1/V7 逐条预期与实际、计数
- `browser.json` — Chromium/WebKit 启动状态、TextDecoder 矩阵、CSS highlights、10 组几何场景（A/B 误差与原始矩形）、套件内嵌结果
- `browser.stdout.txt`、`browser-chromium-probes.png`、`browser-webkit-probes.png` — 浏览器运行输出与探针截图
- `suite-{v2,v3,v3fixed,v4,v5}-chromium.json`、`suite-{v2,v3,v3fixed,v4,v5}-webkit.json` — 每项检查的 pass/detail（JSON 含 CFI 序列、页序、滚动几何、矩阵、错误栈）
- `v6-node.json` / `v6-node.stdout.txt` — Node 26.15.1 TextDecoder 矩阵
- `REPORT.md` — 本报告

测试侧文件（仅 `verify/**`）：`verify/gen_fixtures.py`、`verify/gen_extra_fixtures.py`、`verify/selfcheck_fixtures.py`、`verify/oracle.json`、`verify/fixtures/*.epub`（含 `v3-multi/v3-rtl/v3-vertical`）、`verify/run-independent.mjs`、`verify/node_v6_probe.mjs`、`verify/browser/{checks.html,suites.html,run-browser.mjs}`、`verify/PLAN.md`。
