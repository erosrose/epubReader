# M0a 第三轮独立复验报告（Tester，Round 4 dist 补缺 + V6 真机证据审计）

- **runId**：`20261225-m0a-reverify2`
- **日期**：2026-12-25
- **工作区**：`/Users/<redacted>/workbench/workspace/products/ebookReader/new-reader/m0a`（非 git 仓库，无 commit 可引用）
- **被测版本**：Round 4 `dist/`（`dist/web/reader-factory.js` mtime `2026-12-25 16:57:46`，本轮运行前后未变）
- **运行环境**：macOS Darwin 25.6.0；Node `v26.15.1`（ICU 78.3）；Playwright `1.59.1`；Chromium `147.0.7727.15`；WebKit `26.4`（复用 Coder 已装 `webkit-2272`，未联网）
- **写入范围**：仅 `verify/**`（新增 `verify/browser/suites3.html`、`verify/browser/run-round3.mjs`、`verify/fixtures/fonts-late-{a,b}.ttf` 及本目录证据）。未改 `src/ scripts/ docs/ epubjs/ ios-probe/`、Coder `dist/ browser/ tests/ fixtures/ evidence/`；旧 runId 报告（`20261225-m0a-independent`、`20261225-m0a-reverify`）未改
- **独立性说明**：所有断言为 Tester 自写（`suites3.html` + `run-round3.mjs`），不使用 Coder 套件结果作为证据；Coder JSON 仅作对照（§6）。

---

## 1. 结论摘要

| 项 | 结论 | 依据 |
|---|---|---|
| 1 回归（Node + 浏览器双引擎） | **通过** | Node RC=0 `{"pass":45,"info":1}`；浏览器 RC=0 双引擎 31/31 |
| 2a V3 晚加载字体 | **部分通过** | 两引擎 paginated 两阶段（到达 + 替换）页数更新且锚点 CFI 保持在视口内；Chromium scrolled 通过，**WebKit scrolled 失败**（见 §3.1） |
| 2b V3 图片/表格/浮动（paginated + scrolled） | **通过** | 两引擎均通过；无溢出、CFI 往返、命中 |
| 2c V3 spread 矩阵 + fixed 不走 columns | **通过** | 两引擎 27 项真值表 + 10 场景 + 奇数末 spread + fixed + 非法参数 |
| 3 V5 强制禁用 CSS Highlight → overlay 端到端 | **通过** | 两引擎 13/13：renderer=overlay、几何 0px、主题/重排/翻页跟随、命中、DOM/CFI 不变、remove 清理 |
| 4 V7 SelectionContext / AbortSignal / 异步 action / registerAction | **通过（Chromium）**；**通过（WebKit）** | 两引擎 15/15；含确定性 barrier 用例（reason `page-change` 精确断言）；类型测试 RC=0 |
| 5 V6 证据审计 | **桌面/模拟器证据自洽；真机 Safari（含 pinch）与真机 WKWebView 已审；真机 WKWebView 的 pinch 语义未验证** | 四份 JSON 审计见 §5；发现 2 处探针内部不一致 + 1 处物理不一致 |
| 6 发现/缺口 | **单列**（§4） | 不得据此放行；未改实现 |

**门禁建议**：回归项与 V5 overlay、V7 行为、V3 的 paginated/spread/media 均可判 **通过**；V3 补缺中 **`late-font-scrolled` WebKit 分支失败** 属“待 Leader 判定（产品行为 vs 测试期望）”的阻塞项；V6 真机 WKWebView 证据已补齐，但其“无 pinch”语义属预期未验证。**综合：不建议在 `late-font-scrolled` WebKit 失败未裁定前给无条件放行。**

---

## 2. 命令与退出码

| # | 命令 | 真退出码 | 关键输出 | 证据 |
|---|---|---|---|---|
| 1 | `node verify/run-independent.mjs --dist "$(pwd)/dist" --out "$(pwd)/verify/evidence/20261225-m0a-reverify2"` | **0** | `counts: {"pass":45,"info":1}` | `run.json`、`summary.txt`、`stdout.txt` |
| 2 | `node verify/browser/run-browser.mjs --browser chromium --browser webkit --out "$(pwd)/verify/evidence/20261225-m0a-reverify2"` | **0** | Chromium `147.0.7727.15` / WebKit `26.4` 均 `launched:true`、`pageErrors=[]`；各 10 场景几何 B 误差 0.00px（A 偏差为已裁定的 border*(scale−1) 探针近似） | `browser.json`、`browser.stdout.txt`、`browser-{chromium,webkit}-probes.png`、`suite-{v2,v3,v3fixed,v4,v5}-{chromium,webkit}.json` |
| 3 | `node verify/browser/run-round3.mjs --browser chromium --browser webkit --out "$(pwd)/verify/evidence/20261225-m0a-reverify2"` | **1** | chromium v3x 18/18、v7 15/15、v5overlay 13/13；webkit v3x 17/18（`late-font-scrolled` FAIL）、v7 15/15、v5overlay 13/13；pageErrors 均 0 | `suite-{v3x,v7,v5overlay}-{chromium,webkit}.json`、`round3-summary.json` |
| 4 | `./node_modules/.bin/tsc -p tsconfig.type-tests.json --noEmit` | **0** | 无输出（类型测试通过） | `/tmp/tsc.txt`（空） |

