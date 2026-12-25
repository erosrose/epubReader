# M0a 第四轮独立复验报告（Tester，runId `20261225-m0a-reverify3`）

- 复验对象：Coder Round 4 改动后的工作区 dist（`dist/web/reader-factory.js` mtime `Dec 25 17:52:52`，`dist/highlight/css-highlight.js` 同；`src/web/reader-factory.ts` `17:52:38`；`ios-probe/v6-probe.mjs` `17:55:35`）与真机新探针结果 `evidence/ios-device/iphone17-ios27/{safari-csshl.json,wkwebview-csshl.json}`（`17:58`/`17:59`，Leader 侧采集）。
- 环境：Node `v26.15.1`；Playwright `1.59.1`；Chromium `147.0.7727.15`；WebKit `26.4`；macOS Darwin 25.6.0。临时静态服务仅绑定 `127.0.0.1` 临时端口，脚本退出前 `server.close()`。
- 白名单与只读声明：Tester 本轮仅新增 `verify/browser/run-round4.mjs`、在 `verify/browser/suites3.html` 增加 `scrolledSlowCase` / `window.__runScrolledSlowPath`，以及写入本目录 `verify/evidence/20261225-m0a-reverify3/**`。未改 `src/**`、`dist/**`、`ios-probe/**`、`docs/**`、`epubjs/**`、`scripts/**`、`fixtures/**`、Coder 的 evidence；未提交、未推送、未派生 Agent、未联网安装。旧 runId 报告 `20261225-m0a-independent`、`20261225-m0a-reverify`、`20261225-m0a-reverify2` 未改（`reverify2/REPORT.md` mtime 仍为 `17:43`）。

---

## 1. 结论摘要

**结论：建议放行（PASS）。**

上一轮（reverify2）唯一失败项 V3 `late-font-scrolled`（WebKit）已修复：Chromium 与 WebKit 两引擎均为 `pass:true` 且 `anchoredToAnchor:true`；第三轮全部补缺套件两引擎 18/18、15/15、13/13；完整回归（Node 45 pass / 1 info；浏览器每引擎 31/31）无回归；新增独立最小验证（scrolled 慢路径 `setFontSize` / theme 切换锚点保持）两引擎 1/1；本地 iOS 探针冒烟两引擎通过；Leader 重跑的真机两份新探针（`safari-csshl.json`、`wkwebview-csshl.json`）经 Tester 只读审计，与本地冒烟及 reverify2 的探针 bug 结论一致（旧 `hasRegistry:false` 系探针 `instanceof Map` 误判）。

| 验收项 | 状态 | 依据 |
|---|---|---|
| V1 独立 Node 回归 | **通过** | `run.json`：counts `{"pass":45,"info":1}`（唯一 info 为 `surface` 的 API 清单，非失败） |
| V2 打开/渲染/主题/sandbox | **通过** | `browser.json`：两引擎 v2 6/6 |
| V3 导航/滚动/方向/spread/fixed/晚加载字体/媒体 | **通过** | `run-browser` v3 9/9、v3fixed 1/1；`run-round3` v3x **18/18 ×2**（`late-font-scrolled` 两引擎 `anchoredToAnchor:true`） |
| V4 transform/direction/SelectionContext 契约 | **通过** | `run-browser` v4 6/6 ×2 |
| V5 标注/CSS Highlight + 强制 overlay 回退 | **通过** | `run-browser` v5 9/9 ×2；`run-round3` v5overlay **13/13 ×2** |
| V6 iOS 探针与真机证据 | **通过（桌面冒烟 + 真机 csshl 重跑审计）；真机 pinch 几何为“未验证（预期）”** | 本地冒烟 `probe-smoke-{chromium,webkit}.json`；真机 `safari-csshl.json`、`wkwebview-csshl.json` 审计见 §6 |
| V7 SelectionContext / AbortSignal / 异步 action / registerAction | **通过** | `run-round3` v7 **15/15 ×2**；`tsc -p tsconfig.type-tests.json --noEmit` RC=0（`tsconfig.json` 同 RC=0） |

无失败用例；无阻塞项。遗留观察与未验证项见 §7、§8（均不构成放行阻塞）。

---

## 2. 被测改动核对（只读）

