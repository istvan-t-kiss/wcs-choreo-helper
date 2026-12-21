/* Lyrics model: parsing of the plain-text lyrics file and the musical layout (sections, verses,
 * lines, beats, timing).
 *
 * Plain text format (lyrics.txt) – stays readable and diff-friendly:
 *
 *   [Intro | lines=2]                 <- section header, optional settings after "|"
 *   [Verse 1]
 *   {1}When the {3}night has {5}come   <- optional {beat} markers pin a word to a count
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
  const MARK = /^\{(\d+(?:\.\d+)?)\}(.*)$/;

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

  function tokenize(raw) {
    const toks = raw.trim() ? raw.trim().split(/\s+/) : [];
    const words = [];
    let pending = null;
    for (const t of toks) {
      const m = t.match(MARK);
      if (m && !m[2]) { pending = parseFloat(m[1]); continue; }
      if (m) words.push({ text: m[2], beat: parseFloat(m[1]), explicit: true });
      else words.push({ text: t, beat: pending, explicit: pending != null });
      pending = null;
    }
    return words;
  }

  function distribute(words, B) {
    const n = words.length;
    if (!n) return;
    const pins = [];
    words.forEach((w, i) => { if (w.explicit) pins.push([i, Math.min(Math.max(w.beat, 1), B + 0.99)]); });
    const fill = (i0, b0, i1, b1) => { // exclusive both ends, words strictly between
      for (let j = i0 + 1; j < i1; j++) words[j].beat = b0 + ((j - i0) * (b1 - b0)) / (i1 - i0);
    };
    if (!pins.length) { fill(-1, 1 - B / n, n, B + 1); return; }
    fill(-1, 1 - (pins[0][1] - 1) / Math.max(pins[0][0], 1), pins[0][0], pins[0][1]);
    for (let k = 0; k < pins.length - 1; k++) fill(pins[k][0], pins[k][1], pins[k + 1][0], pins[k + 1][1]);
    const [li, lb] = pins[pins.length - 1];
    fill(li, lb, n, B + 1);
    for (const [i, b] of pins) words[i].beat = b;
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
      const line = { n: lyricNo++, src: i, raw, words: tokenize(raw) };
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
            if (line && rep === 0) distribute(line.words, B);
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
    return { sections, lines, rows, timing: g, totalBeats: beatCursor, src };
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

  /** rewrite the {beat} marker of one word in the source text */
  function setWordBeat(text, lyricLine, wordIdx, beat) {
    const model = parse(text);
    const line = model.lines[lyricLine];
    if (!line) return text;
    const words = tokenize(line.raw);
    if (!words[wordIdx]) return text;
    words[wordIdx].explicit = beat != null;
    words[wordIdx].beat = beat;
    const rebuilt = words.map((w) => (w.explicit ? `{${+(+w.beat).toFixed(2)}}` : '') + w.text).join(' ');
    const lead = line.raw.match(/^\s*/)[0];
    model.src[line.src] = lead + rebuilt;
    return model.src.join('\n');
  }

  function clearBeats(text, lyricLine) {
    const model = parse(text);
    const line = lyricLine == null ? null : model.lines[lyricLine];
    const strip = (s) => s.replace(/(^|\s)\{\d+(?:\.\d+)?\}/g, '$1');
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

  return { parse, parseHeader, formatHeader, tokenize, rangeText, cmp, setWordBeat, clearBeats, setHeader, insertSection, rowAtTime, kindOf, parseMeter };
})();
