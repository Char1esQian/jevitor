/** Protect the release/click sequence after a hold changes the post layout. */
let activeGuard = null;

export function guardRevealGesture(article, pointerId, onRelease) {
  activeGuard?.cancel();
  const view = article.ownerDocument.defaultView;
  const doc = article.ownerDocument;
  const events = ['mousedown', 'mouseup', 'pointerup', 'pointercancel', 'touchstart', 'touchend', 'touchcancel', 'click', 'auxclick', 'dblclick', 'contextmenu'];
  let released = false, disposed = false, shield = null, expiry = 0;
  const removeShield = () => { shield?.remove(); shield = null; };
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    clearTimeout(expiry);
    removeShield();
    for (const name of events) view.removeEventListener(name, intercept, true);
    view.removeEventListener('pointerdown', nextPress, true);
    view.removeEventListener('blur', cancel);
    doc.removeEventListener('visibilitychange', visibility);
    if (activeGuard === guard) activeGuard = null;
  };
  const cancel = () => { onRelease(); dispose(); };
  const nextPress = () => cancel();
  const visibility = () => { if (doc.hidden) cancel(); };
  const intercept = (event) => {
    if ('pointerId' in event && pointerId !== undefined && event.pointerId !== pointerId) return;
    // A keyboard activation is a new intent, not the pointer's release click.
    if (released && event.type === 'click' && event.detail === 0) { dispose(); return; }
    if (event.cancelable) event.preventDefault();
    event.stopImmediatePropagation();
    if (['pointerup', 'pointercancel', 'mouseup', 'touchend', 'touchcancel'].includes(event.type) && !released) {
      released = true;
      onRelease();
      // Keep the capture guard for a delayed synthetic click, but remove the
      // layer now so the next intentional pointerdown hits its real control.
      removeShield();
      expiry = setTimeout(dispose, 800);
    }
    if (event.type === 'click' || event.type === 'auxclick') dispose();
  };
  const guard = {
    cancel,
    showShield() {
      if (disposed || released || shield) return;
      shield = doc.createElement('div');
      shield.className = 'jevitor-gesture-shield';
      shield.setAttribute('aria-hidden', 'true');
      article.appendChild(shield);
    },
  };
  for (const name of events) view.addEventListener(name, intercept, { capture: true, passive: false });
  view.addEventListener('pointerdown', nextPress, true);
  view.addEventListener('blur', cancel);
  doc.addEventListener('visibilitychange', visibility);
  activeGuard = guard;
  return guard;
}
