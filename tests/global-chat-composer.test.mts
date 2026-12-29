import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test, type TestContext } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'esbuild';
import { Window, type HTMLElement as TestElement, type HTMLButtonElement as TestButton } from 'happy-dom';
import type { GlobalChat } from '../src/components/GlobalChat.ts';

// Drive the actual form and subscription listener, controlling only Clerk and Convex.
const source = readFileSync(new URL('../src/components/GlobalChat.ts', import.meta.url), 'utf8');
const { code } = transformSync(source, { loader: 'ts', format: 'cjs', target: 'es2022' });

async function openChat(t: TestContext) {
  const window = new Window();
  const { document } = window;
  let userId: string | null = 'alice';
  const getAuthState = () => ({ user: userId ? { id: userId, name: userId } : null, isPending: false });
  let notify: (state: ReturnType<typeof getAuthState>) => void;
  const sends: PromiseWithResolvers<void>[] = [];
  const client = {
    onUpdate: () => () => {},
    mutation: async (method: string) => {
      if (method !== 'send') return;
      const pending = Promise.withResolvers<void>();
      sends.push(pending);
      await pending.promise;
    },
  };
  const services: Record<string, unknown> = {
    '@/services/clerk': {},
    '@/services/auth-state': {
      getAuthState,
      subscribeAuthState(callback: typeof notify) {
        notify = callback;
        notify(getAuthState());
        return () => {};
      },
    },
    '@/services/convex-client': {
      getConvexApi: async () => ({ chatMessages: { send: 'send' } }),
      getConvexClient: async () => client,
      waitForConvexAuthForUser: async (id: string) => id === userId,
    },
  };
  const module = { exports: {} as { GlobalChat: typeof GlobalChat } };
  runInNewContext(code, {
    module, window, document, AbortController: window.AbortController,
    require: (name: string) => services[name],
  });
  const chat = new module.exports.GlobalChat(() => {});
  const root = chat.element as unknown as TestElement;
  document.body.append(root);
  t.after(() => { chat.destroy(); window.close(); });
  const input = root.querySelector('textarea')!;
  const button = root.querySelector('button[type="submit"]') as TestButton;
  const count = root.querySelector('form span')!;
  function type(draft: string) {
    input.value = draft;
    input.dispatchEvent(new window.Event('input'));
  }
  async function changeUser(id: string | null) {
    userId = id;
    notify(getAuthState());
    await settle();
  }
  chat.setActive(true);
  await settle();
  assert.equal(button.disabled, false);
  return { chat, input, button, count, sends, type, changeUser };
}

test('chat preserves drafts across reconnects, but clears them on sign-out and account switches', async t => {
  const { chat, type, input, count, changeUser } = await openChat(t);
  type('private');
  await changeUser('alice');
  chat.setActive(false);
  chat.setActive(true);
  await settle();
  assert.equal(input.value, 'private');
  assert.equal(count.textContent, '7/500');
  await changeUser('bob');
  assert.equal(input.value, '');
  assert.equal(count.textContent, '0/500');
  type('second draft');
  chat.setActive(false);
  await changeUser(null);
  assert.equal(input.value, '');
  assert.equal(count.textContent, '0/500');
});

test('a delayed send leaves edits made in the meantime intact and clears an unedited draft', async t => {
  const { type, input, button, sends, count } = await openChat(t);
  type('first');
  button.click();
  await settle();
  assert.equal(button.disabled, true);
  type('next');
  sends[0]!.resolve();
  await settle();
  assert.equal(input.value, 'next');
  assert.equal(count.textContent, '4/500');
  button.click();
  await settle();
  sends[1]!.resolve();
  await settle();
  assert.equal(input.value, '');
  assert.equal(count.textContent, '0/500');
  assert.equal(button.disabled, false);
});

test('switching rooms releases the send lock and a late response cannot disable the new room', async t => {
  const { chat, type, button, input, sends } = await openChat(t);
  type('global draft');
  button.click();
  await settle();
  chat.element.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]!.click();
  await settle();
  assert.equal(input.value, '');
  type('new room');
  button.click();
  await settle();
  assert.equal(sends.length, 2);
  sends[1]!.resolve();
  await settle();
  type('keep this');
  sends[0]!.resolve();
  await settle();
  assert.equal(button.disabled, false);
  assert.equal(input.value, 'keep this');
});

test('switching users during the auth check cancels the previous submit before mutation', async t => {
  const { type, button, sends, changeUser, input } = await openChat(t);
  type('alice draft');
  button.click();
  await changeUser('bob');
  assert.equal(sends.length, 0);
  assert.equal(button.disabled, false);
  assert.equal(input.value, '');
});

test('a late failure cannot show an error or unlock a pending send for a new user', async t => {
  const { chat, type, button, sends, changeUser, input } = await openChat(t);
  type('first account');
  button.click();
  await settle();
  await changeUser('bob');
  type('second account');
  button.click();
  await settle();
  sends[0]!.reject(new Error('old failure'));
  await settle();
  assert.equal(button.disabled, true);
  assert.equal(input.value, 'second account');
  assert.equal(chat.element.querySelector('[role="status"]')!.textContent, 'Loading messages…');
  sends[1]!.resolve();
  await settle();
  assert.equal(button.disabled, false);
});
