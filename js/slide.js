// Bottom panel that slides up over the map to show the notes below it, and back down.
// Used by Today, Analyse and Explore. Drag or tap the coloured head; swipe down at the top of
// the notes to close. Buttons, fields and links inside the head keep working as usual.
const SKIP = 'button, input, select, textarea, a, label, .nodrag';

export function makeSlider(panel, head, sheet, { onChange } = {}) {
  let expanded = false;
  const collapsedOffset = () => Math.max(0, panel.offsetHeight - head.offsetHeight);
  const set = exp => {
    expanded = exp;
    panel.style.transform = exp ? 'translateY(0)' : `translateY(${collapsedOffset()}px)`;
    panel.classList.toggle('open', exp);
    onChange?.(exp);
  };
  let y0 = null, base = 0, moved = false, pid = null;
  head.addEventListener('pointerdown', e => {
    if (e.target.closest(SKIP)) return;
    y0 = e.clientY; base = expanded ? 0 : collapsedOffset(); moved = false; pid = e.pointerId;
    panel.classList.add('dragging');
  });
  head.addEventListener('pointermove', e => {
    if (y0 == null || e.pointerId !== pid) return;
    const dy = e.clientY - y0;
    if (!moved && Math.abs(dy) > 6) { moved = true; try { head.setPointerCapture(pid); } catch {} }
    if (!moved) return;
    panel.style.transform = `translateY(${Math.max(0, Math.min(collapsedOffset(), base + dy))}px)`;
  });
  const end = e => {
    if (y0 == null) return;
    panel.classList.remove('dragging');
    const dy = e.clientY - y0; y0 = null;
    if (!moved) set(!expanded);
    else set(dy < 0 ? (Math.abs(dy) > 40 ? true : expanded) : (dy > 40 ? false : expanded));
  };
  head.addEventListener('pointerup', end);
  head.addEventListener('pointercancel', end);
  // Swipe down on the notes while they are scrolled to the top: close the panel.
  let sy = null;
  sheet.addEventListener('touchstart', e => { sy = expanded && sheet.scrollTop <= 0 ? e.touches[0].clientY : null; }, { passive: true });
  sheet.addEventListener('touchmove', e => { if (sy != null && e.touches[0].clientY - sy > 70) { set(false); sy = null; } }, { passive: true });
  // Mouse wheel on a computer: scroll up over the head opens it, down closes it.
  head.addEventListener('wheel', e => { if (Math.abs(e.deltaY) > 20) set(e.deltaY > 0 ? true : false); }, { passive: true });
  window.addEventListener('resize', () => set(expanded));
  // Keep the closed position right when the head's content changes height.
  if ('ResizeObserver' in window) new ResizeObserver(() => { if (!expanded && !panel.classList.contains('dragging')) panel.style.transform = `translateY(${collapsedOffset()}px)`; }).observe(head);
  return { set, get expanded() { return expanded; }, refresh: () => set(expanded) };
}
