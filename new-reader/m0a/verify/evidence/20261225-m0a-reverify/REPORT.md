# M0a 可行性门禁（V1–V7）独立复验报告（Tester，修复后）

- **runId**：`20261225-m0a-reverify`
- **日期**：2026-12-25
- **工作区**：`/Users/<redacted>/workbench/workspace/products/ebookReader/new-reader/m0a`
- **被测版本**：Coder 修复 5 项后重建的 `dist/`（`dist/web/reader-factory.js` mtime `2026-12-25 16:24:44`）；非 git 仓库，无 commit 可引用
- **运行环境**：macOS Darwin 25.6.0；Node `v26.15.1`（ICU 78.3）；Chromium `147.0.7727.15`；WebKit `26.4`（Playwright `webkit-2272`，由 Coder 按用户授权补装，本次仅复用，未联网）
- **写入范围**：仅 `new-reader/m0a/verify/**`；旧 runId `20261225-m0a-independent` 全部文件未改动；Coder 的 `src/ dist/ browser/ scripts/ tests/ fixtures/ evidence/`、`docs/`、`epubjs/` 未修改
- **验证方法**：与首次验证相同的独立命令、独立 fixture/oracle、独立断言；`verify/browser/suites.html` 仅在本轮把 V5 的接口草案形状从“抛错即记录”升级为“接受 + 注册 + 可移除 + DOM 不变”的正向断言，并新增 `setDirection-restores-ltr` 回环用例（均为 Tester 侧文件，不影响产品）

---

## 1. 结论摘要

| 门禁项 | 独立结论 | 依据 |
|---|---|---|
| V1 编码闭环（E-1401~E-1408） | **通过** | 36 fixture / 42 run 全通过（与首次一致） |
| V2 原生渲染纵切 | **通过** | Chromium 6/6、WebKit 6/6 |
| V3 分页矩阵（含 fixed） | **通过** | Chromium 9/9 + fixed 1/1；WebKit 9/9 + fixed 1/1；两处 scrolled 缺陷已修复并复验 |
| V4 选区几何 + selection 契约 | **通过** | 几何 10/10 场景双引擎 0.00px（B 公式）；`setDirection('rtl')` 生效、`ltr` 可恢复；`selection.registerAction` 已存在 |
| V5 高亮 A/B | **通过** | Chromium 9/9、WebKit 9/9：接口草案 `AnnotationInput` 与原型形状均接受、CSS Highlight 注册/移除/hitTest/DOM 文本不变 |
| V6 真机与能力 | **阻塞（引擎能力通过，真机未验证）** | Node/Chromium/WebKit `26.4` label 矩阵与 `CSS.highlights` 通过；两代 iOS Safari 真机 / 真实 App WebView / 真实 pinch 未验证 |
| V7 API 状态模型 | **通过** | factory、EventBus 无 `emit`、`dispose` 双调用 resolve；扁平 `currentLocation` 经 Leader 裁定 M0a 阶段允许 |

**门禁结论：5 项修复全部通过独立复验；V1–V5、V7 通过；V6 桌面引擎能力通过，真机项仍按 `milestone-plan-v1.md §3.0` 未验证。综合：M0a 门禁“代码面通过、V6 真机项有条件”**——V1~V5、V7 可判通过，V6 仅完成 Node/Chromium/WebKit 桌面引擎能力验证，真机项未验证不计通过。建议由 Leader 确认是否以“V6 桌面引擎能力 + 真机缺口记录”放行 M0a，或补充真机验证后再关闭 V6。

---

## 2. 命令与退出码

| # | 命令 | 退出码 | 关键输出 | 证据 |
|---|---|---|---|---|
| 1 | `node verify/run-independent.mjs --dist "$(pwd)/dist" --out "$(pwd)/verify/evidence/20261225-m0a-reverify"` | 0 | `counts: {"pass":45,"info":1}`（V1 42 + V7 3 pass，1 info，fail 0） | `run.json`、`summary.txt`、`stdout.txt` |
| 2 | `node verify/browser/run-browser.mjs --browser chromium --browser webkit --out "$(pwd)/verify/evidence/20261225-m0a-reverify"` | 0 | Chromium `147.0.7727.15` 与 WebKit `26.4` 均 `launched:true`、`pageErrors=[]`；各 10 组几何场景 + 5 个套件全通过 | `browser.json`、`browser.stdout.txt`、`browser-{chromium,webkit}-probes.png`、`suite-{v2,v3,v3fixed,v4,v5}-{chromium,webkit}.json` |

