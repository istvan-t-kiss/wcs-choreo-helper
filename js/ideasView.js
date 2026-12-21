/* Right pane: ideas & inspirations. */
'use strict';

CH.ideasView = (() => {
  const { h, $, $$, fmtTime, parseTime, toast, modal, esc, debounce } = CH.util;
  const STATUSES = [
    ['idea', '💡', 'Idea'], ['trying', '🧪', 'Trying'], ['keep', '✅', 'Keep'], ['drop', '🗑', 'Dropped'],
  ];
  const statusIcon = (s) => (STATUSES.find((x) => x[0] === s) || STATUSES[0])[1];
  const KIND_ICON = { text: '📝', image: '🖼', video: '🎬' };

  let app, list, focusIds = null, focusLabel = '', search = '', statusFilter = '';
  const activePlayers = new Map(); // ideaId -> player
  const collapsed = new Set();

  function init(_app) {
    app = _app;
    list = $('#ideas-list');
    $('#ideas-search').addEventListener('input', debounce((e) => { search = e.target.value.toLowerCase(); render(); }, 150));
    $('#ideas-status').addEventListener('change', (e) => { statusFilter = e.target.value; render(); });
    $('#btn-new-idea').addEventListener('click', () => newIdeaFor(null));
    $('#btn-focus-clear').addEventListener('click', () => { focusIds = null; render(); });
    list.addEventListener('click', onClick);
    // drag an idea card onto another to nest it, or onto the list background to un-nest
    list.addEventListener('dragstart', (e) => {
      const c = e.target.closest && e.target.closest('.idea');
      if (c && e.target.classList.contains('drag-handle')) e.dataTransfer.setData('application/x-choreo-idea', c.dataset.id);
    });
    list.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('application/x-choreo-idea')) e.preventDefault(); });
    list.addEventListener('drop', (e) => {
      const id = e.dataTransfer.getData('application/x-choreo-idea');
      if (!id) return;
      e.preventDefault();
      const target = e.target.closest('.idea');
      const parent = target ? target.dataset.id : null;
      if (parent === id || (parent && isDescendant(parent, id))) return toast('Cannot nest an idea inside itself', 'warn');
      app.project.idea(id).parent = parent;
      app.project.touch('ideas');
    });
  }

  function isDescendant(id, ancestorId) {
    let cur = app.project.idea(id);
    while (cur && cur.parent) { if (cur.parent === ancestorId) return true; cur = app.project.idea(cur.parent); }
    return false;
  }

  function stopPlayers() { for (const p of activePlayers.values()) p.destroy(); activePlayers.clear(); }

  function matches(idea) {
    if (statusFilter && idea.status !== statusFilter) return false;
    if (search) {
      const hay = [idea.title, idea.text, (idea.tags || []).join(' '), ...(idea.links || []).map((l) => l.quote || '')].join(' ').toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  }

  function render() {
    if (!app.project) return;
    stopPlayers();
    const p = app.project;
    // progress summary
    const counts = Object.fromEntries(STATUSES.map(([s]) => [s, 0]));
    for (const i of p.ideas) counts[i.status || 'idea'] = (counts[i.status || 'idea'] || 0) + 1;
    $('#ideas-progress').innerHTML = STATUSES.map(([s, ic, l]) => `<span title="${l}">${ic} ${counts[s] || 0}</span>`).join(' ');

    let visible = null;
    if (focusIds) {
      visible = new Set();
      const addDesc = (id) => { visible.add(id); p.children(id).forEach((c) => addDesc(c.id)); };
      focusIds.forEach((id) => {
        addDesc(id);
        let cur = p.idea(id);
        while (cur && cur.parent) { visible.add(cur.parent); cur = p.idea(cur.parent); }
      });
    }
    $('#ideas-focus').hidden = !focusIds;
    $('#ideas-focus-label').textContent = focusLabel;

    list.innerHTML = '';
    const roots = p.ideas.filter((i) => !i.parent || !p.idea(i.parent));
    const renderTree = (idea, depth) => {
      if (visible && !visible.has(idea.id)) return null;
      const kids = p.children(idea.id).map((c) => renderTree(c, depth + 1)).filter(Boolean);
      const self = matches(idea);
      if (!self && !kids.length) return null;
      return card(idea, depth, kids, !self);
    };
    const nodes = roots.map((r) => renderTree(r, 0)).filter(Boolean);
    if (!nodes.length) {
      list.appendChild(h('div.empty',
        p.ideas.length ? h('p', 'No ideas match the filter.') : [
          h('h3', 'Collect your ideas here'),
          h('p', 'Add text notes, pictures, or video clips (YouTube, Vimeo or local files – cropped to a start/end time).'),
          h('p', 'Select words in the lyrics (or shift-click two counts for a time range) to link an idea to that part of the song.'),
        ]));
    }
    nodes.forEach((n) => list.appendChild(n));
    if (focusIds && focusIds.length === 1) {
      const el = list.querySelector(`.idea[data-id="${focusIds[0]}"]`);
      el && el.scrollIntoView({ block: 'nearest' });
    }
  }

  function linkChip(ln, i) {
    let label;
    if (ln.type === 'lyrics') label = '“' + (ln.quote || '…').slice(0, 40) + ((ln.quote || '').length > 40 ? '…' : '') + '”';
    else label = '⏱ ' + fmtTime(ln.start) + (ln.end != null ? '–' + fmtTime(ln.end) : '');
    return h('span.chip.link' + (ln.stale ? '.stale' : ''), { dataset: { link: i }, title: ln.stale ? 'Lyrics changed – this link could not be found. Edit the idea to remove or re-link it.' : 'Show in lyrics' }, label);
  }

  function card(idea, depth, kids, dim) {
    const fold = collapsed.has(idea.id);
    const el = h('article.idea.s-' + (idea.status || 'idea') + (dim ? '.dim' : '') + (focusIds && focusIds.includes(idea.id) ? '.focused' : ''), { dataset: { id: idea.id } },
      h('header',
        h('span.drag-handle', { draggable: true, title: 'Drag onto another idea to nest it' }, '⠿'),
        kids.length ? h('button.icon.ghost.small', { dataset: { act: 'fold' }, title: fold ? 'Expand' : 'Collapse' }, fold ? '▸' : '▾') : null,
        h('button.icon.ghost.status-btn', { dataset: { act: 'status' }, title: 'Status: ' + (idea.status || 'idea') + ' (click to change)' }, statusIcon(idea.status)),
        h('span.kind', KIND_ICON[idea.kind] || '📝'),
        h('strong.title', idea.title || '(untitled)'),
        h('span.spacer'),
        h('button.icon.ghost.small', { dataset: { act: 'child' }, title: 'Add a nested idea' }, '＋'),
        h('button.icon.ghost.small', { dataset: { act: 'edit' }, title: 'Edit' }, '✎'),
        h('button.icon.ghost.small', { dataset: { act: 'delete' }, title: 'Delete' }, '🗑'),
      ));
    if (!fold) {
      if (idea.text) el.appendChild(h('div.text', { html: linkify(esc(idea.text)).replace(/\n/g, '<br>') }));
      if (idea.kind === 'image' && idea.image) {
        const img = h('img.thumb', { alt: idea.title || 'image', loading: 'lazy', dataset: { act: 'zoom' } });
        mediaSrc(idea.image).then((u) => { img.src = u; });
        el.appendChild(img);
      }
      if (idea.kind === 'video' && idea.video && idea.video.source) {
        const v = idea.video;
        el.appendChild(h('div.video-box',
          h('div.player-host'),
          h('div.row',
            h('button.small.primary', { dataset: { act: 'play' } }, '▶ Play snippet'),
            h('span.muted.small', `${fmtTime(v.start || 0)} – ${v.end != null ? fmtTime(v.end) : 'end'}`),
            v.loop ? h('span.chip.small', 'loop') : null,
            v.source.url ? h('a.small', { href: CH.players.watchUrl(v.source, v.start), target: '_blank', rel: 'noopener' }, 'open ↗') : null)));
      }
      if ((idea.tags || []).length) el.appendChild(h('div.tags', idea.tags.map((t) => h('span.chip.tag', '#' + t))));
      if ((idea.links || []).length) el.appendChild(h('div.links', idea.links.map(linkChip)));
      if (kids.length) el.appendChild(h('div.children', kids));
    }
    el.style.setProperty('--depth', depth);
    return el;
  }

  const linkify = (s) => s.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');

  async function mediaSrc(ref) {
    if (!ref) return '';
    if (ref.file) return app.project.mediaUrl(ref.file, ref.mime);
    return ref.url || '';
  }

  async function onClick(e) {
    const chip = e.target.closest('.chip.link');
    const cardEl = e.target.closest('.idea');
    if (!cardEl) return;
    const idea = app.project.idea(cardEl.dataset.id);
    if (chip) { app.lyricsView.revealLink(idea.links[+chip.dataset.link]); return; }
    const act = e.target.closest('[data-act]');
    if (!act) return;
    switch (act.dataset.act) {
      case 'fold': collapsed.has(idea.id) ? collapsed.delete(idea.id) : collapsed.add(idea.id); render(); break;
      case 'status': {
        const i = STATUSES.findIndex((s) => s[0] === (idea.status || 'idea'));
        idea.status = STATUSES[(i + 1) % STATUSES.length][0];
        app.project.touch('ideas');
        break;
      }
      case 'child': newIdeaFor(null, { parent: idea.id }); break;
      case 'edit': edit(idea); break;
      case 'delete': {
        const n = app.project.children(idea.id).length;
        if (await CH.util.confirm('Delete idea', `Delete “${idea.title || 'untitled'}”${n ? ` and its ${n} nested idea(s)` : ''}? (It stays in the history.)`, 'Delete', true)) app.project.removeIdea(idea.id);
        break;
      }
      case 'zoom': modal({ title: idea.title || 'Image', wide: true, body: h('img.zoomed', { src: e.target.src }) }); break;
      case 'play': {
        const host = cardEl.querySelector('.player-host');
        let pl = activePlayers.get(idea.id);
        if (!pl) {
          pl = await makeSnippetPlayer(host, idea.video);
          activePlayers.set(idea.id, pl);
          await pl.ready;
        }
        pl.playSnippet();
        break;
      }
    }
  }

  async function makeSnippetPlayer(host, v) {
    const src = Object.assign({}, v.source);
    if (src.kind === 'local') src.blobUrl = await app.project.mediaUrl(src.file, src.mime);
    return CH.players.create(host, src, { start: v.start || 0, end: v.end != null ? v.end : null, loop: !!v.loop });
  }

  function focus(ids, label) {
    focusIds = Array.from(new Set(ids.filter(Boolean)));
    focusLabel = label || '';
    render();
    app.showIdeasPane && app.showIdeasPane();
  }

  // ---------- editor ----------
  function newIdeaFor(link, extra = {}) {
    const draft = Object.assign({ id: null, kind: 'text', status: 'idea', title: link && link.quote ? link.quote.slice(0, 60) : '', text: '', tags: [], links: link ? [link] : [], parent: null }, extra);
    return edit(draft, true);
  }

  async function linkExisting(link) {
    const ideas = app.project.ideas;
    if (!ideas.length) return newIdeaFor(link);
    const sel = h('select', { size: Math.min(12, ideas.length + 1) }, ideas.map((i) => h('option', { value: i.id }, `${statusIcon(i.status)} ${'  '.repeat(depthOf(i))}${i.title || '(untitled)'}`)));
    sel.selectedIndex = 0;
    const id = await modal({ title: 'Link to an existing idea', body: h('label.field', h('span', 'Idea'), sel), buttons: [{ label: 'Cancel', value: null }, { label: 'Link', primary: true, value: () => sel.value }] });
    if (!id) return;
    const idea = app.project.idea(id);
    idea.links = idea.links || [];
    idea.links.push(link);
    app.project.touch('ideas');
    focus([id], 'linked idea');
  }

  function depthOf(i) { let d = 0, c = i; while (c && c.parent && d < 10) { c = app.project.idea(c.parent); d++; } return d; }

  async function edit(idea, isNew = false) {
    const p = app.project;
    const d = CH.util.deepClone(idea);
    d.video = d.video || { source: null, start: 0, end: null, loop: false };
    let previewPlayer = null;

    const title = h('input', { type: 'text', value: d.title || '', placeholder: 'Short name, e.g. “sugar push with arm styling”' });
    const status = h('select', STATUSES.map(([v, ic, l]) => h('option', { value: v, selected: d.status === v }, ic + ' ' + l)));
    const parentSel = h('select', h('option', { value: '' }, '— top level —'),
      p.ideas.filter((i) => i.id !== d.id && !(d.id && isDescendant(i.id, d.id))).map((i) => h('option', { value: i.id, selected: d.parent === i.id }, '  '.repeat(depthOf(i)) + (i.title || '(untitled)'))));
    const text = h('textarea', { rows: 4, placeholder: 'Notes, description, counts, styling…' }, d.text || '');
    const tags = h('input', { type: 'text', value: (d.tags || []).join(', '), placeholder: 'comma separated, e.g. footwork, musicality' });

    // kind tabs
    const kindBox = h('div.kind-body');
    const tabs = h('div.tabs', ['text', 'image', 'video'].map((k) => h('button.tab' + (d.kind === k ? '.active' : ''), { type: 'button', dataset: { k }, on: { click: () => { d.kind = k; $$('.tab', tabs).forEach((t) => t.classList.toggle('active', t.dataset.k === k)); renderKind(); } } }, KIND_ICON[k] + ' ' + k)));

    // image
    let pendingImage = null;
    const imgPreview = h('img.thumb');
    const setImg = async (file) => { pendingImage = file; imgPreview.src = URL.createObjectURL(file); };
    // video
    const vUrl = h('input', { type: 'url', placeholder: 'YouTube / Vimeo / direct .mp4 link', value: d.video.source && d.video.source.url || '' });
    const vStart = h('input.time', { type: 'text', value: fmtTime(d.video.start || 0), placeholder: '0:00' });
    const vEnd = h('input.time', { type: 'text', value: d.video.end != null ? fmtTime(d.video.end) : '', placeholder: 'end' });
    const vLoop = h('input', { type: 'checkbox', checked: !!d.video.loop });
    const vHost = h('div.player-host');
    const vInfo = h('div.muted.small');
    let pendingVideo = null;

    async function loadPreview() {
      if (previewPlayer) { previewPlayer.destroy(); previewPlayer = null; }
      const s = d.video.source;
      vInfo.textContent = s ? (s.kind === 'local' ? 'Local file: ' + (s.name || s.file) : s.kind + ' · ' + (s.url || '')) : '';
      if (!s) return;
      const src = Object.assign({}, s);
      if (s.kind === 'local') src.blobUrl = pendingVideo ? URL.createObjectURL(pendingVideo) : await p.mediaUrl(s.file, s.mime);
      previewPlayer = CH.players.create(vHost, src, { start: parseTime(vStart.value) || 0 });
    }

    function renderKind() {
      kindBox.innerHTML = '';
      if (d.kind === 'image') {
        if (d.image && !pendingImage) mediaSrc(d.image).then((u) => { imgPreview.src = u; });
        kindBox.append(
          h('div.row', h('button', { type: 'button', on: { click: async () => { const f = await CH.util.pickFile('image/*'); if (f) setImg(f); } } }, '📂 Choose picture…'),
            h('span.muted.small', 'or paste an image (Ctrl+V) / drop it here')),
          imgPreview);
      } else if (d.kind === 'video') {
        kindBox.append(
          h('div.row', vUrl,
            h('button', { type: 'button', on: { click: () => {
              const s = CH.players.parseSource(vUrl.value);
              if (!s) return toast('Not a recognised video link', 'warn');
              d.video.source = s; pendingVideo = null;
              if (s.t && !parseTime(vStart.value)) vStart.value = fmtTime(s.t);
              loadPreview();
            } } }, 'Load'),
            h('button', { type: 'button', on: { click: async () => {
              const f = await CH.util.pickFile('video/*,audio/*');
              if (!f) return;
              pendingVideo = f; d.video.source = { kind: 'local', name: f.name, mime: f.type }; vUrl.value = '';
              loadPreview();
            } } }, '📂 Local video…')),
          vInfo, vHost,
          h('div.row.crop',
            h('label', 'Start ', vStart), h('button.small', { type: 'button', title: 'Use the current position of the preview', on: { click: () => { if (previewPlayer) vStart.value = fmtTime(previewPlayer.time()); } } }, '⏱ now'),
            h('label', 'End ', vEnd), h('button.small', { type: 'button', on: { click: () => { if (previewPlayer) vEnd.value = fmtTime(previewPlayer.time()); } } }, '⏱ now'),
            h('label', vLoop, ' loop'),
            h('button.small', { type: 'button', on: { click: () => {
              if (!previewPlayer) return;
              previewPlayer.opts.start = parseTime(vStart.value) || 0;
              previewPlayer.opts.end = parseTime(vEnd.value);
              previewPlayer.opts.loop = vLoop.checked;
              previewPlayer.playSnippet();
            } } }, '▶ Preview crop')));
        loadPreview();
      }
    }

    // links
    const linksBox = h('div.links-edit');
    const renderLinks = () => {
      linksBox.innerHTML = '';
      d.links.forEach((ln, i) => linksBox.appendChild(h('div.row', linkChip(ln, i),
        h('button.icon.ghost.small', { type: 'button', title: 'Remove link', on: { click: () => { d.links.splice(i, 1); renderLinks(); } } }, '✕'))));
      if (!d.links.length) linksBox.appendChild(h('div.muted.small', 'Not linked yet. Select words in the lyrics to link, or add a song time range:'));
      const ts = h('input.time', { type: 'text', placeholder: 'start' }), te = h('input.time', { type: 'text', placeholder: 'end' });
      linksBox.appendChild(h('div.row',
        h('span.small', 'Song time'), ts, h('button.small', { type: 'button', on: { click: () => { ts.value = fmtTime(app.time()); } } }, '⏱ now'),
        te, h('button.small', { type: 'button', on: { click: () => { te.value = fmtTime(app.time()); } } }, '⏱ now'),
        h('button.small', { type: 'button', on: { click: () => {
          const s = parseTime(ts.value); if (s == null) return toast('Enter a start time', 'warn');
          const e = parseTime(te.value);
          d.links.push({ type: 'time', start: s, end: e != null && e > s ? e : null }); renderLinks();
        } } }, '+ Add time link')));
    };
    renderLinks();

    const body = h('div.form.idea-form',
      h('div.grid2', h('label.field', h('span', 'Title'), title), h('label.field', h('span', 'Status'), status)),
      tabs, kindBox,
      h('label.field', h('span', 'Notes'), text),
      h('div.grid2', h('label.field', h('span', 'Tags'), tags), h('label.field', h('span', 'Nested under'), parentSel)),
      h('div.field', h('span', 'Linked to'), linksBox));
    body.addEventListener('paste', (e) => {
      const item = Array.from(e.clipboardData.items || []).find((i) => i.type.startsWith('image/'));
      if (item) { e.preventDefault(); d.kind = 'image'; $$('.tab', tabs).forEach((t) => t.classList.toggle('active', t.dataset.k === 'image')); renderKind(); setImg(item.getAsFile()); }
    });
    body.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
    body.addEventListener('drop', (e) => {
      const f = e.dataTransfer.files[0]; if (!f) return;
      e.preventDefault();
      if (f.type.startsWith('image/')) { d.kind = 'image'; renderKind(); setImg(f); }
      else if (/^(video|audio)\//.test(f.type)) { d.kind = 'video'; pendingVideo = f; d.video.source = { kind: 'local', name: f.name, mime: f.type }; renderKind(); }
      $$('.tab', tabs).forEach((t) => t.classList.toggle('active', t.dataset.k === d.kind));
    });
    renderKind();

    const ok = await modal({
      title: isNew ? 'New idea' : 'Edit idea', body, wide: true,
      buttons: [{ label: 'Cancel', value: false }, { label: isNew ? 'Add idea' : 'Save', primary: true, value: true }],
      onOpen: () => title.focus(),
    });
    if (previewPlayer) previewPlayer.destroy();
    if (!ok) return null;

    d.title = title.value.trim();
    d.status = status.value;
    d.parent = parentSel.value || null;
    d.text = text.value;
    d.tags = tags.value.split(',').map((t) => t.trim()).filter(Boolean);
    if (pendingImage) d.image = await p.addMedia(pendingImage);
    if (d.kind === 'video') {
      if (pendingVideo) d.video.source = Object.assign({ kind: 'local' }, await p.addMedia(pendingVideo));
      d.video.start = parseTime(vStart.value) || 0;
      const e = parseTime(vEnd.value);
      d.video.end = e != null && e > d.video.start ? e : null;
      d.video.loop = vLoop.checked;
    } else if (!d.video.source) delete d.video;
    if (d.kind !== 'image' && !d.image) delete d.image;
    d.updated = new Date().toISOString();

    let saved;
    if (isNew) { delete d.id; saved = p.newIdea(d); }
    else { Object.assign(idea, d); saved = idea; p.touch('ideas'); }
    if (focusIds && !focusIds.includes(saved.id)) focusIds.push(saved.id);
    return saved;
  }

  return { init, render, focus, newIdeaFor, linkExisting, edit, stopPlayers };
})();
