/**
 * M0a prototype-local types. Mirrors the subset of docs/design/interfaces.draft.ts (v1.2)
 * needed by the prototype, plus the Leader-approved extension `fallbackUsed`.
 * The draft itself is never modified or copied.
 */
export function makeRect(space, left, top, width, height) {
    return { space, left, top, right: left + width, bottom: top + height, width, height };
}
