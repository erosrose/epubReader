/**
 * 新一代 EPUB 阅读器组件 — 公开接口定义草案 v1（TypeScript）
 *
 * 说明：
 * - 本文件是接口评审草案，不包含实现；用于锁定类型与行为约定。
 * - 命名空间按层划分：Core / Engine / UI / Extensions / Adapters。
 * - 所有公开接口均不使用 `any`；内部扩展数据统一使用 `JsonValue`。
 * - 对应需求编号见 docs/requirements-v1.md（R-xxx / E-xxx / N-xxx）。
 */

/* ============================================================================
 * 1. 基础类型
 * ==========================================================================*/

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

/** 阅读方向。 */
export type Direction = 'ltr' | 'rtl';

/** 内容布局模式。 */
export type LayoutMode = 'reflowable' | 'pre-paginated';

/** 内容流式模式。 */
export type FlowMode = 'paginated' | 'scrolled' | 'scrolled-continuous' | 'scrolled-doc' | 'auto';

/** 双页策略。 */
export type SpreadMode = 'none' | 'auto' | 'both' | 'landscape' | 'portrait';

/** 翻页效果标识；内置为 none / fade / slide，curl 为可选插件（E-202）。 */
export type PageTransitionName = 'none' | 'fade' | 'slide' | 'cover' | 'curl' | (string & {});

/** 跨章选区（评审 B1）：原生 Selection 不能跨两个 iframe，首版仅支持章内；'reject' 即超出章节的选区不被接受。 */
export type CrossChapterSelectionPolicy = 'reject';

/** 输入设备类型。 */
export type PointerKind = 'mouse' | 'touch' | 'pen' | 'keyboard' | 'unknown';

/**
 * 坐标空间（评审 B1）：不混用。
 * - 'content-client'：iframe 内容文档内的 getClientRects() 原始值（已含 iframe 内 scroll，不得再加 scroll）。
 * - 'host-client'：宿主视口坐标，经 `ViewTransform` 变换得到（已处理 border、父级 transform/scale、VisualViewport）。
 * - 'host-local'：相对阅读容器左上角的坐标。
 */
export type CoordinateSpace = 'content-client' | 'host-client' | 'host-local';

