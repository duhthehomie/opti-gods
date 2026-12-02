// Opti Gods GTA 6 stream layer. Injected into the embedded Xbox web player.
// Draws the stream <video> through WebGL: upscale + sharpen, then a frame
// multiplier (blend or motion-aware blend) paced to the display refresh.
(() => {
  if (window.__ogGta6) return;
  if (!/(^|\.)xbox\.com$/i.test(location.hostname)) return;
  const KEY = 'ogGta6.settings';
  const D = { enabled: true, mult: 2, method: 1, sharpen: 0.5, scale: 1, hud: true, autoLimit: true };
  let saved = {}; try { saved = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) {}
  const S = (window.__ogGta6 = Object.assign({}, D, saved, { fs: false }));
  S.save = () => { try { const { fs, save, ...rest } = S; localStorage.setItem(KEY, JSON.stringify(rest)); } catch (e) {} };

  // Controller switch: when OFF the page sees no gamepads; turning it back ON re-announces them,
  // which makes Microsoft's player re-detect an Xbox or PlayStation controller that stopped responding.
  S.pad = true;
  try {
    const realGet = navigator.getGamepads.bind(navigator);
    navigator.getGamepads = () => { const l = realGet(); return S.pad ? l : Array.from(l, () => null); };
    S.setPad = (on) => {
      const pads = Array.from(realGet()).filter(Boolean);
      S.pad = !!on;
      for (const g of pads) { try { window.dispatchEvent(new GamepadEvent(on ? 'gamepadconnected' : 'gamepaddisconnected', { gamepad: g })); } catch (e) {} }
      try { window.focus(); } catch (e) {}
      if (typeof renderBar === 'function') renderBar();
    };
  } catch (e) {}
  const send = (cmd, m) => { try { location.href = 'https://og-cmd.invalid/' + cmd + (m ? '?m=' + encodeURIComponent(m) : ''); } catch (e) {} };
  let toast;
  let lastFail = '', lastFailAt = 0;
  const fail = (where, e) => {
    const key = where + String(e && e.message ? e.message : e), nowMs = Date.now();
    if (key === lastFail && nowMs - lastFailAt < 10000) return;
    lastFail = key; lastFailAt = nowMs;
    const msg = where + ': ' + (e && e.message ? e.message : String(e));
    send('err', msg);
    if (toast) { toast.textContent = 'Opti Gods layer error — ' + msg; toast.style.display = 'block'; setTimeout(() => toast.style.display = 'none', 8000); }
  };
  window.addEventListener('error', (ev) => { if (String(ev.filename || '').indexOf('xbox.com') < 0) return; });

  let canvas, gl, prog, U = {}, tex = [], cur = 0, hasFrames = 0, lastSrc = 0, srcMs = 33.3;
  let video = null, hud, bar, srcCount = 0, outCount = 0, tick = performance.now();
  let refreshHz = 60, rafLast = 0; const rafDts = [];
  const frameTimes = [];
  let srcFps = 0, outFps = 0, warn = '', lastKey = '';
  const srcTimes = [], outTimes = [], uniqTimes = [];
  let uniqFps = 0, lastUniq = 0, uniqMs = 33.3, uniqCount = 0, prevSample = null, sampleCtx = null;
  const recent = (a, now) => { while (a.length && now - a[0] > 1000) a.shift(); return a.length; };

  const VS = 'attribute vec2 p;varying vec2 uv;void main(){uv=vec2(p.x*.5+.5,.5-p.y*.5);gl_Position=vec4(p,0.,1.);}';
  const FS = `precision highp float;varying vec2 uv;uniform sampler2D a,b;uniform float t,sh;uniform vec2 px;uniform int mo;
  vec3 smp(vec2 o){vec2 c=uv+o*px;vec3 A=texture2D(a,c).rgb,B=texture2D(b,c).rgb;float w=t;
    if(mo==1){float d=length(A-B);w=mix(t,step(.5,t),smoothstep(.06,.28,d));}
    return mix(A,B,w);}
  void main(){vec3 c=smp(vec2(0.)),n=smp(vec2(0.,-1.)),w=smp(vec2(-1.,0.)),e=smp(vec2(1.,0.)),so=smp(vec2(0.,1.));
  vec3 mn=min(c,min(min(n,w),min(e,so))),mx=max(c,max(max(n,w),max(e,so)));
  vec3 amp=sqrt(clamp(min(mn,1.-mx)/max(mx,vec3(.0001)),0.,1.));
  vec3 k=-amp*mix(.125,.2,sh);gl_FragColor=vec4(clamp((c+(n+w+e+so)*k)/(1.+4.*k),0.,1.),1.);}`;

  function el(tag, css, text) { const e = document.createElement(tag); e.style.cssText = css; if (text) e.textContent = text; return e; }

  function setup() {
    canvas = el('canvas', 'position:fixed;inset:0;width:100vw;height:100vh;z-index:2147483640;background:#000;display:none;pointer-events:none');
    document.documentElement.appendChild(canvas);
    // desynchronized:false keeps presentation tied to the compositor (less tearing)
    gl = canvas.getContext('webgl', { alpha: false, antialias: false, desynchronized: false, powerPreference: 'high-performance' });
    if (!gl) { fail('setup', 'WebGL is not available'); return false; }
    const sh = (t, src) => { const o = gl.createShader(t); gl.shaderSource(o, src); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; };
    prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog); gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1,1,-1,-1,1,1,1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    for (let i = 0; i < 2; i++) {
      const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      tex.push(t);
    }
    for (const n of ['a', 'b', 't', 'sh', 'px', 'mo']) U[n] = gl.getUniformLocation(prog, n);
    gl.uniform1i(U.a, 0); gl.uniform1i(U.b, 1);
    hud = el('div', 'position:fixed;z-index:2147483645;font:700 13px Consolas,monospace;color:#fff;background:rgba(29,0,46,.75);padding:5px 10px;border-radius:8px;display:none;pointer-events:none;text-align:right;line-height:1.35;border:1px solid rgba(255,80,160,.5)');
    toast = el('div', 'position:fixed;left:50%;top:14px;transform:translateX(-50%);z-index:2147483647;background:#b00020;color:#fff;font:700 13px Segoe UI,sans-serif;padding:10px 16px;border-radius:10px;border:2px solid #ff4d6d;display:none;max-width:80vw');
    document.documentElement.append(hud, toast);
    try { const hp = JSON.parse(localStorage.getItem('ogHudPos2') || 'null'); if (hp && isFinite(hp.x) && isFinite(hp.y)) S.hudPos = hp; } catch (e) {}
    let drag = null;
    hud.addEventListener('mousedown', (ev) => { if (!S.hudMove) return; const r = hud.getBoundingClientRect(); drag = { dx: ev.clientX - r.left, dy: ev.clientY - r.top }; ev.preventDefault(); ev.stopPropagation(); }, true);
    window.addEventListener('mousemove', (ev) => { if (!drag) return; S.hudPos = { x: Math.max(0, Math.min(innerWidth - 60, ev.clientX - drag.dx)), y: Math.max(0, Math.min(innerHeight - 30, ev.clientY - drag.dy)) }; hud.style.right = ''; hud.style.left = S.hudPos.x + 'px'; hud.style.top = S.hudPos.y + 'px'; }, true);
    window.addEventListener('mouseup', () => { if (drag) { drag = null; try { localStorage.setItem('ogHudPos2', JSON.stringify(S.hudPos)); } catch (e) {} } }, true);
    buildBar();
    return true;
  }

  function buildBar() {
    bar = el('div', 'position:fixed;left:50%;top:0;transform:translate(-50%,-110%);transition:transform .18s ease;z-index:2147483646;display:flex;gap:8px;align-items:center;flex-wrap:wrap;justify-content:center;max-width:96vw;padding:10px 14px;background:linear-gradient(180deg,rgba(29,0,46,.96),rgba(29,0,46,.9));border:1px solid rgba(255,90,170,.55);border-radius:0 0 16px 16px;font:700 12px Segoe UI,sans-serif;color:#fff;box-shadow:0 8px 30px rgba(255,60,150,.25)');
    bar.id = 'og-bar';
    const btn = (label, on, fn) => { const b = el('button', 'cursor:pointer;border:1px solid rgba(255,255,255,.2);border-radius:999px;padding:5px 12px;font:inherit;color:#fff;background:' + (on ? 'linear-gradient(90deg,#ff3d9a,#ff8a3d)' : 'rgba(255,255,255,.08)'), label); b.onclick = (ev) => { ev.stopPropagation(); try { fn(); S.save(); renderBar(); } catch (e) { fail('bar ' + label, e); } }; return b; };
    S._btn = btn;
    document.documentElement.appendChild(bar);
    renderBar();
  }

  function renderBar() {
    if (!bar) return; const btn = S._btn; bar.textContent = '';
    bar.append(el('span', 'font-weight:900;letter-spacing:.12em;background:linear-gradient(90deg,#3ec6ff,#b45cff,#ff4fa3,#ff9a3d);-webkit-background-clip:text;color:transparent', 'OPTI GODS'));
    bar.append(btn(S.enabled ? 'Layer ON' : 'Layer OFF', S.enabled, () => { S.enabled = !S.enabled; }));
    [1, 2, 3, 4, 5, 6, 8].forEach(m => bar.append(btn(m === 1 ? 'Off' : m + 'x', S.mult === m, () => { S.mult = m; })));
    bar.append(btn(S.method === 1 ? 'Motion-aware' : 'Blend', true, () => { S.method = S.method === 1 ? 0 : 1; }));
    bar.append(btn('Sharp −', false, () => { S.sharpen = Math.max(0, +(S.sharpen - 0.1).toFixed(2)); }));
    bar.append(el('span', 'min-width:34px;text-align:center', Math.round(S.sharpen * 100) + '%'));
    bar.append(btn('Sharp +', false, () => { S.sharpen = Math.min(1, +(S.sharpen + 0.1).toFixed(2)); }));
    bar.append(btn(S.autoLimit ? 'Auto-limit ON' : 'Auto-limit OFF', S.autoLimit, () => { S.autoLimit = !S.autoLimit; }));
    bar.append(btn(S.hud ? 'FPS ON' : 'FPS OFF', S.hud, () => { S.hud = !S.hud; }));
    bar.append(btn(S.pad ? 'Controller ON' : 'Controller OFF', S.pad, () => { S.setPad && S.setPad(!S.pad); }));
    bar.append(btn('Refresh', false, () => { send('reload'); }));
    bar.append(btn('Frame gen', false, () => { send('log', 'open framegen'); }));
    if (isFs()) bar.append(btn('Hide bar', false, () => { pinned = false; barHover = false; showBar(false); }));
    bar.append(btn(isFs() ? 'Exit fullscreen' : 'Fullscreen', false, () => { send(isFs() ? 'fs-off' : 'fs-on'); }));
    if (warn) bar.append(el('div', 'flex-basis:100%;text-align:center;color:#ffd166;font-weight:600', warn));
  }

  // Clicks Microsoft's own Remote play button for the selected console.
  S.startStream = (tries, tileClicked) => {
    tries = tries || 0;
    try {
      const vis = e => e.offsetParent !== null || e.getClientRects().length > 0;
      const cands = Array.from(document.querySelectorAll('button,a,[role="button"],[tabindex]')).filter(vis);
      const txt = b => ((b.textContent || '') + ' ' + (b.getAttribute('aria-label') || '')).replace(/\s+/g, ' ').trim();
      const pick = cands.find(b => /remote play on this device/i.test(txt(b))) || cands.find(b => /remote play/i.test(txt(b)) && !/learn|about|help|play your console|connect a console/i.test(txt(b)) && txt(b).length < 60);
      if (pick) { send('log', 'Start streaming: clicked "' + txt(pick).slice(0, 40) + '"'); pick.click(); return; }
      // The console list: click the first console that says Available (Microsoft's own tile), then wait for Remote play.
      if (!tileClicked) {
        const leaf = Array.from(document.querySelectorAll('*')).filter(vis).find(e => e.children.length === 0 && /^available\b/i.test((e.textContent || '').trim()));
        if (leaf) {
          const tile = leaf.closest('a,button,[role="button"],[tabindex]') || leaf.parentElement;
          send('log', 'Start streaming: opening console tile "' + txt(tile).slice(0, 50) + '"');
          tile.click(); setTimeout(() => S.startStream(tries + 1, true), 1200); return;
        }
      }
      if (tries < 20) { setTimeout(() => S.startStream(tries + 1, tileClicked), 800); return; }
      send('log', 'Start streaming: page ' + location.pathname + ' buttons: ' + cands.map(txt).filter(Boolean).slice(0, 25).join(' | ').slice(0, 600));
      fail('start streaming', tileClicked ? 'Opened your console, but Remote play did not appear. Press Start streaming again, or press Remote play on the page.' : 'Log in first: sign in to Microsoft in the box, make sure your Xbox shows Available, then press Start streaming.');
    } catch (e) { fail('start streaming', e); }
  };

  // Fullscreen overlay: a small always-visible handle at the top centre, and the full bar on hover, click or F10.
  let barHover = false, pinned = false, handle;
  const isFs = () => S.fs || (innerWidth >= screen.width - 2 && innerHeight >= screen.height - 2);
  let hideTimer = 0;
  function showBar(on) { if (!bar) return; clearTimeout(hideTimer); if (on) hideTimer = setTimeout(function again() { if (bar.matches(':hover')) { hideTimer = setTimeout(again, 3000); return; } pinned = false; barHover = false; showBar(false); }, 10000); bar.style.transform = on ? 'translate(-50%,0)' : 'translate(-50%,-110%)'; if (handle) handle.style.opacity = on ? '0' : '0.55'; }
  function buildHandle() {
    handle = el('div', 'position:fixed;left:50%;top:0;transform:translateX(-50%);z-index:2147483646;padding:3px 16px 5px;border-radius:0 0 12px 12px;background:rgba(29,0,46,.85);border:1px solid rgba(255,90,170,.5);border-top:0;color:#fff;font:700 11px Segoe UI,sans-serif;letter-spacing:.12em;cursor:pointer;opacity:0;transition:opacity .2s;display:none', 'OPTI GODS  ▾');
    handle.onclick = (ev) => { ev.stopPropagation(); pinned = !pinned; showBar(pinned); };
    document.documentElement.appendChild(handle);
  }
  setInterval(() => {
    if (!bar) return;
    if (!handle) buildHandle();
    const fs = isFs();
    if (fs !== S._lastFs) { S._lastFs = fs; send('log', 'fullscreen overlay ' + (fs ? 'active' : 'off') + ' (' + innerWidth + 'x' + innerHeight + ')'); renderBar(); }
    handle.style.display = fs ? 'block' : 'none';
    if (fs && !barHover && !pinned && bar.style.transform.indexOf('-110%') > -1) handle.style.opacity = '0.55';
    if (!fs) { showBar(false); handle.style.opacity = '0'; pinned = false; }
  }, 500);
  const onMove = (ev) => {
    if (!bar || !isFs()) return;
    const over = ev.clientY < 56 || (barHover && ev.clientY < bar.offsetHeight + 28);
    const show = over || pinned;
    if (show !== barHover) { barHover = show; showBar(show); }
  };
  window.addEventListener('mousemove', onMove, true); window.addEventListener('pointermove', onMove, true); document.addEventListener('mousemove', onMove, true);
  document.addEventListener('keydown', (ev) => { if (ev.key === 'F10' && isFs()) { ev.preventDefault(); pinned = !pinned; showBar(pinned); } }, true);
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && isFs()) send('fs-off'); }, true);
  // Double-click the picture to enter or leave fullscreen (not on buttons, links or the Opti Gods bar).
  document.addEventListener('dblclick', (ev) => {
    try {
      if (!video || !video.isConnected || video.videoWidth === 0) return;
      const t = ev.target;
      if (t && t.closest && (t.closest('button,a,input,select,textarea,[role="button"],[role="slider"]') || (bar && bar.contains(t)))) return;
      const r = video.getBoundingClientRect();
      if (ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom) return;
      send(isFs() ? 'fs-off' : 'fs-on');
    } catch (e) {}
  }, true);

  function padStatus() {
    try {
      const pads = Array.from(navigator.getGamepads ? navigator.getGamepads() : []).filter(Boolean);
      if (!pads.length) return 'not seen' + (document.hasFocus() ? '' : ' (view not focused)');
      return pads.length + ' found' + (document.hasFocus() ? '' : ' (view not focused)');
    } catch (e) { return 'unknown'; }
  }
  // Reports the signed-in Xbox profile (picture + name) shown in Microsoft's page header, so Opti Gods can show it.
  let lastUser = '';
  function readUser() {
    try {
      const imgs = Array.from(document.querySelectorAll('header img, nav img, [role="banner"] img, button img, a img'));
      const img = imgs.find(i => i.src && /gamerpic|xboxlive|images-eds|profile|avatar|account/i.test(i.src + ' ' + (i.alt || '') + ' ' + (i.closest('[aria-label]') ? i.closest('[aria-label]').getAttribute('aria-label') : '')) && i.naturalWidth > 0 && !/logo|xbox-logo/i.test(i.src));
      if (!img) {
        const signedOut = Array.from(document.querySelectorAll('button,a,[role="button"]')).some(b => b.offsetParent !== null && /^sign in$/i.test((b.textContent || '').trim()));
        const inApp = document.querySelector('video') || /Play your console remotely|Search for games/i.test((document.body && document.body.innerText) || '');
        return (!signedOut && inApp) ? { n: '', i: '' } : null;
      }
      const lab = img.closest('[aria-label]');
      return { n: String((lab && lab.getAttribute('aria-label')) || img.alt || '').slice(0, 40), i: img.src };
    } catch (e) { return null; }
  }
  setInterval(() => { const u = readUser(), j = u ? JSON.stringify(u) : ''; if (j !== lastUser) { lastUser = j; send('user', j); } }, 3000);
  // Microsoft's page sometimes opens on "Access Denied". Press its own Try Again/Reload once; if it is
  // still denied after that (the page restarts, so the count is kept in sessionStorage), ask Opti Gods to
  // clear this view's saved cookies and reload, which fixes a stale cookie being refused.
  setInterval(() => {
    try {
      const txt = (document.body && document.body.innerText) || '';
      if (!/Access Denied/i.test(txt)) { sessionStorage.removeItem('ogDenied'); return; }
      const n = parseInt(sessionStorage.getItem('ogDenied') || '0', 10);
      if (Date.now() - (S._deniedAt || 0) < 4000) return;
      S._deniedAt = Date.now();
      sessionStorage.setItem('ogDenied', String(n + 1));
      if (n < 3) {
        const b = Array.from(document.querySelectorAll('button,a,[role="button"]')).find(x => /^(try again|reload)$/i.test((x.textContent || '').trim()));
        send('log', 'Access Denied page: pressing ' + (b ? '"' + b.textContent.trim() + '"' : 'reload') + ' (try ' + (n + 1) + ')');
        if (b) b.click(); else send('reload');
      } else if (n < 5) {
        send('log', 'Access Denied page again: clearing this view\'s saved cookies and reloading');
        send('denied');
      }
    } catch (e) { /* page not ready */ }
  }, 1500);
  // Presses Microsoft's own Sign in button, or opens the sign-in address directly.
  S.signIn = () => {
    try {
      const b = Array.from(document.querySelectorAll('button,a,[role="button"]')).find(x => x.offsetParent !== null && /^sign in$/i.test((x.textContent || '').trim()));
      if (/xbox\.com\/(?:[\w-]+\/)?auth\/msa/i.test(location.href) || document.title.indexOf('403') >= 0 || /403 Forbidden/i.test((document.body && document.body.innerText || '').slice(0, 300))) {
        send('log', 'Sign in: Microsoft refused the page sign-in address, opening the Microsoft login page directly');
        location.href = 'https://login.live.com/login.srf?wa=wsignin1.0&rpsnv=13&wreply=https%3A%2F%2Fwww.xbox.com%2Fplay%2Fconsoles%2Fremote-play'; return;
      }
      if (b) { send('log', 'Sign in: pressed the page Sign in button'); b.click(); return; }
      send('log', 'Sign in: page button not found, opening the Microsoft login page directly');
      location.href = 'https://login.live.com/login.srf?wa=wsignin1.0&rpsnv=13&wreply=https%3A%2F%2Fwww.xbox.com%2Fplay%2Fconsoles%2Fremote-play';
    } catch (e) { fail('sign in', e); }
  };
  let lastPad = '';
  setInterval(() => { const st = padStatus(); if (st !== lastPad) { lastPad = st; send('log', 'Controller ' + st); } }, 2000);
  function findVideo() { return Array.from(document.querySelectorAll('video')).find(v => v.videoWidth > 0 && !v.paused) || null; }

  // Game streams often repeat frames (a 30 fps game sent at 60). Blending between two identical frames
  // does nothing, so only frames that actually changed are used for interpolation.
  function isDuplicate() {
    try {
      if (!sampleCtx) { const c = document.createElement('canvas'); c.width = 32; c.height = 18; sampleCtx = c.getContext('2d', { willReadFrequently: true }); }
      sampleCtx.drawImage(video, 0, 0, 32, 18);
      const d = sampleCtx.getImageData(0, 0, 32, 18).data;
      let diff = 1e9;
      if (prevSample) { diff = 0; for (let i = 0; i < d.length; i += 4) diff += Math.abs(d[i] - prevSample[i]) + Math.abs(d[i + 1] - prevSample[i + 1]) + Math.abs(d[i + 2] - prevSample[i + 2]); diff /= (d.length / 4) * 3; }
      prevSample = d;
      return diff < 0.35;
    } catch (e) { return false; }
  }
  function onSource() {
    const now = performance.now();
    if (lastSrc) { const dt = now - lastSrc; srcMs = srcMs * 0.9 + dt * 0.1; frameTimes.push(dt); if (frameTimes.length > 600) frameTimes.shift(); }
    lastSrc = now; srcCount++; srcTimes.push(now);
    if (isDuplicate()) return;
    if (lastUniq) { const du = now - lastUniq; if (du < 250) uniqMs = uniqMs * 0.85 + du * 0.15; }
    lastUniq = now; uniqCount++; uniqTimes.push(now);
    cur ^= 1;
    gl.activeTexture(gl.TEXTURE0 + cur); gl.bindTexture(gl.TEXTURE_2D, tex[cur]);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, video);
    hasFrames = Math.min(2, hasFrames + 1);
  }
  function watch(v) {
    video = v;
    const loop = () => { if (video !== v) return; try { onSource(); } catch (e) { fail('frame upload', e); return; } v.requestVideoFrameCallback(loop); };
    v.requestVideoFrameCallback(loop);
  }

  function draw(now) {
    requestAnimationFrame(draw);
    try {
      if (rafLast) { rafDts.push(now - rafLast); if (rafDts.length > 120) rafDts.shift(); if (rafDts.length >= 60) { const s = rafDts.slice().sort((a, b) => a - b); refreshHz = Math.round(1000 / s[Math.floor(s.length / 2)]); } }
      rafLast = now;
      if (!video || !video.isConnected || video.videoWidth === 0) { canvas.style.display = 'none'; hud.style.display = 'none'; const v = findVideo(); if (v) { hasFrames = 0; watch(v); } return; }
      if (!S.enabled) { canvas.style.display = 'none'; video.style.opacity = '1'; return; }
      video.style.opacity = '0.001';
      if (hasFrames < 2) return;
      const dpr = (window.devicePixelRatio || 1) * S.scale;
      const w = Math.round(innerWidth * dpr), h = Math.round(innerHeight * dpr);
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; gl.viewport(0, 0, w, h); }
      canvas.style.display = 'block';
      let m = Math.max(1, S.mult | 0);
      const src = uniqFps || srcFps || 30;
      warn = '';
      // Measured rates wobble (30 can read as 31), so snap to the console's real 30/60 first;
      // otherwise 2x would switch itself off on a 60 Hz monitor.
      const srcN = Math.abs(src - 30) <= 3 ? 30 : Math.abs(src - 60) <= 4 ? 60 : src;
      if (m > 1 && srcN * m > refreshHz * 1.02) {
        const best = Math.max(1, Math.floor((refreshHz * 1.02) / srcN));
        warn = `Current frame rate ${Math.round(src * m)} fps exceeds the ${refreshHz} Hz refresh rate; lower it to ${best}x for lower latency.`;
        if (S.autoLimit) m = best;
      }
      let t = 1;
      if (m > 1) { t = Math.min(1, (now - lastUniq) / uniqMs); t = Math.min(1, Math.ceil(t * m - 1e-4) / m); }
      const prev = cur ^ 1;
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex[prev]);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, tex[cur]);
      gl.uniform1f(U.t, t); gl.uniform1f(U.sh, S.sharpen); gl.uniform1i(U.mo, S.method === 1 ? 1 : 0);
      gl.uniform2f(U.px, 1 / video.videoWidth, 1 / video.videoHeight);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      const key = uniqCount + ':' + Math.round(t * m);
      if (key !== lastKey) { lastKey = key; outTimes.push(now); }
      if (now - tick >= 250) {
        tick = now;
        srcFps = recent(srcTimes, now); uniqFps = recent(uniqTimes, now); outFps = recent(outTimes, now);
        const sorted = frameTimes.slice().sort((a, b) => b - a), worst = sorted.slice(0, Math.max(1, Math.floor(sorted.length * 0.01)));
        const low1 = worst.length ? 1000 / (worst.reduce((a, b) => a + b, 0) / worst.length) : 0;
        const shown = uniqFps;
        hud.style.cssText = hud.style.cssText.replace(/(top|left|right):[^;]*;/g, '');
        if (S.hudPos) { hud.style.left = S.hudPos.x + 'px'; hud.style.top = S.hudPos.y + 'px'; }
        else { hud.style.top = '10px'; hud.style.right = '12px'; }
        hud.style.pointerEvents = S.hudMove ? 'auto' : 'none'; hud.style.cursor = S.hudMove ? 'move' : 'default';
        hud.style.outline = S.hudMove ? '2px dashed #ffd166' : 'none';
        hud.style.display = S.hud ? 'block' : 'none';
        hud.innerHTML = '';
        hud.append(el('div', 'font-size:18px;color:#ff9a3d', 'FPS ' + shown.toFixed(1)), el('div', '', '1% LOW ' + low1.toFixed(1)),
          el('div', 'font-size:11px;opacity:.8', `Stream sends ${srcFps.toFixed(0)} · screen ${outFps.toFixed(0)} (${m}x blend) · ${refreshHz} Hz`),
          el('div', 'font-size:11px;opacity:.8', 'Controller ' + padStatus()));
        renderBar();
      }
    } catch (e) { fail('render', e); }
  }

  // Keep the session from ending on Microsoft's idle warning (button text is a guess).
  setInterval(() => {
    for (const b of document.querySelectorAll('button')) {
      if (/keep playing|still (there|playing)|^continue$/i.test((b.textContent || '').trim()) && b.offsetParent) { b.click(); break; }
    }
  }, 5000);

  const boot = () => { try { if (!setup()) return; requestAnimationFrame(draw); } catch (e) { fail('boot', e); } };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
