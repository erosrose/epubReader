# M0a 独立验证计划（Tester）

> 写入范围仅 `new-reader/m0a/verify/**`；Coder 的 `src/dist/fixtures/tests/scripts/evidence` 全部只读。
> 原则：不读取 Coder 的 fixtures/expected，不复用其断言。所有期望值由 `gen_fixtures.py` 独立计算（Python 3.14 stdlib + WHATWG windows-1252 表）。
> 状态：阶段 1 完成；阶段 2 待 Coder `dist` 与 playwright 就绪后执行出证。

## 0. 命令

```
# 1) 生成独立 fixture 与 oracle（阶段 1，已执行）
python3 -I verify/gen_fixtures.py --out verify/fixtures --oracle verify/oracle.json
# 2) 自检（已执行，exit 0）
python3 -I verify/selfcheck_fixtures.py --fixtures verify/fixtures --oracle verify/oracle.json
# 3) 阶段 2：对 Coder 的 dist 跑公开导出（V1 编码 + V7 状态模型）
node verify/run-independent.mjs --dist new-reader/m0a/dist --out verify/evidence/<runId>
# 4) 阶段 2：浏览器探针（需 Coder 已安装 playwright）
node verify/browser/run-browser.mjs --browser chromium --browser webkit --out verify/evidence/<runId>
```

退出码：V1/V7 有 fail 即 exit 1；浏览器探针缺 playwright 为 exit 2。

## 1. V1 编码闭环（E-1401~E-1408）

用例 = `oracle.json` 的 36 个 fixture × 每个 run；独立断言只走公开导出 `openBook(source, options)`（或 `readerFactory.openBook`）。

| 组 | fixture | 输入 | 预期 | 失败判据 |
|---|---|---|---|---|
| 正常 | `enc-utf8`、`enc-utf8-bom`、`enc-utf16le-bom`、`enc-utf16be-bom`、`enc-gbk`、`enc-gb18030`、`enc-big5`、`enc-shift-jis`、`enc-euc-jp`、`enc-euc-kr`、`enc-iso-8859-1`、`enc-windows-1252`、`html-meta-charset`、`html-meta-http-equiv` | 全书 OPF/NCX/XHTML/CSS 用该编码 | 成功；title/toc/正文/CSS 文本匹配；无 U+FFFD；`encodings[path]` 的 declared/codec/source 命中 | 标题/目录乱码；U+FFFD；source 判错 |
| 边界 | `enc-iso-c1` | ISO-8859-1 含 0x80–0x9F 全 32 字节 | codec 为 `iso-8859-1` 或 `windows-1252`，对应严格或 WHATWG 映射之一 | 出现 U+FFFD 或映射都不是 |
| 边界 | `enc-gb18030` | GB18030 四字节 𝄞(94 32 be 34)、U+10FFFF、U+0081 | 正文逐字匹配 | 四字节被截断/替换 |
| 边界 | `conflict-bom-utf8-decl-gbk`、`conflict-bom-utf16le-decl-gbk` | BOM 与声明冲突 | BOM 胜出，source=bom，warnings≥1 | 按声明乱码或无告警 |
| 边界 | `nodecl-utf8`、`nodecl-gbk` | 无声明 | utf-8 走 default；gbk 默认严格失败，`defaultEncoding:gbk` 成功 | gbk 被静默按 utf-8 接受 |
| 边界 | `override-priority`、`override-beats-bom` | `encodingOverrides` | source=override 且优先于声明/BOM；标题为 cp1252 解出的 mojibake、无 U+FFFD | override 不生效 |
| 边界 | `css-late-charset`、`css-bom-utf8` | @charset 在空白后 / BOM+@charset | 字体名仍正确；解码后不含原 `@charset` | @charset 未剥离或字体名乱码 |
| 失败 | `utf32le-bom`、`utf32be-bom` | UTF-32 BOM | 不得按 UTF-16 解码；错误或成功带 warning 且 codec 非 utf-16 | codec 落在 utf-16 |
| 失败 | `invalid-gbk`、`invalid-utf8`、`decl-utf8-actually-gbk`、`decl-utf8-gbk-bytes` | 章节非法字节或声明错配 | 严格：抛 `DECODE_FAILED/OPEN_FAILED` 类错误；lenient：U+FFFD + replacementCount≥1 + warnings≥1 | 严格下静默产生 U+FFFD |
| 失败 | `decl-unknown-label` | 未知 label | 错误或 warning 可观察 | 无任何诊断 |
| ZIP | `zip-bit11`、`zip-7075-valid`、`zip-7075-badcrc`、`zip-cp437-legacy`、`zip-gbk-legacy`、`zip-utf8-nobit11` | 原始文件名字节/flags/0x7075 extra | bit11→UTF-8；0x7075 CRC 通过才用；CP437 默认；GBK 仅 `zipNameFallback:gbk` 且带告警 | CRC 错仍用 0x7075；CP437 误解碰巧匹配 manifest |

证据：`verify/evidence/<runId>/run.json`（逐 fixture×run 的 status/expected/actual）；fixture 哈希见 `verify/fixtures/manifest.json` 与 `oracle.json.sha256`。

