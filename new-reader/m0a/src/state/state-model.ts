import { createEventBus } from './event-bus.ts';
import type { ReadonlyEventBus } from './event-bus.ts';
import type { Disposable } from '../types/prototype.ts';

/** M0a lifecycle/state prototype for V7 (not the full reader implementation). */

export type StateErrorCode =
  | 'INVALID_STATE'
  | 'ABORTED'
  | 'DISPOSED'
  | 'SELECTION_INVALIDATED'
  | 'NO_LOCATION';

export class StateError extends Error {
  readonly code: StateErrorCode;
  constructor(code: StateErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'StateError';
    this.code = code;
  }
}

export interface DisplayedLocationLike {
  readonly page: number;
  readonly total: number;
}

export interface DriverSession {
  readonly displayed: Promise<DisplayedLocationLike>;
  navigate(target: string, signal: AbortSignal): Promise<DisplayedLocationLike>;
  dispose(): Promise<void>;
}

export interface ReaderDriver {
  open(signal: AbortSignal): Promise<DriverSession>;
}

export interface StateEventMap {
  'rendition:started': undefined;
  'reader:ready': { readonly key: string };
  'rendition:displayed': DisplayedLocationLike;
  'reader:error': { readonly error: unknown };
  'reader:disposed': undefined;
}

interface PendingNavigation {
  readonly target: string;
  readonly resolve: (loc: DisplayedLocationLike) => void;
  readonly reject: (error: unknown) => void;
}

/** Reject as soon as the signal aborts, even if the underlying driver promise never settles. */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new StateError('ABORTED', 'aborted'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new StateError('ABORTED', 'aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      }
    );
  });
}

export type ReaderStatus = 'idle' | 'opening' | 'ready' | 'disposing' | 'disposed' | 'failed';

export class ReaderStateMachine {
  private _status: ReaderStatus = 'idle';
  private readonly bundles = createEventBus<StateEventMap>();
  readonly events: ReadonlyEventBus<StateEventMap> = this.bundles.bus;
  private readonly _key: string;
  private driverHandle: DriverSession | null = null;
  private openController: AbortController | null = null;
  private navController: AbortController | null = null;
  private openTask: Promise<void> | null = null;
  private pending: PendingNavigation | null = null;
  private running = false;
  private disposePromise: Promise<void> | null = null;
  private _lastLocation: DisplayedLocationLike | null = null;

  constructor(key = 'book') {
    this._key = key;
  }

  get status(): ReaderStatus {
    return this._status;
  }

  private currentStatus(): ReaderStatus {
    return this._status;
  }

  get key(): string {
    return this._key;
  }

  get lastLocation(): DisplayedLocationLike | null {
    return this._lastLocation;
  }

  /** Resolves only after the first displayed location (review B6). */
  open(driver: ReaderDriver): Promise<this> {
    if (this._status !== 'idle') {
      return Promise.reject(new StateError('INVALID_STATE', `open() invalid in state ${this._status}`));
    }
    this._status = 'opening';
    const controller = new AbortController();
    this.openController = controller;
    this.bundles.emit('rendition:started', undefined);

    const task = (async (): Promise<this> => {
      try {
        const openedPromise = driver.open(controller.signal).then((session) => {
          if (controller.signal.aborted) {
            void session.dispose().catch(() => undefined);
            throw new StateError('ABORTED', 'open aborted');
          }
          return session;
        });
        const session = await raceAbort(openedPromise, controller.signal);
        this.driverHandle = session;
        if (this.currentStatus() === 'disposing' || this.currentStatus() === 'disposed' || controller.signal.aborted) {
          throw new StateError('ABORTED', 'open aborted by dispose');
        }
        const loc = await raceAbort(session.displayed, controller.signal);
        if (this.currentStatus() === 'disposing' || this.currentStatus() === 'disposed' || controller.signal.aborted) {
          throw new StateError('ABORTED', 'open aborted before first display');
        }
        this._status = 'ready';
        this._lastLocation = loc;
        this.bundles.emit('reader:ready', { key: this._key });
        this.bundles.emit('rendition:displayed', loc);
        return this;
      } catch (error) {
        const st = this.currentStatus();
        if (st === 'opening') {
          this._status = 'failed';
          this.bundles.emit('reader:error', { error });
          throw error;
        }
        if (st === 'disposing' || st === 'disposed') {
          throw new StateError('ABORTED', 'open aborted by dispose');
        }
        throw error;
      } finally {
        if (this.openController === controller) this.openController = null;
      }
    })();

    this.openTask = task.then(
      () => undefined,
      () => undefined
    );
    return task;
  }

