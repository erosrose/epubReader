import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createEventBus } from '../dist/state/event-bus.js';
import {
  ReaderStateMachine,
  SelectionHandle,
  StateError,
  createDisposable
} from '../dist/state/state-model.js';

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('read-only event bus hides emit and supports on/once/off/onAny/dispose', () => {
  const { bus, emit } = createEventBus();
  assert.equal(typeof bus.emit, 'undefined');
  assert.equal(bus.size, 0);

  const seen = [];
  const anySeen = [];
  const d1 = bus.on('a', (p) => seen.push(['a', p]));
  const dOnce = bus.once('a', (p) => seen.push(['once', p]));
  const dAny = bus.onAny((type, payload) => anySeen.push([type, payload]));
  assert.equal(bus.size, 3);

  emit('a', 1);
  emit('a', 2);
  emit('b', 3);
  assert.deepEqual(seen, [['a', 1], ['once', 1], ['a', 2]]);
  assert.deepEqual(anySeen, [['a', 1], ['a', 2], ['b', 3]]);
  assert.equal(bus.size, 2); // once auto-removed

  d1.dispose();
  d1.dispose(); // idempotent
  dOnce.dispose(); // already auto-removed, no-op
  dAny.dispose();
  assert.equal(bus.size, 0);
  emit('a', 4);
  assert.equal(seen.length, 3);
  assert.equal(anySeen.length, 3);

  // off removes matching typed handler
  const fn = (p) => seen.push(['off', p]);
  bus.on('c', fn);
  bus.off('c', fn);
  emit('c', 5);
  assert.equal(seen.length, 3);
});

test('createDisposable runs cleanup once', () => {
  let n = 0;
  const d = createDisposable(() => n++);
  d.dispose();
  d.dispose();
  assert.equal(n, 1);
});

function makeFakeDriver(opts = {}) {
  const calls = { open: 0, navigate: 0, dispose: 0, navigated: [], abortedSignals: [] };
  const displayed = opts.displayed ?? deferred();
  let session = null;
  const driver = {
    open(signal) {
      calls.open++;
      if (opts.openDeferred) {
        return opts.openDeferred.promise.then((s) => {
          session = s;
          return s;
        });
      }
      session = {
        displayed: displayed.promise,
        navigate(target, signal) {
          calls.navigate++;
          calls.navigated.push(target);
          signal.addEventListener('abort', () => calls.abortedSignals.push(target));
          if (opts.navigateImpl) return opts.navigateImpl(target, signal);
          return Promise.resolve({ page: target, total: 10 });
        },
        dispose() {
          calls.dispose++;
          return opts.disposeDeferred ? opts.disposeDeferred.promise : Promise.resolve();
        }
      };
      return Promise.resolve(session);
    }
  };
  return { driver, calls, displayed };
}

test('open resolves only after first displayed location; event order is started -> ready -> displayed', async () => {
  const { driver, displayed } = makeFakeDriver();
  const sm = new ReaderStateMachine('book-1');
  const order = [];
  sm.events.on('rendition:started', () => order.push('started'));
  sm.events.on('reader:ready', (p) => order.push(`ready:${p.key}`));
  sm.events.on('rendition:displayed', (loc) => order.push(`displayed:${loc.page}`));

  assert.equal(sm.status, 'idle');
  const openPromise = sm.open(driver);
  assert.equal(sm.status, 'opening');
  let openResolved = false;
  openPromise.then(() => {
    openResolved = true;
  });
  await tick();
  assert.equal(openResolved, false, 'open must wait for first displayed');
  assert.equal(sm.lastLocation, null);
  await assert.rejects(sm.currentLocation(), (e) => e instanceof StateError && e.code === 'NO_LOCATION');
  await assert.rejects(sm.display('x'), (e) => e instanceof StateError && e.code === 'INVALID_STATE');

  displayed.resolve({ page: 1, total: 5 });
  await openPromise;
  assert.equal(sm.status, 'ready');
  assert.deepEqual(sm.lastLocation, { page: 1, total: 5 });
  assert.deepEqual(await sm.currentLocation(), { page: 1, total: 5 });
  assert.deepEqual(order, ['started', 'ready:book-1', 'displayed:1']);
  assert.equal(sm.events.size, 3);
  await sm.dispose();
});

test('open while not idle rejects INVALID_STATE', async () => {
  const { driver, displayed } = makeFakeDriver();
  const sm = new ReaderStateMachine();
  const p = sm.open(driver);
  await assert.rejects(sm.open(driver), (e) => e instanceof StateError && e.code === 'INVALID_STATE');
  displayed.resolve({ page: 0, total: 1 });
  await p;
  await assert.rejects(sm.open(driver), (e) => e instanceof StateError && e.code === 'INVALID_STATE');
  await sm.dispose();
});

