# 新一代 EPUB 阅读器组件 — 接口决策与里程碑计划（v1）

> 依据：`docs/requirements-v1.md`（已评审通过，含第 8 节 6 项决策）+ `docs/design/interfaces.draft.ts`（公开接口草案）。
> 状态：计划草案，第 8 节待确认项确定后进入 M0 开发。

---

## 1. 已确认的决策落地

| 决策 | 结论 | 接口落点 | 备注 |
|---|---|---|---|
| #1 视图承载 | **首版固定 `iframe`-only**（评审 B1 修订）；保留内部 `ContentView` 抽象，不公开承诺 inline | `RenditionOptions.viewHost` 仅 `'iframe'` | 坐标系 `CoordinateSpace` + `ViewTransform`（content-client → host-client） |
| #2 高亮渲染 | **CSS Custom Highlight API 为主，Range 几何 overlay（SVG/绝对定位矩形）为回退**；均不改正文 DOM（评审 B3 修订，删除 DOM 包裹） | `AnnotationController` 内部策略 | `hitTest` 改收 `ContentPoint` |
| #3 跨章选区 | **首版不支持**（评审 B1：原生 Selection 不能跨 iframe）；仅 `reject` | `SelectionMenuOptions.crossChapterSelection` | 章内跨页始终支持（E-103） |
| #4 书内脚本 | **首版硬禁**（评审 B7 修订）：同源直连 + allow-scripts 不成立；`allowScriptedContent` 已移除 | — | 未来若支持须独立 origin/opaque sandbox + 严格 postMessage |
| #5 特效/扩展 | `curl`、TTS、词典、云同步均不在内核，只留接口/插件位 | `PageTransition`、`SpeechProvider`、`DictionaryProvider`、`StorageAdapter` | 内核内置翻页效果仅 `none`、`fade`、`slide`（+兼容别名 `cover`） |
| #6 许可与复用 | 独立实现，只参考公开 API 与行为；epub.js 实际为 **BSD-2-Clause**（已更正，见 `epubjs/license`） | 发布前提供 `NOTICE` | 新项目许可证发布前决定（不阻断 M0a） |

---

## 2. 技术架构

### 2.0 新项目独立目录与第二轮约束（2026-12-25 确认）

- **目录**：新代码全部放在 `/Users/<redacted>/workbench/workspace/products/ebookReader/new-reader/`（参考 `epubjs/` 只读，禁止任何写入；可用 `test -nt`/时间戳与 `git status` 外的校验方式证明未改动）。
- **编码模块**：`packages/core/src/encoding/` 提供 `detectEncoding(bytes)`、`decodeText(bytes, hint)`、`decodeZipName(bytes, flags)`、`decodeCss(bytes)`；覆盖 E-1401~E-1408。
- **原生排版**：`engine` 只做视图容器、原生 CSS 分页/滚动、缩放、样式覆盖与测量；**禁止**实现任何文字断行/字形度量/避头尾算法（E-1501~E-1506）；验收用真实 EPUB 的 XHTML+CSS 渲染结果对照。

### 2.1 包结构（monorepo，pnpm workspace 建议）

```
packages/
  core/       # 纯逻辑、无 DOM UI 依赖：ZIP/OPF/导航/路径/CFI/locations/文本指纹
  engine/     # 排版、分页、视图(iframe/inline)、渲染管线、手势、翻页、选区采集、标注渲染、主题注入
  ui/         # 组件层：工具栏、目录、设置、选区菜单、标注面板、搜索、书签（Shadow DOM + CSS tokens）
  adapters/   # 默认 request / localStorage+IndexedDB storage / Web Speech provider
  engine/     # @ebook-reader/engine（分包，便于按需引入）
  reader/     # @ebook-reader/reader：对外装配入口（re-export，不叫 @ebook-reader/core）
  examples/   # 多端示例（纯 HTML、React、Vue、WebView）
  test-books/ # 测试书库（英文/中文/竖排/RTL/固定版式/损坏/大书/含脚本）
```

- 分层依赖方向：`core ← engine ← ui ← reader`，禁止反向；`adapters` 只依赖接口。
- 核心层不访问 `window`/`document` 于模块顶层（N-905 SSR 安全）；引擎按需 lazily 取 DOM。
- 包名（G1 决策）：`@ebook-reader/core`（纯逻辑）、`@ebook-reader/engine`、`@ebook-reader/ui`、`@ebook-reader/adapters`、`@ebook-reader/reader`（装配入口 re-export）。core 与 reader 不得同名。
- 构建产物：ESM + `.d.ts`；`@ebook-reader/reader` 为全家桶，其余按需引入。

