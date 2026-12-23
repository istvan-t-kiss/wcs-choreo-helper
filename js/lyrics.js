/* Lyrics model: parsing of the plain-text lyrics file and the musical layout (sections, verses,
 * lines, beats, timing).
 *
 * Plain text format (lyrics.txt) – stays readable and diff-friendly:
 *
 *   [Intro | lines=2]                 <- section header, optional settings after "|"
 *   [Verse 1]
 *   {1}When the {3}night has {5}come   <- optional {beat} markers pin a word to a count
 *   {-1:7}Oh {1}ba-{3~4}by             <- {row:beat} places a word in another row (pickup),
 *                                         {beat~n} holds it for n counts (melisma)
 *   And the land is dark
 *                                      <- blank line = new verse (paragraph)
 *   [Bridge | meter=3/4 beats=6 verse=2 bpm=90]
 *   [Outro | lines=4]
 *
 * Section settings: meter=3/4, beats=<beats per line>, verse=<lines per verse>,
 * lines=<minimum number of lines, e.g. instrumental>, bpm=<tempo override>, repeat=<n>.
 * Sections named Verse (or text before any header) are the "main body" and use the global
 * timing; all other sections (intro, outro, bridge, chorus, …) can be configured independently.
 */
'use strict';

CH.lyrics = (() => {
  const HEADER = /^\s*\[([^\]]*)\]\s*$/;
  const MARK = /^\{(?:([+-]?\d+):)?(\d+(?:\.\d+)?)?(?:~(\d+(?:\.\d+)?))?(!)?\}(.*)$/;
  const SHIFT = /^\{@([+-]?\d+(?:\.\d+)?)\}$/;
  const LINEROW = /^\{L(\d+)\}$/; // manual structure: the line sits on row n of its section
  const MIN_GAP = 0.125; // smallest distance between two word starts (counts)
  const TOL = 0.011;     // tolerance (pins are stored with 2 decimals)
  const PUSH_GAP = 0.5;  // preferred spacing for words that had to be pushed aside ("&")

  const KINDS = [
    ['intro', /^intro/i], ['outro', /^(outro|ending|coda)/i], ['prechorus', /^pre-?chorus/i],
    ['chorus', /^(chorus|refrain|hook)/i], ['bridge', /^bridge/i], ['break', /^(break|instrumental|solo|interlude)/i],
    ['verse', /^verse/i], ['unmapped', /^unmapped/i],
  ];
  const kindOf = (name) => (KINDS.find(([, re]) => re.test(name)) || ['section'])[0];

  function parseHeader(inner) {
    const [namePart, ...optParts] = inner.split('|');
    let name = namePart.trim();
    const opts = {};
    // also allow "key=value" tokens directly after the name: [Bridge meter=3/4]
    const optText = optParts.join(' ') + ' ' + (name.match(/\s(\w+=\S+.*)$/) || ['', ''])[1];
    name = name.replace(/\s\w+=\S+.*$/, '').trim();
    for (const m of optText.matchAll(/(\w+)\s*=\s*([^\s,;|]+)/g)) opts[m[1].toLowerCase()] = m[2];
    return { name, opts };
  }

  function formatHeader(name, opts) {
    const o = Object.entries(opts || {}).filter(([, v]) => v !== '' && v != null).map(([k, v]) => `${k}=${v}`).join(' ');
    return `[${name}${o ? ' | ' + o : ''}]`;
  }

  function parseMeter(m) {
    const [a, b] = String(m || '4/4').split('/').map((x) => parseInt(x, 10));
    return { beatsPerBar: a > 0 ? a : 4, beatUnit: b > 0 ? b : 4 };
  }

  /* Word timing markers, written directly before a word (no space):
   *   {3}word        word starts on count 3 of its own line (3.5 = "3&", 3.25 = "3e"…)
   *   {+1:3}word     word starts on count 3 of the NEXT row (−1 = previous row, +2 = …).
   *                  Rows are counted across verses and sections, so a word can be placed
   *                  anywhere in the song (pickups, words spilling over a section border…).
   *   {3~4}word      starts on count 3 and is held for 4 counts (melisma)
   *   {~2}word       held for 2 counts, start position flows automatically
   *   {3!}word       LOCKED on count 3 (any marker with a count can end in "!"): the word keeps
   *                  its beat when other words are moved, ignores line shifts and stops ripples
   *   {@+2}          (first token of a line) shifts the whole line by 2 counts (fractions and
   *                  negative values allowed) – written by "ripple" moves
   * A marker may also stand alone before the word: "{3} word". */
  function parseMark(t) {
    const m = t.match(MARK);
    if (!m || (m[1] == null && m[2] == null && m[3] == null)) return null;
    const pin = m[2] != null ? parseFloat(m[2]) : (m[1] != null ? 1 : null);
    return {
      rowOff: m[1] != null ? parseInt(m[1], 10) : 0,
      pin,
      dur: m[3] != null && parseFloat(m[3]) > 0 ? parseFloat(m[3]) : null,
      lock: !!m[4] && pin != null,
      rest: m[5],
    };
  }
  const num = (x) => String(+(+x).toFixed(2));
  function formatMark(w) {
    if (w.pin == null && !w.durSpec) return '';
    const off = w.pin != null && w.rowOff ? (w.rowOff > 0 ? '+' : '') + w.rowOff + ':' : '';
    return '{' + off + (w.pin != null ? num(w.pin) : '') + (w.durSpec ? '~' + num(w.durSpec) : '') + (w.locked && w.pin != null ? '!' : '') + '}';
  }
  const formatShift = (s) => (Math.abs(s) > 0.004 ? `{@${s > 0 ? '+' : ''}${num(s)}} ` : '');

  /** {shift, words} of one lyrics line */
  /* Additions that are not part of the original lyrics (may contain spaces, may carry a marker):
   *   <+oh oh>          added lyrics – sung text missing from the original (backing vocals,
   *                     ad-libs, a chant in an instrumental part); timed like any other word
   *   <#turn left>      annotation – not sung (cue, accent, move); may share a beat with a word
   *                     and never pushes words aside
   *   {5}<+hey>  {+1:3~2}<#guitar riff>   with timing markers */
  const TOKEN = /(\{[^}\s]*\})?<([+#])([^>]*)>|\S+/g;
  const KIND_OF = { '+': 'add', '#': 'note' };
  const cleanAddText = (s) => String(s || '').replace(/[<>\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();

  function tokenizeLine(raw) {
    const words = [];
    let pending = null, shift = 0, row = null;
    const push = (text, spec, kind) => {
      spec = spec || pending || { rowOff: 0, pin: null, dur: null, lock: false };
      words.push({
        text, kind: kind || null, added: kind === 'add', note: kind === 'note',
        pin: spec.pin, rowOff: spec.pin != null ? spec.rowOff : 0, durSpec: spec.dur,
        locked: !!spec.lock, explicit: spec.pin != null || spec.dur != null,
      });
      pending = null;
    };
    for (const m of String(raw).matchAll(TOKEN)) {
      if (m[2]) { // <+…> / <#…> group
        const mk = m[1] ? parseMark(m[1]) : null;
        push(cleanAddText(m[3]) || '…', mk, KIND_OF[m[2]]);
        continue;
      }
      const t = m[0];
      const sm = t.match(SHIFT);
      if (sm) { shift += parseFloat(sm[1]); continue; }
      const lm = t.match(LINEROW);
      if (lm) { row = parseInt(lm[1], 10); continue; }
      const mk = parseMark(t);
      if (mk && !mk.rest) { pending = mk; continue; }
      push(mk ? mk.rest : t, mk);
    }
    return { shift, words, row };
  }
  const tokenize = (raw) => tokenizeLine(raw).words;
  const formatWord = (w) => formatMark(w) + (w.kind === 'add' ? `<+${cleanAddText(w.text)}>` : w.kind === 'note' ? `<#${cleanAddText(w.text)}>` : w.text);
  /** one lyrics line: optional row marker {Ln} (manual structure), line shift, words */
  const formatLine = (lead, shift, words, row) => lead + (row ? `{L${row}} ` : '') + formatShift(shift) + words.map(formatWord).join(' ');

  /** index of the row containing global beat position g (0-based beats from song start) */
  function rowIndexAt(rows, g) {
    let lo = 0, hi = rows.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (rows[mid].startBeat <= g + 1e-6) lo = mid; else hi = mid - 1;
    }
    return lo;
  }

  /** Compute the global beat position (w.g) of every word of one line.
   *  Pinned words are anchors; the others flow evenly between them, weighted by their hold
   *  length. A held (melisma) anchor pushes the following words back by its length. */
  function placeLine(line, rows) {
    // additions (<+…>) and annotations (<#…>) do not take part in the flow of the original words –
    // adding one never moves the existing words (only a real collision does, see resolveOverlaps)
    const words = line.words.filter((w) => !w.kind), n = words.length;
    if (!line.words.length) return;
    const own = rows[line.row];
    const S = line.shift || 0; // line shift (ripple); locked words ignore it
    const start = own.startBeat + S, end = start + own.beats;
    const last = rows[rows.length - 1];
    const total = last.startBeat + last.beats;
    const anchors = [];
    words.forEach((w, i) => {
      if (w.pin == null) return;
      const r = rows[Math.min(Math.max(line.row + w.rowOff, 0), rows.length - 1)];
      w.g = r.startBeat + Math.min(Math.max(w.pin, 1), r.beats + 0.99) - 1 + (w.locked ? 0 : S);
      anchors.push(i);
    });
    const weight = (w) => w.durSpec || 1;
    let prev = -1;
    for (const next of [...anchors, n]) {
      const free = words.slice(prev + 1, next);
      if (free.length) {
        const W = free.reduce((a, w) => a + weight(w), 0);
        let pB = next < n ? words[next].g : end;
        let s, u;
        if (prev < 0) {
          // words before the first pin: start at the line start – or earlier only if that pin
          // itself sits before the line (pickup); more words than counts just get closer together
          s = next < n ? Math.min(start, pB - W) : start;
          u = (pB - s) / W;
        } else {
          const A = words[prev];
          if (A.durSpec) {
            s = A.g + A.durSpec;
            if (next === n) pB = Math.max(pB, s + W);
            u = (pB - s) / W;
          } else {
            if (next === n) pB = Math.max(pB, A.g + 1 + W);
            u = (pB - A.g) / (1 + W);
            s = A.g + u;
          }
        }
        u = Math.max(u, 0);
        let cum = 0;
        for (const w of free) { w.g = s + cum * u; cum += weight(w); }
      }
      prev = next;
    }
    // additions / annotations: on their own count when pinned; otherwise annotations sit at the
    // next original word, added lyrics halfway between their neighbours (or after the previous
    // word / at the line start)
    line.words.forEach((w, i) => {
      if (!w.kind) return;
      if (w.pin != null) {
        const r = rows[Math.min(Math.max(line.row + w.rowOff, 0), rows.length - 1)];
        w.g = r.startBeat + Math.min(Math.max(w.pin, 1), r.beats + 0.99) - 1 + (w.locked ? 0 : S);
        return;
      }
      const next = line.words.slice(i + 1).find((x) => !x.kind);
      const prevW = line.words.slice(0, i).reverse().find((x) => !x.kind);
      const after = prevW ? prevW.g + Math.max(prevW.durSpec || 0, 1) : start;
      if (w.note) w.g = next ? next.g : after;
      else w.g = next && prevW ? (prevW.g + (prevW.durSpec || 0) + next.g) / 2 : next ? Math.max(start, next.g - 1) : after;
    });
    for (const w of line.words) {
      w.g = Math.min(Math.max(w.g, 0), total - MIN_GAP);
      w.dur = w.durSpec || null;
    }
  }

  /** time a word occupies: its hold, or at least the minimal gap to the next word */
  const occ = (w) => Math.max(w.dur || 0, MIN_GAP);

  /**
   * Words never overlap: in lyric order every word starts at or after the end of the previous
   * one (end = start + hold, or + MIN_GAP). Locked words are fixed and split the song into
   * segments; inside a segment words are
   *   1. pushed forward as little as needed,
   *   2. pulled back if that runs into the next locked word / the end of the song,
   *   3. squeezed proportionally (holds too) if there still is not enough room.
   * w.rawG keeps the position before resolving; w.adjusted / w.squeezed / w.conflict flag changes.
   */
  function resolveOverlaps(lines, total) {
    const all = [];
    for (const l of lines) for (const w of l.words) { w.rawG = w.g; w.rawDur = w.dur; w.adjusted = w.squeezed = w.conflict = false; if (!w.note) all.push(w); } // annotations may share beats
    const fit = (seg, a, b) => {
      if (!seg.length) return;
      // 1. push overlapping words forward; a pushed word lands at least on the "&" after the
      //    previous word (readable), unless that does not fit before b – then as tight as needed
      for (const gap of [PUSH_GAP, MIN_GAP]) {
        seg.forEach((w) => { w.g = w.rawG; });
        let cur = a, soft = a;
        for (const w of seg) {
          if (w.g < cur - TOL) w.g = Math.max(cur, soft);
          cur = w.g + occ(w);
          soft = w.g + Math.max(w.dur || 0, gap);
        }
        if (cur <= b + TOL) return;
      }
      let cur;
      cur = b;
      for (let k = seg.length - 1; k >= 0; k--) { const w = seg[k]; if (w.g + occ(w) > cur + TOL) w.g = cur - occ(w); cur = w.g; }
      if (seg[0].g >= a - TOL) return;
      const need = seg.reduce((s, w) => s + occ(w), 0);
      const f = Math.max(0, (b - a) / need);
      let c = a;
      for (const w of seg) { const o = occ(w); w.g = c; if (w.dur) w.dur *= f; w.squeezed = true; c += o * f; }
    };
    let seg = [], a = 0, prevLock = null;
    for (const w of all) {
      if (!w.locked) { seg.push(w); continue; }
      fit(seg, a, w.g);
      seg = [];
      if (prevLock && w.g < prevLock.g + occ(prevLock) - TOL) w.conflict = prevLock.conflict = true; // two locks collide
      a = Math.max(a, w.g + occ(w));
      prevLock = w;
    }
    fit(seg, a, total);
    for (const w of all) w.adjusted = Math.abs(w.g - w.rawG) > TOL || (w.dur || 0) !== (w.rawDur || 0);
  }

  /**
   * @param {string} text lyrics.txt content
   * @param {object} timing global timing {meter, beatsPerLine, linesPerVerse, versesShown, bpm, offset, countStyle}
   */
  function parse(text, timing = {}) {
    const g = {
      meter: timing.meter || '4/4',
      beatsPerLine: +timing.beatsPerLine || 8,
      linesPerVerse: +timing.linesPerVerse || 4,
      versesShown: +timing.versesShown || 0,
      bpm: +timing.bpm || 0,
      offset: +timing.offset || 0,
      countStyle: timing.countStyle || 'line',
      manual: timing.structure === 'manual',
    };
    const src = String(text || '').replace(/\r\n?/g, '\n').split('\n');
    const sections = [];
    let cur = null;
    let lyricNo = 0;
    const lines = []; // lyric lines (text lines), indexed by lyric number
    const newSection = (name, opts, headerLine) => {
      const kind = name ? kindOf(name) : 'verse';
      cur = { id: 's' + sections.length, name: name || 'Verse', kind, body: kind === 'verse', opts, headerLine, paragraphs: [[]] };
      sections.push(cur);
    };
    src.forEach((raw, i) => {
      const hm = raw.match(HEADER);
      if (hm) { const { name, opts } = parseHeader(hm[1]); newSection(name, opts, i); return; }
      if (!raw.trim()) { if (cur && cur.paragraphs[cur.paragraphs.length - 1].length) cur.paragraphs.push([]); return; }
      if (!cur) newSection('', {}, -1);
      const tl = tokenizeLine(raw);
      const line = { n: lyricNo++, src: i, raw, words: tl.words, shift: tl.shift, rowMark: tl.row };
      line.words.forEach((w, wi) => { w.idx = wi; w.line = line.n; });
      lines.push(line);
      cur.paragraphs[cur.paragraphs.length - 1].push(line);
    });

    // layout: verses / rows / timing
    const rows = [];
    let t = g.offset, beatCursor = 0, bodyVerse = 0;
    for (const s of sections) {
      s.paragraphs = s.paragraphs.filter((p) => p.length);
      // [Unmapped lyrics]: lyrics not placed on the structure yet – no rows, not in the timeline
      if (s.kind === 'unmapped') { s.unmapped = true; s.verses = []; s.overlay = []; s.timing = { meter: g.meter }; continue; }
      // a section without original lyrics (intro, instrumental…) keeps its structure: lines that
      // only hold additions / annotations are laid over its rows instead of adding rows
      s.overlay = [];
      if (!g.manual && !s.paragraphs.some((p) => p.some((l) => l.words.some((w) => !w.kind)))) { s.overlay = s.paragraphs.flat(); s.paragraphs = []; }
      const meter = parseMeter(s.opts.meter || g.meter);
      const tm = s.timing = {
        meter: s.opts.meter || g.meter,
        beatsPerBar: meter.beatsPerBar, beatUnit: meter.beatUnit,
        beatsPerLine: +s.opts.beats || g.beatsPerLine,
        linesPerVerse: +s.opts.verse || g.linesPerVerse,
        minLines: +s.opts.lines || 0,
        bpm: +s.opts.bpm || g.bpm,
        repeat: Math.max(1, +s.opts.repeat || 1),
        countStyle: s.opts.counts || g.countStyle,
      };
      const verses = [];
      s.mapped = []; // manual structure: lyric lines with their row number in the section
      if (g.manual) {
        // manual structure: the section has `lines=` rows (default: one verse); each lyrics line
        // sits on its {Ln} row (unmarked lines follow the previous line); several lines may share
        // a row, rows without lyrics stay empty
        let prevNo = 0;
        for (const l of s.paragraphs.flat()) { l.rowNo = l.rowMark || prevNo + 1; prevNo = l.rowNo; s.mapped.push(l); }
        const count = Math.max(tm.minLines || tm.linesPerVerse, ...s.mapped.map((l) => l.rowNo));
        const host = [];
        for (const l of s.mapped) if (!host[l.rowNo]) host[l.rowNo] = l;
        for (let k = 1; k <= count; k++) {
          if ((k - 1) % tm.linesPerVerse === 0) verses.push([]);
          verses[verses.length - 1].push(host[k] || null);
        }
      } else {
        // build verses: each paragraph starts a verse; split long paragraphs; pad short ones
        for (const p of s.paragraphs) {
          for (let k = 0; k < p.length; k += tm.linesPerVerse) verses.push(p.slice(k, k + tm.linesPerVerse));
        }
        let total = verses.reduce((a, v) => a + v.length, 0);
        if (!verses.length && !tm.minLines) verses.push([]);
        for (const v of verses) while (v.length < tm.linesPerVerse && (s.opts.pad !== 'no')) { v.push(null); total++; }
        while (total < tm.minLines) {
          let last = verses[verses.length - 1];
          if (!last || last.length >= tm.linesPerVerse) { last = []; verses.push(last); }
          last.push(null); total++;
        }
      }
      const B = tm.beatsPerLine;
      const beatDur = tm.bpm ? 60 / tm.bpm : null;
      s.verses = [];
      for (let rep = 0; rep < tm.repeat; rep++) {
        verses.forEach((v, vi) => {
          const hidden = s.body && g.versesShown && bodyVerse >= g.versesShown;
          if (s.body) bodyVerse++;
          const vRows = v.map((line, li) => {
            if (line && rep === 0) line.row = rows.length;
            const row = {
              section: s, verseIdx: vi, rep, lineInVerse: li, line, beats: B, beatsPerBar: tm.beatsPerBar,
              countStyle: tm.countStyle, beatDur, startBeat: beatCursor,
              start: beatDur != null ? t : null, end: beatDur != null ? t + B * beatDur : null, hidden,
              index: rows.length,
            };
            if (beatDur != null) t += B * beatDur;
            beatCursor += B;
            rows.push(row);
            return row;
          });
          s.verses.push({ rows: vRows, hidden, rep, index: vi });
        });
      }
      const firstRow = s.verses.length && s.verses[0].rows.length ? s.verses[0].rows[0].index : Math.max(0, rows.length - 1);
      for (const l of s.overlay) l.row = firstRow;
      s.firstRows = s.verses.filter((v) => v.rep === 0).flatMap((v) => v.rows); // rows of the first pass
      for (const l of s.mapped) if (l.row == null && s.firstRows[l.rowNo - 1]) l.row = s.firstRows[l.rowNo - 1].index; // lines sharing a row
    }
    // timing of the counts: a tempo map (variable tempo) when given, otherwise the constant tempo
    // (song BPM, section bpm= overrides) computed above
    const timeline = buildTimeline(rows, timing.tempoMap, g.bpm);
    if (timing.tempoMap && timing.tempoMap.length && timeline) {
      for (const r of rows) {
        r.start = timeline.beatToTime(r.startBeat);
        r.end = timeline.beatToTime(r.startBeat + r.beats);
        r.beatDur = (r.end - r.start) / r.beats;
      }
    }
    // word placement on the global beat axis (may land in other rows / sections)
    const rowWords = new Map(); // row index -> words displayed in that row
    const bands = new Map();    // row index -> held-word (melisma) segments
    const push = (map, k, v) => { if (!map.has(k)) map.set(k, []); map.get(k).push(v); };
    if (rows.length) {
      const total = beatCursor;
      const placed = lines.filter((l) => l.row != null); // unmapped lyrics are not on the timeline
      for (const l of lines) if (l.row == null) for (const w of l.words) { w.g = null; w.row = null; w.time = null; w.unplaced = true; }
      for (const line of placed) placeLine(line, rows);
      resolveOverlaps(placed, total);
      for (const line of placed) {
        for (const w of line.words) {
          const r = rows[rowIndexAt(rows, w.g)];
          w.row = r.index;
          w.beat = w.g - r.startBeat + 1;
          w.time = timeline ? timeline.beatToTime(w.g) : null;
          w.moved = w.row !== line.row;
          push(rowWords, w.row, w);
          if (!w.dur) continue;
          const gEnd = w.g + w.dur;
          for (let ri = w.row; ri < rows.length && rows[ri].startBeat < gEnd - 1e-6; ri++) {
            const r = rows[ri];
            const a = Math.max(w.g, r.startBeat), b = Math.min(gEnd, r.startBeat + r.beats);
            push(bands, ri, {
              word: w, fa: a - r.startBeat, fb: b - r.startBeat, from: Math.floor(a - r.startBeat + 1e-6), to: Math.max(Math.ceil(b - r.startBeat - 1e-6), Math.floor(a - r.startBeat + 1e-6) + 1),
              first: ri === w.row, last: gEnd <= r.startBeat + r.beats + 1e-6,
            });
          }
        }
      }
      for (const ws of rowWords.values()) ws.sort((a, b) => a.g - b.g);
    }
    return { sections, lines, rows, rowWords, bands, timing: g, totalBeats: beatCursor, src, timeline, tempoMapped: !!(timing.tempoMap && timing.tempoMap.length) };
  }

  /** text of a word range */
  /** text of a word range – the original lyrics only (additions / annotations are left out),
   *  unless the range contains nothing but additions */
  function rangeText(model, from, to) {
    const all = [];
    for (const l of model.lines) {
      if (l.n < from.line || l.n > to.line) continue;
      for (const w of l.words) {
        if (cmp({ line: l.n, word: w.idx }, from) >= 0 && cmp({ line: l.n, word: w.idx }, to) <= 0) all.push(w);
      }
    }
    const orig = all.filter((w) => !w.kind);
    return (orig.length ? orig : all).map((w) => w.text).join(' ');
  }
  const cmp = (a, b) => (a.line - b.line) || (a.word - b.word);

  // ---------- timing edits (all rewrite the markers in the source text) ----------

  /**
   * Apply timing changes to words.
   * edits: [{line, word, spec}] where spec = {rowOff, pin, dur} (pin = count in the target row,
   * rowOff = target row relative to the word's own line row, dur = held counts) or null to
   * remove the word's marker so it flows automatically again.
   */
  function setWordTiming(text, edits) {
    const src = String(text || '').replace(/\r\n?/g, '\n').split('\n');
    const model = parse(text);
    const byLine = new Map();
    for (const e of edits) { if (!byLine.has(e.line)) byLine.set(e.line, []); byLine.get(e.line).push(e); }
    for (const [ln, es] of byLine) {
      const line = model.lines[ln];
      if (!line) continue;
      const tl = tokenizeLine(line.raw);
      for (const e of es) {
        if (e.shiftBy) { tl.shift += e.shiftBy; continue; } // line-level shift (ripple)
        const w = tl.words[e.word];
        if (!w) continue;
        const s = e.spec || { rowOff: 0, pin: null, dur: null };
        w.pin = s.pin != null ? Math.max(1, +(+s.pin).toFixed(2)) : null;
        w.rowOff = w.pin != null ? s.rowOff || 0 : 0;
        w.durSpec = s.dur > 0 ? +(+s.dur).toFixed(2) : null;
        w.locked = !!s.lock && w.pin != null;
      }
      src[line.src] = formatLine(line.raw.match(/^\s*/)[0], tl.shift, tl.words, tl.row);
    }
    return src.join('\n');
  }

  /** timing spec that puts a word of `line` at global beat g.
   *  Unlocked pins are relative to the line shift, locked pins are absolute. */
  function specAt(model, line, g, dur, lock) {
    const base = Math.max(0, g - (lock ? 0 : line.shift || 0));
    const r = model.rows[rowIndexAt(model.rows, base)];
    return { rowOff: r.index - line.row, pin: base - r.startBeat + 1, dur: dur || null, lock: !!lock };
  }

  /** words of a (from..to) selection in lyric order */
  function wordsIn(model, from, to) {
    const out = [];
    for (const l of model.lines) {
      if (l.n < from.line || l.n > to.line) continue;
      for (const w of l.words) if (cmp({ line: l.n, word: w.idx }, from) >= 0 && cmp({ line: l.n, word: w.idx }, to) <= 0) out.push(w);
    }
    return out;
  }

  /** global beat position of count `beat` (1-based, may be fractional) in row `rowIndex` */
  const globalBeat = (model, rowIndex, beat) => model.rows[rowIndex].startBeat + beat - 1;

  /**
   * Re-time a selection of words.
   *  mode 'move'    – shift the whole phrase so its first word starts at gStart (keeps spacing & holds)
   *  mode 'spread'  – spread the words evenly over `span` counts starting at gStart
   *  mode 'stretch' – like spread, but every word is held for its share (melisma)
   *  mode 'squeeze' – scale the phrase in time so it lasts `span` counts from gStart (default: where
   *                   it starts now), keeping its rhythm – spacing and holds shrink (or grow) proportionally
   *  mode 'hold'    – keep positions, hold the selection for `span` counts in total
   *  mode 'reset'   – remove the markers (words flow automatically again)
   *  mode 'lock'    – lock the words on their current beats
   *  mode 'unlock'  – unlock them (they stay where they are, as normal pins)
   * Locked words in the selection are never re-timed (only 'unlock' touches them).
   * opts.ripple: when the end of the selection moves by Δ counts, all following words move by Δ
   * as well – up to the next locked word, which stays put (and everything after it). If the
   * shifted words would run into that locked word, they are squeezed to fit in front of it.
   * Words never overlap: after the edit, positions adjusted by the overlap resolver are written
   * back as markers, so lyrics.txt always matches what is displayed.
   * Returns {text, info:{changed, skippedLocked, delta, rippled, stoppedAt, squeezed, adjusted, conflicts}}.
   */
  function retime(text, timing, from, to, mode, gStart, span, opts = {}) {
    const model = parse(text, timing);
    const all = wordsIn(model, from, to).filter((w) => w.g != null); // unmapped lyrics have no timing
    const info = { changed: 0, skippedLocked: 0, delta: 0, rippled: 0, stoppedAt: null, squeezed: 0, adjusted: 0, conflicts: 0 };
    if (!all.length) return { text, info };
    const lineOf = (w) => model.lines[w.line];
    const edits = [];
    const put = (w, spec) => { edits.push({ line: w.line, word: w.idx, spec }); info.changed++; };
    if (mode === 'lock' || mode === 'unlock') {
      for (const w of all) if (w.locked !== (mode === 'lock')) put(w, specAt(model, lineOf(w), w.g, w.dur, mode === 'lock'));
      return finish(text, timing, edits, info);
    }
    const ws = all.filter((w) => !w.locked);
    info.skippedLocked = all.length - ws.length;
    if (!ws.length) return { text, info };
    const n = ws.length;
    const endOf = (g, dur) => g + (dur || 0);
    const first = ws[0], last = ws[n - 1];
    const oldEnd = endOf(last.g, last.dur);
    let newEnd = oldEnd;
    if (mode === 'reset') ws.forEach((w) => put(w, null));
    else if (mode === 'move') {
      const delta = gStart - first.g;
      ws.forEach((w) => put(w, specAt(model, lineOf(w), w.g + delta, w.dur)));
      newEnd = oldEnd + delta;
    } else if (mode === 'spread' || mode === 'stretch') {
      const step = span / n;
      ws.forEach((w, k) => put(w, specAt(model, lineOf(w), gStart + k * step, mode === 'stretch' ? step : null)));
      newEnd = endOf(gStart + (n - 1) * step, mode === 'stretch' ? step : null);
    } else if (mode === 'squeeze') {
      const g0 = first.g, start = gStart != null ? gStart : g0;
      const length = Math.max(MIN_GAP, last.g + (last.dur || 1) - g0); // a plain last word counts as 1 count
      const f = Math.max(0.01, span / length);
      ws.forEach((w) => put(w, specAt(model, lineOf(w), start + (w.g - g0) * f, w.dur ? w.dur * f : null)));
      newEnd = endOf(start + (last.g - g0) * f, last.dur ? last.dur * f : null);
      info.factor = f;
    } else if (mode === 'hold') {
      // keep where the words are, make the phrase last `span` counts; the last word takes the rest
      const endG = first.g + span;
      ws.forEach((w, k) => {
        const next = k < n - 1 ? ws[k + 1].g : endG;
        put(w, specAt(model, lineOf(w), w.g, Math.max(0.25, next - w.g)));
      });
      newEnd = endG;
    }
    const delta = info.delta = +(newEnd - oldEnd).toFixed(4);
    if (opts.ripple && mode !== 'reset' && Math.abs(delta) > 1e-3) ripple(model, to, delta, edits, info);
    return finish(text, timing, edits, info);
  }

  /** apply edits, then write back every position the overlap resolver had to adjust */
  function finish(text, timing, edits, info) {
    let out = edits.length ? setWordTiming(text, edits) : text;
    for (let pass = 0; pass < 2; pass++) {
      const m = parse(out, timing);
      const fix = [];
      for (const line of m.lines) for (const w of line.words) {
        if (w.adjusted && !w.locked) {
          fix.push({ line: line.n, word: w.idx, spec: specAt(m, line, w.g, w.dur) });
          if (pass === 0) { info.adjusted++; if (w.squeezed) info.squeezed++; }
        }
      }
      if (pass === 0) info.conflicts = m.lines.reduce((s, l) => s + l.words.filter((w) => w.conflict).length, 0);
      if (!fix.length) break;
      out = setWordTiming(out, fix);
    }
    return { text: out, info };
  }

  /**
   * Shift every word after `after` by delta counts, stopping at the first locked word.
   * Whole lines get a line shift ({@±n}); partly affected lines get word pins. If the shifted
   * words would run into the locked word, they are squeezed proportionally to fit before it.
   */
  function ripple(model, after, delta, edits, info) {
    const moving = [], wholeLines = [];
    let lock = null;
    for (const line of model.lines) {
      if (line.n < after.line) continue;
      const rest = line.words.filter((w) => line.n > after.line || w.idx > after.word);
      if (!rest.length) continue;
      const lockAt = rest.findIndex((w) => w.locked);
      if (line.n > after.line && lockAt < 0) { wholeLines.push(line); moving.push(...rest); continue; }
      moving.push(...(lockAt < 0 ? rest : rest.slice(0, lockAt)));
      if (lockAt >= 0) { lock = rest[lockAt]; break; }
    }
    info.rippled = moving.length;
    info.stoppedAt = lock;
    if (!moving.length) return;
    const whole = new Set(wholeLines.map((l) => l.n));
    const s0 = moving[0].g;
    const e0 = Math.max(...moving.map((w) => w.g + occ(w)));
    if (lock && e0 + delta > lock.g + TOL) {
      // not enough room before the locked word: squeeze the rippled words into the gap
      const s1 = s0 + delta;
      const f = Math.max(0, Math.min(1, (lock.g - s1) / Math.max(e0 - s0, MIN_GAP)));
      for (const w of moving) {
        edits.push({ line: w.line, word: w.idx, spec: specAt(model, model.lines[w.line], s1 + (w.g - s0) * f, w.dur ? w.dur * f : null) });
      }
      info.squeezedBeforeLock = moving.length;
      return;
    }
    for (const l of wholeLines) edits.push({ line: l.n, shiftBy: delta });
    for (const w of moving) {
      if (!whole.has(w.line)) edits.push({ line: w.line, word: w.idx, spec: specAt(model, model.lines[w.line], w.g + delta, w.dur) });
    }
  }

  /**
   * Add text that is not in the original lyrics – kind 'add' (sung, <+…>) or 'note' (annotation,
   * <#…>) – at count `beat` (1-based, fractional ok) of row `rowIndex`, optionally held `dur` counts.
   * The item goes into the lyric line of that row, between the words at its time; rows without
   * lyrics (instrumental / padding rows) use the previous (or next) lyric line of the same section
   * with a cross-row marker; a section without any lyrics gets a new line for its additions.
   * Returns {text, info} (overlaps are resolved like for every timing edit).
   */
  const newInfo = () => ({ changed: 1, skippedLocked: 0, delta: 0, rippled: 0, stoppedAt: null, squeezed: 0, adjusted: 0, conflicts: 0 });

  function addItem(text, timing, rowIndex, beat, item) {
    const model = parse(text, timing);
    const row = model.rows[rowIndex];
    if (!row || !cleanAddText(item.text)) return { text, info: {} };
    const g = row.startBeat + beat - 1;
    const src = String(text || '').replace(/\r\n?/g, '\n').split('\n');
    const word = { text: cleanAddText(item.text), kind: item.kind === 'note' ? 'note' : 'add', durSpec: item.dur > 0 ? item.dur : null, locked: false };
    const sameSection = (r) => r.section === row.section;
    let host = row.line && row.rep === 0 ? row.line : null;
    for (let i = rowIndex - 1; !host && i >= 0 && sameSection(model.rows[i]); i--) { const r = model.rows[i]; if (r.line && r.rep === 0) host = r.line; }
    for (let i = rowIndex + 1; !host && i < model.rows.length && sameSection(model.rows[i]); i++) { const r = model.rows[i]; if (r.line && r.rep === 0) host = r.line; }
    if (!host && row.section.overlay && row.section.overlay.length) host = row.section.overlay[0]; // additions line of an instrumental section
    if (!host) {
      // section without lyrics: new line right after its header – it takes the section's first row
      const firstRow = row.section.verses[0].rows[0].index;
      const r = model.rows[rowIndexAt(model.rows, g)];
      Object.assign(word, { pin: +(g - r.startBeat + 1).toFixed(2), rowOff: r.index - firstRow });
      src.splice(row.section.headerLine + 1, 0, formatLine('', 0, [word]));
      return finish(src.join('\n'), timing, [], newInfo());
    }
    const spec = specAt(model, host, g, word.durSpec);
    Object.assign(word, { pin: +(+spec.pin).toFixed(2), rowOff: spec.rowOff });
    const tl = tokenizeLine(host.raw);
    let at = host.words.findIndex((w) => w.g > g + 1e-6); // before the first word that comes later
    if (at < 0) at = host.words.length;
    tl.words.splice(at, 0, word);
    src[host.src] = formatLine(host.raw.match(/^\s*/)[0], tl.shift, tl.words, tl.row);
    return finish(src.join('\n'), timing, [], newInfo());
  }

  /** change ({text, kind, dur}) or remove (null) an addition / annotation; a line left with
   *  nothing in it is removed, so its row becomes an empty (instrumental) row again */
  function editItem(text, timing, lineN, wordIdx, change) {
    const model = parse(text, timing);
    const line = model.lines[lineN];
    const src = String(text || '').replace(/\r\n?/g, '\n').split('\n');
    if (!line) return { text, info: {} };
    const tl = tokenizeLine(line.raw);
    const w = tl.words[wordIdx];
    if (!w) return { text, info: {} };
    if (!change) tl.words.splice(wordIdx, 1);
    else {
      w.text = cleanAddText(change.text) || w.text;
      if (change.kind) w.kind = change.kind;
      if (change.dur !== undefined) w.durSpec = change.dur > 0 ? change.dur : null;
    }
    if (!tl.words.length) src.splice(line.src, 1);
    else src[line.src] = formatLine(line.raw.match(/^\s*/)[0], tl.shift, tl.words, tl.row);
    return finish(src.join('\n'), timing, [], newInfo());
  }

  // ---------------------------------------------------------------- manual structure & mapping
  const UNMAPPED = 'Unmapped lyrics';
  const splitSrc = (text) => String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const join = (src) => src.join('\n').replace(/\n{3,}/g, '\n\n');

  /** set / replace one option of a section header (null removes it) */
  function setSectionOpt(src, s, key, value) {
    const opts = Object.assign({}, s.opts);
    if (value == null) delete opts[key]; else opts[key] = value;
    if (s.headerLine >= 0) src[s.headerLine] = formatHeader(s.name, opts);
    return opts;
  }

  /**
   * Automatic structure (rows from the lyrics lines) → manual structure. Nothing moves: every
   * section gets `lines=` = its current number of rows and every lyrics line a {Ln} marker for
   * the row it is on now.
   */
  function toManual(text, timing) {
    const m = parse(text, Object.assign({}, timing, { structure: 'lyrics' }));
    const src = splitSrc(text);
    for (const s of m.sections) {
      if (s.unmapped) continue;
      const firstPass = s.verses.filter((v) => v.rep === 0).flatMap((v) => v.rows);
      const first = firstPass.length ? firstPass[0].index : null;
      for (const l of [...s.paragraphs.flat(), ...s.overlay]) {
        if (l.row == null || first == null) continue;
        const tl = tokenizeLine(l.raw);
        src[l.src] = formatLine(l.raw.match(/^\s*/)[0], tl.shift, tl.words, l.row - first + 1);
      }
      if (s.headerLine >= 0) setSectionOpt(src, s, 'lines', String(firstPass.length));
    }
    let out = join(src);
    const implicit = m.sections[0] && m.sections[0].headerLine < 0 && !m.sections[0].unmapped;
    if (implicit) {
      const n = m.sections[0].verses.filter((v) => v.rep === 0).flatMap((v) => v.rows).length;
      out = formatHeader('Verse', { lines: String(n) }) + '\n' + out;
    }
    return out;
  }

  /** manual → automatic structure: row markers are removed, the lyrics lines fill the rows in
   *  order again (lines= stays as a minimum number of lines) */
  function toAutomatic(text) {
    return splitSrc(text).map((l) => (HEADER.test(l) ? l : l.replace(/^(\s*)\{L\d+\}\s*/, '$1'))).join('\n');
  }

  /** insert a lyrics line into section s at row number rowNo (keeps the lines ordered by row) */
  function insertMapped(src, s, rowNo, lineText) {
    const after = s.mapped.filter((l) => l.rowNo <= rowNo).map((l) => l.src);
    const before = s.mapped.filter((l) => l.rowNo > rowNo).map((l) => l.src);
    const at = before.length ? Math.min(...before) : after.length ? Math.max(...after) + 1 : s.headerLine + 1;
    src.splice(at, 0, lineText);
  }

  /**
   * Put lyrics line `lineN` on row `rowIndex` (manual structure). With `beat`, its first word is
   * pinned to that count. The line is moved into the row's section in lyrics.txt.
   */
  function mapLine(text, timing, lineN, rowIndex, beat) {
    const m = parse(text, Object.assign({}, timing, { structure: 'manual' }));
    const line = m.lines[lineN], r = m.rows[rowIndex];
    if (!line || !r) return { text, error: 'Nothing to map' };
    const s = r.section;
    const rowNo = s.firstRows.findIndex((x) => x.index === rowIndex) + 1;
    if (rowNo < 1) return { text, error: 'Map onto the first pass of a repeated section' };
    const tl = tokenizeLine(line.raw);
    if (beat != null && tl.words.length) {
      // first word on the chosen count; the other words keep their relative pins or flow after it
      const w0 = tl.words[0];
      Object.assign(w0, { pin: +(+beat).toFixed(2), rowOff: 0, locked: false, explicit: true });
    }
    const lineText = formatLine('', tl.shift, tl.words, rowNo);
    const src = splitSrc(text);
    src.splice(line.src, 1);                       // remove from its old place…
    const m2 = parse(join(src), Object.assign({}, timing, { structure: 'manual' }));
    const s2 = m2.sections.find((x) => x.headerLine >= 0 && x.name === s.name && x.headerLine === s.headerLine - (line.src < s.headerLine ? 1 : 0));
    if (!s2) return { text, error: 'Section not found' };
    const src2 = splitSrc(join(src));
    insertMapped(src2, s2, rowNo, lineText);       // …and put it on its row
    return finish(join(src2), Object.assign({}, timing, { structure: 'manual' }), [], newInfo());
  }

  /** move lyrics line `lineN` to [Unmapped lyrics] (created at the end when missing) */
  function unmapLine(text, lineN) {
    const m = parse(text, { structure: 'manual' });
    const line = m.lines[lineN];
    if (!line) return text;
    const tl = tokenizeLine(line.raw);
    tl.words.forEach((w) => { if (!w.locked) { w.pin = null; w.rowOff = 0; } });
    const lineText = formatLine('', 0, tl.words, null);
    const src = splitSrc(text);
    src.splice(line.src, 1);
    let hdr = src.findIndex((l) => { const hm = l.match(HEADER); return hm && kindOf(parseHeader(hm[1]).name) === 'unmapped'; });
    if (hdr < 0) { while (src.length && !src[src.length - 1].trim()) src.pop(); src.push('', `[${UNMAPPED}]`); hdr = src.length - 1; }
    let end = hdr + 1;
    while (end < src.length && !HEADER.test(src[end])) end++;
    while (end > hdr + 1 && !src[end - 1].trim()) end--;
    src.splice(end, 0, lineText);
    return join(src);
  }

  /** add pasted lyrics (one line each) to [Unmapped lyrics] */
  function addUnmapped(text, lyricsText) {
    let out = text;
    const add = splitSrc(lyricsText).map((l) => l.trim()).filter((l) => l && !HEADER.test(l));
    if (!add.length) return text;
    const src = splitSrc(out);
    let hdr = src.findIndex((l) => { const hm = l.match(HEADER); return hm && kindOf(parseHeader(hm[1]).name) === 'unmapped'; });
    if (hdr < 0) { while (src.length && !src[src.length - 1].trim()) src.pop(); src.push('', `[${UNMAPPED}]`); hdr = src.length - 1; }
    let end = hdr + 1;
    while (end < src.length && !HEADER.test(src[end])) end++;
    while (end > hdr + 1 && !src[end - 1].trim()) end--;
    src.splice(end, 0, ...add);
    out = join(src);
    return out;
  }

  /** map every unmapped line, in order, onto the next free rows after the last mapped one */
  function autoMap(text, timing) {
    let out = text;
    for (let guard = 0; guard < 500; guard++) {
      const m = parse(out, Object.assign({}, timing, { structure: 'manual' }));
      const un = m.sections.find((s) => s.unmapped);
      const next = un && un.paragraphs.flat()[0];
      if (!next) break;
      const used = new Set(m.lines.filter((l) => l.row != null).map((l) => l.row));
      const lastUsed = Math.max(-1, ...used);
      const free = m.rows.find((r) => r.index > lastUsed && r.rep === 0 && !r.hidden && !used.has(r.index));
      if (!free) break;
      const res = mapLine(out, timing, next.n, free.index);
      if (res.error) break;
      out = res.text;
    }
    return out;
  }

  /** manual structure: add (+1) / remove (−1) a line at the end of a section */
  function changeSectionLines(text, timing, sectionId, delta) {
    const m = parse(text, Object.assign({}, timing, { structure: 'manual' }));
    const s = m.sections.find((x) => x.id === sectionId);
    if (!s || s.headerLine < 0) return { text, error: 'This section has no header' };
    const cur = s.firstRows.length, n = cur + delta;
    if (n < 1) return { text, error: 'A section needs at least one line' };
    const lastUsed = Math.max(0, ...s.mapped.map((l) => l.rowNo));
    if (n < lastUsed) return { text, error: `Line ${lastUsed} of this section has lyrics – unmap them first` };
    const src = splitSrc(text);
    setSectionOpt(src, s, 'lines', String(n));
    return { text: src.join('\n') };
  }

  function clearBeats(text, lyricLine) {
    const model = parse(text);
    const line = lyricLine == null ? null : model.lines[lyricLine];
    // removes pins, holds and line shifts – but keeps locked words ("…!}")
    const strip = (s) => s.replace(/(^|\s)\{[+\-\d.:~@]*\}/g, '$1').replace(/^(\s*)\s+/, '$1');
    if (line) { model.src[line.src] = strip(line.raw); return model.src.join('\n'); }
    return model.src.map((l) => (HEADER.test(l) ? l : strip(l))).join('\n');
  }

  /** replace a section header line */
  function setHeader(text, headerLine, name, opts) {
    const src = String(text).replace(/\r\n?/g, '\n').split('\n');
    src[headerLine] = formatHeader(name, opts);
    return src.join('\n');
  }

  /** insert a new section header before raw source line `at` (or at end) */
  function insertSection(text, at, name, opts) {
    const src = String(text || '').replace(/\r\n?/g, '\n').split('\n');
    const hdr = formatHeader(name, opts);
    if (at == null || at >= src.length) {
      while (src.length && !src[src.length - 1].trim()) src.pop();
      src.push('', hdr);
    } else if (at <= 0) src.unshift(hdr, '');
    else src.splice(at, 0, '', hdr);
    return src.join('\n').replace(/^\n+/, '');
  }

  /**
   * beat <-> time for the whole song: from a tempo map (anchors {beat, time}) when present,
   * otherwise from the rows' constant-tempo timing (song BPM / section bpm=). null without tempo.
   */
  function buildTimeline(rows, tempoMap, bpm) {
    if (tempoMap && tempoMap.length && CH.tempo) return CH.tempo.mapTimeline(tempoMap, bpm);
    if (!rows.length || rows[0].start == null) return null;
    const last = rows[rows.length - 1];
    const byBeat = (b) => rows[b >= last.startBeat + last.beats ? rows.length - 1 : rowIndexAt(rows, Math.max(0, b))];
    const byTime = (t) => {
      let lo = 0, hi = rows.length - 1;
      while (lo < hi) { const m = (lo + hi + 1) >> 1; if (rows[m].start <= t) lo = m; else hi = m - 1; }
      return rows[lo];
    };
    return {
      beatToTime: (b) => { const r = byBeat(b); return r.start + (b - r.startBeat) * r.beatDur; },
      timeToBeat: (t) => { const r = byTime(t); return r.startBeat + (t - r.start) / r.beatDur; },
    };
  }

  /** the row and count (1-based) playing at song time `time`, or null */
  function rowAtTime(model, time) {
    const tl = model.timeline;
    if (!tl || time == null) return null;
    const b = tl.timeToBeat(time);
    if (!(b >= 0) || b >= model.totalBeats) return null;
    const r = model.rows[rowIndexAt(model.rows, b)];
    return { row: r, beat: Math.min(r.beats, Math.floor(b - r.startBeat + 1e-6) + 1), position: b };
  }

  return { parse, parseHeader, formatHeader, tokenize, tokenizeLine, addItem, editItem, toManual, toAutomatic, mapLine, unmapLine, addUnmapped, autoMap, changeSectionLines, rangeText, cmp, setWordTiming, specAt, wordsIn, globalBeat, retime, rowIndexAt, clearBeats, setHeader, insertSection, rowAtTime, kindOf, parseMeter };
})();