> 退出码为直接 `cmd >file 2>&1; echo "RC=$?"` 获取（不经管道）。

---

## 3. 计数（补缺套件）

| 套件 | Chromium 147 | WebKit 26.4 |
|---|---|---|
| v3x | **18/18** | **17/18**（1 FAIL：`late-font-scrolled`） |
| v7 | **15/15** | **15/15** |
| v5overlay | **13/13** | **13/13** |
| pageErrors | 0 / 0 / 0 | 0 / 0 / 0 |

回归（`run-browser.mjs`）：v2 6/6、v3 9/9、v3fixed 1/1、v4 6/6、v5 9/9，Chromium 与 WebKit 均一致，pageErrors 0。

### 3.1 v3x 明细

- **late-font-paginated（两引擎 PASS）**：`late-font-real.epub` 无 @font-face；`FontFace('M0aLate', 字节)` 经 `doc.fonts.add/add` 注入。phase1（Courier New）：Chromium 22→32 页 / WebKit 22→30 页，`anchorCfi` 可见；phase2 删除 face 后注入 Arial Black：Chromium 32→29 / WebKit 30→29，锚点仍可见。
- **late-font-scrolled（Chromium PASS，WebKit FAIL）**：两引擎布局签名都变化（`300x3348 → 300x4204`，phase2 `300x3348 → 300x3776`），`totalPages` 也更新（23→29，29→26）。**差异在阅读位置保持**：
  - Chromium：`scrollTop 750→935`（phase1）/`750→840`（phase2），锚点段落 `lf3` 仍为视口顶部段落（`anchorDrift=4px`，`anchorVisible=true`）→ 通过。
  - WebKit：`scrollTop 750→750`（**未跟随锚点**，`scrollHeld=true`），但锚点 `lf3` 的 rect 从 `top=13` 变为 `top=202`（phase1）与 `top=108`（phase2），**phase1 已移出 150px 高视口**（`anchorVisible=false`），顶部段落变成 `lf2`。即“页数已更新、锚点 CFI 未保持”。
  - 证据：`suite-v3x-webkit.json` 中 `late-font-scrolled.detail`（`topParagraphAfter:"lf2"`, `anchorRect{top:202}`, `anchorVisible:false`, `anchorDrift:189`）。最小复现：`late-font-scrolled` 用例（`suites3.html:130` `lateFontCase` → `lateFontPhase`）。
- **media-paginated（两引擎 PASS）**：`media.epub`：img-no-size 320×320、img-sized 120×60、table 545×278 7 行、floats 90×90/90×70；31 个块全在 `[0,5600]` 内，`overflowPages=0`，`verticalOverflow=0`，翻页序列 0..9，CFI 往返 10/10，命中 10/10。
- **media-scrolled（两引擎 PASS）**：`scrollHeight 3631 > clientHeight 300`、`scrollWidth 560 = clientWidth`，块不超宽，CFI 往返（7 个块）全过，`next()` 使 `scrollTop` 增加。
- **spread 真值表（27/27）**：`resolveTwoPageSpread / spreadCountOf / spreadPhysicalStart / spreadPagesOf / spreadForPhysicalPage` 纯函数与 Tester 独立 oracle 一致。
- **spread 场景（两引擎 PASS）**：`none-wide`（900×600 单页）、`auto-wide`（min 800：5 物理列/3 spreads/两页 450px）、`auto-narrow`（700×600 单页）、`landscape-wide/tall`（900×600 两页 / 600×900 单页）、`portrait-tall/wide`（600×900 两页 / 900×600 单页）、`both-narrow`（360×600：11 列/6 spreads）、`rtl-two-page`（`axis=horizontal-rtl`，首 spread page 0）、`single-page`（`enc-utf8`：totalPages 1、next false）、`odd-last-spread`（P=5 → 末 spread 物理起点 3 = P−2）。均校验 `prev()` 在封面返回 false、page 序列与 `spreadPhysicalStart` 一致、末页 next false。
- **fixed-spread-both-no-columns（PASS）**：`hasColumnsInjection=false`、`pagination=null`、`totalPages=1`、`columnWidth/columnCount=auto`、`iframeTransform=matrix(0.5,0,0,0.5,0,0)`、`next()=false`、`setSpread('none')` 后仍 fixed。
- **setSpread-invalid-args（PASS）**：`'diagonal'`、`0`、`-5` 均 `UNSUPPORTED_FORMAT`。

