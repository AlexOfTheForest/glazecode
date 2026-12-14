/* ==== Glazecode workbench script ====
   The title-bar gear opens Glazecode Settings (it sends the Ctrl+Alt+, shortcut that the Glazecode
   extension binds). The editor's own tools (Command Palette, Extensions, Keyboard Shortcuts, ...) are
   linked from that page. Nothing else is changed. */
(function () {
  if (typeof window === 'undefined' || window.__glazecodeGear) return;
  window.__glazecodeGear = true;
  const gearOf = (t) => {
    const a = t && t.closest && t.closest('.action-item');
    return a && a.querySelector('.codicon-settings-view-bar-icon') && a.closest('.titlebar-right, .part.activitybar') ? a : null;
  };
  const openSettings = () => {
    const ev = new KeyboardEvent('keydown', { key: ',', code: 'Comma', ctrlKey: true, altKey: true, bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'keyCode', { get: () => 188 });
    Object.defineProperty(ev, 'which', { get: () => 188 });
    document.body.dispatchEvent(ev);
  };
  for (const type of ['pointerdown', 'mousedown', 'mouseup', 'click']) {
    window.addEventListener(type, (e) => {
      if (e.button !== 0 || !gearOf(e.target)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (type === 'click') openSettings();
    }, true);
  }
  window.addEventListener('keydown', (e) => {
    if ((e.key !== 'Enter' && e.key !== ' ') || !gearOf(e.target)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    openSettings();
  }, true);
})();

/* Webviews (the chat, the preview, Glazecode Settings) are drawn in overlay layers on top of the workbench,
   so the rounded card shape of the part they sit in does not trim them. Give each overlay the same shape:
   the visible card rectangle (part minus its clip-path inset), with rounded corners where they meet. */
(function () {
  if (typeof window === 'undefined' || window.__glazecodeOverlayClip) return;
  window.__glazecodeOverlayClip = true;
  const PARTS = '.part.sidebar, .part.editor, .part.panel, .part.auxiliarybar';
  const insetOf = (el) => {
    const m = /inset\(([^)]*?)(?:\s+round\s+([\d.]+)px)?\)/.exec(getComputedStyle(el).clipPath || '');
    if (!m) return null;
    const v = m[1].trim().split(/\s+/).map(parseFloat);
    const [t, r = t, b = t, l = r] = v;
    return { t, r, b, l, round: parseFloat(m[2]) || 0 };
  };
  function fit() {
    const parts = [...document.querySelectorAll(PARTS)].filter((p) => p.offsetWidth);
    for (const o of document.querySelectorAll('.webview-overlay-content')) {
      const r = o.getBoundingClientRect();
      if (!r.width) continue;
      const cx = r.x + r.width / 2;
      const cy = r.y + r.height / 2;
      const part = parts.find((p) => { const q = p.getBoundingClientRect(); return cx >= q.left && cx <= q.right && cy >= q.top && cy <= q.bottom; });
      const ins = part && insetOf(part);
      let clip = '';
      if (ins) {
        const q = part.getBoundingClientRect();
        const card = { top: q.top + ins.t + 1, right: q.right - ins.r - 1, bottom: q.bottom - ins.b - 1, left: q.left + ins.l + 1 }; // 1px inside, so the card's hairline border stays visible
        const t = Math.max(0, card.top - r.top);
        const ri = Math.max(0, r.right - card.right);
        const b = Math.max(0, r.bottom - card.bottom);
        const l = Math.max(0, card.left - r.left);
        const rad = Math.max(0, ins.round - 1);
        const near = (a, c) => Math.abs(a - c) < rad;
        const tl = near(r.top + t, card.top) && near(r.left + l, card.left) ? rad : 0;
        const tr = near(r.top + t, card.top) && near(r.right - ri, card.right) ? rad : 0;
        const br = near(r.bottom - b, card.bottom) && near(r.right - ri, card.right) ? rad : 0;
        const bl = near(r.bottom - b, card.bottom) && near(r.left + l, card.left) ? rad : 0;
        clip = `inset(${t}px ${ri}px ${b}px ${l}px round ${tl}px ${tr}px ${br}px ${bl}px)`;
      }
      if (o.style.clipPath !== clip) o.style.clipPath = clip;
    }
  }
  let queued = false;
  const queue = () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; fit(); }); } };
  const start = () => {
    // Cheap triggers only: overlays added or removed, parts resized or moved, the window resized.
    const ro = new ResizeObserver(queue);
    const watch = () => document.querySelectorAll(PARTS).forEach((p) => { if (!p.__gcWatched) { p.__gcWatched = true; ro.observe(p); } });
    new MutationObserver(() => { watch(); queue(); }).observe(document.body, { subtree: true, childList: true });
    window.addEventListener('resize', queue);
    setInterval(() => { watch(); fit(); }, 700); // layout changes that move overlays without resizing a part
    watch();
    fit();
  };
  if (document.body) start(); else window.addEventListener('DOMContentLoaded', start);
})();