1. `src/web/reader-factory.ts` → `dist/web/reader-factory.js`：
   - scrolled 下 `currentLocationFromState()` 返回视口顶部首个可见文本的 cfi-lite 锚点（`findScrolledAnchor`）并记录 `_scrolledAnchorOffset`（原为 `cfi:null`）。
   - `applyRendition(restoreCfi)` 拆出私有 `applyRenditionCore(restoreCfi, fast)`；`scheduleRemeasure()` 在 scrolled + reflowable 下走 `fast`（跳过稳定等待），公开路径 `applyRendition` 走慢路径并在 `if (restoreCfi && !fast)` 下下一帧按 extent 变化补一次恢复。
   - `keepOffset` 仅在 `restoreCfi === this._lastLocation?.cfi && this._scrolledAnchorOffset !== null` 时使用。
   - 证据：`suite-v3x-*` 的 `late-font-scrolled`、`suite-scrolled-slowpath-*` 行为结果与改动语义一致（下文）。
2. `ios-probe/v6-probe.mjs`：`hasRegistry` 改测 `CSS.highlights` 的 set/get/delete 方法并输出 `registryKind`；`pass = registered && removed && rects > 0`，`registeredByStyle` 仅诊断；仅 `pass` 失败时才走 overlay（`path:'overlay'`）。本地冒烟与真机重跑结果均显示 `path:'css-highlight'`。
3. `dist/highlight/css-highlight.js` mtime 与 reader-factory 同批（`17:52:52`）；`supportsCssHighlights(win) = typeof win.Highlight === 'function' && !!win.CSS?.highlights`，与 `HighlightRegistry` 非 Map 子类事实一致。

---

## 3. 命令与退出码

| # | 命令 | 真退出码 | 关键输出 | 证据 |
|---|---|---|---|---|
| 1 | `node verify/browser/run-round3.mjs --browser chromium --browser webkit --out "$(pwd)/verify/evidence/20261225-m0a-reverify3"` | **0** | chromium：v3x 18/18、v7 15/15、v5overlay 13/13；webkit：v3x 18/18、v7 15/15、v5overlay 13/13；pageErrors 均 0 | `round3-summary.json`、`suite-{v3x,v7,v5overlay}-{chromium,webkit}.json` |
| 2 | `node verify/browser/run-browser.mjs --browser chromium --browser webkit --out "$(pwd)/verify/evidence/20261225-m0a-reverify3"` | **0** | Chromium `147.0.7727.15` / WebKit `26.4` 均 `launched:true`、`pageErrors:[]`；每引擎 v2 6/6、v3 9/9、v3fixed 1/1、v4 6/6、v5 9/9（31/31） | `browser.json`、`browser-{chromium,webkit}-probes.png`、`suite-{v2,v3,v3fixed,v4,v5}-{chromium,webkit}.json` |
| 3 | `node verify/run-independent.mjs --dist "$(pwd)/dist" --out "$(pwd)/verify/evidence/20261225-m0a-reverify3"` | **0** | `counts: {"pass":45,"info":1}`；`summary.txt` 计 45 行 PASS、1 行 INFO | `run.json`、`summary.txt` |
| 4 | `node verify/browser/run-round4.mjs --browser chromium --browser webkit --out "$(pwd)/verify/evidence/20261225-m0a-reverify3"` | **0** | 两引擎 `scrolled-slowpath` 1/1、`probe-smoke` 1/1，pageErrors 0 | `round4-summary.json`、`suite-scrolled-slowpath-{chromium,webkit}.json`、`probe-smoke-{chromium,webkit}.json` |
| 5 | `./node_modules/.bin/tsc -p tsconfig.type-tests.json --noEmit` | **0** | 无输出（空） | 本轮直接执行确认 |
| 6 | `./node_modules/.bin/tsc -p tsconfig.json --noEmit` | **0** | 无输出 | 本轮直接执行确认 |

> 退出码由 `cmd >| file 2>&1; echo "RC=$?"` 直接取得（不经管道）。第 5/6 项本轮复跑结果均为 0（`/tmp/tsc-reverify3.txt` 0 字节、`/tmp/tsc-reverify3-main.txt` 0 字节）。

---

## 4. 计数总表

| 套件 | Chromium 147.0.7727.15 | WebKit 26.4 |
|---|---|---|
| v3x（Round 3 补缺） | **18/18** | **18/18** |
| v7 | **15/15** | **15/15** |
| v5overlay | **13/13** | **13/13** |
| v2 / v3 / v3fixed / v4 / v5 回归 | 6/6、9/9、1/1、6/6、9/9 = **31/31** | **31/31** |
| scrolled-slowpath（本轮新增） | **1/1** | **1/1** |
| probe-smoke（本轮新增） | **1/1** | **1/1** |
| pageErrors | 0（全部套件） | 0（全部套件） |