test('open failure moves to failed and emits reader:error', async () => {
  const { driver } = makeFakeDriver();
  const sm = new ReaderStateMachine();
  const errors = [];
  sm.events.on('reader:error', (p) => errors.push(p.error));
  const boom = new Error('boom');
  driver.open = () => Promise.reject(boom);
  await assert.rejects(sm.open(driver), boom);
  assert.equal(sm.status, 'failed');
  assert.deepEqual(errors, [boom]);
  await sm.dispose();
});

test('navigation serialization with controllable promises', async () => {
  const navs = new Map();
  const { driver } = makeFakeDriver();
  // replace driver.open after capturing displayed deferred
  const displayed = deferred();
  const navigateImpl = (target, signal) => {
    const d = deferred();
    navs.set(target, { d, signal });
    return new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new StateError('ABORTED', 'aborted')));
      d.promise.then(resolve, reject);
    });
  };
  const customDriver = {
    open() {
      return Promise.resolve({
        displayed: displayed.promise,
        navigate: navigateImpl,
        dispose: () => Promise.resolve()
      });
    }
  };
  void driver;
  const sm = new ReaderStateMachine();
  const events = [];
  sm.events.on('rendition:displayed', (loc) => events.push(loc.page));
  const openP = sm.open(customDriver);
  displayed.resolve({ page: 0, total: 10 });
  await openP;

  const pA = sm.display('a');
  const aRejected = assert.rejects(pA, (e) => e instanceof StateError && e.code === 'ABORTED');
  await tick();
  assert.equal(navs.size, 1, 'only a started');
  const pB = sm.display('b');
  const bRejected = assert.rejects(pB, (e) => e instanceof StateError && e.code === 'ABORTED');
  await tick();
  // a must have been aborted immediately by the newer request; b is now in flight
  assert.equal(navs.get('a').signal.aborted, true);
  await aRejected;
  await tick();
  assert.equal(navs.has('b'), true, 'b started after a was aborted');

  // A third request supersedes b while b is in flight; its promise rejects immediately.
  const pC = sm.display('c');
  await bRejected;
  await tick();
  assert.equal(navs.get('b').signal.aborted, true);
  navs.get('c').d.resolve({ page: 7, total: 10 });
  assert.deepEqual(await pC, { page: 7, total: 10 });
  assert.deepEqual(sm.lastLocation, { page: 7, total: 10 });
  assert.deepEqual(events, [0, 7]);
  await sm.dispose();
});

test('pending navigation superseded before in-flight settles rejects immediately', async () => {
  const navs = new Map();
  const displayed = deferred();
  const customDriver = {
    open() {
      return Promise.resolve({
        displayed: displayed.promise,
        navigate: (target, signal) => {
          const d = deferred();
          navs.set(target, { d, signal });
          return new Promise((resolve, reject) => {
            signal.addEventListener('abort', () => reject(new StateError('ABORTED', 'aborted')));
            d.promise.then(resolve, reject);
          });
        },
        dispose: () => Promise.resolve()
      });
    }
  };
  const sm = new ReaderStateMachine();
  const openP = sm.open(customDriver);
  displayed.resolve({ page: 0, total: 1 });
  await openP;
  // Hold the pump busy with a navigation that ignores abort, so 'b' stays pending.
  let releaseA;
  const aGate = new Promise((r) => {
    releaseA = r;
  });
  const navCalls = [];
  sm.driverHandle.navigate = (target, signal) => {
    navCalls.push(target);
    if (target === 'a') {
      return aGate.then(() => ({ page: 'a', total: 1 }));
    }
    return Promise.resolve({ page: target, total: 1 });
  };
  const pA = sm.display('a');
  const pB = sm.display('b');
  const pC = sm.display('c');
  await assert.rejects(pB, (e) => e instanceof StateError && e.code === 'ABORTED');
  releaseA();
  await assert.rejects(pA, (e) => e instanceof StateError && e.code === 'ABORTED');
  assert.deepEqual(await pC, { page: 'c', total: 1 });
  assert.deepEqual(navCalls, ['a', 'c']);
  await sm.dispose();
});

