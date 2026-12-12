(() => {
  'use strict';

  function safeLocation(win) {
    try {
      return {
        href: win.location.href,
        pathname: win.location.pathname,
        search: win.location.search,
        hash: win.location.hash
      };
    } catch (_err) {
      return null;
    }
  }

  function collectFrameContexts() {
    const contexts = [];
    const seen = new Set();

    function pushLocation(loc, isTop) {
      if (!loc || !loc.href || seen.has(loc.href)) return;
      seen.add(loc.href);
      contexts.push({
        href: loc.href,
        pathname: loc.pathname,
        search: loc.search,
        hash: loc.hash,
        isTop: Boolean(isTop)
      });
    }

    pushLocation(safeLocation(window), window.top === window);

    // Inspect same-origin frames (no DOM injection, read-only).
    try {
      const frames = window.frames;
      for (let i = 0; i < frames.length; i += 1) {
        try {
          pushLocation(safeLocation(frames[i]), false);
        } catch (_err) {
          // Cross-origin frame; ignore.
        }
      }
    } catch (_err) {
      // Ignore frame access errors.
    }

    // Also inspect iframe elements' src as a fallback (covers cross-origin URLs).
    try {
      const iframes = document.querySelectorAll('iframe[src]');
      iframes.forEach((frame) => {
        const src = frame.getAttribute('src');
        if (!src) return;
        try {
          const url = new URL(src, window.location.href);
          pushLocation({
            href: url.href,
            pathname: url.pathname,
            search: url.search,
            hash: url.hash
          }, false);
        } catch (_err) {
          // Ignore malformed URL.
        }
      });
    } catch (_err) {
      // Ignore.
    }

    return contexts;
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === 'SN_GET_CONTEXTS') {
      sendResponse({ ok: true, contexts: collectFrameContexts() });
      return false;
    }
    return false;
  });
})();