/** 矩形（CSS 像素），必须显式标注坐标空间。 */
export interface Rect {
  readonly space: CoordinateSpace;
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

/**
 * 视图变换矩阵（评审 B1）：content-client → host-client。
 * 2D 仿射矩阵按 CSS matrix(a,b,c,d,e,f) 语义；同时处理 iframe border、父级 transform/scale、fixed-layout 缩放。
 */
export interface ViewTransform {
  readonly matrix: readonly [number, number, number, number, number, number];
  /** 变换的基准视口尺寸（用于 VisualViewport 偏移修正）。 */
  readonly hostViewport: { readonly width: number; readonly height: number };
}

/** 选区/指针的 content-local 坐标（供 hitTest 与动作使用）。 */
export interface ContentPoint {
  readonly sectionIndex: string;
  readonly href: string;
  readonly x: number;
  readonly y: number;
  readonly space: 'content-client';
}

/** 统一的可释放资源接口。 */
export interface Disposable {
  dispose(): void;
}

/** 可取消的异步操作句柄。 */
export interface Cancelable {
  cancel(): void;
}

/** 未就绪时返回的进度状态（R-163 / R-165）。 */
export interface DisplayedLocation {
  /** 当前章节内的页序号（0 起或 1 起由实现约定，需在 API 文档写明）。 */
  readonly page: number;
  /** 当前章节总页数（滚动模式为 0/1）。 */
  readonly total: number;
}

/** 一个渲染位置点。 */
export interface LocationPoint {
  /** 脊柱索引（字符串形式以兼容 epub.js）。 */
  readonly index: string;
  /** 章节 href（书内相对路径）。 */
  readonly href: string;
  /** 该位置的 CFI。 */
  readonly cfi: string;
  /** 全书位置序号（locations 生成后可用）。 */
  readonly location: number | null;
  /** 全书百分比 [0, 1]；未生成 locations 时为估算值。 */
  readonly percentage: number;
  /** 章节内页码信息。 */
  readonly displayed: DisplayedLocation;
}

/** 一次渲染后的位置范围（对应 Rendition.location，R-163）。 */
export interface RenderedLocation {
  readonly start: LocationPoint;
  readonly end: LocationPoint;
  readonly atStart: boolean;
  readonly atEnd: boolean;
}

/* ============================================================================
 * 2. 书籍与元数据（R-101 ~ R-124）
 * ==========================================================================*/

export interface BookMetadata {
  readonly title: string;
  readonly subtitle?: string;
  readonly authors: readonly string[];
  readonly language: string;
  readonly identifier: string;
  readonly publisher?: string;
  readonly publishedAt?: string;
  readonly description?: string;
  /** 原始 meta 项，键保持 OPF 原名。 */
  readonly raw: Readonly<Record<string, readonly string[]>>;
}

export interface SpineItem {
  readonly index: number;
  readonly id: string;
  readonly href: string;
  readonly linear: boolean;
  readonly mediaType?: string;
  readonly properties: readonly string[];
}

export interface ManifestItem {
  readonly id: string;
  readonly href: string;
  readonly mediaType: string;
  readonly properties: readonly string[];
  readonly fallback?: string;
}

export interface BookSummary {
  readonly key: string;
  readonly metadata: BookMetadata;
  readonly spine: readonly SpineItem[];
  readonly manifest: Readonly<Record<string, ManifestItem>>;
  readonly layout: LayoutMode;
  readonly direction: Direction;
  /**
   * 已解码关键文档的编码诊断（E-1407，评审 B5）。键为归档根相对路径，如 'OEBPS/content.opf'。
   * 字符串来源（opf/json）不记录；诊断不随懒加载变化（懒加载诊断走 encoding:detected 事件）。
   */
  readonly encodings: Readonly<Record<string, EncodingDiagnostic>>;
}

/** 单个文档的编码诊断（评审 B5）。 */
export interface EncodingDiagnostic {
  /** 原始声明 label（如 'gbk'）。 */
  readonly declared: string | null;
  /** 实际使用的规范化 codec label（如 'gb18030'、'windows-1252'）。 */
  readonly codec: string;
  /** 检测来源。 */
  readonly source: 'override' | 'bom' | 'xml-decl' | 'meta-charset' | 'meta-http-equiv' | 'css-charset' | 'hint' | 'default';
  /** 解码替换字符（U+FFFD）数量；有效样本必须为 0。 */
  readonly replacementCount: number;
  readonly warnings: readonly string[];
}

/** 打开来源。 */
export type BookSource =
  | { readonly type: 'url'; readonly url: string }
  | { readonly type: 'arrayBuffer'; readonly data: ArrayBuffer }
  | { readonly type: 'base64'; readonly data: string }
  | { readonly type: 'opf'; readonly xml: string; readonly baseUrl?: string }
  | { readonly type: 'directory'; readonly baseUrl: string }
  | { readonly type: 'json'; readonly data: JsonValue };

/** 自定义请求器：用于鉴权、签名、离线缓存等（R-102）。 */
export interface RequestAdapter {
  request(input: {
    readonly url: string;
    readonly method: 'GET' | 'HEAD';
    readonly headers: Readonly<Record<string, string>>;
    readonly withCredentials: boolean;
    readonly signal?: AbortSignal;
  }): Promise<{
    readonly status: number;
    readonly headers: Readonly<Record<string, string>>;
    readonly body: ArrayBuffer;
  }>;
}

export interface BookOpenOptions {
  /** 资源替换策略（R-103）。 */
  readonly replacements?: 'none' | 'base64' | 'blobUrl';
  readonly requestAdapter?: RequestAdapter;
  readonly requestHeaders?: Readonly<Record<string, string>>;
  readonly requestCredentials?: boolean;
  /** 显式指定来源类型，避免猜测。 */
  readonly openAs?: BookSource['type'];
  /** 归档解析是否在 Worker 中执行（R-115）。 */
  readonly useWorker?: boolean;
  /** 请求超时（毫秒）。 */
  readonly timeoutMs?: number;
  /** 未声明编码的文档的默认解码编码（规范化 label），默认 'utf-8'（E-1405，评审 B5）。 */
  readonly defaultEncoding?: string;
  /** 按归档根相对路径覆盖解码编码；优先级 override > BOM > 声明 > hint > defaultEncoding > utf-8（评审 B5）。 */
  readonly encodingOverrides?: Readonly<Record<string, string>>;
  /** 严格解码（fatal:true，默认 true）；false 仅显式 lenient 模式，产生 U+FFFD 并写入诊断 warnings。 */
  readonly lenientDecoding?: boolean;
  /** ZIP 文件名 legacy 回退：bit 11 → 0x7075 → 显式 fallback（CP437 默认）；不默认猜 UTF-8/GBK（评审 B5）。 */
  readonly zipNameFallback?: 'cp437' | 'gbk';
}

/* ============================================================================
 * 3. 导航、CFI 与标注（R-141 ~ R-166, R-211 ~ R-215, E-501 ~ E-508）
 * ==========================================================================*/

export interface NavItem {
  readonly id?: string;
  readonly label: string;
  readonly href: string;
  readonly cfi?: string;
  readonly children: readonly NavItem[];
}

export interface NavigationMap {
  readonly toc: readonly NavItem[];
  readonly landmarks: readonly NavItem[];
  readonly pageList: readonly NavItem[];
}

/** 标注类型：内置 + 插件可扩展（E-1202）。 */
export type AnnotationType = 'highlight' | 'underline' | 'wavy' | 'note' | (string & {});

export interface Annotation {
  readonly id: string;
  readonly type: AnnotationType;
  /** CFI 范围（主锚点）。 */
  readonly cfiRange: string;
  /** 章节 href。 */
  readonly href: string;
  /** 选区文本（用于回退定位与展示）。 */
  readonly text: string;
  /** 前后文指纹，用于内容变化后的模糊重定位（E-504）。 */
  readonly fingerprint?: {
    readonly prefix: string;
    readonly suffix: string;
  };
  readonly color?: string;
  readonly note?: string;
  /** 样式覆盖类名与内联样式（兼容 epub.js 语义）。 */
  readonly className?: string;
  readonly styles?: Readonly<Record<string, string>>;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly extra?: JsonValue;
}

/** 新增标注时由宿主 / 内核填写的输入。 */
export interface AnnotationInput {
  readonly type: AnnotationType;
  readonly cfiRange: string;
  readonly href: string;
  readonly text: string;
  readonly fingerprint?: Annotation['fingerprint'];
  readonly color?: string;
  readonly note?: string;
  readonly className?: string;
  readonly styles?: Readonly<Record<string, string>>;
  readonly extra?: JsonValue;
}

export type AnnotationChange =
  | { readonly kind: 'add'; readonly annotation: Annotation }
  | { readonly kind: 'update'; readonly annotation: Annotation; readonly previous: Annotation }
  | { readonly kind: 'remove'; readonly annotation: Annotation };

/* ============================================================================
 * 4. 选区与悬浮菜单（E-101 ~ E-114）
 * ==========================================================================*/

/** 选区在渲染宿主中的锚定信息。 */
export interface SelectionAnchor {
  /** 选区起点 CFI。 */
  readonly startCfi: string;
  /** 选区终点 CFI。 */
  readonly endCfi: string;
  readonly href: string;
  readonly sectionIndex: string;
  /** 选区是否跨越多个页面（同一章节内）。 */
  readonly spansPages: boolean;
}

/**
 * 选区上下文：所有选区动作的唯一输入（E-102）。
 * 由内核在选区稳定后生成，并在菜单关闭或选区变化后失效（见 `SelectionContext.isAlive`）。
 */
export interface SelectionContext {
  /** 唯一 id（每次选区稳定后生成）。 */
  readonly id: string;
  /** 单调递增版本号；选区变化即递增。 */
  readonly revision: number;
  /** 选区失效（清除/翻页/章节卸载/dispose）时 abort（评审 B6）。 */
  readonly signal: AbortSignal;
  /** 纯文本，保留段落换行（\n）。 */
  readonly text: string;
  /** 规范化 CFI 范围。 */
  readonly cfiRange: string;
  readonly anchor: SelectionAnchor;
  /**
   * 瞬时 DOM Range getter：仅在选区仍有效时返回克隆，失效后或章节卸载后返回 null；
   * 插件不得长期持有返回的 Range（评审 B6）。
   */
  range(): Range | null;
  /** 选区矩形集合（host-client 坐标，可用于菜单定位）。 */
  readonly rects: readonly Rect[];
  /** 选区整体包围盒（host-client 坐标）。 */
  readonly boundingBox: Rect;
  /** 当前视图变换（content-client → host-client）。 */
  readonly transform: ViewTransform;
  /** 以 content-local 坐标做标注命中测试（评审 B3）。 */
  readonly hitTestAt: (point: ContentPoint) => Annotation | null;
  readonly isCollapsed: boolean;
  readonly pointerType: PointerKind;
  readonly direction: 'forward' | 'backward' | 'none';
  /** 菜单锚点（host-client 坐标）。 */
  readonly anchorPoint: { readonly x: number; readonly y: number; readonly space: 'host-client' };
  /** 选区创建时的阅读模式快照。 */
  readonly flow: FlowMode;
  readonly layout: LayoutMode;
  /** 选区上下文是否仍然有效；选区清除或翻页后为 false。 */
  isAlive(): boolean;
  /** 清除当前选区并关闭菜单。 */
  clear(): void;
}

/** 动作分组；插件可自定义分组字符串。 */
export type SelectionActionGroup = 'mark' | 'tool' | 'share' | (string & {});

/** 悬浮菜单动作定义（E-107）。 */
export interface SelectionAction {
  readonly id: string;
  /** 显示文案，可为函数以支持按选区动态文案。 */
  readonly label: string | ((ctx: SelectionContext) => string);
  /** 内置图标名或 SVG 字符串；自定义渲染由 renderer 负责。 */
  readonly icon?: string;
  readonly group?: SelectionActionGroup;
  /** 同组内排序，数值小者靠前。 */
  readonly order?: number;
  /** 是否满足显示条件。 */
  readonly when?: (ctx: SelectionContext) => boolean;
  /** 是否禁用（仍显示）。 */
  readonly disabled?: (ctx: SelectionContext) => boolean;
  /** true 时优先收入「更多」菜单。 */
  readonly overflow?: boolean;
  /** 键盘快捷键提示（如 "Mod+C"），仅用于展示与可选绑定。 */
  readonly shortcut?: string;
  readonly run: (ctx: SelectionContext) => void | Promise<void>;
  /** 动作执行后是否自动关闭菜单，默认 true。 */
  readonly closeOnRun?: boolean;
}

/** 自定义菜单渲染器（E-113）；宿主可完全接管 UI。 */
export interface SelectionMenuRenderer {
  /** 创建菜单 DOM；返回元素由内核挂载到覆盖层。 */
  mount(container: HTMLElement, options: SelectionMenuRenderInput): void;
  /** 更新选区/动作（如选区变化时）。 */
  update?(input: SelectionMenuRenderInput): void;
  /** 卸载并清理监听。 */
  unmount(): void;
}

export interface SelectionMenuRenderInput {
  readonly ctx: SelectionContext;
  readonly actions: readonly SelectionAction[];
  readonly groups: readonly { readonly group: SelectionActionGroup; readonly label: string; readonly actions: readonly SelectionAction[] }[];
  readonly invoke: (action: SelectionAction) => Promise<void>;
  readonly close: () => void;
  readonly theme: SelectionMenuTheme;
}

export interface SelectionMenuTheme {
  readonly tokens: Readonly<Record<string, string>>;
  readonly colorScheme: 'light' | 'dark';
  readonly direction: Direction;
}

export interface SelectionMenuOptions {
  /** 是否启用选区菜单，默认 true。 */
  readonly enabled?: boolean;
  /** 追加动作；传入函数可改写默认动作列表（如禁用某项）。 */
  readonly actions?: readonly SelectionAction[] | ((defaults: readonly SelectionAction[]) => readonly SelectionAction[]);
  /** 同屏最多直接展示的动作数，超出进入「更多」，移动端默认 4、桌面默认 6。 */
  readonly maxVisible?: number;
  /** 锚定方向，默认 auto（空间不足时自动翻转）。 */
  readonly anchor?: 'auto' | 'above' | 'below';
  /** 选区的指针类型过滤（是否对触摸长按启用）。 */
  readonly triggers?: readonly PointerKind[];
  /** 跨章选区策略（评审 B1）：仅 'reject'；保留字段以便未来显式不支持时给出提示文案。 */
  readonly crossChapterSelection?: CrossChapterSelectionPolicy;
  /** 自定义渲染器。 */
  readonly renderer?: SelectionMenuRenderer;
  /** 是否在点击已有标注时展示标注菜单，默认 true。 */
  readonly annotationMenu?: boolean;
}

/* ============================================================================
 * 5. 渲染与引擎（R-171 ~ R-224, E-201 ~ E-209, E-301 ~ E-307, E-801 ~ E-805）
 * ==========================================================================*/

export interface ThemeDefinition {
  /** URL 或 CSS 规则对象（选择器 → 声明映射）。 */
  readonly css?: string | Readonly<Record<string, Readonly<Record<string, string>>>>;
  /** 主题色 token，供 UI 与高亮使用。 */
  readonly tokens?: Readonly<Record<string, string>>;
  /** 内容背景色（用于首屏与滚动空白区）。 */
  readonly backgroundColor?: string;
  /** 内容前景色。 */
  readonly color?: string;
  readonly colorScheme?: 'light' | 'dark' | 'sepia';
}

/**
 * 用户样式覆盖档位（评审 B4）：
 * - 'original'：不注入用户样式，仅用书籍自带 XHTML+CSS；
 * - 'assist'：默认。按属性白名单（字号/行高/段距/边距/字体/对齐/主题色）覆盖，带明确例外（ruby、MathML、SVG、表格、fixed-layout 不覆盖）；
 * - 'forced-accessibility'：用户显式选择的高对比/大字号模式，可覆盖更多属性并声明风险。
 * 引擎分页 CSS（columns/滚动容器/缩放）永远保留，不属于可关闭的用户样式。
 */
export type StyleOverrideLevel = 'original' | 'assist' | 'forced-accessibility';

/** 夜间模式图片处理（评审 B4）：默认 'none'，禁止默认 invert。 */
export type ImageProcessing = 'none' | 'dim';

export interface ReaderThemeOptions {
  /** 主题名。 */
  readonly name: string;
  readonly definition: ThemeDefinition;
  /** 覆盖档位；默认 'assist'。 */
  readonly level?: StyleOverrideLevel;
  /** 图片处理；默认 'none'。 */
  readonly imageProcessing?: ImageProcessing;
}

export interface PageTransition {
  readonly name: PageTransitionName;
  /** 是否支持用户拖动跟手（E-204）。 */
  readonly interactive?: boolean;
  /** 执行一次翻页动画；实现负责清理与回调。 */
  readonly run: (input: {
    readonly from: HTMLElement;
    readonly to: HTMLElement;
    readonly direction: 'next' | 'prev';
    readonly durationMs: number;
    readonly easing: string;
    readonly signal: AbortSignal;
  }) => Promise<void>;
}

export interface PageTransitionOptions {
  readonly name?: PageTransitionName;
  readonly durationMs?: number;
  readonly easing?: string;
  readonly interactive?: boolean;
  /** 遵循 prefers-reduced-motion 时自动降级为 none，默认 true。 */
  readonly respectReducedMotion?: boolean;
}

export interface TapZone {
  readonly left: number;
  readonly center: number;
  readonly right: number;
}

export interface GestureOptions {
  readonly enabled?: boolean;
  /** 左右点击区域比例（左/中/右），默认 0.25 / 0.5 / 0.25。 */
  readonly tapZones?: TapZone;
  /** 滑动翻页，默认 true。 */
  readonly swipeEnabled?: boolean;
  /** 捏合缩放字号（可重排）或页面缩放（固定版式）。 */
  readonly pinchZoom?: 'font-size' | 'page-zoom' | 'none';
  /** 选择优先于翻页，默认 true（E-803）。 */
  readonly selectionFirst?: boolean;
}

export interface ReaderLayoutSettings {
  /** 字号（px），可重排模式生效。 */
  readonly fontSize?: number;
  /** 行高倍数。 */
  readonly lineHeight?: number;
  /** 字间距（em）。 */
  readonly letterSpacing?: number;
  /** 段落间距（em）。 */
  readonly paragraphSpacing?: number;
  /** 页边距（px）。 */
  readonly margin?: number;
  readonly textAlign?: 'auto' | 'left' | 'right' | 'justify';
  readonly textIndent?: number;
  /** 字体族栈。 */
  readonly fontFamily?: string;
  /** 最大阅读宽度（px），0 表示不限。 */
  readonly maxWidth?: number;
  /** 分栏数；auto 由排版计算。 */
  readonly columns?: 'auto' | 1 | 2;
  readonly writingMode?: 'horizontal-tb' | 'vertical-rl' | 'vertical-lr';
  readonly direction?: Direction;
  /** 用户样式覆盖档位；默认 'assist'（评审 B4）。'original' 即不使用出版商以外任何用户样式。 */
  readonly styleLevel?: StyleOverrideLevel;
  /** 图片处理；默认 'none'（评审 B4）。 */
  readonly imageProcessing?: ImageProcessing;
}

export interface RenditionOptions {
  readonly width?: number;
  readonly height?: number;
  readonly layout?: LayoutMode;
  readonly flow?: FlowMode;
  readonly spread?: SpreadMode;
  readonly minSpreadWidth?: number;
  readonly direction?: Direction;
  readonly themes?: readonly ReaderThemeOptions[];
  readonly theme?: string;
  readonly layoutSettings?: ReaderLayoutSettings;
  readonly selectionMenu?: SelectionMenuOptions;
  readonly pageTransition?: PageTransitionOptions;
  readonly gestures?: GestureOptions;
  /** 翻页效果注册表；用于自定义效果（E-202）。 */
  readonly transitions?: readonly PageTransition[];
  /** 首版视图固定为 iframe（评审 B1）；类型保留为字面量以便未来显式扩展，不承诺 inline。 */
  readonly viewHost?: 'iframe';
}

/** 主阅读器控制器（Rendition 层的新形态）。 */
export interface Reader extends Disposable {
  readonly book: BookHandle;
  readonly container: HTMLElement;
  /** 只读订阅接口（评审 B6：不暴露 emit）。 */
  readonly events: EventBus<ReaderEventMap>;
  readonly themes: ThemeController;
  readonly annotations: AnnotationController;
  readonly selection: SelectionMenuController;
  /** 最近一次已提交位置（同步可读；未就绪为 null）。 */
  readonly lastLocation: RenderedLocation | null;

