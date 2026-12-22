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
      if (what === 'song') { reparse(); syncSongBar(); app.lyricsView.render(); return; }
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
    app.model = L.parse(p.lyrics, timingNow());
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
    attachClock(pl);
    pl.on('state', (playing) => {
      $('#btn-play').textContent = playing ? '⏸' : '▶';
      if (!playing && tempoTools.isRecording()) tempoTools.stopRecord();
    });
    pl.on('error', (code) => {
      if (code === 153 || code === 150 || code === 101) host.appendChild(h('div.warn.small', `YouTube refused to play this video here (error ${code}). Use “Open on YouTube”, a local copy of the audio, or run the app from a local web server (see README).`));
    });
    const rate = +$('#song-rate').value;
    pl.ready.then(() => { if (rate !== 1) pl.setRate(rate); });
  }

  // ---------------- playback clock ----------------
  // Players report their position irregularly (an <audio> element only ~4×/s, Spotify ~1×/s).
  // The clock below runs on every animation frame: it extrapolates from the last known position
  // with the playback rate, follows players that can be asked at any time (local files, YouTube)
  // every frame, slews gently towards each new report and only jumps on a real seek. The count
  // highlight and the metronome both follow this one clock.
  const clock = {
    base: 0, at: 0, playing: false, rate: 1,
    now() { return this.playing ? this.base + ((performance.now() - this.at) / 1000) * this.rate : this.base; },
    set(t) { this.base = t; this.at = performance.now(); },
    report(t) {
      if (t == null || isNaN(t)) return;
      if (!this.playing) { this.set(t); return; }
      const pred = this.now(), err = t - pred;
      if (Math.abs(err) > 0.25) this.set(t); // seek, stall or buffering: jump
      else { this.base = pred + err * 0.12; this.at = performance.now(); } // smooth out jitter
    },
  };
  app.clock = clock;

  let lastTimeShown = -1, lastFrameT = null;
  function onTime(t) {
    if (Math.abs(t - lastTimeShown) >= 0.05) {
      $('#song-time').textContent = fmtTime(t) + (app.player && app.player.duration() ? ' / ' + fmtTime(app.player.duration(), 0) : '');
      lastTimeShown = t;
      showLocalTempo(t);
    }
    app.lyricsView.setTime(t);
  }
  (function frame() {
    requestAnimationFrame(frame);
    const pl = app.player;
    if (!pl) return;
    if (clock.playing && pl.liveTime) clock.report(pl.time());
    const t = clock.now();
    if (t !== lastFrameT) { lastFrameT = t; onTime(t); }
  })();

  app.time = () => clock.now();
  app.seek = (t, play) => {
    if (!app.player) { toast('Load a song first', 'warn'); return; }
    t = Math.max(0, t);
    app.player.seek(t);
    clock.set(t);
    metronome.reset();
    if (play) app.player.play();
  };
  app.following = () => $('#follow').checked;

  /** connect a newly created player to the clock */
  function attachClock(pl) {
    clock.playing = false;
    clock.rate = +$('#song-rate').value || 1;
    clock.set(0);
    pl.on('time', (t) => { if (!pl.liveTime || !clock.playing) clock.report(t); });
    pl.on('state', (playing) => {
      clock.set(pl.time());
      clock.playing = playing;
      metronome.reset();
    });
  }

  // ---------------- metronome ----------------
  // Clicks are scheduled ahead on the audio hardware clock (Web Audio), mapped from the song's
  // beat timeline through the playback clock – sample-accurate, no timer jitter.
  const metronome = (() => {
    let ac = null, next = null;
    function click(when, level) {
      const o = ac.createOscillator(), g = ac.createGain();
      o.frequency.value = level === 2 ? 1500 : level === 1 ? 1200 : 900;
      g.gain.setValueAtTime(0.0001, when);
      g.gain.exponentialRampToValueAtTime(0.28, when + 0.002);
      g.gain.exponentialRampToValueAtTime(0.0001, when + 0.05);
      o.connect(g).connect(ac.destination);
      o.start(when); o.stop(when + 0.06);
    }
    function tick() {
      const m = app.model;
      if (!$('#metronome').checked || !app.player || !clock.playing || !m || !m.timeline) { next = null; return; }
      if (!ac) ac = new (window.AudioContext || window.webkitAudioContext)();
      if (ac.state === 'suspended') ac.resume();
      const tl = m.timeline, now = clock.now(), ahead = 0.15 * clock.rate;
      const cur = tl.timeToBeat(now);
      if (next == null || next < cur - 1 || next > cur + 2) next = Math.max(0, Math.ceil(cur - 0.001));
      for (; next < m.totalBeats; next++) {
        const bt = tl.beatToTime(next);
        if (bt > now + ahead) break;
        if (bt < now - 0.02) continue; // already past
        const r = m.rows[L.rowIndexAt(m.rows, next)], i = next - r.startBeat;
        click(ac.currentTime + Math.max(0, (bt - now) / clock.rate), i === 0 ? 2 : i % r.beatsPerBar === 0 ? 1 : 0);
      }
    }
    setInterval(tick, 25);
    return { reset() { next = null; } };
  })();

  function syncSongBar() {
    const p = app.project; if (!p) return;
    const s = p.meta.song, mapped = !!(s.tempoMap && s.tempoMap.length);
    $('#song-bpm').value = s.bpm || '';
    $('#song-bpm').title = mapped ? 'Average tempo – this song has a tempo map (variable tempo); typing a BPM here replaces the map' : 'Tempo in beats per minute';
    $('#song-offset').value = fmtTime(count1Time(), 2);
    $('#tempo-mode').textContent = mapped ? `〰 tempo map · ${s.tempoMap.length} anchors` : '';
    $('#tempo-mode').hidden = !mapped;
    $('#btn-detect').disabled = !detectableSource();
    $('#btn-detect').title = detectableSource()
      ? 'Detect the beats and tempo (also changing tempo) from the song audio'
      : 'Beat detection needs the audio: use a local file or a direct audio link. For YouTube / Spotify / Vimeo use “Tap along” (Tempo…) or anchors (A key).';
  }
  function showLocalTempo(t) {
    const el = $('#bpm-now');
    const m = app.model, s = app.project && app.project.meta.song;
    if (!el || !m || !s || !(s.tempoMap && s.tempoMap.length)) { if (el) el.textContent = ''; return; }
    const bpm = CH.tempo.bpmAt(m.timeline, t);
    el.textContent = bpm ? `♩ ${bpm.toFixed(1)}` : '';
  }

  function setSource(src) {
    app.project.meta.song.source = src;
    app.project.touch('song');
    loadSong();
  }

  // ---------------- tempo tools ----------------
  const tempoTools = app.tempo = (() => {
    const song = () => app.project.meta.song;
    const spb = () => 60 / (song().bpm || 120);

    /** anchors of the current timing (constant tempo = anchor at count 1) */
    function anchors() {
      const s = song();
      if (s.tempoMap && s.tempoMap.length) return s.tempoMap.map((a) => ({ beat: a.beat, time: a.time }));
      return s.bpm ? [{ beat: 0, time: s.offset || 0 }] : [];
    }

    /** store anchors: 2 anchors = a constant tempo (BPM + count 1), more = a tempo map */
    function store(list, why) {
      const s = song();
      list = list.slice().sort((a, b) => a.beat - b.beat).map((a) => ({ beat: Math.round(a.beat), time: +(+a.time).toFixed(3) }));
      // drop anchors that would make time run backwards
      const clean = [];
      for (const a of list) {
        const p = clean[clean.length - 1];
        if (p && p.beat === a.beat) clean[clean.length - 1] = a;
        else if (!p || a.time > p.time + 0.05) clean.push(a);
      }
      if (clean.length >= 3) {
        const c = CH.tempo.asConstant(clean, 0.004);
        if (c) { Object.assign(s, { bpm: c.bpm, offset: c.offset }); delete s.tempoMap; }
        else {
          s.tempoMap = clean;
          const f = clean[0], l = clean[clean.length - 1];
          s.bpm = +((60 * (l.beat - f.beat)) / (l.time - f.time)).toFixed(2);
          s.offset = +(f.time - f.beat * ((l.time - f.time) / (l.beat - f.beat))).toFixed(3);
        }
      } else if (clean.length === 2) {
        const [p, q] = clean, d = (q.time - p.time) / (q.beat - p.beat);
        Object.assign(s, { bpm: +(60 / d).toFixed(2), offset: +(p.time - p.beat * d).toFixed(3) });
        delete s.tempoMap;
      } else if (clean.length === 1) {
        s.offset = +(clean[0].time - clean[0].beat * spb()).toFixed(3);
        delete s.tempoMap;
      }
      app.project.touch('song');
      metronome.reset();
      if (why) toast(why, 'ok', 4000);
    }

    function describe(k) {
      const m = app.model, r = m.rows[L.rowIndexAt(m.rows, k)];
      return `${r.section.name} line ${r.lineInVerse + 1}${r.rep ? ' (repeat)' : ''}, count ${k - r.startBeat + 1}`;
    }

    /** “count k is happening at time t” */
    function setAnchor(k, t) {
      const s = song();
      if (!s.bpm && !(s.tempoMap && s.tempoMap.length)) {
        if (k === 0) { s.offset = +t.toFixed(3); app.project.touch('song'); toast('Count 1 set – now set the BPM (or tap / detect it)', 'info'); return; }
        toast('Set a BPM first (type it, tap it or use 🎯 Detect) – then anchors refine it', 'warn', 5000);
        return;
      }
      const list = anchors().filter((a) => a.beat !== k);
      if (list.length === 1 && list[0].beat === 0 && k !== 0 && !(s.tempoMap && s.tempoMap.length)) {
        // constant tempo: an anchor at a later count refines the BPM, count 1 stays
      }
      list.push({ beat: k, time: t });
      store(list);
      const bpm = CH.tempo.bpmAt(L.parse(app.project.lyrics, timingNow()).timeline, t);
      toast(`⚓ ${describe(k)} is at ${fmtTime(t, 2)}${bpm ? ` · tempo here ${bpm.toFixed(1)} BPM` : ''}`, 'ok', 3500);
    }

    function anchorNearestNow() {
      const tl = app.model && app.model.timeline;
      const t = clock.now();
      if (!app.player) return toast('Load and play the song first', 'warn');
      const k = tl ? Math.max(0, Math.round(tl.timeToBeat(t))) : 0;
      setAnchor(k, t);
    }
    function anchorCountNow(rowIndex, beat) {
      if (!app.player) return toast('Load and play the song first', 'warn');
      setAnchor(app.model.rows[rowIndex].startBeat + beat - 1, clock.now());
    }

    /** move all counts one beat later (+1) or earlier (-1) against the music */
    function shiftBeats(d) {
      const s = song();
      if (s.tempoMap && s.tempoMap.length) { s.tempoMap = s.tempoMap.map((a) => ({ beat: a.beat - d, time: a.time })); app.project.touch('song'); }
      else if (s.bpm) { s.offset = +((s.offset || 0) + d * spb()).toFixed(3); app.project.touch('song'); }
      metronome.reset();
    }
    /** move all counts by dt seconds */
    function nudge(dt) {
      const s = song();
      if (s.tempoMap && s.tempoMap.length) s.tempoMap = s.tempoMap.map((a) => ({ beat: a.beat, time: +(a.time + dt).toFixed(3) }));
      s.offset = Math.round(((s.offset || 0) + dt) * 1000) / 1000;
      app.project.touch('song');
      metronome.reset();
    }

    // tap along: record the beats while the song plays → anchors
    let recording = null;
    function toggleRecord() {
      if (recording) return stopRecord();
      if (!app.player) return toast('Load the song first', 'warn');
      recording = [];
      document.body.classList.add('tap-recording');
      $('#btn-tap').textContent = '⏺ Tap the beat (T)';
      toast('Play the song and tap T (or the button) on every beat; press ⏺ again or pause to finish', 'info', 6000);
      if (!app.player.isPlaying()) app.player.play();
    }
    function stopRecord() {
      const taps = recording;
      recording = null;
      document.body.classList.remove('tap-recording');
      $('#btn-tap').textContent = 'Tap tempo';
      if (!taps || taps.length < 4) { toast('Too few taps – tap at least 4 beats', 'warn'); return; }
      const pts = CH.tempo.fromTaps(taps, app.model && app.model.timeline);
      const before = JSON.stringify([song().bpm, song().offset, song().tempoMap]);
      store(CH.tempo.mergeAnchors(anchors(), pts));
      app.project.commit('Tempo from tapping');
      if (before !== JSON.stringify([song().bpm, song().offset, song().tempoMap])) {
        toast(`Tempo updated from ${taps.length} taps (${describe(pts[0].beat)} … ${describe(pts[pts.length - 1].beat)})`, 'ok', 5000);
      }
    }
    function tap() {
      if (recording) { recording.push(clock.now()); $('#btn-tap').textContent = `⏺ ${recording.length} taps`; return; }
      tapTempo();
    }

    // automatic detection from the audio
    async function detect() {
      const s = song(), src = s.source;
      if (!detectableSource()) return toast('Beat detection needs a local audio/video file or a direct audio link', 'warn', 5000);
      let blob;
      try {
        if (src.kind === 'local') blob = await app.project.ws.readBlob(app.project.path(src.file), src.mime);
        else blob = await (await fetch(src.url)).blob();
      } catch (e) {
        return toast('Could not read the audio (' + e.message + '). Download the file and use “Local file…”.', 'error', 7000);
      }
      const t0 = performance.now();
      const progress = h('div.toast.info', 'Analysing the song…');
      ($('#toasts') || document.body).appendChild(progress);
      try {
        await app.project.commit('Before tempo detection');
        const bpb = CH.lyrics.parseMeter(app.project.meta.timing.meter).beatsPerBar;
        const res = await CH.tempo.detect(blob, (msg) => { progress.textContent = '🎯 ' + msg; }, { beatsPerBar: bpb });
        const fit = CH.tempo.fromBeats(res.beats, s.offset || 0);
        Object.assign(s, { bpm: fit.bpm, offset: fit.offset });
        if (fit.map) s.tempoMap = fit.map; else delete s.tempoMap;
        app.project.touch('song');
        metronome.reset();
        await app.project.commit(`Tempo detected: ${fit.map ? 'variable, ' + fit.map.length + ' anchors' : fit.bpm + ' BPM'}`);
        const range = fit.map ? (() => {
          const v = fit.map.slice(1).map((a, i) => (60 * (a.beat - fit.map[i].beat)) / (a.time - fit.map[i].time));
          return ` (${Math.min(...v).toFixed(0)}–${Math.max(...v).toFixed(0)} BPM, ${fit.map.length} anchors)`;
        })() : '';
        toast(`🎯 ${res.beats.length} beats found · ${fit.map ? 'variable tempo, average ' + fit.bpm + ' BPM' + range : 'steady ' + fit.bpm + ' BPM'} · count 1 at ${fmtTime(fit.offset, 2)}` +
          ` (${((performance.now() - t0) / 1000).toFixed(1)} s). Check it with ▶ + Click; shift with ⇠ ⇢ if count 1 is on the wrong beat.`, 'ok', 9000);
      } catch (e) {
        console.error(e);
        toast('Detection failed: ' + e.message, 'error', 7000);
      } finally { progress.remove(); }
    }

    // ---- per-line fine tuning (edits the tempo map; a steady tempo becomes a map) ----
    /** anchors including the given counts (added at their current times). The start and the end
     *  of the song are always pinned too: before the first / after the last anchor the nearest
     *  segment's tempo continues, so without them an edit would spread over the rest of the song. */
    function anchorsWith(beats) {
      const m = app.model, tl = m && m.timeline;
      const list = anchors();
      for (const b of [0, m ? m.totalBeats : null, ...beats]) if (b != null && tl && !list.some((a) => a.beat === b)) list.push({ beat: b, time: tl.beatToTime(b) });
      return list.sort((a, b) => a.beat - b.beat);
    }
    const timeOf = (list, b) => list.find((a) => a.beat === b).time;

    /** {start, end, bpm} of a row according to the current timing */
    function lineInfo(r) {
      const tl = app.model && app.model.timeline;
      if (!tl) return null;
      const start = tl.beatToTime(r.startBeat), end = tl.beatToTime(r.startBeat + r.beats);
      return { start, end, bpm: (60 * r.beats) / (end - start) };
    }

    /**
     * Set the (average) tempo of one line. keep = true: the music after the line stays where it is
     * – the next line absorbs the change; keep = false: the following lines move along, keeping
     * their own tempo. Tempo changes inside the line are scaled proportionally.
     */
    function setLineTempo(r, bpm, keep = true) {
      const m = app.model;
      if (!m || !m.timeline) return toast('Set or detect the tempo first', 'warn');
      if (!(bpm >= 20 && bpm <= 400)) return toast('Tempo must be between 20 and 400 BPM', 'warn');
      const s = r.startBeat, e = s + r.beats;
      const next = m.rows[r.index + 1];
      let list = anchorsWith([s, e, keep && next ? e + next.beats : null]);
      const Ts = timeOf(list, s), Te = timeOf(list, e);
      const D = Te - Ts, D2 = (60 * r.beats) / bpm, f = D2 / D;
      list = list.map((a) => {
        if (a.beat > s && a.beat < e) return { beat: a.beat, time: Ts + (a.time - Ts) * f };
        if (a.beat === e) return { beat: e, time: Ts + D2 };
        if (a.beat > e && !keep) return { beat: a.beat, time: a.time + (D2 - D) };
        return a;
      });
      if (keep) {
        const after = list.find((a) => a.beat > e);
        if (after && Ts + D2 > after.time - 0.08) return toast('That would leave no time for the next line – choose “later lines move along”, or adjust the next line first', 'warn', 6000);
      }
      store(list);
    }

    /** move where a line starts (dt seconds); the previous line and this line absorb it */
    function nudgeLineStart(r, dt) {
      const m = app.model;
      if (!m || !m.timeline) return toast('Set or detect the tempo first', 'warn');
      const s = r.startBeat, prev = m.rows[r.index - 1];
      const list = anchorsWith([prev ? prev.startBeat : null, s, s + r.beats]);
      const i = list.findIndex((a) => a.beat === s);
      const t = list[i].time + dt;
      if ((list[i - 1] && t < list[i - 1].time + 0.08) || (list[i + 1] && t > list[i + 1].time - 0.08)) return toast('The line cannot move further', 'warn');
      list[i] = { beat: s, time: t };
      store(list);
    }

    return { anchors, store, setAnchor, anchorNearestNow, anchorCountNow, shiftBeats, nudge, toggleRecord, stopRecord, tap, detect, describe, lineInfo, setLineTempo, nudgeLineStart, isRecording: () => !!recording };
  })();

  function timingNow() {
    const p = app.project;
    return Object.assign({}, p.meta.timing, { bpm: p.meta.song.bpm, offset: p.meta.song.offset, tempoMap: p.meta.song.tempoMap });
  }
  /** song time of count 1 of the first line (from the tempo map when there is one) */
  function count1Time() {
    const s = app.project.meta.song;
    if (s.tempoMap && s.tempoMap.length && app.model && app.model.timeline) return app.model.timeline.beatToTime(0);
    return s.offset || 0;
  }
  function detectableSource() {
    const s = app.project && app.project.meta.song.source;
    return !!s && (s.kind === 'local' || s.kind === 'url');
  }

  // tap tempo (constant BPM)
  const taps = [];
  function tapTempo() {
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
    const s = app.project.meta.song;
    if (s.tempoMap && s.tempoMap.length) { toast('This song has a tempo map – use Tempo… → Tap along to record the beats', 'info'); return; }
    s.bpm = bpm;
    app.project.touch('song');
  }

  /** Tempo dialog: overview of the anchors, detection, tap along, shifting */
  async function tempoDialog(opts = {}) {
    const p = app.project;
    if (!p) return;
    const body = h('div.form.tempo-dlg');
    let focusRow = opts.row != null ? opts.row : null;
    let anchorsOpen = false;

    /** per-line fine tuning table */
    const lineTable = () => {
      const m = app.model;
      if (!m || !m.timeline) return h('p.muted.small', 'Set the BPM, detect the tempo or tap it first – then each line can be fine-tuned here.');
      const step = +CH.settings.get('tempoStep') || 0.5;
      const keep = CH.settings.get('tempoKeep') !== false;
      const stepSel = h('select', [0.1, 0.25, 0.5, 1, 2].map((v) => h('option', { value: v, selected: v === step }, v + ' BPM')));
      stepSel.addEventListener('change', () => CH.settings.set('tempoStep', +stepSel.value));
      const keepIn = h('input', { type: 'radio', name: 'tempo-keep', checked: keep });
      const moveIn = h('input', { type: 'radio', name: 'tempo-keep', checked: !keep });
      keepIn.addEventListener('change', () => CH.settings.set('tempoKeep', true));
      moveIn.addEventListener('change', () => CH.settings.set('tempoKeep', false));
      const playingRow = (() => { const hit = L.rowAtTime(m, clock.now()); return hit ? hit.row.index : -1; })();
      const tbl = h('table.anchors.lines', h('tr', h('th', 'Line'), h('th', 'Starts at'), h('th', 'Tempo of the line')));
      for (const r of m.rows) {
        if (r.hidden) continue;
        const info = tempoTools.lineInfo(r);
        const words = (m.rowWords.get(r.index) || []).map((w) => w.text).join(' ');
        const bpmIn = h('input.num', { type: 'number', step: 0.1, min: 20, max: 400, value: info.bpm.toFixed(1), title: 'Type an exact tempo for this line' });
        const set = (bpm) => { tempoTools.setLineTempo(r, +(+bpm).toFixed(2), CH.settings.get('tempoKeep') !== false); focusRow = r.index; render(); };
        bpmIn.addEventListener('change', () => set(parseFloat(bpmIn.value)));
        const stepNow = () => +CH.settings.get('tempoStep') || 0.5;
        tbl.append(h('tr' + (r.index === focusRow ? '.focus' : '') + (r.index === playingRow ? '.playing' : ''), { dataset: { row: r.index } },
          h('td', h('span.small', `${r.section.name} · line ${r.lineInVerse + 1}${r.rep ? ' (repeat)' : ''}`), words ? h('div.muted.small', words.length > 36 ? words.slice(0, 35) + '…' : words) : null),
          h('td.nowrap',
            h('button.icon.ghost.small', { title: 'Line starts 0.02 s earlier (the previous line gets shorter)', on: { click: () => { tempoTools.nudgeLineStart(r, -0.02); focusRow = r.index; render(); } } }, '◂'),
            h('span.mono.small', fmtTime(info.start, 2)),
            h('button.icon.ghost.small', { title: 'Line starts 0.02 s later (the previous line gets longer)', on: { click: () => { tempoTools.nudgeLineStart(r, 0.02); focusRow = r.index; render(); } } }, '▸'),
            h('button.icon.ghost.small', { title: 'Play from this line', on: { click: () => app.seek(info.start, true) } }, '▶')),
          h('td.nowrap',
            h('button.small', { title: 'Slower', on: { click: () => set(info.bpm - stepNow()) } }, '−'),
            bpmIn,
            h('button.small', { title: 'Faster', on: { click: () => set(info.bpm + stepNow()) } }, '+'),
            h('span.muted.small', ' BPM'))));
      }
      return h('div',
        h('div.row.small',
          h('label', 'Step ', stepSel),
          h('span.sep'),
          h('label', { title: 'The music after the line keeps its timing; the next line becomes faster or slower to make up for it' }, keepIn, ' later lines stay in place'),
          h('label', { title: 'Everything after the line moves earlier or later, keeping its tempo' }, moveIn, ' later lines move along')),
        h('div.anchor-wrap.line-wrap', tbl));
    };

    const render = () => {
      const s = p.meta.song, mapped = !!(s.tempoMap && s.tempoMap.length);
      body.innerHTML = '';
      body.append(
        h('p', mapped
          ? h('span', '〰 ', h('strong', 'Variable tempo'), ` – a tempo map with ${s.tempoMap.length} anchors (average ${s.bpm} BPM). Between anchors the counts are spread evenly.`)
          : s.bpm ? h('span', h('strong', 'Steady tempo'), ` – ${s.bpm} BPM, count 1 at ${fmtTime(s.offset || 0, 2)}.`) : h('span', 'No tempo yet.')),
        h('div.row',
          h('button', { disabled: !detectableSource(), on: { click: async () => { await tempoTools.detect(); render(); } } }, '🎯 Detect from the audio'),
          h('button', { on: { click: () => { closeDlg(); tempoTools.toggleRecord(); } } }, '⏺ Tap along…'),
          h('button.ghost', { title: 'Counts one beat earlier against the music', on: { click: () => { tempoTools.shiftBeats(-1); render(); } } }, '⇠ 1 beat'),
          h('button.ghost', { title: 'Counts one beat later against the music', on: { click: () => { tempoTools.shiftBeats(1); render(); } } }, '1 beat ⇢')),
        h('p.muted.small', 'Refine while the song plays: press ', h('kbd', 'A'), ' when you hear a count to anchor the nearest count to that moment, or ', h('kbd', 'Ctrl'), '/', h('kbd', '⌘'),
          '+click the count that is playing. The first anchor after count 1 corrects the BPM; more anchors follow tempo changes.' +
          (detectableSource() ? '' : ' (Automatic detection needs the audio itself – a local file or a direct link; YouTube, Spotify and Vimeo do not give access to it.)')));
      body.append(h('h3', 'Fine-tune per line'), lineTable());
      const list = tempoTools.anchors();
      if (list.length) {
        const det = h('details.anchors-details', { open: anchorsOpen }, h('summary', `Anchors (${list.length}) – the points the tempo map is made of`));
        det.addEventListener('toggle', () => { anchorsOpen = det.open; });
        const tbl = h('table.anchors', h('tr', h('th', 'Count'), h('th', 'Time'), h('th', 'Tempo to next'), h('th', '')));
        list.forEach((a, i) => {
          const n = list[i + 1];
          const tIn = h('input.time', { type: 'text', value: fmtTime(a.time, 2) });
          tIn.addEventListener('change', () => {
            const t = parseTime(tIn.value);
            if (t == null) return;
            const l = tempoTools.anchors(); l[i].time = t; tempoTools.store(l); render();
          });
          tbl.append(h('tr',
            h('td', tempoTools.describe(a.beat)),
            h('td', tIn),
            h('td', n ? ((60 * (n.beat - a.beat)) / (n.time - a.time)).toFixed(1) + ' BPM' : s.bpm ? '…' : ''),
            h('td', list.length > 1 ? h('button.icon.ghost.small', { title: 'Remove this anchor', on: { click: () => { const l = tempoTools.anchors(); l.splice(i, 1); tempoTools.store(l); render(); } } }, '✕') : null)));
        });
        det.append(h('div.anchor-wrap', tbl));
        body.append(det);
      }
      if (mapped) body.append(h('div.row', h('button.ghost.small', { on: { click: () => { const s2 = p.meta.song; delete s2.tempoMap; p.touch('song'); render(); } } }, 'Use a steady tempo (average) instead')));
      // keep the edited / requested line in view
      const fr = focusRow != null ? body.querySelector(`.lines tr[data-row="${focusRow}"]`) : null;
      if (fr) requestAnimationFrame(() => fr.scrollIntoView({ block: 'nearest' }));
    };
    let closeDlg = () => {};
    render();
    await CH.util.modal({ title: '♩ Tempo', body, wide: true, onOpen: (dlg, close) => {
      closeDlg = () => close(null);
      const fr = focusRow != null ? body.querySelector(`.lines tr[data-row="${focusRow}"]`) : null;
      if (fr) fr.scrollIntoView({ block: 'center' });
    } });
  }
  app.tempoDialog = tempoDialog;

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
    $('#song-rate').addEventListener('change', (e) => {
      clock.set(clock.now());
      clock.rate = +e.target.value || 1;
      if (app.player) app.player.setRate(clock.rate);
    });
    $('#song-bpm').addEventListener('change', async (e) => {
      const s = app.project.meta.song, v = parseFloat(e.target.value) || null;
      if (s.tempoMap && s.tempoMap.length) {
        if (!(await CH.util.confirm('Replace the tempo map?', `This song has a tempo map (variable tempo). Use a steady ${v} BPM instead? (The map stays in the history.)`, 'Use steady tempo'))) { syncSongBar(); return; }
        s.offset = s.tempoMap[0].time - s.tempoMap[0].beat * (60 / (v || 120));
        delete s.tempoMap;
      }
      s.bpm = v;
      app.project.touch('song');
    });
    $('#song-offset').addEventListener('change', (e) => {
      const s = app.project.meta.song, t = parseTime(e.target.value) || 0;
      tempoTools.nudge(t - count1Time());
    });
    $('#btn-offset-now').addEventListener('click', () => tempoTools.setAnchor(0, app.time()));
    $('#btn-offset-minus').addEventListener('click', () => tempoTools.nudge(-0.02));
    $('#btn-offset-plus').addEventListener('click', () => tempoTools.nudge(0.02));
    $('#btn-shift-earlier').addEventListener('click', () => tempoTools.shiftBeats(-1));
    $('#btn-shift-later').addEventListener('click', () => tempoTools.shiftBeats(1));
    $('#btn-tap').addEventListener('click', () => tempoTools.tap());
    $('#btn-detect').addEventListener('click', () => tempoTools.detect());
    $('#btn-tempo').addEventListener('click', () => tempoDialog()); // (not the click event as options)
    $('#btn-anchor').addEventListener('click', () => tempoTools.anchorNearestNow());
    $('#follow').checked = CH.settings.get('followPlayback');
    $('#follow').addEventListener('change', (e) => CH.settings.set('followPlayback', e.target.checked));

    document.addEventListener('keydown', (e) => {
      const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) || document.activeElement.isContentEditable;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveVersion(); return; }
      if (typing || document.querySelector('dialog[open]')) return;
      if (e.code === 'Space' && app.player) { e.preventDefault(); app.player.toggle(); }
      if (e.key === 't' && app.project) tempoTools.tap();
      if (e.key === 'a' && app.project && !e.ctrlKey && !e.metaKey) tempoTools.anchorNearestNow();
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