### 2.2 关键运行时设计

1. **视图（View）**：每个可见章节对应一个 iframe（首版唯一视图，评审 B1）。同源直连（`allow-same-origin`，书内脚本硬禁，评审 B7）访问内容文档；统一封装为 `ContentHandle`，对外不暴露 iframe 细节。
2. **选区坐标系（评审 B1）**：iframe 内 `Range.getClientRects()` 得到 `content-client`（已含 iframe 内滚动，**不得再加 scroll**）；经 `ViewTransform`（iframe border、父级 transform/scale、fixed-layout 缩放、VisualViewport）映射为 `host-client`；封装为 `SelectionGeometry` 模块单独单测（E-102）。
3. **菜单宿主**：`<epub-overlay>` 自定义元素 + Shadow DOM，`position: fixed` 覆盖层；定位算法：候选上方/下方、翻转、水平钳制、留白 8px；滚动/翻页/选区失效即关闭。
4. **分页引擎**（评审 B2）：三条互斥路径——reflowable paginated = 容器 CSS columns；reflowable scrolled = 原生溢出滚动；pre-paginated = 读取 XHTML viewport 后整体缩放/居中/平移/拼 spread，禁止重排。`LayoutCalculator` 只做**容器几何计算**（输入容器/测量几何，不接收文本或字体度量，不实现断行，见 E-1506）；页数在 CSS/字体/关键图片稳定后按浏览器实际尺寸测量；翻页动画层独立于分页，输入 `from/to` 快照（`PageTransition.run`）。
5. **位置系统**：CFI 算法独立模块（不依赖 DOM 的解析器 + DOM 绑定层）；locations 在 Worker 中按章节生成，流式上报进度；未生成时用「章节起点百分比 + 章节内估算」。
6. **标注渲染**（评审 B3）：`HighlightRenderer` 双实现：`CSSHighlightRenderer`（`CSS.highlights` + `::highlight()`）与 `OverlayRangeRenderer`（Range 几何 overlay），均不改正文 DOM；重叠标注由渲染器按范围合并绘制（E-505）；命中测试按 `ContentPoint` 坐标。
7. **状态与持久化**：核心只产出 `PersistedReaderState`、标注、设置等纯数据，写入 `StorageAdapter`；命名空间 `reader:<bookKey>`；数据带 `version`。
8. **入口与事件（评审 B6）**：公开事件只提供只读订阅（`EventBus<T>`，无 `emit`）；入口 `readerFactory.open({ source, container, config })` 在首屏 displayed 后 resolve，另有 `openBook`；导航操作串行，Promise 在 location committed 后 resolve；`dispose` 幂等并取消未完成操作。

9. **插件系统**：`Plugin.install(ctx)` 仅能通过 `PluginContext` 注册扩展点，不暴露内部实例；`dispose` 逆序清理。

### 2.3 接口评审要点（已自查，待团队确认）

| 项 | 现状 | 建议 |
|---|---|---|
| `Reader.next()` 返回值 | `Promise<boolean>`（是否成功翻页） | 保持；到达边界返回 `false` 而非抛错 |
| `currentLocation()` | 可能同步或 Promise | 统一为 `Promise<RenderedLocation>` + 同步 `lastLocation` getter，避免调用方分支 |
| `BookHandle` 与 `Reader.book` | 打开了 `SectionHandle` 但未暴露 `render` | 内核调用方通常不需要；若需要高级场景再补 |
| `ReaderEventMap` 事件命名 | 采用 `noun:verb` 冒号风格 | 与 epub.js 旧事件（`rendered` 等）映射表放入迁移文档，不混用 |
| `SelectionMenuRenderer.mount` | 只给容器与输入 | 补充 `getAnchorRect()` 与 `requestUpdate()` 可选能力，便于自定义菜单跟手 |
| `AnnotationController.hitTest` | 参数为 `EventTarget` | 应改为 `PointerEvent | MouseEvent | Touch` 或 `{x,y}`，因点击来自 iframe 内部需坐标换算 |
| `ToolbarItem` | 放在内核接口中 | 移动至 `ui` 包，内核只保留 `PluginContext.registerToolbarItem?` 可选声明 |
| `I18n` | 仅 `t` | 补充 `has(key)` 用于回退检测 |
| `ReaderConfig.persist` | 布尔 | 改为 `persist?: false | { storage?: StorageAdapter }`，避免类型上默认 true 时仍要求 storage |

