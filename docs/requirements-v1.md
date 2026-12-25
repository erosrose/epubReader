# 新一代 EPUB 阅读器组件需求清单（v1 草案）

> 基线：`epubjs/`（epub.js 0.3.93，`epubjs/package.json:3`），能力来源 `epubjs/documentation/md/API.md`（2310 行）与 `epubjs/src/` 源码。
> 目标：以 TypeScript + H5（标准 Web 平台能力）重新构建可嵌入的 EPUB 阅读器组件，覆盖桌面 Web、手机、Pad 及 WebView。
> 状态：需求规划草案，待产品评审后排期。标注「事实」的内容来自源码/文档核对；「增补」为面向体验的规划项。

---

## 1. 目标、范围与非目标

### 1.1 目标
- 兼容 epub.js 已验证的 EPUB 2/3 阅读能力，API 语义可追溯（便于旧项目迁移与行为对照）。
- 以类型安全、可测试、可插拔为核心重构：内核与 UI 解耦，宿主可只取内核或整组件。
- 多端一致的阅读体验：触控优先，兼顾键盘/鼠标/手写笔；响应式；可离线。

### 1.2 非目标
- 不破解 DRM；不内置商业书店/账号体系。
- 不做 EPUB 编辑器、不做服务端渲染服务、不绑定具体前端框架（可提供可选封装）。
- 不追求像素级复刻 epub.js 的 DOM 结构与内部私有 API。
- **不修改 `epubjs/` 目录**：该目录仅作参考与行为对照，所有新代码写在独立目录。（用户约束 1）

### 1.4 已确认的补充约束（第二轮）

- **约束 A（参考边界）**：`epubjs/` 只读参考，不提交、不改动、不复制其源码；新实现独立编写。
- **约束 B（编码支持）**：必须支持 UTF-8 及 UTF-16（LE/BE，含 BOM）、GBK/GB18030、Big5、Shift_JIS、EUC-JP、EUC-KR、ISO-8859-1 等编码的 EPUB 文件，详见 §4.14。
- **约束 C（原生排版）**：正文渲染严格使用 EPUB 自带的 XHTML + CSS，由浏览器排版；**不得自研文字排版引擎**（不做字形度量、断行/避头尾、行距字距的手工排版）。内核只做容器分页/滚动、列宽、缩放、样式覆盖与测量，详见 §4.15。

### 1.3 关键设计取向（建议，待确认）
- **分层**：`core`（解析/CFI/位置）→ `engine`（排版、分页、视图、手势、渲染管线）→ `ui`（工具栏、目录、菜单、设置、注释面板）→ `adapters`（存储、请求、TTS、翻译）。
- **视图承载**：iframe（默认，样式隔离）或 Shadow DOM 内联；安全策略默认禁脚本。
- **UI 覆盖层**：菜单/弹层渲染在宿主文档的 Shadow DOM 中，避免被 iframe 裁剪与主题污染。

---

## 2. 继承需求：epub.js 基线能力清单

优先级：**P0** = 首版必须；**P1** = 首版应有或紧随其后；**P2** = 可延后/可选。

### 2.1 书籍加载与生命周期

| 编号 | 需求 | 来源（API.md） | 优先级 |
|---|---|---|---|
| R-101 | 从 URL、ArrayBuffer、base64、OPF 单文件、目录结构、JSON 打开书籍 | `ePub` (3)、`Book.open` (49) | P0 |
| R-102 | 自定义请求方法、请求头、`withCredentials` | `options.requestMethod/requestHeaders/requestCredentials` (23-41)、`setRequestCredentials` (119)、`setRequestHeaders` (127) | P0 |
| R-103 | 资源替换策略：`none` / `base64` / `blobUrl` | `options.replacements` (39)、`Resources.replacements` (650) | P0 |
| R-104 | 路径解析与规范化：相对路径、绝对路径、canonical 链接 | `resolve` (76)、`canonical` (87)、`Url` (183)、`Path` (221) | P0 |
| R-105 | 按资源路径加载内容（文本/二进制） | `Book.load` (66) | P0 |
| R-106 | 封面 URL 获取、书籍唯一 key、元数据访问 | `coverUrl` (135)、`key` (161) | P1 |
| R-107 | 显式销毁并释放 Blob URL、计时器、监听器、iframe | `destroy` (161)、`Archive.revokeUrl` (840) | P0 |
| R-108 | 打开完成状态可观察（opened promise）与打开失败错误 | `opened` (165)、源码 `openFailed` 事件 | P0 |

### 2.2 归档与资源

| 编号 | 需求 | 来源 | 优先级 |
|---|---|---|---|
| R-111 | 解析 ZIP 归档：openURL、按路径请求、getBlob/getText/getBase64 | `Archive` (759-846) | P0 |
| R-112 | 为归档内资源创建/回收可访问 URL | `Archive.createUrl` (829)、`revokeUrl` (840) | P0 |
| R-113 | MIME 类型推断、XML/HTML 解析工具 | `mime.js`、`Core.parse/isXml/type` (2155-2177) | P1 |
| R-114 | 资源相对路径替换（CSS 内 url、HTML 引用） | `Resources.createUrl` (640)、`replacements` (650)、`relativeTo` (656)、`substitute` (677) | P0 |
| R-115 | 归档解析在 Worker 中执行，避免阻塞主线程（增补性能要求） | 增补 | P1 |

### 2.3 打包与元数据（OPF）

| 编号 | 需求 | 来源 | 优先级 |
|---|---|---|---|
| R-121 | 解析 OPF：metadata / manifest / spine / guide、EPUB2/3 兼容 | `Packaging.parse/load` (542-560) | P0 |
| R-122 | 读取书名、作者、语言、标识符、出版信息等元数据（类型化） | 增补（API.md 未单列元数据接口） | P1 |
| R-123 | 固定版式（pre-paginated）与可重排（reflowable）识别 | `Layout` / `Section.reconcileLayoutSettings` (390) | P0 |
| R-124 | 字体混淆（obfuscation）资源支持 | 增补（EPUB 规范） | P2 |

### 2.4 脊柱与章节（Spine / Section）

