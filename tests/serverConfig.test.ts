import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isGitHubPagesStaticHostWithoutServer } from '../src/lib/serverConfig';

test('detects GitHub Pages when no Vela server URL is configured', () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const fakeWindow = {
    location: { hostname: 'super-teachy.github.io' },
  } as unknown as Window;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: fakeWindow });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: () => null },
  });

  try {
    assert.equal(isGitHubPagesStaticHostWithoutServer(), true);
    fakeWindow.location.hostname = 'localhost';
    assert.equal(isGitHubPagesStaticHostWithoutServer(), false);
    fakeWindow.location.hostname = 'super-teachy.github.io';
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: { getItem: () => 'https://vela.example' },
    });
    assert.equal(isGitHubPagesStaticHostWithoutServer(), false);
  } finally {
    if (originalWindow) {
      Object.defineProperty(globalThis, 'window', originalWindow);
    } else {
      Reflect.deleteProperty(globalThis, 'window');
    }
    if (originalStorage) {
      Object.defineProperty(globalThis, 'localStorage', originalStorage);
    } else {
      Reflect.deleteProperty(globalThis, 'localStorage');
    }
  }
});
