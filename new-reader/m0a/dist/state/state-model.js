import { createEventBus } from "./event-bus.js";
export class StateError extends Error {
    code;
    constructor(code, message) {
        super(message ?? code);
        this.name = 'StateError';
        this.code = code;
    }
}
/** Reject as soon as the signal aborts, even if the underlying driver promise never settles. */
function raceAbort(promise, signal) {
    if (signal.aborted)
        return Promise.reject(new StateError('ABORTED', 'aborted'));
    return new Promise((resolve, reject) => {
        const onAbort = () => reject(new StateError('ABORTED', 'aborted'));
        signal.addEventListener('abort', onAbort, { once: true });
        promise.then((value) => {
            signal.removeEventListener('abort', onAbort);
            resolve(value);
        }, (error) => {
            signal.removeEventListener('abort', onAbort);
            reject(error);
        });
    });
}
export class ReaderStateMachine {
    _status = 'idle';
    bundles = createEventBus();
    events = this.bundles.bus;
    _key;
    driverHandle = null;
    openController = null;
    navController = null;
    openTask = null;
    pending = null;
    running = false;
    disposePromise = null;
    _lastLocation = null;
    constructor(key = 'book') {
        this._key = key;
    }
    get status() {
        return this._status;
    }
    currentStatus() {
        return this._status;
    }
    get key() {
        return this._key;
    }
    get lastLocation() {
        return this._lastLocation;
    }
    /** Resolves only after the first displayed location (review B6). */
    open(driver) {
        if (this._status !== 'idle') {
            return Promise.reject(new StateError('INVALID_STATE', `open() invalid in state ${this._status}`));
        }
        this._status = 'opening';
        const controller = new AbortController();
        this.openController = controller;
        this.bundles.emit('rendition:started', undefined);
        const task = (async () => {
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
            }
            catch (error) {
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
            }
            finally {
                if (this.openController === controller)
                    this.openController = null;
            }
        })();
        this.openTask = task.then(() => undefined, () => undefined);
        return task;
    }
    /** Navigation is serialized: newest pending wins, the in-flight navigation is aborted. */
    display(target) {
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
        return new Promise((resolve, reject) => {
            this.pending = { target, resolve, reject };
            void this.pump();
        });
    }
    async pump() {
        if (this.running)
            return;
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
                }
                catch (error) {
                    const st = this.currentStatus();
                    if (controller.signal.aborted) {
                        job.reject(new StateError('ABORTED', 'navigation aborted'));
                    }
                    else if (st === 'disposing' || st === 'disposed') {
                        job.reject(new StateError('DISPOSED', 'navigation aborted by dispose'));
                    }
                    else {
                        job.reject(error);
                    }
                }
                finally {
                    if (this.navController === controller)
                        this.navController = null;
                }
            }
        }
        finally {
            this.running = false;
        }
        if (this.pending && this._status === 'ready') {
            void this.pump();
        }
    }
    currentLocation() {
        if (this._status === 'disposed' || this._status === 'disposing') {
            return Promise.reject(new StateError('DISPOSED', `currentLocation() invalid after ${this._status}`));
        }
        if (!this._lastLocation)
            return Promise.reject(new StateError('NO_LOCATION', 'No location committed yet'));
        return Promise.resolve(this._lastLocation);
    }
    /** Idempotent async dispose: cancels pending work, awaits driver cleanup, emits once. */
    dispose() {
        if (this.disposePromise)
            return this.disposePromise;
        this._status = 'disposing';
        this.openController?.abort();
        this.navController?.abort();
        if (this.pending) {
            const stale = this.pending;
            this.pending = null;
            stale.reject(new StateError('DISPOSED', 'disposed with pending navigation'));
        }
        this.disposePromise = (async () => {
            if (this.openTask)
                await this.openTask;
            const session = this.driverHandle;
            this.driverHandle = null;
            if (session) {
                try {
                    await session.dispose();
                }
                catch {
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
    id;
    revision;
    controller = new AbortController();
    rangeFactory;
    alive = true;
    constructor(id, revision, rangeFactory) {
        this.id = id;
        this.revision = revision;
        this.rangeFactory = rangeFactory;
    }
    get signal() {
        return this.controller.signal;
    }
    isAlive() {
        return this.alive;
    }
    range() {
        if (!this.alive)
            return null;
        const range = this.rangeFactory();
        return range ? range.cloneRange() : null;
    }
    invalidate() {
        if (!this.alive)
            return;
        this.alive = false;
        this.controller.abort();
    }
}
export function createDisposable(fn) {
    let disposed = false;
    return {
        dispose() {
            if (disposed)
                return;
            disposed = true;
            fn();
        }
    };
}