| 编号 | 需求 | 来源 | 优先级 |
|---|---|---|---|
| R-131 | 展开脊柱，按索引/ID/CFI/href 获取章节，遍历首尾章节 | `Spine` (289-349) | P0 |
| R-132 | 章节加载、渲染、卸载；查找 DOM 节点 | `Section.load/render/find/unload` (349-421) | P0 |
| R-133 | 章节内 Range/Element 与 CFI 互转 | `Section.cfiFromRange/cfiFromElement` (401-411) | P0 |
| R-134 | 章节布局设置合并（viewport、固定版式尺寸等） | `Section.reconcileLayoutSettings` (390) | P1 |
| R-135 | 章节级资源懒加载与相邻章节预取 | 增补 | P1 |

### 2.5 导航、目录与页列表

| 编号 | 需求 | 来源 | 优先级 |
|---|---|---|---|
| R-141 | 解析 EPUB3 nav / EPUB2 NCX，多级目录、查询、遍历 | `Navigation` (571-628) | P0 |
| R-142 | landmarks 语义地标 | `Navigation.landmark` (597) | P1 |
| R-143 | 页列表（PageList）解析及页码 ↔ CFI ↔ 百分比互转 | `PageList` (689-755) | P1 |
| R-144 | 目录当前章节高亮与跳转（增补体验） | 增补 | P1 |

### 2.6 CFI 定位

| 编号 | 需求 | 来源 | 优先级 |
|---|---|---|---|
| R-151 | CFI 解析、序列化、比较、折叠、合法性判断 | `EpubCFI` (1496-1598) | P0 |
| R-152 | Range / Node ↔ CFI 互转 | `EpubCFI.fromRange/fromNode/toRange` (1545-1580) | P0 |
| R-153 | 通过 CFI 在书中/渲染结果中定位 DOM Range | `Book.getRange` (141)、`Rendition.getRange` (1010) | P0 |
| R-154 | 对动态注入节点使用忽略类（ignoreClass），保证 CFI 稳定 | `Rendition options.ignoreClass` (857) | P0 |
| R-155 | CFI 容错：章节内容修订/重排后回退定位（增补） | 增补 | P1 |

### 2.7 位置、进度与映射

| 编号 | 需求 | 来源 | 优先级 |
|---|---|---|---|
| R-161 | 生成全书位置索引（locations）并持久化 | `Locations.generate/load/save` (425-510) | P0 |
| R-162 | CFI ↔ location ↔ percentage 互转 | `Locations` (425-526)、`PageList` (705-745) | P0 |
| R-163 | 当前阅读位置对象：start/end（index、href、cfi、location、percentage、displayed page/total）、atStart、atEnd | `Rendition.location` (1047-1072)、`currentLocation` (1000) | P0 |
| R-164 | 章节内分页映射（section/page/axis） | `Mapping` (1873-1913) | P1 |
| R-165 | 位置变化事件上报（locationChanged/relocated） | `reportLocation` (996)、源码事件 | P0 |
| R-166 | 大书位置生成异步化、可增量、可缓存（增补性能） | 增补 | P1 |

### 2.8 渲染管线（Rendition / Manager / View）

| 编号 | 需求 | 来源 | 优先级 |
|---|---|---|---|
| R-171 | 渲染容器挂载、启动、销毁；宽高可设 | `Rendition.attachTo/start/destroy` (898-1010) | P0 |
| R-172 | 显示指定目标（URL / CFI / href）与偏移移动 | `display` (915)、`moveTo` (928) | P0 |
| R-173 | 下一页/上一页，到达书末/书首边界判定 | `next/prev` (950-962) | P0 |
| R-174 | 流式模式：`paginated` / `scrolled` / `scrolled-continuous` / `scrolled-doc` / `auto` | `flow` (962)、`Layout.flow` (1174)、`managers/` | P0 |
| R-175 | 布局模式：`reflowable` / `pre-paginated` | `layout` (971) | P0 |
| R-176 | 双页/单页：`none` / `auto` / `both`，最小宽度阈值，横竖屏策略 | `spread` (979)、`minSpreadWidth` (860)、`Layout.spread` (1184) | P0 |
| R-177 | 阅读方向：`ltr` / `rtl`（含默认值 auto） | `direction` (988) | P0 |
| R-178 | 视口尺寸/方向变化自适应重排 | `resize` (937)、`resizeOnOrientationChange` (866) | P0 |
| R-179 | Manager 与 View 可替换/注册（字符串、类、对象） | `setManager/requireManager/requireView` (870-898) | P1 |
| R-180 | 注入宿主样式表与脚本 | `options.stylesheet/script` (864-867)、`Contents.addStylesheet/addScript` (1736-1764) | P1 |
| R-181 | 提供 `views`、`getContents`、`hooks`、`themes`、`annotations`、`started` 访问 | `Rendition` (1021-1076) | P0 |

### 2.9 排版计算（Layout）

| 编号 | 需求 | 来源 | 优先级 |
|---|---|---|---|
| R-191 | 按容器尺寸、字号、流式计算每页/列尺寸与总页数 | `Layout.calculate/format/count` (1196-1226) | P0 |
| R-192 | 分栏（columns）、缩放（scaler）、适配（fit）、方向与书写模式 | `Contents.size/columns/scaler/fit/direction/writingMode` (1814-1869) | P0 |
| R-193 | 页面溢出的精确测量与内容尺寸度量 | `Contents.width/height/contentWidth/contentHeight/textWidth/textHeight/scrollWidth/scrollHeight/overflow*` (1609-1697) | P0 |

### 2.10 主题与排版样式（Themes）

| 编号 | 需求 | 来源 | 优先级 |
|---|---|---|---|
| R-201 | 注册/选择/更新主题：URL、规则对象、多主题批量注册、默认主题 | `Themes.register/default/registerThemes/registerUrl/registerRules/select/update` (1227-1313) | P0 |
| R-202 | 向已渲染内容注入主题、追加 CSS 规则与覆盖规则（含优先级） | `inject/add/override/overrides` (1313-1349) | P0 |
| R-203 | 全局字号与字体族调节 | `fontSize/font` (1349-1363) | P0 |
| R-204 | 主题变更即时生效且不丢失阅读位置 | 增补 | P0 |