已知可测性缺口：
- `EncodingDiagnostic` 无 zip 文件名诊断字段，ZIP 名只能从 `summary.manifest` 间接观察，无法逐文件名断言。
- 无 UTF-8 的 `zipNameFallback` 选项；`zip-utf8-nobit11` 只能按「告警+不匹配」判。
- `source` 枚举缺 `probe`，V6 probe 无 API 出口，只能外部记录。

## 2. V2 原生渲染纵切（E-1501~E-1503）

- 用例：`enc-utf8` 单章 → `readerFactory.open({source, container})` → iframe 内 `root` 的文本节点数与文本与源 XHTML 完全一致；`setFlow('paginated'|'scrolled')`、`themes.select` 前后各快照一次。
- 预期：节点数、文本逐字相等。
- 失败判据：节点数或任意文本变化。
- 证据：`v2-dom/{before,after}.json` + `screenshot.png`。
- 缺口：需读取 `ContentHandle.root`（受限高级接口）。

## 3. V3 分页矩阵（E-1504、B2）

- 用例：竖排(`writing-mode: vertical-rl`)、LTR/RTL、`setFlow('paginated'|'scrolled')`、晚加载 `@font-face`、图片/表格/浮动元素章节、fixed-layout。
- 每格：`display(cfi)` → `next()` → `prev()` 往返；`getRange(cfi).getClientRects()` 落在当前列（页）边界内；页数与容器几何一致。
- fixed-layout：走 viewport 缩放路径，不得出现 CSS columns。
- 失败判据：CFI 往返不闭合；页边界越界；fixed-layout 出现 columns。
- 证据：`v3-pagination/matrix.json` + 每格截图 + `rendition:layoutChanged` 事件序列。
- 缺口：fixed-layout「不走 columns」无直接 API 字段，只能由计算样式/截图判读，建议实现给出显式信号。

## 4. V4 选区几何（E-102、B1）

- 用例：`verify/browser/checks.html` 的 `probeSelection(hostScroll, iframeScroll, border, scale)` 已实现 border/宿主滚动/iframe 内滚动/父级 scale 的独立期望计算；阶段 2 扩展 VisualViewport、双栏、竖排、fixed-layout。
- 预期：菜单锚点（`SelectionContext.anchorPoint`/`boundingBox`，host-client）与 `expectedHostRects` 误差 ≤ 2 CSS px；不得重复加 iframe 内 scroll（典型错误偏差 = scrollTop/scrollLeft）。
- 失败判据：误差 > 2px；偏差等于 scroll 值。
- 证据：`browser.json` 的 `selectionGeometry` + 断言 JSON。
- 缺口：VisualViewport 在桌面模拟器无法真实 pinch，需标注近似。

## 5. V5 高亮 A/B（E-505、B3）

- 用例：同章加 A、B 两个部分重叠高亮（CSS Highlight 与 Range overlay 各一次）→ 删 A → B 仍命中；切主题/改字号/重排后仍命中；`hitTest(ContentPoint)` 正确。
- 预期：正文文本节点数与 CFI 不变；两渲染器一致；hitTest 正确。
- 失败判据：节点数变化；删 A 影响 B；重排漂移；hitTest 错。
- 证据：`v5-highlight/{before,after,hitTest}.json`；`browser.json.highlight` 记录 `CSS.highlights` 支持。
- 缺口：旧 WebKit 无 CSS Highlight 时需 overlay，需 `--browser webkit` 实跑。

## 6. V6 真机与能力（B5）

- 本机可做：`run-browser.mjs` 逐 label `TextDecoder` probe（chromium/webkit）+ 本机 Safari 26.6.2 + iOS 18.2/18.5 模拟器。
- 真实两代 iOS Safari 真机 + 实际 App WebView：本机无设备，记阻塞/未验证，不计通过。
- 证据措辞：`browser.json` 记录浏览器/版本/逐 label 支持；真机项单独列「未验证（缺真机）」。
- 缺口：不支持 label 的受控 fallback 断言信号未定义（warnings 文案或专用事件），需 Leader/Expert 定义。

## 7. V7 API 状态模型（B6）

- 运行断言（`run-independent.mjs --only v7`）：`readerFactory.open/openBook` 存在；EventBus 无 `emit`；`dispose` 双调用均 resolve；`openBook` 后 `summary/navigation` 必有值；错误用 `ReaderError.code`。
- 类型测试不采用 Coder 的 `tsconfig.type-tests.json` 结果作为证据；以 `dist` 导出面 + 运行时行为独立断言。
- 失败判据：导出缺失、暴露 emit、dispose 抛错、ABORTED/DISPOSED 未实现。
- 证据：`run.json` 的 V7 结果 + `apiSurface`。

## 8. 阶段 1 完成项

- 文件：`verify/gen_fixtures.py`、`verify/selfcheck_fixtures.py`、`verify/oracle.json`、`verify/fixtures/*.epub`(36) + `manifest.json`、`verify/run-independent.mjs`、`verify/browser/checks.html`、`verify/browser/run-browser.mjs`、`verify/PLAN.md`。
- 自检：`selfcheck_fixtures.py` exit 0（36/36）。
- 阶段 2 待跑：`dist` 的 V1/V7、playwright 就绪后的 browser probe、V2~V5 浏览器用例（脚本已备）。
