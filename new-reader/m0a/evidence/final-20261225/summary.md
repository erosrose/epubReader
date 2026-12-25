# M0a 最终验证 summary（Coder）

日期：2026-12-25（CST）  
工作区：`/Users/<redacted>/workbench/workspace/products/ebookReader/new-reader/m0a`  
Node：v26.15.1；TypeScript：5.9.2；Playwright：1.59.1；Chromium：147.0.7727.15

| # | 命令 | 退出码 | 关键输出 | 证据 |
|---|---|---|---|---|
| 1 | `pnpm exec tsc -p tsconfig.build.json` | 0 | 编译 `src/` → `dist/` 无错误 | `dist/` |
| 2 | `pnpm exec tsc -p tsconfig.type-tests.json --noEmit` | 0 | 类型测试通过 | — |
| 3 | `node --test --test-timeout=10000 tests/*.test.mjs` | 0 | tests 124 / pass 124 / fail 0 | `evidence/final-20261225/unit-test.log` |
| 4 | `node scripts/collect-node-probe.mjs --out evidence/node-probe.json` | 0 | total 17 / passed 17 / failed 0（含 fourByte、iso0x80、gbkFourByte 扩展项均 pass） | `evidence/node-probe.json` |
| 5 | `node verify/run-independent.mjs --dist dist --out evidence/independent-run` | 0 | counts: `{"pass":45,"info":1}`（V1 编码 + V7 状态模型，Tester 独立 oracle） | `evidence/independent-run/run.json`、`summary.txt` |
| 6 | `node scripts/run-browser-checks.mjs --browser=chromium --suite=all --evidence=evidence` | 0 | probe 24/24、v2 19/19、v3 124/124、v4 27/27、v5 36/36；pageErrors 0、consoleErrors 0、blockedScriptMessages 6（预期：sandbox 拦截书内脚本）；cssHighlightsSupported true | `evidence/coder-browser-chromium/browser.json`、`suite-{probe,v2,v3,v4,v5}.json`、`screenshots/`（17 张） |
| 7 | `node scripts/run-browser-checks.mjs --browser=webkit --suite=all --evidence=evidence` | 2 | 启动失败：`Executable doesn't exist at ~/Library/Caches/ms-playwright/webkit-2272/pw_run.sh`（`launched:false`；由并行会话于 16:03 执行并写入） | `evidence/coder-browser-webkit/browser.json` |
| 8 | `node verify/browser/run-browser.mjs --browser chromium --out evidence/independent-browser` | 未正常返回（>180s 超时，已 TaskStop；结果文件已写出） | Tester 的 `verify/browser/checks.html` 在 `probeSelection` 抛 `TypeError: Cannot read properties of null (reading 'open')`；`chromium.launched=true`、`version=147.0.7727.15`、无独立断言结果 | `evidence/independent-browser/browser.json` |

## 本轮原型改动（最小修复）

- `src/layout/columns.ts`：`columnPageForRect` 的当前页基准改用 `currentColumnPage`（单一真源），修复自动换列时 `window.scrollX` 与文档滚动不一致导致页边界落到前一页。
- `src/web/reader-factory.ts`：
  - `display(cfi)` 分页路径改用 `pageForCfi`（精确匹配边界 CFI + 非折叠字符范围），修复列断点处折叠 caret 的矩形并集属于上一页的问题；滚动模式 `display(cfi)` 支持定位，`display({page})` 后更新 `_scrolled` 缓存，`prev()` 垂直滚动方向修正。
  - `currentLocationFromState()` 的 `cfi` 在无精确页边界时回退到不晚于当前页的最近边界，保证定位 CFI 往返一致。
- `src/book/open-book.ts`（前序）：`section`/`resolve` 接受完整归档路径；新增 `OpenedBook.archivePaths`。
- `src/web/reader-factory.ts`（前序）：`buildResources` 遍历归档全部条目，重写未在 OPF manifest 声明的 CSS/图片资源。
- `src/layout/measure.ts`（前序）：`nextFrame` 与宿主 rAF 竞速，`waitForStableLayout` 保护 `document.fonts.ready` 缺失/沙箱 iframe rAF 不触发。
- Coder 侧浏览器套件修正（`browser/{pagination,geometry,highlight}.mjs`，不触碰 `verify/`）：`prevSequence` 期望序列、`rectOf` 处理列断点 caret、`layoutChanged` 通过订阅后的 `setFlow` 显式触发、fixed 矩阵 `m[3]`、`translates` 与 iframe 原点比较、边框缩放项按 `border*scale` 记录、`scaleReflected` 检查、v5 高亮 A/B 改为真正部分重叠 `[0,8)`/`[4,12)`。

## 未验证项 / 阻塞

- WebKit / Safari：本机 Playwright WebKit 二进制不完整（缺 `pw_run.sh`），后台联网安装任务在超时限制后被停止；WebKit 套件与 CSS Custom Highlight/auto overlay fallback 在真实 WebKit 上未运行。
- Tester 独立浏览器探针：其 `checks.html` 的 `doc.open()` 在 `iframe.contentDocument === null` 时报错，且脚本写结果后不退出；属 `verify/**`（只读），需 Tester 修复后重跑。
- V6 真实 iOS 设备 / WKWebView / 真实 pinch-zoom `VisualViewport`：本机无设备，仅合成数学样例通过。
- `evidence/independent-browser/browser.json` 为失败/未完成记录，非通过证据。
- 并行会话在 16:03 重新执行了 Chromium 套件与 WebKit 启动检查并覆盖 `evidence/coder-browser-*`；本轮 Chromium 命令在 16:02 的退出码为 0，关键输出与 16:03 证据一致（probe 24/24、v2 19/19、v3 124/124、v4 27/27、v5 36/36）。