### 2.11 标注（Annotations / Annotation）

| 编号 | 需求 | 来源 | 优先级 |
|---|---|---|---|
| R-211 | 添加/移除标注：highlight / underline / mark，支持自定义 class 与内联样式 | `Annotations.add/remove/highlight/underline/mark` (1365-1431) | P0 |
| R-212 | 标注与视图的挂载/卸载（跨章节重载后恢复） | `Annotation.attach/detach/update` (1468-1484) | P0 |
| R-213 | 遍历标注；按标注点击回调 | `each` (1431)、`cb` (1373) | P0 |
| R-214 | 全局显示/隐藏标注（API.md 标注为未实现） | `show/hide` (1435-1439) | P1 |
| R-215 | 获取标注文本（API.md 标注为未实现） | `text` (1492) | P1 |

### 2.12 内容桥接（Contents）

| 编号 | 需求 | 来源 | 优先级 |
|---|---|---|---|
| R-221 | 内容文档访问：root、viewport、css 注入 | `Contents.root/viewport/css` (1697-1721) | P0 |
| R-222 | 节点位置计算、Range 获取、节点/范围→CFI | `locationOf/range/cfiFromRange/cfiFromNode` (1727-1803) | P0 |
| R-223 | 类名操作、事件监听列表 | `addClass/removeClass/listenedEvents` (1764-1873) | P1 |
| R-224 | 将内容内 DOM 事件转发到宿主（点击、选区、滚轮、键盘、触摸） | `listenedEvents` (1869)、源码 `emit` | P0 |

### 2.13 Hook / Queue / 事件

| 编号 | 需求 | 来源 | 优先级 |
|---|---|---|---|
| R-231 | Hook：并行异步注入函数，全部完成后继续 | `Hook` (1076-1112) | P1 |
| R-232 | 渲染任务队列：入队、出队、执行、清空、暂停/恢复 | `Queue` (1112-1162) | P1 |
| R-233 | 类型化事件总线（rendered/relocated/displayed/linkClicked/markClicked/selected/openFailed 等） | 增补（源码事件未在 API.md 完整列出） | P0 |

### 2.14 工具层

| 编号 | 需求 | 来源 | 优先级 |
|---|---|---|---|
| R-241 | Core 工具：DOM/几何/索引/节点遍历/选择器/Blob 与 base64/请求动画帧/uuid | `Core` (1913-2308) | P1 |
| R-242 | 仅保留内核实际依赖的子集，其余作为可选工具导出或移除 | 增补（收敛 API 面） | P2 |

---

## 3. 现有实现短板（事实核对，作为增补依据）

1. **iframe 默认 `sandbox="allow-same-origin"`**（`epubjs/src/managers/views/iframe.js:94`），仅按选项追加 `allow-scripts` / `allow-popups`。默认禁脚本是好的安全基线，但需要明确的 `scripted` 开关与风险提示。
2. API.md 中 `Annotations.show/hide`、`Annotation.text` 标注为「Not Implemented」；`spread` 的 landscape/portrait/both 标注 TODO。
3. 无内置：全文搜索、书签、笔记/批注持久化、TTS/朗读、划词悬浮菜单、翻页动画、词典翻译、图片查看器、手势配置。
4. 位置生成（locations）同步遍历全部章节，大书可能卡顿；结果存储依赖 localStorage。
5. 缺少完整事件文档与类型化的插件接口；Manager/View 可替换但约定未文档化。
6. API 偏「过程式回调 + 全局副作用」，未区分核心与 UI，无 SSR/无框架集成约束说明。
7. 仓库已附带 `types/*.d.ts`，但它是给 JS 实现打的类型补丁；重构应以 TS 源码为单一事实来源。

---

## 4. 增补需求：阅读体验规划（核心增补）

> 编号 `E-xxx`。所有增补项均需保持「内核可裁剪」：不引入 UI 也能使用内核。

### 4.1 选中文本与悬浮菜单扩展接口（重点）

**目标**：用户选中任意文本（鼠标拖选、触控长按、手写笔、键盘 Shift+方向键）后，出现可扩展、可主题化、跨端可用的悬浮操作菜单，第三方可注册自己的动作，而无需修改内核。

| 编号 | 需求 | 优先级 |
|---|---|---|
| E-101 | **选区捕获**：监听 iframe 内 `selectionchange` / `pointerup` / `touchend` / 键盘选区；去抖后生成稳定的选区事件；忽略折叠选区与空选区 | P0 |
| E-102 | **SelectionContext 数据模型**（类型公开）：`text`、`cfiRange`、`startCfi/endCfi`、`href/sectionIndex`、`range`（克隆）、`rects`（相对阅读视口与宿主视口的矩形）、`isCollapsed`、`pointerType`（mouse/touch/pen/keyboard）、`direction`、`anchor/offset` | P0 |
| E-103 | **选区跨端归一**：支持单页双栏、双页跨页（同一章节内左右页）、跨章节选区时给出多段 CFI 或明确限制；拖选自动滚动；跨 iframe 坐标换算正确（含滚动偏移、CSS 缩放） | P1 |
| E-104 | **移动端选择增强**：长按选中与原生 selection 兼容；自定义拖拽手柄（起点/终点）用于微调选区；避免与翻页手势冲突；选中态不触发翻页 | P0 |
| E-105 | **菜单宿主与定位**：菜单渲染在宿主文档 Shadow DOM 覆盖层；基于选区矩形锚定，支持上方/下方翻转、水平钳制、视口边界避让、键盘/缩放/滚动时重新定位或关闭；不被 iframe 裁剪；不随内容缩放 | P0 |
| E-106 | **菜单生命周期与事件**：`selection:change`、`selection:clear`、`selection:menu:open`、`selection:menu:close`、`selection:action:invoke`；打开期间点击外部/Esc 关闭；滚动/翻页时关闭；选区变化时刷新 | P0 |
| E-107 | **动作注册接口（扩展点）**：`registerSelectionAction(action)` / 声明式 `actions` 配置；字段：`id`、`label`（i18n key 或函数）、`icon`、`group`、`priority/order`、`when(ctx) => boolean`、`disabled?(ctx)`、`onSelect(ctx) => void | Promise`、`overflow`（是否收入更多菜单）、`shortcut?`。重复注册覆盖或报错策略明确 | P0 |
| E-108 | **分组与折叠**：按 group 分隔（如「标记」「工具」「分享」）；动作过多时自动收入「更多」；内置动作可被禁用/重排；移动端限制可见项并保证触控目标 ≥ 44px | P0 |
| E-109 | **内置动作集**（由内置插件实现，而非硬编码在菜单组件）：高亮（多颜色）、下划线、写笔记、复制（保留段落格式）、全文搜索选中词、查询/翻译（接入词典 provider）、从此处朗读、分享/导出选中文本、移除标注（点击已有标注时） | P0/P1 |
| E-110 | **异步与竞态**：动作可异步执行并显示 loading；选区关闭后完成的动作不应误用旧选区；动作抛错不影响菜单关闭与阅读 | P0 |
| E-111 | **标注联动**：点击已有高亮/下划线时打开「标注菜单」（改色、编辑笔记、删除、复制）；已有标注覆盖选择时的优先级规则；选区与标注重叠时的渲染不破坏 DOM 结构（使用 CSS Highlight API 或可回退的包裹方案） | P0 |
| E-112 | **无障碍与键盘**：菜单 `role="menu"`、`aria-label`，方向键切换、Enter 触发、Esc 关闭、焦点返回阅读区；屏幕阅读器可获知选区文本 | P1 |
| E-113 | **主题与品牌定制**：菜单支持 CSS 变量 token / slot 渲染函数，宿主可完全替换 UI；RTL 与深色主题 | P1 |
| E-114 | **安全**：动作 `label`/html 不直接拼接未转义的 HTML；插件动作不能访问未授权内部对象；复制/分享受浏览器权限约束 | P0 |

