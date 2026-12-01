/* Home page hero: a field of hex bytes, like a memory dump, that wakes up
   around the pointer and drifts on its own on touch screens. Drawn once and
   left still for visitors who prefer reduced motion. */
(function () {
  'use strict';

  var canvas = document.querySelector('[data-hexfield]');
  if (!canvas || !canvas.getContext) return;
  var ctx = canvas.getContext('2d');
  if (!ctx) return;
  var host = canvas.parentNode;
  var root = document.documentElement;
  var mq = function (q) { return window.matchMedia ? window.matchMedia(q) : { matches: false }; };
  var reduce = mq('(prefers-reduced-motion: reduce)');
  var finePointer = mq('(hover: hover) and (pointer: fine)');
  var now = function () { return window.performance && performance.now ? performance.now() : Date.now(); };

  var HEX = [];
  for (var h = 0; h < 256; h++) HEX.push((h < 16 ? '0' : '') + h.toString(16).toUpperCase());

  // Sequences that show up in real dumps and exploits.
  var PATTERNS = [
    [0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41], // AAAAAAAA
    [0x90, 0x90, 0x90, 0x90, 0x90, 0x90],             // NOP sled
    [0x7F, 0x45, 0x4C, 0x46],                         // ELF magic
    [0x4D, 0x5A, 0x90, 0x00],                         // MZ header
    [0xDE, 0xAD, 0xBE, 0xEF],
    [0xCA, 0xFE, 0xBA, 0xBE],
    [0xCC, 0xCC, 0xCC, 0xCC],                         // int3
    [0x31, 0xC0, 0x50, 0x68],                         // xor eax,eax; push eax; push imm32
    [0x0F, 0x05],                                     // syscall
    [0xEB, 0xFE]                                      // jmp $
  ];

  var dpr = 1, W = 0, H = 0, textTop = 0, fontPx = 12, cw = 0, ch = 0, glyphW = 0, cols = 0, rows = 0, N = 0, ox = 0, oy = 0;
  var gw = 0, gh = 0, atlasInk = null, atlasAcc = null, inkRGB = '236,235,231', accRGB = '255,90,54', light = false;
  var val = null, base = null, gain = null, heat = null, acc = null, flag = null, active = [], queue = [];
  var lens = { x: 0, y: 0, tx: 0, ty: 0, k: 0, tk: 0.55, r: 150 };
  var lastMove = -1e9, running = false, inView = true, ready = false, raf = 0, last = 0, t0 = now(), nextPattern = 0;

  function narrow() { return W < 720; }

  function readColors() {
    var cs = getComputedStyle(root);
    var a = cs.getPropertyValue('--hex-ink').trim(), b = cs.getPropertyValue('--hex-accent').trim();
    if (a) inkRGB = a.split(/\s+/).join(',');
    if (b) accRGB = b.split(/\s+/).join(',');
    light = root.getAttribute('data-theme') === 'light';
  }

  function fontSpec() { return '400 ' + (fontPx * dpr) + 'px "IBM Plex Mono", ui-monospace, Menlo, Consolas, monospace'; }

  // Every byte value pre-rendered once; cells are copied from here.
  function makeAtlas(rgb) {
    var c = document.createElement('canvas');
    c.width = gw * 16;
    c.height = gh * 16;
    var g = c.getContext('2d');
    g.font = fontSpec();
    g.textBaseline = 'middle';
    g.fillStyle = 'rgb(' + rgb + ')';
    for (var i = 0; i < 256; i++) g.fillText(HEX[i], (i & 15) * gw + 1, (i >> 4) * gh + gh / 2);
    return c;
  }

  function layout() {
    var r = host.getBoundingClientRect();
    var w = Math.round(r.width), hh = Math.round(r.height);
    if (!w || !hh) return false;
    W = w; H = hh;
    var first = host.querySelector('.hero-eyebrow');
    textTop = first ? first.getBoundingClientRect().top - r.top : H * 0.3;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    fontPx = narrow() ? 11 : 12;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.font = fontSpec();
    var pair = ctx.measureText('00').width;
    gw = Math.ceil(pair) + 2;
    gh = Math.ceil(fontPx * dpr * 1.45);
    glyphW = gw / dpr;
    cw = (pair / dpr) * 1.55;
    ch = fontPx * 1.9;
    cols = Math.max(1, Math.floor(W / cw));
    rows = Math.max(1, Math.ceil(H / ch));
    ox = (W - cols * cw) / 2 + (cw - glyphW) / 2;
    oy = (H - rows * ch) / 2 + (ch - gh / dpr) / 2;
    lens.r = narrow() ? 110 : 150;
    return true;
  }

  // Wide screens: a cloud towards the upper right that fades out behind the text, under the
  // nav and at the bottom. Phones: a band between the nav and the first line of text.
  function maskAt(x, y) {
    if (narrow()) {
      var t = (y - 58) / Math.max(48, textTop - 74);
      if (t <= 0 || t >= 1) return 0;
      return Math.pow(Math.sin(Math.PI * t), 0.8) * (0.5 + 0.5 * x / W);
    }
    var dx = (x / W - 0.8) / 0.5;
    var dy = (y / H - 0.3) / 0.72;
    var d = Math.sqrt(dx * dx + dy * dy);
    var a = d >= 1 ? 0 : 1 - d;
    a = a * a * (3 - 2 * a);
    var top = Math.max(0, Math.min(1, (y - 56) / 130));
    var bottom = Math.max(0, Math.min(1, (H - y) / (H * 0.25)));
    return a * top * bottom;
  }

  function computeBase() {
    var lo = 0.008, span = light ? 0.18 : 0.23;
    for (var i = 0; i < N; i++) {
      var c = i % cols, r = (i / cols) | 0;
      var m = maskAt(ox + c * cw + glyphW / 2, oy + r * ch + gh / dpr / 2);
      base[i] = lo + span * m;
      gain[i] = 0.16 + 0.56 * Math.sqrt(m);   // the pointer lens stays faint behind the text
    }
  }

  function seed() {
    for (var i = 0; i < N; i++) {
      var p = Math.random();
      val[i] = p < 0.14 ? 0 : p < 0.19 ? 0xFF : (Math.random() * 256) | 0;
    }
    // A few runs of padding, the way real sections look.
    for (var k = 0; k < Math.floor(N / 90); k++) {
      var s = (Math.random() * N) | 0, len = 4 + ((Math.random() * 12) | 0);
      for (var j = s; j < Math.min(N, s + len); j++) val[j] = 0;
    }
  }

  function alloc() {
    N = cols * rows;
    val = new Uint8Array(N);
    base = new Float32Array(N);
    gain = new Float32Array(N);
    heat = new Float32Array(N);
    acc = new Float32Array(N);
    flag = new Uint8Array(N);
    active = [];
    queue = [];
  }

  function draw(i) {
    var c = i % cols, r = (i / cols) | 0;
    var x = Math.round((ox + c * cw) * dpr), y = Math.round((oy + r * ch) * dpr);
    ctx.clearRect(x, y, gw, gh);
    var hv = heat[i] * gain[i] / 0.72;
    var a = base[i] + hv * (light ? 0.6 : 0.7);
    var v = val[i], sx = (v & 15) * gw, sy = (v >> 4) * gh;
    if (a > 0.004) {
      ctx.globalAlpha = a > 1 ? 1 : a;
      ctx.drawImage(atlasInk, sx, sy, gw, gh, x, y, gw, gh);
    }
    var b = acc[i];
    if (hv > 0.6) { var hb = (hv - 0.6) / 0.4; if (hb > b) b = hb; }
    if (b > 0.01) {
      ctx.globalAlpha = b > 1 ? 1 : b;
      ctx.drawImage(atlasAcc, sx, sy, gw, gh, x, y, gw, gh);
    }
  }

  function drawAll() {
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (var i = 0; i < N; i++) draw(i);
  }

  function wake(i) {
    if (!flag[i]) { flag[i] = 1; active.push(i); }
  }

  function schedulePattern(t) {
    var p = PATTERNS[(Math.random() * PATTERNS.length) | 0];
    if (cols < p.length + 2) return;
    var min = light ? 0.11 : 0.13;
    for (var tries = 0; tries < 24; tries++) {
      var r = (Math.random() * rows) | 0, c = (Math.random() * (cols - p.length)) | 0, i0 = r * cols + c;
      if (base[i0] < min || base[i0 + p.length - 1] < min * 0.7) continue;
      for (var k = 0; k < p.length; k++) queue.push({ i: i0 + k, v: p[k], t: t + k * 70 });
      return;
    }
  }

  function frame(t) {
    raf = 0;
    if (!running) return;
    var f = last ? Math.min(3, (t - last) / 16.7) : 1;
    last = t;
    var s = (t - t0) / 1000, n = narrow();

    // The lens follows the pointer; with no pointer it drifts slowly.
    if (!finePointer.matches || t - lastMove > 2500) {
      lens.tx = W * ((n ? 0.6 : 0.74) + (n ? 0.3 : 0.17) * Math.sin(s * 0.21));
      lens.ty = n ? (58 + textTop) / 2 + (textTop - 58) * 0.22 * Math.sin(s * 0.29 + 1.2)
                  : H * (0.33 + 0.2 * Math.sin(s * 0.29 + 1.2));
      lens.tk = 0.55;
    } else {
      lens.tk = 1;
    }
    var follow = 1 - Math.pow(0.84, f);
    lens.x += (lens.tx - lens.x) * follow;
    lens.y += (lens.ty - lens.y) * follow;
    lens.k += (lens.tk - lens.k) * (1 - Math.pow(0.95, f));

    var R = lens.r, R2 = R * R;
    var c0 = Math.max(0, Math.floor((lens.x - R - ox) / cw)), c1 = Math.min(cols - 1, Math.ceil((lens.x + R - ox) / cw));
    var r0 = Math.max(0, Math.floor((lens.y - R - oy) / ch)), r1 = Math.min(rows - 1, Math.ceil((lens.y + R - oy) / ch));
    for (var r = r0; r <= r1; r++) {
      var dy = oy + r * ch + gh / dpr / 2 - lens.y;
      for (var c = c0; c <= c1; c++) {
        var dx = ox + c * cw + glyphW / 2 - lens.x;
        var d2 = dx * dx + dy * dy;
        if (d2 >= R2) continue;
        var k = 1 - Math.sqrt(d2) / R;
        k = k * k * lens.k;
        var i = r * cols + c;
        if (k > heat[i]) { heat[i] = k; wake(i); }
      }
    }

    // A byte here and there gets rewritten.
    if (Math.random() < 0.5 * f) {
      var j = (Math.random() * N) | 0;
      if (base[j] > 0.08) { val[j] = (Math.random() * 256) | 0; if (heat[j] < 0.3) heat[j] = 0.3; wake(j); }
    }

    // Every couple of seconds a known sequence types itself out in the accent colour.
    if (t >= nextPattern) { schedulePattern(t); nextPattern = t + 1700 + Math.random() * 2300; }
    while (queue.length && queue[0].t <= t) {
      var q = queue.shift();
      if (q.i < N) { val[q.i] = q.v; acc[q.i] = 1; if (heat[q.i] < 0.45) heat[q.i] = 0.45; wake(q.i); }
    }

    var hk = Math.pow(0.9, f), ak = Math.pow(0.984, f), keep = 0;
    for (var m = 0; m < active.length; m++) {
      var a = active[m];
      if (heat[a] > 0.5 && !acc[a] && Math.random() < (heat[a] - 0.5) * 0.12 * f) val[a] = (Math.random() * 256) | 0;
      draw(a);
      heat[a] *= hk;
      acc[a] = acc[a] > 0.003 ? acc[a] * ak : 0;
      if (heat[a] < 0.003 && !acc[a]) { heat[a] = 0; flag[a] = 0; draw(a); }
      else active[keep++] = a;
    }
    active.length = keep;
    raf = requestAnimationFrame(frame);
  }

  function sync() {
    var go = ready && inView && !document.hidden && !reduce.matches;
    if (go && !running) { running = true; last = 0; raf = requestAnimationFrame(frame); }
    else if (!go && running) { running = false; if (raf) cancelAnimationFrame(raf); raf = 0; }
  }

  function settle() {
    // Drop all motion state and redraw the still field.
    for (var i = 0; i < active.length; i++) { heat[active[i]] = 0; acc[active[i]] = 0; flag[active[i]] = 0; }
    active = [];
    queue = [];
    drawAll();
  }

  function rebuild() {
    if (!layout()) return;
    readColors();
    atlasInk = makeAtlas(inkRGB);
    atlasAcc = makeAtlas(accRGB);
    alloc();
    seed();
    computeBase();
    lens.x = lens.tx = W * (narrow() ? 0.6 : 0.74);
    lens.y = lens.ty = narrow() ? (58 + textTop) / 2 : H * 0.33;
    drawAll();
    ready = true;
    canvas.classList.add('is-ready');
    sync();
  }

  function recolor() {
    if (!ready) return;
    readColors();
    atlasInk = makeAtlas(inkRGB);
    atlasAcc = makeAtlas(accRGB);
    computeBase();
    drawAll();
  }

  window.addEventListener('pointermove', function (e) {
    if (e.pointerType === 'touch' || !ready || (e.movementX === 0 && e.movementY === 0)) return;
    var r = canvas.getBoundingClientRect();
    var x = e.clientX - r.left, y = e.clientY - r.top;
    if (x < 0 || y < 0 || x > r.width || y > r.height) return;
    lens.tx = x;
    lens.ty = y;
    lastMove = now();
  }, { passive: true });

  if ('IntersectionObserver' in window) {
    new IntersectionObserver(function (entries) {
      inView = entries[entries.length - 1].isIntersecting;
      sync();
    }).observe(host);
  }
  document.addEventListener('visibilitychange', sync);
  document.addEventListener('themechange', recolor);
  var onReduce = function () { if (reduce.matches) { sync(); if (ready) settle(); } else sync(); };
  if (reduce.addEventListener) reduce.addEventListener('change', onReduce);
  else if (reduce.addListener) reduce.addListener(onReduce);

  // Re-lay the grid when the hero changes size (window resize, or the view becoming visible again).
  var lastSize = '', timer = 0, started = false;
  var onResize = function () {
    clearTimeout(timer);
    timer = setTimeout(function () {
      if (!started) return;
      var r = host.getBoundingClientRect();
      var key = Math.round(r.width) + 'x' + Math.round(r.height) + '@' + (window.devicePixelRatio || 1);
      if (key === lastSize || !r.width || !r.height) return;
      lastSize = key;
      rebuild();
    }, 120);
  };
  if ('ResizeObserver' in window) new ResizeObserver(onResize).observe(host);
  else window.addEventListener('resize', onResize);

  // Wait for the monospace face so the bytes are drawn in it, but never for long.
  var start = function () {
    if (started) return;
    started = true;
    var r = host.getBoundingClientRect();
    lastSize = Math.round(r.width) + 'x' + Math.round(r.height) + '@' + (window.devicePixelRatio || 1);
    rebuild();
  };
  if (document.fonts && document.fonts.load) {
    document.fonts.load('400 12px "IBM Plex Mono"').then(start, start);
    setTimeout(start, 1500);
  } else {
    start();
  }
})();
