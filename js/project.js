/* Project = one folder:
 *   project.yaml   metadata, song source, timing
 *   lyrics.txt     lyrics with section headers and optional {beat} markers
 *   ideas.yaml     ideas / inspirations and their links to lyrics or time ranges
 *   media/         uploaded pictures & small clips (versioned)
 *   media/large/   big audio/video files (git-ignored, but kept in the folder / zip exports)
 *   .git/          revision history
 */
'use strict';

CH.settings = (() => {
  const KEY = 'choreo-helper-settings';
  let data = {};
  try { data = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (_) {}
  const defaults = { author: { name: '', email: '' }, autoCommitMinutes: 10, theme: 'auto', followPlayback: true, ripple: true };
  return {
    get: (k) => (k in data ? data[k] : defaults[k]),
    set: (k, v) => { data[k] = v; localStorage.setItem(KEY, JSON.stringify(data)); },
  };
})();

CH.Project = (() => {
  const { yaml, Emitter, uid, slugify, sha1Hex } = CH.util;
  const FORMAT = 'choreo-helper/1';
  const LARGE = 15 * 1024 * 1024;
  const GITIGNORE = '# large media files are kept out of the history (they never change)\nmedia/large/\n.DS_Store\n';

  function defaultMeta(title) {
    return {
      format: FORMAT,
      title: title || 'Untitled choreography',
      dance: 'West Coast Swing',
      created: new Date().toISOString(),
      song: { title: '', artist: '', source: null, bpm: null, offset: 0 },
      timing: { meter: '4/4', beatsPerLine: 8, linesPerVerse: 4, versesShown: 0, countStyle: 'line' },
      notes: '',
    };
  }

  class Project extends Emitter {
    /** dir: project directory inside the workspace – '' when the workspace IS the project folder
     *  (a folder chosen by the user), '/<id>' for projects kept in browser storage */
    constructor(ws, id, dir = '/' + id) {
      super();
      this.ws = ws; this.id = id; this.dir = dir;
      this.meta = defaultMeta(); this.lyrics = ''; this.ideas = [];
      this.dirty = false; this.urls = new Map();
      this.vcs = new CH.Vcs(ws, this.dir || '/');
      this._save = CH.util.debounce(() => this.save(), 1200);
    }
    path(rel) { return this.dir + '/' + rel; }

    async load() {
      const { ws } = this;
      this.meta = Object.assign(defaultMeta(), yaml.load(await ws.readText(this.path('project.yaml'))));
      this.meta.song = Object.assign(defaultMeta().song, this.meta.song);
      this.meta.timing = Object.assign(defaultMeta().timing, this.meta.timing);
      this.lyrics = await ws.readTextOr(this.path('lyrics.txt'), '');
      const ideasDoc = yaml.load(await ws.readTextOr(this.path('ideas.yaml'), 'ideas: []\n'));
      this.ideas = Array.isArray(ideasDoc.ideas) ? ideasDoc.ideas : [];
      this.dirty = false;
      this.emit('loaded');
      return this;
    }

    serialize() {
      const meta = Object.assign({}, this.meta, { updated: new Date().toISOString() });
      return {
        'project.yaml': '# Choreography project – edit freely, the app re-reads this file on open\n' + yaml.dump(meta, { flowLevel: 3 }), // tempo map: one anchor per line
        'lyrics.txt': this.lyrics.endsWith('\n') || !this.lyrics ? this.lyrics : this.lyrics + '\n',
        'ideas.yaml': yaml.dump({ ideas: this.ideas }),
      };
    }

    async save() {
      if (!this.dirty) return false;
      this.dirty = false;
      this.meta.updated = new Date().toISOString();
      const files = this.serialize();
      try {
        for (const [name, txt] of Object.entries(files)) await this.ws.writeText(this.path(name), txt);
        await this.ws.flush();
        this.emit('saved');
      } catch (e) {
        this.dirty = true;
        this.emit('error', e);
        throw e;
      }
      return true;
    }

    /** mark as changed; `what` lets views decide what to re-render */
    touch(what = 'all') {
      this.dirty = true;
      this.emit('change', what);
      this._save();
    }

    async flush() { this._save.cancel(); await this.save(); }

    /** Save files and record a revision. */
    async commit(message) {
      await this.flush();
      const oid = await this.vcs.commitAll(message);
      if (oid) this.emit('committed', oid);
      return oid;
    }

    // ---------- media ----------
    async addMedia(file) {
      const buf = file.size < LARGE ? await file.arrayBuffer() : null;
      const hash = buf ? (await sha1Hex(buf)).slice(0, 10) : uid('m').slice(2);
      const clean = file.name.replace(/[^\w.\-]+/g, '_').slice(-60);
      const rel = (file.size >= LARGE ? 'media/large/' : 'media/') + hash + '-' + clean;
      if (!(await this.ws.exists(this.path(rel)))) await this.ws.writeBinary(this.path(rel), buf ? new Uint8Array(buf) : file);
      return { file: rel, name: file.name, mime: file.type || CH.fs.guessMime(file.name), size: file.size };
    }
    async mediaUrl(rel, mime) {
      if (this.urls.has(rel)) return this.urls.get(rel);
      const blob = await this.ws.readBlob(this.path(rel), mime);
      const u = URL.createObjectURL(blob);
      this.urls.set(rel, u);
      return u;
    }
    dispose() { for (const u of this.urls.values()) URL.revokeObjectURL(u); this.urls.clear(); this._save.cancel(); }

    // ---------- ideas helpers ----------
    idea(id) { return this.ideas.find((i) => i.id === id); }
    children(id) { return this.ideas.filter((i) => (i.parent || null) === (id || null)); }
    newIdea(fields) {
      const now = new Date().toISOString();
      const idea = Object.assign({ id: uid('idea'), parent: null, title: '', kind: 'text', status: 'idea', text: '', tags: [], links: [], created: now }, fields);
      this.ideas.push(idea);
      this.touch('ideas');
      return idea;
    }
    removeIdea(id) {
      const kill = new Set([id]);
      let grew = true;
      while (grew) { grew = false; for (const i of this.ideas) if (i.parent && kill.has(i.parent) && !kill.has(i.id)) { kill.add(i.id); grew = true; } }
      this.ideas = this.ideas.filter((i) => !kill.has(i.id));
      this.touch('ideas');
    }
  }

  // ---------- project collection operations ----------
  async function list(ws) {
    const out = [];
    let names = [];
    try { names = await ws.fs.readdir('/'); } catch (_) {}
    for (const n of names) {
      if (n.startsWith('.')) continue;
      try {
        const meta = yaml.load(await ws.readText('/' + n + '/project.yaml'));
        if (!meta || !String(meta.format || '').startsWith('choreo-helper')) continue;
        out.push({ id: n, title: meta.title || n, updated: meta.updated || meta.created, song: meta.song || {}, dance: meta.dance });
      } catch (_) { /* not a project folder */ }
    }
    return out.sort((a, b) => String(b.updated || '').localeCompare(String(a.updated || '')));
  }

  async function uniqueId(ws, base) {
    let id = slugify(base), i = 2;
    while (await ws.exists('/' + id)) id = slugify(base) + '-' + i++;
    return id;
  }

  /** Create a project. In a chosen folder pass {id: folder name, dir: ''}; without a location
   *  a new sub-directory is created (browser storage). */
  async function create(ws, { title, lyrics = '', song = {} }, loc = {}) {
    const id = loc.id || (await uniqueId(ws, title));
    const p = new Project(ws, id, loc.dir != null ? loc.dir : '/' + id);
    p.meta = defaultMeta(title);
    Object.assign(p.meta.song, song);
    p.lyrics = lyrics;
    if (p.dir) await ws.mkdirp(p.dir);
    await ws.writeText(p.path('.gitignore'), GITIGNORE);
    await ws.writeText(p.path('README.md'), `# ${title}\n\nChoreography project created with Choreo Helper.\n\n- \`project.yaml\` – song, timing & metadata\n- \`lyrics.txt\` – lyrics with [Section | options] headers and {beat} markers\n- \`ideas.yaml\` – ideas and their links to lyrics / timestamps\n- \`media/\` – pictures & clips (\`media/large/\` is git-ignored)\n`);
    p.dirty = true;
    await p.save();
    await p.vcs.init();
    await p.vcs.commitAll('Create project');
    return p;
  }

  async function open(ws, id, dir = '/' + id) {
    const p = new Project(ws, id, dir);
    await p.load();
    if (await p.vcs.init()) {
      if (!(await ws.exists(p.path('.gitignore')))) await ws.writeText(p.path('.gitignore'), GITIGNORE);
      await p.vcs.commitAll('Start history');
    }
    return p;
  }

  async function remove(ws, id) { await ws.rmrf("/" + id); await ws.flush(); }

  /** zip a project directory (optionally without .git / large media); `name` = folder in the zip */
  async function exportDir(ws, dir, name, { history = true, large = true } = {}) {
    const zip = new JSZip();
    const root = zip.folder(name);
    const files = await ws.walk(dir || '', (rel) => (history || !rel.startsWith('.git')) && (large || !rel.startsWith('media/large')));
    for (const rel of files) root.file(rel, await ws.fs.readFile((dir || '') + '/' + rel));
    return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  }
  const exportZip = (ws, id, opts) => exportDir(ws, '/' + id, id, opts);

  /** read a project bundle: {entries, prefix, meta, name} */
  async function readZip(blob) {
    const zip = await JSZip.loadAsync(blob);
    const entries = Object.values(zip.files).filter((f) => !f.dir);
    const pj = entries.find((f) => /(^|\/)project\.yaml$/.test(f.name) && !f.name.includes('.git/'));
    if (!pj) throw new Error('This zip does not contain a Choreo Helper project (no project.yaml)');
    const prefix = pj.name.slice(0, pj.name.length - 'project.yaml'.length);
    const meta = yaml.load(await pj.async('string'));
    return { entries: entries.filter((f) => f.name.startsWith(prefix)), prefix, meta, name: prefix.replace(/\/$/, '').split('/').pop() || meta.title };
  }

  /** unpack a project bundle into directory `dir` of `ws` ('' = the root of a chosen folder) */
  async function importZipTo(ws, dir, blob) {
    const z = await readZip(blob);
    for (const f of z.entries) await ws.writeBinary((dir || '') + '/' + f.name.slice(z.prefix.length), await f.async('uint8array'));
    await ws.flush();
    return z;
  }

  /** import a bundle into browser storage as a new project; returns its id */
  async function importZip(ws, blob, nameHint) {
    const z = await readZip(blob);
    const id = await uniqueId(ws, z.name || nameHint || 'imported');
    await importZipTo(ws, '/' + id, blob);
    return id;
  }

  /** copy a whole project (files, media, history) to another place, e.g. "Save as" */
  async function copyProject(srcWs, srcDir, dstWs, dstDir, onProgress) {
    const files = await srcWs.walk(srcDir || '');
    let n = 0;
    for (const rel of files) {
      const src = (srcDir || '') + '/' + rel, dst = (dstDir || '') + '/' + rel;
      // big media: stream the File when the source is a folder
      const data = srcWs.fs.getFile ? await srcWs.fs.getFile(src) : await srcWs.fs.readFile(src);
      await dstWs.writeBinary(dst, data);
      onProgress && onProgress(++n, files.length);
    }
    await dstWs.flush();
    return files.length;
  }

  async function duplicate(ws, id, title) {
    const blob = await exportZip(ws, id, { history: true, large: true });
    const nid = await importZip(ws, blob, title);
    const p = await open(ws, nid);
    p.meta.title = title;
    p.touch('meta');
    await p.commit('Duplicate of ' + id);
    return nid;
  }

  return Object.assign(Project, { list, create, open, remove, exportDir, exportZip, readZip, importZipTo, importZip, copyProject, duplicate, defaultMeta });
})();