**接口草图（示意，待类型评审）**

```ts
interface SelectionAction {
  id: string;
  label: string | ((ctx: SelectionContext) => string);
  icon?: string;
  group?: 'mark' | 'tool' | 'share' | string;
  order?: number;
  when?: (ctx: SelectionContext) => boolean;
  disabled?: (ctx: SelectionContext) => boolean;
  overflow?: boolean;
  run: (ctx: SelectionContext) => void | Promise<void>;
}

interface SelectionMenuOptions {
  enabled?: boolean;
  actions?: SelectionAction[] | ((defaults: SelectionAction[]) => SelectionAction[]);
  maxVisible?: number;            // 超出进入「更多」
  anchor?: 'auto' | 'above' | 'below';
  renderer?: SelectionMenuRenderer; // 自定义渲染
}
```

### 4.2 翻页与阅读动效

| 编号 | 需求 | 优先级 |
|---|---|---|
| E-201 | 翻页模式：水平翻页（单页/双页）、垂直滚动、连续滚动（scrolled-continuous）、自动（按书/章节 layout） | P0 |
| E-202 | 可插拔翻页效果：`none`（瞬时）、`fade`、`slide`（覆盖/推动）、`curl`（仿真卷页，可选） | P1 |
| E-203 | 动画规格：时长可配（默认 200–300ms）、缓动曲线、可中断/可快速连击、翻页期间禁止重入；遵循 `prefers-reduced-motion` 自动降级为 `none` | P0 |
| E-204 | 跟手拖动：手指/鼠标拖动时页面跟随位移，超过阈值则翻页，否则回弹；不影响文本选择与纵向滚动 | P0 |
| E-205 | 跨章无缝翻页：章节末尾翻到下一章、章节开头回退上一章；动画期间预加载目标章节 | P0 |
| E-206 | RTL 与双页映射：右到左翻页方向、双页时封面单页、跨章双页合并规则、居中留白策略 | P0 |
| E-207 | 交互输入：左右点击区域（可配置比例）、键盘（←/→/PageUp/PageDown/Space/Home/End）、滚轮/触控板、触摸滑动、手写笔；输入冲突仲裁 | P0 |
| E-208 | 滚动模式细节：惯性滚动、章节拼接、滚到边界自动加载下一章、滚动进度条、回到顶部/底部 | P0 |
| E-209 | 动效性能：只动画 transform/opacity，避免重排；60fps 目标；低端机自动降级；动画中使用快照或 GPU 层 | P1 |

### 4.3 排版、主题与个性化阅读设置

| 编号 | 需求 | 优先级 |
|---|---|---|
| E-301 | 阅读设置项：字号、行高、字距、段间距、页边距、对齐方式、首行缩进、字体族、最大阅读宽度、分栏/单栏 | P0 |
| E-302 | 主题：浅色、深色、护眼（米黄/豆沙绿）、自定义；跟随系统 `prefers-color-scheme`；夜间图片处理仅 `none | dim`（禁止默认 invert）；自定义主题 token；样式覆盖三档 `original/assist/forced-accessibility`，分页 CSS 永远保留（评审 B4） | P0 |
| E-303 | 出版商样式与用户覆盖的优先级策略：用户设置可覆盖但不破坏书籍必要布局；「原始排版」开关 | P1 |
| E-304 | 字体加载：内置/自定义字体、`@font-face` 注入、FOUT/FOIT 控制、字体缺失回退、字体混淆解密后加载 | P1 |
| E-305 | 书写模式：横排/竖排（`writing-mode`）、RTL 内容、混合方向章节 | P1 |
| E-306 | 设置变更即时生效且保持阅读位置（CFI 锚定、重排后回到同一段落/字符）；设置持久化并支持按书覆盖/全局默认 | P0 |
| E-307 | 预分页（fixed-layout）适配：缩放（适应宽度/高度/原始尺寸）、双页固定版式、横竖屏旋转、页面缩放与拖拽平移 | P1 |

### 4.4 目录、进度、书签与搜索