### 4.1 `late-font-scrolled`（上轮唯一失败项，本轮复验重点）

| 引擎 | 阶段 | loaded | layoutChanged | scrollBefore→After | anchorDrift | anchorVisible | anchoredToAnchor | totalPages | 结果 |
|---|---|---|---|---|---|---|---|---|---|
| Chromium | phase1 | true | true | 750→935 | 4px | true | **true** | 23→29 | PASS |
| Chromium | phase2 | true | true | 750→840 | 4px | true | **true** | 23→26 | PASS |
| WebKit | phase1 | true | true | 750→933 | 6px | true | **true** | 23→29 | PASS |
| WebKit | phase2 | true | true | 749→838 | 6px | true | **true** | 23→26 | PASS |

两引擎 phase1 的锚点段落均为 `lf3`（`anchorCfi: cfi-lite:/2/5|0:0`），`anchorTopBefore=13`，After `anchorRect.top` Chromium 17 / WebKit 19；与 reverify2 对比（WebKit 旧：scrollTop 冻结 750、锚点 top 13→202 移出视口、锚点变 `lf2`）已修复。`late-font-paginated` 两引擎仍 PASS（Chromium 22→32→29 页；WebKit 22→30→29 页，锚点 CFI 保持可见）。

---

## 5. 本轮任务逐项

### a. 第三轮脚本重跑（未覆盖 reverify2）
`round3-summary.json`：Chromium v3x 18/18、v7 15/15、v5overlay 13/13；WebKit v3x 18/18、v7 15/15、v5overlay 13/13；`failedNames: []`，`error: null`，`pageErrors: 0`；退出码 0。`late-font-scrolled` 两引擎 `pass:true` 且 `anchoredToAnchor:true`（§4.1）。其余 v3x 项（paginated 晚加载、图片/表格/浮动 media-paginated/media-scrolled、spread 矩阵、fixed）全 PASS；v5overlay 13/13（overlay 回退路径、几何、主题/重排/翻页跟随、命中、DOM/CFI 不变、remove 清理）；v7 15/15（含确定性 barrier 用例 `reason:'page-change'`）。

### b. 回归
- `run-browser.mjs`：两引擎 31/31、`pageErrors:[]`、退出码 0；v3 scrolled 用例（`multi-scrolled`、`multi-rtl-scrolled`、`vertical-scrolled`、`coder-rtl-ar-scrolled`）全 PASS。
- `run-independent.mjs`：`{"pass":45,"info":1}`、退出码 0，与上轮一致（无差异）。`INFO surface` 是 API 表面清单（非失败）。

### c. scrolled 下 `currentLocation().cfi` 从 `null` 变为非 `null` 的影响排查
- 全仓 grep（`verify/run-independent.mjs`、`verify/browser/{suites,suites3,checks}.html`）未发现任何 `cfi === null` / `cfi == null` 的断言；唯一相关代码是 `verify/browser/suites.html:155` 的注记：
  `if (c.flow === 'scrolled' && detail.cfi !== null) { detail.scrolledCfiNote = 'cfi null in scrolled mode (prototype design)'; }`
  ——它只在 `cfi` 非 null 时写一条**陈旧文案**注记，不参与 pass 判定（仅记录；`multi-scrolled`、`multi-rtl-scrolled`、`vertical-scrolled` 的 detail 中仍出现该注记；`coder-rtl-ar-scrolled`、`reflow-scrolled` 未出现）。**非失败，但文案已与实现不符**，建议后续（非本轮）由 Leader 决定是否清理，Tester 未改 Coder 断言逻辑之外的判定。
- 正向影响：scrolled 下 `roundTrip` 现在被收集并全部通过（两引擎一致）：`multi-scrolled` 23/23、`multi-rtl-scrolled` 23/23、`vertical-scrolled` 19/19、`coder-rtl-ar-scrolled` 10/10（`roundTripAllOk:true`、`roundTripFailures:[]`）；`reflow-scrolled`（单页）`roundTripCount:0/allOk:false` 属单页正常（`reflow-paginated` 同理有 note `single page: page-turn round-trip not applicable`）。
- scrolled 位置值：`multi-scrolled`/`multi-rtl-scrolled` `cfi-lite:/2/1|0:0`、`vertical-scrolled` Chromium `cfi-lite:/2/3|0:0`（WebKit `cfi-lite:/2/2|0:0`，系行末字形/断行差异，均 page 1）、`coder-rtl-ar-scrolled` `cfi-lite:/2/1|0:0`。
- v3x `media-scrolled` 两引擎 `cfiRoundTrip {count:7, ok:7, fail:[]}`；`displayAnchor.visible:true`、`displayHit:'mp10'`、`nextStep.moved:true`。
- v4 6 项（transform/direction/selection-context/registerAction）不依赖 scrolled cfi；v7 仅 paginated，不涉及；v5 9 项与 v5overlay 13 项不依赖；v2/v3fixed 不涉及。**未发现任何用例或行为因 cfi 非 null 而失败或不一致。**