---

## 3. 计数（复验）

| 套件 | Chromium 147 | WebKit 26.4 |
|---|---|---|
| Node V1（36 fixture / 42 run） | 42/42 通过 | — |
| Node V7（+1 info） | 3 通过 / 1 info | — |
| 几何矩阵（10 场景） | 10/10 通过；B 最大误差 `1.5e-6 px` | 10/10 通过；B 最大误差 `3.1e-6 px` |
| v2 | 6/6 | 6/6 |
| v3 | 9/9 | 9/9 |
| v3fixed | 1/1 | 1/1 |
| v4 | 6/6 | 6/6 |
| v5 | 9/9 | 9/9 |
| 浏览器合计 | 31/31（pageErrors 0） | 31/31（pageErrors 0） |

> 注：本轮 v4 由 5 项增至 6 项（新增 `setDirection-restores-ltr`）、v5 由 7 项增至 9 项（接口草案形状拆为“接受/注册/移除”3 个正向断言），均为 Tester 侧强化，非产品变化。

---

## 4. 5 项修复前后对比（对照旧报告 `verify/evidence/20261225-m0a-independent/REPORT.md`）

| # | 用例 | 修复前（`20261225-m0a-independent`） | 修复后（`20261225-m0a-reverify`） | 结论 |
|---|---|---|---|---|
| 1 | `multi-rtl-scrolled` | 两引擎均 FAIL：`direction=rtl`、`scrollHeight=3543 > clientHeight=150` 但 `totalPages=1`、`next()=false`、`scrollY` 不动；Coder `rtl-ar.epub` 同现象（`totalPages=1`） | 两引擎均 PASS：`totalPages=24`、`next()` 推进 24 页（`scrollY 26→3393`）、页序 `[1..23]` 递增；Coder `rtl-ar.epub` 由 `totalPages=1` 变为 `12` 页并可翻页（`next()` 11 次，`scrollY 34→1527`） | **已修复**（RTL 水平横排不再并入横向滚动） |
| 2 | `vertical-scrolled` | 两引擎均 FAIL：`totalPages=21` 但 `next()` 返回 true 后 `scrollLeft=0`、`page=0`（`stuckPageAt=0`） | 两引擎均 PASS：首翻 `scrollLeft=-538`（Chromium）/-537（WebKit），`next()` 共推进 20 步，`scrollX 0→-5938`，页序 `[2,3,4,...]` 递增 | **已修复**（vertical-rl 负向 scrollLeft 符号） |
| 3 | `setDirection-applies-rtl` | 两引擎均 FAIL：`setDirection('rtl')` 后文档 computed `direction=ltr` | 两引擎均 PASS：`setDirection('rtl')` 后 `direction=rtl`；新增回环 `setDirection-restores-ltr` 也 PASS（`ltr`） | **已修复** |
| 4 | `selection-registerAction-contract` | 两引擎均 FAIL：`registerAction=undefined`（keys `events,setEnabled,isOpen,open,close,dispose`） | 两引擎均 PASS：`keys=events,setEnabled,isOpen,open,close,registerAction,unregisterAction,listActions,dispose`，`registerAction/unregisterAction/listActions` 均为 `function` | **已修复**（对象提供方法；本轮未做动作菜单交互的端到端验证，见 §6） |
| 5 | `annotations-add-interface-draft-shape` | 两引擎均 FAIL：按接口草案 `AnnotationInput {type,cfiRange,href,text,color}` 调用抛 `TypeError`（Chromium `ranges is not iterable`，WebKit `Spread syntax requires ...iterable not be null or undefined`） | 两引擎均 PASS：接受并返回 `id=ann-64b38b85`、`listed=true`、`ranges=1`、`type=highlight`、`cfiRange=cfi-lite:/2/2\|0:0`、`domTextUnchanged=true`；`CSS.highlights.has('m0a-ann-64b38b85')=true`；`remove(id)` 后 `removed=true`、节点数 2；原型形状 `{id,ranges}` 仍正常（`hl-a/hl-b`、renderer=`css-highlight`、registry 命中、DOM 文本 2→2、移除 A 保留 B、hitTest 命中） | **已修复** |

