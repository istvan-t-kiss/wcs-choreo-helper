/* Project browser (workspace, local projects, import/export, cloud) and settings dialog. */
'use strict';

CH.browser = (() => {
  const { h, $, $$, fmtDate, toast, modal, prompt, confirm, pickFile, download, slugify } = CH.util;
  let app;

  function init(_app) { app = _app; }

  async function open({ required = false } = {}) {
    let closeFn;
    const body = h('div.browser');

    async function refresh() {
      body.innerHTML = '';
      const ws = app.ws;
      // --- workspace ---
      const wsBox = h('div.ws-box');
      if (ws) {
        wsBox.append(h('div', h('span.muted', 'Workspace: '),
          h('strong', ws.kind === 'folder' ? '📁 ' + ws.name : '🗄 Browser storage'),
          h('span.muted.small', ws.kind === 'folder'
            ? ' – projects are normal folders with YAML/text files and a git repository'
            : ' – stored inside this browser; use Export to back up or move projects')));
      } else wsBox.append(h('p', 'Choose where your choreography projects are stored:'));
      const wsBtns = h('div.row');
      if (CH.fs.supportsFolder()) {
        wsBtns.append(h('button' + (ws ? '' : '.primary'), { on: { click: async () => {
          try { await app.setWorkspace(await CH.fs.pickFolderWorkspace()); refresh(); } catch (e) { if (e.name !== 'AbortError') toast(e.message, 'error'); }
        } } }, ws && ws.kind === 'folder' ? '📁 Choose another folder…' : '📁 Choose workspace folder…'));
        const saved = await CH.fs.restoreFolderWorkspace(false).catch(() => null);
        if (saved && saved.needsPermission) {
          wsBtns.append(h('button.primary', { on: { click: async () => {
            const w = await CH.fs.restoreFolderWorkspace(true);
            if (w && !w.needsPermission) { await app.setWorkspace(w); refresh(); }
          } } }, `🔓 Re-open “${saved.name}”`));
        }
      }
      if (!ws || ws.kind !== 'browser') {
        wsBtns.append(h('button', { on: { click: async () => { await app.setWorkspace(await CH.fs.openBrowserWorkspace()); refresh(); } } }, '🗄 Use browser storage'));
      }
      if (!CH.fs.supportsFolder()) wsBtns.append(h('span.muted.small', 'Folder workspaces need Chrome, Edge, Brave or Opera. This browser stores projects internally.'));
      wsBox.append(wsBtns);
      body.append(wsBox);
      if (!ws) return;

      // --- projects ---
      const projects = await CH.Project.list(ws);
      body.append(h('div.row.browser-actions',
        h('button.primary', { on: { click: newProject } }, '＋ New project'),
        h('button', { on: { click: importProject } }, '⬆ Import .zip…'),
        h('button.ghost', { on: { click: async () => { await createExample(); } } }, '✨ Example project')));
      const tbl = h('div.project-list');
      if (!projects.length) tbl.append(h('p.muted', 'No projects in this workspace yet.'));
      for (const pr of projects) {
        const isOpen = app.project && app.project.id === pr.id;
        tbl.append(h('div.project-row' + (isOpen ? '.open' : ''),
          h('div.grow', { on: { dblclick: () => openProject(pr.id) } },
            h('strong', pr.title), isOpen ? h('span.chip.small.ok', 'open') : null,
            h('div.muted.small', [pr.song && (pr.song.title || pr.song.artist) ? `🎵 ${[pr.song.title, pr.song.artist].filter(Boolean).join(' – ')} · ` : '', pr.dance ? pr.dance + ' · ' : '', 'updated ' + fmtDate(pr.updated), ' · ', h('code', pr.id)])),
          h('div.row',
            h('button.small.primary', { on: { click: () => openProject(pr.id) } }, 'Open'),
            h('button.small.ghost', { title: 'Download as .zip (with history)', on: { click: () => exportProject(pr.id) } }, '⬇ Export'),
            cloudReady() ? h('button.small.ghost', { title: 'Upload to cloud', on: { click: () => uploadProject(pr.id) } }, '☁ Upload') : null,
            h('button.small.ghost', { on: { click: async () => {
              const t = await prompt('Duplicate project', 'Title of the copy', pr.title + ' (copy)');
              if (!t) return;
              await app.closeProject();
              await CH.Project.duplicate(ws, pr.id, t); refresh();
            } } }, '⧉ Duplicate'),
            h('button.small.ghost.danger', { on: { click: async () => {
              if (!(await confirm('Delete project', `Delete “${pr.title}” and its whole history from this workspace? This cannot be undone. (Export it first if unsure.)`, 'Delete', true))) return;
              if (app.project && app.project.id === pr.id) await app.closeProject();
              await CH.Project.remove(ws, pr.id); refresh();
            } } }, '🗑'))));
      }
      body.append(tbl);

      // --- cloud ---
      body.append(h('h3', '☁ Cloud'));
      const cloudBox = h('div.cloud-box');
      body.append(cloudBox);
      const configured = CH.cloud.providers.filter((p) => p.token());
      if (!configured.length) {
        cloudBox.append(h('p.muted.small', 'Tip: the simplest cloud backup is to choose a workspace folder inside your Dropbox / Google Drive / OneDrive sync folder. ',
          'To upload / download project bundles directly, add an access token in ', h('a', { href: '#', on: { click: (e) => { e.preventDefault(); settings().then(refresh); } } }, 'Settings'), '.'));
      }
      for (const prov of configured) {
        const box = h('div.cloud-prov', h('h4', prov.label), h('p.muted.small', 'Loading…'));
        cloudBox.append(box);
        prov.list().then((files) => {
          box.lastChild.remove();
          if (!files.length) box.append(h('p.muted.small', 'No project bundles yet. Use “☁ Upload” on a project.'));
          for (const f of files) {
            box.append(h('div.project-row',
              h('div.grow', h('strong', f.name.replace(CH.cloud.SUFFIX, '')), h('div.muted.small', `${fmtDate(f.modified)} · ${(f.size / 1024 / 1024).toFixed(1)} MB`)),
              h('div.row',
                h('button.small', { on: { click: async () => {
                  toast('Downloading…');
                  try {
                    const blob = await prov.download(f);
                    const id = await importBlob(blob, f.name.replace(CH.cloud.SUFFIX, ''));
                    if (id) { toast('Downloaded'); refresh(); }
                  } catch (e) { toast(e.message, 'error', 8000); }
                } } }, '⬇ Download'),
                h('button.small.ghost.danger', { on: { click: async () => {
                  if (!(await confirm('Delete from ' + prov.label, `Delete ${f.name} from ${prov.label}?`, 'Delete', true))) return;
                  try { await prov.remove(f); refresh(); } catch (e) { toast(e.message, 'error', 8000); }
                } } }, '🗑'))));
          }
        }).catch((e) => { box.lastChild.textContent = '⚠ ' + e.message; box.lastChild.className = 'warn small'; });
      }
    }

    const cloudReady = () => CH.cloud.providers.some((p) => p.token());

    async function openProject(id) {
      await app.openProject(id);
      closeFn && closeFn(true);
    }

    async function newProject() {
      const title = h('input', { type: 'text', placeholder: 'e.g. Showcase 2027 – “Song title”' });
      const url = h('input', { type: 'url', placeholder: 'optional: YouTube / Spotify / audio link' });
      const lyr = h('textarea', { rows: 8, placeholder: 'optional: paste the lyrics (you can also do it later)' });
      const res = await modal({
        title: 'New choreography project',
        body: h('div.form', h('label.field', h('span', 'Title'), title), h('label.field', h('span', 'Song link'), url), h('label.field', h('span', 'Lyrics'), lyr)),
        buttons: [{ label: 'Cancel', value: null }, { label: 'Create', primary: true, value: () => ({ title: title.value.trim() || 'Untitled choreography', url: url.value.trim(), lyrics: lyr.value }) }],
        onOpen: () => title.focus(),
      });
      if (!res) return;
      await app.closeProject();
      const p = await CH.Project.create(app.ws, { title: res.title, lyrics: res.lyrics, song: { source: CH.players.parseSource(res.url) } });
      await openProject(p.id);
    }

    async function importBlob(blob, hint) {
      const projects = await CH.Project.list(app.ws);
      const existing = projects.find((p) => p.id === slugify(hint));
      if (existing) {
        const choice = await modal({ title: 'Project exists', body: h('p', `A project “${existing.title}” (${existing.id}) already exists in this workspace.`),
          buttons: [{ label: 'Cancel', value: null }, { label: 'Import as copy', value: 'copy' }, { label: 'Replace it', danger: true, value: 'replace' }] });
        if (!choice) return null;
        if (choice === 'replace') {
          if (app.project && app.project.id === existing.id) await app.closeProject();
          await CH.Project.remove(app.ws, existing.id);
        }
      }
      return CH.Project.importZip(app.ws, blob, hint);
    }

    async function importProject() {
      const f = await pickFile('.zip,application/zip');
      if (!f) return;
      try {
        const id = await importBlob(f, f.name.replace(/\.choreo\.zip$|\.zip$/i, ''));
        if (id) { toast('Imported ' + id); refresh(); }
      } catch (e) { toast('Import failed: ' + e.message, 'error', 8000); }
    }

    async function exportOptions(id) {
      const hist = h('input', { type: 'checkbox', checked: true });
      const large = h('input', { type: 'checkbox', checked: true });
      return modal({ title: 'Export ' + id,
        body: h('div.form', h('label', hist, ' include version history (.git)'), h('label', large, ' include large media (song file, big videos)')),
        buttons: [{ label: 'Cancel', value: null }, { label: 'Export', primary: true, value: () => ({ history: hist.checked, large: large.checked }) }] });
    }

    async function exportProject(id) {
      const opts = await exportOptions(id);
      if (!opts) return;
      if (app.project && app.project.id === id) await app.project.flush();
      const blob = await CH.Project.exportZip(app.ws, id, opts);
      download(blob, id + CH.cloud.SUFFIX);
    }

    async function uploadProject(id) {
      const provs = CH.cloud.providers.filter((p) => p.token());
      let prov = provs[0];
      if (provs.length > 1) {
        const v = await modal({ title: 'Upload to', body: h('p', 'Choose the cloud storage'), buttons: provs.map((p) => ({ label: p.label, value: p.id })) });
        if (!v) return; prov = CH.cloud.get(v);
      }
      const opts = await exportOptions(id);
      if (!opts) return;
      if (app.project && app.project.id === id) await app.project.commit('Before cloud upload');
      toast('Uploading to ' + prov.label + '…');
      try { await prov.upload(id, await CH.Project.exportZip(app.ws, id, opts)); toast('Uploaded to ' + prov.label, 'ok'); refresh(); } catch (e) { toast(e.message, 'error', 8000); }
    }

    async function createExample() {
      await app.closeProject();
      const p = await CH.Project.create(app.ws, {
        title: 'Example – Midnight Signals',
        lyrics: EXAMPLE_LYRICS,
        song: { title: 'Midnight Signals (example)', artist: 'Placeholder', bpm: 96, offset: 2.0 },
      });
      p.meta.notes = 'This is an example project with made-up lyrics. Load any song (link or local file), set the BPM and the time of the first count, then replace the lyrics.';
      const a = p.newIdea({ title: 'Opening pose – back to back', kind: 'text', status: 'keep', text: 'Start apart, walk in on 5-6-7-8, hit the pose on the first accent.', links: [{ type: 'lyrics', from: { line: 0, word: 0 }, to: { line: 0, word: 3 }, quote: 'City lights are humming' }] });
      p.newIdea({ title: 'Arm styling on “humming”', parent: a.id, kind: 'text', status: 'trying', text: 'Slow wave through the arm, follow the vocal glide.', tags: ['styling'] });
      p.newIdea({ title: 'Chorus: sugar push with hold', kind: 'text', status: 'idea', text: 'Hold on 3 to hit the “stop” in the music, then double-time 5&6.', tags: ['musicality'], links: [{ type: 'lyrics', from: { line: 4, word: 0 }, to: { line: 5, word: 4 }, quote: 'Send me your midnight signals Every pulse a little louder' }] });
      p.newIdea({ title: 'Bridge in 3/4 – waltz feel', kind: 'text', status: 'idea', text: 'Change to rolling turns that breathe with the 3/4 bridge.', links: [{ type: 'time', start: 70, end: 85 }] });
      await p.commit('Example content');
      await openProject(p.id);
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

  const EXAMPLE_LYRICS = `[Intro | lines=2]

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
        h('p.muted.small', 'Easiest: choose a workspace folder inside your Dropbox / Google Drive desktop-sync folder – everything (including history) syncs automatically. For direct upload/download of project bundles, paste an access token below (stored only in this browser). See README.md for how to get one.'),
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

  return { init, open, settings, projectSettings };
})();
