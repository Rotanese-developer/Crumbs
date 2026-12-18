// Crumbs: sync your food log to a PRIVATE GitHub repository you own, as plain, readable JSON.
//
// Layout in that repository:
//   crumbs-data.json                     what this repository is (format and version)
//   README.md                            how the files are laid out (written once)
//   days/YYYY-MM/YYYY-MM-DD.json         { "day": "...", "entries": [ ... ] }  one file per day
//
// Photos, settings, saved meals and your usual portions stay on the device.
//
// Each device remembers, per entry, the version it last saw in the repository (a hash). With that,
// a sync can tell "I changed it" from "the other device changed it", and "deleted here" from
// "new there", without keeping deleted entries around. Each sync is ONE commit (Git Data API).
// Moving the branch is refused if another device pushed in between; then the whole pass runs again.
// No UI and no storage imports here, so it can be tested against a fake GitHub.

import { cleanEntry } from './logic.js';

export const API = 'https://api.github.com';
export const MANIFEST = 'crumbs-data.json';
export const README = 'README.md';
const DAY_FILE = /^days\/\d{4}-\d{2}\/(\d{4}-\d{2}-\d{2})\.json$/;

export function dayPath(day) { return `days/${day.slice(0, 7)}/${day}.json`; }

export class SyncError extends Error {
  constructor(message, { kind = 'error', status = 0 } = {}) { super(message); this.name = 'SyncError'; this.kind = kind; this.status = status; }
}

// ---------------------------------------------------------------- small helpers

