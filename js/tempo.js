/* Tempo: timelines (constant tempo or a tempo map), automatic beat detection from audio, and
 * turning detected / tapped beats into a compact tempo map.
 *
 * Tempo map (project.yaml → song.tempoMap): anchors {beat, time} – `beat` is the count number
 * from the start of the song (0 = the first count of the first line), `time` the moment in the
 * song (seconds). Between anchors the counts are spread evenly, so the tempo may speed up or slow
 * down from one anchor to the next; before the first / after the last anchor the nearest
 * segment's tempo continues. A song with a steady tempo needs no map: BPM + "count 1 at".
 */
'use strict';

CH.tempo = (() => {
  // ---------------------------------------------------------------- timelines
  /** beat <-> time functions for a sorted anchor list (≥ 1 anchor; 1 anchor uses `bpm`) */
  function mapTimeline(anchors, bpm) {
    const a = anchors.slice().sort((x, y) => x.beat - y.beat);
    if (!a.length) return null;
    if (a.length === 1) {
      const spb = 60 / (bpm || 120);
      return { beatToTime: (b) => a[0].time + (b - a[0].beat) * spb, timeToBeat: (t) => a[0].beat + (t - a[0].time) / spb };
    }
    const seg = (i) => { const p = a[i], q = a[i + 1]; return { p, q, spb: (q.time - p.time) / (q.beat - p.beat) }; };
    const findB = (b) => { let lo = 0, hi = a.length - 2; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (a[m].beat <= b) lo = m; else hi = m - 1; } return seg(lo); };
    const findT = (t) => { let lo = 0, hi = a.length - 2; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (a[m].time <= t) lo = m; else hi = m - 1; } return seg(lo); };
    return {
      beatToTime: (b) => { const s = findB(b); return s.p.time + (b - s.p.beat) * s.spb; },
      timeToBeat: (t) => { const s = findT(t); return s.p.beat + (t - s.p.time) / s.spb; },
    };
  }

  /** local tempo (BPM) of a timeline at song time t */
  function bpmAt(tl, t) {
    if (!tl) return null;
    const b = tl.timeToBeat(t);
    const d = tl.beatToTime(b + 0.5) - tl.beatToTime(b - 0.5);
    return d > 0 ? 60 / d : null;
  }

  // ---------------------------------------------------------------- simplification
  /** Ramer–Douglas–Peucker on (beat, time) points: the fewest anchors that keep every point
   *  within `tol` seconds of the interpolated timeline */
  function simplify(points, tol = 0.025) {
    if (points.length <= 2) return points.slice();
    const keep = new Uint8Array(points.length);
    keep[0] = keep[points.length - 1] = 1;
    const stack = [[0, points.length - 1]];
    while (stack.length) {
      const [i, j] = stack.pop();
      const p = points[i], q = points[j];
      const spb = (q.time - p.time) / (q.beat - p.beat);
      let worst = -1, err = 0;
      for (let k = i + 1; k < j; k++) {
        const e = Math.abs(p.time + (points[k].beat - p.beat) * spb - points[k].time);
        if (e > err) { err = e; worst = k; }
      }
      if (err > tol && worst > 0) { keep[worst] = 1; stack.push([i, worst], [worst, j]); }
    }
    return points.filter((_, k) => keep[k]);
  }

  const round = (x, d = 3) => +(+x).toFixed(d);
  const tidy = (anchors) => anchors.map((p) => ({ beat: Math.round(p.beat), time: round(p.time) }));

  /** is this list of anchors really one steady tempo? → {bpm, offset} or null */
  function asConstant(points, tol = 0.03) {
    const s = simplify(points, tol);
    if (s.length > 2) return null;
    if (s[s.length - 1].beat === s[0].beat) return null;
    // least-squares line through all points (end points alone carry their own jitter)
    const n = points.length;
    const mb = points.reduce((a, p) => a + p.beat, 0) / n, mt = points.reduce((a, p) => a + p.time, 0) / n;
    const sbb = points.reduce((a, p) => a + (p.beat - mb) ** 2, 0);
    const spb = sbb ? points.reduce((a, p) => a + (p.beat - mb) * (p.time - mt), 0) / sbb : (s[1].time - s[0].time) / (s[1].beat - s[0].beat);
    return { bpm: round(60 / spb, 2), offset: round(mt - mb * spb) };
  }

  /**
   * Beat times (seconds) → tempo: counts are numbered from the detected beat closest to `offset`
   * (the current "count 1 at"); returns {bpm, offset, map|null} – map only if the tempo varies.
   */
  function fromBeats(beats, offset, tol = 0.025) {
    if (beats.length < 4) throw new Error('Not enough beats found');
    let j0 = 0, best = Infinity;
    beats.forEach((t, j) => { const d = Math.abs(t - (offset || 0)); if (d < best) { best = d; j0 = j; } });
    const pts = beats.map((t, j) => ({ beat: j - j0, time: t })).filter((p) => p.beat >= 0);
    const avg = (pts[pts.length - 1].time - pts[0].time) / (pts[pts.length - 1].beat - pts[0].beat);
    const c = asConstant(pts, 0.04); // detected beats jitter by ±10–20 ms: a song this close to steady is steady
    if (c) return { bpm: c.bpm, offset: c.offset, map: null };
    return { bpm: round(60 / avg, 2), offset: round(pts[0].time), map: tidy(simplify(pts, tol)) };
  }

  /**
   * Tapped beats → anchors. `tl` is the current timeline (or null), used to number the first tap;
   * later taps are numbered by the tapping rhythm itself. Returns points {beat, time}.
   */
  function fromTaps(taps, tl) {
    if (taps.length < 4) return null;
    const ibis = taps.slice(1).map((t, i) => t - taps[i]).sort((x, y) => x - y);
    const med = ibis[ibis.length >> 1];
    let k = tl ? Math.round(tl.timeToBeat(taps[0])) : 0;
    const pts = [{ beat: k, time: taps[0] }];
    for (let i = 1; i < taps.length; i++) {
      k += Math.max(1, Math.round((taps[i] - taps[i - 1]) / med));
      pts.push({ beat: k, time: taps[i] });
    }
    // taps are noisy (± a few hundredths): smooth with a 5-tap linear fit before simplifying
    const sm = pts.map((p, i) => {
      const w = pts.slice(Math.max(0, i - 2), Math.min(pts.length, i + 3));
      const mb = w.reduce((s, q) => s + q.beat, 0) / w.length, mt = w.reduce((s, q) => s + q.time, 0) / w.length;
      const sbb = w.reduce((s, q) => s + (q.beat - mb) ** 2, 0), sbt = w.reduce((s, q) => s + (q.beat - mb) * (q.time - mt), 0);
      const slope = sbb ? sbt / sbb : med;
      return { beat: p.beat, time: mt + (p.beat - mb) * slope };
    });
    return tidy(simplify(sm, 0.04));
  }

  /** merge new points into an anchor list, replacing the anchors in the points' beat range */
  function mergeAnchors(anchors, pts) {
    if (!pts || !pts.length) return anchors;
    const lo = pts[0].beat, hi = pts[pts.length - 1].beat;
    return [...(anchors || []).filter((a) => a.beat < lo || a.beat > hi), ...pts].sort((x, y) => x.beat - y.beat);
  }

  // ---------------------------------------------------------------- beat detection
  /**
   * Detect beats in an audio (or video) file / Blob.
   * Onset strength (full band + bass band) → global tempo (autocorrelation with a soft preference
   * around 120 BPM) → local tempo curve (8 s windows) → dynamic-programming beat tracking that
   * follows the local tempo (Ellis 2007). Returns {beats: [seconds], bpm, duration}.
   */
  async function detect(blob, onProgress = () => {}, opts = {}) {
    // 4 s windows every 0.5 s follow sudden tempo changes (8 s windows inserted a beat before them)
    const WIN = opts.window || 4, HOP = opts.hop || 0.5, MED = opts.median || 2, ALPHA = opts.alpha || 200;
    onProgress('Decoding audio…');
    const data = await blob.arrayBuffer();
    const AC = window.AudioContext || window.webkitAudioContext;
    const ac = new AC();
    let buf;
    try { buf = await ac.decodeAudioData(data); } finally { ac.close && ac.close(); }
    const SR = 11025, H = 128, W = 512;
    onProgress('Filtering…');
    const len = Math.ceil(buf.duration * SR);
    const off = new OfflineAudioContext(2, len, SR);
    const src = off.createBufferSource();
    src.buffer = buf;
    const merger = off.createChannelMerger(2);
    const hp = off.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 40;
    const lp = off.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 160;
    src.connect(hp).connect(merger, 0, 0);
    src.connect(lp).connect(merger, 0, 1);
    merger.connect(off.destination);
    src.start();
    const rendered = await off.startRendering();
    onProgress('Finding onsets…');
    const fps = SR / H;
    const env = (x) => {
      const n = Math.floor((x.length - W) / H);
      const pre = new Float64Array(x.length + 1);
      for (let i = 0; i < x.length; i++) pre[i + 1] = pre[i] + x[i] * x[i];
      const e = new Float32Array(Math.max(0, n));
      for (let i = 0; i < n; i++) e[i] = Math.log1p(1000 * Math.sqrt((pre[i * H + W] - pre[i * H]) / W));
      const d = new Float32Array(e.length);
      for (let i = 1; i < e.length; i++) d[i] = Math.max(0, e[i] - e[i - 1]);
      return d;
    };
    const a = env(rendered.getChannelData(0)), b = env(rendered.getChannelData(1));
    const N = Math.min(a.length, b.length);
    let o = new Float32Array(N);
    for (let i = 0; i < N; i++) o[i] = a[i] + 1.5 * b[i];
    // remove the slowly varying part, normalise
    const win = Math.round(fps * 0.4);
    const pre = new Float64Array(N + 1);
    for (let i = 0; i < N; i++) pre[i + 1] = pre[i] + o[i];
    const o2 = new Float32Array(N);
    let sq = 0;
    for (let i = 0; i < N; i++) {
      const lo = Math.max(0, i - win), hi = Math.min(N, i + win + 1);
      o2[i] = Math.max(0, o[i] - (pre[hi] - pre[lo]) / (hi - lo));
      sq += o2[i] * o2[i];
    }
    const sd = Math.sqrt(sq / N) || 1;
    for (let i = 0; i < N; i++) o2[i] /= sd;
    o = o2;
    if (N < fps * 4) throw new Error('The audio is too short to detect a tempo');

    onProgress('Estimating tempo…');
    const minL = Math.floor((60 / 220) * fps), maxL = Math.ceil((60 / 50) * fps);
    const ac1 = (from, to, L) => { let s = 0; for (let i = from; i + L < to; i++) s += o[i] * o[i + L]; return s; };
    // tempo score: periodicity at 1 beat, 2 beats and one bar (4 beats in 4/4, 3 in 3/4) – weighting the
    // bar instead of every multiple avoids locking onto 2/3 of the tempo in syncopated music
    const BAR = Math.max(2, Math.round(opts.beatsPerBar || 4));
    const COMB = opts.comb || Array.from({ length: Math.max(2, BAR) }, (_, k) => (k === 0 ? 1 : k === 1 ? 0.5 : k === BAR - 1 ? 1 : 0));
    const r = new Float64Array(maxL * COMB.length + 2);
    for (let L = Math.floor(minL / 2); L <= Math.min(maxL * COMB.length, N - 1); L++) r[L] = ac1(0, N, L) / (N - L);
    const prefer = (L) => { const bpm = (60 * fps) / L; return Math.exp(-0.5 * (Math.log2(bpm / 120) / 0.9) ** 2); };
    let P = minL, bestS = -Infinity;
    for (let L = minL; L <= maxL; L++) {
      const s = COMB.reduce((acc, w, k) => acc + w * (r[(k + 1) * L] || 0), 0) * prefer(L);
      if (s > bestS) { bestS = s; P = L; }
    }
    if (P > minL && P < maxL) { // parabolic refinement
      const y0 = r[P - 1], y1 = r[P], y2 = r[P + 1], den = y0 - 2 * y1 + y2;
      if (den < 0) P = P + (0.5 * (y0 - y2)) / den;
    }

    // local tempo curve: 8 s windows every 1 s, searching ±35 % around the global period
    const Wn = Math.round(WIN * fps), step = Math.max(1, Math.round(HOP * fps));
    const locP = [];
    for (let s0 = 0; s0 < N; s0 += step) {
      const from = Math.max(0, s0 - (Wn >> 1)), to = Math.min(N, from + Wn);
      let bp = P, bs = -Infinity;
      for (let L = Math.max(minL, Math.floor(P * 0.65)); L <= Math.min(maxL * 2, Math.ceil(P * 1.35)); L++) {
        const s = ac1(from, to, L) * Math.exp(-0.5 * (Math.log2(L / P) / 0.2) ** 2);
        if (s > bs) { bs = s; bp = L; }
      }
      locP.push(bp);
    }
    const med = locP.map((_, i) => { const w = locP.slice(Math.max(0, i - MED), i + MED + 1).sort((x, y) => x - y); return w[w.length >> 1]; });
    const Pat = (i) => { const k = Math.min(med.length - 1, Math.max(0, i / step)); const k0 = Math.floor(k), k1 = Math.min(med.length - 1, k0 + 1); return med[k0] + (med[k1] - med[k0]) * (k - k0); };

    onProgress('Tracking beats…');
    const alpha = ALPHA;
    const C = new Float64Array(N), prev = new Int32Array(N).fill(-1);
    for (let i = 0; i < N; i++) {
      const Pi = Pat(i);
      let best = 0, arg = -1;
      for (let tau = Math.max(0, Math.round(i - 2 * Pi)); tau <= i - Math.round(Pi / 2); tau++) {
        const s = C[tau] - alpha * Math.log((i - tau) / Pi) ** 2;
        if (s > best || arg < 0) { best = s; arg = tau; }
      }
      C[i] = o[i] + (arg >= 0 ? Math.max(0, best) : 0);
      prev[i] = arg >= 0 && best > 0 ? arg : -1;
    }
    let end = N - 1, bestEnd = -Infinity;
    for (let i = Math.max(0, N - Math.round(P)); i < N; i++) if (C[i] > bestEnd) { bestEnd = C[i]; end = i; }
    const frames = [];
    for (let i = end; i >= 0; i = prev[i]) frames.push(i);
    frames.reverse();
    // + 15 ms: the energy rise is seen slightly before the attack peaks (measured on test songs)
    const LATENCY = 0.015;
    const beats = frames.map((i) => (i * H + W / 2) / SR + LATENCY);
    return { beats, bpm: round((60 * fps) / P, 2), duration: buf.duration };
  }

  return { mapTimeline, bpmAt, simplify, asConstant, fromBeats, fromTaps, mergeAnchors, detect };
})();
