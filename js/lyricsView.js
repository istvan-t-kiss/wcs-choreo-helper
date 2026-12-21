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

    $('#btn-edit-lyrics').addEventListener('click', () => setEditMode(!editMode));
    $('#btn-open-lyrics').addEventListener('click', openLyricsFile);
    $('#btn-add-section').addEventListener('click', addSectionDialog);
    $('#btn-clear-beats').addEventListener('click', async () => {
      if (!(await CH.util.confirm('Reset word timing', 'Remove all manual {beat} word placements and spread words evenly again?', 'Reset'))) return;
      app.project.lyrics = L.clearBeats(app.project.lyrics);
      app.project.touch('lyrics');
    });

    const onEdit = debounce(() => { app.project.lyrics = editor.value; app.project.touch('lyrics-text'); }, 400);
    editor.addEventListener('input', onEdit);

    content.addEventListener('mouseup', onMouseUp);
    content.addEventListener('click', onClick);
    content.addEventListener('dragstart', onDragStart);
    content.addEventListener('dragover', onDragOver);
    content.addEventListener('dragleave', (e) => e.target.classList && e.target.classList.remove('drop-hover'));
    content.addEventListener('drop', onDrop);
    document.addEventListener('mousedown', (e) => {
      if (!e.target.closest('#sel-pop') && !e.target.closest('#lyrics-content')) hidePopover();
    });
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
        h('button.icon.ghost', { title: 'Section settings', on: { click: () => sectionDialog(s) } }, '⚙'),
      ));
      for (const v of s.verses) {
        if (v.hidden) continue;
        if (s.body && v.rep === 0) bodyVerseNo++;
        const vEl = h('div.verse', h('div.verse-label', s.body ? `Verse ${bodyVerseNo}` : `${s.name} ${s.verses.length > 1 ? v.index + 1 : ''}`, v.rep ? ` (repeat ${v.rep + 1})` : ''));
        for (const r of v.rows) vEl.appendChild(renderRow(r, idx));
        sec.appendChild(vEl);
      }
      frag.appendChild(sec);
    }
    content.innerHTML = '';
    content.appendChild(frag);
    lastNow = null;
    if (selection && selection.from) markSelection();
  }

  function renderRow(r, idx) {
    const B = r.beats;
    const grid = h('div.lgrid', { style: { gridTemplateColumns: `repeat(${B}, minmax(min-content, 1fr))` } });
    // words
    const cols = Array.from({ length: B }, () => []);
    if (r.line && r.rep === 0) {
      for (const w of r.line.words) {
        const c = Math.min(B - 1, Math.max(0, Math.floor(w.beat + 1e-6) - 1));
        const key = r.line.n + ':' + w.idx;
        const ids = idx.words.get(key);
        const span = h('span.w' + (w.explicit ? '.pinned' : '') + (ids ? '.linked' : '') + (ids && ids.length > 1 ? '.multi' : ''), {
          draggable: true, dataset: { l: r.line.n, w: w.idx, ideas: ids ? ids.join(',') : '' },
          title: ids ? `${ids.length} linked idea(s) – click to show` : 'Drag onto a count to place this word',
        }, w.text);
        cols[c].push(span, ' ');
      }
    } else if (r.line && r.rep > 0) {
      for (const w of r.line.words) {
        const c = Math.min(B - 1, Math.max(0, Math.floor(w.beat + 1e-6) - 1));
        cols[c].push(h('span.w.ghost', w.text), ' ');
      }
    }
    cols.forEach((ws, i) => grid.appendChild(h('div.wcell' + (i % r.beatsPerBar === 0 ? '.bar' : ''), ws)));
    // counts
    for (let i = 0; i < B; i++) {
      const t = r.start != null ? r.start + i * r.beatDur : null;
      let linked = null;
      if (t != null && idx.times.length) {
        const ids = idx.times.filter((x) => t + r.beatDur > x.start && t < x.end).map((x) => x.id);
        if (ids.length) linked = ids;
      }
      const label = r.countStyle === 'bar' ? (i % r.beatsPerBar) + 1 : i + 1;
      grid.appendChild(h('div.count' + (i % r.beatsPerBar === 0 ? '.bar' : '') + (linked ? '.tlinked' : ''), {
        dataset: { row: r.index, beat: i + 1, t: t != null ? t : '', ideas: linked ? linked.join(',') : '' },
        title: (t != null ? fmtTime(t, 2) + ' – click to play from here, shift+click to select a time range' : 'Set the BPM to enable timing') + (linked ? `\n${linked.length} idea(s) at this time` : ''),
      }, String(label)));
    }
    const hasPins = r.line && r.line.words.some((w) => w.explicit);
    return h('div.lrow' + (r.line ? '' : '.empty'), { dataset: { row: r.index } },
      h('div.lgutter',
        r.start != null ? h('button.time-btn.small', { dataset: { seek: r.start }, title: 'Play from this line' }, fmtTime(r.start)) : h('span.muted.small', '#' + (r.index + 1)),
        hasPins ? h('button.icon.ghost.small', { title: 'Reset word placement on this line', dataset: { reset: r.line.n } }, '↺') : null),
      grid);
  }

  // ---------- interaction ----------
  function onClick(e) {
    const seekBtn = e.target.closest('[data-seek]');
    if (seekBtn) { app.seek(+seekBtn.dataset.seek, true); return; }
    const reset = e.target.closest('[data-reset]');
    if (reset) { app.project.lyrics = L.clearBeats(app.project.lyrics, +reset.dataset.reset); app.project.touch('lyrics'); return; }
    const count = e.target.closest('.count');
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
      const a = words[0], b = words[words.length - 1];
      const from = { line: +a.dataset.l, word: +a.dataset.w }, to = { line: +b.dataset.l, word: +b.dataset.w };
      selection = { from, to, quote: L.rangeText(app.model, from, to) };
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      showPopover(rect, '“' + truncate(selection.quote, 40) + '”');
    }, 0);
  }

  const truncate = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

  function showPopover(rect, label) {
    hidePopover(true);
    const pop = h('div#sel-pop',
      h('div.muted.small', label),
      h('div.row',
        h('button.primary.small', { on: { click: () => { const s = selection; hidePopover(); app.ideasView.newIdeaFor(linkFromSelection(s)); } } }, '💡 New idea'),
        h('button.small', { on: { click: () => { const s = selection; hidePopover(); app.ideasView.linkExisting(linkFromSelection(s)); } } }, '🔗 Link existing'),
        selection.from ? null : h('button.small', { on: { click: () => { const s = selection; hidePopover(); app.seek(s.start, true); } } }, '▶ Play'),
      ));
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

  function linkFromSelection(s) {
    if (!s) return null;
    if (s.from) return { type: 'lyrics', from: s.from, to: s.to, quote: s.quote };
    return { type: 'time', start: s.start, end: s.end };
  }

  function markSelection() {}

  function onDragStart(e) {
    const w = e.target.closest && e.target.closest('.w');
    if (!w || w.classList.contains('ghost')) return;
    e.dataTransfer.setData('application/x-choreo-word', w.dataset.l + ':' + w.dataset.w);
    e.dataTransfer.setData('text/plain', w.textContent);
    e.dataTransfer.effectAllowed = 'move';
    content.classList.add('dragging-word');
    content.dataset.dragLine = w.dataset.l;
    const off = () => { content.classList.remove('dragging-word'); w.removeEventListener('dragend', off); };
    w.addEventListener('dragend', off);
  }
  function dropTarget(e) {
    const c = e.target.closest && e.target.closest('.count, .wcell');
    if (!c) return null;
    const row = c.closest('.lrow');
    const grid = c.parentElement;
    const idx = Array.prototype.indexOf.call(grid.children, c);
    const r = app.model.rows[+row.dataset.row];
    return { el: c, row: r, beat: (idx % r.beats) + 1 };
  }
  function onDragOver(e) {
    if (!e.dataTransfer.types.includes('application/x-choreo-word')) return;
    const t = dropTarget(e);
    if (t && t.row.line && String(t.row.line.n) === content.dataset.dragLine) {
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
    if (!t || !t.row.line || t.row.line.n !== line) { toast('Drop the word on a count of its own line', 'warn'); return; }
    app.project.lyrics = L.setWordBeat(app.project.lyrics, line, word, t.beat);
    app.project.touch('lyrics');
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

  return { init, render, setTime, revealLink, setEditMode, syncToolbar, isEditing: () => editMode };
})();
