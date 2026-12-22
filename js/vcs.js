/* Version control: a real git repository per project (isomorphic-git).
 * Basic users get save / restore / fork / merge / history; advanced users can use any git client
 * on the project folder (folder workspace) – it is a normal repository. */
'use strict';

CH.Vcs = (() => {
  const { yaml } = CH.util;

  function author() {
    const a = (CH.settings && CH.settings.get('author')) || {};
    return { name: a.name || 'Choreographer', email: a.email || 'choreo@localhost' };
  }

  // ---------- semantic 3-way merge helpers ----------
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const isObj = (o) => o && typeof o === 'object' && !Array.isArray(o);

  function merge3(base, ours, theirs, prefer, conflicts, path = '') {
    if (eq(ours, theirs)) return ours;
    if (eq(base, ours)) return theirs;
    if (eq(base, theirs)) return ours;
    if (/\.(updated|modified)$/.test(path) && typeof ours === 'string' && typeof theirs === 'string') return ours > theirs ? ours : theirs;
    if (isObj(ours) && isObj(theirs)) {
      const b = isObj(base) ? base : {};
      const out = {};
      const keys = new Set([...Object.keys(ours), ...Object.keys(theirs)]);
      for (const k of keys) {
        const v = merge3(b[k], ours[k], theirs[k], prefer, conflicts, path + '.' + k);
        if (v !== undefined) out[k] = v;
      }
      return out;
    }
    conflicts.push(path || '(root)');
    return prefer === 'theirs' ? theirs : ours;
  }

  function mergeIdeas(b, o, t, prefer, conflicts) {
    const byId = (doc) => Object.fromEntries(((doc && doc.ideas) || []).map((i) => [i.id, i]));
    const B = byId(b), O = byId(o), T = byId(t);
    const merged = merge3(B, O, T, prefer, conflicts, 'ideas') || {};
    const order = [];
    for (const i of (o.ideas || [])) if (merged[i.id]) order.push(i.id);
    for (const i of (t.ideas || [])) if (merged[i.id] && !order.includes(i.id)) order.push(i.id);
    const strip = (d) => { const c = Object.assign({}, d); delete c.ideas; return c; };
    const top = merge3(strip(b), strip(o), strip(t), prefer, conflicts) || {};
    top.ideas = order.map((id) => merged[id]);
    return top;
  }

  function makeMergeDriver(prefer, report) {
    return ({ contents, path }) => {
      const [base = '', ours = '', theirs = ''] = contents;
      const conflicts = [];
      let mergedText;
      try {
        if (path.endsWith('ideas.yaml')) {
          mergedText = yaml.dump(mergeIdeas(yaml.load(base), yaml.load(ours), yaml.load(theirs), prefer, conflicts));
        } else if (path.endsWith('.yaml') || path.endsWith('.yml')) {
          mergedText = yaml.dump(merge3(yaml.load(base), yaml.load(ours), yaml.load(theirs), prefer, conflicts));
        } else if (path.endsWith('.json')) {
          mergedText = JSON.stringify(merge3(JSON.parse(base || '{}'), JSON.parse(ours || '{}'), JSON.parse(theirs || '{}'), prefer, conflicts), null, 2);
        } else {
          mergedText = merge3(base, ours, theirs, prefer, conflicts, path);
        }
      } catch (e) {
        conflicts.push(path + ' (unparseable)');
        mergedText = prefer === 'theirs' ? theirs : ours;
      }
      if (conflicts.length) report.push({ path, conflicts });
      return { cleanMerge: true, mergedText };
    };
  }

  /** newest first, but never a parent before its child (commits made in the same second) */
  function topoSort(commits) {
    const byTime = commits.slice().sort((a, b) => b.commit.committer.timestamp - a.commit.committer.timestamp);
    const pending = new Map(byTime.map((c) => [c.oid, 0]));
    for (const c of byTime) for (const p of c.commit.parent) if (pending.has(p)) pending.set(p, pending.get(p) + 1);
    const out = [];
    const done = new Set();
    while (out.length < byTime.length) {
      const next = byTime.find((c) => !done.has(c.oid) && pending.get(c.oid) === 0) || byTime.find((c) => !done.has(c.oid));
      done.add(next.oid);
      out.push(next);
      for (const p of next.commit.parent) if (pending.has(p)) pending.set(p, pending.get(p) - 1);
    }
    return out;
  }

  class Vcs {
    constructor(ws, dir) { this.ws = ws; this.dir = dir; this.fs = ws.gitFs; this.cache = {}; }
    get base() { return { fs: this.fs, dir: this.dir, cache: this.cache }; }

    async isRepo() { return this.ws.exists(this.dir + '/.git'); }
    async init() {
      if (await this.isRepo()) return false;
      await git.init({ fs: this.fs, dir: this.dir, defaultBranch: 'main' });
      return true;
    }
    async currentBranch() { return (await git.currentBranch({ ...this.base, fullname: false })) || null; }
    async branches() { return git.listBranches(this.base); }

    async changes() {
      const m = await git.statusMatrix(this.base);
      return m.filter(([, head, wd, stage]) => !(head === 1 && wd === 1 && stage === 1));
    }

    /** Stage everything and commit. Returns oid or null when nothing changed. */
    async commitAll(message, { allowEmpty = false } = {}) {
      this.cache = {};
      const rows = await this.changes();
      if (!rows.length && !allowEmpty) return null;
      for (const [filepath, , wd] of rows) {
        if (wd === 0) await git.remove({ ...this.base, filepath });
        else await git.add({ ...this.base, filepath });
      }
      const a = author();
      const oid = await git.commit({ ...this.base, message, author: a, committer: a });
      await this.ws.flush();
      return oid;
    }

    async hasCommits() {
      try { await git.resolveRef({ ...this.base, ref: 'HEAD' }); return true; } catch (_) { return false; }
    }

    /** All commits reachable from any branch, newest first, with branch tips annotated. */
    async graph(depth = 400) {
      const branches = await this.branches();
      const commits = new Map();
      const tips = {};
      for (const b of branches) {
        let log = [];
        try { log = await git.log({ ...this.base, ref: b, depth }); } catch (_) { continue; }
        if (log[0]) (tips[log[0].oid] = tips[log[0].oid] || []).push(b);
        for (const c of log) if (!commits.has(c.oid)) commits.set(c.oid, c);
      }
      const list = topoSort(Array.from(commits.values()));
      let head = null;
      try { head = await git.resolveRef({ ...this.base, ref: 'HEAD' }); } catch (_) {}
      return { list, tips, head, current: await this.currentBranch(), branches };
    }

    async changedFiles(oid) {
      const { commit } = await git.readCommit({ ...this.base, oid });
      const parent = commit.parent[0];
      const trees = parent ? [git.TREE({ ref: parent }), git.TREE({ ref: oid })] : [git.TREE({ ref: oid })];
      const out = [];
      await git.walk({
        ...this.base, trees,
        map: async (filepath, entries) => {
          if (filepath === '.') return;
          const [a, b] = parent ? entries : [null, entries[0]];
          const ta = a && (await a.type()), tb = b && (await b.type());
          if (ta === 'tree' || tb === 'tree') return true;
          const oa = a && (await a.oid()), ob = b && (await b.oid());
          if (oa !== ob) out.push({ filepath, change: !oa ? 'added' : !ob ? 'deleted' : 'modified' });
          return true;
        },
      });
      return out;
    }

    async readAt(oid, filepath) {
      try {
        const { blob } = await git.readBlob({ ...this.base, oid, filepath });
        return CH.util.dec.decode(blob);
      } catch (_) { return null; }
    }

    /** Make the working tree look like `oid`, then record it as a new commit on the current branch. */
    async restore(oid, label) {
      await this.commitAll('Autosave before restore');
      await git.checkout({ ...this.base, ref: oid, force: true, noUpdateHead: true });
      this.cache = {};
      const oid2 = await this.commitAll(`Restore: ${label || oid.slice(0, 7)}`);
      await this.ws.flush();
      return oid2;
    }

    async fork(oid, name) {
      await this.commitAll('Autosave before fork');
      await git.branch({ ...this.base, ref: name, object: oid });
      await git.checkout({ ...this.base, ref: name, force: true });
      this.cache = {};
      await this.ws.flush();
    }

    async switchTo(name) {
      await this.commitAll('Autosave before switching variant');
      await git.checkout({ ...this.base, ref: name, force: true });
      this.cache = {};
      await this.ws.flush();
    }

    async deleteBranch(name) { await git.deleteBranch({ ...this.base, ref: name }); await this.ws.flush(); }
    async renameBranch(oldName, newName) { await git.renameBranch({ ...this.base, oldref: oldName, ref: newName }); }

    /** Merge branch `theirs` into the current branch. Conflicts are resolved field-by-field
     *  (YAML files are merged semantically), falling back to `prefer` ('ours'|'theirs'). */
    async merge(theirs, prefer = 'ours') {
      await this.commitAll('Autosave before merge');
      const ours = await this.currentBranch();
      const report = [];
      const a = author();
      const res = await git.merge({
        ...this.base, ours, theirs, author: a, committer: a,
        message: `Merge variant '${theirs}' into '${ours}'`,
        mergeDriver: makeMergeDriver(prefer, report),
      });
      await git.checkout({ ...this.base, ref: ours, force: true });
      this.cache = {};
      await this.ws.flush();
      return { ...res, report };
    }
  }

  Vcs.merge3 = merge3;
  Vcs.mergeIdeas = mergeIdeas;
  return Vcs;
})();
