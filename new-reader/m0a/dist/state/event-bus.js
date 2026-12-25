export function createEventBus() {
    const typed = new Map();
    const anyHandlers = new Set();
    let size = 0;
    const removeTyped = (type, handler) => {
        const set = typed.get(type);
        if (!set)
            return;
        for (const sub of [...set]) {
            if (sub.handler === handler) {
                if (set.delete(sub))
                    size--;
            }
        }
        if (set.size === 0)
            typed.delete(type);
    };
    const on = (type, handler) => {
        const set = typed.get(type) ?? new Set();
        const sub = { handler: handler, once: false };
        if (!set.has(sub)) {
            set.add(sub);
            size++;
        }
        typed.set(type, set);
        return { dispose: () => removeTyped(type, handler) };
    };
    const once = (type, handler) => {
        let disposed = false;
        const wrapper = (payload) => {
            if (disposed)
                return;
            disposed = true;
            off(type, wrapper);
            handler(payload);
        };
        const sub = { handler: wrapper, once: true };
        const set = typed.get(type) ?? new Set();
        set.add(sub);
        typed.set(type, set);
        size++;
        return {
            dispose: () => {
                if (disposed)
                    return;
                disposed = true;
                if (set.delete(sub))
                    size--;
                if (set.size === 0)
                    typed.delete(type);
            }
        };
    };
    const off = (type, handler) => {
        removeTyped(type, handler);
    };
    const onAny = (handler) => {
        if (!anyHandlers.has(handler)) {
            anyHandlers.add(handler);
            size++;
        }
        return {
            dispose: () => {
                if (anyHandlers.delete(handler))
                    size--;
            }
        };
    };
    const bus = {
        on,
        once,
        off,
        onAny,
        get size() {
            return size;
        }
    };
    const emit = (type, payload) => {
        const set = typed.get(type);
        if (set) {
            for (const sub of [...set]) {
                if (sub.once) {
                    if (set.delete(sub))
                        size--;
                    if (set.size === 0 && typed.get(type) === set)
                        typed.delete(type);
                }
                sub.handler(payload);
            }
        }
        for (const handler of [...anyHandlers])
            handler(String(type), payload);
    };
    return { bus, emit };
}
