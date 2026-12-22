/* History: simple save / restore / fork ("variant") / merge on top of git, with a commit graph. */
'use strict';

CH.historyView = (() => {
  const { h, $, $$, fmtDate, toast, modal, prompt, confirm } = CH.util;
  const LANE_COLORS = ['#7c5cff', '#18a999', '#f08a24', '#e0457b', '#3b82f6', '#a3a30f', '#8b5cf6', '#10b981'];
  let app;

  function init(_app) { app = _app; }

  /** assign lanes: classic "first parent keeps the lane" layout */
  function layout(list) {
    const lanes = []; // lane -> expected oid
    const rows = [];
    for (const c of list) {
      let lane = lanes.indexOf(c.oid);
      if (lane < 0) { lane = lanes.indexOf(null); if (lane < 0) lane = lanes.length; }
      // any other lanes waiting for this commit merge into it
      const merging = [];
      lanes.forEach((o, i) => { if (o === c.oid && i !== lane) { merging.push(i); lanes[i] = null; } });
      const parents = c.commit.parent;
      lanes[lane] = parents[0] || null;
      const parentLanes = [lane];
      for (const p of parents.slice(1)) {
        let pl = lanes.indexOf(p);
        if (pl < 0) { pl = lanes.indexOf(null); if (pl < 0) pl = lanes.length; lanes[pl] = p; }
        parentLanes.push(pl);
      }
      rows.push({ c, lane, merging, parentLanes, width: lanes.length });
    }
    return rows;
  }

  function graphSvg(rows) {
    const RH = 34, LW = 16, R = 5;
    const width = Math.max(...rows.map((r) => r.width), 1) * LW + 10;
    const parts = [];
    const pos = new Map(rows.map((r, i) => [r.c.oid, { x: 8 + r.lane * LW, y: i * RH + RH / 2, lane: r.lane }]));
    rows.forEach((r, i) => {
      const me = pos.get(r.c.oid);
      r.c.commit.parent.forEach((p, k) => {
        const pp = pos.get(p);
        const col = LANE_COLORS[(k === 0 ? r.lane : r.parentLanes[k]) % LANE_COLORS.length];
        if (!pp) { parts.push(`<line x1="${me.x}" y1="${me.y}" x2="${me.x}" y2="${me.y + RH / 2}" stroke="${col}" stroke-width="2" stroke-dasharray="2 2"/>`); return; }
        const midY = me.y + RH * 0.6;
        parts.push(`<path d="M${me.x},${me.y} C${me.x},${midY} ${pp.x},${midY} ${pp.x},${Math.min(pp.y, midY + RH * 0.4)} L${pp.x},${pp.y}" fill="none" stroke="${col}" stroke-width="2"/>`);
      });
    });
    rows.forEach((r) => {
      const me = pos.get(r.c.oid);
      const merge = r.c.commit.parent.length > 1;
      parts.push(`<circle cx="${me.x}" cy="${me.y}" r="${merge ? R + 1 : R}" fill="${LANE_COLORS[r.lane % LANE_COLORS.length]}" stroke="var(--bg)" stroke-width="2"/>`);
    });
    return { svg: `<svg width="${width}" height="${rows.length * RH}" class="graph">${parts.join('')}</svg>`, width, RH };
  }

  async function open() {
    const p = app.project;
    if (!p) return;
    await p.flush();
    const vcs = p.vcs;
    const body = h('div.history');
    let selected = null;

    async function refresh() {
      const g = await vcs.graph();
      const changes = await vcs.changes();
      const rows = layout(g.list);
      const { svg, width, RH } = graphSvg(rows);
      body.innerHTML = '';
      body.append(
        h('div.history-top',
          h('div', h('span.muted', 'Current variant: '), h('strong', g.current || '(detached)'),
            changes.length ? h('span.chip.warn', `${changes.length} unsaved change(s)`) : h('span.chip.ok', 'all changes saved')),
          h('div.row',
            h('button.primary', { on: { click: async () => {
              const m = await prompt('Save version', 'Describe this version', '', { placeholder: 'e.g. chorus footwork done' });
              if (m == null) return;
              const oid = await p.commit(m || 'Saved version');
              toast(oid ? 'Version saved' : 'Nothing changed since the last version');
              refresh();
            } } }, '💾 Save version'),
            h('label.small', 'Variant ', h('select', { on: { change: async (e) => { await switchTo(e.target.value); refresh(); } } },
              g.branches.map((b) => h('option', { value: b, selected: b === g.current }, b)))),
            g.branches.length > 1 ? h('button', { on: { click: () => mergeDialog(g).then(refresh) } }, '⤵ Merge variant…') : null,
            h('button.ghost', { title: 'How does this work?', on: { click: help } }, '?'))),
        h('div.history-main',
          h('div.history-list', h('div.graph-col', { style: { width: width + 'px' }, html: svg }),
            h('div.rows', rows.map((r) => {
              const c = r.c;
              const tips = g.tips[c.oid] || [];
              const row = h('div.hrow' + (c.oid === g.head ? '.head' : '') + (selected === c.oid ? '.sel' : ''), { style: { height: RH + 'px' }, on: { click: () => { selected = c.oid; $$('.hrow', body).forEach((x) => x.classList.remove('sel')); row.classList.add('sel'); details(c, g); } } },
                tips.map((t) => h('span.chip.branch' + (t === g.current ? '.current' : ''), t)),
                h('span.msg', c.commit.message.split('\n')[0]),
                h('span.muted.small', fmtDate(c.commit.committer.timestamp * 1000)));
              return row;
            }))),
          h('div.history-details#hist-details', h('p.muted', 'Select a version to see what changed and to restore it or start a new variant from it.'))),
      );
      if (selected) { const c = g.list.find((x) => x.oid === selected); if (c) details(c, g); }
    }

    async function details(c, g) {
      const box = $('#hist-details', body);
      box.innerHTML = '';
      box.append(h('h3', c.commit.message.split('\n')[0]),
        h('div.muted.small', `${c.commit.author.name} · ${fmtDate(c.commit.author.timestamp * 1000)} · ${c.oid.slice(0, 7)}`),
        c.commit.message.includes('\n') ? h('pre.small', c.commit.message) : null);
      const files = await vcs.changedFiles(c.oid).catch(() => []);
      box.append(h('div.small', h('strong', 'Changed: '), files.length ? files.map((f) => h('span.chip.small.' + f.change, f.filepath)) : 'nothing'));
      // quick summary of lyrics/ideas at that version
      const ideasTxt = await vcs.readAt(c.oid, 'ideas.yaml');
      try { const n = (CH.util.yaml.load(ideasTxt || '') .ideas || []).length; box.append(h('div.small.muted', `${n} idea(s) in this version`)); } catch (_) {}
      box.append(h('div.row.actions',
        c.oid !== g.head ? h('button', { on: { click: async () => {
          if (!(await confirm('Restore version', 'Make the project look like this version again? Your current state is kept in the history, so this can be undone.', 'Restore'))) return;
          await vcs.restore(c.oid, c.commit.message.split('\n')[0]);
          await app.reloadProject();
          toast('Version restored');
          refresh();
        } } }, '⟲ Restore this version') : h('span.chip.ok', 'current version'),
        h('button', { on: { click: async () => {
          const name = await prompt('New variant', 'Name of the new variant (branch), starting from this version', 'variant-' + (g.branches.length + 1));
          if (!name) return;
          const ref = name.trim().replace(/[^\w.\-/]+/g, '-');
          if (g.branches.includes(ref)) return toast('A variant with that name exists', 'warn');
          await vcs.fork(c.oid, ref);
          await app.reloadProject();
          toast(`Now working on variant “${ref}”`);
          refresh();
        } } }, '⑂ Fork variant from here'),
        h('button.ghost', { on: { click: () => showFile(c, 'lyrics.txt') } }, 'View lyrics'),
        h('button.ghost', { on: { click: () => showFile(c, 'ideas.yaml') } }, 'View ideas'),
      ));
    }

    async function showFile(c, path) {
      const txt = await vcs.readAt(c.oid, path);
      modal({ title: `${path} @ ${c.oid.slice(0, 7)}`, wide: true, body: h('pre.file-view', txt == null ? '(file not present)' : txt) });
    }

    async function switchTo(name) {
      await p.flush();
      await vcs.switchTo(name);
      await app.reloadProject();
      toast(`Switched to variant “${name}”`);
    }

    async function mergeDialog(g) {
      const others = g.branches.filter((b) => b !== g.current);
      const sel = h('select', others.map((b) => h('option', { value: b }, b)));
      const prefer = h('select', h('option', { value: 'ours' }, `keep “${g.current}” (current)`), h('option', { value: 'theirs' }, 'take the other variant'));
      const res = await modal({
        title: 'Merge variant',
        body: h('div.form',
          h('p', `Bring the changes of another variant into “${g.current}”. Ideas are merged one by one; settings field by field.`),
          h('label.field', h('span', 'Merge from'), sel),
          h('label.field', h('span', 'If the same thing was changed in both'), prefer)),
        buttons: [{ label: 'Cancel', value: null }, { label: 'Merge', primary: true, value: () => ({ theirs: sel.value, prefer: prefer.value }) }],
      });
      if (!res) return;
      try {
        const r = await vcs.merge(res.theirs, res.prefer);
        await app.reloadProject();
        if (r.alreadyMerged) toast('Already up to date');
        else if (r.report.length) {
          modal({ title: 'Merged with decisions', body: h('div', h('p', 'Some parts were changed in both variants; the preferred side was used for:'),
            h('ul', r.report.map((x) => h('li', h('strong', x.path), ': ', x.conflicts.slice(0, 8).join(', '), x.conflicts.length > 8 ? '…' : '')))) });
        } else toast(r.fastForward ? 'Merged (fast-forward)' : 'Merged');
      } catch (e) {
        console.error(e);
        toast('Merge failed: ' + e.message, 'error', 8000);
      }
    }

    function help() {
      modal({ title: 'Versions & variants', body: h('div.prose',
        h('p', 'Your project is saved automatically as you work. A ', h('strong', 'version'), ' is a named snapshot you can always go back to (auto-snapshots are also taken every few minutes – see Settings).'),
        h('p', h('strong', 'Restore'), ' brings an old version back as a new version – nothing is ever lost.'),
        h('p', 'A ', h('strong', 'variant'), ' (git branch) lets you try an alternative choreography without touching the main one. ', h('strong', 'Merge'), ' brings the ideas of one variant into another.'),
        h('p.muted', 'Advanced: every project folder is a normal git repository (branch “main” by default). For projects stored in a folder you can use git, GitHub Desktop, etc. directly in that folder; reload the project in the app afterwards.')) });
    }

    await refresh();
    await modal({ title: `History – ${p.meta.title}`, body, wide: true });
  }

  return { init, open, layout };
})();
