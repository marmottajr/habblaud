import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UiContext } from './context';

const pushMock = vi.hoisted(() => ({
  load: vi.fn(),
  state: vi.fn(),
  diagnose: vi.fn(),
  register: vi.fn(),
  enable: vi.fn(),
  disable: vi.fn(),
  test: vi.fn(),
  refreshState: vi.fn(),
  types: [] as Array<{ id: string; label: string; enabled: boolean }>,
}));

vi.mock('../push', () => ({
  PushClient: class {
    load = pushMock.load;
    state = pushMock.state;
    diagnose = pushMock.diagnose;
    register = pushMock.register;
    enable = pushMock.enable;
    disable = pushMock.disable;
    test = pushMock.test;
    refreshState = pushMock.refreshState;
    types = pushMock.types;
    lastStatusCode = 200;
  },
}));

import { PushSettingsGroup } from './settings-push';

class FakeEl {
  readonly tagName: string;
  className = '';
  textContent: string | null = '';
  hidden = false;
  disabled = false;
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, Array<(ev: Event) => void>>();
  readonly children: Array<FakeEl | string> = [];

  constructor(tag: string) { this.tagName = tag.toUpperCase(); }
  setAttribute(name: string, value: string): void { this.attrs.set(name, value); }
  getAttribute(name: string): string | null { return this.attrs.get(name) ?? null; }
  hasAttribute(name: string): boolean { return this.attrs.has(name); }
  removeAttribute(name: string): void { this.attrs.delete(name); }
  addEventListener(type: string, fn: (ev: Event) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  append(...nodes: Array<FakeEl | string>): void { this.children.push(...nodes); }
  click(): void {
    if (this.disabled) return;
    this.dispatch('click', {});
  }
  dispatch(type: string, init: Record<string, unknown>): { defaultPrevented: boolean } {
    const event = {
      ...init,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
    };
    for (const fn of this.listeners.get(type) ?? []) fn(event as unknown as Event);
    return event;
  }
}

function findButton(root: FakeEl, text: string): FakeEl | undefined {
  if (root.tagName === 'BUTTON' && (text ? root.textContent === text : root.getAttribute('role') === 'switch')) return root;
  for (const child of root.children) if (child instanceof FakeEl) {
    const found = findButton(child, text);
    if (found) return found;
  }
  return undefined;
}

function installDom(): () => void {
  const previous = globalThis.document;
  globalThis.document = { createElement: (tag: string) => new FakeEl(tag) } as unknown as Document;
  return () => { globalThis.document = previous; };
}

function diagnosis() {
  return { serviceWorker: true, pushManager: true, notification: true, secureContext: true, displayMode: 'browser', statusCode: 200, hasKey: true, subscribed: false, permission: 'default' };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe('configurações de push', () => {
  let restore: (() => void) | undefined;
  afterEach(() => {
    restore?.();
    restore = undefined;
    vi.clearAllMocks();
    pushMock.types = [];
  });

  it('ignora Enter repetido no interruptor', () => {
    restore = installDom();
    const group = new PushSettingsGroup({ announce() {} } as unknown as UiContext);
    const button = findButton(group.el as unknown as FakeEl, '')!;
    const event = button.dispatch('keydown', { key: 'Enter', repeat: true });
    expect(event.defaultPrevented).toBe(true);
  });

  it('um clique duplo mantém uma única operação até o diagnóstico terminar', async () => {
    restore = installDom();
    const diagnosisDone = deferred<ReturnType<typeof diagnosis>>();
    pushMock.load.mockResolvedValue({ publicKey: 'key' });
    pushMock.register.mockResolvedValue(true);
    pushMock.state.mockResolvedValue('off');
    pushMock.diagnose.mockResolvedValueOnce(diagnosis()).mockReturnValueOnce(diagnosisDone.promise);
    pushMock.enable.mockResolvedValue('off');
    const group = new PushSettingsGroup({ announce() {} } as unknown as UiContext);
    await group.load();

    const button = findButton(group.el as unknown as FakeEl, '')!;
    button.click();
    button.click();
    await Promise.resolve();
    expect(pushMock.enable).toHaveBeenCalledTimes(1);
    expect(button.getAttribute('aria-disabled')).toBe('true');

    diagnosisDone.resolve(diagnosis());
    await vi.waitFor(() => expect(button.getAttribute('aria-disabled')).toBe('false'));
    button.click();
    await Promise.resolve();
    expect(pushMock.enable).toHaveBeenCalledTimes(2);
  });

  it('o botão Enviar teste bloqueia um segundo clique enquanto envia', async () => {
    restore = installDom();
    const testDone = deferred<boolean>();
    pushMock.load.mockResolvedValue({ publicKey: 'key' });
    pushMock.register.mockResolvedValue(true);
    pushMock.state.mockResolvedValue('on');
    pushMock.diagnose.mockResolvedValue(diagnosis());
    pushMock.test.mockReturnValue(testDone.promise);
    const group = new PushSettingsGroup({ announce() {} } as unknown as UiContext);
    await group.load();

    const button = findButton(group.el as unknown as FakeEl, 'Enviar teste')!;
    button.click();
    button.click();
    expect(pushMock.test).toHaveBeenCalledTimes(1);
    expect(button.disabled).toBe(true);

    testDone.resolve(true);
    await vi.waitFor(() => expect(button.disabled).toBe(false));
  });
});
