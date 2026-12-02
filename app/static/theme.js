'use strict';
(function () {
  const KEY = 'lab-note-theme';
  const root = document.documentElement;
  const system = window.matchMedia?.('(prefers-color-scheme: dark)');
  let preference = readPreference();
  let resumeFrame = 0;

  function readPreference() {
    try {
      const saved = localStorage.getItem(KEY);
      if (saved === 'dark' || saved === 'light') return saved;
    } catch (_) {}
    return null;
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

  function applyTheme(mode, persist = false) {
    const next = mode === 'dark' ? 'dark' : 'light';
    if (root.dataset.theme && root.dataset.theme !== next) {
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
    root.dataset.theme = next;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', next === 'dark' ? '#161d1a' : '#285b46');
    if (persist) {
      preference = next;
      try { localStorage.setItem(KEY, next); } catch (_) {}
    }
    syncButton(next);
    return next;
  }

  function toggleTheme() {
    return applyTheme(root.dataset.theme === 'dark' ? 'light' : 'dark', true);
  }

  function followPreference() {
    applyTheme(preference || (system?.matches ? 'dark' : 'light'));
  }
  // This script runs in the head before the stylesheets or page content.
  followPreference();
  if (system?.addEventListener) system.addEventListener('change', followPreference);
  else system?.addListener?.(followPreference);
  window.addEventListener('storage', event => {
    if (event.key === KEY || event.key === null) {
      preference = readPreference();
      followPreference();
    }
  });

  function bindToggle() {
    const btn = document.getElementById('theme-toggle');
    if (btn) {
      syncButton(root.dataset.theme || 'light');
      btn.onclick = () => toggleTheme();
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bindToggle);
  else bindToggle();

  window.labTheme = { apply: applyTheme, toggle: toggleTheme, current: () => root.dataset.theme || 'light' };
})();