### d. scrolled 慢路径独立最小验证（本轮新增，`scrolledSlowCase`，两引擎均跑）
场景：`openSized('v3-multi', { rendition: { flow: 'scrolled' } }, '/tester-fixtures', 360, 240)`，`next()`×3 后以视口顶部段落为锚点，依次执行 `themes.setFontSize(22)`（公开 `applyRendition` 慢路径）、`themes.select('dark')`、`display(loc0.cfi)`。结果两引擎一致且 PASS：
- `setFontSize(22)`：顶部段落 `第11段：独`（`cfi-lite:/2/12|0:0`）由 `top:-24, scrollTop 720` → `top:-35, scrollTop 1343`；`loc0` `{page:3}` → `locAfter {page:6, cfi 'cfi-lite:/2/12|0:16'(Chromium)/'...|0:17'(WebKit)}`；顶部块保持为同一段文本（`okA:true`）。
- `themes.select('dark')`：`top:-35, scrollTop 1343` 不变，`bg` = `rgb(27, 27, 27)`；`okB:true`。
- `display(loc0.cfi)`：回到顶部段落 `第11段：独`，`top:-40, scrollTop 1348`，`page:6`；`okC:true`。
- 观察：锚点段落本身在 `next()` 后位于视口上缘之上（`top:-24`/`-35`/`-40`，即该块部分可见、顶部被视口上沿裁切），因此 `topFn()` 找到的是“首个与视口相交的 `p`”。这反映 scrolled 定位是“锚点字符所在文本块顶部对齐到视口偏移”（保留 `_scrolledAnchorOffset`），属实现语义观察，非失败。

### e. 本地 iOS 探针冒烟（只读）与真机新结果审计
本地 `ios-probe/index.html?auto=1&mode=desktop-smoke&device=local-<engine>`（`run-round4.mjs`，POST 到内存 `/__result`，不写 `ios-probe/`，服务退出即关）：两引擎 `posted:true, pass:true`，`cssHighlights` 均为：
`{pass:true, hasCtor:true, hasRegistry:true, registryKind:'[object HighlightRegistry]', apiSupportsCssHighlights:true, registered:true, removed:true, registeredByStyle:'rgb(0, 0, 0)', rangeRects:1, path:'css-highlight', overlayFallback:null, error:null}`；
`textdecoder` native 14/17（`cp437/cp932/eucjp/x-unknown-enc`）、api 19/19；`render pass`（`sandbox:'allow-same-origin'`、`sandboxExactlyAllowSameOrigin:true`、`inBookScriptDidNotRun:true`、`textHash:'8476b4a8a1f330fc'`）；`encodedEpubs` `enc-gbk`/`enc-shift-jis` pass、`replacementCount:0`、`anchorFound:true`。`env.hasWKMessageHandlers:true`（桌面引擎也存在 `window.webkit.messageHandlers`，故仅记录不作 iOS 判据）。

---

## 6. V6 证据审计更新（真机新探针 `safari-csshl.json` / `wkwebview-csshl.json`）

Leader 已在真机重跑新探针（旧 `safari.json`、`wkwebview.json` 保留未覆盖；新文件生成于 `17:58`/`17:59`）；Tester 只读审计，未参与采集/构建/安装。

