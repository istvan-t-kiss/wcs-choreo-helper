/* Storage layer.
 *
 * Two interchangeable "workspaces" expose the same promise-based fs API (the subset used by
 * isomorphic-git: readFile, writeFile, unlink, readdir, mkdir, rmdir, stat, lstat, readlink,
 * symlink, chmod):
 *
 *  - FolderWorkspace : a real folder on disk via the File System Access API (Chrome/Edge/Opera).
 *                      Every project is a sub-folder with plain YAML/text files and a real .git
 *                      repository that can also be managed with the git command line.
 *  - BrowserWorkspace: IndexedDB (via LightningFS) for browsers without folder access
 *                      (Firefox, Safari). Projects can be exported/imported as .zip.
 */
'use strict';

CH.fs = (() => {
  const { kv } = CH.util;

  function fsError(code, path) {
    const e = new Error(`${code}: ${path}`);
    e.code = code;
    return e;
  }
  const norm = (p) => '/' + String(p).split('/').filter((s) => s && s !== '.').join('/');
  const parts = (p) => norm(p).split('/').filter(Boolean);

  /** fs.promises-compatible adapter over a FileSystemDirectoryHandle */
  class FsaFS {
    constructor(root) {
      this.root = root;
      this.dirCache = new Map([['/', root]]);
      this.promises = this; // isomorphic-git accepts {promises} clients
      // bind for isomorphic-git which may call detached
      for (const k of ['readFile', 'writeFile', 'unlink', 'readdir', 'mkdir', 'rmdir', 'stat', 'lstat', 'readlink', 'symlink', 'chmod']) this[k] = this[k].bind(this);
    }
    async _dir(path, create = false) {
      path = norm(path);
      if (this.dirCache.has(path)) return this.dirCache.get(path);
      const segs = parts(path);
      let cur = this.root, acc = '';
      for (const s of segs) {
        acc += '/' + s;
        const cached = this.dirCache.get(acc);
        if (cached) { cur = cached; continue; }
        try {
          cur = await cur.getDirectoryHandle(s, { create });
        } catch (e) {
          if (e.name === 'TypeMismatchError') throw fsError('ENOTDIR', acc);
          throw fsError('ENOENT', acc);
        }
        this.dirCache.set(acc, cur);
      }
      return cur;
    }
    async _parent(path) {
      const segs = parts(path);
      const name = segs.pop();
      if (!name) throw fsError('EPERM', path);
      return [await this._dir('/' + segs.join('/')), name];
    }
    async _fileHandle(path) {
      const [dir, name] = await this._parent(path);
      try { return await dir.getFileHandle(name); } catch (e) {
        if (e.name === 'TypeMismatchError') throw fsError('EISDIR', path);
        throw fsError('ENOENT', path);
      }
    }
    async getFile(path) { return (await this._fileHandle(path)).getFile(); }

    async readFile(path, opts) {
      const file = await this.getFile(path);
      const encoding = typeof opts === 'string' ? opts : opts && opts.encoding;
      if (encoding) return file.text();
      return new Uint8Array(await file.arrayBuffer());
    }
    async writeFile(path, data, opts) {
      const [dir, name] = await this._parent(path);
      let fh;
      try { fh = await dir.getFileHandle(name, { create: true }); } catch (e) { throw fsError('ENOENT', path); }
      const w = await fh.createWritable();
      await w.write(data);
      await w.close();
    }
    async unlink(path) {
      const [dir, name] = await this._parent(path);
      try { await dir.getFileHandle(name); } catch (e) { throw fsError('ENOENT', path); }
      await dir.removeEntry(name);
    }
    async readdir(path) {
      const dir = await this._dir(path);
      const out = [];
      for await (const name of dir.keys()) out.push(name);
      return out;
    }
    async mkdir(path) {
      const [dir, name] = await this._parent(path);
      try { await dir.getDirectoryHandle(name); throw fsError('EEXIST', path); } catch (e) {
        if (e.code === 'EEXIST') throw e;
        if (e.name === 'TypeMismatchError') throw fsError('EEXIST', path);
      }
      this.dirCache.set(norm(path), await dir.getDirectoryHandle(name, { create: true }));
    }
    async rmdir(path, opts) {
      const [dir, name] = await this._parent(path);
      const p = norm(path);
      if (!(opts && opts.recursive)) {
        const entries = await this.readdir(p);
        if (entries.length) throw fsError('ENOTEMPTY', path);
      }
      await dir.removeEntry(name, { recursive: true });
      for (const k of Array.from(this.dirCache.keys())) if (k === p || k.startsWith(p + '/')) this.dirCache.delete(k);
    }
    async stat(path) {
      const p = norm(path);
      if (p === '/') return mkStat('dir', 0, 0);
      const [dir, name] = await this._parent(p);
      try {
        const fh = await dir.getFileHandle(name);
        const f = await fh.getFile();
        return mkStat('file', f.size, f.lastModified);
      } catch (e) {
        try {
          const dh = await dir.getDirectoryHandle(name);
          this.dirCache.set(p, dh);
          return mkStat('dir', 0, 0);
        } catch (_) { throw fsError('ENOENT', path); }
      }
    }
    lstat(path) { return this.stat(path); }
    async readlink(path) { throw fsError('ENOENT', path); }
    async symlink(target, path) { return this.writeFile(path, target); }
    async chmod() {}
  }

  function mkStat(type, size, mtimeMs) {
    const mode = type === 'dir' ? 0o40755 : 0o100644;
    const s = Math.floor(mtimeMs / 1000);
    return {
      type, mode, size, ino: 0, uid: 1, gid: 1, dev: 1, mtimeMs, ctimeMs: mtimeMs,
      mtimeSeconds: s, ctimeSeconds: s, mtimeNanoseconds: 0, ctimeNanoseconds: 0,
      isFile: () => type === 'file', isDirectory: () => type === 'dir', isSymbolicLink: () => false,
    };
  }

  /** Shared helpers on top of either fs */
  class Workspace {
    constructor(kind, name, pfs) { this.kind = kind; this.name = name; this.fs = pfs; }
    get gitFs() { return this.fs; }
    async exists(p) { try { await this.fs.stat(p); return true; } catch (_) { return false; } }
    /** persist pending changes (browser storage saves its directory index lazily – a reload
     *  right after writing would lose new files); no-op for real folders */
    async flush() { if (this.fs.flush) await this.fs.flush(); }
    async mkdirp(p) {
      let acc = '';
      for (const s of parts(p)) {
        acc += '/' + s;
        try { await this.fs.mkdir(acc); } catch (e) { if (e.code !== 'EEXIST') throw e; }
      }
    }
    async readText(p) { return this.fs.readFile(p, { encoding: 'utf8' }); }
    async readTextOr(p, dflt) { try { return await this.readText(p); } catch (_) { return dflt; } }
    async writeText(p, txt) {
      await this.mkdirp(p.split('/').slice(0, -1).join('/'));
      await this.fs.writeFile(p, txt, { encoding: 'utf8' });
    }
    async writeBinary(p, data) {
      await this.mkdirp(p.split('/').slice(0, -1).join('/'));
      if (data instanceof Blob && this.kind !== 'folder') data = new Uint8Array(await data.arrayBuffer());
      await this.fs.writeFile(p, data);
    }
    async readBlob(p, type) {
      if (this.fs.getFile) return this.fs.getFile(p);
      const data = await this.fs.readFile(p);
      return new Blob([data], { type: type || guessMime(p) });
    }
    async rmrf(p) {
      let st;
      try { st = await this.fs.stat(p); } catch (_) { return; }
      if (st.isDirectory()) {
        if (this.kind === 'folder') return this.fs.rmdir(p, { recursive: true });
        for (const n of await this.fs.readdir(p)) await this.rmrf(p + '/' + n);
        await this.fs.rmdir(p);
      } else await this.fs.unlink(p);
    }
    /** recursively list files (relative paths) */
    async walk(dir, filter = () => true, rel = '') {
      const out = [];
      for (const n of await this.fs.readdir(dir)) {
        const full = dir + '/' + n, r = rel ? rel + '/' + n : n;
        if (!filter(r)) continue;
        const st = await this.fs.stat(full);
        if (st.isDirectory()) out.push(...(await this.walk(full, filter, r)));
        else out.push(r);
      }
      return out;
    }
  }

  function guessMime(p) {
    const ext = (p.split('.').pop() || '').toLowerCase();
    return ({
      png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
      mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska', m4v: 'video/mp4',
      mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg', flac: 'audio/flac', aac: 'audio/aac',
    })[ext] || 'application/octet-stream';
  }

  // ---------- project folders on the user's machine (File System Access API) ----------
  // The picker always shows the file system of the computer running the browser, so this works
  // the same whether the app is opened from file:// or served from a web server (https).

  /** folder access needs a Chromium browser and a secure page (https://, localhost or file://) */
  const supportsFolder = () => typeof window.showDirectoryPicker === 'function' && window.isSecureContext !== false;

  /** ask the user for a folder (read/write) */
  const pickFolder = () => window.showDirectoryPicker({ id: 'choreo-project', mode: 'readwrite', startIn: 'documents' });

  /** a workspace whose root is one project folder (project files live at '/project.yaml' …) */
  const folderWorkspace = (handle) => new Workspace('folder', handle.name, new FsaFS(handle));

  /** make sure we may write the folder; `request` must come from a user gesture */
  async function ensurePermission(handle, request) {
    let perm = await handle.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted' && request) perm = await handle.requestPermission({ mode: 'readwrite' });
    return perm === 'granted';
  }

  async function isEmptyDir(handle) {
    for await (const name of handle.keys()) if (name !== '.DS_Store' && name !== 'desktop.ini') return false;
    return true;
  }
  async function hasEntry(handle, name) {
    try { await handle.getFileHandle(name); return true; } catch (_) {}
    try { await handle.getDirectoryHandle(name); return true; } catch (_) {}
    return false;
  }
  /** sub-folders that contain a project.yaml */
  async function projectSubfolders(handle) {
    const out = [];
    for await (const [name, h] of handle.entries()) {
      if (h.kind === 'directory' && !name.startsWith('.') && (await hasEntry(h, 'project.yaml'))) out.push(h);
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  // recent project folders (the handles are remembered in IndexedDB)
  const recentList = async () => (await kv.get('recentProjects')) || [];
  async function addRecent(handle, title) {
    const list = [];
    for (const r of await recentList()) if (!(await r.handle.isSameEntry(handle).catch(() => false))) list.push(r);
    list.unshift({ handle, name: handle.name, title: title || handle.name, opened: Date.now() });
    await kv.set('recentProjects', list.slice(0, 15));
  }
  async function forgetRecent(handle) {
    const list = [];
    for (const r of await recentList()) if (!(await r.handle.isSameEntry(handle).catch(() => false))) list.push(r);
    await kv.set('recentProjects', list);
  }

  // ---------- fallback: projects stored inside the browser (IndexedDB) ----------
  let browserWs;
  async function openBrowserWorkspace() {
    if (!browserWs) {
      const lfs = new LightningFS('choreo-helper');
      browserWs = new Workspace('browser', 'Browser storage', lfs.promises);
    }
    return browserWs;
  }

  return {
    FsaFS, Workspace, supportsFolder, pickFolder, folderWorkspace, ensurePermission, isEmptyDir, hasEntry,
    projectSubfolders, recentList, addRecent, forgetRecent, openBrowserWorkspace, guessMime, norm,
  };
})();