### 3.2 v5overlay 明细（两引擎一致，13/13）

强制关闭方式：在 `page.addInitScript` 包装 `Document.prototype.createElement`，对 iframe 元素劫持 `contentWindow` getter：`delete w.Highlight` + `Object.defineProperty(w,'Highlight',{value:undefined})` + `Object.defineProperty(w.CSS,'highlights',{value:undefined})`（host `window` 仍保有 `Highlight`/`CSS.highlights`）。实测 `iframeHasHighlight:"undefined", iframeHasRegistry:false, hostHasHighlight:"function", hostHasRegistry:true`。

- `renderer-is-overlay`：`reader.annotations.renderer === 'overlay'`。
- `overlay-add-shows-elements`：接口草案 `{type:'highlight',cfiRange, href, text, color}` → `id=ann-64b38b85`、overlay 1 元素、`style[data-m0a-highlight]` 0 个（未走 CSS Highlight）、几何与 `reader.annotations.get(id).ranges[0]` 的预期盒误差 0px。
- **注意**：草案形状存储的 range 是 `expandRangeForCfi(cfiRange)` 的 **1 字符 range**（`storedText="第"`），不是 4 字符显示范围；hitTest 仅在该 1 字符内命中（第 4 字符处 `lastCharHit=null`）——记录为行为特征（非失败）。
- `overlay-after-theme-switch`：`themes.select('dark')` 后 overlay 仍 1 元素误差 0、DOM digest/CFI 不变、bg `rgb(27,27,27)`。
- `overlay-after-reflow`：`setFontSize(26)`：Chromium total 11→28、WebKit 11→25；overlay 几何误差 0、digest/CFI 不变。
- `overlay-after-page-turn`：`display(cfiB)` 到第 24（Chromium）/21（WebKit）页，B 1 元素（误差 0）、A 被裁剪为 0；digest 不变。`overlay-hit-test-after-turn`：命中 `ov-b`。
- `overlay-remove` / `overlay-clean-after-remove-all`：移除后 overlay 0 元素、list 空。

### 3.3 v7 明细（两引擎一致，15/15）

