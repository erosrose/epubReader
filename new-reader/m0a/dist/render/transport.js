import { decodeCss } from "../encoding/decode.js";
export function normalizeArchivePath(path) {
    const parts = [];
    for (const part of path.replace(/\\/g, '/').split('/')) {
        if (part === '' || part === '.')
            continue;
        if (part === '..')
            parts.pop();
        else
            parts.push(part);
    }
    return parts.join('/');
}
export function resolveArchivePath(baseFile, ref) {
    const cleanRef = ref.split('#')[0].split('?')[0];
    if (cleanRef.startsWith('/'))
        return normalizeArchivePath(cleanRef);
    const dir = baseFile.includes('/') ? baseFile.slice(0, baseFile.lastIndexOf('/')) : '';
    return normalizeArchivePath(dir === '' ? cleanRef : `${dir}/${cleanRef}`);
}
function isExternalRef(ref) {
    return ref === '' || ref.startsWith('#') || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(ref);
}
export function mimeForPath(path) {
    const lower = path.toLowerCase();
    if (lower.endsWith('.xhtml') || lower.endsWith('.xht'))
        return 'application/xhtml+xml';
    if (lower.endsWith('.html') || lower.endsWith('.htm'))
        return 'text/html';
    if (lower.endsWith('.css'))
        return 'text/css';
    if (lower.endsWith('.png'))
        return 'image/png';
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg'))
        return 'image/jpeg';
    if (lower.endsWith('.gif'))
        return 'image/gif';
    if (lower.endsWith('.svg'))
        return 'image/svg+xml';
    if (lower.endsWith('.webp'))
        return 'image/webp';
    if (lower.endsWith('.woff2'))
        return 'font/woff2';
    if (lower.endsWith('.woff'))
        return 'font/woff';
    if (lower.endsWith('.ttf'))
        return 'font/ttf';
    if (lower.endsWith('.otf'))
        return 'font/otf';
    if (lower.endsWith('.js'))
        return 'text/javascript';
    if (lower.endsWith('.json'))
        return 'application/json';
    if (lower.endsWith('.xml') || lower.endsWith('.opf') || lower.endsWith('.ncx'))
        return 'application/xml';
    return 'application/octet-stream';
}
export function rewriteCssUrls(css, basePath, resolveUrl) {
    const rewriteRef = (raw) => {
        const trimmed = raw.trim();
        if (isExternalRef(trimmed))
            return raw;
        const target = resolveArchivePath(basePath, trimmed);
        const mapped = resolveUrl(target);
        return mapped ?? raw;
    };
    let out = css.replace(/(@import\s+)(["'])([^"']+)\2/gi, (match, prefix, quote, ref) => {
        const mapped = rewriteRef(ref);
        return mapped === ref ? match : `${prefix}${quote}${mapped}${quote}`;
    });
    out = out.replace(/(url\(\s*)(["']?)([^"')]+)\2(\s*\))/gi, (match, prefix, quote, ref, suffix) => {
        const mapped = rewriteRef(ref);
        return mapped === ref ? match : `${prefix}${quote}${mapped}${quote}${suffix}`;
    });
    return out;
}
function rewriteSrcset(value, resolveOne) {
    return value
        .split(',')
        .map((candidate) => {
        const m = /^(\s*)(\S+)(.*)$/.exec(candidate);
        if (!m)
            return candidate;
        const mapped = resolveOne(m[2]);
        return `${m[1]}${mapped}${m[3]}`;
    })
        .join(',');
}
export function rewriteXhtmlUrls(html, basePath, resolveUrl) {
    const resolveOne = (ref) => {
        if (isExternalRef(ref))
            return ref;
        const target = resolveArchivePath(basePath, ref);
        return resolveUrl(target) ?? ref;
    };
    return html.replace(/<(link|img|image|source|video|audio)\b[^>]*>/gi, (tag) => {
        let out = tag.replace(/(\s(?:href|xlink:href|src|poster)\s*=\s*)(["'])([^"']*)\2/gi, (match, prefix, quote, ref) => {
            const mapped = resolveOne(ref);
            return mapped === ref ? match : `${prefix}${quote}${mapped}${quote}`;
        });
        out = out.replace(/(\ssrcset\s*=\s*)(["'])([^"']*)\2/gi, (_match, prefix, quote, value) => {
            return `${prefix}${quote}${rewriteSrcset(value, resolveOne)}${quote}`;
        });
        out = out.replace(/(\sstyle\s*=\s*)(["'])([^"']*)\2/gi, (_match, prefix, quote, value) => {
            return `${prefix}${quote}${rewriteCssUrls(value, basePath, (p) => resolveUrl(p))}${quote}`;
        });
        return out;
    });
}
export function prepareDocument(args) {
    const mode = args.mode ?? 'xml';
    const resourceUrls = {};
    const warnings = [];
    const created = [];
    const inProgress = new Set();
    const ensureUrl = (targetPath) => {
        const path = normalizeArchivePath(targetPath);
        if (path in resourceUrls)
            return resourceUrls[path];
        const source = args.resources.get(path);
        if (!source) {
            warnings.push(`resource not found in archive: ${path}`);
            return null;
        }
        if (inProgress.has(path)) {
            warnings.push(`cyclic CSS @import detected at: ${path}`);
            return null;
        }
        inProgress.add(path);
        let blob;
        if (path.toLowerCase().endsWith('.css')) {
            let cssText;
            if (source.text !== undefined) {
                cssText = source.text;
            }
            else if (source.bytes !== undefined) {
                const decoded = decodeCss(source.bytes);
                cssText = decoded.text;
            }
            else {
                cssText = '';
            }
            const rewritten = rewriteCssUrls(cssText, path, ensureUrl);
            blob = new Blob([rewritten], { type: 'text/css;charset=utf-8' });
        }
        else {
            const bytes = source.bytes ?? new TextEncoder().encode(source.text ?? '');
            const copy = new Uint8Array(bytes.length);
            copy.set(bytes);
            blob = new Blob([copy], { type: source.mime ?? mimeForPath(path) });
        }
        const url = URL.createObjectURL(blob);
        resourceUrls[path] = url;
        created.push(url);
        inProgress.delete(path);
        return url;
    };
    const rewrittenHtml = rewriteXhtmlUrls(args.html, args.path, (p) => ensureUrl(p));
    const htmlBlob = new Blob([rewrittenHtml], { type: 'application/xhtml+xml;charset=utf-8' });
    const blobUrl = URL.createObjectURL(htmlBlob);
    created.push(blobUrl);
    return {
        path: args.path,
        mode,
        blobUrl,
        srcdocHtml: rewrittenHtml,
        resourceUrls,
        warnings,
        revoke() {
            for (const url of created)
                URL.revokeObjectURL(url);
        }
    };
}
export function loadSandboxedIframe(container, doc, options = {}) {
    return new Promise((resolve) => {
        const iframe = document.createElement('iframe');
        // Hard rule: allow-same-origin ONLY. Never add allow-scripts in the same origin.
        iframe.setAttribute('sandbox', 'allow-same-origin');
        iframe.style.display = 'block';
        iframe.style.width = options.width ?? '100%';
        iframe.style.height = options.height ?? '100%';
        iframe.style.border = options.border ?? '0';
        iframe.style.boxSizing = 'border-box';
        let settled = false;
        const finish = (loadEvent, timedOut) => {
            if (settled)
                return;
            settled = true;
            window.clearTimeout(timer);
            resolve({ iframe, loadEvent, timedOut });
        };
        const timer = window.setTimeout(() => finish(false, true), options.timeoutMs ?? 8000);
        iframe.addEventListener('load', () => finish(true, false), { once: true });
        iframe.addEventListener('error', () => finish(false, false), { once: true });
        container.appendChild(iframe);
        if (doc.mode === 'xml') {
            iframe.src = doc.blobUrl;
        }
        else {
            iframe.srcdoc = doc.srcdocHtml;
        }
    });
}