| 审计项 | `iphone17-ios27/safari-csshl.json` | `iphone17-ios27/wkwebview-csshl.json` |
|---|---|---|
| 来源/元数据 | `schema m0a-ios-device-probe/v1`、`mode safari`、`auto:true`、`pass:true`、`_remoteAddress 192.0.2.10`、`_device iphone17-ios27`、`_browser safari-csshl`、`_serverMode safari`；`env.href .../ios-probe/index.html?mode=safari&auto=1&device=iphone17-ios27&browser=safari-csshl`；`at 09:58:56.541Z` / `_receivedAt 09:58:56.415Z`（时钟偏移 ~126ms，与旧记录同性质） | `mode wkwebview`、`auto:true`、`pass:true`、`_remoteAddress 192.0.2.10`、`_device iphone17-ios27`、`_browser wkwebview-csshl`、`_serverMode wkwebview`；`env.href ...?mode=wkwebview&auto=1&device=iphone17-ios27&browser=wkwebview-csshl`；`at 09:59:24.843Z` / `_receivedAt 09:59:24.707Z`（偏移 ~136ms） |
| 设备/OS | UA `... iPhone OS 18_7 like Mac OS X ... Version/27.2 Mobile/15E148 Safari/604.1`（与旧 `safari.json` 一致）；geometry `before.vv` 402×714、dpr 3、screen 402×874 | UA `... iPhone OS 18_7 like Mac OS X ... Mobile/15E148`（无 Safari/Version 段，WKWebView）；geometry `before.vv` 402×778、dpr 3、screen 402×874 |
| **CSS Highlight（本轮重点，旧记录为 overlay/`hasRegistry:false`）** | `{hasCtor:true, hasRegistry:true, registryKind:'[object HighlightRegistry]', apiSupportsCssHighlights:true, registered:true, removed:true, registeredByStyle:'rgb(255, 255, 255)', rangeRects:1, path:'css-highlight', pass:true}`，`overlayFallback` 无 | 同上（`registeredByStyle:'rgb(255, 255, 255)'`、`rangeRects:1`、`path:'css-highlight'`、`pass:true`、无 overlayFallback） |
| TextDecoder | native 14/17（`cp437/cp932/eucjp/x-unknown-enc`）、api 19/19；`extra.fourByte '𠀀'` 正常；`extra.gbkFourByte {decoded:'\x80', codePoints:['80']}` 仍异常（与本地冒烟、旧设备记录一致，§7.3） | 同左 |
| 渲染沙箱/digest | `pass:true`、`sandbox:'allow-same-origin'`、`sandboxExactlyAllowSameOrigin:true`、`inBookScriptDidNotRun:true`、`pColor:'rgb(200, 30, 30)'`、`bgBlob:true`、`img {complete:true, naturalWidth:1}`、`digest.before {15,9,6,187, textHash:'8476b4a8a1f330fc', structureHash:'eaac1f600582cb62'}`、`sameTheme:true`、`sameFlow:true` | 同左，`structureHash:'40a00d26d31edddc'`（与 Safari/sim 的差异系 UA/引擎 DOM 细节，textHash 相同） |
| 编码样本 | `enc-gbk`（`gbk→gb18030`、`replacementCount:0`、`anchorFound:true`）、`enc-shift-jis`（`shift_jis`、0 替换、anchorFound）均 pass | 同左 |
| geometry/pinch | `auto:true` 自动运行不执行 pinch：`geometry.after:null`、`pinchObserved:null`；`before` 存在（`matrix [1,0,0,1,26,688.765625]`、`selectionHostRect {34,757.313,158,778.313}`）。**本轮 auto 重跑未复测 pinch**；pinch 证据仍以旧手动 `safari.json`（`pinchObserved:true`、after `scale 2.2656`）为准 | `after:null`、`pinchObserved:null`（WKWebView 无 pinch，预期） |

**审计结论**：
1. 旧记录中 `hasRegistry:false` 与 `apiSupportsCssHighlights:true` 的矛盾，已由探针修正解释并消除：新探针在真机 Safari 27.2 与真机 WKWebView 上均得到 `registryKind:'[object HighlightRegistry]'`、`registered:true`、`removed:true`、`path:'css-highlight'`。即真机 iOS 27 的 `CSS.highlights` **存在且可用**，dist `supportsCssHighlights()` 返回 true，走原生 CSS Highlight 路径（非 overlay）。旧 JSON 中的 `path:'overlay'` 是旧探针 `instanceof Map` 误判强制回退所致，不是产品能力缺失。
2. 真机新结果与本地冒烟一致（`hasRegistry:true`、`registered:true`、`removed:true`、`path:'css-highlight'`、`registryKind` 相同）；`registeredByStyle` 真机 `rgb(255, 255, 255)` / 桌面 `rgb(0, 0, 0)` 仅诊断字段（取决于默认高亮颜色/主题背景），不影响 `pass`。
3. `overlay` 回退路径的真机证据仅存在于旧 `safari.json`/`wkwebview.json`（旧探针强制走 overlay，正向证据仍有效：1 元素 1 rect、pass）；新探针不再在真机走 overlay，因此“真机上真实旧引擎（无 CSS Highlight）走 overlay”仍未在物理设备验证（由 Tester `v5overlay` 注入禁用模拟覆盖）。

