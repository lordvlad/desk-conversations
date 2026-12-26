import { describe, expect, test } from 'bun:test';
import { createRegistrar, createReloadGuard, type RegistrarDeps, type RegistrationLike, type SwContainerLike } from './register';

class FakeStorage {
  data = new Map<string, string>();
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
  removeItem(k: string) {
    this.data.delete(k);
  }
}

class FakeWorker {
  listeners: (() => void)[] = [];
  constructor(public state: string) {}
  addEventListener(_t: string, l: () => void) {
    this.listeners.push(l);
  }
  set(state: string) {
    this.state = state;
    for (const l of this.listeners) l();
  }
}

class FakeContainer implements SwContainerLike {
  controller: unknown = null;
  private cc: (() => void)[] = [];
  registered: string[] = [];
  unregistered = 0;
  registration: RegistrationLike = { installing: null, waiting: null, active: new FakeWorker('activated') };
  failRegister = false;
  ready: Promise<unknown>;
  private resolveReady!: () => void;
  constructor() {
    this.ready = new Promise((r) => (this.resolveReady = () => r(undefined)));
  }
  addEventListener(_t: string, l: () => void) {
    this.cc.push(l);
  }
  async register(url: string) {
    if (this.failRegister) throw new Error('nope');
    this.registered.push(url);
    return this.registration;
  }
  async getRegistrations() {
    return [{ unregister: async () => (this.unregistered++, true) }];
  }
  activate() {
    this.resolveReady();
  }
  takeControl() {
    this.controller = {};
    for (const l of this.cc) l();
  }
}

function setup(over: Partial<RegistrarDeps> = {}, storage = new FakeStorage()) {
  const container = new FakeContainer();
  const calls = { reloads: 0, flags: [] as object[], notifies: 0 };
  let isolated = false;
  const deps: RegistrarDeps = {
    container,
    secureContext: true,
    disabled: false,
    swUrl: 'https://x.test/app/sw.js',
    isIsolated: () => isolated,
    guard: createReloadGuard(storage),
    reload: () => void calls.reloads++,
    setFlags: (p) => void calls.flags.push(p),
    notify: () => void calls.notifies++,
    ...over,
  };
  const registrar = createRegistrar(deps);
  return { container, calls, registrar, storage, setIsolated: (v: boolean) => (isolated = v) };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('createReloadGuard', () => {
  test('acquires exactly once per tab and can be cleared', () => {
    const s = new FakeStorage();
    const g = createReloadGuard(s);
    expect(g.acquire()).toBe(true);
    expect(g.acquire()).toBe(false);
    expect(s.getItem('dc.coi.reloaded')).toBe('1');
    g.clear();
    expect(g.acquire()).toBe(true);
  });
  test('refuses when the flag cannot be persisted (would loop)', () => {
    expect(createReloadGuard(undefined).acquire()).toBe(false);
    const throwing = { getItem: () => null, setItem: () => { throw new Error('blocked'); }, removeItem: () => {} };
    expect(createReloadGuard(throwing).acquire()).toBe(false);
    const dropping = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
    expect(createReloadGuard(dropping).acquire()).toBe(false);
  });
});

describe('registrar: isolation reload', () => {
  test('first visit: registers sw.js, reloads exactly once after the SW takes control', async () => {
    const t = setup();
    const done = t.registrar.register();
    await flush();
    expect(t.container.registered).toEqual(['https://x.test/app/sw.js']);
    expect(t.calls.reloads).toBe(0);
    t.container.takeControl(); // clients.claim() → controllerchange
    t.container.activate(); // ready resolves as well
    await done;
    expect(t.calls.reloads).toBe(1);
    expect(t.calls.flags).toContainEqual({ reloadPending: true });
  });

  test('never reloads a second time in the same tab, even if isolation did not come', async () => {
    const t = setup({}, new FakeStorage());
    t.storage.setItem('dc.coi.reloaded', '1');
    t.container.controller = {};
    const done = t.registrar.register();
    t.container.activate();
    await done;
    t.container.takeControl();
    expect(t.calls.reloads).toBe(0);
  });

  test('no reload when already isolated, and the stale flag is cleared', async () => {
    const t = setup();
    t.storage.setItem('dc.coi.reloaded', '1');
    t.setIsolated(true);
    const done = t.registrar.register();
    t.container.activate();
    await done;
    expect(t.calls.reloads).toBe(0);
    expect(t.storage.getItem('dc.coi.reloaded')).toBeNull();
  });

  test('active worker that does not control the page yet (hard reload) → one reload', async () => {
    const t = setup();
    const done = t.registrar.register();
    t.container.activate();
    await done;
    expect(t.container.controller).toBeNull();
    expect(t.calls.reloads).toBe(1);
  });

  test('controllerchange and ready together still reload only once', async () => {
    const t = setup();
    const done = t.registrar.register();
    await flush();
    t.container.takeControl();
    t.container.takeControl();
    t.container.activate();
    await done;
    expect(t.calls.reloads).toBe(1);
  });

  test('register() is idempotent', async () => {
    const t = setup();
    const a = t.registrar.register();
    const b = t.registrar.register();
    t.container.activate();
    await Promise.all([a, b]);
    expect(t.container.registered).toHaveLength(1);
  });
});

describe('registrar: failure and opt-out paths', () => {
  test('registration rejection is reported and does not reload', async () => {
    const t = setup();
    t.container.failRegister = true;
    await t.registrar.register();
    expect(t.calls.flags).toContainEqual({ registrationFailed: true });
    expect(t.calls.reloads).toBe(0);
  });

  test('a worker that ends up redundant (failed install) is reported instead of hanging on ready', async () => {
    const t = setup();
    const installing = new FakeWorker('installing');
    t.container.registration = { installing, waiting: null, active: null };
    const done = t.registrar.register();
    await flush();
    installing.set('redundant');
    await flush();
    expect(t.calls.flags).toContainEqual({ registrationFailed: true });
    t.container.activate();
    await done;
  });

  test('no service worker support / insecure context: nothing registered', async () => {
    const none = setup({ container: undefined });
    await none.registrar.register();
    expect(none.calls.reloads).toBe(0);
    const insecure = setup({ secureContext: false });
    await insecure.registrar.register();
    expect(insecure.container.registered).toHaveLength(0);
  });

  test('?nosw: unregisters existing workers and flags the state, registers nothing', async () => {
    const t = setup({ disabled: true });
    await t.registrar.register();
    expect(t.container.registered).toHaveLength(0);
    expect(t.container.unregistered).toBe(1);
    expect(t.calls.flags).toContainEqual({ swDisabled: true });
  });
});

describe('registrar: update notification', () => {
  test('a new worker taking over a controlled page fires onSwUpdated; the first claim does not', async () => {
    const t = setup();
    t.setIsolated(true);
    let updates = 0;
    t.registrar.onSwUpdated(() => void updates++);
    const done = t.registrar.register();
    await flush();
    t.container.takeControl(); // first install claim: no controller before → not an update
    t.container.activate();
    await done;
    expect(updates).toBe(0);
    t.container.takeControl(); // new SW version activates later
    expect(updates).toBe(1);
  });

  test('already controlled at load: the next controllerchange is an update; unsubscribe works', async () => {
    const t = setup();
    t.setIsolated(true);
    t.container.controller = {};
    let updates = 0;
    const off = t.registrar.onSwUpdated(() => void updates++);
    const done = t.registrar.register();
    t.container.activate();
    await done;
    t.container.takeControl();
    expect(updates).toBe(1);
    off();
    t.container.takeControl();
    expect(updates).toBe(1);
  });
});
