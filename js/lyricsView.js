/* Left pane: lyrics laid out on musical counts. */
'use strict';

CH.lyricsView = (() => {
  const { h, $, $$, fmtTime, toast, modal, debounce } = CH.util;
  const L = CH.lyrics;
  let root, content, editor, app;
  let editMode = false;
  let selection = null; // {from:{line,word}, to:{line,word}, quote} or {start,end} (time)
  let countSel = null;  // first count clicked with shift (time range)
  let lastNow = null;

  const KIND_LABEL = { intro: 'Intro', outro: 'Outro', chorus: 'Chorus', prechorus: 'Pre-chorus', bridge: 'Bridge', break: 'Break', verse: 'Verse', section: 'Section' };

  function init(_app) {
    app = _app;
    root = $('#lyrics-pane');
    content = $('#lyrics-content');
    editor = $('#lyrics-editor');

    // timing toolbar
    const tb = $('#timing-bar');
    tb.addEventListener('change', (e) => {
      const f = e.target.name;
      if (!f || !app.project) return;
      const t = app.project.meta.timing;
      t[f] = ['beatsPerLine', 'linesPerVerse', 'versesShown'].includes(f) ? (parseInt(e.target.value, 10) || 0) : e.target.value;
      if (f === 'meter' && e.target.value === 'custom') {
        CH.util.prompt('Custom meter', 'Time signature (e.g. 6/8, 5/4, 7/8)', '6/8').then((v) => {
          if (v && /^\d+\/\d+$/.test(v.trim())) { t.meter = v.trim(); app.project.touch('timing'); } else syncToolbar();
        });
        return;
      }
      app.project.touch('timing');
    });

    $('#ripple').checked = CH.settings.get('ripple') !== false;
    $('#ripple').addEventListener('change', (e) => CH.settings.set('ripple', e.target.checked));
    $('#btn-edit-lyrics').addEventListener('click', () => setEditMode(!editMode));
    $('#btn-open-lyrics').addEventListener('click', openLyricsFile);
    $('#btn-add-section').addEventListener('click', addSectionDialog);
    $('#btn-clear-beats').addEventListener('click', async () => {
      if (!(await CH.util.confirm('Reset word timing', 'Remove all manual word placements, holds and line shifts, and spread words evenly again? Locked 🔒 words are kept.', 'Reset'))) return;
      app.project.lyrics = L.clearBeats(app.project.lyrics);
      app.project.touch('lyrics');
    });

    const onEdit = debounce(() => { app.project.lyrics = editor.value; app.project.touch('lyrics-text'); }, 400);
    editor.addEventListener('input', onEdit);

    content.addEventListener('mouseup', onMouseUp);
    // pane resized (window, splitter): re-stack words on their lanes
    if (window.ResizeObserver) {
      let lastW = 0;
      const relayout = debounce(layoutLanes, 60);
      new ResizeObserver(() => { if (content.clientWidth !== lastW) { lastW = content.clientWidth; relayout(); } }).observe(content);
    }
    content.addEventListener('click', onClick);
    // double-click: on an addition / annotation -> edit it; on free space of a line -> add there
    content.addEventListener('dblclick', (e) => {
      const w = e.target.closest('.w.added, .w.note');
      if (w && !w.classList.contains('ghost')) { window.getSelection().removeAllRanges(); itemDialog({ line: +w.dataset.l, word: +w.dataset.w }); return; }
      if (e.target.closest('.w') || e.target.closest('.count')) return; // words: normal word selection; counts: play
      const t = dropTarget(e);
      if (!t) return;
      window.getSelection().removeAllRanges();
      itemDialog({ row: t.row.index, beat: t.beat });
    });
    // words are draggable only while Alt is held, so a normal mouse drag selects text
    content.addEventListener('mousedown', (e) => {
      const w = e.target.closest && e.target.closest('.w:not(.ghost)');
      if (w && e.altKey) w.draggable = true;
    });
    document.addEventListener('mouseup', () => $$('.w[draggable="true"]', content).forEach((x) => { x.draggable = false; }));
    content.addEventListener('dragstart', onDragStart);
    content.addEventListener('dragover', onDragOver);
    content.addEventListener('dragleave', (e) => e.target.classList && e.target.classList.remove('drop-hover'));
    content.addEventListener('drop', onDrop);
    // the selection popup closes on any click outside it (a new text selection opens a new one;
    // shift+click on a count keeps the time-range marking), when the lyrics scroll, and with Esc / ✕
    document.addEventListener('mousedown', (e) => {
      if (e.target.closest('#sel-pop')) return;
      const hadPopup = !!$('#sel-pop');
      hidePopover(e.shiftKey && !!e.target.closest('.count'));
      // also drop the text selection the popup belonged to – clicks on non-text parts (counts,
      // buttons) would otherwise leave it highlighted, and dragging over it would start a text drag
      if (hadPopup) {
        const s = window.getSelection();
        if (s && !s.isCollapsed && s.anchorNode && content.contains(s.anchorNode)) s.removeAllRanges();
      }
    });
    content.addEventListener('scroll', () => { if ($('#sel-pop')) dismissSelection(); }, { passive: true });
    window.addEventListener('resize', () => { if ($('#sel-pop')) dismissSelection(); });
    // allow dropping a .txt file onto the pane
    root.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
    root.addEventListener('drop', async (e) => {
      const f = e.dataTransfer.files && e.dataTransfer.files[0];
      if (f && /text|\.txt$|\.lrc$/.test(f.type + f.name)) { e.preventDefault(); loadLyricsText(await f.text()); }
    });
  }

  function syncToolbar() {
    const t = app.project.meta.timing;
    const tb = $('#timing-bar');
    const meterSel = tb.elements.meter;
    if (![...meterSel.options].some((o) => o.value === t.meter)) meterSel.insertBefore(h('option', { value: t.meter }, t.meter), meterSel.lastElementChild);
    meterSel.value = t.meter;
    tb.elements.beatsPerLine.value = t.beatsPerLine;
    tb.elements.linesPerVerse.value = t.linesPerVerse;
    tb.elements.versesShown.value = t.versesShown || 0;
    tb.elements.countStyle.value = t.countStyle || 'line';
  }

  function setEditMode(on) {
    editMode = on;
    root.classList.toggle('editing', on);
    $('#btn-edit-lyrics').textContent = on ? '✓ Done editing' : '✎ Edit lyrics';
    if (on) { editor.value = app.project.lyrics; editor.focus(); } else render();
  }

  async function openLyricsFile() {
    const f = await CH.util.pickFile('.txt,.lrc,.md,text/plain');
    if (f) loadLyricsText(await f.text());
  }

  async function loadLyricsText(txt) {
    // strip LRC timestamps "[00:12.34]"
    txt = txt.replace(/^\s*\[\d+:\d+(?:\.\d+)?\]\s*/gm, '');
    if (app.project.meta.timing.structure === 'manual') { // manual structure: keep it, add the lines as unmapped lyrics
      await app.project.commit('Before adding lyrics');
      app.project.lyrics = L.addUnmapped(app.project.lyrics, txt);
      app.project.touch('lyrics');
      toast('Added as unmapped lyrics – map them in 🔗 Structure & mapping', 'info', 5000);
      return;
    }
    if (app.project.lyrics.trim() && !(await CH.util.confirm('Replace lyrics', 'Replace the current lyrics with the file content? (The previous version stays in the history.)', 'Replace'))) return;
    // strip LRC timestamps "[00:12.34]"
    txt = txt.replace(/^\s*\[\d+:\d+(?:\.\d+)?\]\s*/gm, '');
    await app.project.commit('Before replacing lyrics');
    app.project.lyrics = txt;
    app.project.touch('lyrics');
    if (editMode) editor.value = txt;
  }

  // ---------- rendering ----------
  function linkIndex() {
    // word key -> idea ids ; plus list of time ranges
    const words = new Map();
    const times = [];
    for (const idea of app.project.ideas) for (const ln of idea.links || []) {
      if (ln.type === 'lyrics' && ln.from && ln.to && !ln.stale) {
        for (const l of app.model.lines) {
          if (l.n < ln.from.line || l.n > ln.to.line) continue;
          for (const w of l.words) {
            const k = { line: l.n, word: w.idx };
            if (L.cmp(k, ln.from) >= 0 && L.cmp(k, ln.to) <= 0) {
              const key = l.n + ':' + w.idx;
              if (!words.has(key)) words.set(key, []);
              words.get(key).push(idea.id);
            }
          }
        }
      } else if (ln.type === 'time' && ln.start != null) {
        times.push({ start: +ln.start, end: ln.end != null ? +ln.end : +ln.start + 0.01, id: idea.id });
      }
    }
    return { words, times };
  }

  function render() {
    if (!app.project) return;
    syncToolbar();
    if (editMode) return;
    const model = app.model;
    const idx = linkIndex();
    const maxBeats = Math.max(1, ...model.rows.map((r) => r.beats)); // one count = same width everywhere
    const frag = document.createDocumentFragment();
    if (!app.project.lyrics.trim()) {
      frag.appendChild(h('div.empty',
        h('h3', 'No lyrics yet'),
        h('p', 'Paste the lyrics, open a .txt file, or drop one here. Use [Intro], [Verse], [Chorus], [Bridge], [Outro] lines to mark sections – or add sections with the “+ Section” button.'),
        h('div.row', h('button.primary', { on: { click: () => setEditMode(true) } }, '✎ Paste / type lyrics'),
          h('button', { on: { click: openLyricsFile } }, '📂 Open lyrics file'))));
    }
    let bodyVerseNo = 0;
    for (const s of model.sections) {
      if (s.unmapped) continue; // [Unmapped lyrics] are not part of the structure (see 🔗 Structure & mapping)
      const sec = h('section.lsec.k-' + s.kind, { dataset: { sid: s.id } });
      const tm = s.timing;
      const first = s.verses.find((v) => v.rows.length);
      const startT = first && first.rows[0].start;
      const custom = Object.keys(s.opts).length > 0;
      sec.appendChild(h('header.lsec-head',
        h('span.kind-badge', KIND_LABEL[s.kind] || s.kind),
        h('strong', s.name),
        h('span.muted', ` ${tm.meter} · ${tm.beatsPerLine} counts/line · ${tm.linesPerVerse} lines/verse` + (tm.bpm ? ` · ${tm.bpm} BPM` : '') + (tm.repeat > 1 ? ` · ×${tm.repeat}` : '')),
        custom ? h('span.chip.small', 'custom timing') : null,
        startT != null ? h('button.time-btn', { title: 'Play from here', dataset: { seek: startT } }, '▶ ' + fmtTime(startT)) : null,
        h('span.spacer'),
        model.timing.manual && s.headerLine >= 0 ? h('span.sec-lines',
          h('button.icon.ghost.small', { title: 'Remove the last line of counts of this section', on: { click: () => CH.mapping.changeLines(s.id, -1) } }, '− line'),
          h('button.icon.ghost.small', { title: 'Add a line of counts to this section', on: { click: () => CH.mapping.changeLines(s.id, +1) } }, '＋ line')) : null,
        h('button.icon.ghost', { title: 'Section settings', on: { click: () => sectionDialog(s) } }, '⚙'),
      ));
      for (const v of s.verses) {
        if (v.hidden) continue;
        if (s.body && v.rep === 0) bodyVerseNo++;
        const vEl = h('div.verse', h('div.verse-label', s.body ? `Verse ${bodyVerseNo}` : `${s.name} ${s.verses.length > 1 ? v.index + 1 : ''}`, v.rep ? ` (repeat ${v.rep + 1})` : ''));
        for (const r of v.rows) vEl.appendChild(renderRow(r, idx, maxBeats));
        sec.appendChild(vEl);
      }
      frag.appendChild(sec);
    }
    content.innerHTML = '';
    content.appendChild(frag);
    layoutLanes();
    lastNow = null;
    if (selection && selection.from) markSelection();
    if (CH.mapping && document.body.dataset.tab === 'mapping-tab') CH.mapping.render();
  }

  const beatLabel = (b) => {
    const whole = Math.floor(b + 1e-6), frac = b - whole;
    const sub = Math.abs(frac - 0.5) < 0.01 ? '&' : Math.abs(frac - 0.25) < 0.01 ? 'e' : Math.abs(frac - 0.75) < 0.01 ? 'a' : frac > 0.01 ? '+' + frac.toFixed(2).slice(1) : '';
    return whole + sub;
  };

  function wordSpan(w, idx, ghost) {
    const kindCls = w.kind === 'add' ? '.added' : w.kind === 'note' ? '.note' : '';
    if (ghost) return h('span.w.ghost' + kindCls + (w.dur ? '.melisma' : ''), w.text);
    const ids = idx.words.get(w.line + ':' + w.idx);
    const cls = '.w' + kindCls + (w.explicit ? '.pinned' : '') + (w.dur ? '.melisma' : '') + (w.moved ? '.moved' : '') + (w.locked ? '.locked' : '') +
      (w.adjusted ? '.adjusted' : '') + (w.conflict ? '.conflict' : '') +
      (ids ? '.linked' : '') + (ids && ids.length > 1 ? '.multi' : '');
    const timing = (w.kind === 'add' ? '＋ added lyrics (not in the original) – double-click to edit or remove\n'
      : w.kind === 'note' ? '✎ annotation (not sung) – double-click to edit or remove\n' : '') +
      (w.conflict ? '⚠ collides with another locked word – unlock one of them\n' : '') +
      (w.adjusted ? `↷ ${w.squeezed ? 'squeezed' : 'moved'} so it does not overlap (its marker says count ${beatLabel(w.rawG - app.model.rows[L.rowIndexAt(app.model.rows, w.rawG)].startBeat + 1)}) – any timing edit writes the fixed position\n` : '') +
      (w.locked ? '🔒 locked on ' : '') + `count ${beatLabel(w.beat)}` + (w.dur ? `, held ${+w.dur.toFixed(2)} counts (melisma)` : '') +
      (w.moved ? `, placed outside its own line (lyrics line ${w.line + 1})` : '') + (w.time != null ? ` @ ${fmtTime(w.time, 2)}` : '');
    return h('span' + cls, {
      dataset: { l: w.line, w: w.idx, ideas: ids ? ids.join(',') : '' },
      title: (ids ? `${ids.length} linked idea(s) – click to show\n` : '') + timing + '\nAlt+drag onto any count to move it · select words for more timing options',
    }, w.text);
  }

  /*
   * Row layout: the counts are a fixed ruler – every count has the same width in the whole song
   * (a row is B / maxBeats of the full width). Words and held-word bands are positioned at their
   * exact (fractional) beat on top of it and never change the width of a count; words that do
   * not fit side by side are stacked on extra text lanes (see layoutLanes).
   */
  function renderRow(r, idx, maxBeats) {
    const B = r.beats;
    const model = app.model;
    const pct = (beats) => (beats / B) * 100 + '%';
    const own = model.rowWords.get(r.index) || [];
    const ghosts = r.rep > 0 && r.line ? r.line.words.filter((w) => w.row === r.line.row) : [];
    const bands = model.bands.get(r.index) || [];
    const bar = r.beatsPerBar;
    // words: absolute, at their beat, over a faint beat / bar grid
    const wl = h('div.wlayer', {
      style: {
        backgroundImage: 'linear-gradient(to right, var(--bar) 1px, transparent 1px), linear-gradient(to right, var(--grid) 1px, transparent 1px)',
        backgroundSize: `${pct(bar)} 100%, ${pct(1)} 100%`,
      },
    });
    // repeated sections also show the words of the first pass as ghosts
    const words = [...own.map((w) => [w, false]), ...ghosts.map((w) => [w, true])].sort((a, b) => a[0].beat - b[0].beat);
    for (const [w, ghost] of words) {
      const s = wordSpan(w, idx, ghost);
      s.style.left = pct(Math.max(0, w.beat - 1));
      wl.appendChild(s);
    }
    // held words (melisma): bands at exact fractional start / end, continuing across rows / sections
    const held = new Set();
    const bl = bands.length ? h('div.blayer') : null;
    for (const b of bands) {
      for (let c = Math.floor(b.fa + 1e-6); c < b.fb - 1e-6; c++) held.add(c);
      bl.appendChild(h('div.mel' + (b.first ? '.first' : '.cont') + (b.last ? '.last' : ''), {
        style: { left: pct(b.fa), width: pct(Math.max(0.05, b.fb - b.fa)) },
        title: `“${b.word.text}” held for ${+b.word.dur.toFixed(2)} counts`,
        dataset: { l: b.word.line, w: b.word.idx },
      }, b.first ? '' : '⌒ ' + b.word.text));
    }
    // counts: all the same width
    const grid = h('div.lgrid', { style: { gridTemplateColumns: `repeat(${B}, minmax(0, 1fr))` } });
    for (let i = 0; i < B; i++) {
      const t = model.timeline ? model.timeline.beatToTime(r.startBeat + i) : null;
      let linked = null;
      if (t != null && idx.times.length) {
        const ids = idx.times.filter((x) => t + r.beatDur > x.start && t < x.end).map((x) => x.id);
        if (ids.length) linked = ids;
      }
      const label = r.countStyle === 'bar' ? (i % r.beatsPerBar) + 1 : i + 1;
      grid.appendChild(h('div.count' + (i % r.beatsPerBar === 0 ? '.bar' : '') + (linked ? '.tlinked' : '') + (held.has(i) ? '.held' : ''), {
        dataset: { row: r.index, beat: i + 1, t: t != null ? t : '', ideas: linked ? linked.join(',') : '' },
        title: (t != null ? fmtTime(t, 2) + ' – click to play from here, shift+click to select a time range, Ctrl/⌘+click while playing: “this count is now” (tempo anchor)' : 'Set the BPM to enable timing') + (linked ? `\n${linked.length} idea(s) at this time` : ''),
      }, String(label)));
    }
    const hasPins = r.line && (r.line.shift || r.line.words.some((w) => w.explicit && !w.locked));
    const shift = r.line && r.rep === 0 && r.line.shift;
    return h('div.lrow' + (words.length ? '' : '.empty'), { dataset: { row: r.index } },
      h('div.lgutter',
        r.start != null ? h('button.time-btn.small', { dataset: { seek: r.start }, title: 'Play from this line' }, fmtTime(r.start)) : h('span.muted.small', '#' + (r.index + 1)),
        shift ? h('span.shift-badge', { title: `This lyrics line is shifted by ${shift > 0 ? '+' : ''}${+shift.toFixed(2)} counts (ripple) – locked words are not affected` }, (shift > 0 ? '⇉+' : '⇇') + +shift.toFixed(2)) : null,
        model.tempoMapped && r.start != null ? h('button.tempo-badge', { dataset: { linetempo: r.index }, title: 'Tempo of this line (tempo map) – click to fine-tune it with − / +' }, '♩' + ((60 * r.beats) / (r.end - r.start)).toFixed(1)) : null,
        h('button.icon.ghost.small.add-btn', { title: 'Add lyrics or an annotation to this line (or double-click anywhere on the line at the right count)', dataset: { addrow: r.index } }, '＋'),
        hasPins && r.rep === 0 ? h('button.icon.ghost.small', { title: 'Reset word timing of this lyrics line (locked words are kept)', dataset: { reset: r.line.n } }, '↺') : null),
      h('div.lbody', { style: { width: (B / maxBeats) * 100 + '%' }, dataset: { beats: B } }, wl, bl, grid));
  }

  /** Stack words that would touch each other onto separate text lanes (measured after render;
   *  all reads first, then all writes, to avoid layout thrashing). */
  function layoutLanes() {
    const layers = $$('.wlayer', content);
    const measured = layers.map((layer) => {
      const W = layer.clientWidth;
      return Array.from(layer.children).map((s) => ({ s, x: (parseFloat(s.style.left) / 100) * W, w: s.offsetWidth, h: s.offsetHeight }));
    });
    layers.forEach((layer, k) => {
      const items = measured[k];
      const ends = [];
      let lh = 0;
      for (const it of items) {
        let lane = ends.findIndex((e) => e + 3 <= it.x);
        if (lane < 0) { lane = ends.length; ends.push(0); }
        ends[lane] = it.x + it.w;
        it.lane = lane;
        lh = Math.max(lh, it.h);
      }
      for (const it of items) it.s.style.top = it.lane * lh + 'px';
      layer.style.height = items.length ? ends.length * lh + 'px' : '';
    });
  }

  // ---------- interaction ----------
  function onClick(e) {
    const seekBtn = e.target.closest('[data-seek]');
    if (seekBtn) { app.seek(+seekBtn.dataset.seek, true); return; }
    const tb = e.target.closest('[data-linetempo]');
    if (tb) { app.tempoDialog({ row: +tb.dataset.linetempo }); return; }
    const addBtn = e.target.closest('[data-addrow]');
    if (addBtn) { itemDialog({ row: +addBtn.dataset.addrow, beat: 1 }); return; }
    const reset = e.target.closest('[data-reset]');
    if (reset) { app.project.lyrics = L.clearBeats(app.project.lyrics, +reset.dataset.reset); app.project.touch('lyrics'); return; }
    const count = e.target.closest('.count');
    if (count && pick) { finishPick(count, e); return; }
    if (count && (e.ctrlKey || e.metaKey) && app.tempo) { app.tempo.anchorCountNow(+count.dataset.row, +count.dataset.beat); return; }
    if (count) {
      const t = count.dataset.t === '' ? null : +count.dataset.t;
      if (e.shiftKey && countSel != null && t != null) {
        const r = app.model.rows[+count.dataset.row];
        const a = Math.min(countSel, t), b = Math.max(countSel, t) + (r ? r.beatDur : 0);
        $$('.count.tsel', content).forEach((c) => c.classList.remove('tsel'));
        $$('.count', content).forEach((c) => { const ct = +c.dataset.t; if (c.dataset.t !== '' && ct >= a - 1e-6 && ct < b - 1e-6) c.classList.add('tsel'); });
        selection = { start: +a.toFixed(3), end: +b.toFixed(3) };
        showPopover(count.getBoundingClientRect(), `${fmtTime(a)} – ${fmtTime(b)}`);
        return;
      }
      countSel = t;
      if (t != null) app.seek(t, false);
      if (count.dataset.ideas) app.ideasView.focus(count.dataset.ideas.split(','), `ideas at ${fmtTime(t)}`);
      return;
    }
    const w = e.target.closest('.w.linked');
    if (w && window.getSelection().isCollapsed) {
      app.ideasView.focus(w.dataset.ideas.split(','), `ideas linked to “${w.textContent}”`);
      $$('.w.focus', content).forEach((x) => x.classList.remove('focus'));
      const ids = new Set(w.dataset.ideas.split(','));
      $$('.w.linked', content).forEach((x) => { if (x.dataset.ideas.split(',').some((i) => ids.has(i))) x.classList.add('focus'); });
    }
  }

  function onMouseUp() {
    setTimeout(() => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.rangeCount) return;
      const words = $$('.w:not(.ghost)', content).filter((s) => sel.containsNode(s, true));
      if (!words.length) return;
      const keys = words.map((x) => ({ line: +x.dataset.l, word: +x.dataset.w })).sort(L.cmp);
      const from = keys[0], to = keys[keys.length - 1];
      selection = { from, to, quote: L.rangeText(app.model, from, to) };
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      showPopover(rect, '“' + truncate(selection.quote, 40) + '”');
    }, 0);
  }

  const truncate = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

  function showPopover(rect, label) {
    hidePopover(true);
    const pop = h('div#sel-pop', { role: 'dialog', 'aria-label': 'Selection actions' },
      h('div.pop-head',
        h('span.muted.small', label),
        h('button.icon.ghost.small.pop-close', { title: 'Close (Esc) – nothing is changed', 'aria-label': 'Close', on: { click: dismissSelection } }, '✕')),
      h('div.row',
        h('button.primary.small', { on: { click: () => { const s = selection; hidePopover(); app.ideasView.newIdeaFor(linkFromSelection(s)); } } }, '💡 New idea'),
        h('button.small', { on: { click: () => { const s = selection; hidePopover(); app.ideasView.linkExisting(linkFromSelection(s)); } } }, '🔗 Link existing'),
        selection.from ? null : h('button.small', { on: { click: () => { const s = selection; hidePopover(); app.seek(s.start, true); } } }, '▶ Play'),
      ),
      selection.from ? h('div.row',
        h('button.small', { title: 'Then click the count where the selection should start (right half of a count = “&”)', on: { click: () => { const s = selection; hidePopover(); startPick('move', s); } } }, '⇥ Move to count'),
        h('button.small', { title: 'Then click the count where the selection should end – the words are held (melisma) until there', on: { click: () => { const s = selection; hidePopover(); startPick('stretch', s); } } }, '↔ Stretch to count'),
        h('button.small', { title: 'Then click the count where the selection should end – the phrase is squeezed (or expanded) in time, keeping its rhythm and holds', on: { click: () => { const s = selection; hidePopover(); startPick('squeeze', s); } } }, '⇲ Squeeze to count'),
        h('button.small', { title: 'Precise timing: start count, spread, hold', on: { click: () => { const s = selection; hidePopover(); timingDialog(s); } } }, '⏱ Timing…'),
        h('button.small.ghost', { title: 'Remove manual timing of the selected words (locked words are kept)', on: { click: () => { const s = selection; hidePopover(); applyRetime(s, 'reset'); } } }, '↺'),
        (() => {
          const ws = L.wordsIn(app.model, selection.from, selection.to);
          const allLocked = ws.length && ws.every((w) => w.locked);
          return h('button.small', {
            title: allLocked ? 'Unlock: the words can be moved again (they stay where they are)'
              : 'Lock the words on their current beats: moving other words (ripple) will not affect them',
            on: { click: () => { const s = selection; hidePopover(); applyRetime(s, allLocked ? 'unlock' : 'lock'); } },
          }, allLocked ? '🔓 Unlock' : '🔒 Lock');
        })(),
      ) : null);
    // an action was chosen: it works from `selection`, so the text highlight can go
    pop.addEventListener('click', (e) => {
      if (!e.target.closest('button')) return;
      const s = window.getSelection();
      if (s && !s.isCollapsed && s.anchorNode && content.contains(s.anchorNode)) s.removeAllRanges();
    });
    document.body.appendChild(pop);
    const pr = pop.getBoundingClientRect();
    pop.style.left = Math.max(8, Math.min(window.innerWidth - pr.width - 8, rect.left + rect.width / 2 - pr.width / 2)) + 'px';
    pop.style.top = (rect.bottom + 8 + pr.height > window.innerHeight ? rect.top - pr.height - 8 : rect.bottom + 8) + 'px';
  }
  function hidePopover(keepSel) {
    const p = $('#sel-pop');
    if (p) p.remove();
    if (!keepSel) $$('.count.tsel', content).forEach((c) => c.classList.remove('tsel'));
  }

  /** cancel: close the popup and drop the (text or time-range) selection – nothing is changed */
  function dismissSelection() {
    hidePopover();
    selection = null;
    countSel = null;
    const s = window.getSelection();
    if (s && !s.isCollapsed && s.anchorNode && content.contains(s.anchorNode)) s.removeAllRanges();
  }

  function linkFromSelection(s) {
    if (!s) return null;
    if (s.from) return { type: 'lyrics', from: s.from, to: s.to, quote: s.quote };
    return { type: 'time', start: s.start, end: s.end };
  }

  function markSelection() {}

  // ---------- fine timing of selected words ----------
  let pick = null; // {mode: 'move'|'stretch', sel}

  const timingOf = () => Object.assign({}, app.project.meta.timing, { bpm: app.project.meta.song.bpm, offset: app.project.meta.song.offset, tempoMap: app.project.meta.song.tempoMap });

  const rippleOn = () => CH.settings.get('ripple') !== false;

  /** run a timing operation on a selection and explain what happened */
  function applyRetime(sel, mode, gStart, span, ripple = rippleOn()) {
    const before = app.project.lyrics;
    const { text, info } = L.retime(before, timingOf(), sel.from, sel.to, mode, gStart, span, { ripple });
    const notes = [];
    if (info.skippedLocked) notes.push(`${info.skippedLocked} locked word(s) kept in place – unlock them to re-time`);
    if (mode === 'lock' || mode === 'unlock') notes.push(info.changed ? `${info.changed} word(s) ${mode}ed` : `already ${mode}ed`);
    if (info.rippled) {
      notes.push(`${info.rippled} following word(s) shifted ${info.delta > 0 ? '+' : ''}${+info.delta.toFixed(2)} counts` +
        (info.stoppedAt ? `, up to locked “${info.stoppedAt.text}”` : ''));
    }
    if (mode === 'squeeze' && info.factor) notes.push(`squeezed to ${Math.round(info.factor * 100)}% of its length`);
    if (info.squeezedBeforeLock) notes.push(`${info.squeezedBeforeLock} word(s) squeezed to fit before locked “${info.stoppedAt.text}”`);
    if (info.adjusted) notes.push(`${info.adjusted} word(s) ${info.squeezed ? 'squeezed' : 'moved'} so that no words overlap`);
    if (info.conflicts) notes.push(`⚠ ${info.conflicts} locked words collide with each other – unlock one of them`);
    const warn = info.conflicts > 0;
    if (notes.length) toast(notes.join(' · '), warn ? 'warn' : 'info', warn ? 6000 : 4000);
    if (text === before) return;
    app.project.lyrics = text;
    app.project.touch('lyrics');
  }

  /** global beat of the click position on a count box; right half = "&" */
  function clickedBeat(count, e) {
    const r = count.getBoundingClientRect();
    const half = e && e.clientX > r.left + r.width / 2 ? 0.5 : 0;
    return { row: +count.dataset.row, beat: +count.dataset.beat + half };
  }

  function startPick(mode, sel) {
    cancelPick();
    pick = { mode, sel };
    const what = '“' + truncate(sel.quote, 30) + '”';
    root.classList.add('picking');
    root.insertBefore(h('div#pick-bar',
      h('span', mode === 'move' ? `Click the count where ${what} should start`
        : mode === 'squeeze' ? `Click the count where ${what} should end (squeezed / expanded, rhythm kept)`
          : `Click the count where ${what} should end (held / melisma)`),
      h('span.muted.small', ' · right half of a count = “&” · Esc to cancel'),
      h('button.small.ghost', { on: { click: cancelPick } }, 'Cancel')), content);
  }
  function cancelPick() {
    pick = null;
    root.classList.remove('picking');
    const b = $('#pick-bar'); if (b) b.remove();
    // the words to re-time are kept in `pick`; the text highlight is no longer needed
    const s = window.getSelection();
    if (s && !s.isCollapsed && s.anchorNode && content.contains(s.anchorNode)) s.removeAllRanges();
  }
  // Esc: cancel a "click a count" pick first; otherwise close the selection popup (it never changes
  // anything by itself). Open dialogs handle Esc themselves.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || document.querySelector('dialog[open]')) return;
    if (pick) { cancelPick(); return; }
    if ($('#sel-pop')) { e.preventDefault(); dismissSelection(); }
  });

  function finishPick(count, e) {
    const { mode, sel } = pick;
    cancelPick();
    const m = app.model;
    const c = clickedBeat(count, e);
    const g = L.globalBeat(m, c.row, c.beat);
    const ws = L.wordsIn(m, sel.from, sel.to);
    if (!ws.length) return;
    if (mode === 'move') applyRetime(sel, 'move', g);
    else {
      const free = ws.filter((w) => !w.locked);
      const start = (free[0] || ws[0]).g, end = g + (c.beat % 1 ? 0.5 : 1); // up to the end of the clicked count
      if (end - start < 0.25) return toast('Click a count after the start of the selection', 'warn');
      applyRetime(sel, mode, mode === 'squeeze' ? null : start, end - start);
    }
  }

  /**
   * Add (target {row, beat}) or edit / remove (target {line, word}) text that is not in the
   * original lyrics: added lyrics <+…> or an annotation <#…>.
   */
  async function itemDialog(target) {
    const m = app.model;
    const editing = target.line != null;
    const w = editing ? m.lines[target.line] && m.lines[target.line].words[target.word] : null;
    if (editing && !(w && w.kind)) return;
    const textIn = h('input', { type: 'text', value: w ? w.text : '', placeholder: 'e.g. “oh-oh-oh”, “hey!”, “(drum break)”, “turn on 5”' });
    const kindAdd = h('input', { type: 'radio', name: 'item-kind', value: 'add', checked: !w || w.kind === 'add' });
    const kindNote = h('input', { type: 'radio', name: 'item-kind', value: 'note', checked: !!w && w.kind === 'note' });
    const holdIn = h('input', { type: 'number', min: 0, step: 0.25, value: w && w.durSpec ? w.durSpec : '', placeholder: '–', class: 'num' });
    let rowSel = null, beatIn = null;
    if (!editing) {
      rowSel = h('select', m.rows.filter((r) => !r.hidden).map((r) => h('option', { value: r.index, selected: r.index === target.row }, rowLabel(r))));
      beatIn = h('input', { type: 'number', min: 1, step: 0.5, value: target.beat, class: 'num' });
      rowSel.addEventListener('change', () => { beatIn.max = m.rows[+rowSel.value].beats + 0.75; });
      beatIn.max = m.rows[target.row].beats + 0.75;
    }
    const res = await modal({
      title: editing ? (w.kind === 'note' ? 'Edit annotation' : 'Edit added lyrics') : 'Add lyrics or annotation',
      body: h('div.form',
        h('label.field', h('span', 'Text'), textIn),
        h('div.row',
          h('label', kindAdd, ' ＋ Added lyrics', h('span.muted.small', ' – sung, not in the original lyrics')),
          h('label', kindNote, ' ✎ Annotation', h('span.muted.small', ' – a note, not sung; may share a count with a word'))),
        editing ? null : h('label.field', h('span', 'Line'), rowSel),
        h('div.row',
          editing ? null : h('label.small', 'On count ', beatIn, h('span.muted', ' (.5 = “&”)')),
          h('label.small', ' Held for ', holdIn, ' counts (optional)')),
        h('p.muted.small', editing
          ? 'To move it, select it and use “Move to count”, or Alt+drag it.'
          : 'Saved in lyrics.txt as <+text> (added lyrics) or <#text> (annotation), so it is always distinguishable from the original lyrics.')),
      buttons: [
        editing ? { label: 'Remove', danger: true, value: 'remove' } : null,
        { label: 'Cancel', value: null },
        { label: editing ? 'Save' : 'Add', primary: true, value: 'ok', validate: () => (textIn.value.trim() ? true : (toast('Enter some text', 'warn'), false)) },
      ].filter(Boolean),
      onOpen: () => textIn.focus(),
    });
    if (!res) return;
    const kind = kindNote.checked ? 'note' : 'add';
    const dur = parseFloat(holdIn.value) || 0;
    const before = app.project.lyrics;
    let out;
    if (editing) out = L.editItem(before, timingOf(), target.line, target.word, res === 'remove' ? null : { text: textIn.value, kind, dur });
    else out = L.addItem(before, timingOf(), +rowSel.value, Math.max(1, parseFloat(beatIn.value) || 1), { text: textIn.value, kind, dur });
    if (out.info && out.info.adjusted) toast(`${out.info.adjusted} word(s) moved so that no words overlap`, 'info');
    if (out.text === before) return;
    app.project.lyrics = out.text;
    app.project.touch('lyrics');
  }

  function rowLabel(r) {
    const s = r.section;
    const txt = (app.model.rowWords.get(r.index) || []).map((w) => w.text).join(' ');
    return `${s.name} · ${s.body ? 'verse' : 'part'} ${r.verseIdx + 1}${r.rep ? ' (repeat ' + (r.rep + 1) + ')' : ''} · line ${r.lineInVerse + 1}` +
      (r.start != null ? ' · ' + fmtTime(r.start) : '') + (txt ? ' – ' + truncate(txt, 30) : ' – (no words)');
  }

  async function timingDialog(sel) {
    const m = app.model;
    const ws = L.wordsIn(m, sel.from, sel.to);
    if (!ws.length) return;
    const first = ws[0], lastW = ws[ws.length - 1];
    const curSpan = Math.max(0.25, Math.round(((lastW.g + (lastW.dur || 1)) - first.g) * 4) / 4);
    const rowSel = h('select', m.rows.filter((r) => !r.hidden).map((r) => h('option', { value: r.index, selected: r.index === first.row }, rowLabel(r))));
    const beatIn = h('input', { type: 'number', min: 1, step: 0.25, value: Math.round(first.beat * 4) / 4, class: 'num' });
    const mode = h('select',
      h('option', { value: 'move' }, 'Move – keep the spacing between the words'),
      h('option', { value: 'spread' }, 'Spread the words evenly over N counts'),
      h('option', { value: 'stretch' }, 'Stretch – hold the words over N counts (melisma)'),
      h('option', { value: 'squeeze' }, 'Squeeze / expand – keep the rhythm, fit the phrase into N counts'),
      h('option', { value: 'hold' }, 'Hold – keep start positions, last word held until N counts'));
    const spanIn = h('input', { type: 'number', min: 0.25, step: 0.25, value: curSpan, class: 'num' });
    const spanField = h('label.field', h('span', 'N – length in counts (may continue into the next lines / sections)'), spanIn);
    const rippleIn = h('input', { type: 'checkbox', checked: rippleOn() });
    const locked = ws.filter((w) => w.locked).length;
    const preview = h('div.muted.small');
    const update = () => {
      spanField.style.display = mode.value === 'move' ? 'none' : '';
      const r = m.rows[+rowSel.value];
      beatIn.max = r.beats + 0.75;
      const g = L.globalBeat(m, r.index, +beatIn.value || 1);
      const endG = g + (mode.value === 'move' ? (lastW.g + (lastW.dur || 1) - first.g) : (+spanIn.value || 1));
      const er = m.rows[L.rowIndexAt(m.rows, Math.max(0, endG - 0.001))];
      preview.textContent = `From ${r.section.name} line ${r.lineInVerse + 1}, count ${beatLabel(+beatIn.value || 1)}` +
        (mode.value === 'hold' ? '' : ` to ${er.section.name} line ${er.lineInVerse + 1}, count ${beatLabel(endG - er.startBeat + 1 - 0.001).replace(/\+.*/, '')}`) +
        (r.start != null ? ` · starts at ${fmtTime(r.start + ((+beatIn.value || 1) - 1) * r.beatDur, 2)}` : '');
    };
    [rowSel, beatIn, mode, spanIn].forEach((x) => x.addEventListener('input', update));
    update();
    const res = await modal({
      title: 'Timing of “' + truncate(sel.quote, 40) + '”',
      body: h('div.form',
        h('p.muted.small', `${ws.length} word(s). Counts can be fractional: .5 = “&”, .25 / .75 = “e” / “a”. The target can be in any line or section.`),
        locked ? h('p.warn.small', `🔒 ${locked} of them are locked and will stay where they are.`) : null,
        h('label.field', h('span', 'What to do'), mode),
        h('label.field', h('span', 'Start in line'), rowSel),
        h('label.field', h('span', 'Start on count'), beatIn),
        spanField,
        h('label.small', rippleIn, ' ⇉ Following words follow the shift (ripple) – up to the next locked word'),
        preview),
      buttons: [{ label: 'Remove timing', value: 'reset' }, { label: 'Cancel', value: null }, { label: 'Apply', primary: true, value: 'apply' }],
    });
    if (!res) return;
    if (res === 'reset') return applyRetime(sel, 'reset');
    const g = L.globalBeat(m, +rowSel.value, Math.max(1, +beatIn.value || 1));
    applyRetime(sel, mode.value, g, Math.max(0.25, +spanIn.value || 1), rippleIn.checked);
  }

  function onDragStart(e) {
    const w = e.target.closest && e.target.closest('.w');
    if (!w || w.classList.contains('ghost')) return;
    e.dataTransfer.setData('application/x-choreo-word', w.dataset.l + ':' + w.dataset.w);
    e.dataTransfer.setData('text/plain', w.textContent);
    e.dataTransfer.effectAllowed = 'move';
    content.classList.add('dragging-word');
    content.dataset.dragLine = w.dataset.l;
    const off = () => { content.classList.remove('dragging-word'); w.draggable = false; w.removeEventListener('dragend', off); };
    w.addEventListener('dragend', off);
  }
  /** beat under the pointer, from its x position on the row's ruler (snaps to ½ counts = "&") */
  function dropTarget(e) {
    const body = e.target.closest && e.target.closest('.lbody');
    if (!body) return null;
    const row = body.closest('.lrow');
    const r = app.model.rows[+row.dataset.row];
    const rect = body.getBoundingClientRect();
    const x = Math.min(Math.max(0, e.clientX - rect.left), rect.width - 1);
    const beat = Math.floor((x / rect.width) * r.beats * 2) / 2 + 1;
    return { el: body.querySelectorAll('.count')[Math.floor(beat) - 1], row: r, beat };
  }
  function onDragOver(e) {
    if (!e.dataTransfer.types.includes('application/x-choreo-word')) return;
    const t = dropTarget(e);
    if (t) {
      e.preventDefault();
      $$('.drop-hover', content).forEach((x) => x.classList.remove('drop-hover'));
      t.el.classList.add('drop-hover');
    }
  }
  function onDrop(e) {
    const data = e.dataTransfer.getData('application/x-choreo-word');
    if (!data) return;
    e.preventDefault();
    $$('.drop-hover', content).forEach((x) => x.classList.remove('drop-hover'));
    const [line, word] = data.split(':').map(Number);
    const t = dropTarget(e);
    if (!t) return;
    const l = app.model.lines[line], w = l && l.words[word];
    if (!w) return;
    if (w.locked) { toast(`“${w.text}” is locked 🔒 – select it and unlock it first`, 'warn'); return; }
    const at = { line, word };
    applyRetime({ from: at, to: at }, 'move', L.globalBeat(app.model, t.row.index, t.beat));
    if (t.row.index !== l.row) toast(`“${w.text}” placed outside its own line`, 'info', 2000);
  }

  // ---------- playback highlight ----------
  function setTime(time) {
    if (!app.model || editMode) return;
    const hit = L.rowAtTime(app.model, time);
    const key = hit ? hit.row.index + ':' + hit.beat : null;
    if (key === lastNow) return;
    lastNow = key;
    $$('.count.now, .lrow.now', content).forEach((x) => x.classList.remove('now'));
    if (!hit) return;
    const row = content.querySelector(`.lrow[data-row="${hit.row.index}"]`);
    if (!row) return;
    row.classList.add('now');
    const c = row.querySelectorAll('.count')[hit.beat - 1];
    if (c) c.classList.add('now');
    if (app.following()) {
      const pr = content.getBoundingClientRect(), rr = row.getBoundingClientRect();
      if (rr.top < pr.top + 40 || rr.bottom > pr.bottom - 40) row.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }

  function revealLink(link) {
    if (link.type === 'lyrics') {
      const el = content.querySelector(`.w[data-l="${link.from.line}"][data-w="${link.from.word}"]`);
      if (el) {
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        $$('.w.flash', content).forEach((x) => x.classList.remove('flash'));
        $$('.w', content).forEach((x) => {
          const k = { line: +x.dataset.l, word: +x.dataset.w };
          if (L.cmp(k, link.from) >= 0 && L.cmp(k, link.to) <= 0) x.classList.add('flash');
        });
        setTimeout(() => $$('.w.flash', content).forEach((x) => x.classList.remove('flash')), 2200);
      }
    } else if (link.type === 'time') {
      app.seek(+link.start, false);
      const hit = L.rowAtTime(app.model, +link.start);
      if (hit) { const row = content.querySelector(`.lrow[data-row="${hit.row.index}"]`); row && row.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
    }
  }

  // ---------- sections ----------
  const OPT_FIELDS = [
    ['meter', 'Meter (time signature)', 'e.g. 3/4 – empty = song default'],
    ['beats', 'Counts per line', 'empty = song default'],
    ['verse', 'Lines per verse', 'empty = song default'],
    ['lines', 'Minimum lines (instrumental)', 'e.g. 2 for an 2×8 intro without lyrics'],
    ['bpm', 'Tempo override (BPM)', 'empty = song tempo'],
    ['repeat', 'Repeat', 'e.g. 2 – repeat this section (e.g. refrain)'],
  ];

  function sectionForm(name, opts) {
    const nameIn = h('input', { type: 'text', value: name || '', list: 'section-names' });
    const fields = OPT_FIELDS.map(([k, label, ph]) => [k, h('input', { type: 'text', value: opts[k] || '', placeholder: ph })]);
    const body = h('div.form',
      h('datalist#section-names', ['Intro', 'Verse', 'Pre-Chorus', 'Chorus', 'Refrain', 'Bridge', 'Break', 'Instrumental', 'Outro'].map((n) => h('option', { value: n }))),
      h('label.field', h('span', 'Name'), nameIn),
      h('p.muted.small', 'Sections named “Verse” belong to the main body and follow the song-wide timing unless you override it here. All other sections (Intro, Outro, Bridge, Chorus…) can have their own timing.'),
      h('div.grid2', fields.map(([, inp], i) => h('label.field', h('span', OPT_FIELDS[i][1]), inp))));
    const read = () => {
      const o = {};
      for (const [k, inp] of fields) if (inp.value.trim()) o[k] = inp.value.trim().replace(/\s+/g, '');
      return { name: nameIn.value.trim() || 'Section', opts: o };
    };
    return { body, read, nameIn };
  }

  async function sectionDialog(s) {
    const f = sectionForm(s.name, s.opts);
    const res = await modal({
      title: 'Section settings', body: f.body,
      buttons: [
        s.headerLine >= 0 ? { label: 'Remove header', danger: true, value: 'remove' } : null,
        { label: 'Cancel', value: null }, { label: 'Apply', primary: true, value: () => f.read() },
      ].filter(Boolean),
    });
    if (!res) return;
    let text = app.project.lyrics;
    if (res === 'remove') {
      const src = text.split('\n'); src.splice(s.headerLine, 1); text = src.join('\n');
    } else if (s.headerLine >= 0) text = L.setHeader(text, s.headerLine, res.name, res.opts);
    else text = L.insertSection(text, 0, res.name, res.opts);
    app.project.lyrics = text;
    app.project.touch('lyrics');
  }

  async function addSectionDialog() {
    const model = app.model;
    const f = sectionForm('Bridge', {});
    const pos = h('select', [
      h('option', { value: 'start' }, 'At the beginning (e.g. Intro)'),
      ...model.sections.map((s, i) => h('option', { value: 'after:' + i }, `After “${s.name}”`)),
      ...model.lines.map((l) => h('option', { value: 'before:' + l.src }, `Before line ${l.n + 1}: ${truncate(l.words.map((w) => w.text).join(' '), 40)}`)),
      h('option', { value: 'end', selected: true }, 'At the end (e.g. Outro)'),
    ]);
    f.body.prepend(h('label.field', h('span', 'Position'), pos));
    f.nameIn.addEventListener('input', () => {});
    const res = await modal({ title: 'Add section', body: f.body, buttons: [{ label: 'Cancel', value: null }, { label: 'Add', primary: true, value: () => Object.assign(f.read(), { pos: pos.value }) }] });
    if (!res) return;
    let at = null;
    if (res.pos === 'start') at = 0;
    else if (res.pos.startsWith('before:')) at = +res.pos.slice(7);
    else if (res.pos.startsWith('after:')) {
      const i = +res.pos.slice(6);
      const next = model.sections[i + 1];
      at = next ? (next.headerLine >= 0 ? next.headerLine : next.paragraphs[0] && next.paragraphs[0][0].src) : null;
    }
    // inserting the body's first section before the implicit verse: give the rest a Verse header
    let text = app.project.lyrics;
    if (at === 0 && model.sections[0] && model.sections[0].headerLine < 0 && model.lines.length) text = '[Verse]\n' + text;
    app.project.lyrics = L.insertSection(text, at, res.name, res.opts);
    app.project.touch('lyrics');
  }

  return { init, render, setTime, revealLink, setEditMode, syncToolbar, isEditing: () => editMode, targetAt: dropTarget };
})();