- `selection-surface`：keys `close,context,dispose,events,invoke,isOpen,listActions,open,registerAction,setEnabled,unregisterAction`。
- `selection-context-created-with-fields`：`id=sel-0-1`、`revision=1`、`text=第05段`、`cfiRange=cfi-lite:/2/6|0:0..cfi-lite:/2/6|0:4`、`signal` 为 AbortSignal 且 `aborted=false`、`isAlive()=true`、`range()` 返回 Range、`anchor.href` 与 `currentLocation().href` 一致、`anchor.sectionIndex=spine-0`、`flow=paginated`、`layout=reflowable`、`hitTestAt/clear` 为函数。
- `invalidate-on-page-turn-signal-and-stale-ctx`：abort 计数 1、`signal.aborted=true`、`isAlive()=false`、`range()=null`、`hitTestAt()=null`、事件 `{id, reason:'page-change'}`、`context=null`、再次 `next()` 不重复 abort、stale ctx `clear()` 不抛。
- `invalidate-on-reflow`（`setFontSize(20)`）：abort、`reason='page-change'`。
- `invalidate-on-native-selection-clear`（`removeAllRanges()`）：abort、`reason='selection-clear'`。
- `replaced-selection-invalidates-old`：旧 ctx abort、事件 `selection-clear`、新 ctx `sel-0-5` 文本 `第12段`、revision 递增、native 选区保留。
- `registerAction-replace-unregister-listActions`：`null`/空 id/无 label/数字 label/重复 id 无 replace → 均 `UNSUPPORTED_FORMAT`；`replace:true` 替换；旧 handle `dispose()` 不删替换后的注册；`unregisterAction` 清空；顺序 `[b1,b2]`；handle.dispose 后 `[b2]`；未知 unregister 无害。
- `invoke-runs-with-live-context`：`open()=true/isOpen=true`；未知 action `UNSUPPORTED_FORMAT`；`run` 收到的 `ctx` 与 `ctx4` 同一对象，字段 `text=第09段`、`signal.aborted=false`、`isAlive()=true`、`flow=paginated`、`layout=reflowable`、`range().toString()=第09段`；selectionBus `selection:action:invoke`；`menu:open{source:'selection'}` → `menu:close{reason:'action'}`；结束后 `isOpen=false`。
- `async-action-invalidated-by-navigation-deterministic`（新增，Tester 侧 barrier）：`opened=true`、`rec.called=1 & same=true & aliveStart=true & abortedStart=false & abortedDuring=true & abortedEnd=true & aliveEnd=false`、trace `{nHeldBefore:1, nBeforeNext:1, ctxBeforeNext:'sel-0-8', nextRet:true, invReasonAtReturnOfNext:'page-change', nAfterNext:0}`、事件序 `menu:open → action:invoke → clear → invalidated/page-change → change → menu:close/page-change`；失效后无 `menu:open`（`closeOnRun:false` 不重发）、无 `menu:close/action`、无 `selection:action:*`；`isOpen=false/context=null`。
- `async-action-invalidated-by-navigation`（无 barrier 对照）：单次运行观察到 `next()` 前已由轮询以 `selection-clear` 失效（事件序 `menu:open → action:invoke → clear → invalidated/selection-clear → change → menu:close/selection-clear → change → clear → invalidated/page-change`）；action 仍被 abort、菜单关闭，断言为 reason ∈ {page-change, selection-clear} 且无 action 菜单；确定性分类由上一用例断言。（原因分析见 §4 观察项）
- `async-action-navigation-unbarriered-no-action-menu`：同一对照，失效 `reason=page-change`、无 `menu:close/action`、`isOpen=false`。
- `async-action-alive-runs-to-completion`：`closeOnRun:false` 存活完成后 `menu:open` 共 2 次、`isOpen=true`、`aliveAfterRun=true`。
- `action-error-is-reported-not-thrown`：`selection:action:error`（`actionId='boom'`, `errorMsg='boom-err'`），`invoke` 不抛；菜单 `close/action`；二次校验一致。
- `no-selection-open-false-invoke-aborted`：无选区 `open()=false`、`invoke` → `ABORTED`。
- `dispose-invalidates-context-and-clears-actions`：`signal.aborted=true`、`isAlive()=false`、事件 `reason='dispose'`、`context=null`、`listActions()=[]`。

---

## 4. 新发现缺陷 / 证据缺口（单列，未改实现、未放行）

