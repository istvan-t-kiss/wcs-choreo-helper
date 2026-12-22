/* Small shared helpers. Classic script (no ES modules) so the app runs from file:// */
'use strict';
window.CH = window.CH || {};

CH.util = (() => {
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  /** Tiny DOM builder: h('div.cls#id', {attrs, on:{click}}, ...children) */
  function h(tag, attrs, ...children) {
    let [name, ...rest] = tag.split(/(?=[.#])/);
    const node = document.createElement(name || 'div');
    for (const r of rest) {
      if (r[0] === '.') node.classList.add(r.slice(1));
      else if (r[0] === '#') node.id = r.slice(1);
    }
    if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) {
      children.unshift(attrs); attrs = null;
    }
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k === 'on') for (const [ev, fn] of Object.entries(v)) node.addEventListener(ev, fn);
        else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
        else if (k === 'dataset') Object.assign(node.dataset, v);
        else if (k === 'class') node.className = v;
        else if (k in node && typeof v !== 'string') node[k] = v;
        else if (k === 'html') node.innerHTML = v;
        else node.setAttribute(k, v === true ? '' : v);
      }
    }
    const add = (c) => {
      if (c == null || c === false) return;
      if (Array.isArray(c)) c.forEach(add);
      else node.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
    };
    children.forEach(add);
    return node;
  }

  const uid = (prefix = 'i') =>
    prefix + '_' + Date.now().toString(36).slice(-5) + Math.random().toString(36).slice(2, 7);

  function debounce(fn, ms) {
    let t;
    const d = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
    d.flush = (...a) => { clearTimeout(t); return fn(...a); };
    d.cancel = () => clearTimeout(t);
    return d;
  }

  /** seconds -> "m:ss.s" */
  function fmtTime(s, decimals = 1) {
    if (s == null || isNaN(s)) return '';
    const neg = s < 0; s = Math.abs(s);
    const m = Math.floor(s / 60);
    let sec = (s - m * 60).toFixed(decimals);
    if (sec.indexOf('.') === 1 || (decimals === 0 && sec.length === 1)) sec = '0' + sec;
    return (neg ? '-' : '') + m + ':' + sec;
  }
  /** "1:23.4" | "83.4" | "1h2m3s" -> seconds */
  function parseTime(str) {
    if (str == null) return null;
    str = String(str).trim();
    if (!str) return null;
    let m = str.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?$/);
    if (m && (m[1] || m[2] || m[3])) return (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0);
    const parts = str.split(':').map(Number);
    if (parts.some(isNaN)) return null;
    return parts.reduce((acc, p) => acc * 60 + p, 0);
  }

  const slugify = (s) =>
    (s || 'project').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'project';

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const enc = new TextEncoder();
  const dec = new TextDecoder();

  async function sha1Hex(buf) {
    if (crypto.subtle) {
      const d = await crypto.subtle.digest('SHA-1', buf);
      return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
    }
    return uid('h');
  }

  const yaml = {
    dump: (obj, opts) => jsyaml.dump(obj, Object.assign({ lineWidth: 100, noRefs: true, sortKeys: false }, opts)),
    load: (txt) => jsyaml.load(txt) || {},
  };

  function deepClone(o) { return o == null ? o : JSON.parse(JSON.stringify(o)); }

  function toast(msg, kind = 'info', ms = 3500) {
    let box = $('#toasts');
    if (!box) { box = h('div#toasts'); document.body.appendChild(box); }
    const t = h('div.toast.' + kind, msg);
    box.appendChild(t);
    setTimeout(() => t.classList.add('hide'), ms);
    setTimeout(() => t.remove(), ms + 400);
  }

  /** Promise-based modal dialog. buttons: [{label, value, primary, danger}] */
  function modal({ title, body, buttons = [{ label: 'Close', value: null }], wide = false, onOpen }) {
    return new Promise((resolve) => {
      const dlg = h('dialog.modal' + (wide ? '.wide' : ''));
      const close = (v) => { dlg.close(); dlg.remove(); resolve(v); };
      const footer = h('div.modal-foot', buttons.map((b) =>
        h('button' + (b.primary ? '.primary' : '') + (b.danger ? '.danger' : ''), {
          type: 'button',
          on: { click: async () => {
            if (b.validate && !(await b.validate())) return;
            close(typeof b.value === 'function' ? b.value() : b.value);
          } },
        }, b.label)));
      dlg.append(
        h('div.modal-head', h('h2', title), h('button.icon.ghost', { type: 'button', title: 'Close', on: { click: () => close(null) } }, '✕')),
        h('div.modal-body', body),
        footer,
      );
      dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(null); });
      document.body.appendChild(dlg);
      dlg.showModal();
      dlg.close_ = close;
      onOpen && onOpen(dlg, close);
    });
  }

  async function prompt(title, label, value = '', { multiline = false, placeholder = '' } = {}) {
    const input = multiline
      ? h('textarea', { rows: 8, placeholder }, value)
      : h('input', { type: 'text', value, placeholder });
    const res = await modal({
      title,
      body: h('label.field', h('span', label), input),
      buttons: [{ label: 'Cancel', value: null }, { label: 'OK', primary: true, value: () => input.value }],
      onOpen: (dlg, close) => {
        input.focus(); input.select && input.select();
        if (!multiline) input.addEventListener('keydown', (e) => { if (e.key === 'Enter') close(input.value); });
      },
    });
    return res;
  }

  async function confirm(title, text, okLabel = 'OK', danger = false) {
    return modal({
      title, body: h('p', text),
      buttons: [{ label: 'Cancel', value: false }, { label: okLabel, primary: !danger, danger, value: true }],
    });
  }

  function pickFile(accept, multiple = false) {
    return new Promise((resolve) => {
      const inp = h('input', { type: 'file', accept, multiple, style: { display: 'none' } });
      inp.addEventListener('change', () => { resolve(multiple ? Array.from(inp.files) : inp.files[0] || null); inp.remove(); });
      document.body.appendChild(inp);
      inp.click();
    });
  }

  function download(blob, name) {
    const a = h('a', { href: URL.createObjectURL(blob), download: name });
    document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  const fmtDate = (d) => {
    if (!d) return '';
    d = new Date(d);
    return d.toLocaleDateString() + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };

  /** Minimal event emitter */
  class Emitter {
    constructor() { this._h = {}; }
    on(ev, fn) { (this._h[ev] = this._h[ev] || []).push(fn); return () => this.off(ev, fn); }
    off(ev, fn) { this._h[ev] = (this._h[ev] || []).filter((f) => f !== fn); }
    emit(ev, ...a) { (this._h[ev] || []).slice().forEach((f) => f(...a)); }
  }

  /** Very small IndexedDB key/value store (used to remember folder handles & settings). */
  const kv = (() => {
    let dbp;
    const db = () => dbp || (dbp = new Promise((res, rej) => {
      const r = indexedDB.open('choreo-helper-kv', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    }));
    const tx = async (mode, fn) => {
      const d = await db();
      return new Promise((res, rej) => {
        const t = d.transaction('kv', mode);
        const req = fn(t.objectStore('kv'));
        t.oncomplete = () => res(req && req.result);
        t.onerror = () => rej(t.error);
      });
    };
    return {
      get: (k) => tx('readonly', (s) => s.get(k)).catch(() => undefined),
      set: (k, v) => tx('readwrite', (s) => s.put(v, k)).catch((e) => console.warn('kv.set', e)),
      del: (k) => tx('readwrite', (s) => s.delete(k)).catch(() => {}),
    };
  })();

  return { $, $$, h, uid, debounce, fmtTime, parseTime, slugify, esc, enc, dec, sha1Hex, yaml,
    deepClone, toast, modal, prompt, confirm, pickFile, download, fmtDate, Emitter, kv };
})();
