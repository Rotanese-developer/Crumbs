// Sync to a private GitHub repository: two "devices" against an in-memory fake of GitHub's API.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GitHubClient, sync, syncPass, checkRepo, parseRepo, dayPath, MANIFEST } from '../../app/js/sync.js';
import { fakeGitHub } from '../helpers/fake-github.mjs';

const T = (min) => new Date(Date.UTC(2026, 11, 18, 12, min)).toISOString();
function mk(id, day, name, extra = {}) {
  return { id, day, time: '12:30', meal: 'lunch', foodId: null, name, emoji: '🍽️', qty: 1, unit: 'serving', note: '', photoId: null, addonOf: null, done: false, createdAt: T(0), updatedAt: T(0), ...extra };
}
function device(fake, { repo = fake.repo, token = fake.token } = {}) {
  const store = new Map();
  let state = {};
  const client = new GitHubClient({ token, owner: fake.owner, repo, fetchImpl: fake.fetch });
  return {
    store, client,
    get state() { return state; },
    add(e) { store.set(e.id, e); },
    edit(id, patch) { store.set(id, { ...store.get(id), ...patch }); },
    async sync() {
      const out = await sync({
        client, state, deviceLabel: 'test',
        entries: async () => [...store.values()],
        apply: async ({ put, del }) => { for (const e of put) store.set(e.id, e); for (const id of del) store.delete(id); },
      });
      state = out.state;
      return out.report;
    },
  };
}
const fileEntries = (fake, day) => JSON.parse(fake.read(dayPath(day)) || '{"entries":[]}').entries;

test('parseRepo takes a name, a URL or a clone address', () => {
  assert.deepEqual(parseRepo('me/crumbs-data'), { owner: 'me', repo: 'crumbs-data' });
  assert.deepEqual(parseRepo('https://github.com/Me/crumbs-data/'), { owner: 'Me', repo: 'crumbs-data' });
  assert.deepEqual(parseRepo('github.com/me/crumbs.data.git'), { owner: 'me', repo: 'crumbs.data' });
  assert.equal(parseRepo('crumbs-data'), null);
  assert.equal(parseRepo('me/has space'), null);
});