> 修复前 5 项在 Chromium 与 WebKit 的失败指纹一致（旧报告 §10/§11）；修复后两引擎结果也一致，均无 pageErrors。

---

## 5. 其他回归项（与首次一致）

- V1（42 run）：`enc-utf8 / enc-utf8-bom / utf-16le-bom / utf-16be-bom / gbk / gb18030 / big5 / shift-jis / euc-jp / euc-kr / iso-8859-1 / windows-1252 / html-meta-charset / html-meta-http-equiv` 全过；`enc-iso-c1`、`conflict-bom-*`、`nodecl-gbk`、`override-*`、`css-late-charset`、`css-bom-utf8`、`utf32*-bom`、`invalid-*`、`decl-*`、6 个 ZIP 用例全部按 oracle 通过（`run.json`）。
- V7：`readerFactory.open=true`、`openBook=true`；EventBus 无 `emit`；`dispose` 双调用 `fulfilled`。
- 几何矩阵（双引擎）：`expectedB` 全 0.00px；`expectedA` 偏差仍为 `border*(scale-1)`（`border-6/scale-1.5 → 3.00px` 等），Leader 已裁定为探针近似、非实现缺陷；`reader-transform-vs-truth` 双引擎 0.00px，`transform-inverse-roundtrip` 0。
- v3 通过项：`multi-paginated`（Chromium 28 页 / WebKit 25 页，CFI 往返 27/27 与 24/24）、`multi-scrolled`（24 页）、`multi-rtl-paginated`（首翻 `scrollLeft=-300`，往返全过）、`vertical-paginated`（21/19 页，往返 20/20 与 18/18）、`coder-rtl-ar-scrolled`（修复后 12 页正常翻页）、`reflow-*`（单页不适用）。
- v3fixed：两引擎 `hasColumnsInjection=false`、`totalPages=1`、`next()=false`、`scale=0.125`、`matrix(0.125,0,0,0.125,0,0)`。
- V6 能力（复验）：Node 26.15.1、Chromium 147、WebKit 26.4 的 12 个 TextDecoder label 支持与样本一致（`gb18030 → 𝄞`、`iso-8859-1/windows-1252 → €Ÿ`），`x-unknown-enc` 三者均抛 RangeError；Chromium/WebKit `CSS.highlights=true`、`Highlight` 构造函数 `true`、`HighlightRegistry=true`。

---

## 6. 未验证 / 残余风险（不计通过）

1. **V6 真机**：两代 iOS Safari 真机、真实 App WebView（WKWebView 等）、真实双指 pinch 的 `VisualViewport`、旧引擎无 CSS Highlight 的 overlay 回退——本机无设备，未验证；按 `milestone-plan-v1.md §3.0` 不可计为通过。Playwright WebKit `26.4` 为桌面引擎近似，不等同于 iOS Safari。
2. `selection.registerAction` 本轮仅验证“存在且为 function”（`registerAction/unregisterAction/listActions`），未做动作注册后选中菜单点击的端到端交互；若门禁要求 SelectionContext 行为完整，需补交互用例。
3. `setDirection('rtl')` 仅验证文档 computed direction 生效与可恢复；未验证运行时从 ltr 切到 rtl 后的分页/翻页方向重排（RTL 内容的 paginated 已在 v3 `multi-rtl-paginated` 覆盖）。
4. V5 overlay 回退路径未在浏览器独立触发（双引擎均走 css-highlight）。
5. V3 的晚加载字体、图片/表格/浮动元素、双页 spread、跨章双页、混合方向章节未在本独立套件覆盖。
6. Leader 已裁定允许/可接受项（本报告不再计为失败）：V4 border 3px 为探针近似；`currentLocation` 扁平结构 M0a 阶段允许；`zip-gbk-legacy` 每路径 warning 可接受。

---

## 7. 证据文件（`verify/evidence/20261225-m0a-reverify/`）

`REPORT.md`、`run.json`、`summary.txt`、`stdout.txt`、`browser.json`、`browser.stdout.txt`、`browser-chromium-probes.png`、`browser-webkit-probes.png`、`suite-{v2,v3,v3fixed,v4,v5}-chromium.json`、`suite-{v2,v3,v3fixed,v4,v5}-webkit.json`。

旧 runId 报告（保留未改）：`verify/evidence/20261225-m0a-independent/REPORT.md`。