const enc = new TextEncoder();
const dec = new TextDecoder();
function textToBase64(text) {
  const bytes = enc.encode(text);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function base64ToText(b64) {
  const bin = atob(String(b64 || '').replace(/\s+/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return dec.decode(bytes);
}

/** FNV-1a, 32 bits, as hex: enough to notice that an entry changed. */
function fnv(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}

/** The form of an entry that goes to GitHub: cleaned, without the device-only photo link. */
export function syncForm(e) {
  const c = cleanEntry(e);
  if (!c) return null;
  const { photoId, ...rest } = c;
  return rest;
}
export function entryHash(form) { const s = JSON.stringify(form); return fnv(s) + s.length.toString(36); }

/** "owner/name", "https://github.com/owner/name" or "github.com/owner/name.git" → { owner, repo } */
export function parseRepo(text) {
  const s = String(text || '').trim().replace(/^https?:\/\//i, '').replace(/^github\.com\//i, '').replace(/\.git$/i, '').replace(/\/+$/, '');
  const m = /^([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100})$/.exec(s);
  return m ? { owner: m[1], repo: m[2] } : null;
}

function dayFileText(day, forms) {
  const entries = [...forms].sort((a, b) => (a.time + a.createdAt + a.id < b.time + b.createdAt + b.id ? -1 : 1));
  return JSON.stringify({ day, entries }, null, 2) + '\n';
}

const README_TEXT = `# Crumbs food log

This private repository is written by the Crumbs app (https://rotanese-developer.github.io/Crumbs/).
Keep it private: it holds what you ate.

- \`days/YYYY-MM/YYYY-MM-DD.json\`: everything logged on that day, as \`{ "day", "entries": [...] }\`.
  Each entry has: \`id\`, \`day\`, \`time\` (HH:MM), \`meal\` (breakfast, lunch, dinner, snacks), \`foodId\`,
  \`name\`, \`emoji\`, \`qty\`, \`unit\`, \`note\`, \`addonOf\` (the entry it went on, for salt, sauce and so on),
  \`done\` (entered in MyFitnessPal), \`createdAt\`, \`updatedAt\`.
- \`crumbs-data.json\`: the format version.

Photos, settings, saved meals and usual portions stay on the phone. Editing these files by hand works:
the app picks up the change at its next sync.
`;

// ---------------------------------------------------------------- minimal GitHub client

export class GitHubClient {
  constructor({ token, owner, repo, branch = 'main', fetchImpl } = {}) {
    this.token = String(token || '').trim();
    this.owner = String(owner || '').trim();
    this.repo = String(repo || '').trim();
    this.branch = String(branch || 'main').trim() || 'main';
    this.f = fetchImpl || globalThis.fetch.bind(globalThis);
  }

  get fullName() { return `${this.owner}/${this.repo}`; }
  get base() { return `/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}`; }

  async req(method, path, body) {
    let res;
    try {
      res = await this.f(API + path, {
        method,
        headers: { authorization: `Bearer ${this.token}`, accept: 'application/vnd.github+json', ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        cache: 'no-store',
      });
    } catch {
      throw new SyncError("Couldn't reach GitHub. Check your internet connection.", { kind: 'network' });
    }
    if (!res.ok) {
      let msg = '';
      try { msg = (await res.json()).message || ''; } catch { /* no details */ }
      const s = res.status;
      if (s === 401) throw new SyncError('GitHub rejected the access token (it may have expired). Make a new one and connect again in More → Sync.', { kind: 'auth', status: s });
      if (s === 403 && /rate limit/i.test(msg)) throw new SyncError('GitHub rate limit reached. Sync works again within an hour.', { kind: 'rate', status: s });
      if (s === 403) throw new SyncError('The token may not change this repository. Give it “Contents: Read and write” for this repository.', { kind: 'auth', status: s });
      if (s === 404) throw new SyncError('Repository not found. Check its name, and that the token has access to it.', { kind: 'notfound', status: s });
      if (s === 409 && /empty/i.test(msg)) throw new SyncError('Repository is empty.', { kind: 'empty', status: s });
      if (s === 422 && /fast.forward/i.test(msg)) throw new SyncError('Another device synced at the same moment.', { kind: 'race', status: s });
      throw new SyncError(`GitHub error ${s}${msg ? ': ' + msg : ''}`, { kind: 'http', status: s });
    }
    return res.status === 204 ? null : res.json();
  }

  repoInfo() { return this.req('GET', this.base); }
  async head() {
    try { return (await this.req('GET', `${this.base}/git/ref/heads/${encodeURIComponent(this.branch)}`)).object.sha; }
    catch (e) { if (e.kind === 'empty' || e.kind === 'notfound' || e.status === 409) return null; throw e; }
  }
  commit(sha) { return this.req('GET', `${this.base}/git/commits/${sha}`); }
  async files(treeSha) {
    const t = await this.req('GET', `${this.base}/git/trees/${treeSha}?recursive=1`);
    if (t.truncated) throw new SyncError('The repository has too many files to sync. Use a repository just for Crumbs.', { kind: 'toolarge' });
    const map = new Map();
    for (const e of t.tree || []) if (e.type === 'blob') map.set(e.path, e.sha);
    return map;
  }
  async blobText(sha) { return base64ToText((await this.req('GET', `${this.base}/git/blobs/${sha}`)).content); }
  createTree(baseTree, tree) { return this.req('POST', `${this.base}/git/trees`, baseTree ? { base_tree: baseTree, tree } : { tree }); }
  createCommit(message, tree, parents) { return this.req('POST', `${this.base}/git/commits`, { message, tree, parents }); }
  updateRef(sha) { return this.req('PATCH', `${this.base}/git/refs/heads/${encodeURIComponent(this.branch)}`, { sha, force: false }); }
  /** Only for the first file of an empty repository (the Git Data API needs an existing commit). */
  putFile(path, text, message) {
    return this.req('PUT', `${this.base}/contents/${path.split('/').map(encodeURIComponent).join('/')}`, { message, content: textToBase64(text), branch: this.branch });
  }
}

/** Before connecting: does the repository exist, is it private, may the token write to it? */
export async function checkRepo(client) {
  const info = await client.repoInfo();
  const perms = info.permissions || {};
  return { fullName: info.full_name || client.fullName, private: !!info.private, canPush: perms.push !== false, defaultBranch: info.default_branch || 'main' };
}

// ---------------------------------------------------------------- one sync pass

/**
 * env = {
 *   client: GitHubClient,
 *   state: { repo, head, files: {path: sha}, idx: {id: [path, hash]} }   device-local, may be {}
 *   entries() -> Promise<Array>        all local entries
 *   apply({ put, del }) -> Promise      write remote changes locally (put: full entries, del: ids)
 *   deviceLabel, onProgress(text)
 * }
 * Returns { state, report }. Throws SyncError (kind 'race' means: run it again).
 */
export async function syncPass(env) {
  const { client } = env;
  const say = t => env.onProgress?.(t);
  const report = { downloaded: 0, removedHere: 0, uploaded: 0, removedThere: 0, conflicts: 0, commit: false, created: false };
  let state = { repo: null, head: null, files: {}, idx: {}, ...(env.state || {}) };
  if (!state.repo || state.repo.toLowerCase() !== client.fullName.toLowerCase()) state = { repo: client.fullName, head: null, files: {}, idx: {} };

  say('Checking GitHub…');
  let head = await client.head();
  if (!head) {
    // Empty repository: the first commit has to go through the Contents API.
    await client.putFile(MANIFEST, manifestText(), 'Crumbs: set up food log sync');
    report.created = true;
    head = await client.head();
    if (!head) throw new SyncError('GitHub did not create the first commit. Try again.', { kind: 'race' });
  }
  const baseTree = (await client.commit(head)).tree.sha;
  const files = await client.files(baseTree);
  const mf = files.get(MANIFEST);
  if (mf) {
    let m;
    try { m = JSON.parse(await client.blobText(mf)); } catch { throw new SyncError(`${MANIFEST} in the repository is damaged.`, { kind: 'manifest' }); }
    if (m.format !== 'crumbs-data') throw new SyncError('This repository holds something other than a Crumbs food log.', { kind: 'manifest' });
    if ((m.version || 1) > 1) throw new SyncError('This food log was written by a newer Crumbs. Reload the app to update it.', { kind: 'manifest' });
  }

  // ---- what the repository holds now ----
  const remote = new Map(); // id → { path, hash, form? }
  for (const [id, [path, hash]] of Object.entries(state.idx)) {
    if (files.has(path) && files.get(path) === state.files[path]) remote.set(id, { path, hash });
  }
  const changed = [...files].filter(([path, sha]) => DAY_FILE.test(path) && state.files[path] !== sha);
  let n = 0;
  for (const [path, sha] of changed) {
    say(`Downloading… ${++n}/${changed.length}`);
    let data;
    try { data = JSON.parse(await client.blobText(sha)); } catch { throw new SyncError(`${path} in the repository is not valid JSON. Fix or delete it on GitHub.`, { kind: 'damaged' }); }
    for (const raw of Array.isArray(data?.entries) ? data.entries : []) {
      const form = syncForm(raw);
      if (!form) continue;
      remote.set(form.id, { path, hash: entryHash(form), form });
    }
  }

  // ---- merge, entry by entry ----
  const local = new Map();
  for (const e of await env.entries()) {
    const form = syncForm(e);
    if (form) local.set(form.id, { raw: e, form, hash: entryHash(form) });
  }
  const finalForms = new Map(); // id → form
  const put = [];
  const del = [];
  const take = (id, r, l) => {
    if (!r.form) { if (l) finalForms.set(id, l.form); return; } // cannot happen: changed files are downloaded
    finalForms.set(id, r.form);
    put.push({ ...r.form, photoId: l?.raw?.photoId || null });
    report.downloaded++;
  };
  const ids = new Set([...local.keys(), ...remote.keys()]);
  for (const id of ids) {
    const l = local.get(id), r = remote.get(id), b = state.idx[id]?.[1];
    if (l && r) {
      if (l.hash === r.hash) finalForms.set(id, l.form);
      else if (r.hash === b) finalForms.set(id, l.form);            // changed here
      else if (l.hash === b) take(id, r, l);                         // changed there
      else {                                                         // changed on both: newer edit wins
        report.conflicts++;
        if ((r.form?.updatedAt || '') > (l.form.updatedAt || '')) take(id, r, l); else finalForms.set(id, l.form);
      }
    } else if (l) {
      if (b !== undefined && l.hash === b) { del.push(id); report.removedHere++; } // deleted on another device
      else finalForms.set(id, l.form);                                          // new here (or edited after that delete)
    } else if (r) {
      if (b !== undefined && r.hash === b) continue;                            // deleted here
      take(id, r, null);                                                        // new there
    }
  }
  if (put.length || del.length) { say('Saving what changed…'); await env.apply({ put, del }); }

  // ---- what the repository should hold ----
  const want = new Map(); // path → forms
  for (const f of finalForms.values()) {
    const p = dayPath(f.day);
    if (!want.has(p)) want.set(p, []);
    want.get(p).push(f);
  }
  const have = new Map(); // path → "id:hash" signature of what's there now
  for (const [id, r] of remote) { if (!have.has(r.path)) have.set(r.path, []); have.get(r.path).push(id + ':' + r.hash); }
  const sig = list => list.sort().join(',');
  const tree = [];
  for (const path of new Set([...want.keys(), ...have.keys(), ...[...files.keys()].filter(p => DAY_FILE.test(p))])) {
    const forms = want.get(path) || [];
    const mine = sig(forms.map(f => f.id + ':' + entryHash(f)));
    if (files.has(path) && mine === sig(have.get(path) || [])) continue;
    if (forms.length) tree.push({ path, mode: '100644', type: 'blob', content: dayFileText(DAY_FILE.exec(path)[1], forms) });
    else if (files.has(path)) tree.push({ path, mode: '100644', type: 'blob', sha: null });
  }
  for (const [id, f] of finalForms) { const r = remote.get(id); if (!r || r.hash !== entryHash(f)) report.uploaded++; }
  for (const [id, r] of remote) if (!finalForms.has(id) && r) report.removedThere++;
  if (!files.has(MANIFEST)) tree.push({ path: MANIFEST, mode: '100644', type: 'blob', content: manifestText() });
  if (!files.has(README)) tree.push({ path: README, mode: '100644', type: 'blob', content: README_TEXT });

  // ---- one commit ----
  let newHead = head, newFiles = files;
  if (tree.length) {
    say('Saving to GitHub…');
    const t = await client.createTree(baseTree, tree);
    const c = await client.createCommit(`Crumbs: food log${env.deviceLabel ? ' from ' + env.deviceLabel : ''}`, t.sha, [head]);
    await client.updateRef(c.sha); // kind 'race' if another device got there first
    newHead = c.sha;
    newFiles = await client.files(t.sha);
    report.commit = true;
  }

  const idx = {};
  for (const [id, f] of finalForms) idx[id] = [dayPath(f.day), entryHash(f)];
  const fileShas = {};
  for (const [p, sha] of newFiles) if (DAY_FILE.test(p)) fileShas[p] = sha;
  return { state: { repo: client.fullName, head: newHead, files: fileShas, idx, lastSyncAt: new Date().toISOString() }, report };
}

function manifestText() {
  return JSON.stringify({ format: 'crumbs-data', version: 1, note: 'Food log written by the Crumbs app. See README.md.' }, null, 2) + '\n';
}

/** syncPass, run again when another device synced at the same moment. */
export async function sync(env, { attempts = 4 } = {}) {
  let last;
  for (let i = 0; i < attempts; i++) {
    try { return await syncPass(env); }
    catch (e) {
      last = e;
      if (e.kind !== 'race') throw e;
      await new Promise(r => setTimeout(r, 300 + Math.random() * 600 * (i + 1)));
    }
  }
  throw last;
}

