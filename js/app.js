/* Application controller: wires workspace, project, player and views together. */
'use strict';

(() => {
  const { $, $$, h, fmtTime, parseTime, toast, prompt, kv, debounce } = CH.util;
  const L = CH.lyrics;

  const app = CH.app = {
    ws: null, project: null, model: null, player: null,
    lyricsView: CH.lyricsView, ideasView: CH.ideasView,
    lastCommitAt: Date.now(), dirtySinceCommit: false,
  };

  // ---------------- project lifecycle ----------------
  // A project lives either in a folder the user picked on this computer (app.handle set, the
  // workspace root IS the project folder, project dir '') or – as a fallback for browsers without
  // folder access – inside the browser's storage (dir '/<id>').

  /** open a project from a workspace */
  app.openProjectAt = async (ws, dir, id, handle = null) => {
    await app.closeProject();
    const p = await CH.Project.open(ws, id, dir);
    app.ws = ws;
    app.handle = handle;
    updateLocation();
    attach(p);
    $$('dialog.browser-dlg').forEach((d) => d.close_ && d.close_(true));
    if (handle) {
      await CH.fs.addRecent(handle, p.meta.title);
      await kv.set('lastOpened', { kind: 'folder' });
    } else await kv.set('lastOpened', { kind: 'browser', id });
  };

  /** open a project kept in browser storage */
  app.openProject = async (id) => app.openProjectAt(await CH.fs.openBrowserWorkspace(), '/' + id, id);

  /**
   * Open the project in a chosen folder. Returns true when opened, or {candidates: [handles]} when
   * the folder contains several project folders (the caller lets the user pick one), or false.
   * `request` asks for permission again (must run inside a click handler).
   */
  app.openFolder = async (handle, { request = true } = {}) => {
    if (!(await CH.fs.ensurePermission(handle, request))) { toast(`No permission to use the folder “${handle.name}”`, 'warn'); return false; }
    if (await CH.fs.hasEntry(handle, 'project.yaml')) {
      await app.openProjectAt(CH.fs.folderWorkspace(handle), '', handle.name, handle);
      return true;
    }
    const subs = await CH.fs.projectSubfolders(handle);
    if (subs.length === 1) return app.openFolder(subs[0], { request: false });
    if (subs.length) return { candidates: subs };
    toast(`“${handle.name}” does not contain a Choreo Helper project (no project.yaml)`, 'warn', 5000);
    return false;
  };

  /**
   * Let the user choose where a (new or copied) project is stored. An empty folder is used as it
   * is; in a non-empty folder a new sub-folder named after the project is created.
   * Returns the project folder handle, or null when cancelled.
   */
  app.chooseProjectFolder = async (title, purpose = 'Store the project') => {
    let dir;
    try { dir = await CH.fs.pickFolder(); } catch (e) { if (e.name === 'AbortError') return null; throw e; }
    if (!(await CH.fs.ensurePermission(dir, true))) { toast('No write permission for that folder', 'error'); return null; }
    if (await CH.fs.isEmptyDir(dir)) return dir;
    if (await CH.fs.hasEntry(dir, 'project.yaml')) {
      await CH.util.modal({ title: purpose, body: h('p', `“${dir.name}” already contains a project. Choose an empty folder, or the folder in which a new project folder should be created.`) });
      return null;
    }
    const base = CH.util.slugify(title);
    let name = base, i = 2;
    while (await CH.fs.hasEntry(dir, name)) name = base + '-' + i++;
    const ok = await CH.util.confirm(purpose, `The folder “${dir.name}” is not empty, so the project will be stored in a new folder “${dir.name}/${name}”.`, 'Create folder');
    return ok ? dir.getDirectoryHandle(name, { create: true }) : null;
  };

  /** Save the current project (files, media and history) to another folder and continue there. */
  app.saveAs = async () => {
    const p = app.project;
    if (!p) return;
    if (!CH.fs.supportsFolder()) return CH.browser.saveZip();
    const handle = await app.chooseProjectFolder(p.meta.title, 'Save project as');
    if (!handle) return;
    if (app.handle && (await handle.isSameEntry(app.handle))) return toast('That is the current project folder', 'info');
    await p.commit('Before “save as”');
    toast('Copying the project…', 'info', 2000);
    const dst = CH.fs.folderWorkspace(handle);
    const n = await CH.Project.copyProject(app.ws, p.dir, dst, '');
    await app.openProjectAt(dst, '', handle.name, handle);
    toast(`Saved ${n} files to “${handle.name}” – you are now working there`, 'ok', 5000);
  };

  function updateLocation() {
    const el = $('#project-location');
    if (!el) return;
    if (app.handle) { el.textContent = '📁 ' + app.handle.name; el.title = 'Project folder on this computer: ' + app.handle.name + ' (all files, media and history are stored there)'; }
    else { el.textContent = '🗄 in browser'; el.title = 'Stored inside this browser – use “Save as…” to store it in a folder (or as a .zip)'; }
  }

  app.closeProject = async () => {
    const p = app.project;
    if (!p) return;
    try {
      await p.flush();
      if (app.dirtySinceCommit) await p.vcs.commitAll('Autosave');
    } catch (e) { console.warn(e); }
    app.ideasView.stopPlayers();
    destroyPlayer();
    p.dispose();
    app.project = null;
    document.body.classList.add('no-project');
  };

  /** re-read files after git operations changed them on disk */
  app.reloadProject = async () => {
    const p = app.project;
    if (!p) return;
    const prevSource = JSON.stringify(p.meta.song.source);
    p._save.cancel();
    await p.load();
    app.dirtySinceCommit = false;
    reparse();
    renderAll();
    if (JSON.stringify(p.meta.song.source) !== prevSource) loadSong();
    updateBranch();
  };

  function attach(p) {
    app.project = p;
    app.dirtySinceCommit = false;
    app.lastCommitAt = Date.now();
    document.body.classList.remove('no-project');
    document.title = p.meta.title + ' – Choreo Helper';
    p.on('change', (what) => {
      app.dirtySinceCommit = true;
      setStatus('unsaved');
      if (what === 'meta') { $('#project-title').value = p.meta.title; document.title = p.meta.title + ' – Choreo Helper'; syncSongBar(); return; }
      if (what === 'song') { syncSongBar(); reparse(); app.lyricsView.render(); return; }
      reparse();
      if (what === 'lyrics-text') { app.ideasView.render(); return; }
      if (what !== 'ideas') app.lyricsView.render();
      if (what === 'ideas' || what === 'lyrics') { app.ideasView.render(); if (what === 'ideas') app.lyricsView.render(); }
    });
    p.on('saved', () => setStatus(p.dirty ? 'unsaved' : 'saved'));
    p.on('committed', () => { app.dirtySinceCommit = false; app.lastCommitAt = Date.now(); updateBranch(); });
    p.on('error', (e) => { setStatus('error'); toast('Saving failed: ' + e.message, 'error', 8000); });
    $('#project-title').value = p.meta.title;
    reparse();
    renderAll();
    loadSong();
    updateBranch();
    setStatus('saved');
  }

  function reparse() {
    const p = app.project;
    const timing = Object.assign({}, p.meta.timing, { bpm: p.meta.song.bpm, offset: p.meta.song.offset });
    app.model = L.parse(p.lyrics, timing);
    relocateLinks();
  }

  /** keep lyric links valid when lyrics are edited: re-find the quoted words, or mark as stale */
  function relocateLinks() {
    const m = app.model, p = app.project;
    const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim();
    // word-level lists: the original lyrics (quotes leave additions out) and everything (for links
    // that cover only additions); a multi-word addition "<+oh oh>" contributes one entry per word
    const flatOrig = [], flatAll = [];
    for (const l of m.lines) for (const w of l.words) {
      for (const t of norm(w.text).split(' ').filter(Boolean)) {
        const e = { line: l.n, word: w.idx, t };
        flatAll.push(e);
        if (!w.kind) flatOrig.push(e);
      }
    }
    const search = (flat, q, near) => {
      let best = -1, bestDist = Infinity;
      for (let i = 0; i + q.length <= flat.length; i++) {
        let ok = true;
        for (let k = 0; k < q.length; k++) if (flat[i + k].t !== q[k]) { ok = false; break; }
        if (ok) { const d = Math.abs(flat[i].line - near); if (d < bestDist) { best = i; bestDist = d; } }
      }
      return best;
    };
    let changed = false;
    for (const idea of p.ideas) for (const ln of idea.links || []) {
      if (ln.type !== 'lyrics' || !ln.from) continue;
      const cur = norm(L.rangeText(m, ln.from, ln.to));
      const want = norm(ln.quote);
      if (cur && cur === want) { if (ln.stale) { delete ln.stale; changed = true; } continue; }
      const q = want.split(' ').filter(Boolean);
      let flat = flatOrig, best = search(flatOrig, q, ln.from.line);
      if (best < 0) { flat = flatAll; best = search(flatAll, q, ln.from.line); }
      if (best >= 0 && q.length) {
        ln.from = { line: flat[best].line, word: flat[best].word };
        ln.to = { line: flat[best + q.length - 1].line, word: flat[best + q.length - 1].word };
        delete ln.stale;
      } else ln.stale = true;
      changed = true;
    }
    if (changed) { p.dirty = true; p._save(); }
  }

  function renderAll() {
    app.lyricsView.render();
    app.ideasView.render();
    syncSongBar();
  }

  function setStatus(s) {
    const el = $('#save-status');
    el.textContent = { saved: '✓ saved', unsaved: '● editing…', error: '⚠ not saved' }[s] || '';
    el.className = 'small ' + (s === 'error' ? 'warn' : 'muted');
  }

  async function updateBranch() {
    if (!app.project) return;
    const b = await app.project.vcs.currentBranch().catch(() => null);
    const chip = $('#branch-chip');
    chip.textContent = b ? '⑂ ' + b : '';
    chip.hidden = !b || b === 'main';
  }

  // ---------------- song / player ----------------
  function destroyPlayer() {
    if (app.player) { app.player.destroy(); app.player = null; }
    $('#btn-play').textContent = '▶';
  }

  async function loadSong() {
    destroyPlayer();
    const s = app.project && app.project.meta.song.source;
    const host = $('#song-player');
    host.innerHTML = '';
    $('#song-url').value = s && s.url ? s.url : '';
    $('#song-label').textContent = s ? (s.kind === 'local' ? '📁 ' + (s.name || s.file) : s.kind) : 'no song selected';
    if (!s) { host.appendChild(h('div.muted.small.placeholder', 'Load a song to play along – counts will light up in the lyrics once the BPM and the first count are set.')); return; }
    const src = Object.assign({}, s);
    if (s.kind === 'local') {
      try { src.blobUrl = await app.project.mediaUrl(s.file, s.mime); } catch (e) {
        host.appendChild(h('div.warn', `Song file ${s.file} is missing from the project folder. Choose it again with “Local file…”.`));
        return;
      }
    }
    const pl = app.player = CH.players.create(host, src, {});
    pl.on('time', (t) => onTime(t));
    pl.on('state', (playing) => { $('#btn-play').textContent = playing ? '⏸' : '▶'; if (!playing) metronome.stop(); });
    pl.on('error', (code) => {
      if (code === 153 || code === 150 || code === 101) host.appendChild(h('div.warn.small', `YouTube refused to play this video here (error ${code}). Use “Open on YouTube”, a local copy of the audio, or run the app from a local web server (see README).`));
    });
    const rate = +$('#song-rate').value;
    pl.ready.then(() => { if (rate !== 1) pl.setRate(rate); });
  }

  let lastTimeShown = -1;
  function onTime(t) {
    if (Math.abs(t - lastTimeShown) >= 0.05) { $('#song-time').textContent = fmtTime(t) + (app.player && app.player.duration() ? ' / ' + fmtTime(app.player.duration(), 0) : ''); lastTimeShown = t; }
    app.lyricsView.setTime(t);
    metronome.onTime(t);
  }

  app.time = () => (app.player ? app.player.time() : 0);
  app.seek = (t, play) => {
    if (!app.player) { toast('Load a song first', 'warn'); return; }
    app.player.seek(Math.max(0, t));
    if (play) app.player.play();
    onTime(t);
  };
  app.following = () => $('#follow').checked;

  function syncSongBar() {
    const p = app.project; if (!p) return;
    $('#song-bpm').value = p.meta.song.bpm || '';
    $('#song-offset').value = fmtTime(p.meta.song.offset || 0, 2);
  }

  function setSource(src) {
    app.project.meta.song.source = src;
    app.project.touch('song');
    loadSong();
  }

  // tap tempo
  const taps = [];
  function tap() {
    const now = performance.now();
    if (taps.length && now - taps[taps.length - 1] > 2500) taps.length = 0;
    taps.push(now);
    if (taps.length > 12) taps.shift();
    const btn = $('#btn-tap');
    if (taps.length < 3) { btn.textContent = 'Tap… ' + taps.length; return; }
    const intervals = taps.slice(1).map((t, i) => t - taps[i]);
    const avg = intervals.reduce((a, b) => a + b, 0) / intervals.length;
    const bpm = Math.round((60000 / avg) * 10) / 10;
    btn.textContent = 'Tap ' + bpm;
    app.project.meta.song.bpm = bpm;
    app.project.touch('song');
  }

  // metronome (WebAudio click on every beat while playing)
  const metronome = (() => {
    let ctx = null, lastKey = null;
    return {
      onTime(t) {
        if (!$('#metronome').checked || !app.player || !app.player.isPlaying() || !app.model) return;
        const hit = L.rowAtTime(app.model, t);
        if (!hit) return;
        const key = hit.row.index + ':' + hit.beat;
        if (key === lastKey) return;
        lastKey = key;
        ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
        const o = ctx.createOscillator(), g = ctx.createGain();
        const accent = (hit.beat - 1) % hit.row.beatsPerBar === 0;
        o.frequency.value = hit.beat === 1 ? 1500 : accent ? 1200 : 900;
        g.gain.setValueAtTime(0.25, ctx.currentTime);
        g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.05);
        o.connect(g).connect(ctx.destination);
        o.start(); o.stop(ctx.currentTime + 0.06);
      },
      stop() { lastKey = null; },
    };
  })();

  // ---------------- auto snapshots ----------------
  setInterval(async () => {
    const p = app.project, mins = CH.settings.get('autoCommitMinutes');
    if (!p || !mins || !app.dirtySinceCommit) return;
    if (Date.now() - app.lastCommitAt < mins * 60000) return;
    try { if (await p.commit('Autosave')) toast('Auto-snapshot saved', 'info', 1500); else app.dirtySinceCommit = false; } catch (e) { console.warn(e); }
  }, 30000);

  document.addEventListener('visibilitychange', () => { if (document.hidden && app.project) app.project.flush().catch(() => {}); });
  window.addEventListener('beforeunload', (e) => {
    if (app.project && app.project.dirty) { app.project.flush(); e.preventDefault(); e.returnValue = ''; }
  });

  // ---------------- theme ----------------
  app.applyTheme = () => {
    const t = CH.settings.get('theme');
    document.documentElement.dataset.theme = t === 'auto' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : t;
  };

  // ---------------- UI wiring ----------------
  function wire() {
    $('#btn-projects').addEventListener('click', () => CH.browser.open());
    $('#btn-settings').addEventListener('click', () => CH.browser.settings());
    $('#btn-project-settings').addEventListener('click', () => CH.browser.projectSettings());
    $('#btn-history').addEventListener('click', () => CH.historyView.open());
    const saveVersion = async () => {
      if (!app.project) return;
      const m = await prompt('Save version', 'Describe this version (shows up in the history)', '', { placeholder: 'e.g. verse 1 choreography drafted' });
      if (m == null) return;
      const oid = await app.project.commit(m || 'Saved version');
      toast(oid ? 'Version saved' : 'Nothing changed since the last version', oid ? 'ok' : 'info');
    };
    $('#btn-save-version').addEventListener('click', saveVersion);
    $('#btn-save-as').addEventListener('click', () => app.saveAs());
    $('#project-location').addEventListener('click', () => CH.browser.open());
    $('#project-title').addEventListener('change', (e) => { app.project.meta.title = e.target.value.trim() || 'Untitled'; app.project.touch('meta'); });

    $('#btn-song-load').addEventListener('click', () => {
      const s = CH.players.parseSource($('#song-url').value);
      if (!s) return toast('Paste a link to YouTube, Spotify, Vimeo or an audio/video file', 'warn');
      setSource(s);
    });
    $('#song-url').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#btn-song-load').click(); });
    $('#btn-song-file').addEventListener('click', async () => {
      const f = await CH.util.pickFile('audio/*,video/*');
      if (!f) return;
      toast('Copying the file into the project…');
      const ref = await app.project.addMedia(f);
      setSource(Object.assign({ kind: 'local' }, ref));
      if (!app.project.meta.song.title) { app.project.meta.song.title = f.name.replace(/\.\w+$/, ''); app.project.touch('meta'); }
    });
    $('#btn-toggle-video').addEventListener('click', () => {
      const hidden = document.body.classList.toggle('player-hidden');
      $('#btn-toggle-video').textContent = hidden ? '▸ Player' : '▾ Player';
    });
    $('#btn-play').addEventListener('click', () => app.player ? app.player.toggle() : toast('Load a song first', 'warn'));
    $('#btn-back').addEventListener('click', () => app.seek(app.time() - 5));
    $('#song-rate').addEventListener('change', (e) => app.player && app.player.setRate(+e.target.value));
    $('#song-bpm').addEventListener('change', (e) => { app.project.meta.song.bpm = parseFloat(e.target.value) || null; app.project.touch('song'); });
    $('#song-offset').addEventListener('change', (e) => { app.project.meta.song.offset = parseTime(e.target.value) || 0; app.project.touch('song'); });
    $('#btn-offset-now').addEventListener('click', () => { app.project.meta.song.offset = Math.round(app.time() * 100) / 100; app.project.touch('song'); });
    const nudge = (d) => { app.project.meta.song.offset = Math.round(((app.project.meta.song.offset || 0) + d) * 100) / 100; app.project.touch('song'); };
    $('#btn-offset-minus').addEventListener('click', () => nudge(-0.05));
    $('#btn-offset-plus').addEventListener('click', () => nudge(0.05));
    $('#btn-tap').addEventListener('click', tap);
    $('#follow').checked = CH.settings.get('followPlayback');
    $('#follow').addEventListener('change', (e) => CH.settings.set('followPlayback', e.target.checked));

    document.addEventListener('keydown', (e) => {
      const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) || document.activeElement.isContentEditable;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveVersion(); return; }
      if (typing || document.querySelector('dialog[open]')) return;
      if (e.code === 'Space' && app.player) { e.preventDefault(); app.player.toggle(); }
      if (e.key === 't' && app.project) tap();
    });

    // splitter
    const split = $('#splitter'), panes = $('#panes');
    const saved = parseFloat(localStorage.getItem('choreo-split') || '58');
    panes.style.setProperty('--left', saved + '%');
    split.addEventListener('pointerdown', (e) => {
      split.setPointerCapture(e.pointerId);
      const move = (ev) => {
        const r = panes.getBoundingClientRect();
        const pct = Math.min(80, Math.max(20, ((ev.clientX - r.left) / r.width) * 100));
        panes.style.setProperty('--left', pct + '%');
        localStorage.setItem('choreo-split', pct.toFixed(1));
      };
      const up = () => { split.removeEventListener('pointermove', move); split.removeEventListener('pointerup', up); };
      split.addEventListener('pointermove', move);
      split.addEventListener('pointerup', up);
    });
    // mobile tabs
    $$('#mobile-tabs button').forEach((b) => b.addEventListener('click', () => {
      $$('#mobile-tabs button').forEach((x) => x.classList.toggle('active', x === b));
      $$('.pane').forEach((p) => p.classList.toggle('mobile-active', p.id === b.dataset.pane));
    }));
    $('#lyrics-pane').classList.add('mobile-active');
    app.showIdeasPane = () => { if (matchMedia('(max-width: 800px)').matches) $('#mobile-tabs [data-pane="ideas-pane"]').click(); };
  }

  // ---------------- boot ----------------
  async function boot() {
    app.applyTheme();
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', app.applyTheme);
    CH.lyricsView.init(app);
    CH.ideasView.init(app);
    CH.historyView.init(app);
    CH.browser.init(app);
    wire();
    document.body.classList.add('no-project');

    // re-open the last project – a folder only if the browser still grants access without asking
    // (otherwise the project browser offers a one-click "Open" that asks for permission)
    const last = await kv.get('lastOpened');
    try {
      if (last && last.kind === 'folder' && CH.fs.supportsFolder()) {
        const recent = (await CH.fs.recentList())[0];
        if (recent && (await CH.fs.ensurePermission(recent.handle, false)) && (await app.openFolder(recent.handle, { request: false })) === true) return;
      } else if (last && last.kind === 'browser') {
        const bws = await CH.fs.openBrowserWorkspace();
        if (await bws.exists('/' + last.id + '/project.yaml')) { await app.openProject(last.id); return; }
      }
    } catch (e) { console.warn(e); toast('Could not open the last project: ' + e.message, 'warn'); }
    CH.browser.open({ required: true });
  }

  window.addEventListener('error', (e) => console.error(e.error || e.message));
  window.addEventListener('unhandledrejection', (e) => { console.error(e.reason); toast(String(e.reason && e.reason.message || e.reason), 'error', 6000); });
  boot();
})();
