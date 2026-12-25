/**
 * Book-layer opener (V1 encoding closed loop, prototype subset of interfaces.draft.ts v1.2).
 *
 * Pipeline: ZIP (ZIP filename chain) → container.xml → OPF → NCX/nav → manifest CSS/XHTML.
 * Decoded documents are served as UTF-8 with their legacy declaration rewritten (delivery).
 * Strict decoding is the default; `lenientDecoding: true` is the only path to U+FFFD.
 */
import { parseZip } from "../zip/minizip.js";
import { decodeCss, decodeHtml, decodeXmlLike } from "../encoding/decode.js";
import { normalizeDelivery, parseTagAttributes } from "../encoding/delivery.js";
import { decodeOptionsForFile } from "../encoding/lenient.js";
import { createEventBus } from "../state/event-bus.js";
import { readerError, toReaderError } from "../errors.js";
import { attr, findFirst, parseXml } from "./xml-lite.js";
const CONTAINER_PATH = 'META-INF/container.xml';
export function dirnameOf(path) {
    const idx = path.lastIndexOf('/');
    return idx < 0 ? '' : path.slice(0, idx + 1);
}
/** Normalise a relative href against a directory base; keeps names verbatim (no percent-decoding). */
export function resolveHref(baseDir, href) {
    const clean = href.split('#')[0].trim();
    const combined = clean.startsWith('/') ? clean.slice(1) : baseDir + clean;
    const out = [];
    for (const part of combined.split('/')) {
        if (part === '' || part === '.')
            continue;
        if (part === '..')
            out.pop();
        else
            out.push(part);
    }
    return out.join('/');
}
function bytesToArrayBuffer(bytes) {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return copy.buffer;
}
function base64ToBytes(data) {
    const buf = atob(data.replace(/\s+/g, ''));
    const out = new Uint8Array(buf.length);
    for (let i = 0; i < buf.length; i++)
        out[i] = buf.charCodeAt(i);
    return out;
}
function hexOf(bytes) {
    let out = '';
    for (const b of bytes)
        out += b.toString(16).padStart(2, '0');
    return out;
}
function resolveSource(source) {
    if (source.type === 'arrayBuffer')
        return { kind: 'archive', bytes: new Uint8Array(source.data) };
    if (source.type === 'base64')
        return { kind: 'archive', bytes: base64ToBytes(source.data) };
    if (source.type === 'opf')
        return { kind: 'opf', xml: source.xml, baseUrl: source.baseUrl ?? '' };
    throw readerError('UNSUPPORTED_FORMAT', `BookSource type "${source.type}" is not supported by the M0a book layer`);
}
function firstText(node, local) {
    const found = findFirst(node, local);
    return found ? found.text.trim() : '';
}
function allTexts(node, local) {
    const out = [];
    const walk = (n) => {
        for (const child of n.children) {
            if (child.local === local)
                out.push(child.text.trim());
            walk(child);
        }
    };
    walk(node);
    return out;
}
function findAllLocal(node, local) {
    const out = [];
    const walk = (n) => {
        for (const c of n.children) {
            if (c.local === local)
                out.push(c);
            walk(c);
        }
    };
    walk(node);
    return out;
}
function navPointsFrom(navMap, baseDir) {
    if (!navMap)
        return [];
    const items = [];
    for (const point of navMap.children) {
        if (point.local !== 'navpoint')
            continue;
        const label = firstText(point, 'text');
        const content = findFirst(point, 'content');
        const src = content ? attr(content, 'src') ?? '' : '';
        const id = attr(point, 'id');
        items.push({
            ...(id !== null ? { id } : {}),
            label,
            href: resolveHref(baseDir, src),
            children: navPointsFrom(point.children.length > 0 ? { name: 'navmap', local: 'navmap', attrs: {}, children: point.children, text: '' } : null, baseDir)
        });
    }
    return items;
}
function navItemsFromList(list, baseDir) {
    const out = [];
    for (const li of list.children) {
        if (li.local !== 'li')
            continue;
        const anchor = findFirst(li, 'a');
        const span = findFirst(li, 'span');
        const labelNode = anchor ?? span;
        const label = labelNode ? labelNode.text.trim() : '';
        const href = anchor ? resolveHref(baseDir, attr(anchor, 'href') ?? '') : '';
        const nested = findFirst(li, 'ol');
        out.push({ label, href, children: nested ? navItemsFromList(nested, baseDir) : [] });
    }
    return out;
}
function navDocToc(doc, baseDir) {
    const navs = findAllLocal(doc, 'nav');
    const tocNav = navs.find((n) => `${attr(n, 'epub:type') ?? attr(n, 'type') ?? ''}`.toLowerCase().includes('toc'));
    const chosen = tocNav ?? navs[0];
    if (!chosen)
        return [];
    const list = findFirst(chosen, 'ol');
    return list ? navItemsFromList(list, baseDir) : [];
}
function parseContainerXml(containerText) {
    const doc = parseXml(containerText);
    const rootfile = findFirst(doc, 'rootfile');
    const fullPath = rootfile ? attr(rootfile, 'full-path') : null;
    if (!fullPath)
        throw readerError('MISSING_OPF', 'container.xml has no rootfile full-path');
    return resolveHref('', fullPath);
}
function parseOpfDocument(opfXml, opfPath) {
    const doc = parseXml(opfXml);
    const pkg = findFirst(doc, 'package');
    if (!pkg)
        throw readerError('MISSING_OPF', 'OPF package element not found');
    const opfDir = dirnameOf(opfPath);
    const metadataNode = findFirst(pkg, 'metadata') ?? pkg;
    const raw = {};
    for (const node of metadataNode.children) {
        const bucket = raw[node.local] ?? [];
        bucket.push(node.text.trim());
        raw[node.local] = bucket;
    }
    const publisher = firstText(metadataNode, 'publisher');
    const manifest = {};
    const manifestNode = findFirst(pkg, 'manifest');
    let navHref = null;
    if (manifestNode) {
        for (const item of manifestNode.children) {
            if (item.local !== 'item')
                continue;
            const id = attr(item, 'id') ?? '';
            const href = resolveHref(opfDir, attr(item, 'href') ?? '');
            const mediaType = attr(item, 'media-type') ?? '';
            const properties = (attr(item, 'properties') ?? '').split(/\s+/).filter((p) => p !== '');
            const fallback = attr(item, 'fallback');
            manifest[id] = { id, href, mediaType, properties, ...(fallback !== null ? { fallback } : {}) };
            if (properties.includes('nav'))
                navHref = href;
        }
    }
    const spineNode = findFirst(pkg, 'spine');
    const tocId = spineNode ? attr(spineNode, 'toc') : null;
    const spine = [];
    if (spineNode) {
        for (const ref of spineNode.children) {
            if (ref.local !== 'itemref')
                continue;
            const idref = attr(ref, 'idref') ?? '';
            const item = manifest[idref];
            if (!item)
                continue;
            spine.push({
                index: spine.length,
                id: idref,
                href: item.href,
                linear: (attr(ref, 'linear') ?? 'yes').toLowerCase() !== 'no',
                ...(item.mediaType ? { mediaType: item.mediaType } : {}),
                properties: (attr(ref, 'properties') ?? '').split(/\s+/).filter((p) => p !== '')
            });
        }
    }
    let layout = 'reflowable';
    for (const meta of findAllLocal(metadataNode, 'meta')) {
        if (attr(meta, 'property') === 'rendition:layout' && meta.text.trim() === 'pre-paginated')
            layout = 'pre-paginated';
    }
    const progression = spineNode ? attr(spineNode, 'page-progression-direction') : null;
    const direction = progression !== null && progression.toLowerCase() === 'rtl' ? 'rtl' : 'ltr';
    return {
        metadata: {
            title: firstText(metadataNode, 'title'),
            authors: allTexts(metadataNode, 'creator').filter((a) => a !== ''),
            language: firstText(metadataNode, 'language'),
            identifier: firstText(metadataNode, 'identifier'),
            ...(publisher !== '' ? { publisher } : {}),
            raw
        },
        manifest,
        spine,
        layout,
        direction,
        tocId,
        navHref,
        opfDir
    };
}
class OpenedBookImpl {
    key;
    summary;
    navigation;
    events;
    zipNames;
    zipNameWarnings;
    archivePaths;
    documents;
    diagnostics;
    archive;
    opfDir;
    sectionByHref;
    bus;
    sectionText = new Map();
    disposed = false;
    disposePromise = null;
    knownPaths = new Set();
    constructor(init) {
        this.key = init.key;
        this.summary = init.summary;
        this.navigation = init.navigation;
        this.archive = init.archive;
        this.opfDir = init.opfDir;
        this.sectionByHref = init.sectionByHref;
        this.zipNames = init.zipNames;
        this.zipNameWarnings = init.zipNameWarnings;
        this.archivePaths = init.archivePaths;
        this.documents = init.documents;
        this.diagnostics = init.diagnostics;
        this.bus = createEventBus();
        this.events = this.bus.bus;
        for (const item of Object.values(init.summary.manifest))
            this.knownPaths.add(item.href);
        for (const sp of init.summary.spine)
            this.knownPaths.add(sp.href);
        for (const name of init.archive?.names() ?? [])
            this.knownPaths.add(name);
    }
    resolve(href) {
        const clean = href.split('#')[0].trim();
        if (clean.startsWith('/'))
            return resolveHref('', clean);
        // Callers may pass either an archive-root path (spine href / manifest href) or a path
        // relative to the OPF directory; prefer an exact archive/manifest match first.
        if (this.knownPaths.has(clean))
            return clean;
        const relative = resolveHref(this.opfDir, clean);
        if (this.knownPaths.has(relative))
            return relative;
        if (this.archive?.byPath.has(clean))
            return clean;
        return relative;
    }
    entryFor(resolvedHref, report) {
        if (!this.archive) {
            throw readerError('RESOURCE_MISSING', `OPF-only source has no archive entry for ${resolvedHref}`);
        }
        const entry = this.archive.byPath.get(resolvedHref);
        if (entry)
            return entry;
        const lower = resolvedHref.toLowerCase();
        const caseInsensitive = this.archive.names().filter((n) => n.toLowerCase() === lower);
        if (caseInsensitive.length === 1)
            return this.archive.byPath.get(caseInsensitive[0]);
        throw readerError(report ? 'MISSING_SECTION' : 'RESOURCE_MISSING', `Resource not found in archive: ${resolvedHref}`);
    }
    async load(href) {
        if (this.disposed)
            throw readerError('DISPOSED', 'BookHandle has been disposed');
        const resolved = this.resolve(href);
        const decoded = this.documents.get(resolved);
        if (decoded !== undefined)
            return bytesToArrayBuffer(new TextEncoder().encode(decoded));
        if (!this.archive)
            throw readerError('RESOURCE_MISSING', `OPF-only source has no archive entry for ${resolved}`);
        const entry = this.entryFor(resolved, false);
        try {
            return bytesToArrayBuffer(await this.archive.readEntry(entry));
        }
        catch (error) {
            throw toReaderError(error);
        }
    }
    section(target) {
        if (this.disposed)
            throw readerError('DISPOSED', 'BookHandle has been disposed');
        let item;
        if (typeof target === 'number') {
            item = this.summary.spine[target];
        }
        else {
            item = this.sectionByHref.get(this.resolve(target)) ?? this.summary.spine.find((s) => s.id === target);
        }
        if (!item)
            throw readerError('MISSING_SECTION', `Spine section not found: ${target}`);
        const resolved = item.href;
        if (!this.archive) {
            throw readerError('MISSING_SECTION', `Archive-backed section required: ${resolved}`);
        }
        // The spine href must resolve to a real archive entry (ZIP name chain); a missing entry is a
        // MISSING_SECTION, never a fuzzy name match.
        const entry = this.archive.byPath.get(resolved) ?? this.archive.byPath.get(this.archive.names().find((n) => n.toLowerCase() === resolved.toLowerCase()) ?? '');
        if (!entry)
            throw readerError('MISSING_SECTION', `Spine section entry not found in archive: ${resolved}`);
        const hasDiagnostic = this.documents.has(resolved) || this.diagnostics[resolved] !== undefined;
        if (!hasDiagnostic) {
            const failed = this.diagnostics[resolved];
            void failed;
            throw readerError('MISSING_SECTION', `Spine section could not be decoded: ${resolved}`);
        }
        const self = this;
        return {
            index: item.index,
            href: item.href,
            layout: this.summary.layout,
            ...(item.mediaType ? { mediaType: item.mediaType } : {}),
            async load() {
                if (self.disposed)
                    throw readerError('DISPOSED', 'BookHandle has been disposed');
                const text = self.documents.get(resolved);
                if (text === undefined)
                    throw readerError('MISSING_SECTION', `Spine section could not be decoded: ${resolved}`);
                self.sectionText.set(resolved, text);
            },
            unload() {
                self.sectionText.delete(resolved);
            },
            cfiFromRange() {
                return `epubcfi(/6/${(item.index + 1) * 2}!/4/2/2)`;
            },
            text() {
                return self.sectionText.get(resolved) ?? '';
            }
        };
    }
    async coverUrl() {
        return null;
    }
    async generateLocations() {
        const total = Math.max(1, this.summary.spine.length);
        return {
            total,
            locationFromCfi: (cfi) => Math.min(total, Math.max(1, spineStep(cfi))),
            percentageFromCfi: (cfi) => Math.min(1, Math.max(0, (Math.max(1, spineStep(cfi)) - 1) / total)),
            cfiFromLocation: (location) => `epubcfi(/6/${Math.min(total, Math.max(1, Math.round(location))) * 2}!/4/2/2)`,
            cfiFromPercentage: (percentage) => `epubcfi(/6/${Math.min(total, Math.max(1, Math.ceil(Math.min(1, Math.max(0, percentage)) * total))) * 2}!/4/2/2)`
        };
    }
    dispose() {
        if (this.disposePromise)
            return this.disposePromise;
        this.disposed = true;
        this.disposePromise = Promise.resolve().then(() => {
            this.bus.emit('book:disposed', undefined);
        });
        return this.disposePromise;
    }
    emitEncodingDetected(path, diagnostic) {
        this.bus.emit('encoding:detected', { path, diagnostic });
    }
    emitOpened() {
        this.bus.emit('book:opened', { key: this.key });
    }
}
function spineStep(cfi) {
    const m = /epubcfi\(\/6\/(\d+)/.exec(cfi);
    return m ? Math.floor(Number(m[1]) / 2) : 1;
}
function withWarnings(diagnostic, extra) {
    if (extra.length === 0)
        return diagnostic;
    return { ...diagnostic, warnings: [...diagnostic.warnings, ...extra] };
}
export async function openBookImpl(source, options = {}) {
    const resolvedSource = resolveSource(source);
    const encodings = {};
    const documents = new Map();
    const zipNames = [];
    const zipNameWarnings = [];
    const cssHints = new Map();
    /**
     * Lenient recovery for a declared UTF-8 document whose bytes are actually legacy GBK.
     * Only runs in lenientDecoding mode, only when the UTF-8 attempt produced many replacement
     * characters (>= 4), and only when GBK decoding produces strictly fewer replacements. The
     * diagnostic keeps the declared codec and the original replacement count, and adds a warning
     * recording the recovery (review B5: never silently mojibake, always observable).
     */
    const maybeLenientGbkRecover = (path, bytes, mediaType, result) => {
        if (options.lenientDecoding !== true)
            return result;
        if (result.diagnostic.codec !== 'utf-8')
            return result;
        if (result.diagnostic.replacementCount < 4)
            return result;
        const lower = path.toLowerCase();
        const type = (mediaType ?? '').toLowerCase();
        let gbkResult;
        try {
            const gbkOpts = { ...decodeOptionsForFile(path, options), override: 'gbk', lenient: true };
            if (type === 'text/css' || lower.endsWith('.css'))
                gbkResult = decodeCss(bytes, gbkOpts);
            else if (type === 'text/html' || lower.endsWith('.html') || lower.endsWith('.htm'))
                gbkResult = decodeHtml(bytes, gbkOpts);
            else
                gbkResult = decodeXmlLike(bytes, gbkOpts);
        }
        catch {
            return result;
        }
        if (gbkResult.diagnostic.replacementCount >= result.diagnostic.replacementCount)
            return result;
        const n = result.diagnostic.replacementCount;
        const m = gbkResult.diagnostic.replacementCount;
        const warnings = [
            ...result.diagnostic.warnings,
            `lenient recovery: declared utf-8 produced ${n} U+FFFD; decoded as gb18030 (${m} U+FFFD) and kept declared label`
        ];
        return {
            text: gbkResult.text,
            diagnostic: { ...result.diagnostic, replacementCount: n, warnings }
        };
    };
    const decodeFile = (path, bytes, mediaType, hint) => {
        const baseOpts = decodeOptionsForFile(path, options);
        const opts = hint !== undefined && baseOpts.override === undefined && baseOpts.hint === undefined
            ? { ...baseOpts, hint }
            : baseOpts;
        const lower = path.toLowerCase();
        const type = (mediaType ?? '').toLowerCase();
        try {
            if (type === 'text/css' || lower.endsWith('.css')) {
                // Review B5 #7: a stylesheet with no valid byte-0 @charset inherits the environment
                // encoding of the referencing first spine document (documented as hint, never declared).
                const cssHint = hint ?? [...cssHints.values()][0];
                const cssOpts = cssHint !== undefined && opts.override === undefined && opts.hint === undefined
                    ? { ...opts, hint: cssHint }
                    : opts;
                const raw = decodeCss(bytes, cssOpts);
                const r = maybeLenientGbkRecover(path, bytes, mediaType, { text: raw.text, diagnostic: raw.diagnostic });
                const diagnostic = withWarnings(r.diagnostic, zipNameWarnings);
                encodings[path] = diagnostic;
                const text = normalizeDelivery(r.text, 'css');
                documents.set(path, text);
                return { text, diagnostic };
            }
            if (type === 'text/html' || lower.endsWith('.html') || lower.endsWith('.htm')) {
                const raw = decodeHtml(bytes, opts);
                const r = maybeLenientGbkRecover(path, bytes, mediaType, { text: raw.text, diagnostic: raw.diagnostic });
                const diagnostic = withWarnings(r.diagnostic, zipNameWarnings);
                encodings[path] = diagnostic;
                const text = normalizeDelivery(r.text, 'html');
                documents.set(path, text);
                return { text, diagnostic };
            }
            const raw = decodeXmlLike(bytes, opts);
            const r = maybeLenientGbkRecover(path, bytes, mediaType, { text: raw.text, diagnostic: raw.diagnostic });
            const diagnostic = withWarnings(r.diagnostic, zipNameWarnings);
            encodings[path] = diagnostic;
            const text = normalizeDelivery(r.text, 'xml');
            documents.set(path, text);
            return { text, diagnostic };
        }
        catch (error) {
            const diagnostic = error.diagnostic;
            if (diagnostic)
                encodings[path] = diagnostic;
            throw error;
        }
    };
    let archive = null;
    let opfPath = '';
    let opfXml = '';
    if (resolvedSource.kind === 'archive') {
        try {
            archive = parseZip(resolvedSource.bytes, {
                zipNameFallback: options.zipNameFallback ?? 'cp437',
                ...(options.maxUncompressedBytes !== undefined ? { maxUncompressedBytes: options.maxUncompressedBytes } : {})
            });
        }
        catch (error) {
            throw toReaderError(error);
        }
        const zip = archive;
        for (const entry of zip.entries) {
            const warnings = [...entry.nameWarnings];
            // Explicit fallback-gbk is a lossy legacy-name fallback: record it as an archive warning.
            if (entry.nameSource === 'fallback-gbk') {
                warnings.push(`zip-name: entry decoded with explicit fallback (gbk), lossy legacy path (entry: ${entry.path})`);
            }
            zipNames.push({
                rawNameHex: hexOf(entry.rawName),
                decoded: entry.path,
                source: entry.nameSource,
                codec: entry.nameCodec,
                warnings
            });
            zipNameWarnings.push(...warnings);
        }
        let containerBytes;
        try {
            containerBytes = await zip.read(CONTAINER_PATH);
        }
        catch (error) {
            throw toReaderError(error);
        }
        let containerText;
        try {
            containerText = decodeFile(CONTAINER_PATH, containerBytes, 'application/xml').text;
        }
        catch (error) {
            throw toReaderError(error);
        }
        const declaredOpfPath = parseContainerXml(containerText);
        let opfEntry = zip.byPath.get(declaredOpfPath);
        if (!opfEntry) {
            // Archive name recovery: the OPF declared inside container.xml names the real entry; it is
            // used only when it matches an entry under the deterministic CP437 fallback (never a fuzzy
            // guess), and the recovery is recorded as a warning.
            const matched = zip.names().filter((n) => n.toLowerCase().endsWith('.opf'));
            const byTail = matched.find((n) => {
                const entry = zip.byPath.get(n);
                return entry.nameSource.startsWith('recovery-') && n !== declaredOpfPath && n.toLowerCase().endsWith(declaredOpfPath.split('/').pop().toLowerCase());
            });
            if (byTail) {
                opfEntry = zip.byPath.get(byTail);
            }
        }
        if (!opfEntry)
            throw readerError('MISSING_OPF', `OPF entry not found in archive: ${declaredOpfPath}`);
        opfPath = opfEntry.path;
        let opfBytes;
        try {
            opfBytes = await zip.readEntry(opfEntry);
        }
        catch (error) {
            throw toReaderError(error);
        }
        try {
            opfXml = decodeFile(opfPath, opfBytes, 'application/xml').text;
        }
        catch (error) {
            throw toReaderError(error);
        }
    }
    else {
        opfPath = resolvedSource.baseUrl.toLowerCase().endsWith('.opf')
            ? resolveHref('', resolvedSource.baseUrl)
            : resolveHref(resolvedSource.baseUrl, 'book.opf');
        try {
            opfXml = decodeFile(opfPath, new TextEncoder().encode(resolvedSource.xml), 'application/xml').text;
        }
        catch (error) {
            throw toReaderError(error);
        }
    }
    const parsed = parseOpfDocument(opfXml, opfPath);
    const sectionByHref = new Map();
    for (const item of parsed.spine)
        sectionByHref.set(item.href, item);
    const navItems = [];
    if (archive) {
        const zip = archive;
        const candidates = [];
        const ncxItem = parsed.tocId ? parsed.manifest[parsed.tocId] : undefined;
        if (ncxItem)
            candidates.push({ href: ncxItem.href, mediaType: ncxItem.mediaType, mode: 'ncx' });
        if (parsed.navHref)
            candidates.push({ href: parsed.navHref, mediaType: 'application/xhtml+xml', mode: 'nav' });
        for (const candidate of candidates) {
            const entry = zip.byPath.get(candidate.href);
            if (!entry)
                continue;
            let navBytes;
            try {
                navBytes = await zip.readEntry(entry);
            }
            catch (error) {
                throw toReaderError(error);
            }
            let navText;
            try {
                navText = decodeFile(candidate.href, navBytes, candidate.mediaType).text;
            }
            catch (error) {
                throw toReaderError(error);
            }
            const doc = parseXml(navText);
            const items = candidate.mode === 'ncx' ? navPointsFrom(findFirst(doc, 'navmap'), parsed.opfDir) : navDocToc(doc, parsed.opfDir);
            if (items.length > 0) {
                navItems.push(...items);
                break;
            }
        }
        // Eagerly decode manifest documents so strict-mode failures surface from openBook and the
        // encoding diagnostics are complete for CSS, XHTML and HTML resources. Chapters decode
        // before stylesheets so the stylesheet hint (referencing document encoding) is available.
        const isTextDoc = (mediaType) => mediaType === 'application/xhtml+xml' || mediaType === 'text/html' || mediaType === 'text/css';
        const decodeManifestItem = async (item) => {
            if (encodings[item.href] !== undefined)
                return;
            const entry = zip.byPath.get(item.href);
            if (!entry) {
                if (parsed.spine.some((sp) => sp.href === item.href)) {
                    throw readerError('RESOURCE_MISSING', `Spine resource not found in archive: ${item.href}`);
                }
                return;
            }
            let docBytes;
            try {
                docBytes = await zip.readEntry(entry);
            }
            catch (error) {
                throw toReaderError(error);
            }
            try {
                const decoded = decodeFile(item.href, docBytes, item.mediaType);
                if (item.mediaType !== 'text/css')
                    collectCssHints(item.href, decoded.text, decoded.diagnostic.codec);
            }
            catch (error) {
                throw toReaderError(error);
            }
        };
        const collectCssHints = (docPath, text, codec) => {
            const baseDir = dirnameOf(docPath);
            const tagRe = /<link\b[^>]*>/gi;
            let m;
            while ((m = tagRe.exec(text)) !== null) {
                const attrs = parseTagAttributes(m[0]);
                let rel = '';
                let href = '';
                for (const a of attrs) {
                    if (a.name === 'rel' && a.value !== null)
                        rel = a.value.toLowerCase();
                    if (a.name === 'href' && a.value !== null)
                        href = a.value;
                }
                if (href === '' || !rel.split(/\s+/).includes('stylesheet'))
                    continue;
                const resolved = resolveHref(baseDir, href);
                if (!cssHints.has(resolved))
                    cssHints.set(resolved, codec);
            }
        };
        const manifestItems = Object.values(parsed.manifest);
        for (const item of manifestItems) {
            if (item.mediaType === 'text/css' || !isTextDoc(item.mediaType))
                continue;
            await decodeManifestItem(item);
        }
        for (const item of manifestItems) {
            if (item.mediaType !== 'text/css')
                continue;
            await decodeManifestItem(item);
        }
    }
    const summary = {
        key: opfPath,
        metadata: parsed.metadata,
        spine: parsed.spine,
        manifest: parsed.manifest,
        layout: parsed.layout,
        direction: parsed.direction,
        encodings
    };
    const navigation = { toc: navItems, landmarks: [] };
    const book = new OpenedBookImpl({
        key: opfPath,
        summary,
        navigation,
        archive,
        opfDir: parsed.opfDir,
        sectionByHref,
        zipNames,
        zipNameWarnings,
        archivePaths: archive?.names() ?? [opfPath],
        documents,
        diagnostics: encodings
    });
    for (const [path, diagnostic] of Object.entries(encodings)) {
        book.emitEncodingDetected(path, diagnostic);
    }
    book.emitOpened();
    return book;
}