1. **【实现/行为缺陷，待 Leader 判定】V3 `late-font-scrolled`（WebKit）阅读位置未保持**：晚加载字体导致滚动布局重排后，WebKit 下 `scrollTop` 冻结在 750（Chromium 会由 750 跟随到 935），锚点段落 `lf3` 从视口 `top=13` 被推到 `top=202`，**完全移出 150px 视口**，视口顶部变为 `lf2`。`totalPages` 已更新（23→29），即“页数更新 ✓、锚点保持 ✗”。Chromium 同行通过。证据：`suite-v3x-webkit.json` `late-font-scrolled.detail`。最小复现：`run-round3.mjs` 的 v3x 套件 `late-font-scrolled`（`lateFontPhase` 以锚点段落 `getBoundingClientRect().top` drift ≤ 行高+8 判定）。**未确认是产品缺陷还是 WebKit 异步重排时序**：两引擎均加载了同一 `FontFace` 且 `doc.fonts.status` 均 `loaded`；WebKit 的 `applyRendition(restoreCfi)` 在 scrolled 分支用 `targetRangeForCfi(cfi)` — 而 scrolled 的 `currentLocation().cfi` **为 `null`**（`currentLocationFromState` scrolled 分支返回 `cfi:null`），因此 `restoreCfi` 为空、不会执行 `scrollScrolledTo` 恢复锚点。这解释了 WebKit 的 `scrollTop` 冻结；Chromium 的 scrollTop 变化更可能是引擎对 scroll anchoring 的默认行为，而非产品恢复。按此读法，**产品在 scrolled 下对晚加载字体不做锚点恢复，是跨引擎共同的缺口**，Chromium 仅因引擎自带 scroll anchoring 而“看起来通过”。建议 Leader 将“scrolled 下晚加载字体锚点保持”作为 V3 待修项（修复方向提示，非本次修改：`applyRendition` scrolled 分支需要在 `restoreCfi` 为 null 时使用可用的滚动锚点，如 `_lastLocation` 的 page/scroll 位置或记录锚点 CFI）。
2. **【探针内部不一致】V6 `cssHighlights.apiSupportsCssHighlights`**：四份设备/模拟器 JSON 中该字段均为 `true`，但同记录 `hasRegistry:false`，且 dist `supportsCssHighlights(win) = !!win && typeof win.Highlight === 'function' && !!win.CSS?.highlights` 对 `hasRegistry:false` 应返回 `false`。探针 `path:"overlay"`、`pass:true`、`overlayFallback:{elements:1,rects:1}` 说明实际走了 overlay 回退（正向证据有效），但 `apiSupportsCssHighlights:true` 与 `hasRegistry:false` 字面矛盾。可能来源：探针在 `hasRegistry`（`CSS.highlights instanceof Map`，要求 Map 实例——iOS Safari 的 HighlightRegistry 可能不是 `instanceof Map`）与 `supportsCssHighlights` 判定口径不同。建议 Coder 统一口径并说明，避免审计时误读。
3. **【探针字段异常】V6 `textdecoder.extra.gbkFourByte`**：`{decoded:"", codePoints:["80"]}` —— 返回了 U+0080 控制字符而非预期四字节字符（或应走 gb18030 四字节映射）；四份 JSON 一致，`rows` 中 `gbk` 行 `apiDecoded="中文测试"` 正常。属探针向量/断言缺口（未影响 `pass`）。
4. **【物理/几何不一致，需说明】**：真机 Safari `after-pinch` 的 VisualViewport `{scale:2.2656, width:177, height:333}`：`177×2.2656≈401.0`≈innerWidth 402（一致），但 `333×2.2656≈754.4` 与 `innerHeight 714` 不一致（若按 `714/2.2656≈315` 预期，实际 333，差 18）；且 `pinchObserved:true` 的 `after` 中 `layoutAnchor/visualAnchor/backToLayout/anchorRoundTripError` 均为 `null`（pinch 后未计算锚点往返），`before` 时 `selectionHostRect.top=737 > innerHeight 714`（在首屏外）。作为观察记录，需 Coder/Expert 说明是否为 iOS 27 行为或探针采集时点问题。
5. **【时钟】** 真机 Safari `at 09:25:58.163Z` 晚于服务器 `_receivedAt 09:25:57.993Z`（约 170ms），属设备/服务器时钟偏移，不影响结论；记录以备审计。
6. **【探针覆盖缺口（预期）】** 真机 WKWebView `geometry.after:null`、`pinchObserved:null`（WKWebView 无 pinch，预期）——pinch 语义未验证；模拟器两份同样 `after:null/pinchObserved:null`。
7. **【Tester 侧测试修正说明，非产品失败】**（1）V5 overlay 初版用 4 字符显示 range 的中心做 hitTest/几何期望，而实现存储 1 字符 `expandRangeForCfi` range → 改为与 `annotations.get(id).ranges[0]` 对比后通过；并记录了“草案形状只高亮/命中首字符”的行为特征。（2）V7 初版 `async-action` 误把 `selection:menu/*` 监听到主 bus（实际在 `reader.selection.events`）→ 已改；无 barrier 用例在 `next()` 前发生竞态（首次失效 reason=`selection-clear`），因此新增确定性 barrier 用例断言 `page-change`，原用例改为接受两种 reason 且仍断言 abort/无菜单更新。（3）`lateFontPhase` 初版锚点用“首个相交段落”，已改为“视口顶部段落（阅读位置）”，并等待布局签名稳定后再取 after 快照。（4）WebKit `range.getClientRects()` 无 `.at()` → 用索引。
8. **【未验证】** 真机 WKWebView 的 pinch/VisualViewport 几何（无 API，预期未验证）；iOS 18.5 模拟器 UA 自报 `18_2`（UA 版本串滞后，记录）；`xcrun devicectl list devices` 当前仅列模拟器（iPad 10th、iPhone 16/16 Pro/16e/SE 3rd，均 shutdown；Apple Watch connecting），**无物理 iPhone 连接**，无法复核真机在线；设备证据文件 mtime：`safari.json` 17:25、`wkwebview.json` 17:34（由 Coder/Leader 侧采集，Tester 未参与采集与构建）。
9. **【Coder 证据对照】**：`evidence/node-probe.json` 的 `total 17/passed 17`（是 V6 Node 探针 17 行，**非** unit 131 计数；unit 131 未在本 JSON 中体现）；`evidence/coder-browser-{chromium,webkit}/suite-{v3,v5,v7}.json` 为 207/55/47 全 pass（仅对照，未采信）。其与 Tester 套件无直接可比性（断言集不同）。