---

## 3. 里程碑与工作分解

> 估算为相对工作量（人周，粗略），不含评审与联调缓冲；每项对应需求编号。

### 3.0 M0a 可行性验证门（评审 B8，先于任何完整开发，建议 1–2 周）

> 只做能证伪关键假设的最小原型，不冻结公开接口；全部通过后才进入 M0b。

| 编号 | 验证 | 内容 | 通过标准（证据） |
|---|---|---|---|
| V1 编码闭环 | E-1401~E-1408 | 每种强制编码（UTF-8、UTF-16LE/BE、GBK、GB18030、Big5、Shift_JIS、EUC-JP、EUC-KR、ISO-8859-1/windows-1252）字节级 fixture：OPF/NCX/XHTML/CSS/ZIP 文件名；BOM/声明冲突、无声明、非法字节、GB18030 四字节、ISO 0x80、bit 11、`0x7075` CRC、CP437、GBK 恢复 | 有效样本不出现 U+FFFD；`EncodingDiagnostic` 字段完整；运行时 probe 记录 |
| V2 原生渲染纵切 | E-1501~E-1503、约束 C | ArrayBuffer → 解码 → iframe → 原 XHTML/CSS → 显示单章 | DOM 文本节点数/文本内容在分页与主题切换前后不变 |
| V3 分页矩阵 | E-1504、B2 | 水平/竖排、LTR/RTL、columns/scroll、晚加载字体、图片、表格、浮动元素；fixed-layout viewport 缩放 | 页边界测量与 CFI 往返正确；fixed-layout 不走 columns |
| V4 选区几何 | E-102、B1 | border、宿主滚动、iframe 内滚动、父级 scale、VisualViewport、双栏、竖排、fixed-layout | 菜单锚点误差 ≤ 1–2 CSS px；不重复加 scroll |
| V5 高亮 A/B | E-505、B3 | CSS Highlight vs Range overlay；重叠/删除/主题/重排/命中 | 正文节点数与 CFI 不变；命中正确 |
| V6 真机与能力 | B5 | 至少两代 iOS Safari + 实际 WebView；逐 label `TextDecoder` probe | 不支持 label 时受控 fallback 生效；记录设备/版本 |
| V7 API 状态模型 | B6 | 类型测试：未打开/打开中/ready/快速连续导航/dispose 中后/异步 action 取消 | 类型与状态转换测试通过 |

**M0a 出口**：V1~V7 证据齐全，Expert 复审通过。未通过则不得进入 M0b，公开接口不冻结。

**M0a 复审状态（2026-12-25，第三次 Expert 复审：通过，放行 M0b；无阻塞项）**

> 第二轮复审列出的 4 项阻塞已全部补齐，证据见 `new-reader/m0a/verify/evidence/20261225-m0a-reverify3/REPORT.md`（Tester 第四轮独立复验，结论：建议放行）与 `REPORT.md` 引用的各套件 JSON；真机/模拟器证据见 `new-reader/m0a/evidence/ios-device/`。第三次 Expert 复审（2026-12-25）结论为“通过 M0a 门禁，放行 M0b”，属范围限定的可行性通过，不代表公开 API 冻结、生产兼容矩阵或性能门槛已验收。
>
> 复审后补正：Leader 自验日志的单元命令误把 `tests/type-tests.ts` 交给 Node（RC=1）；正确命令 `node --test tests/*.test.mjs` 在 Node 26.15.1 为 131/131、RC=0（`evidence/leader-reverify/unit-note.md`）。同一命令在 Node 24.1.0 / 22.14.0 为 124/131，7 项编码单测失败（Node 的 `windows-1252` 与 `gbk` 解码行为随版本不同）；M0b 前需确定 Node baseline 或补确定性解码 fallback。

