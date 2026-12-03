'use strict';
(function () {
  const KEY = 'lab-note-theme';
  const PALETTE_KEY = 'lab-note-palette';
  const PALETTES = {
    'sage':        { label: '植物鼠尾草', lightColor: '#285b46', darkColor: '#161d1a' },
    'sea-glass':   { label: '海盐蓝瓷',   lightColor: '#24837b', darkColor: '#122f2c' },
    'rose-gold':   { label: '玫瑰印墨',   lightColor: '#7a4a57', darkColor: '#1c1b1a' },
    'desert-sand': { label: '暖铜沙丘',   lightColor: '#bc5215', darkColor: '#1c1b1a' },
  };
  const PALETTE_ORDER = Object.keys(PALETTES);
  const root = document.documentElement;
  const system = window.matchMedia?.('(prefers-color-scheme: dark)');
  let preference = readPreference();
  let palettePref = readPalette();
  let resumeFrame = 0;

  function readPreference() {
    try {
      const saved = localStorage.getItem(KEY);
      if (saved === 'dark' || saved === 'light') return saved;
    } catch (_) {}
    return null;
  }

  function readPalette() {
    try {
      const saved = localStorage.getItem(PALETTE_KEY);
      if (saved && Object.prototype.hasOwnProperty.call(PALETTES, saved)) return saved;
    } catch (_) {}
    return 'sage';
  }

  function pauseTransitionsBriefly() {
    root.classList.add('theme-switching');
    cancelAnimationFrame(resumeFrame);
    // Paint the new palette once before restoring normal interaction transitions.
    resumeFrame = requestAnimationFrame(() => {
      resumeFrame = requestAnimationFrame(() => {
        root.classList.remove('theme-switching');
        resumeFrame = 0;
      });
    });
  }

  function syncThemeColor() {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) return;
    const mode = root.dataset.theme === 'dark' ? 'dark' : 'light';
    const pal = PALETTES[root.dataset.palette] || PALETTES.sage;
    meta.setAttribute('content', mode === 'dark' ? pal.darkColor : pal.lightColor);
  }

  function syncButton(mode) {
    const btn = document.getElementById('theme-toggle');
    if (!btn) return;
    const isDark = mode === 'dark';
    btn.querySelector('use')?.setAttribute('href', isDark ? '#icon-sun' : '#icon-moon');
    const label = btn.querySelector('.utility-label') || btn;
    label.textContent = isDark ? '浅色' : '深色';
    btn.title = isDark ? '切换到浅色模式' : '切换到深色模式';
    btn.setAttribute('aria-label', btn.title);
    btn.removeAttribute('aria-pressed');
  }

  function syncSwatches(palette) {
    const picker = document.getElementById('theme-palette-picker');
    if (!picker) return;
    picker.querySelectorAll('.theme-swatch').forEach(btn => {
      const active = btn.dataset.palette === palette;
      btn.setAttribute('aria-checked', active ? 'true' : 'false');
    });
  }

  function applyTheme(mode, persist = false) {
    const next = mode === 'dark' ? 'dark' : 'light';
    if (root.dataset.theme && root.dataset.theme !== next) pauseTransitionsBriefly();
    root.dataset.theme = next;
    syncThemeColor();
    if (persist) {
      preference = next;
      try { localStorage.setItem(KEY, next); } catch (_) {}
    }
    syncButton(next);
    return next;
  }

  function applyPalette(palette, persist = false) {
    const next = Object.prototype.hasOwnProperty.call(PALETTES, palette) ? palette : 'sage';
    if (root.dataset.palette && root.dataset.palette !== next) pauseTransitionsBriefly();
    root.dataset.palette = next;
    syncThemeColor();
    if (persist) {
      palettePref = next;
      try { localStorage.setItem(PALETTE_KEY, next); } catch (_) {}
    }
    syncSwatches(next);
    return next;
  }

  function toggleTheme() {
    return applyTheme(root.dataset.theme === 'dark' ? 'light' : 'dark', true);
  }

  function followPreference() {
    applyTheme(preference || (system?.matches ? 'dark' : 'light'));
  }

  // This script runs in the head before the stylesheets or page content.
  root.dataset.palette = palettePref;
  followPreference();
  if (system?.addEventListener) system.addEventListener('change', followPreference);
  else system?.addListener?.(followPreference);
  window.addEventListener('storage', event => {
    if (event.key === KEY || event.key === null) {
      preference = readPreference();
      followPreference();
    }
    if (event.key === PALETTE_KEY || event.key === null) {
      palettePref = readPalette();
      applyPalette(palettePref, false);
    }
  });

  function bindControls() {
    const btn = document.getElementById('theme-toggle');
    if (btn) {
      syncButton(root.dataset.theme || 'light');
      btn.onclick = () => toggleTheme();
    }
    const picker = document.getElementById('theme-palette-picker');
    if (picker) {
      syncSwatches(root.dataset.palette || 'sage');
      picker.querySelectorAll('.theme-swatch').forEach(swatch => {
        swatch.onclick = () => applyPalette(swatch.dataset.palette, true);
        swatch.onkeydown = event => {
          const idx = PALETTE_ORDER.indexOf(swatch.dataset.palette);
          if (idx < 0) return;
          if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
            event.preventDefault();
            const next = PALETTE_ORDER[(idx + 1) % PALETTE_ORDER.length];
            applyPalette(next, true);
            picker.querySelector(`.theme-swatch[data-palette="${next}"]`)?.focus();
          } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
            event.preventDefault();
            const prev = PALETTE_ORDER[(idx - 1 + PALETTE_ORDER.length) % PALETTE_ORDER.length];
            applyPalette(prev, true);
            picker.querySelector(`.theme-swatch[data-palette="${prev}"]`)?.focus();
          }
        };
      });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bindControls);
  else bindControls();

  window.labTheme = {
    apply: applyTheme,
    toggle: toggleTheme,
    current: () => root.dataset.theme || 'light',
    applyPalette,
    palette: () => root.dataset.palette || 'sage',
    palettes: PALETTES,
  };
})();
