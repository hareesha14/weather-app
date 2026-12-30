// Swipe down to close a sheet. The sheet follows the finger and closes past a short distance or a
// quick flick; otherwise it springs back. Starts only when the list inside is scrolled to the top,
// or when the drag starts on the sheet's handle or header.
export function swipeDown(sheet, { scroller = null, grip = null, onClose, distance = 90 }) {
  let y0 = null, t0 = 0, dy = 0, active = false;
  sheet.addEventListener('touchstart', e => {
    if (e.touches.length !== 1 || e.target.closest('input, textarea, select, button.nodrag')) { y0 = null; return; }
    const onGrip = grip && grip.contains(e.target);
    if (!onGrip && scroller && scroller.contains(e.target) && scroller.scrollTop > 0) { y0 = null; return; }
    y0 = e.touches[0].clientY; t0 = Date.now(); dy = 0; active = false;
  }, { passive: true });
  sheet.addEventListener('touchmove', e => {
    if (y0 == null) return;
    dy = e.touches[0].clientY - y0;
    if (!active && dy > 8) { active = true; sheet.style.transition = 'none'; }
    if (!active) { if (dy < -4) y0 = null; return; }
    if (e.cancelable) e.preventDefault();
    sheet.style.transform = `translateY(${Math.max(0, dy)}px)`;
  }, { passive: false });
  const end = () => {
    if (y0 == null) return; y0 = null;
    if (!active) return;
    sheet.style.transition = 'transform .22s ease';
    const fast = dy > 40 && Date.now() - t0 < 250;
    if (dy > distance || fast) { sheet.style.transform = 'translateY(110%)'; setTimeout(onClose, 200); }
    else sheet.style.transform = '';
  };
  sheet.addEventListener('touchend', end); sheet.addEventListener('touchcancel', end);
}
