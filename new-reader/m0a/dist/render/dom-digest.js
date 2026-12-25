/** DOM invariants digest used to prove that pagination/themes/highlights do not mutate body content. */
function fnv1a(input, seed) {
    let hash = seed >>> 0;
    for (let i = 0; i < input.length; i++) {
        hash ^= input.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16).padStart(8, '0');
}
export function contentRootOf(doc) {
    const body = doc.getElementsByTagName('body')[0];
    if (body)
        return body;
    return doc.documentElement;
}
export function digestDocument(doc) {
    const root = contentRootOf(doc);
    const parts = [];
    const texts = [];
    let nodeCount = 0;
    let elementCount = 0;
    let textNodeCount = 0;
    const walk = (node) => {
        nodeCount++;
        if (node.nodeType === 1) {
            elementCount++;
            const el = node;
            // Normalize attribute order for a stable structure digest.
            const attrs = [];
            for (let i = 0; i < el.attributes.length; i++) {
                const a = el.attributes[i];
                attrs.push(`${a.name}=${JSON.stringify(a.value)}`);
            }
            attrs.sort();
            parts.push(`E:${el.tagName}:${attrs.join(',')}`);
            for (let i = 0; i < el.childNodes.length; i++)
                walk(el.childNodes[i]);
        }
        else if (node.nodeType === 3) {
            textNodeCount++;
            const data = node.data;
            texts.push(data);
            parts.push(`T:${data.length}:${JSON.stringify(data)}`);
        }
        else if (node.nodeType === 8) {
            parts.push(`C:${JSON.stringify(node.data)}`);
        }
        else {
            parts.push(`N:${node.nodeType}`);
        }
    };
    walk(root);
    const text = texts.join('');
    return {
        nodeCount,
        elementCount,
        textNodeCount,
        textLength: text.length,
        textHash: `${fnv1a(text, 0x811c9dc5)}${fnv1a(text, 0x9e3779b9)}`,
        structureHash: `${fnv1a(parts.join('\n'), 0x811c9dc5)}${fnv1a(parts.join('\n'), 0x85ebca6b)}`,
        textSample: text.slice(0, 120)
    };
}
export function sameDigest(a, b) {
    return (a.nodeCount === b.nodeCount &&
        a.elementCount === b.elementCount &&
        a.textNodeCount === b.textNodeCount &&
        a.textLength === b.textLength &&
        a.textHash === b.textHash &&
        a.structureHash === b.structureHash);
}