  /** Navigation is serialized: newest pending wins, the in-flight navigation is aborted. */
  display(target: string): Promise<DisplayedLocationLike> {
    if (this._status === 'disposed' || this._status === 'disposing') {
      return Promise.reject(new StateError('DISPOSED', `display() invalid after ${this._status}`));
    }
    if (this._status !== 'ready' || !this.driverHandle) {
      return Promise.reject(new StateError('INVALID_STATE', `display() invalid in state ${this._status}`));
    }
    if (this.pending) {
      const stale = this.pending;
      this.pending = null;
      stale.reject(new StateError('ABORTED', 'superseded by a newer navigation'));
    }
    // Newest request wins: cancel the in-flight navigation right away.
    this.navController?.abort();
    return new Promise<DisplayedLocationLike>((resolve, reject) => {
      this.pending = { target, resolve, reject };
      void this.pump();
    });
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (this.pending && this._status === 'ready' && this.driverHandle) {
        const job = this.pending;
        this.pending = null;
        this.navController?.abort();
        const controller = new AbortController();
        this.navController = controller;
        const session = this.driverHandle;
        try {
          const loc = await session.navigate(job.target, controller.signal);
          const st = this.currentStatus();
          if (st !== 'ready' || controller.signal.aborted) {
            job.reject(new StateError(controller.signal.aborted ? 'ABORTED' : 'DISPOSED', 'navigation superseded or disposed'));
            continue;
          }
          this._lastLocation = loc;
          this.bundles.emit('rendition:displayed', loc);
          job.resolve(loc);
        } catch (error) {
          const st = this.currentStatus();
          if (controller.signal.aborted) {
            job.reject(new StateError('ABORTED', 'navigation aborted'));
          } else if (st === 'disposing' || st === 'disposed') {
            job.reject(new StateError('DISPOSED', 'navigation aborted by dispose'));
          } else {
            job.reject(error);
          }
        } finally {
          if (this.navController === controller) this.navController = null;
        }
      }
    } finally {
      this.running = false;
    }
    if (this.pending && this._status === 'ready') {
      void this.pump();
    }
  }

  currentLocation(): Promise<DisplayedLocationLike> {
    if (this._status === 'disposed' || this._status === 'disposing') {
      return Promise.reject(new StateError('DISPOSED', `currentLocation() invalid after ${this._status}`));
    }
    if (!this._lastLocation) return Promise.reject(new StateError('NO_LOCATION', 'No location committed yet'));
    return Promise.resolve(this._lastLocation);
  }

  /** Idempotent async dispose: cancels pending work, awaits driver cleanup, emits once. */
  dispose(): Promise<void> {
    if (this.disposePromise) return this.disposePromise;
    this._status = 'disposing';
    this.openController?.abort();
    this.navController?.abort();
    if (this.pending) {
      const stale = this.pending;
      this.pending = null;
      stale.reject(new StateError('DISPOSED', 'disposed with pending navigation'));
    }
    this.disposePromise = (async (): Promise<void> => {
      if (this.openTask) await this.openTask;
      const session = this.driverHandle;
      this.driverHandle = null;
      if (session) {
        try {
          await session.dispose();
        } catch {
          // dispose is best-effort for drivers; state still transitions to disposed
        }
      }
      this._status = 'disposed';
      this.bundles.emit('reader:disposed', undefined);
    })();
    return this.disposePromise;
  }
}

/** SelectionContext-like handle proving signal/revision/range() semantics without holding a live Range. */
export class SelectionHandle {
  readonly id: string;
  readonly revision: number;
  private readonly controller = new AbortController();
  private readonly rangeFactory: () => Range | null;
  private alive = true;

  constructor(id: string, revision: number, rangeFactory: () => Range | null) {
    this.id = id;
    this.revision = revision;
    this.rangeFactory = rangeFactory;
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  isAlive(): boolean {
    return this.alive;
  }

  range(): Range | null {
    if (!this.alive) return null;
    const range = this.rangeFactory();
    return range ? range.cloneRange() : null;
  }

  invalidate(): void {
    if (!this.alive) return;
    this.alive = false;
    this.controller.abort();
  }
}

export function createDisposable(fn: () => void): Disposable {
  let disposed = false;
  return {
    dispose(): void {
      if (disposed) return;
      disposed = true;
      fn();
    }
  };
}