| 项 | 第二轮状态 | 当前状态（第四次复验 + 第三次复审通过） | 缺口 / 依据 |
|---|---|---|---|
| V1 编码 | 通过 | 通过 | 独立 oracle 42/42；Node 独立回归 45 pass / 1 info（`run.json`） |
| V2 原生渲染 | 通过 | 通过 | Chromium/WebKit v2 6/6；sandbox 严格 `allow-same-origin`、书内脚本硬禁、DOM 摘要不变 |
| V3 分页 | 未满足 | 通过（待复审） | 双引擎 v3x 18/18：晚加载字体（paginated + scrolled 锚点保持，scrolled 修后 WebKit drift 6px / Chromium 4px，修前 WebKit 189/95px）、图片/表格/浮动元素、spread（LTR/RTL）、fixed；v3 回归 9/9、v3fixed 1/1；scrolled 慢路径（`setFontSize`/theme/`display(cfi)`）双引擎 1/1 |
| V4 选区几何 | 通过 | 通过 | 双引擎 10 场景误差 ≤ 3.1e-6 px；真实 pinch 见 V6 |
| V5 高亮 | 部分满足 | 通过 | CSS Highlight 双引擎 v5 9/9；强制关闭 CSS Highlight 的 overlay 回退端到端双引擎 v5overlay 13/13（含重叠/删除/主题/重排/命中/DOM 与 CFI 不变） |
| V6 真机与能力 | 不通过 | 通过（待复审） | 真机 iPhone 17（iOS 27.2.1，UDID `REDACTED-UDID`）：Safari（`safari.json`，含真实双指 pinch：scale 2.2656、VisualViewport 177×333、offset 131/214、transform matrix 与选区矩形）与 M0aProbe WKWebView（`wkwebview.json`）；iOS 18.5 模拟器 Safari + WKWebView（`ios18-sim/*`）；修正探针（`HighlightRegistry` 非 `Map` 子类）后 `*-csshl.json` 四端均 `path:"css-highlight"`、`registered/removed:true`、`pass:true`。未验证：真机 WKWebView pinch 几何（仅 Safari 采集）；真实无 CSS Highlight 旧引擎的 overlay 回退（由 V5 强制钩子等价覆盖） |
| V7 API 状态模型 | 未满足 | 通过 | 双引擎 v7 15/15（SelectionContext 失效/AbortSignal/异步 action 取消/register→replace→dispose/串行导航/dispose 幂等）；类型测试 `tsc` 退出码 0 |

**第二轮复审的 4 项阻塞与关闭依据**

- ① V6 真机：见上表 V6（真机 Safari 含 pinch、真机 WKWebView、两代 iOS 含 18.5 模拟器、编码 label/fallback 与 CSS Highlight 均已实测）。
- ② V3 矩阵：`run-round3.mjs` v3x 18/18 ×2（晚加载字体、图片/表格/浮动、spread、fixed），`run-browser.mjs` v3/v3fixed 回归。
- ③ 强制关闭 CSS Highlight 的 overlay 回退：`run-round3.mjs` v5overlay 13/13 ×2。
- ④ SelectionContext / AbortSignal / 异步 action 取消 / register→replace→dispose：`run-round3.mjs` v7 15/15 ×2。

**仍为非阻塞（接口冻结前处理）**

- 确定 `RenderedLocation` 嵌套或扁平形状；明确 `cfi-lite` 仅原型、标准 EPUB CFI 由 T0.3 实现、scrolled 下 `currentLocation().cfi` 现为非 null（首个可见文本锚点）；无菜单 UI 不阻塞 M0b；许可证与构建选型见 §6。
- Node baseline：README 写“Node ≥ 22”，但 Node 22.14.0 / 24.1.0 下 7 项编码单测失败（`windows-1252` 映射、`gbk` 四字节）；Node 26.15.1 全过；浏览器端 TextDecoder probe 19/19。M0b 需确定 Node baseline（建议 ≥ 26）或补确定性解码 fallback。
- V6 范围认定：真机 iPhone 17（iOS 27.2.1，Safari + WKWebView）+ iOS 18.5 模拟器（Safari + WKWebView）；若门槛要求“两台物理 iOS 设备”则需补第二台真机。真实无 CSS Highlight 旧物理设备、WKWebView pinch、scrolled 慢路径更多夹具、晚加载图片/表格未覆盖。
- 清理项：`verify/browser/suites.html:155` 陈旧 `scrolledCfiNote` 文案；探针 `extra.gbkFourByte` 诊断向量；旧证据文件（`safari.json`/`wkwebview.json`/`*-sim.json`）过时的 `hasRegistry`/`path` 字段。

### M0b 内核迁移与基线（建议 4 周）

