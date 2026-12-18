// An in-memory stand-in for the parts of GitHub's REST API that Crumbs' sync uses
// (repository info, refs, commits, trees, blobs, and the Contents API for a first commit).
// fake.fetch(url, init) answers like fetch(); fake.read(path) and fake.paths() inspect the repository.
import crypto from 'node:crypto';

export function fakeGitHub({ owner = 'me', repo = 'crumbs-data', isPrivate = true, token = 'test-token' } = {}) {
  const blobs = new Map();   // sha → text
  const trees = new Map();   // sha → Map(path → blob sha)
  const commits = new Map(); // sha → { tree, parents, message }
  let head = null;
  const log = [];
  const sha = (kind, data) => crypto.createHash('sha1').update(kind + '\0' + data).digest('hex');
  const putBlob = (text) => { const s = sha('blob', text); blobs.set(s, text); return s; };
  const putTree = (map) => { const s = sha('tree', JSON.stringify([...map].sort())); trees.set(s, new Map(map)); return s; };
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const base = `/repos/${owner}/${repo}`;

  const fake = {
    log, owner, repo, token,
    /** Make the next ref update fail as if another device had just pushed (once). */
    raceOnce: false,
    paths() { return head ? [...trees.get(commits.get(head).tree).keys()].sort() : []; },
    read(path) { if (!head) return null; const s = trees.get(commits.get(head).tree).get(path); return s ? blobs.get(s) : null; },
    commitCount() { let n = 0; for (let c = head; c; c = commits.get(c).parents[0]) n++; return n; },
    /** Change a file directly, as if edited on github.com (null deletes it). */
    edit(path, text) {
      const map = new Map(trees.get(commits.get(head).tree));
      if (text === null) map.delete(path); else map.set(path, putBlob(text));
      const c = sha('commit', head + Math.random());
      commits.set(c, { tree: putTree(map), parents: [head], message: 'edit on github.com' });
      head = c;
    },
    async fetch(url, init = {}) {
      const u = new URL(url);
      const method = (init.method || 'GET').toUpperCase();
      const headers = Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
      log.push(`${method} ${u.pathname}`);
      if (headers.authorization !== `Bearer ${fake.token}`) return json(401, { message: 'Bad credentials' });
      const body = init.body ? JSON.parse(init.body) : null;
      const p = u.pathname;
      if (!p.startsWith(base)) return json(404, { message: 'Not Found' });
      const rest = p.slice(base.length);
      if (rest === '' && method === 'GET') return json(200, { full_name: `${owner}/${repo}`, private: isPrivate, permissions: { push: true }, default_branch: 'main' });
      if (rest === '/git/ref/heads/main' && method === 'GET') return head ? json(200, { object: { sha: head } }) : json(409, { message: 'Git Repository is empty.' });
      let m;
      if ((m = /^\/git\/commits\/(\w+)$/.exec(rest)) && method === 'GET') { const c = commits.get(m[1]); return c ? json(200, { sha: m[1], tree: { sha: c.tree } }) : json(404, { message: 'Not Found' }); }
      if ((m = /^\/git\/trees\/(\w+)$/.exec(rest)) && method === 'GET') {
        const t = trees.get(m[1]);
        return t ? json(200, { sha: m[1], truncated: false, tree: [...t].map(([path, s]) => ({ path, type: 'blob', mode: '100644', sha: s })) }) : json(404, { message: 'Not Found' });
      }
      if ((m = /^\/git\/blobs\/(\w+)$/.exec(rest)) && method === 'GET') {
        const t = blobs.get(m[1]);
        return t != null ? json(200, { sha: m[1], encoding: 'base64', content: Buffer.from(t, 'utf8').toString('base64').replace(/(.{60})/g, '$1\n') }) : json(404, { message: 'Not Found' });
      }
      if (rest === '/git/trees' && method === 'POST') {
        const map = new Map(body.base_tree ? trees.get(body.base_tree) : []);
        for (const e of body.tree) {
          if (e.sha === null) map.delete(e.path);
          else map.set(e.path, e.content != null ? putBlob(e.content) : e.sha);
        }
        return json(201, { sha: putTree(map) });
      }
      if (rest === '/git/commits' && method === 'POST') {
        const s = sha('commit', JSON.stringify(body) + Math.random());
        commits.set(s, { tree: body.tree, parents: body.parents, message: body.message });
        return json(201, { sha: s });
      }
      if (rest === '/git/refs/heads/main' && method === 'PATCH') {
        const c = commits.get(body.sha);
        if (fake.raceOnce) { fake.raceOnce = false; fake.edit('days/2000-01/2000-01-01.json', JSON.stringify({ day: '2000-01-01', entries: [] })); }
        if (!c || c.parents[0] !== head) return json(422, { message: 'Update is not a fast forward' });
        head = body.sha;
        return json(200, { object: { sha: head } });
      }
      if ((m = /^\/contents\/(.+)$/.exec(rest)) && method === 'PUT') {
        if (head) return json(422, { message: 'sha wasn\'t supplied' });
        const text = Buffer.from(body.content, 'base64').toString('utf8');
        const s = sha('commit', 'first');
        commits.set(s, { tree: putTree(new Map([[decodeURIComponent(m[1]), putBlob(text)]])), parents: [], message: body.message });
        head = s;
        return json(201, { commit: { sha: s } });
      }
      return json(404, { message: 'Not Found' });
    },
  };
  return fake;
}
