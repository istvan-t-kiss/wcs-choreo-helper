/* Metronome: time signature, per-beat subdivisions and a sound for every beat / subdivision.
 *
 * Settings are stored with the project (project.yaml → metronome):
 *   metronome:
 *     signature: 4/4
 *     bpm: 120               # standalone tempo (following the song uses the song's tempo / map)
 *     volume: 0.8
 *     beats:                 # one entry per beat of the bar
 *       - {sub: 4, sounds: [accent]}          # sub = note value of the clicks: 2, 4, 8, 16
 *       - {sub: 8, sounds: [beep, hat]}       # one sound per click (subdivision) of the beat
 * A click value longer than the beat (e.g. a half note in 4/4) covers the following beat(s).
 *
 * It plays either along with the song (the "Click" switch – follows the song's beats, including
 * a tempo map) or standalone with its own tempo. Clicks are scheduled ahead on the audio clock.
 */
'use strict';

CH.metronome = (() => {
  const { h, $, $$, toast } = CH.util;

  const SOUNDS = [
    ['accent', 'Accent beep'], ['beep', 'Beep'], ['low', 'Low beep'], ['kick', 'Kick drum'], ['snare', 'Snare'],
    ['hat', 'Hi-hat'], ['openhat', 'Open hi-hat'], ['rim', 'Rim click'], ['clap', 'Clap'], ['cowbell', 'Cowbell'], ['silence', '— silence'],
  ];
  const SUBS = [[2, 'half', '½'], [4, 'quarter', '♩'], [8, 'eighth', '♪'], [16, 'sixteenth', '♬']];
  const subLabel = (v) => (SUBS.find((s) => s[0] === v) || SUBS[1]);

  // ---------------------------------------------------------------- configuration
  function parseSig(sig) {
    const [n, d] = String(sig || '4/4').split('/').map((x) => parseInt(x, 10));
    return { n: n > 0 && n <= 16 ? n : 4, d: [2, 4, 8, 16].includes(d) ? d : 4 };
  }
  function defaultBeat(i, d) { return { sub: d, sounds: [i === 0 ? 'accent' : 'beep'] }; }
  /** slots (clicks) of one beat for a click value v and beat unit d */
  const slotsOf = (v, d) => (v >= d ? v / d : 1);

  /** fill in / repair a stored configuration */
  function normalize(cfg, songBpm) {
    cfg = Object.assign({ signature: '4/4', volume: 0.8 }, cfg || {});
    const { n, d } = parseSig(cfg.signature);
    cfg.signature = `${n}/${d}`;
    if (!(cfg.bpm > 0)) cfg.bpm = songBpm > 0 ? Math.round(songBpm) : 120;
    const beats = Array.isArray(cfg.beats) ? cfg.beats.slice(0, n) : [];
    for (let i = 0; i < n; i++) {
      const b = Object.assign(defaultBeat(i, d), beats[i] || {});
      if (![2, 4, 8, 16].includes(+b.sub)) b.sub = d;
      b.sub = +b.sub;
      const k = slotsOf(b.sub, d);
      const s = (Array.isArray(b.sounds) ? b.sounds : []).slice(0, k);
      while (s.length < k) s.push(s.length === 0 ? (i === 0 ? 'accent' : 'beep') : 'hat');
      b.sounds = s.map((x) => (SOUNDS.some((o) => o[0] === x) ? x : 'beep'));
      beats[i] = b;
    }
    cfg.beats = beats;
    cfg.volume = Math.min(1, Math.max(0, +cfg.volume || 0));
    return cfg;
  }

  /** flat list of clicks in one bar: {beat, slot, at (in beats from bar start), sound}; beats that
   *  are covered by a longer click of an earlier beat are marked `covered` */
  function pattern(cfg) {
    const { n, d } = parseSig(cfg.signature);
    const clicks = [], covered = new Set();
    for (let i = 0; i < n; i++) {
      if (covered.has(i)) continue;
      const b = cfg.beats[i];
      if (b.sub < d) { // longer than a beat: one click, covers the following beat(s)
        for (let c = 1; c < d / b.sub && i + c < n; c++) covered.add(i + c);
        clicks.push({ beat: i, slot: 0, at: i, sound: b.sounds[0] });
        continue;
      }
      const k = slotsOf(b.sub, d);
      for (let j = 0; j < k; j++) clicks.push({ beat: i, slot: j, at: i + j / k, sound: b.sounds[j] });
    }
    return { clicks, covered, n, d };
  }

  const PRESETS = {
    classic: { label: 'Classic (accent + beeps)', make: (n, d) => Array.from({ length: n }, (_, i) => ({ sub: d, sounds: [i === 0 ? 'accent' : 'beep'] })) },
    eighths: { label: 'Beeps with eighth hi-hats', make: (n, d) => Array.from({ length: n }, (_, i) => ({ sub: Math.min(16, d * 2), sounds: [i === 0 ? 'accent' : 'beep', 'hat'] })) },
    rock: { label: 'Drums: kick 1 & 3, snare 2 & 4, eighth hats', make: (n, d) => Array.from({ length: n }, (_, i) => ({ sub: Math.min(16, d * 2), sounds: [i % 2 === 0 ? 'kick' : 'snare', 'hat'] })) },
    wcs: { label: 'West Coast Swing: snare on 2 & 4, rim on 1 & 3', make: (n, d) => Array.from({ length: n }, (_, i) => ({ sub: d, sounds: [i % 2 === 1 ? 'snare' : 'rim'] })) },
    sixteenths: { label: 'Kick on 1, sixteenth hi-hats', make: (n, d) => Array.from({ length: n }, (_, i) => ({ sub: 16, sounds: Array.from({ length: slotsOf(16, d) }, (_, j) => (j === 0 ? (i === 0 ? 'kick' : 'rim') : 'hat')) })) },
  };

  // ---------------------------------------------------------------- sounds (Web Audio, synthesized)
  let ac = null, master = null, noise = null;
  function audio() {
    if (!ac) {
      ac = new (window.AudioContext || window.webkitAudioContext)();
      master = ac.createGain();
      master.connect(ac.destination);
      noise = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
      const ch = noise.getChannelData(0);
      for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1;
    }
    if (ac.state === 'suspended') ac.resume();
    return ac;
  }
  function env(g, when, peak, decay) {
    g.gain.setValueAtTime(0.0001, when);
    g.gain.exponentialRampToValueAtTime(peak, when + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, when + decay);
  }
  function tone(when, freq, peak, decay, type = 'sine', freqEnd) {
    const o = ac.createOscillator(), g = ac.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, when);
    if (freqEnd) o.frequency.exponentialRampToValueAtTime(freqEnd, when + decay * 0.8);
    env(g, when, peak, decay);
    o.connect(g).connect(master);
    o.start(when); o.stop(when + decay + 0.02);
  }
  function hiss(when, peak, decay, type, freq, q = 1) {
    const s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain();
    s.buffer = noise;
    f.type = type; f.frequency.value = freq; f.Q.value = q;
    env(g, when, peak, decay);
    s.connect(f).connect(g).connect(master);
    s.start(when, Math.random() * 0.5); s.stop(when + decay + 0.02);
  }
  /** play a sound at audio time `when` */
  function play(name, when) {
    if (!name || name === 'silence') return;
    switch (name) {
      case 'accent': tone(when, 1760, 0.5, 0.06); break;
      case 'beep': tone(when, 1180, 0.35, 0.05); break;
      case 'low': tone(when, 740, 0.35, 0.06); break;
      case 'kick': tone(when, 150, 0.9, 0.32, 'sine', 45); break;
      case 'snare': hiss(when, 0.5, 0.16, 'bandpass', 1800, 0.8); tone(when, 190, 0.25, 0.1, 'triangle'); break;
      case 'hat': hiss(when, 0.22, 0.04, 'highpass', 7500); break;
      case 'openhat': hiss(when, 0.2, 0.25, 'highpass', 7000); break;
      case 'rim': tone(when, 1900, 0.28, 0.025, 'square'); hiss(when, 0.12, 0.02, 'bandpass', 3000, 2); break;
      case 'clap': for (const dt of [0, 0.012, 0.024]) hiss(when + dt, 0.35, 0.09, 'bandpass', 1300, 1.2); break;
      case 'cowbell': tone(when, 545, 0.2, 0.22, 'square'); tone(when, 810, 0.16, 0.22, 'square'); break;
      default: tone(when, 1180, 0.35, 0.05);
    }
  }

  // ---------------------------------------------------------------- scheduler
  let app, cfg = null, pat = null;
  let following = { next: null };                 // follow-the-song state (next click: global beat + click index)
  let solo = null;                                // standalone: {t0 (audio time of beat 0), beat, idx}
  const flashes = [];                             // {when, beat, slot} for the visual indicator

  function setConfig(c) { cfg = c; pat = pattern(c); following.next = null; if (solo) restartSolo(); }
  const lookahead = 0.15;

  function schedule(when, click) {
    play(click.sound, when);
    if (api.onClick) api.onClick(when, click); // test / extension hook
    flashes.push({ when, beat: click.beat, slot: click.slot });
    if (flashes.length > 64) flashes.splice(0, flashes.length - 64);
  }

  /** follow the song: beats come from the song timeline (tempo map aware), bar position from the
   *  lyrics rows (count 1 of a line = beat 1 of the bar) */
  function tickFollow() {
    const clock = app.clock, m = app.model;
    if (!$('#metronome').checked || !app.player || !clock.playing || !m || !m.timeline || !pat) { following.next = null; return; }
    audio();
    const tl = m.timeline, now = clock.now(), horizon = now + lookahead * clock.rate;
    const cur = tl.timeToBeat(now);
    let k = following.next ? following.next.k : Math.max(0, Math.floor(cur));
    if (k < Math.floor(cur) - 1 || k > cur + 2) k = Math.max(0, Math.floor(cur));
    let doneUpTo = following.next ? following.next.t : -Infinity;
    for (; k < m.totalBeats; k++) {
      const r = m.rows[CH.lyrics.rowIndexAt(m.rows, k)];
      const inBar = (k - r.startBeat) % pat.n;
      const barStart = k - inBar;
      const tBeat = tl.beatToTime(k);
      if (tBeat > horizon) break;
      for (const c of pat.clicks) {
        if (Math.floor(c.at) !== inBar) continue;
        const t = tl.beatToTime(barStart + c.at);
        if (t <= doneUpTo + 1e-4 || t < now - 0.02) continue;
        if (t > horizon) { following.next = { k, t: doneUpTo }; return; }
        schedule(ac.currentTime + Math.max(0, (t - now) / clock.rate), c);
        doneUpTo = t;
      }
    }
    following.next = { k, t: doneUpTo };
  }

  function restartSolo() { if (solo) { const a = audio(); solo = { t0: a.currentTime + 0.1, idx: 0 }; } }
  function tickSolo() {
    if (!solo || !pat) return;
    const a = audio(), spb = 60 / cfg.bpm, barLen = pat.n * spb;
    for (;;) {
      const bar = Math.floor(solo.idx / pat.clicks.length), c = pat.clicks[solo.idx % pat.clicks.length];
      const when = solo.t0 + bar * barLen + c.at * spb;
      if (when > a.currentTime + lookahead) break;
      if (when >= a.currentTime - 0.02) schedule(when, c);
      solo.idx++;
    }
  }

  function startSolo() { audio(); solo = { t0: ac.currentTime + 0.1, idx: 0 }; renderTransport(); }
  function stopSolo() { solo = null; renderTransport(); }

  // ---------------------------------------------------------------- UI (♩ Metronome tab)
  let root;
  function current() {
    const p = app.project;
    return normalize(p && p.meta.metronome, p && p.meta.song.bpm);
  }
  function save(c) {
    const p = app.project;
    if (!p) return;
    p.meta.metronome = normalize(c, p.meta.song.bpm);
    setConfig(p.meta.metronome);
    p.touch('meta');
    render();
  }

  function renderTransport() {
    const btn = root && $('#metro-start', root);
    if (btn) { btn.textContent = solo ? '■ Stop' : '▶ Start'; btn.classList.toggle('primary', !solo); }
  }

  function render() {
    if (!root || !app.project) return;
    const c = current();
    setConfig(c);
    const { n, d } = parseSig(c.signature);
    const p = pattern(c);
    root.innerHTML = '';
    const sigSel = h('select', ['2/4', '3/4', '4/4', '5/4', '6/8', '7/8', '9/8', '12/8', '2/2', '3/8'].map((s) => h('option', { value: s, selected: s === c.signature }, s)));
    if (![...sigSel.options].some((o) => o.value === c.signature)) sigSel.append(h('option', { value: c.signature, selected: true }, c.signature));
    sigSel.append(h('option', { value: 'other' }, 'other…'));
    sigSel.addEventListener('change', async () => {
      let v = sigSel.value;
      if (v === 'other') { v = await CH.util.prompt('Time signature', 'e.g. 5/8, 11/8, 7/4', c.signature); if (!v || !/^\d+\/\d+$/.test(v.trim())) return render(); v = v.trim(); }
      const { n: n2, d: d2 } = parseSig(v);
      save(Object.assign({}, c, { signature: `${n2}/${d2}`, beats: PRESETS.classic.make(n2, d2) }));
    });
    const bpmIn = h('input.num', { type: 'number', min: 20, max: 400, step: 1, value: c.bpm });
    bpmIn.addEventListener('change', () => save(Object.assign({}, c, { bpm: +bpmIn.value || 120 })));
    const vol = h('input', { type: 'range', min: 0, max: 1, step: 0.05, value: c.volume });
    vol.addEventListener('input', () => { if (master) master.gain.value = +vol.value; });
    vol.addEventListener('change', () => save(Object.assign({}, c, { volume: +vol.value })));
    const presetSel = h('select', h('option', { value: '' }, 'Pattern presets…'), Object.entries(PRESETS).map(([k, v]) => h('option', { value: k }, v.label)));
    presetSel.addEventListener('change', () => { if (presetSel.value) save(Object.assign({}, c, { beats: PRESETS[presetSel.value].make(n, d) })); });

    // beat grid
    const grid = h('div.metro-grid', { style: { gridTemplateColumns: `repeat(${n}, minmax(110px, 1fr))` } });
    c.beats.forEach((b, i) => {
      const isCovered = p.covered.has(i);
      const subSel = h('select', { disabled: isCovered, title: 'Note value of the clicks in this beat' },
        SUBS.filter(([v]) => v >= Math.min(...SUBS.map((s) => s[0]))).map(([v, name, sym]) => h('option', { value: v, selected: v === b.sub }, `${sym} ${name}${v < d ? ` (${d / v} beats)` : v > d ? ` ×${v / d}` : ''}`)));
      subSel.addEventListener('change', () => {
        const beats = c.beats.map((x) => Object.assign({}, x));
        beats[i] = { sub: +subSel.value, sounds: beats[i].sounds };
        save(Object.assign({}, c, { beats }));
      });
      const slots = isCovered ? [h('div.muted.small', 'held by the previous beat')] : b.sounds.map((snd, j) => {
        const s = h('select.metro-sound', { dataset: { beat: i, slot: j }, title: j === 0 ? `Beat ${i + 1}` : `Beat ${i + 1}, subdivision ${j + 1}` },
          SOUNDS.map(([v, label]) => h('option', { value: v, selected: v === snd }, label)));
        s.addEventListener('change', () => {
          const beats = c.beats.map((x) => Object.assign({}, x, { sounds: x.sounds.slice() }));
          beats[i].sounds[j] = s.value;
          save(Object.assign({}, c, { beats }));
          audio(); master.gain.value = c.volume; play(s.value, ac.currentTime + 0.02); // preview
        });
        return h('label.metro-slot' + (j === 0 ? '.main' : ''), { dataset: { beat: i, slot: j } }, h('span.small.muted', j === 0 ? `${i + 1}` : `${i + 1}${['', 'e', '&', 'a'][Math.round((j / b.sounds.length) * 4)] || '·'}`), s);
      });
      grid.append(h('div.metro-beat' + (isCovered ? '.covered' : '') + (i === 0 ? '.first' : ''), { dataset: { beat: i } },
        h('div.metro-beat-head', h('strong', `Beat ${i + 1}`), subSel), slots));
    });

    root.append(
      h('div.metro-head',
        h('h2', '♩ Metronome'),
        h('p.muted.small', 'The metronome plays with the song when “Click” is switched on in the player bar (it follows the song’s tempo and tempo map; beat 1 = count 1 of each line), or on its own with ▶ Start. Settings are saved with the project.')),
      h('div.row.metro-controls',
        h('label', 'Time signature ', sigSel),
        h('label', { title: 'Tempo when playing on its own (with the song, the song’s tempo is used)' }, 'Tempo ', bpmIn, ' BPM'),
        h('button.small.ghost', { title: 'Use the song’s tempo', on: { click: () => app.project.meta.song.bpm && save(Object.assign({}, c, { bpm: Math.round(app.project.meta.song.bpm) })) } }, '= song'),
        h('button#metro-start' + (solo ? '' : '.primary'), { on: { click: () => (solo ? stopSolo() : startSolo()) } }, solo ? '■ Stop' : '▶ Start'),
        h('label', 'Volume ', vol),
        presetSel,
        h('label.small', h('input', { type: 'checkbox', checked: $('#metronome').checked, on: { change: (e) => { $('#metronome').checked = e.target.checked; } } }), ' Click along with the song')),
      grid,
      h('p.muted.small', 'Each beat: choose the note value of its clicks (♩ quarter: one click per beat, ♪ eighth: two, ♬ sixteenth: four; ½ half note: one click that holds the next beat in 4/4) and a sound for every click. Changing a sound plays it once.'));
    if (master) master.gain.value = c.volume;
  }

  // visual beat indicator
  function animate() {
    requestAnimationFrame(animate);
    if (!ac || !root || !root.isConnected || root.offsetParent === null) return;
    let cur = null;
    for (const f of flashes) if (f.when <= ac.currentTime + 0.01) cur = f;
    if (cur && ac.currentTime - cur.when < 0.12) {
      const key = cur.beat + ':' + cur.slot;
      if (root.dataset.lit !== key) {
        root.dataset.lit = key;
        $$('.lit', root).forEach((x) => x.classList.remove('lit'));
        const beatEl = root.querySelector(`.metro-beat[data-beat="${cur.beat}"]`);
        const slotEl = root.querySelector(`.metro-slot[data-beat="${cur.beat}"][data-slot="${cur.slot}"]`);
        beatEl && beatEl.classList.add('lit'); slotEl && slotEl.classList.add('lit');
      }
    } else if (root.dataset.lit) { root.dataset.lit = ''; $$('.lit', root).forEach((x) => x.classList.remove('lit')); }
  }

  function init(_app) {
    app = _app;
    root = $('#metronome-tab');
    setInterval(() => {
      try {
        if (!pat && app.project) setConfig(current());
        if (master && cfg) master.gain.value = cfg.volume;
        tickFollow(); tickSolo();
      } catch (e) { console.warn('metronome', e); }
    }, 25);
    requestAnimationFrame(animate);
  }

  /** a project was opened / its metronome settings changed elsewhere */
  function projectChanged() { stopSolo(); pat = null; render(); }

  const api = {
    init, render, projectChanged, reset: () => { following.next = null; }, stop: stopSolo,
    normalize, pattern, parseSig, SOUNDS, SUBS, PRESETS, play,
    onClick: null, // optional hook (when, click) – used by tests
    audioTime: () => (ac ? ac.currentTime : null),
    _debug: () => ({ cfg, pat, solo: !!solo }),
  };
  return api;
})();
