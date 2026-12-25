/**
 * Delivery normalization (E-1406): decoded text is transported as UTF-8, so legacy
 * declaration bytes must be rewritten/removed. Only declarations are touched; body text
 * nodes are preserved verbatim.
 */
const XML_DECL_RE = /^(﻿?<\?xml\b[^>]*?)(\s+encoding\s*=\s*)(["'])[^"']*\3/i;
const XML_DECL_NO_ENC_RE = /^(﻿?<\?xml\b[^>]*?)(\?>)/i;
const CSS_CHARSET_STRIP_RE = /^\s*@charset\s+"[^"]*"\s*;\s*/i;
export function stripCssCharset(text) {
    const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
    // Encoding sniffing treats @charset as valid only at byte offset 0; delivery still removes a
    // leading legacy @charset (even after whitespace) so the UTF-8 transport carries no stale label.
    return clean.replace(CSS_CHARSET_STRIP_RE, '');
}
export function normalizeXmlDelivery(text) {
    if (XML_DECL_RE.test(text)) {
        return text.replace(XML_DECL_RE, '$1$2"UTF-8"');
    }
    return text.replace(XML_DECL_NO_ENC_RE, '$1 encoding="UTF-8"$2');
}
/** Attribute-aware tag scanner: never mistakes text inside a quoted value for an attribute. */
export function parseTagAttributes(tag) {
    const attrs = [];
    let i = 0;
    while (i < tag.length && tag[i] !== '>' && !/\s/.test(tag[i]))
        i++;
    while (i < tag.length) {
        while (i < tag.length && /\s/.test(tag[i]))
            i++;
        if (i >= tag.length || tag[i] === '>' || tag[i] === '/')
            break;
        const nameStart = i;
        while (i < tag.length && !/[\s=/>]/.test(tag[i]))
            i++;
        const name = tag.slice(nameStart, i).toLowerCase();
        if (name === '') {
            i++;
            continue;
        }
        while (i < tag.length && /\s/.test(tag[i]))
            i++;
        if (tag[i] !== '=') {
            attrs.push({ name, value: null, quote: null });
            continue;
        }
        i++;
        while (i < tag.length && /\s/.test(tag[i]))
            i++;
        let value = '';
        let quote = '';
        const ch = tag[i];
        if (ch === '"' || ch === "'") {
            quote = ch;
            i++;
            const start = i;
            while (i < tag.length && tag[i] !== quote)
                i++;
            value = tag.slice(start, i);
            if (i < tag.length)
                i++;
        }
        else {
            const start = i;
            while (i < tag.length && !/[\s>]/.test(tag[i]))
                i++;
            value = tag.slice(start, i);
        }
        attrs.push({ name, value, quote });
    }
    return attrs;
}
function normalizeMetaTag(tag) {
    const attrs = parseTagAttributes(tag);
    if (attrs.length === 0)
        return tag;
    const isContentType = attrs.some((a) => a.name === 'http-equiv' && (a.value ?? '').trim().toLowerCase() === 'content-type');
    let changed = false;
    const parts = [];
    for (const a of attrs) {
        let value = a.value;
        if (a.name === 'charset' && value !== null) {
            value = 'UTF-8';
            changed = true;
        }
        else if (a.name === 'content' && value !== null && isContentType && /charset\s*=/i.test(value)) {
            value = value.replace(/(charset\s*=\s*)[^"';,\s]+/i, '$1UTF-8');
            changed = true;
        }
        if (value === null)
            parts.push(a.name);
        else
            parts.push(`${a.name}="${value.replace(/"/g, '&quot;')}"`);
    }
    if (!changed)
        return tag;
    return `<meta ${parts.join(' ')}>`;
}
export function normalizeHtmlDelivery(text) {
    const headOpen = /<head\b[^>]*>/i.exec(text);
    if (!headOpen)
        return text;
    const headStart = headOpen.index + headOpen[0].length;
    const headClose = /<\/head\s*>/i.exec(text.slice(headStart));
    const headEnd = headClose ? headStart + headClose.index : Math.min(text.length, headStart + 4096);
    const head = text.slice(headStart, headEnd);
    let seenMeta = false;
    let rewrittenHead = head.replace(/<meta\b[^>]*>/gi, (tag) => {
        seenMeta = true;
        return normalizeMetaTag(tag);
    });
    const hasCharsetMeta = /<meta\b[^>]*\bcharset\s*=/i.test(rewrittenHead);
    if (!hasCharsetMeta) {
        rewrittenHead = `<meta charset="UTF-8">${rewrittenHead}`;
    }
    else if (!seenMeta) {
        rewrittenHead = `<meta charset="UTF-8">${rewrittenHead}`;
    }
    return text.slice(0, headStart) + rewrittenHead + text.slice(headEnd);
}
export function normalizeDelivery(text, kind) {
    if (kind === 'xml')
        return normalizeXmlDelivery(text);
    if (kind === 'html')
        return normalizeHtmlDelivery(text);
    return stripCssCharset(text);
}
