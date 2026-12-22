/* Media players behind one small interface:
 *   const p = CH.players.create(container, source, {start, end, loop})
 *   p.ready (Promise), p.play(), p.pause(), p.toggle(), p.seek(sec), p.time(), p.duration(),
 *   p.isPlaying(), p.destroy(), p.kind, p.on('time'|'state', fn)
 * source: {kind:'youtube'|'vimeo'|'spotify'|'url'|'local'|'link', url, blobUrl, mime}
 */
'use strict';

CH.players = (() => {
  const { h, Emitter } = CH.util;

  function parseSource(url) {
    url = (url || '').trim();
    if (!url) return null;
    let m;
    if ((m = url.match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/|music\.youtube\.com\/watch\?(?:.*&)?v=)([\w-]{11})/))) {
      const t = url.match(/[?&#](?:t|start)=(\d+(?:\.\d+)?)s?/);
      return { kind: 'youtube', url, id: m[1], t: t ? +t[1] : undefined };
    }
    if ((m = url.match(/vimeo\.com\/(?:video\/)?(\d+)(?:\/(\w+))?/))) return { kind: 'vimeo', url, id: m[1], hash: m[2] };
    if ((m = url.match(/open\.spotify\.com\/(?:intl-\w+\/)?(track|episode|album|playlist)\/(\w+)/)) || (m = url.match(/spotify:(track|episode|album|playlist):(\w+)/)))
      return { kind: 'spotify', url, type: m[1], id: m[2] };
    if (/\.(mp3|m4a|wav|ogg|oga|flac|aac|mp4|webm|mov|m4v|ogv)(\?|#|$)/i.test(url)) return { kind: 'url', url };
    if (/^https?:\/\//.test(url)) return { kind: 'link', url };
    return null;
  }

  function loadScript(src, globalCheck) {
    if (globalCheck()) return Promise.resolve();
    loadScript.p = loadScript.p || {};
    if (loadScript.p[src]) return loadScript.p[src];
    return (loadScript.p[src] = new Promise((res, rej) => {
      const s = h('script', { src, async: true });
      s.onload = () => res();
      s.onerror = () => { delete loadScript.p[src]; rej(new Error('Could not load ' + src + ' (offline?)')); };
      document.head.appendChild(s);
    }));
  }

  let ytApi;
  function youtubeApi() {
    if (window.YT && window.YT.Player) return Promise.resolve(window.YT);
    if (ytApi) return ytApi;
    ytApi = new Promise((res, rej) => {
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => { prev && prev(); res(window.YT); };
      loadScript('https://www.youtube.com/iframe_api', () => window.YT && window.YT.Player).catch((e) => { ytApi = null; rej(e); });
    });
    return ytApi;
  }

  class Base extends Emitter {
    constructor(container, source, opts) {
      super();
      this.container = container; this.source = source; this.opts = opts || {};
      this.kind = source.kind;
      this._t = 0; this._dur = 0; this._playing = false;
      this.ready = Promise.resolve();
    }
    toggle() { return this.isPlaying() ? this.pause() : this.play(); }
    isPlaying() { return this._playing; }
    time() { return this._t; }
    duration() { return this._dur; }
    setRate() {}
    _checkEnd(t) {
      const { end, start, loop } = this.opts;
      if (end != null && t >= end) {
        if (loop) this.seek(start || 0);
        else { this.pause(); this.seek(start || 0); }
      }
    }
    playSnippet() { this.seek(this.opts.start || 0); this.play(); }
    destroy() { this._dead = true; this.container.innerHTML = ''; }
  }

  class Html5Player extends Base {
    constructor(container, source, opts) {
      super(container, source, opts);
      this.liveTime = true; // time() is exact at any moment (the app clock reads it every frame)
      const isAudio = (source.mime || '').startsWith('audio') || /\.(mp3|m4a|wav|ogg|oga|flac|aac)(\?|#|$)/i.test(source.url || source.name || '');
      this.el = h(isAudio ? 'audio' : 'video', { controls: true, preload: 'metadata', playsInline: true, src: source.blobUrl || source.url });
      this.el.className = 'media-el ' + (isAudio ? 'audio' : 'video');
      container.appendChild(this.el);
      this.ready = new Promise((res) => {
        this.el.addEventListener('loadedmetadata', () => {
          this._dur = this.el.duration;
          if (opts && opts.start) this.el.currentTime = opts.start;
          res();
        }, { once: true });
        this.el.addEventListener('error', () => res(), { once: true });
      });
      this.el.addEventListener('timeupdate', () => { this._checkEnd(this.el.currentTime); this.emit('time', this.el.currentTime); });
      this.el.addEventListener('play', () => { this._playing = true; this.emit('state', true); });
      this.el.addEventListener('pause', () => { this._playing = false; this.emit('state', false); });
    }
    play() { return this.el.play().catch(() => {}); }
    pause() { this.el.pause(); }
    seek(t) { this.el.currentTime = Math.max(0, t); this.emit('time', this.el.currentTime); }
    time() { return this.el.currentTime; }
    duration() { return this.el.duration || 0; }
    isPlaying() { return !this.el.paused; }
    setRate(r) { this.el.playbackRate = r; }
    destroy() { this.el.pause(); this.el.removeAttribute('src'); this.el.load(); super.destroy(); }
  }

  class YouTubePlayer extends Base {
    constructor(container, source, opts) {
      super(container, source, opts);
      this.liveTime = true; // getCurrentTime() is exact at any moment (the app clock reads it every frame)
      const host = h('div');
      const wrap = h('div.embed-wrap', host);
      container.appendChild(wrap);
      container.appendChild(h('div.embed-note', h('a', { href: watchUrl(source, opts.start), target: '_blank', rel: 'noopener' }, 'Open on YouTube ↗'),
        location.protocol === 'file:' ? h('span.muted', ' · if the embed shows “Error 153”, see README → YouTube') : null));
      this.ready = youtubeApi().then((YT) => new Promise((res) => {
        if (this._dead) return res();
        this.yt = new YT.Player(host, {
          videoId: source.id, width: '100%', height: '100%',
          playerVars: {
            playsinline: 1, rel: 0, modestbranding: 1,
            start: Math.floor(opts.start != null ? opts.start : source.t || 0) || undefined,
            end: opts.end != null ? Math.ceil(opts.end) : undefined,
            origin: location.protocol.startsWith('http') ? location.origin : undefined,
          },
          events: {
            onReady: () => { this._dur = this.yt.getDuration(); res(); },
            onStateChange: (e) => {
              this._playing = e.data === YT.PlayerState.PLAYING;
              this.emit('state', this._playing);
            },
            onError: (e) => this.emit('error', e.data),
          },
        });
        this._poll = setInterval(() => {
          if (!this.yt || !this.yt.getCurrentTime) return;
          const t = this.yt.getCurrentTime();
          if (t !== this._t) { this._t = t; this._checkEnd(t); this.emit('time', t); }
        }, 100);
      })).catch((e) => { container.appendChild(h('div.warn', e.message)); });
    }
    play() { this.yt && this.yt.playVideo && this.yt.playVideo(); }
    pause() { this.yt && this.yt.pauseVideo && this.yt.pauseVideo(); }
    seek(t) { if (this.yt && this.yt.seekTo) { this.yt.seekTo(Math.max(0, t), true); this._t = t; this.emit('time', t); } }
    time() { return this.yt && this.yt.getCurrentTime ? this.yt.getCurrentTime() : this._t; }
    duration() { return (this.yt && this.yt.getDuration && this.yt.getDuration()) || 0; }
    setRate(r) { this.yt && this.yt.setPlaybackRate && this.yt.setPlaybackRate(r); }
    destroy() { clearInterval(this._poll); try { this.yt && this.yt.destroy(); } catch (_) {} super.destroy(); }
  }

  class VimeoPlayer extends Base {
    constructor(container, source, opts) {
      super(container, source, opts);
      const host = h('div.embed-wrap');
      container.appendChild(host);
      this.ready = loadScript('https://player.vimeo.com/api/player.js', () => window.Vimeo && window.Vimeo.Player).then(() => {
        if (this._dead) return;
        const url = `https://player.vimeo.com/video/${source.id}${source.hash ? '?h=' + source.hash : ''}`;
        const iframe = h('iframe', { src: url + (opts.start ? '#t=' + Math.floor(opts.start) + 's' : ''), allow: 'autoplay; fullscreen; picture-in-picture', allowfullscreen: true });
        host.appendChild(iframe);
        this.vp = new Vimeo.Player(iframe);
        this.vp.on('timeupdate', (d) => { this._t = d.seconds; this._dur = d.duration; this._checkEnd(d.seconds); this.emit('time', d.seconds); });
        this.vp.on('play', () => { this._playing = true; this.emit('state', true); });
        this.vp.on('pause', () => { this._playing = false; this.emit('state', false); });
        return this.vp.ready().then(() => this.vp.getDuration()).then((d) => { this._dur = d; }).catch(() => {});
      }).catch((e) => container.appendChild(h('div.warn', e.message)));
    }
    play() { this.vp && this.vp.play().catch(() => {}); }
    pause() { this.vp && this.vp.pause().catch(() => {}); }
    seek(t) { if (this.vp) { this.vp.setCurrentTime(Math.max(0, t)).catch(() => {}); this._t = t; this.emit('time', t); } }
    setRate(r) { this.vp && this.vp.setPlaybackRate(r).catch(() => {}); }
    destroy() { try { this.vp && this.vp.destroy(); } catch (_) {} super.destroy(); }
  }

  let spotifyApi;
  function spotifyIframeApi() {
    if (spotifyApi) return spotifyApi;
    spotifyApi = new Promise((res, rej) => {
      window.onSpotifyIframeApiReady = (api) => res(api);
      loadScript('https://open.spotify.com/embed/iframe-api/v1', () => false).catch((e) => { spotifyApi = null; rej(e); });
    });
    return spotifyApi;
  }

  class SpotifyPlayer extends Base {
    constructor(container, source, opts) {
      super(container, source, opts);
      const host = h('div');
      container.appendChild(h('div.spotify-wrap', host));
      container.appendChild(h('div.embed-note.muted', 'Spotify embeds play 30 s previews unless you are logged in to Spotify in this browser.'));
      this.ready = spotifyIframeApi().then((api) => new Promise((res) => {
        if (this._dead) return res();
        api.createController(host, { uri: `spotify:${source.type}:${source.id}`, width: '100%', height: 152 }, (ctrl) => {
          this.ctrl = ctrl;
          ctrl.addListener('ready', () => res());
          ctrl.addListener('playback_update', (e) => {
            const d = e.data;
            this._t = d.position / 1000; this._dur = d.duration / 1000;
            this._playing = !d.isPaused && !d.isBuffering;
            this._checkEnd(this._t);
            this.emit('time', this._t); this.emit('state', this._playing);
          });
        });
        setTimeout(res, 8000);
      })).catch((e) => container.appendChild(h('div.warn', e.message)));
    }
    play() { this.ctrl && (this._t > 0 ? this.ctrl.resume() : this.ctrl.play()); }
    pause() { this.ctrl && this.ctrl.pause(); }
    seek(t) { if (this.ctrl) { this.ctrl.seek(Math.max(0, t)); this._t = t; this.emit('time', t); } }
    destroy() { try { this.ctrl && this.ctrl.destroy(); } catch (_) {} super.destroy(); }
  }

  /** Fallback for pages we cannot control (any other streaming site) – just a link & manual clock */
  class LinkPlayer extends Base {
    constructor(container, source, opts) {
      super(container, source, opts);
      this.liveTime = true; // its own clock: time() is exact at any moment
      container.appendChild(h('div.link-player',
        h('p', 'This site cannot be embedded/controlled. Open it in another tab and use the manual clock here to follow the counts.'),
        h('a', { href: source.url, target: '_blank', rel: 'noopener' }, source.url + ' ↗')));
      this._base = 0; this._since = null;
      this._tick = setInterval(() => { if (this._playing) this.emit('time', this.time()); }, 100);
    }
    time() { return this._playing ? this._base + (performance.now() - this._since) / 1000 : this._base; }
    play() { this._since = performance.now(); this._playing = true; this.emit('state', true); }
    pause() { this._base = this.time(); this._playing = false; this.emit('state', false); }
    seek(t) { this._base = t; this._since = performance.now(); this.emit('time', t); }
    destroy() { clearInterval(this._tick); super.destroy(); }
  }

  function watchUrl(src, start) {
    if (src.kind === 'youtube') return `https://www.youtube.com/watch?v=${src.id}${start ? '&t=' + Math.floor(start) + 's' : ''}`;
    if (src.kind === 'vimeo') return `https://vimeo.com/${src.id}${start ? '#t=' + Math.floor(start) + 's' : ''}`;
    return src.url;
  }

  function create(container, source, opts = {}) {
    container.innerHTML = '';
    switch (source.kind) {
      case 'youtube': return new YouTubePlayer(container, source, opts);
      case 'vimeo': return new VimeoPlayer(container, source, opts);
      case 'spotify': return new SpotifyPlayer(container, source, opts);
      case 'url': case 'local': return new Html5Player(container, source, opts);
      default: return new LinkPlayer(container, source, opts);
    }
  }

  return { parseSource, create, watchUrl };
})();