| 任务 | 内容 | 产出 | 验收 |
|---|---|---|---|
| **M0a 可行性验证门（先做，通过才进 M0b）** | 见 §3.0 | 原型 + 证据报告 | 7 项验证全部有证据（复审状态见 §3.0） |
| T0.1 工程搭建 | monorepo、TS strict、tsup/vite 构建、eslint、vitest、Playwright、CI | 骨架可构建、空包可发布 | `pnpm build/test/lint` 通过；SSR 导入无副作用 |
| T0.8 编码解码模块（**前置，与 T0.2 并行/先行**） | E-1401~E-1408：BOM/XML/meta 检测、TextDecoder 解码、ZIP 文件名回退、CSS `@charset` 剥离、投递归一化 | `core/encoding` + 单测 + 编码样本书 | 各编码书名目录正文 CSS 无乱码；`encodings` 可断言 |
| T0.2 core：路径/归档/OPF/导航 | R-101~R-124、R-141~R-143，Worker 解析 ZIP（R-115）；ZIP 读取库需暴露原始文件名与 flags（G5） | `core` 包 + 单测 | 20 本测试书解析正确；损坏文件报 `ReaderError` |
| T0.3 core：CFI + locations | R-151~R-155、R-161~R-166、文本指纹（E-504 基础） | CFI 模块、位置索引 | CFI 往返/比较/容错单测；位置生成可取消 |
| T0.4 engine：视图与排版 | iframe View、LayoutCalculator、paginated/scrolled、spread、direction、resize | 可渲染并翻页 | 三种流模式 + 固定版式可读；方向/双页正确 |
| T0.5 engine：主题与内容桥接 | R-192~R-203、R-221~R-224 | `Themes`、`ContentHandle` | 主题/字号切换即时生效且位置不丢 |
| T0.6 engine：基础标注 | R-211~R-215（含原未实现项）、双渲染器 | `AnnotationController` | 高亮/下划线/笔记在重排、换章后位置正确 |
| T0.7 测试基座 | 测试书库、E2E 多视口脚手架、视觉基线 | `test-books/`、CI 报告 | 三端视口冒烟通过 |

**M0 出口**：核心 API + 引擎可用；`examples/plain-html` 能打开、翻页、跳转、切主题、加基础高亮；单测覆盖率 core ≥ 85%、engine 关键路径 ≥ 70%。

### M1 基础阅读体验（建议 4 周）

| 任务 | 需求 | 验收 |
|---|---|---|
| T1.1 选区采集与坐标系 | E-101~E-104 | 鼠标/触摸/键盘/笔选区均生成正确 `SelectionContext`；章内跨页正常；跨章默认拒绝 |
| T1.2 悬浮菜单内核与默认 UI | E-105~E-110、E-113 | 自定义 action 可通过 `registerAction` 注入；`when/disabled/order/overflow` 生效；菜单不越界 |
| T1.3 内置动作插件（高亮/下划线/复制/搜索/笔记入口） | E-109、E-111 | 动作插件化实现；标注菜单可改色/删除 |
| T1.4 翻页与手势 | E-201~E-208、E-801~E-805 | 过渡效果 none/fade/slide、跟手拖动、跨章无缝、点击区/键盘/滚轮；reduced-motion 降级 |
| T1.5 阅读设置与主题 | E-301~E-302、E-306 | 字号/行高/边距/字体/主题即时生效并持久化 |
| T1.6 目录、进度、链接、脚注 | E-401~E-402、E-704~E-705 | 多级目录高亮；进度准确；内部链接/脚注跳转返回 |
| T1.7 多端布局与 UI 组件 | E-901~E-904、E-907 | 手机/Pad/桌面三端：工具栏、目录、设置面板、安全区、横竖屏 |
| T1.8 持久化 | E-1301~E-1302 | 重开恢复位置/设置/标注；localStorage 满降级 |
| T1.9 安全基线 | E-1101~E-1105 | 脚本默认不执行；恶意书名/目录/笔记不注入 DOM；链接协议白名单 |
| T1.10 编码样本 E2E 冒烟 | E-1408 | 各编码样本书打开、目录、翻页、选中文本、标注、搜索回读均正确；`BookSummary.encodings` 可断言 |

**M1 出口**：三端完成「打开—阅读—翻页—选词—高亮—回目录—重开恢复」全链路 E2E；a11y 首轮检查（键盘可完成核心操作）。

### M2 体验增强（建议 5 周）

