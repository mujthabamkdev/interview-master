import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VaultStore, parseVaultKey } from '../server/store.js';

test('vault encrypts records at rest and persists them across reopen', () => {
  const dir = mkdtempSync(join(tmpdir(), 'interview-vault-'));
  const path = join(dir, 'vault.sqlite');
  const key = Buffer.alloc(32, 7);
  const sensitive = 'private-resume-distinctive-marker';
  try {
    const store = new VaultStore(path, key);
    store.put('owner', 'profile', 'main', { resume: sensitive });
    assert.deepEqual(store.get('owner', 'profile', 'main'), { resume: sensitive });
    assert.equal(store.get('other', 'profile', 'main'), undefined);
    store.close();
    assert.equal(readFileSync(path).includes(Buffer.from(sensitive)), false);
    const reopened = new VaultStore(path, key);
    assert.deepEqual(reopened.get('owner', 'profile', 'main'), { resume: sensitive });
    reopened.close();
    const wrong = new VaultStore(path, Buffer.alloc(32, 8));
    assert.throws(() => wrong.get('owner', 'profile', 'main'));
    wrong.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('vault transactions roll back, isolate owners, and delete only user records', () => {
  const store = new VaultStore(':memory:', Buffer.alloc(32, 2));
  try {
    store.put('a', 'tasks', 'a', { title: 'A' });
    store.put('b', 'tasks', 'a', { title: 'B' });
    assert.throws(() => store.transaction(() => { store.put('a', 'tasks', 'b', { title: 'rollback' }); throw new Error('stop'); }));
    assert.deepEqual(store.list('a', 'tasks'), [{ title: 'A' }]);
    store.deleteOwner('a');
    assert.deepEqual(store.list('a', 'tasks'), []);
    assert.deepEqual(store.list('b', 'tasks'), [{ title: 'B' }]);
  } finally { store.close(); }
});

test('vault keys require 32 bytes', () => {
  assert.equal(parseVaultKey('ab'.repeat(32)).length, 32);
  assert.equal(parseVaultKey(Buffer.alloc(32).toString('base64')).length, 32);
  assert.throws(() => parseVaultKey('not-a-real-vault-key'));
});
