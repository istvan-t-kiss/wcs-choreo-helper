/* 🔗 Structure & mapping tab.
 *
 * Two ways to build the musical structure:
 *  - automatic (default): every lyrics line becomes a line of counts, blank lines start verses;
 *  - manual: sections and their number of lines are set explicitly (lines=), and lyrics lines and
 *    words are mapped onto that structure in a split view – lyrics on the left, the counts on the
 *    right (the same lyrics / counts view as in the choreography tab, moved into this tab).
 * In lyrics.txt a mapped line starts with {Ln} (row n of its section); lyrics that are not placed
 * yet are kept under [Unmapped lyrics].
 */
'use strict';

CH.mapping = (() => {
  const { h, $, $$, toast } = CH.util;
  const L = CH.lyrics;
  let app, root, left, pick = null;

  const manual = () => !!(app.project && app.project.meta.timing.structure === 'manual');
  const timing = () => Object.assign({}, app.project.meta.timing, { bpm: app.project.meta.song.bpm, offset: app.project.meta.song.offset, tempoMap: app.project.meta.song.tempoMap });

  function apply(text, note) {
    if (text == null || text === app.project.lyrics) return;
    app.project.lyrics = text;
    app.project.touch('lyrics');
    if (note) toast(note, 'info', 3500);
  }
  function applyRes(res, okNote) {
    if (res.error) return toast(res.error, 'warn', 5000);
    const notes = [okNote, res.info && res.info.adjusted ? `${res.info.adjusted} word(s) moved so that no words overlap` : null].filter(Boolean).join(' · ');
    apply(res.text, notes);
  }

  // ---------------------------------------------------------------- mode switch
  async function setMode(toManual) {
    const p = app.project;
    if (toManual === manual()) return;
    if (toManual) {
      if (!(await CH.util.confirm('Manual structure', 'Switch to a manual structure? Every section keeps its current lines (they get a lines= setting) and every lyrics line stays exactly where it is. From then on you can change the structure and map lyrics lines and words freely.', 'Switch'))) return render();
      await p.commit('Before switching to the manual structure');
      p.lyrics = L.toManual(p.lyrics, timing());
      p.meta.timing.structure = 'manual';
    } else {
      const m = L.parse(p.lyrics, timing());
      const un = m.sections.some((s) => s.unmapped && s.paragraphs.flat().length);
      if (!(await CH.util.confirm('Automatic structure', 'Switch back to the automatic structure? The lyrics lines will fill the lines of their section in order again, so lines you placed on later rows move up.' + (un ? ' Unmapped lyrics stay under [Unmapped lyrics] (not on the timeline).' : ''), 'Switch'))) return render();
      await p.commit('Before switching to the automatic structure');
      p.lyrics = L.toAutomatic(p.lyrics);
      p.meta.timing.structure = 'lyrics';
    }
    p.touch('lyrics');
    await p.commit(toManual ? 'Manual structure' : 'Automatic structure');
    render();
  }

  // ---------------------------------------------------------------- operations
  function mapLineTo(lineN, rowIndex, beat) {
    applyRes(L.mapLine(app.project.lyrics, timing(), lineN, rowIndex, beat));
  }
  function mapWordTo(lineN, wordIdx, rowIndex, beat) {
    const m = app.model, line = m.lines[lineN];
    if (!line) return;
    let text = app.project.lyrics;
    if (line.row == null) { // unmapped: put its line on that row first
      const r1 = L.mapLine(text, timing(), lineN, rowIndex, null);
      if (r1.error) return toast(r1.error, 'warn');
      text = r1.text;
    }
    // the word itself: move it to the count (cross-row marker when needed)
    const m2 = L.parse(text, timing());
    const quote = line.words[wordIdx] && line.words[wordIdx].text;
    const l2 = m2.lines.find((l) => l.raw.replace(/\{[^}]*\}\s*/g, '') === line.raw.replace(/\{[^}]*\}\s*/g, '')) || m2.lines[lineN];
    const at = { line: l2.n, word: wordIdx };
    const g = m2.rows[rowIndex].startBeat + beat - 1;
    const res = L.retime(text, timing(), at, at, 'move', g, null, { ripple: false });
    applyRes(res, `“${quote}” placed on count ${beat}`);
  }
  function changeLines(sectionId, delta) {
    applyRes(L.changeSectionLines(app.project.lyrics, timing(), sectionId, delta));
  }
  async function addLyrics() {
    const txt = await CH.util.prompt('Add lyrics', 'Paste lyrics – one line per line. They are added as unmapped lyrics; then drag them onto the structure.', '', { multiline: true });
    if (txt && txt.trim()) apply(L.addUnmapped(app.project.lyrics, txt), 'Added to the unmapped lyrics');
  }
  function autoMap() {
    const before = app.project.lyrics;
    const out = L.autoMap(before, timing());
    if (out === before) return toast('Nothing to map – no unmapped lyrics, or no free lines after the last mapped one (add lines to a section first)', 'info', 5000);
    apply(out, 'Unmapped lyrics placed on the next free lines');
  }

  // ---------------------------------------------------------------- pick mode (click a count)
  function startPick(item) {
    pick = item;
    $$('.map-line.picking, .map-word.picking', left).forEach((x) => x.classList.remove('picking'));
    item.el.classList.add('picking');
    $('#map-pick').hidden = false;
    $('#map-pick-label').textContent = item.word != null ? `“${item.text}”` : `“${item.text.slice(0, 40)}${item.text.length > 40 ? '…' : ''}”`;
  }
  function cancelPick() {
    pick = null;
    if (left) $$('.picking', left).forEach((x) => x.classList.remove('picking'));
    const b = $('#map-pick'); if (b) b.hidden = true;
  }

  // ---------------------------------------------------------------- left: lyrics list
  function lineItem(l, status) {
    const text = l.words.filter((w) => !w.kind).map((w) => w.text).join(' ') || l.words.map((w) => w.text).join(' ');
    const el = h('div.map-line' + (l.row == null ? '.unmapped' : ''), { draggable: true, dataset: { line: l.n }, title: 'Drag onto a count on the right (or use ⇥ and click a count)' });
    const words = l.words.map((w, i) => h('span.map-word' + (w.kind ? '.kind-' + w.kind : ''), { draggable: true, dataset: { line: l.n, word: i }, title: 'Drag this word onto a count' }, w.text));
    el.append(
      h('span.grip', '⠿'),
      h('span.map-words', words.flatMap((w, i) => (i ? [' ', w] : [w]))),
      h('span.map-status' + (l.row == null ? '.un' : ''), status),
      h('span.map-actions',
        h('button.icon.ghost.small', { title: 'Place: then click a count on the right', on: { click: (e) => { e.stopPropagation(); startPick({ line: l.n, text, el }); } } }, '⇥'),
        l.row != null ? h('button.icon.ghost.small', { title: 'Unmap (back to the unmapped lyrics)', on: { click: (e) => { e.stopPropagation(); apply(L.unmapLine(app.project.lyrics, l.n), `“${text.slice(0, 30)}” unmapped`); } } }, '↩') : null));
    el.addEventListener('click', () => {
      if (l.row == null) return;
      const row = $(`#lyrics-content .lrow[data-row="${l.row}"]`);
      if (row) { row.scrollIntoView({ block: 'center', behavior: 'smooth' }); row.classList.add('map-flash'); setTimeout(() => row.classList.remove('map-flash'), 1200); }
    });
    return el;
  }

  function renderLeft() {
    left.innerHTML = '';
    const m = app.model;
    if (!manual()) {
      left.append(h('div.map-intro',
        h('h3', 'Automatic structure'),
        h('p', 'Every lyrics line is a line of counts, and blank lines start verses. Sections and their timing come from the [Section] headers in the lyrics.'),
        h('p', 'Switch to the ', h('strong', 'manual structure'), ' to build the sections and lines yourself, and to map lyrics lines and single words onto them freely: lines can go on any line of counts, several lines can share one, and lines of counts can stay empty.'),
        h('button.primary', { on: { click: () => setMode(true) } }, 'Switch to the manual structure')));
      return;
    }
    const un = m.sections.filter((s) => s.unmapped).flatMap((s) => s.paragraphs.flat());
    left.append(h('div.row.map-tools',
      h('button.small', { on: { click: addLyrics } }, '＋ Add lyrics…'),
      h('button.small', { title: 'Place all unmapped lines, in order, on the next free lines after the last mapped one', on: { click: autoMap } }, '⇣ Auto-map unmapped'),
      h('span.muted.small', 'Drag a line or a word onto a count →')));
    left.append(h('h4', `Unmapped lyrics (${un.length})`));
    const unBox = h('div.map-group.unmapped-group', { dataset: { drop: 'unmapped' } });
    if (!un.length) unBox.append(h('p.muted.small', 'All lyrics are placed. Drop a line here to unmap it.'));
    for (const l of un) unBox.append(lineItem(l, 'unmapped'));
    left.append(unBox);
    for (const s of m.sections) {
      if (s.unmapped || !s.mapped || !s.mapped.length) continue;
      left.append(h('h4', s.name));
      const box = h('div.map-group');
      for (const l of s.mapped.slice().sort((a, b) => a.rowNo - b.rowNo || a.n - b.n)) {
        const r = m.rows[l.row];
        box.append(lineItem(l, r ? `line ${l.rowNo}${r.start != null ? ' · ' + CH.util.fmtTime(r.start) : ''}` : '?'));
      }
      left.append(box);
    }
  }

  function render() {
    if (!root || !app.project) return;
    const isManual = manual();
    $('#map-mode-auto', root).checked = !isManual;
    $('#map-mode-manual', root).checked = isManual;
    root.classList.toggle('manual', isManual);
    renderLeft();
  }

  // ---------------------------------------------------------------- drag & drop / pick onto the counts
  function wireTargets() {
    const content = $('#lyrics-content');
    const accepts = (e) => e.dataTransfer.types.includes('application/x-choreo-mapline') || e.dataTransfer.types.includes('application/x-choreo-mapword');
    content.addEventListener('dragover', (e) => {
      if (!accepts(e) || !manual()) return;
      const t = CH.lyricsView.targetAt(e);
      if (!t) return;
      e.preventDefault();
      $$('.drop-hover', content).forEach((x) => x.classList.remove('drop-hover'));
      t.el && t.el.classList.add('drop-hover');
    });
    content.addEventListener('drop', (e) => {
      if (!accepts(e) || !manual()) return;
      e.preventDefault(); e.stopPropagation();
      $$('.drop-hover', content).forEach((x) => x.classList.remove('drop-hover'));
      const t = CH.lyricsView.targetAt(e);
      if (!t) return;
      if (t.row.rep > 0) return toast('Map onto the first pass of a repeated section', 'warn');
      const ln = e.dataTransfer.getData('application/x-choreo-mapline');
      const wd = e.dataTransfer.getData('application/x-choreo-mapword');
      if (wd) { const [l, w] = wd.split(':').map(Number); mapWordTo(l, w, t.row.index, t.beat); } else if (ln) mapLineTo(+ln, t.row.index, t.beat);
    }, true);
    // pick mode: the next click on a count places the picked line / word
    content.addEventListener('click', (e) => {
      if (!pick) return;
      const c = e.target.closest('.count, .lbody');
      if (!c) return;
      e.preventDefault(); e.stopImmediatePropagation();
      const t = CH.lyricsView.targetAt(e);
      const pk = pick;
      cancelPick();
      if (!t) return;
      if (t.row.rep > 0) return toast('Map onto the first pass of a repeated section', 'warn');
      if (pk.word != null) mapWordTo(pk.line, pk.word, t.row.index, t.beat); else mapLineTo(pk.line, t.row.index, t.beat);
    }, true);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && pick) cancelPick(); });
  }

  function wireLeft() {
    left.addEventListener('dragstart', (e) => {
      const w = e.target.closest && e.target.closest('.map-word');
      const l = e.target.closest && e.target.closest('.map-line');
      if (w) { e.dataTransfer.setData('application/x-choreo-mapword', w.dataset.line + ':' + w.dataset.word); e.dataTransfer.setData('text/plain', w.textContent); e.stopPropagation(); return; }
      if (l) { e.dataTransfer.setData('application/x-choreo-mapline', l.dataset.line); e.dataTransfer.setData('text/plain', l.textContent); }
    });
    // dropping a line back on the unmapped list unmaps it
    left.addEventListener('dragover', (e) => { if (e.target.closest('[data-drop="unmapped"]') && e.dataTransfer.types.includes('application/x-choreo-mapline')) e.preventDefault(); });
    left.addEventListener('drop', (e) => {
      if (!e.target.closest('[data-drop="unmapped"]')) return;
      const ln = e.dataTransfer.getData('application/x-choreo-mapline');
      if (ln === '') return;
      e.preventDefault();
      const l = app.model.lines[+ln];
      if (l && l.row != null) apply(L.unmapLine(app.project.lyrics, +ln), 'Line unmapped');
    });
    left.addEventListener('dblclick', (e) => { const w = e.target.closest('.map-word'); if (w) startPick({ line: +w.dataset.line, word: +w.dataset.word, text: w.textContent, el: w }); });
  }

  // ---------------------------------------------------------------- tab: the lyrics pane moves in here
  let home = null;
  function tabShown(id) {
    const pane = $('#lyrics-pane');
    if (!home) home = { parent: pane.parentNode, next: $('#splitter') };
    if (id === 'mapping-tab') { $('#map-right').appendChild(pane); render(); }
    else if (pane.parentNode !== home.parent) { home.parent.insertBefore(pane, home.next); cancelPick(); }
  }

  function init(_app) {
    app = _app;
    root = $('#mapping-tab');
    root.append(
      h('div.map-head',
        h('h2', '🔗 Structure & mapping'),
        h('div.row',
          h('label', h('input#map-mode-auto', { type: 'radio', name: 'map-mode', on: { change: () => setMode(false) } }), ' Automatic – each lyrics line is a line of counts'),
          h('label', h('input#map-mode-manual', { type: 'radio', name: 'map-mode', on: { change: () => setMode(true) } }), ' Manual – build the structure, then map lyrics onto it'))),
      h('div#map-pick.pick-banner', { hidden: true }, 'Click a count on the right to place ', h('strong#map-pick-label'), h('span.muted.small', ' · right half of a count = “&” · Esc to cancel'), h('button.small.ghost', { on: { click: cancelPick } }, 'Cancel')),
      h('div.map-split', h('div#map-left.map-left'), h('div#map-right.map-right')));
    left = $('#map-left', root);
    wireLeft();
    wireTargets();
  }

  return { init, render, tabShown, setMode, changeLines, isManual: manual };
})();
