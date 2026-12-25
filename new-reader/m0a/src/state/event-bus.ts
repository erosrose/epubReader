import type { Disposable } from '../types/prototype.ts';

/** Read-only event subscription surface (mirrors interfaces.draft.ts EventBus; no emit). */
export interface ReadonlyEventBus<T> {
  on<K extends keyof T>(type: K, handler: (payload: T[K]) => void): Disposable;
  once<K extends keyof T>(type: K, handler: (payload: T[K]) => void): Disposable;
  off<K extends keyof T>(type: K, handler: (payload: T[K]) => void): void;
  onAny(handler: (type: string, payload: unknown) => void): Disposable;
  readonly size: number;
}

export interface EventBusBundle<T> {
  readonly bus: ReadonlyEventBus<T>;
  emit<K extends keyof T>(type: K, payload: T[K]): void;
}

interface Subscription<T> {
  readonly handler: (payload: T) => void;
  readonly once: boolean;
}

export function createEventBus<T>(): EventBusBundle<T> {
  const typed = new Map<keyof T, Set<Subscription<T[keyof T]>>>();
  const anyHandlers = new Set<(type: string, payload: unknown) => void>();
  let size = 0;

  const removeTyped = <K extends keyof T>(type: K, handler: (payload: T[K]) => void): void => {
    const set = typed.get(type);
    if (!set) return;
    for (const sub of [...set]) {
      if (sub.handler === (handler as unknown as (payload: T[keyof T]) => void)) {
        if (set.delete(sub)) size--;
      }
    }
    if (set.size === 0) typed.delete(type);
  };

  const on: ReadonlyEventBus<T>['on'] = (type, handler) => {
    const set = typed.get(type) ?? new Set<Subscription<T[keyof T]>>();
    const sub: Subscription<T[keyof T]> = { handler: handler as unknown as (payload: T[keyof T]) => void, once: false };
    if (!set.has(sub)) {
      set.add(sub);
      size++;
    }
    typed.set(type, set);
    return { dispose: () => removeTyped(type, handler) };
  };

  const once: ReadonlyEventBus<T>['once'] = (type, handler) => {
    let disposed = false;
    const wrapper = (payload: T[typeof type]): void => {
      if (disposed) return;
      disposed = true;
      off(type, wrapper);
      handler(payload);
    };
    const sub: Subscription<T[keyof T]> = { handler: wrapper as unknown as (payload: T[keyof T]) => void, once: true };
    const set = typed.get(type) ?? new Set<Subscription<T[keyof T]>>();
    set.add(sub);
    typed.set(type, set);
    size++;
    return {
      dispose: () => {
        if (disposed) return;
        disposed = true;
        if (set.delete(sub)) size--;
        if (set.size === 0) typed.delete(type);
      }
    };
  };

  const off: ReadonlyEventBus<T>['off'] = (type, handler) => {
    removeTyped(type, handler);
  };

  const onAny: ReadonlyEventBus<T>['onAny'] = (handler) => {
    if (!anyHandlers.has(handler)) {
      anyHandlers.add(handler);
      size++;
    }
    return {
      dispose: () => {
        if (anyHandlers.delete(handler)) size--;
      }
    };
  };

  const bus: ReadonlyEventBus<T> = {
    on,
    once,
    off,
    onAny,
    get size(): number {
      return size;
    }
  };

  const emit = <K extends keyof T>(type: K, payload: T[K]): void => {
    const set = typed.get(type);
    if (set) {
      for (const sub of [...set]) {
        if (sub.once) {
          if (set.delete(sub)) size--;
          if (set.size === 0 && typed.get(type) === set) typed.delete(type);
        }
        (sub.handler as (p: T[K]) => void)(payload);
      }
    }
    for (const handler of [...anyHandlers]) handler(String(type), payload);
  };

  return { bus, emit };
}