---

## 5. V6 证据审计（逐份，逐项“已验证 / 未验证”）

审计对象：`evidence/ios-device/iphone17-ios27/safari.json`（17:25，真机 Safari）、`evidence/ios-device/iphone17-ios27/wkwebview.json`（17:34，真机 M0aProbe WKWebView）、`evidence/ios-device/ios18-sim/ios-safari-sim.json`、`evidence/ios-device/ios18-sim/wkwebview-sim.json`；附 `_screens/safari1..5.png`（17:08–17:16，1206×2622，未逐帧像素审计）。

### 5.1 真机 Safari（`iphone17-ios27/safari.json`）

| 审计项 | 结论 | 数据/依据 |
|---|---|---|
| 来源与元数据 | **已验证（自洽）** | `schema m0a-ios-device-probe/v1`；`mode safari`；`auto:false`（手动提交）；`pass:true`；`_remoteAddress 192.0.2.10`（LAN 设备）；`_device iphone17-ios27`；`_browser safari`；`env.href` 指向 `192.0.2.10:61864/ios-probe/index.html?mode=safari&device=iphone17-ios27&browser=safari` |
| 设备/OS | **已验证（UA 自述）** | UA `... iPhone; CPU iPhone OS 18_7 like Mac OS X ... Version/27.2 Mobile/15E148 Safari/604.1`（WebKit 指纹版本 27.2，OS 兼容串 18_7）；`screen 402×874`、`dpr 3`、`inner 402×714`、`maxTouchPoints 5`、`touchSupport true`、`visualViewportPresent true` |
| 真实 pinch | **已验证（观察字段，非重放）** | `geometry.pinchObserved:true`；`before.vv.scale 1 → after.vv.scale 2.2656`；`after.vv {width:177,height:333,offsetLeft:131,offsetTop:214}`；`visibleRect {131,214,308,547}` |
| 变换/几何一致性 | **已验证（before/after 各自自洽）** | before `matrix [1,0,0,1,26,668.765625]`：`selectionHostRect {34,737.313,158,758.313}` = `26+8`、`668.765625+68.547` ✓；after `matrix [1,0,0,1,-105,474.765625]`：`selectionHostRect {-97,543.313,27,564.313}` = `-105+8`、`474.765625+68.547` ✓；before 时 `anchorRoundTripError:0`（`layoutAnchor=visualAnchor=backToLayout={96,747.8125}`）；after 锚点字段 `null`（见 §4.4） |
| CSS Highlight 判定 | **已验证（overlay 路径）** | `cssHighlights {hasCtor:true, hasRegistry:false, apiSupportsCssHighlights:true, path:"overlay", overlayFallback:{elements:1,rects:1}, pass:true}`；`env.hasHighlight:true`、`env.hasHighlightRegistry:true` 与 `hasRegistry:false` 口径不一致（§4.2）；实际走 overlay 并渲染 1 元素 1 rect 为正向证据 |
| TextDecoder label 矩阵 | **已验证（与桌面引擎差异记录）** | native `14/17`（`cp437/cp932/eucjp/x-unknown-enc` 报 `Bad value`——iOS WebKit 缺少这些别名，探针注释已说明）；api `19/19`（`cp437→cp437` fallback、`cp932→shift_jis`、`eucjp→euc-jp`、`iso-8859-1→windows-1252`、`gbk→gb18030`、`gb2312→gb18030`、`x-sjis/ks_c_5601-1987` 别名正确、`x-unknown-enc→UnsupportedEncodingError`）；extra：`fourByte "𠀀"`、`iso0x80 strictIso`/`windows1252 "€"` 正常，`gbkFourByte {decoded:"", codePoints:["80"]}` 异常（§4.3） |
| 渲染沙箱与 DOM digest | **已验证** | `sandbox:"allow-same-origin"`、`sandboxExactlyAllowSameOrigin:true`、`sandboxNoScripts:true`、`inBookScriptRan:{parent:"undefined",win:"undefined"}`、`inBookScriptDidNotRun:true`、`pColor:"rgb(200,30,30)"`、`publisherCss:true`、`bgBlob:true`（blob:http://192.0.2.10:61864/...）、`img {complete:true,naturalWidth:1}`、`selfClosingSpanText:true`、`digest.before {nodeCount:15, elementCount:9, textNodeCount:6, textLength:187, textHash:"8476b4a8a1f330fc", structureHash:"c44684d9bba0f8c7"}`、`sameTheme:true`、`sameFlow:true`、`flowChanged:"scrolled"` |
| 编码样本 | **已验证** | `enc-gbk`：`title "编码样本 GBK 中文测试"`、`declared gbk`、`codec gb18030`、`source xml-decl`、`replacementCount 0`、`anchorFound true`；`enc-shift-jis`：`declared shift_jis/codec shift_jis`、`title "エンコーディング見本 Shift_JIS 日本語"`、`replacementCount 0`、`anchorFound true`；均 pass |