---

## 7. 遗留观察 / 风险 / 未验证（均不阻塞本轮放行）

1. **真机 pinch 几何未在本轮新探针复测**：新 `safari-csshl.json` 为 `auto:true`，`geometry.after:null`、`pinchObserved:null`；旧手动 `safari.json` 的 pinch 记录仍有效但未重放；WKWebView 无 pinch（预期未验证）。真机证据为只读审计，Tester 未参与采集与安装。
2. **`suites.html` 陈旧注记**：`scrolledCfiNote: 'cfi null in scrolled mode (prototype design)'` 在 scrolled 且 `cfi !== null` 时仍写入 detail（`multi-scrolled`/`multi-rtl-scrolled`/`vertical-scrolled`），仅文案陈旧、不参与判定；建议后续清理文案（本轮未改断言/判定）。
3. **探针诊断字段 `extra.gbkFourByte`**：真机新旧、模拟器、本地冒烟一致返回 `{decoded:'\x80', codePoints:['80']}`（`gbk` 行 `rows` 正常 `中文测试`，api 19/19、pass:true）；属探针 vector/诊断缺口，不影响 `pass`，未修复。
4. **慢路径验证范围**：`scrolledSlowCase` 使用单一夹具（`v3-multi`、360×240、`p` 段落锚点、`setFontSize(22)`/`themes.select('dark')`/`display(loc0.cfi)`），未覆盖图片/表格/跨章 scrolled 重排、不同字号（缩小字号）、RTL/竖排 scrolled 的慢路径；`display(loc0.cfi)` 后锚点 `top=-40`（块部分在视口上方），为 scrolled 锚点偏移语义观察，非失败。
5. **V5 overlay 真机未验证**：仅 Tester `suites3.html` 注入禁用 `Highlight`/`CSS.highlights` 的 host 下验证 13/13；真实无 CSS Highlight 旧引擎（物理旧 iOS）未验证；overlay 与 iframe 多级非整数 `scale` 叠加未覆盖。
6. **晚加载字体范围**：`late-font` 仅覆盖单章 `late-font-real.epub` 的 `FontFace` 注入；图片/表格晚加载（`img` 异步解码）的 remeasure 未单独覆盖。
7. 设备 JSON 中 `at` 晚于 `_receivedAt` ~126–136ms，为设备/服务器时钟偏移，不影响结论（记录备审计）。
8. `xcrun devicectl list devices` 本轮未重新查询；真机证据文件由 Leader/Coder 侧采集，Tester 无法复核物理设备在线状态与真机构建/安装/信任过程。

---

## 8. 证据文件（`verify/evidence/20261225-m0a-reverify3/`）

- 回归：`run.json`、`summary.txt`、`browser.json`、`browser-{chromium,webkit}-probes.png`、`suite-{v2,v3,v3fixed,v4,v5}-{chromium,webkit}.json`
- 第三轮补缺：`suite-{v3x,v7,v5overlay}-{chromium,webkit}.json`、`round3-summary.json`
- 本轮新增验证：`suite-scrolled-slowpath-{chromium,webkit}.json`、`probe-smoke-{chromium,webkit}.json`、`round4-summary.json`
- 套件源码（Tester 侧）：`verify/browser/suites3.html`（新增 `scrolledSlowCase` / `__runScrolledSlowPath`）、`verify/browser/run-round4.mjs`、`verify/browser/run-round3.mjs`、`verify/browser/run-browser.mjs`
- 真机只读审计：`evidence/ios-device/iphone17-ios27/{safari-csshl.json,wkwebview-csshl.json}`（新）；`evidence/ios-device/iphone17-ios27/{safari.json,wkwebview.json}`、`evidence/ios-device/ios18-sim/{ios-safari-sim.json,wkwebview-sim.json}`（旧，保留）
- 旧 runId 报告（保留未改）：`verify/evidence/20261225-m0a-independent/REPORT.md`、`verify/evidence/20261225-m0a-reverify/REPORT.md`、`verify/evidence/20261225-m0a-reverify2/REPORT.md`

---

*Tester，2026-12-25，runId `20261225-m0a-reverify3`。本报告所有数字来自本轮实际执行产物与本目录 JSON；真机新探针为只读审计。*
