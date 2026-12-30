// Back gesture and back button. Android's edge swipe (and the browser's back) first closes whatever
// is open on top (the chat, a session summary), then folds down an opened panel, then goes back to the
// previous screen. Only on the first screen with nothing open does it leave the app.
const stack = [];   // close functions of open sheets, newest last
const panels = {};  // screen name -> slider

export function pushBack(close) { stack.push(close); return () => { const i = stack.lastIndexOf(close); if (i >= 0) stack.splice(i, 1); }; }
export function registerPanel(screen, slider) { panels[screen] = slider; }

// Closes the top sheet or folds the current panel. Returns true when it did something.
export function closeTop(screen) {
  if (stack.length) { const fn = stack.pop(); try { fn(); } catch (e) { console.error(e); } return true; }
  const p = panels[screen]; if (p?.expanded) { p.set(false); return true; }
  return false;
}