### 5.2 真机 WKWebView（`iphone17-ios27/wkwebview.json`，新纳入）

审计对象为 iPhone 17（iOS 27.2.1）上 Coder 自己的 M0aProbe WKWebView App 采集，`auto:true` 自动提交。构建/安装/信任过程（据 Leader/用户说明，**本次未复核**）：`DEVELOPMENT_TEAM=REDACTEDTEAM xcodebuild ... -allowProvisioningUpdates -allowProvisioningDeviceRegistration build` 成功 → `devicectl install app` 成功 → 用户在手机“设置→通用→VPN与设备管理”信任开发者 → `devicectl device process launch <UDID> com.ebookreader.m0aprobe --url '<URL>'` 首次因未信任失败、信任后成功；无凭据输入、未改签名配置。

| 审计项 | 结论 | 数据/依据 |
|---|---|---|
| 来源与元数据 | **已验证（自洽）** | `mode wkwebview`、`auto:true`、`pass:true`、`_remoteAddress 192.0.2.10`、`_device iphone17-ios27`、`_browser wkwebview`、`_serverMode wkwebview`、`at 09:34:05.062Z` / `_receivedAt 09:34:04.874Z`（时钟偏移 ~188ms）; `env.href .../ios-probe/index.html?mode=wkwebview&auto=1&device=iphone17-ios27&browser=wkwebview` |
| 设备/OS | **已验证（与 Safari 记录一致）** | UA `Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148`（无 Safari/Version 段，符合 WKWebView）；`platform iPhone`、`dpr 3`、`screen 402×874`（与 Safari 一致）、`inner 402×778`（WKWebView 无 Safari 工具条，比 Safari 的 714 高 64）、`maxTouchPoints 5`、`touchSupport true`、`hasWKMessageHandlers true`、`visualViewportPresent true` |
| CSS Highlight 判定 | **已验证（overlay 路径）** | 同 Safari：`hasCtor:true, hasRegistry:false, apiSupportsCssHighlights:true, path:"overlay", overlayFallback:{elements:1,rects:1}, pass:true`；`env.hasHighlight:true/hasHighlightRegistry:true`（§4.2 口径不一致同样存在） |
| TextDecoder label 矩阵 | **已验证** | native `14/17`（同上 4 个 Bad value）；api `19/19`；extra 同 Safari（`gbkFourByte` 空见 §4.3） |
| 渲染沙箱与 DOM digest | **已验证** | `sandbox:"allow-same-origin"`、`sandboxExactlyAllowSameOrigin:true`、`sandboxNoScripts:true`、`inBookScriptRan {parent:"undefined",win:"undefined"}`、`inBookScriptDidNotRun:true`、`pColor rgb(200,30,30)`、`publisherCss:true`、`bgBlob:true`（blob:http://192.0.2.10:64597/...）、`img {complete:true,naturalWidth:1}`、`selfClosingSpanText:true`、`digest.before {15,9,6,187,textHash "8476b4a8a1f330fc", structureHash "c8c7de627f7bbf10"}`（textHash 与 Safari/sim 同；structureHash 因 UA/引擎 DOM 细节不同而不同）、`sameTheme:true`、`sameFlow:true`、`flowChanged:"scrolled"` |
| 编码样本 | **已验证** | 同 Safari：`enc-gbk`（`gb18030/xml-decl`、0 替换、anchorFound）、`enc-shift-jis` 均 pass |
| geometry / pinch | **未验证（预期）** | `geometry.after:null`、`pinchObserved:null`；`before` 有（`vv.scale 1`、`402×778`、`matrix [1,0,0,1,26,688.765625]`、`selectionHostRect {34,757.313,158,778.313}`、`visibleRect {0,0,402,778}`、`anchorRoundTripError:null`）。WKWebView 无 pinch，不能据此判失败 |

### 5.3 模拟器（`ios18-sim/ios-safari-sim.json`、`ios18-sim/wkwebview-sim.json`）