| 编号 | 需求 | 优先级 |
|---|---|---|
| E-401 | 目录面板：多级嵌套、当前章节自动高亮、点击跳转、折叠记忆、landmarks/页列表入口、无目录回退按脊柱生成 | P0 |
| E-402 | 阅读进度：顶部/底部进度条、章节内页码（如 12/28）与全书百分比、剩余时间估算（可选，基于阅读速度） | P0 |
| E-403 | 章节跳转：上一章/下一章、拖动进度条跳转、输入页码/百分比跳转 | P1 |
| E-404 | **书签**：添加/删除/列表/跳转；多书签；书签可附文字摘要；持久化；导出 | P0 |
| E-405 | **全文搜索**：跨章节异步搜索、流式返回结果、大小写不敏感、中文/英文短语匹配、结果上下文片段、高亮匹配、点击跳转并定位、无结果/超时反馈；忽略脚本/样式文本；支持正则或全词的扩展选项 | P0/P1 |
| E-406 | 搜索索引：大书增量/后台建立，避免阻塞阅读；不生成持久索引时单次扫描可取消 | P1 |

### 4.5 标注、笔记与知识沉淀

| 编号 | 需求 | 优先级 |
|---|---|---|
| E-501 | 高亮多色（主题适配色）、下划线、波浪线、批注（附文字）；标注样式可被用户主题覆盖；高亮在深色模式下对比度足够；渲染仅用 CSS Custom Highlight API 或 Range 几何 overlay，不改正文 DOM（评审 B3） | P0 |
| E-502 | **笔记**：为一段标注添加/编辑/删除富文本或纯文本笔记；笔记列表侧栏；点击笔记跳转原文 | P0 |
| E-503 | 标注列表与筛选：按章节/颜色/类型/时间；全部标注汇总页；导出 Markdown/JSON | P1 |
| E-504 | **双锚点持久化**：CFI + 原文指纹（前后文与选中文本），章节内容变化时回退模糊匹配；重排/字号变化后标注位置仍准确 | P0 |
| E-505 | 重叠标注：部分重叠、嵌套、同范围多类型（高亮+下划线）的渲染与删除不互相破坏；合并策略明确 | P1 |
| E-506 | 跨页/跨章标注：选区跨越页边界时按页拆分渲染，逻辑上仍是一个标注 | P1 |
| E-507 | 标注数据模型（类型化、版本化）：`id`、`type`、`cfiRange`、`text`、`note`、`color`、`createdAt`、`updatedAt`、`chapterHref`、`page?`、`extra` | P0 |
| E-508 | 标注事件：新增/更新/删除/点击/悬停，供宿主同步与自定义 UI 使用 | P0 |

### 4.6 朗读（TTS）与无障碍

| 编号 | 需求 | 优先级 |
|---|---|---|
| E-601 | 朗读提供者接口（`SpeechProvider`）：可接 Web Speech API 或外部/云端 TTS；按句子/段落切分，当前句高亮，自动翻页，暂停/继续/倍速/跳句，跨章连续播放 | P1 |
| E-602 | 无障碍：键盘可完成全部操作、焦点可见且不丢失、正确语义角色与标签、屏幕阅读器兼容（含 iframe 内容可读）、不依赖颜色传达信息、支持 200% 缩放与高对比 | P0 |
| E-603 | 动效降级：`prefers-reduced-motion`；减少动画时翻页无过渡 | P0 |

### 4.7 词典、翻译与内容增强（扩展生态）

| 编号 | 需求 | 优先级 |
|---|---|---|
| E-701 | 词典/翻译 provider 接口，通过选中菜单动作调用，弹出释义面板；可替换为任意词典服务 | P2 |
| E-702 | 点击图片打开查看器（缩放、平移、旋转、双指手势）；长按保存（受权限限制） | P1 |
| E-703 | 表格横向滚动/缩放；大图不撑破版面；SVG 正常渲染 | P1 |
| E-704 | 脚注/尾注：单击跳转、返回原位置、悬浮预览（可选） | P1 |
| E-705 | 内部链接（章节/锚点）跳转、外部链接安全打开（新窗口 + `noopener`）、返回历史栈 | P0 |
| E-706 | 音视频与媒体叠加（EPUB3 media overlays）基础播放；缺少编解码时降级提示 | P2 |

### 4.8 手势与输入适配

| 编号 | 需求 | 优先级 |
|---|---|---|
| E-801 | 点击区域：左/中/右可配置（左翻、菜单、右翻）；长按选择；双击/三击可选行为 | P0 |
| E-802 | 手势：横向滑动翻页、纵向滑动滚动、捏合缩放字号（或固定版式缩放）、双指旋转固定版式；手势可开关与灵敏度配置 | P0 |
| E-803 | 输入仲裁：文本选择优先于翻页；滚动优先于横向翻页（斜向手势按主轴判定）；弹层打开时禁用阅读手势 | P0 |
| E-804 | 桌面输入：滚轮/触控板、键盘、右键菜单（可选自定义）、鼠标侧键 | P1 |
| E-805 | 工具栏显隐：点击中间切换沉浸式工具栏/页眉页脚；全屏模式；屏幕常亮（Wake Lock，可选） | P1 |

### 4.9 多端响应式与集成

| 编号 | 需求 | 优先级 |
|---|---|---|
| E-901 | 断点适配：手机单页 + 底部/顶部工具栏；Pad 双页/单页按宽度阈值；桌面双页/居中最大宽度；横竖屏切换重排 | P0 |
| E-902 | 移动端安全区（`env(safe-area-inset-*)`）、浏览器地址栏伸缩导致的视口变化（使用 VisualViewport/dvh）、滚动锁定 | P0 |
| E-903 | 折叠屏/分屏/窗口缩放：尺寸变化去抖重排，保持位置 | P1 |
| E-904 | 组件样式隔离：Shadow DOM / CSS 变量 / 不污染宿主的全局样式；可挂载到任意容器与 WebView | P0 |
| E-905 | 框架集成：框架无关的内核与 Web Component；可选 React/Vue 封装；SSR 安全（导入时不访问 `window`/`document`） | P1 |
| E-906 | PWA/离线：Service Worker 缓存书籍与资源、离线打开、存储配额提示 | P2 |
| E-907 | 配置化组件：属性/选项控制工具栏、主题、菜单动作、语言；编程式 API + 事件 + 插槽 | P0 |
| E-908 | 国际化：UI 文案可替换、RTL 界面、日期与数字格式 | P1 |

