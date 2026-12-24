import test from 'node:test';
import assert from 'node:assert/strict';
import { Weave } from '../src/engine.js';

function seed() {
  const w = new Weave();
  w.createSpace({ name: 'Sales', icon: 'lucide:briefcase' });
  w.createSpace({ name: 'Ops' });
  const deals = w.createTable({ space: 'Sales', name: 'Deals' });
  const leads = w.createTable({ space: 'Sales', name: 'Leads' });
  const jobs = w.createTable({ space: 'Ops', name: 'Jobs' });
  return { w, deals, leads, jobs };
}
const names = (list) => list.map((t) => t.name);

test('favorites start empty, keep the order given and drop repeats', () => {
  const { w, deals, leads, jobs } = seed();
  assert.deepEqual(w.favorites(), []);
  const set = w.setFavorites([jobs.id, 'Sales/Deals', jobs.id, leads.id]);
  assert.deepEqual(names(set), ['Jobs', 'Deals', 'Leads']);
  assert.deepEqual(w.favorites(), set, 'a read answers what the write answered');
  assert.deepEqual(Object.keys(set[0]).sort(), ['icon', 'id', 'name', 'space', 'spaceId']);
  assert.deepEqual([set[1].id, set[1].space], [deals.id, 'Sales']);
  assert.deepEqual(names(w.setFavorites([leads.id])), ['Leads'], 'a write replaces the list');
  assert.deepEqual(w.setFavorites([]), []);
});

test('each person keeps their own favorites, and open access keeps one list', () => {
  const { w, deals, leads } = seed();
  const ann = w.createAccount({ name: 'ann', role: 'observer' }).account;
  const bo = w.createAccount({ name: 'bo', role: 'editor' }).account;
  w.setFavorites([deals.id], ann.id);
  w.setFavorites([leads.id, deals.id], bo.id);
  w.setFavorites([leads.id]);
  assert.deepEqual(names(w.favorites(ann.id)), ['Deals']);
  assert.deepEqual(names(w.favorites(bo.id)), ['Leads', 'Deals']);
  assert.deepEqual(names(w.favorites()), ['Leads']);
  assert.deepEqual(names(w.asAccount(ann, () => w.favorites())), ['Deals'], 'inside a request the list is the caller\'s');
  w.asAccount(ann, () => w.setFavorites([leads.id]));
  assert.deepEqual(names(w.favorites(ann.id)), ['Leads'], 'an observer sets their own list');
  assert.deepEqual(names(w.favorites(bo.id)), ['Leads', 'Deals'], 'and nobody else\'s');
});

test('a favorite must be a table of the workspace, and the list has a ceiling', () => {
  const { w, deals } = seed();
  assert.throws(() => w.setFavorites(['nope']), /Table 'nope' not found/);
  assert.throws(() => w.setFavorites('Deals'), /tables must be a list/);
  const users = w.listTables().find((t) => t.system === 'users');
  assert.throws(() => w.setFavorites([users.id]), /system table/);
  for (let i = 0; i < 101; i++) w.createTable({ space: 'Ops', name: `T${i}` });
  const many = w.listTables().filter((t) => /^T\d+$/.test(t.name)).map((t) => t.id);
  assert.throws(() => w.setFavorites(many), /at most 100/);
  assert.deepEqual(names(w.setFavorites([deals.id])), ['Deals']);
});

test('a trashed table or space leaves the list and comes back with a restore', () => {
  const { w, deals, jobs } = seed();
  w.setFavorites([deals.id, jobs.id]);
  w.deleteTable(deals.id);
  assert.deepEqual(names(w.favorites()), ['Jobs']);
  w.restoreTable(deals.id);
  assert.deepEqual(names(w.favorites()), ['Deals', 'Jobs'], 'at its old place');
  w.deleteSpace('Ops');
  assert.deepEqual(names(w.favorites()), ['Deals']);
  w.restoreSpace(jobs.spaceId);
  assert.deepEqual(names(w.favorites()), ['Deals', 'Jobs']);
});

test('a table the person can no longer see is not listed, and a removed account takes its list along', () => {
  const { w, deals, jobs } = seed();
  w.createAccount({ name: 'root', role: 'architect' });
  const ann = w.createAccount({ name: 'ann', role: 'editor' }).account;
  w.asAccount(ann, () => w.setFavorites([deals.id, jobs.id]));
  w.updateSpace('Sales', { access: 'private' });
  assert.deepEqual(names(w.asAccount(ann, () => w.favorites())), ['Jobs']);
  w.updateSpace('Sales', { access: 'open' });
  assert.deepEqual(names(w.asAccount(ann, () => w.favorites())), ['Deals', 'Jobs']);
  w.deleteAccount('ann');
  assert.equal(Object.hasOwn(w.state.meta.favorites ?? {}, ann.id), false);
});

test('a write keeps the favorites the person cannot see right now, each after its old neighbour', () => {
  const { w, deals, leads, jobs } = seed();
  w.setFavorites([deals.id, leads.id, jobs.id]);
  w.deleteTable(leads.id);
  assert.deepEqual(names(w.setFavorites([jobs.id, deals.id])), ['Jobs', 'Deals'], 'the visible ones take the new order');
  w.restoreTable(leads.id);
  assert.deepEqual(names(w.favorites()), ['Jobs', 'Deals', 'Leads'], 'the trashed one comes back after the row it followed');
  w.deleteTable(deals.id);
  w.setFavorites([]);
  w.restoreTable(deals.id);
  assert.deepEqual(names(w.favorites()), ['Deals'], 'clearing the list clears only what was shown');
  w.deleteTable(deals.id, { hard: true });
  assert.deepEqual(names(w.setFavorites([jobs.id])), ['Jobs']);
  assert.deepEqual(w.state.meta.favorites['*'], [jobs.id], 'a purged table leaves the stored list at the next write');
});

test('a favorite is a personal setting: it leaves the schema version alone', () => {
  const { w, deals } = seed();
  const before = w.schemaVersion();
  w.setFavorites([deals.id]);
  assert.equal(w.schemaVersion(), before, 'no other browser reloads its schema for a star');
});