test('dispose is idempotent: aborts pending open, rejects later calls, emits once', async () => {
  let driverDisposed = 0;
  const displayed = deferred();
  const driver = {
    open: () =>
      Promise.resolve({
        displayed: displayed.promise,
        navigate: () => Promise.resolve({ page: 0, total: 1 }),
        dispose: () => {
          driverDisposed++;
          return Promise.resolve();
        }
      })
  };
  const sm = new ReaderStateMachine();
  let disposedEvents = 0;
  sm.events.on('reader:disposed', () => disposedEvents++);
  const openP = sm.open(driver);
  await tick();
  const d1 = sm.dispose();
  const d2 = sm.dispose();
  assert.equal(d1, d2, 'concurrent dispose returns same promise');
  await assert.rejects(openP, (e) => e instanceof StateError && e.code === 'ABORTED');
  await assert.rejects(sm.display('x'), (e) => e instanceof StateError && e.code === 'DISPOSED');
  await assert.rejects(sm.currentLocation(), (e) => e instanceof StateError && e.code === 'DISPOSED');
  await d1;
  await d2;
  assert.equal(sm.status, 'disposed');
  assert.equal(driverDisposed, 1);
  assert.equal(disposedEvents, 1);
});

test('dispose waits for driver.dispose before resolving and emits once', async () => {
  const disposeGate = deferred();
  const displayed = deferred();
  let driverDisposed = 0;
  const driver = {
    open: () =>
      Promise.resolve({
        displayed: displayed.promise,
        navigate: () => Promise.resolve({ page: 0, total: 1 }),
        dispose: () => {
          driverDisposed++;
          return disposeGate.promise;
        }
      })
  };
  const sm = new ReaderStateMachine();
  let disposedEvents = 0;
  sm.events.on('reader:disposed', () => disposedEvents++);
  const openP = sm.open(driver);
  displayed.resolve({ page: 1, total: 2 });
  await openP;

  const p1 = sm.dispose();
  const p2 = sm.dispose();
  let done = false;
  p1.then(() => {
    done = true;
  });
  await tick();
  assert.equal(sm.status, 'disposing');
  assert.equal(done, false);
  assert.equal(disposedEvents, 0);
  disposeGate.resolve();
  await p1;
  await p2;
  assert.equal(done, true);
  assert.equal(sm.status, 'disposed');
  assert.equal(driverDisposed, 1);
  assert.equal(disposedEvents, 1);
  await sm.dispose();
  assert.equal(driverDisposed, 1);
  assert.equal(disposedEvents, 1);
});

test('dispose during navigation aborts it with DISPOSED/ABORTED and rejects pending', async () => {
  const displayed = deferred();
  let navSignal = null;
  const driver = {
    open: () =>
      Promise.resolve({
        displayed: displayed.promise,
        navigate: (_target, signal) => {
          navSignal = signal;
          return new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('aborted')));
          });
        },
        dispose: () => Promise.resolve()
      })
  };
  const sm = new ReaderStateMachine();
  const openP = sm.open(driver);
  displayed.resolve({ page: 0, total: 1 });
  await openP;
  const pNav = sm.display('a');
  await tick();
  assert.equal(navSignal.aborted, false);
  const dp = sm.dispose();
  await assert.rejects(pNav, (e) => e instanceof StateError && ['ABORTED', 'DISPOSED'].includes(e.code));
  await dp;
  assert.equal(navSignal.aborted, true);
  assert.equal(sm.status, 'disposed');
});

test('SelectionHandle: clone range, abort signal on invalidate, null afterwards', () => {
  let factoryCalls = 0;
  let invalidated = 0;
  let abortEvents = 0;
  // Minimal fake Range-like object with cloneRange()
  const makeRange = () => {
    factoryCalls++;
    const r = { tag: factoryCalls, cloneRange: () => ({ tag: factoryCalls, cloned: true }) };
    return r;
  };
  const handle = new SelectionHandle('sel-1', 3, makeRange);
  assert.equal(handle.id, 'sel-1');
  assert.equal(handle.revision, 3);
  assert.equal(handle.isAlive(), true);
  assert.equal(handle.signal.aborted, false);
  handle.signal.addEventListener('abort', () => abortEvents++);

  const r1 = handle.range();
  assert.deepEqual(r1, { tag: 1, cloned: true });
  assert.equal(r1.cloned, true, 'range() returns a clone');
  assert.equal(handle.range().tag, 2);

  handle.invalidate();
  assert.equal(handle.isAlive(), false);
  assert.equal(handle.signal.aborted, true);
  assert.equal(handle.range(), null);
  handle.invalidate();
  assert.equal(abortEvents, 1);
  void invalidated;
});

test('SelectionHandle returns null when underlying range is gone', () => {
  const handle = new SelectionHandle('sel-2', 1, () => null);
  assert.equal(handle.isAlive(), true);
  assert.equal(handle.range(), null);
});