| 任务 | 需求 | 验收 |
|---|---|---|
| T2.1 书签 | E-404 | 增删/列表/跳转/摘要/持久化 |
| T2.2 全文搜索 | E-405~E-406 | 跨章流式结果、取消、跳转高亮、上下文片段 |
| T2.3 笔记与标注列表 | E-502~E-503、E-505~E-506、E-508 | 笔记编辑；重叠标注正确；导出 Markdown/JSON |
| T2.4 翻页特效可选包 + 插件示例 | E-202、E-209、E-1201 | 特效可插拔；低端机降级；第三方插件示例 |
| T2.5 inline 视图（Shadow DOM） | 决策 #1 | 样式隔离通过；功能与 iframe 对等（可晚一版） |
| T2.6 TTS 接口 + Web Speech 默认实现 | E-601 | 句高亮、自动翻页、暂停/倍速、跨章 |
| T2.7 图片查看器、表格、竖排、预分页缩放 | E-302 夜间图片、E-305、E-307、E-702~E-703 | 固定版式缩放/平移；竖排可读 |
| T2.8 Worker 性能与懒加载 | E-1001~E-1003 | 性能预算达标（见第 4 节） |
| T2.9 无障碍完善 | E-112、E-602~E-603 | 键盘全流程、屏幕阅读器、200% 缩放、对比度 |
| T2.10 折叠屏/分屏、框架封装、i18n | E-903、E-905、E-908 | React/Vue 示例；中英文 UI |

**M2 出口**：性能与无障碍验收通过；插件机制可承载新增动作/特效/provider。

### M3 生态（建议 3 周+，按需）

词典/翻译 provider 示例（E-701）、同步适配器示例与导入导出（E-1304）、PWA 离线（E-906）、媒体叠加基础（E-706）、字体混淆（R-124）、API 文档站、迁移指南（epub.js → 新 API）。

---

## 4. 质量门槛

| 维度 | 门槛（建议值，M0 实测后固化） |
|---|---|
| 性能 | 5MB 书首屏可读 < 1.5s（中端手机中位数）；翻页触发到内容可见 < 100ms；动画 60fps；50MB/千章书可打开并跳转 |
| 包体 | 核心 ESM gzip ≤ 100KB；UI 单独分包；特效/词典按需加载 |
| 测试 | core 单测 ≥ 85%，engine 关键路径 ≥ 70%；E2E 三视口全链路；视觉回归主题/菜单；axe 检查无严重项 |
| 兼容 | iOS Safari、Android Chrome、桌面三大、WebView 冒烟矩阵通过 |
| 安全 | 安全用例集（脚本、协议、注入）全部通过；无 `any` 泄漏公开类型 |

---

## 5. 依赖与风险跟踪

| 风险 | 触发点 | 应对 |
|---|---|---|
| CSS Custom Highlight API 兼容 | M0 标注渲染 | 双渲染器（Highlight + Range overlay）；E2E 在旧 WebKit 验证 overlay 回退 |
| iframe 内坐标系在缩放/滚动下误差 | M1 选区 | 几何模块独立单测；真机（iOS）验证 |
| 浏览器原生分页下的中文断行/CJK 标点 | M0 排版 | 尽早引入中文测试书实测 CSS columns；不自研断行兜底 |
| 固定版式 复杂书 | M0/M2 | 早期拉取真实固定版式样书，先做「适应宽度/用户缩放」 |
| ZIP 文件名编码：JSZip 无法暴露原始名与 flags | T0.2 | 选型 spike：可暴露原始字段的 ZIP 库或自写中央目录解析 + inflate（G5） |
| 编码二次解码：`@charset`/XML decl/meta 遗留导致 UTF-8 投递后乱码 | T0.8/T1.10 | `decodeCss` 剥离 `@charset`；投递归一化改写声明（E-1406） |
| 性能目标在低端机达不到 | M1 末 | 预留快照翻页降级；Worker 懒生成 locations |
| UI 与内核耦合回潮 | 全程 | 依赖方向 lint（core 不引 engine/ui）；插件只能经 `PluginContext` |

---

## 6. 待确认事项（进入 M0 前）

1. 新项目许可证（建议 MIT 或 Apache-2.0；保留 epub.js BSD-3-Clause 声明）。
2. 包管理/构建选型：`pnpm + tsup/vite`（建议）或其它。
3. `interfaces.draft.ts` 已按评审 B1~B7 修订（v1.2），待确认冻结。
4. M0–M3 的实际排期与人力，是否并行开发 UI 与内核。
5. UI 视觉基线：是否沿用现有设计系统/品牌（若无，M1 前需定调）。
