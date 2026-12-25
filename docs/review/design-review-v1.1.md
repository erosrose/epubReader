# 设计评审报告（v1.1）— Expert

- 评审对象：`docs/requirements-v1.md`（含 §9 第二轮约束）、`docs/design/interfaces.draft.ts`、`docs/design/milestone-plan-v1.md`
- 评审角色：Expert（codex/gpt-5.6-sol，auto-review，xhigh，plan_mode），只读
- 时间：2026-12-25
- 来源：Agent `9eb6a31f-1c17-4d0f-b6af-d5f70ca657ef` 最终报告（未删改结论）

## 1. 总体结论

**不通过（当前设计基线）。** 不建议按现有 M0 范围直接进入完整开发；可先启动只用于证伪关键假设的 **M0a 技术验证**。置信度约 0.88。

## 2. 重大取舍建议

| 取舍 | 推荐 | 理由 |
|---|---|---|
| iframe vs inline | 首版仅 iframe；保留内部 `ContentView` 抽象，不公开承诺 inline | Shadow DOM 不能等价承载完整 XHTML `Document` 语义；CSS/URL/安全/选区差异；双实现测试矩阵翻倍 |
| 分页 | reflowable 分页 = CSS multicolumn；滚动 = 原生 overflow；fixed-layout 按 viewport 比例缩放与拼 spread | 固定版式不走 columns；纯函数不能预先决定浏览器断行后的页数 |
| 高亮 | CSS Custom Highlight API 为主，Range 几何 overlay 为回退 | DOM 包裹改变文本节点、选择边界、CFI、CSS 选择器与分页结果，违反约束 C |
| 编码 | 确定性信号优先、严格验证、运行时能力探测、必要时受控 fallback | 「合法 UTF-8 优先」与宽松替换会误判；不能假定所有 iOS/WebView 都支持全部 label |

## 3. 阻塞项（B1~B8）

| 编号 | 问题摘要 | 解除条件 |
|---|---|---|
| B1 | iframe 坐标模型不完整（重复加滚动、未处理 border/transform/VisualViewport/RTL/竖排/固定版式缩放）；原生 Selection 不能跨两个 iframe，`split` 不可实现 | 首版冻结 iframe-only；显式区分 `content-client` 与 `host-client` 坐标（CSS px + 变换矩阵），不重复加 iframe 内 scroll；跨章选区明确不支持 |
| B2 | 分页方案混淆 reflowable 与 fixed-layout；M0 要固定版式可读但缩放/平移在 M2 | 三条互斥路径明确；页数在 CSS/字体/图片稳定后按浏览器实际尺寸测量 |
| B3 | DOM 包裹高亮违反约束 C；`hitTest(EventTarget)` 对 CSS Highlight 不成立 | CSS Highlight + SVG/绝对定位 overlay 双实现，均不改正文 DOM；`hitTest` 收 content-local 坐标 + section/view 标识；修正里程碑依赖顺序 |
| B4 | 用户样式覆盖不可验收：`priority`/`originalStyles` 语义不明；`!important` 破坏 ruby/MathML/SVG/表格/固定版式；夜间滤镜损坏图片 | 三档策略 `original / assist / forced-accessibility`；引擎分页 CSS 永远保留；reflowable 用属性白名单与例外；fixed-layout 只缩放 + chrome 主题；图片 `none / dim`，禁止默认 invert；Promise 在字体稳定、重测、位置恢复后 resolve |
| B5 | 编码规则 9 处缺口（见 §4） | 确定性规则 + 严格验证 + 诊断信息 + 运行时 probe |
| B6 | 生命周期/Promise 语义未闭合：工厂缺 `BookSource`、`BookHandle` 字段先于 open 必填、`dispose`/`destroy` 并存、`currentLocation` 同步或 Promise、事件总线暴露 `emit`、`SelectionContext` 持有 detached Range、并发导航语义缺失 | 拆分 `openBook` / `createReader`（或单一 `readerFactory.open`）；工厂 Promise 在首屏 displayed 后 resolve；只暴露订阅；导航串行、location committed 后 resolve；dispose 幂等并取消未完成操作；`SelectionContext` 增加 `id/revision/signal`，Range 改瞬时 getter |
| B7 | scripted content 安全模型不成立：同源直连 + allow-scripts 冲突 | 首版删除/硬禁 `allowScriptedContent`；后续需独立 origin/opaque sandbox + 严格 postMessage |
| B8 | M0 范围过大且出口不可证伪 | 先设 M0a feasibility gate，全部通过后才冻结公开接口并进入 M0b walking skeleton |

