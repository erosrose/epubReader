/**
 * Dependency-free XML tokenizer/tree builder for OPF/NCX/container/nav parsing.
 * Works in Node and browsers (no DOMParser). Tolerant of doctype/PI/comments/CDATA.
 */
const ENTITIES = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'"
};
export function decodeXmlEntities(input) {
    return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g, (match, body) => {
        if (body[0] === '#') {
            const cp = body[1] === 'x' || body[1] === 'X' ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
            if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff)
                return match;
            try {
                return String.fromCodePoint(cp);
            }
            catch {
                return match;
            }
        }
        return ENTITIES[body] ?? match;
    });
}
function localName(name) {
    const idx = name.indexOf(':');
    return (idx >= 0 ? name.slice(idx + 1) : name).toLowerCase();
}
function parseAttributes(raw) {
    const attrs = {};
    const re = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
    let m;
    while ((m = re.exec(raw)) !== null) {
        const name = m[1].toLowerCase();
        const value = decodeXmlEntities(m[2] ?? m[3] ?? m[4] ?? '');
        attrs[name] = value;
    }
    return attrs;
}
export function parseXml(source) {
    const text = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
    const root = { name: '#document', local: '#document', attrs: {}, children: [], text: '' };
    const stack = [root];
    let i = 0;
    const len = text.length;
    while (i < len) {
        const lt = text.indexOf('<', i);
        if (lt < 0) {
            stack[stack.length - 1].text += decodeXmlEntities(text.slice(i));
            break;
        }
        if (lt > i)
            stack[stack.length - 1].text += decodeXmlEntities(text.slice(i, lt));
        if (text.startsWith('<!--', lt)) {
            const end = text.indexOf('-->', lt + 4);
            i = end < 0 ? len : end + 3;
            continue;
        }
        if (text.startsWith('<![CDATA[', lt)) {
            const end = text.indexOf(']]>', lt + 9);
            stack[stack.length - 1].text += text.slice(lt + 9, end < 0 ? len : end);
            i = end < 0 ? len : end + 3;
            continue;
        }
        if (text.startsWith('<?', lt)) {
            const end = text.indexOf('?>', lt + 2);
            i = end < 0 ? len : end + 2;
            continue;
        }
        if (text.startsWith('<!', lt)) {
            const end = text.indexOf('>', lt + 2);
            i = end < 0 ? len : end + 1;
            continue;
        }
        const gt = text.indexOf('>', lt + 1);
        if (gt < 0)
            break;
        let inner = text.slice(lt + 1, gt);
        const selfClosing = inner.endsWith('/');
        if (selfClosing)
            inner = inner.slice(0, -1);
        i = gt + 1;
        if (inner.startsWith('/')) {
            const closing = localName(inner.slice(1).trim());
            for (let s = stack.length - 1; s >= 1; s--) {
                if (stack[s].local === closing) {
                    stack.length = s;
                    break;
                }
            }
            continue;
        }
        const nameMatch = /^([^\s/>]+)/.exec(inner);
        if (!nameMatch)
            continue;
        const qualified = nameMatch[1];
        const attrs = parseAttributes(inner.slice(qualified.length));
        const node = { name: qualified.toLowerCase(), local: localName(qualified), attrs, children: [], text: '' };
        stack[stack.length - 1].children.push(node);
        if (!selfClosing)
            stack.push(node);
    }
    return root;
}
export function findFirst(node, local) {
    for (const child of node.children) {
        if (child.local === local)
            return child;
        const nested = findFirst(child, local);
        if (nested)
            return nested;
    }
    return null;
}
export function findAll(node, local) {
    const out = [];
    const walk = (n) => {
        for (const child of n.children) {
            if (child.local === local)
                out.push(child);
            walk(child);
        }
    };
    walk(node);
    return out;
}
export function attr(node, name) {
    const lower = name.toLowerCase();
    if (lower in node.attrs)
        return node.attrs[lower];
    const local = localName(name);
    for (const [k, v] of Object.entries(node.attrs)) {
        const kLocal = localName(k);
        if (kLocal === local)
            return v;
    }
    return null;
}
export function textOf(node) {
    return node.text.trim();
}