### 4.10 性能与鲁棒性

| 编号 | 需求 | 优先级 |
|---|---|---|
| E-1001 | 性能预算（建议）：首屏可读 < 1.5s（中位数、常见 5MB 书）；翻页响应 < 100ms 触发、动画 60fps；内存随章节释放可控；大书（50MB+ / 千章）可打开与跳转 | P0 |
| E-1002 | 懒加载：仅渲染当前与相邻章节；离开远距离章节卸载 DOM；预渲染下一章；资源按需读取 | P0 |
| E-1003 | 大书解析与位置生成放 Worker，可取消/分片；不阻塞主线程 | P1 |
| E-1004 | 异常恢复：损坏 ZIP/缺失 OPF、非法 CFI、缺章、图片加载失败、字体加载失败均有降级与可读错误提示；不白屏 | P0 |
| E-1005 | 重试与超时：网络请求可配置超时、失败重试、离线缓存命中；请求可取消 | P1 |
| E-1006 | 存储配额与降级：localStorage 满时降级内存存储并提示 | P1 |

### 4.11 安全与隐私

| 编号 | 需求 | 优先级 |
|---|---|---|
| E-1101 | iframe 默认 `sandbox="allow-same-origin"`（禁脚本）；书籍脚本执行需显式 `allowScriptedContent` 且文档化风险 | P0 |
| E-1102 | 内容净化：书名/目录/标注文本/笔记在渲染到宿主 UI 前统一转义；禁止未净化 HTML 注入 | P0 |
| E-1103 | 链接协议白名单：外部链接仅允许 `http/https/mailto/tel`；拒绝 `javascript:`、`data:`（图片除外）等 | P0 |
| E-1104 | 不执行书内事件处理属性；`addScript` 等宿主级注入仅限可信代码；CSP 建议与文档 | P1 |
| E-1105 | 隐私：阅读记录/笔记默认仅本地；同步与云端 TTS 需用户授权；不发送书籍内容到第三方除非该 provider 被启用 | P0 |
| E-1106 | 依赖与供应链：锁定依赖、审计、最小权限；不引入不必要的遥测 | P1 |

### 4.12 插件与扩展架构

| 编号 | 需求 | 优先级 |
|---|---|---|
| E-1201 | 插件定义：`install(reader, api)` 注册生命周期、动作、手势、菜单项、事件钩子；`dispose` 干净卸载 | P1 |
| E-1202 | 扩展点清单：选中菜单动作、标注类型/渲染器、主题、翻页效果、TTS provider、词典 provider、存储适配器、请求适配器、自定义 Manager/View、工具栏按钮/面板、快捷键 | P1 |
| E-1203 | 事件总线类型化：`on/off/once`，事件 payload 类型公开；避免全局 `window` 事件泄漏 | P0 |
| E-1204 | 版本与兼容：公开 API 语义化版本；插件声明兼容版本；废弃策略 | P2 |

### 4.13 数据持久化与同步

| 编号 | 需求 | 优先级 |
|---|---|---|
| E-1301 | `StorageAdapter` 接口（get/set/remove/clear），默认 localStorage/IndexedDB，可替换为远端；按书 key 分命名空间 | P0 |
| E-1302 | 持久数据：最后阅读位置（CFI + 文本摘要）、阅读设置、标注/笔记/书签、主题（可按书覆盖）、locations 缓存（可选） | P0 |
| E-1303 | 数据版本与迁移；损坏数据容错（回退默认值）；多标签页同时阅读的冲突策略（最后写入/合并） | P1 |
| E-1304 | 导入/导出阅读数据；跨设备同步由宿主实现（提供适配器即可） | P2 |

---

## 5. 非功能与工程要求

| 编号 | 要求 |
|---|---|
| N-101 | **TypeScript**：`strict` 模式；公开 API 完整类型；无 `any` 泄漏到公开面；类型测试（`tsd`/`expect-type`）。 |
| N-102 | 产物：ESM 为主，兼容 CJS/UMD（或仅 ESM + bundler）；`sideEffects: false` 可 tree-shaking；核心与 UI 分包。 |
| N-103 | 浏览器支持：iOS Safari（近两代）、Android Chrome、桌面 Chrome/Edge/Firefox/Safari；微信/各 App WebView（以 Chromium 内核为主）验证。 |
| N-104 | 测试：单元（CFI、路径、位置、布局、选区坐标换算、持久数据）、集成（打开/翻页/跳转/重排/标注/搜索）、E2E（Playwright，多视口：手机/Pad/桌面）、视觉回归（主题/菜单）、无障碍检查。 |
| N-105 | 测试书库：至少覆盖可重排中英文、固定版式、竖排/RTL、多级目录、带图片/表格/脚注、含脚本（拒绝与允许）、损坏文件、大书。 |
| N-106 | 文档：API 参考（由 TS 生成）、迁移对照表（epub.js API → 新 API）、扩展开发指南、示例应用。 |
| N-107 | 包体预算：核心 gzip 目标 ≤ 100KB（不含 UI/翻页特效）；按需加载动画/特效/词典。 |
| N-108 | 代码质量：lint、格式化、CI 类型检查 + 测试 + 构建；变更记录。 |
| N-109 | 许可合规：参考 epub.js 实际为 **BSD-2-Clause**（`epubjs/license`、`epubjs/package.json:28`；此前文档误写为 BSD-3-Clause，已更正），重构需保留必要版权声明并明确新许可。 |

---

## 6. 优先级与分期建议（待评审）

| 阶段 | 内容 | 出口标准 |
|---|---|---|
| M0 内核 | R-101~R-181、R-191~R-203、R-211~R-224、N-101~N-105 | 现有 EPUB 样例可打开、分页/滚动、跳转、主题、基础标注；单测与 E2E 基线通过 |
| M1 基础阅读 | E-101~E-110 选中菜单、E-201~E-208 翻页、E-301~E-302/306 设置、E-401~E-402 目录进度、E-701~E-705 脚注链接、E-801~E-803 手势、E-901~E-904 多端、E-1101~E-1105 安全、E-1301~E-1302 持久化 | 手机/Pad/桌面三端可完成「打开—阅读—翻页—选词—高亮—回目录—重开恢复位置」 |
| M2 体验增强 | 书签/搜索、笔记与标注列表、翻页动效、E-113/E-114、TTS、图片查看器、竖排、预分页适配、Worker 性能、插件接口 | 长书与多端体验验收；无障碍检查通过 |
| M3 生态 | 词典/翻译、同步适配、离线 PWA、更多扩展点与自定义主题 | 第三方插件示例可独立发布 |

