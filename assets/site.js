/* Site-wide behaviour, loaded on every page: theme, navigation, scroll effects,
   local time. No dependencies. */
(function () {
  'use strict';

  var root = document.documentElement;
  var mq = function (q) { return window.matchMedia ? window.matchMedia(q) : { matches: false }; };
  var reduceMotion = mq('(prefers-reduced-motion: reduce)');
  var systemLight = mq('(prefers-color-scheme: light)');
  var each = function (list, fn) { Array.prototype.forEach.call(list, fn); };
  var onChange = function (m, fn) {
    if (m.addEventListener) m.addEventListener('change', fn);
    else if (m.addListener) m.addListener(fn);
  };

  /* ── Theme ──────────────────────────────────────────────────────────── */
  var THEME_KEY = 'theme';
  var THEME_COLORS = { dark: '#0c0c0d', light: '#f4f3ef' };

  function storedTheme() {
    try {
      var t = localStorage.getItem(THEME_KEY);
      return t === 'light' || t === 'dark' ? t : null;
    } catch (e) { return null; }
  }
  function currentTheme() { return root.getAttribute('data-theme') === 'light' ? 'light' : 'dark'; }

  function syncThemeUI() {
    var t = currentTheme();
    var next = t === 'light' ? 'dark' : 'light';
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', THEME_COLORS[t]);
    each(document.querySelectorAll('[data-theme-toggle]'), function (b) {
      b.setAttribute('aria-label', 'Switch to ' + next + ' theme');
      var label = b.querySelector('[data-theme-label]');
      if (label) label.textContent = t === 'light' ? 'Light' : 'Dark';
    });
  }

  function applyTheme(t, persist) {
    root.setAttribute('data-theme', t);
    if (persist) { try { localStorage.setItem(THEME_KEY, t); } catch (e) { /* private mode */ } }
    syncThemeUI();
    var ev;
    try { ev = new CustomEvent('themechange', { detail: { theme: t } }); }
    catch (e) { ev = document.createEvent('CustomEvent'); ev.initCustomEvent('themechange', false, false, { theme: t }); }
    document.dispatchEvent(ev);
  }

  if (!root.getAttribute('data-theme')) applyTheme(storedTheme() || (systemLight.matches ? 'light' : 'dark'), false);
  syncThemeUI();

  // Follow the system setting until the visitor makes a choice of their own.
  onChange(systemLight, function () { if (!storedTheme()) applyTheme(systemLight.matches ? 'light' : 'dark', false); });

  document.addEventListener('click', function (e) {
    var btn = e.target.closest ? e.target.closest('[data-theme-toggle]') : null;
    if (!btn) return;
    var next = currentTheme() === 'light' ? 'dark' : 'light';
    if (!document.startViewTransition || reduceMotion.matches) { applyTheme(next, true); return; }

    // Reveal the new theme in a circle that grows from the button.
    var r = btn.getBoundingClientRect();
    var x = r.left + r.width / 2, y = r.top + r.height / 2;
    var end = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
    root.classList.add('theme-switching');
    var vt = document.startViewTransition(function () { applyTheme(next, true); });
    var done = function () { root.classList.remove('theme-switching'); };
    vt.finished.then(done, done);
    vt.ready.then(function () {
      root.animate(
        { clipPath: ['circle(0px at ' + x + 'px ' + y + 'px)', 'circle(' + end + 'px at ' + x + 'px ' + y + 'px)'] },
        { duration: 650, easing: 'cubic-bezier(.2, .7, .2, 1)', pseudoElement: '::view-transition-new(root)' }
      );
    }, function () {});
  });

  /* ── Navigation ─────────────────────────────────────────────────────── */
  var nav = document.querySelector('.site-nav');
  var toggle = document.querySelector('.nav-toggle');

  if (nav && toggle) {
    var setMenu = function (open) {
      nav.classList.toggle('open', open);
      root.classList.toggle('menu-open', open);
      toggle.setAttribute('aria-expanded', String(open));
      toggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    };
    toggle.addEventListener('click', function () { setMenu(!nav.classList.contains('open')); });
    // Close after choosing a link, tapping outside the menu, or pressing Escape.
    document.addEventListener('click', function (e) {
      if (!nav.classList.contains('open') || !e.target.closest) return;
      if (e.target.closest('[data-theme-toggle]')) return;
      if (e.target.closest('.nav-links a, .nav-cta, .nav-logo') || !e.target.closest('.site-nav')) setMenu(false);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && nav.classList.contains('open')) { setMenu(false); toggle.focus(); }
    });
    onChange(mq('(min-width: 961px)'), function (m) { if (m.matches) setMenu(false); });
  }

  // Solid bar once the page scrolls; a thin progress line along its bottom edge.
  var progress = document.querySelector('.nav-progress');
  var ticking = false;
  function onScroll() {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(function () {
      ticking = false;
      var y = window.pageYOffset || root.scrollTop || 0;
      if (nav) nav.classList.toggle('is-scrolled', y > 8);
      if (progress) {
        var max = root.scrollHeight - window.innerHeight;
        progress.style.transform = 'scaleX(' + (max > 0 ? Math.min(1, Math.max(0, y / max)) : 0) + ')';
      }
    });
  }
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll, { passive: true });
  onScroll();

  /* ── Scroll spy: highlight the section (or article heading) being read ── */
  // The current target is the last one whose top has passed a reading line near the top of
  // the viewport; at the very bottom of the page it is the last one. Checked on scroll, so
  // instant jumps and in-page links are handled as well as ordinary scrolling.
  function spy(container) {
    var links = [], targets = [];
    each(container.querySelectorAll('a[href^="#"]'), function (a) {
      var el = document.getElementById(decodeURIComponent(a.getAttribute('href').slice(1)));
      if (el) { links.push(a); targets.push(el); }
    });
    if (!links.length) return;
    var pending = false, last = undefined;
    var update = function () {
      pending = false;
      var line = Math.min(window.innerHeight * 0.35, 200), current = null, shown = [];
      for (var i = 0; i < targets.length; i++) {
        if (!targets[i].getClientRects().length) continue;          // inside a hidden view
        shown.push(targets[i]);
        if (targets[i].getBoundingClientRect().top <= line) current = targets[i].id;
      }
      var y = window.pageYOffset || root.scrollTop || 0;
      if (current && shown.length && y + window.innerHeight >= root.scrollHeight - 2) current = shown[shown.length - 1].id;
      if (current === last) return;
      last = current;
      links.forEach(function (a) {
        var on = a.getAttribute('href') === '#' + current;
        a.classList.toggle('is-current', on);
        if (on) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current');
      });
    };
    var schedule = function () { if (!pending) { pending = true; requestAnimationFrame(update); } };
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule, { passive: true });
    window.addEventListener('popstate', schedule);
    update();
  }
  each(document.querySelectorAll('[data-spy]'), spy);

  /* ── Reveal on scroll ───────────────────────────────────────────────── */
  var reveals = document.querySelectorAll('.reveal');
  if (reveals.length) {
    if (!('IntersectionObserver' in window) || reduceMotion.matches) {
      each(reveals, function (el) { el.classList.add('is-in'); });
    } else {
      var ro = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) {
          if (en.isIntersecting) { en.target.classList.add('is-in'); ro.unobserve(en.target); }
        });
      }, { rootMargin: '0px 0px -8% 0px', threshold: 0 });
      each(reveals, function (el) { ro.observe(el); });
    }
  }

  /* ── Pointer spotlight on cards ─────────────────────────────────────── */
  each(document.querySelectorAll('[data-spotlight]'), function (el) {
    el.addEventListener('pointermove', function (e) {
      var r = el.getBoundingClientRect();
      el.style.setProperty('--mx', (e.clientX - r.left) + 'px');
      el.style.setProperty('--my', (e.clientY - r.top) + 'px');
    }, { passive: true });
  });

  /* ── Clocks ─────────────────────────────────────────────────────────── */
  // data-clock="Asia/Jerusalem" shows that zone; data-clock="local" shows the visitor's own
  // time from their device settings (no lookup service, nothing leaves the browser).
  var part = function (parts, type) {
    for (var i = 0; i < parts.length; i++) if (parts[i].type === type) return parts[i].value;
    return '';
  };
  var clocks = [];
  each(document.querySelectorAll('[data-clock]'), function (el) {
    var zone = el.getAttribute('data-clock');
    var opts = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }, zopts = { timeZoneName: 'shortOffset' };
    if (zone && zone !== 'local') { opts.timeZone = zone; zopts.timeZone = zone; }
    var c = { el: el, local: zone === 'local', t: null, z: null, place: '' };
    try { c.t = new Intl.DateTimeFormat('en-GB', opts); } catch (e) { return; }
    try { c.z = new Intl.DateTimeFormat('en-US', zopts); } catch (e) { /* older engines */ }
    if (c.local) {
      try {
        var tz = new Intl.DateTimeFormat().resolvedOptions().timeZone || '';
        c.place = /\//.test(tz) ? tz.split('/').pop().replace(/_/g, ' ') : '';
      } catch (e) { /* unknown zone */ }
    }
    clocks.push(c);
  });
  if (clocks.length) {
    var tick = function () {
      var now = new Date();
      clocks.forEach(function (c) {
        if (!c.t.formatToParts) return;
        var tp = c.t.formatToParts(now), hh = part(tp, 'hour'), mm = part(tp, 'minute');
        var h = c.el.querySelector('[data-clock-h]'), m = c.el.querySelector('[data-clock-m]'), z = c.el.querySelector('[data-clock-zone]');
        if (h) h.textContent = hh;
        if (m) m.textContent = mm;
        if (z) {
          var off = c.z && c.z.formatToParts ? part(c.z.formatToParts(now), 'timeZoneName') : '';
          z.textContent = c.place || off;
          if (c.place && off) z.setAttribute('title', off);
        }
        var t = c.el.querySelector('time');
        if (t) t.setAttribute('datetime', hh + ':' + mm);
      });
    };
    tick();
    setInterval(tick, 10000);
  }

  /* ── Small things ───────────────────────────────────────────────────── */
  each(document.querySelectorAll('[data-year]'), function (el) { el.textContent = String(new Date().getFullYear()); });

  each(document.querySelectorAll('[data-to-top]'), function (b) {
    b.addEventListener('click', function () {
      window.scrollTo({ top: 0, behavior: reduceMotion.matches ? 'auto' : 'smooth' });
    });
  });
})();