test('first sync into an empty repository: readable day files, a README, no photo links', async () => {
  const fake = fakeGitHub();
  const a = device(fake);
  a.add(mk('e1', '2026-12-18', 'Banana', { photoId: 'p1' }));
  a.add(mk('e2', '2026-12-18', 'Salt', { addonOf: 'e1', time: '12:31' }));
  a.add(mk('e3', '2026-12-17', 'Pizza'));
  const r = await a.sync();
  assert.equal(r.created, true);
  assert.equal(r.uploaded, 3);
  assert.deepEqual(fake.paths(), ['README.md', MANIFEST, 'days/2026-12/2026-12-17.json', 'days/2026-12/2026-12-18.json'].sort());
  const day = JSON.parse(fake.read('days/2026-12/2026-12-18.json'));
  assert.equal(day.day, '2026-12-18');
  assert.deepEqual(day.entries.map(e => e.name), ['Banana', 'Salt']);
  assert.equal(day.entries[1].addonOf, 'e1');
  assert.ok(!('photoId' in day.entries[0]), 'photos stay on the device');
  assert.match(fake.read('days/2026-12/2026-12-18.json'), /\n {2}"entries": \[\n/, 'pretty-printed');
  assert.equal(JSON.parse(fake.read(MANIFEST)).format, 'crumbs-data');
  // Nothing new: no extra commit.
  const commits = fake.commitCount();
  const again = await a.sync();
  assert.equal(again.commit, false);
  assert.equal(fake.commitCount(), commits);
  assert.equal(a.store.get('e1').photoId, 'p1', 'local photo link kept');
});

test('a second device gets everything, and edits and deletions travel both ways', async () => {
  const fake = fakeGitHub();
  const a = device(fake), b = device(fake);
  a.add(mk('e1', '2026-12-18', 'Banana'));
  a.add(mk('e2', '2026-12-18', 'Coffee'));
  await a.sync();
  b.add(mk('b1', '2026-12-18', 'Bagel'));
  const rb = await b.sync();
  assert.equal(rb.downloaded, 2);
  assert.deepEqual([...b.store.keys()].sort(), ['b1', 'e1', 'e2']);
  await a.sync();
  assert.deepEqual([...a.store.keys()].sort(), ['b1', 'e1', 'e2']);

  // Edit on A, delete on B.
  a.edit('e1', { qty: 2, updatedAt: T(5) });
  await a.sync();
  b.store.delete('e2');
  await b.sync();
  assert.equal(b.store.get('e1').qty, 2);
  assert.deepEqual(fileEntries(fake, '2026-12-18').map(e => e.id).sort(), ['b1', 'e1']);
  const ra = await a.sync();
  assert.equal(ra.removedHere, 1);
  assert.ok(!a.store.has('e2'), 'deleted on B, so deleted on A');
  assert.equal(a.store.size, 3 - 1);
});

test('both devices add to the same day without syncing in between: nothing is lost', async () => {
  const fake = fakeGitHub();
  const a = device(fake), b = device(fake);
  await a.sync(); await b.sync();
  a.add(mk('a1', '2026-12-18', 'Apple'));
  b.add(mk('b1', '2026-12-18', 'Bread'));
  await a.sync(); await b.sync(); await a.sync();
  assert.deepEqual(fileEntries(fake, '2026-12-18').map(e => e.id).sort(), ['a1', 'b1']);
  assert.deepEqual([...a.store.keys()].sort(), ['a1', 'b1']);
  assert.deepEqual([...b.store.keys()].sort(), ['a1', 'b1']);
});

test('the same entry changed on both devices: the later change wins', async () => {
  const fake = fakeGitHub();
  const a = device(fake), b = device(fake);
  a.add(mk('e1', '2026-12-18', 'Rice'));
  await a.sync(); await b.sync();
  a.edit('e1', { qty: 2, updatedAt: T(10) });
  b.edit('e1', { qty: 3, updatedAt: T(20) });
  await a.sync();
  const rb = await b.sync();
  assert.equal(rb.conflicts, 1);
  assert.equal(b.store.get('e1').qty, 3);
  await a.sync();
  assert.equal(a.store.get('e1').qty, 3);
  assert.equal(fileEntries(fake, '2026-12-18')[0].qty, 3);
});

test('moving an entry to another day moves it between files; an emptied day file is removed', async () => {
  const fake = fakeGitHub();
  const a = device(fake), b = device(fake);
  a.add(mk('e1', '2026-12-18', 'Soup'));
  await a.sync(); await b.sync();
  a.edit('e1', { day: '2026-12-19', updatedAt: T(3) });
  await a.sync();
  assert.equal(fake.read('days/2026-12/2026-12-18.json'), null);
  assert.deepEqual(fileEntries(fake, '2026-12-19').map(e => e.id), ['e1']);
  await b.sync();
  assert.equal(b.store.get('e1').day, '2026-12-19');
  assert.equal(b.store.size, 1);
});

test('a hand edit on github.com is picked up; a damaged file is reported, not overwritten', async () => {
  const fake = fakeGitHub();
  const a = device(fake);
  a.add(mk('e1', '2026-12-18', 'Steak', { qty: 3, unit: 'oz' }));
  await a.sync();
  const path = 'days/2026-12/2026-12-18.json';
  const day = JSON.parse(fake.read(path));
  day.entries[0].qty = 6;
  fake.edit(path, JSON.stringify(day));
  await a.sync();
  assert.equal(a.store.get('e1').qty, 6);
  fake.edit(path, '{ not json');
  await assert.rejects(a.sync(), e => e.kind === 'damaged' && e.message.includes(path));
  assert.equal(fake.read(path), '{ not json');
  assert.equal(a.store.get('e1').qty, 6, 'local data untouched');
});

test('another device pushing at the same moment: the pass runs again and succeeds', async () => {
  const fake = fakeGitHub();
  const a = device(fake);
  await a.sync();
  a.add(mk('e1', '2026-12-18', 'Tea'));
  fake.raceOnce = true;
  await a.sync();
  assert.deepEqual(fileEntries(fake, '2026-12-18').map(e => e.id), ['e1']);
  assert.ok(fake.read('days/2000-01/2000-01-01.json'), 'the other push is kept');
});

test('a new repository starts fresh: nothing is deleted because of the old one', async () => {
  const one = fakeGitHub({ repo: 'one' });
  const a = device(one);
  a.add(mk('e1', '2026-12-18', 'Egg'));
  await a.sync();
  const two = fakeGitHub({ repo: 'two' });
  const client = new GitHubClient({ token: 'test-token', owner: 'me', repo: 'two', fetchImpl: two.fetch });
  const out = await syncPass({ client, state: a.state, entries: async () => [...a.store.values()], apply: async () => { throw new Error('nothing to apply'); } });
  assert.equal(out.report.uploaded, 1);
  assert.deepEqual(JSON.parse(two.read('days/2026-12/2026-12-18.json')).entries.map(e => e.id), ['e1']);
});

test('clear errors: wrong token, missing repository, a repository that is not a Crumbs log; private check', async () => {
  const fake = fakeGitHub();
  await assert.rejects(device(fake, { token: 'nope' }).sync(), e => e.kind === 'auth' && /token/.test(e.message));
  await assert.rejects(device(fake, { repo: 'missing' }).sync(), e => e.kind === 'notfound');
  const a = device(fake);
  await a.sync();
  fake.edit(MANIFEST, JSON.stringify({ format: 'something-else' }));
  await assert.rejects(a.sync(), e => e.kind === 'manifest');
  assert.equal((await checkRepo(a.client)).private, true);
  const pub = fakeGitHub({ isPrivate: false });
  assert.equal((await checkRepo(device(pub).client)).private, false);
});
