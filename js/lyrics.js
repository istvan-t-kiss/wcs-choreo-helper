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

  const KINDS = [
    ['intro', /^intro/i], ['outro', /^(outro|ending|coda)/i], ['prechorus', /^pre-?chorus/i],
    ['chorus', /^(chorus|refrain|hook)/i], ['bridge', /^bridge/i], ['break', /^(break|instrumental|solo|interlude)/i],
    ['verse', /^verse/i],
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
  function tokenizeLine(raw) {
    const toks = raw.trim() ? raw.trim().split(/\s+/) : [];
    const words = [];
    let pending = null, shift = 0;
    for (const t of toks) {
      const sm = t.match(SHIFT);
      if (sm) { shift += parseFloat(sm[1]); continue; }
      const mk = parseMark(t);
      if (mk && !mk.rest) { pending = mk; continue; }
      const spec = mk || pending || { rowOff: 0, pin: null, dur: null, lock: false };
      words.push({
        text: mk ? mk.rest : t, pin: spec.pin, rowOff: spec.pin != null ? spec.rowOff : 0, durSpec: spec.dur,
        locked: !!spec.lock, explicit: spec.pin != null || spec.dur != null,
      });
      pending = null;
    }
    return { shift, words };
  }
  const tokenize = (raw) => tokenizeLine(raw).words;
  const formatLine = (lead, shift, words) => lead + formatShift(shift) + words.map((w) => formatMark(w) + w.text).join(' ');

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
    const words = line.words, n = words.length;
    if (!n) return;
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
          s = Math.min(start, pB - W);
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
    for (const w of words) {
      w.g = Math.min(Math.max(w.g, 0), total - 0.01);
      w.dur = w.durSpec || null;
      const r = rows[rowIndexAt(rows, w.g)];
      w.row = r.index;
      w.beat = w.g - r.startBeat + 1;
      w.time = r.start != null ? r.start + (w.beat - 1) * r.beatDur : null;
      w.moved = w.row !== line.row;
    }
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
      const line = { n: lyricNo++, src: i, raw, words: tl.words, shift: tl.shift };
      line.words.forEach((w, wi) => { w.idx = wi; w.line = line.n; });
      lines.push(line);
      cur.paragraphs[cur.paragraphs.length - 1].push(line);
    });

    // layout: verses / rows / timing
    const rows = [];
    let t = g.offset, beatCursor = 0, bodyVerse = 0;
    for (const s of sections) {
      s.paragraphs = s.paragraphs.filter((p) => p.length);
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
      // build verses: each paragraph starts a verse; split long paragraphs; pad short ones
      const verses = [];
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
    }
    // word placement on the global beat axis (may land in other rows / sections)
    const rowWords = new Map(); // row index -> words displayed in that row
    const bands = new Map();    // row index -> held-word (melisma) segments
    const push = (map, k, v) => { if (!map.has(k)) map.set(k, []); map.get(k).push(v); };
    if (rows.length) {
      for (const line of lines) {
        placeLine(line, rows);
        for (const w of line.words) {
          push(rowWords, w.row, w);
          if (!w.dur) continue;
          const gEnd = w.g + w.dur;
          for (let ri = w.row; ri < rows.length && rows[ri].startBeat < gEnd - 1e-6; ri++) {
            const r = rows[ri];
            const a = Math.max(w.g, r.startBeat), b = Math.min(gEnd, r.startBeat + r.beats);
            push(bands, ri, {
              word: w, from: Math.floor(a - r.startBeat + 1e-6), to: Math.max(Math.ceil(b - r.startBeat - 1e-6), Math.floor(a - r.startBeat + 1e-6) + 1),
              first: ri === w.row, last: gEnd <= r.startBeat + r.beats + 1e-6,
            });
          }
        }
      }
      for (const ws of rowWords.values()) ws.sort((a, b) => a.g - b.g);
    }
    return { sections, lines, rows, rowWords, bands, timing: g, totalBeats: beatCursor, src };
  }

  /** text of a word range */
  function rangeText(model, from, to) {
    const out = [];
    for (const l of model.lines) {
      if (l.n < from.line || l.n > to.line) continue;
      for (const w of l.words) {
        if (cmp({ line: l.n, word: w.idx }, from) >= 0 && cmp({ line: l.n, word: w.idx }, to) <= 0) out.push(w.text);
      }
    }
    return out.join(' ');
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
      src[line.src] = formatLine(line.raw.match(/^\s*/)[0], tl.shift, tl.words);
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
   *  mode 'hold'    – keep positions, hold the selection for `span` counts in total
   *  mode 'reset'   – remove the markers (words flow automatically again)
   *  mode 'lock'    – lock the words on their current beats
   *  mode 'unlock'  – unlock them (they stay where they are, as normal pins)
   * Locked words in the selection are never re-timed (only 'unlock' touches them).
   * opts.ripple: when the end of the selection moves by Δ counts, all following words move by Δ
   * as well – up to the next locked word, which stays put (and everything after it).
   * Returns {text, info:{changed, skippedLocked, delta, rippled, stoppedAt}}.
   */
  function retime(text, timing, from, to, mode, gStart, span, opts = {}) {
    const model = parse(text, timing);
    const all = wordsIn(model, from, to);
    const info = { changed: 0, skippedLocked: 0, delta: 0, rippled: 0, stoppedAt: null };
    if (!all.length) return { text, info };
    const lineOf = (w) => model.lines[w.line];
    const edits = [];
    const put = (w, spec) => { edits.push({ line: w.line, word: w.idx, spec }); info.changed++; };
    if (mode === 'lock' || mode === 'unlock') {
      for (const w of all) if (w.locked !== (mode === 'lock')) put(w, specAt(model, lineOf(w), w.g, w.durSpec, mode === 'lock'));
      return { text: edits.length ? setWordTiming(text, edits) : text, info };
    }
    const ws = all.filter((w) => !w.locked);
    info.skippedLocked = all.length - ws.length;
    if (!ws.length) return { text, info };
    const n = ws.length;
    const endOf = (g, dur) => g + (dur || 0);
    const last = ws[n - 1];
    const oldEnd = endOf(last.g, last.durSpec);
    let newEnd = oldEnd;
    if (mode === 'reset') ws.forEach((w) => put(w, null));
    else if (mode === 'move') {
      const delta = gStart - ws[0].g;
      ws.forEach((w) => put(w, specAt(model, lineOf(w), w.g + delta, w.durSpec)));
      newEnd = oldEnd + delta;
    } else if (mode === 'spread' || mode === 'stretch') {
      const step = span / n;
      ws.forEach((w, k) => put(w, specAt(model, lineOf(w), gStart + k * step, mode === 'stretch' ? step : null)));
      newEnd = endOf(gStart + (n - 1) * step, mode === 'stretch' ? step : null);
    } else if (mode === 'hold') {
      // keep where the words are, make the phrase last `span` counts; the last word takes the rest
      const startG = ws[0].g, endG = startG + span;
      ws.forEach((w, k) => {
        const next = k < n - 1 ? ws[k + 1].g : endG;
        put(w, specAt(model, lineOf(w), w.g, Math.max(0.25, next - w.g)));
      });
      newEnd = endG;
    }
    const delta = info.delta = +(newEnd - oldEnd).toFixed(4);
    if (opts.ripple && mode !== 'reset' && Math.abs(delta) > 1e-3) ripple(model, to, delta, edits, info);
    return { text: setWordTiming(text, edits), info };
  }

  /** shift every word after `after` by delta counts, stopping at the first locked word */
  function ripple(model, after, delta, edits, info) {
    let lastEnd = null; // end (start + hold) of the last shifted word, after the shift
    const track = (w) => { lastEnd = Math.max(lastEnd == null ? -Infinity : lastEnd, w.g + delta + (w.durSpec || 0)); info.rippled++; };
    for (const line of model.lines) {
      if (line.n < after.line) continue;
      const rest = line.words.filter((w) => line.n > after.line || w.idx > after.word);
      if (!rest.length) continue;
      const lockAt = rest.findIndex((w) => w.locked);
      const whole = line.n > after.line && lockAt < 0;
      if (whole) { edits.push({ line: line.n, shiftBy: delta }); rest.forEach(track); continue; }
      // partial line: pin the moving words individually
      const moving = lockAt < 0 ? rest : rest.slice(0, lockAt);
      for (const w of moving) { edits.push({ line: w.line, word: w.idx, spec: specAt(model, line, w.g + delta, w.durSpec) }); track(w); }
      if (lockAt >= 0) {
        const L = info.stoppedAt = rest[lockAt];
        // shifted words now reach the locked word? (a plain word occupies at least ¼ count)
        info.collision = lastEnd != null && lastEnd > L.g - 0.25 + 1e-6;
        return;
      }
    }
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

  /** find the global beat position (fractional row index + beat) for a time */
  function rowAtTime(model, time) {
    for (const r of model.rows) if (r.start != null && time >= r.start && time < r.end) {
      return { row: r, beat: Math.floor((time - r.start) / r.beatDur) + 1 };
    }
    return null;
  }

  return { parse, parseHeader, formatHeader, tokenize, tokenizeLine, rangeText, cmp, setWordTiming, specAt, wordsIn, globalBeat, retime, rowIndexAt, clearBeats, setHeader, insertSection, rowAtTime, kindOf, parseMeter };
})();
