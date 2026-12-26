import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from '../lib/temp.mjs';

process.env.WEAVE_KEYSTORE = join(tempDir('weave-ks-'), 'keystore.json');
const { Weave } = await import('../../src/engine.js');
const { createWorkspaceHub } = await import('../../src/server.js');
const { client } = await import('../lib/fixtures.mjs');

function build() {
  const keystorePath = join(tempDir('weave-ks-'), 'keystore.json');
  const w = new Weave({ keystorePath });
  const kara = w.createAccount({ name: 'kara', role: 'architect' });
  const tomas = w.createAccount({ name: 'tomas', role: 'editor' });
  const id = (made) => `account:${made.account.id}`;
  return { w, keystorePath, kara, tomas, as: (made) => { w.actor = made ? id(made) : 'nobody'; }, id };
}

const raw = (path) => JSON.parse(readFileSync(path, 'utf8')).keys;
const legacy = (path, name, patch) => {
  const data = JSON.parse(readFileSync(path, 'utf8'));
  Object.assign(data.keys[name], patch);
  writeFileSync(path, JSON.stringify(data));
};

test('setting a key records the caller\'s account id as owner, and grants store account ids', () => {
  const { w, keystorePath, kara, tomas, as, id } = build();
  as(kara);
  w.setKey('stripe', 'sk_test_hush');
  w.grantKey('stripe', 'tomas');
  const entry = raw(keystorePath).stripe;
  assert.equal(entry.owner, id(kara));
  assert.deepEqual(entry.shared, [id(tomas)]);
  assert.equal(w.listKeys().find((k) => k.name === 'stripe').owner, 'kara', 'the list still names the owner');
});

test('a free-text actor that spells an account name opens nothing', () => {
  const { w, kara, as } = build();
  as(kara);
  w.setKey('stripe', 'sk_test_hush');
  w.actor = 'kara';
  assert.throws(() => w.revealKey('stripe'), (e) => e.code === 'forbidden');
  assert.throws(() => w.grantKey('stripe', 'tomas'), (e) => e.code === 'forbidden');
  assert.throws(() => w.revokeKey('stripe', 'tomas'), (e) => e.code === 'forbidden');
  assert.equal(w.ownsKey('stripe'), false);
});

test('a legacy free-text owner or grant no longer matches the account of that name', () => {
  const { w, keystorePath, kara, tomas, as } = build();
  as(kara);
  w.setKey('legacy', 'old-secret');
  legacy(keystorePath, 'legacy', { owner: 'kara', shared: ['tomas'] });
  as(tomas);
  assert.throws(() => w.revealKey('legacy'), (e) => e.code === 'forbidden', 'a grant by name is not a grant to the account');
  as(kara);
  assert.throws(() => w.revealKey('legacy'), (e) => e.code === 'forbidden', 'the account named kara is not the text kara');
  assert.equal(w.ownsKey('legacy'), false);
  assert.throws(() => w.grantKey('legacy', 'tomas'), (e) => e.code === 'forbidden');
  w.localKeyAccess = true;
  w.actor = 'local';
  w.grantKey('legacy', 'tomas');
  as(tomas);
  assert.equal(w.revealKey('legacy'), 'old-secret', 'a local operator re-grants it by account');
});

test('an ownerless key requires explicit local recovery and granting claims nothing', () => {
  const { w, keystorePath, kara, tomas, as, id } = build();
  w.actor = 'web';
  w.setKey('orphan', 'nobody-owns-me');
  assert.equal(raw(keystorePath).orphan.owner, null, 'a caller with no account records no owner');
  as(tomas);
  assert.throws(() => w.grantKey('orphan', 'tomas'), (e) => e.code === 'forbidden', 'an editor cannot grant an ownerless key to itself');
  assert.throws(() => w.revokeKey('orphan', 'kara'), (e) => e.code === 'forbidden');
  assert.equal(raw(keystorePath).orphan.owner, null, 'a refused grant claims nothing');
  as(kara);
  assert.throws(() => w.grantKey('orphan', 'tomas'), (e) => e.code === 'forbidden');
  assert.throws(() => w.revokeKey('orphan', 'tomas'), (e) => e.code === 'forbidden');
  w.localKeyAccess = true;
  w.actor = 'local';
  w.grantKey('orphan', 'tomas');
  assert.equal(raw(keystorePath).orphan.owner, null, 'a local recovery grant does not claim ownership');
  assert.deepEqual(raw(keystorePath).orphan.shared, [id(tomas)]);
  as(tomas);
  assert.equal(w.revealKey('orphan'), 'nobody-owns-me');
});

test('a grant to a name with no account is refused', () => {
  const { w, kara, as } = build();
  as(kara);
  w.setKey('stripe', 'sk_test_hush');
  assert.throws(() => w.grantKey('stripe', 'mallory'), (e) => e.code === 'invalid');
});

test('an account-less workspace keeps its keystore open to the local operator', () => {
  const keystorePath = join(tempDir('weave-ks-'), 'keystore.json');
  const w = new Weave({ keystorePath, actor: 'local' });
  w.setKey('stripe', 'sk_test_hush');
  w.actor = 'web';
  assert.equal(w.revealKey('stripe'), 'sk_test_hush');
});

test('over HTTP, a root editor whose name matches a legacy owner cannot rotate or delete that key', async () => {
  process.env.WEAVE_KEYSTORE = join(tempDir('weave-ks-'), 'keystore.json');
  const root = new Weave();
  root.updateWorkspace({ name: 'root' });
  const writer = root.createAccount({ name: 'root-writer', role: 'editor' });
  root.actor = `account:${writer.account.id}`;
  root.setKey('w', 'legacy-secret');
  legacy(process.env.WEAVE_KEYSTORE, 'w', { owner: 'root-writer' });
  const call = client(createWorkspaceHub(root));
  assert.equal((await call('POST', '/api/keys', { token: writer.token, body: { name: 'w', value: 'rotated' } })).status, 403);
  assert.equal((await call('DELETE', '/api/keys/w', { token: writer.token })).status, 403);
  assert.equal((await call('POST', '/api/keys/w/reveal', { token: writer.token })).status, 403);
  assert.equal(root.resolveKey('w'), 'legacy-secret');
});
