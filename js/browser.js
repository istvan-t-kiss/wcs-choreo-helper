/* Project browser (project folders on this computer, browser-storage fallback, .zip, cloud) and settings dialog. */
'use strict';

CH.browser = (() => {
  const { h, $, $$, fmtDate, toast, modal, prompt, confirm, pickFile, download, slugify } = CH.util;
  let app;

  function init(_app) { app = _app; }

  /**
   * Project browser. Projects are stored in folders the user picks on THIS computer (File System
   * Access API – works the same from file:// and from an https:// server). Browsers without
   * folder access keep projects in browser storage and save / open them as .zip files.
   */
  async function open({ required = false } = {}) {
    let closeFn;
    const body = h('div.browser');
    const fsa = CH.fs.supportsFolder();
    const done = () => closeFn && closeFn(true);
    const guard = (fn) => async (...a) => {
      try { await fn(...a); } catch (e) { if (e && e.name === 'AbortError') return; console.error(e); toast(e.message || String(e), 'error', 8000); }
    };

    async function refresh() {
      body.innerHTML = '';
      // --- main actions ---
      body.append(h('div.row.browser-actions',
        h('button.primary', { on: { click: guard(newProject) } }, '＋ New project…'),
        fsa ? h('button', { on: { click: guard(openFolder) } }, '📂 Open project folder…') : null,
        h('button', { on: { click: guard(openZipFile) } }, '🗜 Open .zip file…'),
        h('button.ghost', { on: { click: guard(createExample) } }, '✨ Example project')));
      body.append(h('p.muted.small', fsa
        ? 'Each project is a folder on this computer that you choose: plain YAML / text files, its pictures, videos and song file, and its version history (.git). Nothing is uploaded anywhere – this also holds when the app is opened from a web server.'
        : 'This browser cannot write to folders on your disk (that needs Chrome, Edge, Brave or Opera on an https://, localhost or file:// page). Projects are kept in the browser’s storage – use “⬇ Save .zip” to keep them as files on your computer, and “Open .zip file” to load them again.'));

      // --- current project ---
      if (app.project) {
        const p = app.project;
        body.append(h('div.ws-box',
          h('div', h('span.muted', 'Open now: '), h('strong', p.meta.title), ' ',
            h('span.muted.small', app.handle ? `– folder “${app.handle.name}” on this computer` : '– stored in this browser')),
          h('div.row',
            h('button.small', { title: 'Copy the project with all files, media and history to a folder you choose, and continue there', on: { click: guard(async () => { await app.saveAs(); refresh(); }) } }, fsa ? '📁 Save as… (choose folder)' : '⬇ Save .zip'),
            fsa ? h('button.small.ghost', { on: { click: guard(() => saveZip()) } }, '⬇ Save .zip') : null,
            cloudReady() ? h('button.small.ghost', { on: { click: guard(() => uploadCurrent()) } }, '☁ Upload') : null)));
      }

      // --- recent project folders ---
      if (fsa) {
        const recent = await CH.fs.recentList();
        body.append(h('h3', 'Recent project folders'));
        const box = h('div.project-list');
        if (!recent.length) box.append(h('p.muted.small', 'No projects opened yet – create one, or open an existing project folder.'));
        for (const r of recent) {
          const isOpen = app.handle && (await r.handle.isSameEntry(app.handle).catch(() => false));
          box.append(h('div.project-row' + (isOpen ? '.open' : ''),
            h('div.grow', { on: { dblclick: guard(() => openRecent(r)) } },
              h('strong', r.title || r.name), isOpen ? h('span.chip.small.ok', 'open') : null,
              h('div.muted.small', '📁 ', h('code', r.name), ' · opened ' + fmtDate(r.opened))),
            h('div.row',
              isOpen ? null : h('button.small.primary', { on: { click: guard(() => openRecent(r)) } }, 'Open'),
              h('button.small.ghost', { title: 'Remove from this list (the folder and its files are not touched)', on: { click: guard(async () => { await CH.fs.forgetRecent(r.handle); refresh(); }) } }, 'Forget'))));
        }
        body.append(box);
      }

      // --- projects kept in browser storage (fallback, or older projects) ---
      const bws = await CH.fs.openBrowserWorkspace();
      const stored = await CH.Project.list(bws);
      if (!fsa || stored.length) {
        body.append(h('h3', '🗄 Stored in this browser'));
        if (fsa) body.append(h('p.muted.small', 'Use “Save to folder…” to move these projects to a folder on your computer.'));
        const box = h('div.project-list');
        if (!stored.length) box.append(h('p.muted.small', 'No projects yet.'));
        for (const pr of stored) {
          const isOpen = !app.handle && app.project && app.project.id === pr.id;
          box.append(h('div.project-row' + (isOpen ? '.open' : ''),
            h('div.grow', { on: { dblclick: guard(() => app.openProject(pr.id)) } },
              h('strong', pr.title), isOpen ? h('span.chip.small.ok', 'open') : null,
              h('div.muted.small', [pr.song && (pr.song.title || pr.song.artist) ? `🎵 ${[pr.song.title, pr.song.artist].filter(Boolean).join(' – ')} · ` : '', 'updated ' + fmtDate(pr.updated)])),
            h('div.row',
              isOpen ? null : h('button.small.primary', { on: { click: guard(() => app.openProject(pr.id)) } }, 'Open'),
              fsa ? h('button.small', { title: 'Copy to a folder on this computer and open it from there', on: { click: guard(() => storedToFolder(bws, pr)) } }, '📁 Save to folder…') : null,
              h('button.small.ghost', { on: { click: guard(() => saveZip(bws, '/' + pr.id, pr.id)) } }, '⬇ Save .zip'),
              h('button.small.ghost.danger', { on: { click: guard(async () => {
                if (!(await confirm('Delete project', `Delete “${pr.title}” and its history from this browser? This cannot be undone. (Save it as .zip first if unsure.)`, 'Delete', true))) return;
                if (isOpen) await app.closeProject();
                await CH.Project.remove(bws, pr.id); refresh();
              }) } }, '🗑'))));
        }
        body.append(box);
      }

      // --- cloud ---
      body.append(h('h3', '☁ Cloud'));
      const cloudBox = h('div.cloud-box');
      body.append(cloudBox);
      const configured = CH.cloud.providers.filter((p) => p.token());
      if (!configured.length) {
        cloudBox.append(h('p.muted.small', 'Tip: the simplest cloud backup is to keep your project folders inside your Dropbox / Google Drive / OneDrive sync folder. ',
          'To upload / download project bundles directly, add an access token in ', h('a', { href: '#', on: { click: (e) => { e.preventDefault(); settings().then(refresh); } } }, 'Settings'), '.'));
      }
      for (const prov of configured) {
        const box = h('div.cloud-prov', h('h4', prov.label), h('p.muted.small', 'Loading…'));
        cloudBox.append(box);
        prov.list().then((files) => {
          box.lastChild.remove();
          if (!files.length) box.append(h('p.muted.small', 'No project bundles yet. Use “☁ Upload” on the open project.'));
          for (const f of files) {
            box.append(h('div.project-row',
              h('div.grow', h('strong', f.name.replace(CH.cloud.SUFFIX, '')), h('div.muted.small', `${fmtDate(f.modified)} · ${(f.size / 1024 / 1024).toFixed(1)} MB`)),
              h('div.row',
                h('button.small', { on: { click: guard(async () => {
                  toast('Downloading…');
                  const blob = await prov.download(f);
                  await openBundle(blob, f.name.replace(CH.cloud.SUFFIX, ''));
                }) } }, fsa ? '⬇ Download & open…' : '⬇ Download'),
                h('button.small.ghost.danger', { on: { click: guard(async () => {
                  if (!(await confirm('Delete from ' + prov.label, `Delete ${f.name} from ${prov.label}?`, 'Delete', true))) return;
                  await prov.remove(f); refresh();
                }) } }, '🗑'))));
          }
        }).catch((e) => { box.lastChild.textContent = '⚠ ' + e.message; box.lastChild.className = 'warn small'; });
      }
    }

    const cloudReady = () => CH.cloud.providers.some((p) => p.token());

    async function openRecent(r) {
      const res = await app.openFolder(r.handle, { request: true });
      if (res && res.candidates) await chooseCandidate(res.candidates);
      if (res === false) refresh();
    }

    async function openFolder() {
      const dir = await CH.fs.pickFolder();
      const res = await app.openFolder(dir, { request: true });
      if (res && res.candidates) await chooseCandidate(res.candidates);
    }

    async function chooseCandidate(handles) {
      const sel = h('select', { size: Math.min(10, handles.length) }, handles.map((x, i) => h('option', { value: i, selected: i === 0 }, x.name)));
      const i = await modal({ title: 'Choose a project', body: h('label.field', h('span', 'This folder contains several projects:'), sel),
        buttons: [{ label: 'Cancel', value: null }, { label: 'Open', primary: true, value: () => sel.value }] });
      if (i != null) await app.openFolder(handles[+i], { request: false });
    }

    /** new project: ask for the basics, then for the folder (or use browser storage) */
    async function newProject() {
      const title = h('input', { type: 'text', placeholder: 'e.g. Showcase 2027 – “Song title”' });
      const url = h('input', { type: 'url', placeholder: 'optional: YouTube / Spotify / audio link' });
      const lyr = h('textarea', { rows: 8, placeholder: 'optional: paste the lyrics (you can also do it later)' });
      const res = await modal({
        title: 'New choreography project',
        body: h('div.form', h('label.field', h('span', 'Title'), title), h('label.field', h('span', 'Song link'), url), h('label.field', h('span', 'Lyrics'), lyr),
          fsa ? h('p.muted.small', 'Next you choose the folder on this computer where the project and all its media will be stored.') : null),
        buttons: [{ label: 'Cancel', value: null }, { label: fsa ? 'Choose folder…' : 'Create', primary: true, value: () => ({ title: title.value.trim() || 'Untitled choreography', url: url.value.trim(), lyrics: lyr.value }) }],
        onOpen: () => title.focus(),
      });
      if (!res) return;
      await createIn(res.title, { title: res.title, lyrics: res.lyrics, song: { source: CH.players.parseSource(res.url) } });
    }

    /** create a project in a chosen folder (or browser storage) and open it; returns the Project */
    async function createIn(title, data, fill) {
      if (fsa) {
        const handle = await app.chooseProjectFolder(title, 'Choose the project folder');
        if (!handle) return null;
        await app.closeProject();
        const ws = CH.fs.folderWorkspace(handle);
        const p = await CH.Project.create(ws, data, { id: handle.name, dir: '' });
        if (fill) await fill(p);
        await app.openProjectAt(ws, '', handle.name, handle);
        done();
        return p;
      }
      await app.closeProject();
      const p = await CH.Project.create(await CH.fs.openBrowserWorkspace(), data);
      if (fill) await fill(p);
      await app.openProject(p.id);
      done();
      return p;
    }

    /** a .zip bundle (file or cloud download): unpack into a chosen folder (or browser storage) and open */
    async function openBundle(blob, nameHint) {
      const z = await CH.Project.readZip(blob);
      const title = (z.meta && z.meta.title) || z.name || nameHint;
      if (fsa) {
        const handle = await app.chooseProjectFolder(z.name || title, `Where should “${title}” be stored?`);
        if (!handle) return;
        await app.closeProject();
        const ws = CH.fs.folderWorkspace(handle);
        await CH.Project.importZipTo(ws, '', blob);
        await app.openProjectAt(ws, '', handle.name, handle);
        done();
        toast(`“${title}” unpacked into “${handle.name}”`, 'ok');
        return;
      }
      const bws = await CH.fs.openBrowserWorkspace();
      const existing = (await CH.Project.list(bws)).find((p) => p.id === slugify(z.name || nameHint));
      if (existing) {
        const choice = await modal({ title: 'Project exists', body: h('p', `A project “${existing.title}” is already stored in this browser.`),
          buttons: [{ label: 'Cancel', value: null }, { label: 'Open as copy', value: 'copy' }, { label: 'Replace it', danger: true, value: 'replace' }] });
        if (!choice) return;
        if (choice === 'replace') {
          if (!app.handle && app.project && app.project.id === existing.id) await app.closeProject();
          await CH.Project.remove(bws, existing.id);
        }
      }
      const id = await CH.Project.importZip(bws, blob, nameHint);
      await app.openProject(id);
      done();
    }

    async function openZipFile() {
      const f = await pickFile('.zip,application/zip');
      if (f) await openBundle(f, f.name.replace(/(\.choreo)?(\.\d{8})?\.zip$/i, '')); // name.choreo[.YYYYMMDD].zip
    }

    async function storedToFolder(bws, pr) {
      const handle = await app.chooseProjectFolder(pr.title, 'Save project to a folder');
      if (!handle) return;
      if (!app.handle && app.project && app.project.id === pr.id) await app.project.commit('Before moving to a folder');
      const dst = CH.fs.folderWorkspace(handle);
      await CH.Project.copyProject(bws, '/' + pr.id, dst, '');
      await app.openProjectAt(dst, '', handle.name, handle);
      done();
      toast(`Saved to “${handle.name}”. The copy in the browser is kept – delete it there when you no longer need it.`, 'ok', 6000);
    }

    async function uploadCurrent() {
      const p = app.project;
      const provs = CH.cloud.providers.filter((x) => x.token());
      let prov = provs[0];
      if (provs.length > 1) {
        const v = await modal({ title: 'Upload to', body: h('p', 'Choose the cloud storage'), buttons: provs.map((x) => ({ label: x.label, value: x.id })) });
        if (!v) return; prov = CH.cloud.get(v);
      }
      const opts = await exportOptions(p.meta.title);
      if (!opts) return;
      await p.commit('Before cloud upload');
      toast('Uploading to ' + prov.label + '…');
      const name = slugify(p.meta.title);
      await prov.upload(name, await CH.Project.exportDir(app.ws, p.dir, name, opts));
      toast('Uploaded to ' + prov.label, 'ok');
      refresh();
    }

    async function createExample() {
      await createIn('Example – Midnight Signals', {
        title: 'Example – Midnight Signals',
        lyrics: EXAMPLE_LYRICS,
        song: { title: 'Midnight Signals (example)', artist: 'Placeholder', bpm: 96, offset: 2.0 },
      }, async (p) => {
        p.meta.notes = 'This is an example project with made-up lyrics. Load any song (link or local file), set the BPM and the time of the first count, then replace the lyrics.';
        const a = p.newIdea({ title: 'Opening pose – back to back', kind: 'text', status: 'keep', text: 'Start apart, walk in on 5-6-7-8, hit the pose on the first accent.', links: [{ type: 'lyrics', from: { line: 1, word: 0 }, to: { line: 1, word: 3 }, quote: 'City lights are humming' }] });
        p.newIdea({ title: 'Arm styling on “humming”', parent: a.id, kind: 'text', status: 'trying', text: 'Slow wave through the arm, follow the vocal glide.', tags: ['styling'] });
        p.newIdea({ title: 'Chorus: sugar push with hold', kind: 'text', status: 'idea', text: 'Hold on 3 to hit the “stop” in the music, then double-time 5&6.', tags: ['musicality'], links: [{ type: 'lyrics', from: { line: 5, word: 0 }, to: { line: 6, word: 4 }, quote: 'Send me your midnight signals Every pulse a little louder' }] });
        p.newIdea({ title: 'Bridge in 3/4 – waltz feel', kind: 'text', status: 'idea', text: 'Change to rolling turns that breathe with the 3/4 bridge.', links: [{ type: 'time', start: 70, end: 85 }] });
        await p.commit('Example content');
      });
    }

    await refresh();
    return modal({
      title: '💃 Choreo Helper – projects', body, wide: true,
      buttons: required && !app.project ? [] : [{ label: 'Close', value: null }],
      onOpen: (dlg, close) => {
        closeFn = close;
        dlg.classList.add('browser-dlg');
        if (required && !app.project) dlg.querySelector('.modal-head button').hidden = true;
        dlg.addEventListener('cancel', (e) => { if (required && !app.project) { e.stopImmediatePropagation(); e.preventDefault(); } }, true);
      },
    });
  }

  /** today's date on this computer (local time) as YYYYMMDD */
  function localDateStamp(d = new Date()) {
    return String(d.getFullYear()) + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
  }

  /** default file name for a saved bundle: <name>.choreo.<YYYYMMDD>.zip */
  const defaultZipName = (name) => `${name}${CH.cloud.SUFFIX.replace(/\.zip$/, '')}.${localDateStamp()}.zip`;

  /** clean a user-edited file name; always ends in .zip */
  function cleanZipName(s, fallback) {
    s = String(s || '').trim().replace(/[\\/:*?"<>|]+/g, '_');
    if (!s || s === '.zip') s = fallback;
    return /\.zip$/i.test(s) ? s : s + '.zip';
  }

  /** options dialog; with `filename` an editable file name field is shown (local saves) */
  async function exportOptions(name, filename) {
    const hist = h('input', { type: 'checkbox', checked: true });
    const large = h('input', { type: 'checkbox', checked: true });
    const file = filename ? h('input', { type: 'text', value: filename, spellcheck: false }) : null;
    return modal({ title: 'Save “' + name + '” as .zip',
      body: h('div.form',
        file ? h('label.field', h('span', 'File name – the date suffix (.YYYYMMDD) can be edited or removed'), file) : null,
        h('label', hist, ' include version history (.git)'), h('label', large, ' include large media (song file, big videos)')),
      buttons: [{ label: 'Cancel', value: null }, { label: 'Save .zip', primary: true, value: () => ({ history: hist.checked, large: large.checked, filename: file && cleanZipName(file.value, filename) }) }],
      onOpen: () => { if (file) { file.focus(); file.setSelectionRange(0, file.value.length - 4); } } });
  }

  /** write a bundle to a file chosen on this computer (browser "Save as" dialog where available) */
  async function saveBlob(blob, filename) {
    if (typeof window.showSaveFilePicker === 'function') {
      try {
        const fh = await window.showSaveFilePicker({
          suggestedName: filename, id: 'choreo-zip', startIn: 'documents',
          types: [{ description: 'Choreo Helper project (.zip)', accept: { 'application/zip': ['.zip'] } }],
        });
        const w = await fh.createWritable();
        await w.write(blob);
        await w.close();
        toast(`Saved “${fh.name}”`, 'ok');
        return;
      } catch (e) {
        if (e && e.name === 'AbortError') return;
        console.warn('save picker failed, falling back to a download', e);
      }
    }
    download(blob, filename);
  }

  /** save a project as <name>.choreo.<YYYYMMDD>.zip (default: the open project) */
  async function saveZip(ws, dir, name) {
    if (!ws) {
      if (!app.project) return;
      await app.project.flush();
      ws = app.ws; dir = app.project.dir; name = slugify(app.project.meta.title);
    }
    const opts = await exportOptions(name, defaultZipName(name));
    if (!opts) return;
    await saveBlob(await CH.Project.exportDir(ws, dir, name, opts), opts.filename);
  }

  const EXAMPLE_LYRICS = `[Intro | lines=2]
{5}<#walk in from opposite sides> {+1:7}<+hey!>

[Verse 1]
{1}City lights are {5}humming
Underneath my window pane
Every street is running
Through the static and the rain

[Chorus]
Send me your midnight signals
Every pulse a little louder
Send me your midnight signals
I'm dancing on the {5~4}wire

[Verse 2]
Neon letters flicker
Spelling out a name I know
Footsteps getting quicker
Tell me where the signals go

[Bridge | meter=3/4 beats=6 verse=4]
Slow now, the city is sleeping
Slow now, the stars are keeping
Time with the beat of my heart
Time with the beat of my heart

[Chorus | repeat=2]
Send me your midnight signals
Every pulse a little louder
Send me your midnight signals
I'm dancing on the wire

[Outro | lines=4]
`;

  async function settings() {
    const a = CH.settings.get('author') || {};
    const name = h('input', { type: 'text', value: a.name || '', placeholder: 'Your name' });
    const email = h('input', { type: 'email', value: a.email || '', placeholder: 'you@example.com (optional)' });
    const auto = h('input', { type: 'number', min: 0, max: 240, value: CH.settings.get('autoCommitMinutes') });
    const theme = h('select', ['auto', 'light', 'dark'].map((t) => h('option', { value: t, selected: CH.settings.get('theme') === t }, t)));
    const dbx = h('input', { type: 'password', value: CH.settings.get('dropboxToken') || '', placeholder: 'Dropbox access token', autocomplete: 'off' });
    const gd = h('input', { type: 'password', value: CH.settings.get('gdriveToken') || '', placeholder: 'Google OAuth access token', autocomplete: 'off' });
    const res = await modal({
      title: 'Settings', wide: true,
      body: h('div.form',
        h('h3', 'History'),
        h('div.grid2', h('label.field', h('span', 'Your name (shown in the history)'), name), h('label.field', h('span', 'E-mail (optional)'), email)),
        h('label.field', h('span', 'Automatic snapshot every N minutes of work (0 = off)'), auto),
        h('h3', 'Appearance'),
        h('label.field', h('span', 'Theme'), theme),
        h('h3', 'Cloud (optional)'),
        h('p.muted.small', 'Easiest: store your project folders inside your Dropbox / Google Drive / OneDrive desktop-sync folder – everything (including history) syncs automatically. For direct upload/download of project bundles, paste an access token below (stored only in this browser). See README.md for how to get one.'),
        h('label.field', h('span', 'Dropbox access token'), dbx),
        h('label.field', h('span', 'Google Drive access token (expires after ~1 hour)'), gd)),
      buttons: [{ label: 'Cancel', value: false }, { label: 'Save', primary: true, value: true }],
    });
    if (!res) return;
    CH.settings.set('author', { name: name.value.trim(), email: email.value.trim() });
    CH.settings.set('autoCommitMinutes', Math.max(0, parseInt(auto.value, 10) || 0));
    CH.settings.set('theme', theme.value);
    CH.settings.set('dropboxToken', dbx.value.trim());
    CH.settings.set('gdriveToken', gd.value.trim());
    app.applyTheme();
    toast('Settings saved');
  }

  async function projectSettings() {
    const p = app.project;
    if (!p) return;
    const m = p.meta;
    const f = (label, value, attrs = {}) => { const i = h('input', Object.assign({ type: 'text', value: value ?? '' }, attrs)); return [h('label.field', h('span', label), i), i]; };
    const [tF, t] = f('Title', m.title);
    const [dF, d] = f('Dance style', m.dance);
    const [stF, st] = f('Song title', m.song.title);
    const [saF, sa] = f('Artist', m.song.artist);
    const notes = h('textarea', { rows: 5 }, m.notes || '');
    const ok = await modal({ title: 'Project details', body: h('div.form', h('div.grid2', tF, dF, stF, saF), h('label.field', h('span', 'Notes'), notes),
      h('p.muted.small', 'Stored in ', h('code', (app.ws.kind === 'folder' ? app.ws.name : '') + p.dir + '/project.yaml'))),
      buttons: [{ label: 'Cancel', value: false }, { label: 'Save', primary: true, value: true }] });
    if (!ok) return;
    Object.assign(m, { title: t.value.trim() || m.title, dance: d.value.trim(), notes: notes.value });
    Object.assign(m.song, { title: st.value.trim(), artist: sa.value.trim() });
    p.touch('meta');
  }

  return { init, open, settings, projectSettings, saveZip };
})();
