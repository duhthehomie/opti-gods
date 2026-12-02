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

  const send = (cmd, m) => { try { location.href = 'https://og-cmd.invalid/' + cmd + (m ? '?m=' + encodeURIComponent(m) : ''); } catch (e) {} };
  let toast;
  const fail = (where, e) => {
    const msg = where + ': ' + (e && e.message ? e.message : String(e));
    send('err', msg);
    if (toast) { toast.textContent = 'Opti Gods layer error — ' + msg; toast.style.display = 'block'; setTimeout(() => toast.style.display = 'none', 8000); }
  };
  window.addEventListener('error', (ev) => { if (String(ev.filename || '').indexOf('xbox.com') < 0) return; });

  let canvas, gl, prog, U = {}, tex = [], cur = 0, hasFrames = 0, lastSrc = 0, srcMs = 33.3;
  let video = null, hud, bar, srcCount = 0, outCount = 0, tick = performance.now();
  let refreshHz = 60, rafLast = 0; const rafDts = [];
  const frameTimes = [];
  let srcFps = 0, outFps = 0, warn = '';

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
    bar.append(btn(S.fs ? 'Exit fullscreen' : 'Fullscreen', false, () => { send(S.fs ? 'fs-off' : 'fs-on'); }));
    if (warn) bar.append(el('div', 'flex-basis:100%;text-align:center;color:#ffd166;font-weight:600', warn));
  }

  let barHover = false;
  document.addEventListener('mousemove', (ev) => {
    if (!bar) return;
    const show = S.fs && (ev.clientY < 48 || (barHover && ev.clientY < bar.offsetHeight + 24));
    barHover = show; bar.style.transform = show ? 'translate(-50%,0)' : 'translate(-50%,-110%)';
  }, true);
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && S.fs) send('fs-off'); }, true);

  function findVideo() { return Array.from(document.querySelectorAll('video')).find(v => v.videoWidth > 0 && !v.paused) || null; }

  function onSource() {
    const now = performance.now();
    if (lastSrc) { const dt = now - lastSrc; srcMs = srcMs * 0.9 + dt * 0.1; frameTimes.push(dt); if (frameTimes.length > 600) frameTimes.shift(); }
    lastSrc = now; srcCount++;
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
      const src = srcFps || 30;
      warn = '';
      if (m > 1 && src * m > refreshHz * 1.02) {
        const best = Math.max(1, Math.floor(refreshHz / src));
        warn = `Current frame rate ${Math.round(src * m)} fps exceeds the ${refreshHz} Hz refresh rate; lower it to ${best}x for lower latency.`;
        if (S.autoLimit) m = best;
      }
      let t = 1;
      if (m > 1) { t = Math.min(1, (now - lastSrc) / srcMs); t = Math.min(1, Math.ceil(t * m - 1e-4) / m); }
      const prev = cur ^ 1;
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex[prev]);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, tex[cur]);
      gl.uniform1f(U.t, t); gl.uniform1f(U.sh, S.sharpen); gl.uniform1i(U.mo, S.method === 1 ? 1 : 0);
      gl.uniform2f(U.px, 1 / video.videoWidth, 1 / video.videoHeight);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      outCount++;
      if (now - tick >= 1000) {
        srcFps = srcCount * 1000 / (now - tick); outFps = outCount * 1000 / (now - tick); srcCount = 0; outCount = 0; tick = now;
        const sorted = frameTimes.slice().sort((a, b) => b - a), worst = sorted.slice(0, Math.max(1, Math.floor(sorted.length * 0.01)));
        const low1 = worst.length ? 1000 / (worst.reduce((a, b) => a + b, 0) / worst.length) : 0;
        const shown = Math.round(src * m);
        hud.style.cssText = hud.style.cssText.replace(/(top|left|right):[^;]*;/g, '');
        hud.style.top = '10px'; if (S.fs) hud.style.right = '12px'; else hud.style.left = '10px';
        hud.style.display = S.hud ? 'block' : 'none';
        hud.innerHTML = '';
        hud.append(el('div', 'font-size:18px;color:#ff9a3d', 'FPS ' + shown.toFixed(1)), el('div', '', '1% LOW ' + low1.toFixed(1)),
          el('div', 'font-size:11px;opacity:.8', `Stream ${srcFps.toFixed(0)} · ${m}x · ${refreshHz} Hz`));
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
