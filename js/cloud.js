/* Cloud storage for project bundles (<project>.choreo.zip, including the git history).
 *
 * A page opened from file:// cannot complete an OAuth redirect, so both providers work with an
 * access token pasted into Settings (see README for the 1-minute setup). The zero-setup
 * alternative is to put the workspace folder inside your Dropbox / Google Drive desktop-sync folder.
 */
'use strict';

CH.cloud = (() => {
  const FOLDER = '/ChoreoHelper';
  const SUFFIX = '.choreo.zip';

  async function check(res) {
    if (res.ok) return res;
    let msg = res.status + ' ' + res.statusText;
    try { const t = await res.text(); msg += ': ' + t.slice(0, 300); } catch (_) {}
    if (res.status === 401) msg = 'Access token rejected or expired – update it in Settings. (' + msg + ')';
    throw new Error(msg);
  }

  const dropbox = {
    id: 'dropbox', label: 'Dropbox',
    token: () => CH.settings.get('dropboxToken'),
    async list() {
      const res = await fetch('https://api.dropboxapi.com/2/files/list_folder', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + this.token(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: FOLDER }),
      });
      if (res.status === 409) return []; // folder does not exist yet
      const data = await (await check(res)).json();
      return data.entries.filter((e) => e['.tag'] === 'file' && e.name.endsWith(SUFFIX))
        .map((e) => ({ id: e.path_lower, name: e.name, modified: e.server_modified, size: e.size }));
    },
    async upload(name, blob) {
      const res = await fetch('https://content.dropboxapi.com/2/files/upload', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + this.token(),
          'Content-Type': 'application/octet-stream',
          'Dropbox-API-Arg': JSON.stringify({ path: `${FOLDER}/${name}${SUFFIX}`, mode: 'overwrite', mute: true }),
        },
        body: blob,
      });
      await check(res);
    },
    async download(entry) {
      const res = await fetch('https://content.dropboxapi.com/2/files/download', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + this.token(), 'Dropbox-API-Arg': JSON.stringify({ path: entry.id }) },
      });
      return (await check(res)).blob();
    },
    async remove(entry) {
      await check(await fetch('https://api.dropboxapi.com/2/files/delete_v2', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + this.token(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: entry.id }),
      }));
    },
  };

  const gdrive = {
    id: 'gdrive', label: 'Google Drive',
    token: () => CH.settings.get('gdriveToken'),
    headers() { return { Authorization: 'Bearer ' + this.token() }; },
    async list() {
      const q = encodeURIComponent(`name contains '${SUFFIX}' and trashed = false`);
      const res = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,modifiedTime,size)&pageSize=200`, { headers: this.headers() });
      const data = await (await check(res)).json();
      return data.files.filter((f) => f.name.endsWith(SUFFIX)).map((f) => ({ id: f.id, name: f.name, modified: f.modifiedTime, size: +f.size }));
    },
    async upload(name, blob) {
      const fname = name + SUFFIX;
      const existing = (await this.list()).find((f) => f.name === fname);
      if (existing) {
        await check(await fetch(`https://www.googleapis.com/upload/drive/v3/files/${existing.id}?uploadType=media`, {
          method: 'PATCH', headers: Object.assign(this.headers(), { 'Content-Type': 'application/zip' }), body: blob,
        }));
        return;
      }
      const form = new FormData();
      form.append('metadata', new Blob([JSON.stringify({ name: fname, mimeType: 'application/zip' })], { type: 'application/json' }));
      form.append('file', blob);
      await check(await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', {
        method: 'POST', headers: this.headers(), body: form,
      }));
    },
    async download(entry) {
      return (await check(await fetch(`https://www.googleapis.com/drive/v3/files/${entry.id}?alt=media`, { headers: this.headers() }))).blob();
    },
    async remove(entry) {
      await check(await fetch(`https://www.googleapis.com/drive/v3/files/${entry.id}`, { method: 'DELETE', headers: this.headers() }));
    },
  };

  const providers = [dropbox, gdrive];
  return { providers, get: (id) => providers.find((p) => p.id === id), SUFFIX };
})();