---

## 7. 验收要点示例（可观察行为）

1. **打开**：给定 20 个测试 EPUB（含固定版式、竖排、RTL、损坏），打开成功/失败提示明确，无白屏；打开失败可重试或更换文件。
2. **定位**：同一 CFI 在重排前后（字号 12→24、窗口缩放、横竖屏切换）都能回到同一段文字可见位置，误差 ≤ 1 段。
3. **选中菜单**：鼠标拖选、手机长按、键盘 Shift+方向键均能唤起；自定义 action 在 `when` 为真时出现、点击后收到正确 `SelectionContext`；菜单不超出视口；滚动/翻页自动关闭；`Esc` 关闭并恢复焦点。
4. **翻页**：连续快速点击 20 次不丢页、不重复渲染；章节边界翻页无缝；`prefers-reduced-motion` 下无动画；RTL 双页顺序正确。
5. **标注**：高亮后切换主题/字号/设备宽度，标注仍在原文字；点击标注打开菜单可改色/删除；重叠高亮删除其一不影响其余。
6. **搜索**：跨 200 章搜索在可接受时间内返回（建议 ≤ 2s），结果可跳转并高亮，取消搜索无残留状态。
7. **安全**：含 `<script>` 与 `javascript:` 链接的 EPUB 默认不执行脚本、链接被拦截；恶意书名/目录项不会在宿主 UI 注入 DOM。
8. **性能**：中端手机打开 5MB 书首屏 < 1.5s；翻页触发到内容可见 < 100ms；50MB 书可打开并跳转不崩溃。
9. **无障碍**：仅键盘可完成打开—翻页—选词—高亮—查看目录；屏幕阅读器能读出当前章节与选中文本。

---

## 8. 风险与待决策问题

| 风险/问题 | 影响 | 建议 |
|---|---|---|
| 视图承载选择：iframe vs Shadow DOM 内联 | 影响样式隔离、选区/事件、性能、无障碍 | **评审 B1：首版 iframe-only**；内部保留 `ContentView` 抽象，不公开承诺 inline |
| 翻页特效（卷页）实现成本高且低端机掉帧 | 排期与体验 | 首版做 `none/fade/slide`，`curl` 作为可选插件并自动降级 |
| 高亮渲染方案（评审 B3 修订） | 兼容与稳定性 | CSS Custom Highlight API 为主；不支持时使用 Range 几何 overlay（SVG/绝对定位矩形）；**禁止 DOM 包裹**，均不改正文 DOM |
| 跨页选区与跨章选区语义 | 复杂度 | 首版支持章内跨页；跨章选区明确提示或拆分为多个标注 |
| 大书 locations 生成成本 | 首屏时间 | 懒生成 + Worker + 缓存；未生成时用章节+章节内百分比估算 |
| 是否支持书内脚本（交互式 EPUB3） | 安全与兼容 | **评审 B7：首版硬禁**（同源直连 + allow-scripts 不成立）；后续若支持须独立 origin/opaque sandbox + 严格 postMessage |
| 是否需要同步/账号/云 TTS | 范围膨胀 | 只提供适配器接口，不内置服务端 |
| 参考实现许可证与代码复用边界 | 法务 | 仅参考公开 API 与行为，新实现独立编写；保留 BSD 声明并明确新项目许可 |

---

## 附录 A：epub.js API 章节 → 本需求映射索引

`ePub`(3)→R-101；`Book`(20)→R-101~R-108, R-122；`Url`/`Path`(183-288)→R-104；`Spine`/`Section`(289-424)→R-131~R-135；`Locations`(425-526)→R-161~R-166；`Container`/`Packaging`(526-570)→R-121~R-124；`Navigation`(571-628)→R-141~R-144；`Resources`(628-688)→R-103, R-114；`PageList`(689-758)→R-143；`Archive`(759-847)→R-111~R-113；`Rendition`(848-1076)→R-171~R-181；`Hook`/`Queue`(1076-1162)→R-231~R-232；`Layout`(1162-1226)→R-191~R-193；`Themes`(1227-1364)→R-201~R-204；`Annotations`/`Annotation`(1365-1496)→R-211~R-215；`EpubCFI`(1496-1598)→R-151~R-155；`Contents`(1598-1873)→R-192~R-193, R-221~R-224；`Mapping`(1873-1913)→R-164；`Core`(1913-2308)→R-241~R-242。

---

## 9. 补充需求（第二轮约束落地）

### 4.14 字符编码支持（E-1401 ~ E-1408，约束 B）