## 4. 编码规则修正（B5 展开）

1. XML 先看 BOM 与 UTF-16 原始字节模式，再读 ASCII-compatible 的 XML declaration。
2. XHTML 按 XML 声明语义；真正的 HTML 才按 meta sniff（与 v1 文档原 E-1402 顺序不同，以本条为准）。
3. 默认严格解码（`fatal:true` 验证），仅显式 lenient 模式允许 U+FFFD 并产生诊断。
4. ZIP：bit 11 → `0x7075`（需 CRC 校验）→ 显式 legacy 编码/CP437；UTF-8/GBK 猜测仅作带告警的恢复路径。
5. GBK 与 GB18030 不可靠自动区分；保留「声明来源」与「实际 codec」两字段。
6. `TextDecoder('iso-8859-1')` 实际为 windows-1252；严格 ISO-8859-1 需单独定义 0x80–0x9F。
7. CSS `@charset` 仅字节流开头的严格形式有效；考虑引用文档的环境编码。
8. M0 验收遗漏 EUC-JP、EUC-KR，必须补齐。
9. iOS Safari/WebView 逐 label 运行时 probe 与真机样本；不支持时受控 fallback。

接口修正：编码改为规范化 label/验证函数；`BookSummary.encodings` 记录 `declared`、`codec`、`source`、`replacementCount`、`warnings`。

## 5. 非阻塞建议

- `Direction` 解析后只对外返回 `ltr | rtl`（或增加 `auto` 设置项）。
- `DisplayedLocation.page` 固定为 1-based。
- `ContentHandle.root: Document` 与「不暴露 iframe 细节」矛盾，移到受限高级接口并明确失效生命周期。
- 错误码增加 `ABORTED`、`DISPOSED`、`UNSUPPORTED_ENCODING`、`DECODE_FAILED`。
- `BookSummary.encodings` 不随懒加载静默变化；增加诊断事件/API。
- 固定测试书定义 oracle（metadata/TOC/正文哈希/截图）。
- 插件权限按能力拆分。
- 许可：发布前决定；「保留 BSD 声明」不等于新代码采用 BSD。

## 6. 推荐的最小验证（M0a，按最快证伪顺序）

1. 编码闭环（全编码字节级 fixture，有效样本不得出现 U+FFFD）。
2. 原生渲染 walking skeleton（ArrayBuffer → 解码 → iframe → 原 XHTML/CSS → 显示单章；断言 DOM 文本结构未被改写）。
3. 分页矩阵（水平/竖排、LTR/RTL、columns/scroll、晚加载字体、图片、表格、浮动元素、fixed-layout viewport 缩放）。
4. 选区几何（border、宿主滚动、iframe 内滚动、父级 scale、VisualViewport、双栏、竖排、fixed-layout；锚点误差 ≤ 1–2 CSS px）。
5. 高亮 A/B（CSS Highlight vs overlay；重叠/删除/主题/重排/命中；正文节点数与 CFI 不变）。
6. iOS 真机门槛（至少两代 iOS Safari + 实际 WebView）。
7. API 状态模型类型测试。

## 7. 未验证项

未运行任何原型/浏览器/真机测试；无真实非 UTF 编码 EPUB 语料、复杂固定版式样书、品牌样式基线；目标 iOS/WebView 精确版本与团队规模未知。