  /**
   * 导航类操作统一串行（评审 B6）：后发操作在前一操作 committed 后执行并可取消前一个；
   * Promise 在 location committed 后 resolve；dispose 后以 ABORTED/DISPOSED 拒绝。
   */
  display(target: string | { readonly cfi?: string; readonly href?: string; readonly index?: number }): Promise<void>;
  next(): Promise<boolean>;
  prev(): Promise<boolean>;
  resize(width?: number, height?: number): Promise<void>;
  /** 运行时切换流式模式（保留位置）。 */
  setFlow(flow: FlowMode): Promise<void>;
  setLayout(layout: LayoutMode): Promise<void>;
  setSpread(spread: SpreadMode, minWidth?: number): Promise<void>;
  setDirection(direction: Direction): Promise<void>;
  setLayoutSettings(settings: ReaderLayoutSettings): Promise<void>;
  setPageTransition(options: PageTransitionOptions): void;
  /** 始终异步；等价于最后一次已提交的 lastLocation（评审 B6）。 */
  currentLocation(): Promise<RenderedLocation>;
  /** 将 CFI 转为当前渲染文档的 Range（不可见章节返回 null）。 */
  getRange(cfiRange: string): Range | null;
  /** 可见内容文档（通常 1~2 个）。 */
  contents(): readonly ContentHandle[];
  /** dispose 幂等；取消全部未完成操作，等待异步插件 dispose（评审 B6）。 */
  dispose(): Promise<void>;
}

/** 打开后的书籍句柄（评审 B6：只在 open 成功后存在，summary/navigation 必有值）。 */
export interface BookHandle extends Disposable {
  readonly key: string;
  readonly summary: BookSummary;
  readonly navigation: NavigationMap;
  readonly events: EventBus<BookEventMap>;
  load(href: string): Promise<ArrayBuffer>;
  resolve(href: string): string;
  coverUrl(): Promise<string | null>;
  /** 生成/加载 locations；可取消。 */
  generateLocations(options?: { readonly signal?: AbortSignal }): Promise<LocationIndex>;
  section(target: string | number): SectionHandle;
}

/** 打开书籍（评审 B6）；工厂 Promise 在解析 + 首屏 displayed 后 resolve。 */
export interface BookOpener {
  openBook(source: BookSource, options?: BookOpenOptions): Promise<BookHandle>;
}

export interface SectionHandle {
  readonly index: number;
  readonly href: string;
  readonly layout: LayoutMode;
  load(): Promise<void>;
  unload(): void;
  cfiFromRange(range: Range): string;
}

export interface LocationIndex {
  readonly total: number;
  locationFromCfi(cfi: string): number;
  percentageFromCfi(cfi: string): number;
  cfiFromLocation(location: number): string;
  cfiFromPercentage(percentage: number): string;
}

/** 内容文档桥接（对应 Contents）。 */
export interface ContentHandle {
  readonly sectionIndex: string;
  readonly href: string;
  /** 受限高级接口：内容文档根（评审 B6）；关闭/卸载后失效，不得跨章节持有。 */
  readonly root: Document;
  readonly writingMode: string;
  addStylesheet(urlOrCss: string, options?: { readonly inline?: boolean }): void;
  addStylesheetRules(rules: string | Readonly<Record<string, Readonly<Record<string, string>>>>): void;
  addClass(selector: string, className: string): void;
  removeClass(selector: string, className: string): void;
  cfiFromRange(range: Range): string;
  cfiFromNode(node: Node, offset?: number): string;
  range(cfiRange: string): Range | null;
  /** 释放该内容文档相关资源。 */
  dispose(): void;
}

/* ============================================================================
 * 6. 控制器（主题 / 标注 / 选区菜单）
 * ==========================================================================*/

export interface ThemeController {
  readonly current: string | null;
  register(theme: ReaderThemeOptions): void;
  registerMany(themes: readonly ReaderThemeOptions[]): void;
  /** Promise 在字体稳定、重新测量、CFI 位置恢复后 resolve（评审 B4）。 */
  select(name: string): Promise<void>;
  update(name: string, patch: Partial<ThemeDefinition>): Promise<void>;
  /** 自定义覆盖 CSS；level 必须显式指定（无隐式 priority，评审 B4）。 */
  override(name: string, css: string, level?: StyleOverrideLevel): Promise<void>;
  removeOverride(name: string): Promise<void>;
  setFontSize(px: number): Promise<void>;
  setFontFamily(family: string): Promise<void>;
  /** 跟随系统配色（prefers-color-scheme），返回取消句柄。 */
  followSystem(lightTheme: string, darkTheme: string): Disposable;
}

export interface AnnotationController {
  readonly events: EventBus<AnnotationEventMap>;
  add(input: AnnotationInput): Promise<Annotation>;
  update(id: string, patch: Partial<Pick<Annotation, 'color' | 'note' | 'className' | 'styles' | 'extra'>>): Promise<Annotation>;
  remove(id: string): Promise<void>;
  get(id: string): Annotation | null;
  list(filter?: { readonly href?: string; readonly type?: AnnotationType }): readonly Annotation[];
  setVisible(visible: boolean): void;
  /** 以 content-local 坐标做命中测试（评审 B3：CSS Highlight 无 DOM 元素，不能用 EventTarget）。 */
  hitTest(point: ContentPoint): Annotation | null;
}

export interface SelectionMenuController extends Disposable {
  readonly events: EventBus<SelectionEventMap>;
  /** 注册动作；重复 id 默认报错（可通过 options 覆盖）。 */
  registerAction(action: SelectionAction, options?: { readonly replace?: boolean }): Disposable;
  unregisterAction(id: string): void;
  listActions(): readonly SelectionAction[];
  /** 运行时开关。 */
  setEnabled(enabled: boolean): void;
  /** 主动基于当前选区唤起菜单（如自定义触发）。 */
  open(): Promise<boolean>;
  close(): void;
  readonly isOpen: boolean;
}

/* ============================================================================
 * 7. 事件模型（R-233, E-106, E-508, E-1203）
 * ==========================================================================*/

/** 只读事件订阅接口（评审 B6：不暴露 emit，调用方不能伪造内核事件）。 */
export interface EventBus<T> {
  on<K extends keyof T>(type: K, handler: (payload: T[K]) => void): Disposable;
  once<K extends keyof T>(type: K, handler: (payload: T[K]) => void): Disposable;
  off<K extends keyof T>(type: K, handler: (payload: T[K]) => void): void;
  /** 监听全部事件（用于调试/桥接）。 */
  onAny(handler: (type: string, payload: unknown) => void): Disposable;
  readonly size: number;
}

/** 新增事件（评审 B5/B6）。 */
/** 编码诊断事件（懒加载章节/CSS 解码时上报，评审 B5）。 */
export interface EncodingEventMap extends Record<string, unknown> {
  'encoding:detected': { readonly path: string; readonly diagnostic: EncodingDiagnostic };
  'encoding:warning': { readonly path: string; readonly message: string };
}

export interface ReaderEventMap {
  'reader:ready': { readonly key: string };
  'reader:disposed': undefined;
  'selection:invalidated': { readonly id: string; readonly reason: 'selection-clear' | 'page-change' | 'section-unload' | 'dispose' };
  'reader:error': { readonly error: ReaderError; readonly fatal: boolean };
  'rendition:started': undefined;
  'rendition:rendered': { readonly index: number; readonly href: string };
  'rendition:displayed': RenderedLocation;
  'rendition:relocated': RenderedLocation;
  'rendition:locationChanged': { readonly cfi: string; readonly href: string; readonly percentage: number };
  'rendition:layoutChanged': { readonly layout: LayoutMode; readonly flow: FlowMode; readonly spread: SpreadMode; readonly direction: Direction };
  'rendition:resized': { readonly width: number; readonly height: number };
  'rendition:attached': { readonly container: HTMLElement };
  'rendition:destroyed': undefined;
  'link:clicked': { readonly href: string; readonly external: boolean; readonly allowed: boolean };
  'media:clicked': { readonly src: string; readonly kind: 'image' | 'audio' | 'video' };
  'annotation:clicked': { readonly annotation: Annotation };
  'annotation:hovered': { readonly annotation: Annotation | null };
  'content:keydown': { readonly key: string; readonly defaultPrevented: boolean };
}

export interface BookEventMap {
  'book:opened': BookSummary;
  'book:openFailed': { readonly error: ReaderError };
  'book:locationsProgress': { readonly done: number; readonly total: number };
  'book:locationsReady': LocationIndex;
  'book:destroyed': undefined;
}

export interface AnnotationEventMap {
  'annotation:change': AnnotationChange;
}

export interface SelectionEventMap {
  'selection:change': SelectionContext | null;
  'selection:clear': undefined;
  'selection:menu:open': { readonly ctx: SelectionContext; readonly actions: readonly SelectionAction[]; readonly source: 'selection' | 'annotation' };
  'selection:menu:close': { readonly reason: 'action' | 'outside' | 'escape' | 'scroll' | 'page-change' | 'selection-clear' | 'destroy' };
  'selection:action:invoke': { readonly action: SelectionAction; readonly ctx: SelectionContext };
  'selection:action:error': { readonly action: SelectionAction; readonly error: unknown };
  'encoding:detected': EncodingEventMap['encoding:detected'];
  'encoding:warning': EncodingEventMap['encoding:warning'];
}

/** 错误类型（E-1004）。 */
export type ReaderErrorCode =
  | 'OPEN_FAILED'
  | 'INVALID_ARCHIVE'
  | 'MISSING_OPF'
  | 'INVALID_CFI'
  | 'RESOURCE_MISSING'
  | 'MISSING_SECTION'
  | 'FONT_FAILED'
  | 'REQUEST_TIMEOUT'
  | 'STORAGE_FULL'
  | 'UNSUPPORTED_FORMAT'
  | 'UNSUPPORTED_ENCODING'
  | 'DECODE_FAILED'
  | 'ABORTED'
  | 'DISPOSED'
  | 'SELECTION_UNSUPPORTED';

export interface ReaderError extends Error {
  readonly code: ReaderErrorCode;
  readonly cause?: unknown;
  readonly retryable: boolean;
}

/* ============================================================================
 * 8. 适配器（E-601, E-701, E-1301 ~ E-1304）
 * ==========================================================================*/

export interface StorageAdapter {
  get<T extends JsonValue>(namespace: string, key: string): Promise<T | null>;
  set<T extends JsonValue>(namespace: string, key: string, value: T): Promise<void>;
  remove(namespace: string, key: string): Promise<void>;
  keys(namespace: string): Promise<readonly string[]>;
  clear(namespace: string): Promise<void>;
}

export interface PersistedReaderState {
  readonly version: 1;
  readonly cfi: string | null;
  readonly href: string | null;
  readonly percentage: number | null;
  readonly textSnippet?: string;
  readonly updatedAt: number;
}

export interface SpeechUtterance {
  readonly id: string;
  readonly text: string;
  readonly cfiRange: string;
  readonly href: string;
  readonly lang?: string;
}

export interface SpeechProvider {
  readonly id: string;
  readonly name: string;
  /** 可用声音。 */
  voices(): Promise<readonly { readonly id: string; readonly lang: string; readonly name: string }[]>;
  speak(utterance: SpeechUtterance, options: { readonly voiceId?: string; readonly rate?: number; readonly pitch?: number }): Promise<void>;
  pause(): void;
  resume(): void;
  stop(): void;
  /** 当前朗读边界回调（用于句子高亮）。 */
  onBoundary?(handler: (payload: { readonly utteranceId: string; readonly charIndex?: number }) => void): Disposable;
}

export interface DictionaryEntry {
  readonly headword: string;
  readonly phonetic?: string;
  readonly definitions: readonly { readonly partOfSpeech?: string; readonly meanings: readonly string[] }[];
  readonly source?: string;
}

export interface DictionaryProvider {
  readonly id: string;
  readonly name: string;
  lookup(query: string, context?: { readonly sentence?: string; readonly lang?: string }): Promise<readonly DictionaryEntry[]>;
}

export type SpeakableText = {
  readonly items: readonly SpeechUtterance[];
  /** 从当前阅读位置开始切分。 */
  readonly startIndex: number;
};

/* ============================================================================
 * 9. 插件与宿主配置（E-1201, E-1202, E-907）
 * ==========================================================================*/

export interface PluginContext {
  readonly reader: Reader;
  readonly selection: SelectionMenuController;
  readonly themes: ThemeController;
  readonly annotations: AnnotationController;
  readonly storage: StorageAdapter;
  /** 注册自定义翻页效果。 */
  registerTransition(transition: PageTransition): Disposable;
  /** 注册工具栏按钮/面板的宿主侧扩展；ToolbarItem 由 @ebook-reader/ui 包定义（评审：移出内核）。 */
  registerToolbarItem?(item: ToolbarItem): Disposable;
  readonly i18n: I18n;
}

export interface Plugin {
  readonly id: string;
  readonly version: string;
  /** 声明兼容的内核主版本范围（语义化）。 */
  readonly compatibleWith?: string;
  install(ctx: PluginContext): void | Promise<void>;
  dispose?(): void | Promise<void>;
}

/** 工具栏扩展项在 @ebook-reader/ui 包定义；此处仅保留兼容类型占位，内核不依赖其实现（评审）。 */
export interface ToolbarItem {
  readonly id: string;
  readonly label: string | ((i18n: I18n) => string);
  readonly icon?: string;
  readonly order?: number;
  readonly panel?: 'toc' | 'settings' | 'annotations' | 'search' | 'bookmarks' | (string & {});
  readonly when?: (reader: Reader) => boolean;
  readonly onSelect?: (reader: Reader) => void | Promise<void>;
}

export interface I18n {
  t(key: string, params?: Readonly<Record<string, string | number>>): string;
  has(key: string): boolean;
  readonly locale: string;
  readonly direction: Direction;
}

export type PersistConfig = false | { readonly storage?: StorageAdapter };

export interface ReaderConfig {
  readonly book: BookOpenOptions;
  readonly rendition?: RenditionOptions;
  readonly storage?: StorageAdapter;
  readonly plugins?: readonly Plugin[];
  readonly locale?: string;
  readonly messages?: Readonly<Record<string, string>>;
  /** 持久化配置；默认 { storage: 默认 localStorage/IndexedDB }（评审 B6）。 */
  readonly persist?: PersistConfig;
  readonly speech?: SpeechProvider;
  readonly dictionary?: DictionaryProvider;
}

/* ============================================================================
 * 10. 工厂入口
 * ==========================================================================*/

export interface ReaderFactory {
  /**
   * 打开书籍并挂载阅读器（评审 B6）。
   * Promise 在「解析 → 解码/加载 → 挂载 → 首屏 displayed」后 resolve；
   * 失败以 ReaderError 拒绝；返回的 Reader 已就绪。
   */
  open(input: { readonly source: BookSource; readonly container: HTMLElement | string; readonly config?: Omit<ReaderConfig, 'book'> & { readonly book?: BookOpenOptions } }): Promise<Reader>;
  /** 仅打开书籍（无渲染），供高级调用方使用。 */
  openBook(source: BookSource, options?: BookOpenOptions): Promise<BookHandle>;
}

/** 默认导出入口（库根）。 */
export declare const readerFactory: ReaderFactory;

/* ============================================================================
 * 11. 决策落地摘要（对应 requirements-v1.md 第 8 节）
 * ==========================================================================*/
// 评审修订（v1.2，对应 docs/review/design-review-v1.1.md）：
// B1 视图固定 iframe-only，viewHost 仅 'iframe'；坐标系显式 CoordinateSpace + ViewTransform；跨章选区首版不支持。
// B2 分页三条互斥路径：reflowable paginated=CSS columns；reflowable scrolled=原生溢出滚动；pre-paginated=viewport 缩放/平移/拼 spread。
// B3 高亮双实现为 CSS Custom Highlight API + Range 几何 overlay，均不改正文 DOM；hitTest 改收 ContentPoint。
// B4 样式覆盖三档 level + ImageProcessing，ThemeController.override 无隐式 priority。
// B5 编码诊断 EncodingDiagnostic（declared/codec/source/replacementCount/warnings），严格解码默认，ZIP 不猜 UTF-8。
// B6 入口改为 readerFactory.open({source, container, config}) / openBook；事件总线只读；导航串行；dispose 幂等异步；SelectionContext 增加 id/revision/signal/range()。
// B7 书内脚本首版硬禁（allowScriptedContent 已移除）；同源直连前提下不得开启 allow-scripts。
// B8 M0 拆分为 M0a 可行性验证门 + M0b walking skeleton。
// #5 卷页/TTS/词典/同步：curl 为插件；SpeechProvider / DictionaryProvider / StorageAdapter 仅接口。
// #6 许可：独立实现；epub.js 为 BSD-2-Clause；新项目许可证发布前决定。