| 编号 | 需求 | 优先级 |
|---|---|---|
| E-1401 | **OPF / 容器 XML 解码**（评审 B5）：先看 BOM与 UTF-16 原始字节模式（UTF-32 BOM 不误判为 UTF-16），再读 ASCII-compatible 的 XML 声明 `encoding` → 默认 UTF-8；默认严格解码（`fatal:true` 验证），仅显式 lenient 模式允许 U+FFFD 并产生诊断 | P0 |
| E-1402 | **XHTML / HTML 解码**（评审 B5修订）：XHTML 按 XML 声明语义；真正的 HTML 才按 `<meta charset>` → `<meta http-equiv="Content-Type">` sniff → 默认 UTF-8；支持 GBK/GB18030、Big5、Shift_JIS、EUC-JP、EUC-KR、ISO-8859-1、Windows-1252，保留 declared 与 codec 两字段 | P0 |
| E-1403 | **ZIP 内文件名解码**（评审 B5修订）：通用标志位 bit 11（UTF-8）→ Info-ZIP Unicode Path 扩展字段 0x7075（需 CRC 校验）→ 显式 legacy 编码/CP437（默认）；UTF-8/GBK 猜测仅作带告警的恢复路径；文件名与实际资源路径（manifest href 解码后）正确对应。**实现约束**：ZIP 读取库必须暴露原始文件名字节与 flags，JSZip 不可用（见 G5） | P0 |
| E-1404 | **NCX / HTML TOC / 资源 CSS 解码**：CSS `@charset` 与 BOM，解码后**必须剥离/改写** `@charset`（否则以 UTF-8 重新投递时浏览器会按 GBK 二次解码导致乱码）；导航文档按 E-1402 解码，目录文字不乱码 | P0 |
| E-1405 | **编码 API**：`BookOpenOptions.defaultEncoding?`（默认 UTF-8）与单文件覆盖（键为归档根相对路径）；优先级 `override > BOM > 声明 > hint > defaultEncoding > utf-8`；解码后的文本以 `string` 交付，所有 CFI 基于 DOM 文本节点偏移（不再受原始字节影响） | P1 |
| E-1406 | **流式与大文件**：`TextDecoder` 按 `Uint8Array` 解码，不经过 `binary string` 中转；避免大章节转义失真；非 UTF-8 编码下正确识别 `<?xml …?>` 与 meta 位置（在前 1024 字节内）；**投递归一化**：把已解码文本加载到 iframe/srcdoc/Blob（UTF-8 传输）前，必须将遗留的 XML `encoding`、`<meta charset>`/http-equiv 统一改写为 UTF-8（只改声明，不改正文 DOM，不违反 E-1501） | P1 |
| E-1407 | **检测结果可观察**（评审 B5）：`BookSummary.encodings` 记录 `EncodingDiagnostic`（declared/codec/source/replacementCount/warnings，键为归档根相对路径）；不随懒加载变化，懒加载诊断走 `encoding:detected` 事件；字符串来源不伪造 | P1 |
| E-1408 | **测试**：使用真实编码样本（UTF-8、UTF-16LE/BE、GBK、GB18030、Big5、Shift_JIS、EUC-JP、EUC-KR、ISO-8859-1）验证书名、目录、正文、CSS、标注文本、搜索均无乱码；iOS Safari/WebView 逐 label 运行时 probe 与真机样本，不支持时受控 fallback | P0 |

### 4.15 原生 XHTML + CSS 排版（E-1501 ~ E-1506，约束 C）

内核**不自研文字排版引擎**；正文由浏览器对 EPUB 自带 XHTML + CSS 原生排版，内核只负责阅读容器、分页/滚动切换、缩放、样式覆盖、测量与定位。

| 编号 | 需求 | 优先级 |
|---|---|---|
| E-1501 | 章节内容按 EPUB 提供的 XHTML 文档原样加载到 iframe/Shadow DOM，不重写 DOM 文本结构、不重排段落、不做断行/断词/避头尾计算 | P0 |
| E-1502 | 保留并应用书籍自带 CSS（内联 `<style>`、外链 stylesheet、`@font-face`、`@media`、CSS 变量）；样式加载失败时有回退提示 | P0 |
| E-1503 | 内核分页使用浏览器自身排版结果（CSS multicolumn / 视口滚动 / `getBoundingClientRect` / Range 测量），不自行计算字形与行宽 | P0 |
| E-1504 | 用户设置通过注入覆盖 CSS 实现（字号、行高、字距、段距、边距、字体、对齐、主题）；`originalStyles` 时可全部关闭 | P0 |
| E-1505 | 固定版式（pre-paginated）使用 XHTML 自带 viewport 尺寸并按比例缩放/平移容器，不重排内容 | P0 |
| E-1506 | 允许的「排版辅助」仅限：容器几何计算、列宽/列数、缩放变换、空白填充、翻页动画层；不得实现文本断行或字体度量算法。三条互斥路径：reflowable paginated=CSS columns；reflowable scrolled=原生滚动；pre-paginated=viewport 缩放/平移/拼 spread，不走 columns | P0 |

### 4.16 对接口草案与里程碑的影响（v1.1 调整）

- `BookSummary` 增加 `encodings: Readonly<Record<string, string>>`；`BookOpenOptions` 增加 `defaultEncoding?: string`。
- M0 增加任务 `T0.8 编码解码模块`（`core` 纯函数 + 单测，覆盖 E-1401~E-1408）；M1 增加 `T1.10 编码样本 E2E 冒烟`。
- 所有「自研排版」相关设计一律否决；分页引擎验收改为「浏览器原生分页下的测量准确性与性能」。

---

## 10. 设计评审修订（v1.2，2026-12-25）

评审报告见 `docs/review/design-review-v1.1.md`（结论：不通过；已按 B1~B8 修订设计）。

| 评审项 | 修订结果 | 落点 |
|---|---|---|
| B1 坐标系/双视图 | 首版 iframe-only；显式 `CoordinateSpace` + `ViewTransform`；跨章选区首版不支持 | §4.1、接口 v1.2 |
| B2 分页路径 | reflowable paginated=CSS columns；scrolled=原生滚动；pre-paginated=viewport 缩放/平移/拼 spread | E-1506、计划 §2.2 |
| B3 高亮 | CSS Highlight + Range 几何 overlay；禁止 DOM 包裹；`hitTest(ContentPoint)` | E-501、接口 v1.2 |
| B4 样式覆盖 | 三档 `original/assist/forced-accessibility`；图片仅 `none/dim`；分页 CSS 永保留 | E-302、E-1504 |
| B5 编码 | 确定性规则、严格解码、诊断对象、ZIP 0x7075 校验、EUC-JP/EUC-KR 纳入验收、运行时 probe | E-1401~E-1408 |
| B6 生命周期 | `readerFactory.open({source,container,config})` / `openBook`；事件只读订阅；导航串行；`dispose` 幂等异步；`SelectionContext` 增 `id/revision/signal/range()` | 接口 v1.2 |
| B7 脚本安全 | 首版硬禁书内脚本，移除 `allowScriptedContent` | E-1101 |
| B8 M0 范围 | 拆为 M0a 可行性验证门（V1~V7）+ M0b walking skeleton | 计划 §3.0 |

**影响**：在 M0a 证据齐全并经 Expert 复审通过前，不冻结公开接口、不进入 M0b 完整开发。