- 两份均 `pass:true`、`auto:true`、`_remoteAddress 127.0.0.1`；UA 均自报 `iPhone OS 18_2 ...`（**UA 版本串滞后于任务说明的 iOS 18.5 模拟器**，记录）；`hasHighlight/hasHighlightRegistry/hasWKMessageHandlers` 均 true；Safari 模拟器 `inner 393×659`、WKWebView 模拟器 `inner 393×759`（差 100px，符合无工具条）。
- `textdecoder` native 14/17、api 19/19（同真机，4 个 Bad value）；`cssHighlights` 同上（path overlay、1 元素 1 rect、`apiSupportsCssHighlights:true` 矛盾同 §4.2）；`render` pass（`structureHash` 分别 `c384da8afe9aa830` / `00b5cf774dccba59`、`bgBlob true`、`img 1×1`、digest 15/9/6/187、textHash `8476b4a8a1f330fc`）；`encodedEpubs` 同真机。
- `geometry`：`before` 存在（Safari sim `matrix [1,0,0,1,26,680]`、`selHost {34,747.469,158,768.469}`；WK sim 同），**`after:null`、`pinchObserved:null`**（模拟器无真实 pinch，预期）。
- 结论：模拟器证据**自洽且可用于覆盖“无 desktop 工具条 / 不同视口”的能力验证**，但不可替代真机 pinch（尤其真机 Safari）。

### 5.4 真机 WKWebView 阻塞状态更新

原阻塞（xcodebuild 自动签名被拒、无 provisioning profile）已按 Leader/用户说明解决并产生 `wkwebview.json`，本审计已纳入（§5.2）。**不再记为完全阻塞**；剩余未验证项仅为 WKWebView 下的 pinch 几何（API 不存在，预期）。

---

## 6. 残余风险与未覆盖

1. **V3 `late-font-scrolled` WebKit 失败未修复**（§4.1）——若 Leader 认定产品在 scrolled 下应恢复锚点，则 V3 未闭环；若认定仅要求“页数更新 + 不崩溃”，需 Leader 明确裁定。
2. V5 overlay 仅在 Tester 的 `suites3.html` 注入脚本模拟“无 CSS Highlight”下验证；真实旧引擎（无 Highlight 构造器/无 registry）行为未在物理旧 iOS 上验证（真机 iOS 27 Safari/WKWebView 反而都走了 overlay，原因是 `CSS.highlights` 非 Map/`typeof` 判定，见 §4.2，属于旧引擎覆盖的正向旁证）。overlay 与缩放（iframe transform ≠ 1）叠加仅在 v5overlay 的 `400×240` host 下验证，**未覆盖多级 scale(非整数)/滚动容器中的 overlay 几何**。
3. `late-font` 仅在 `late-font-real.epub`（单章、无 @font-face）上验证；跨章/图片晚加载（`img`）的 remeasure 未单独覆盖（media-paginated 的图片为同步加载）。
4. spread 的“跨章双页 / 混合方向章节”未覆盖；RTL 双页仅单场景。
5. 真机证据为 Coder/Leader 侧采集的 JSON 审计（未重放 pinch）；`_screens` 只是文件存在的核对，未做像素级审阅；WKWebView 真机构建/安装/信任过程为转述，未由 Tester 复核（Tester 无设备、不得改签名/登录）。
6. Coder `evidence/node-probe.json` 的 17 行与任务描述的 “unit 131” 不一致（应为不同探针/报告），未能在 Coder 证据中找到 unit 131 的原始 JSON；类型测试 RC=0 已独立覆盖类型层面。

---

## 7. 证据文件（`verify/evidence/20261225-m0a-reverify2/`）

- 回归：`run.json`、`summary.txt`、`stdout.txt`、`browser.json`、`browser.stdout.txt`、`browser-{chromium,webkit}-probes.png`、`suite-{v2,v3,v3fixed,v4,v5}-{chromium,webkit}.json`
- 补缺：`suite-v3x-{chromium,webkit}.json`、`suite-v7-{chromium,webkit}.json`、`suite-v5overlay-{chromium,webkit}.json`、`round3-summary.json`
- 套件源码（Tester 侧）：`verify/browser/suites3.html`、`verify/browser/run-round3.mjs`、`verify/fixtures/fonts-late-{a,b}.ttf`
- 设备证据（只读审计）：`evidence/ios-device/iphone17-ios27/{safari.json,wkwebview.json}`、`evidence/ios-device/ios18-sim/{ios-safari-sim.json,wkwebview-sim.json}`、`evidence/ios-device/_screens/safari1..5.png`
- 旧 runId 报告（保留未改）：`verify/evidence/20261225-m0a-independent/REPORT.md`、`verify/evidence/20261225-m0a-reverify/REPORT.md`
