/**
 * Minimal CFI-like locator for the M0a prototype only: element child index path + text node
 * index + character offset. NOT a full EPUB CFI implementation.
 */

export interface CfiLiteTarget {
  readonly node: Text;
  readonly offset: number;
}

function elementSteps(root: Element, parent: Element): number[] {
  const steps: number[] = [];
  let el: Element | null = parent;
  while (el && el !== root) {
    const p: Element | null = el.parentElement;
    if (!p) throw new Error('Node is not inside root');
    const idx = Array.prototype.indexOf.call(p.children, el) + 1;
    if (idx <= 0) throw new Error('Element is not a child of its parent');
    steps.unshift(idx);
    el = p;
  }
  if (el !== root) throw new Error('Node is not inside root');
  return steps;
}

export function cfiFromTextNode(root: Element, node: Text, offset: number): string {
  const parent = node.parentElement;
  if (!parent) throw new Error('Text node has no parent element');
  const steps = elementSteps(root, parent);
  const textSiblings: Text[] = [];
  for (let i = 0; i < parent.childNodes.length; i++) {
    const child = parent.childNodes[i]!;
    if (child.nodeType === 3) textSiblings.push(child as Text);
  }
  const textIndex = textSiblings.indexOf(node);
  if (textIndex < 0) throw new Error('Text node not found under parent');
  return `cfi-lite:/${steps.join('/')}|${textIndex}:${offset}`;
}

export function resolveCfiLite(root: Element, cfi: string): CfiLiteTarget | null {
  const m = /^cfi-lite:\/([^|]*)\|(\d+):(\d+)$/.exec(cfi.trim());
  if (!m) return null;
  const stepText = m[1]!;
  const textIndex = Number(m[2]);
  const offset = Number(m[3]);
  const steps = stepText === '' ? [] : stepText.split('/').map((s) => Number(s));
  let el: Element = root;
  for (const step of steps) {
    if (!Number.isInteger(step) || step < 1) return null;
    const next = el.children[step - 1];
    if (!next) return null;
    el = next;
  }
  const textNodes: Text[] = [];
  for (let i = 0; i < el.childNodes.length; i++) {
    const child = el.childNodes[i]!;
    if (child.nodeType === 3) textNodes.push(child as Text);
  }
  const node = textNodes[textIndex];
  if (!node) return null;
  if (!Number.isInteger(offset) || offset < 0 || offset > node.data.length) return null;
  return { node, offset };
}

export function rangeFromCfiLite(root: Element, cfi: string): Range | null {
  const target = resolveCfiLite(root, cfi);
  if (!target) return null;
  const doc = root.ownerDocument;
  if (!doc) return null;
  const range = doc.createRange();
  range.setStart(target.node, target.offset);
  range.setEnd(target.node, target.offset);
  return range;
}
