/* Public entry script. Start the authenticated Overview read while the workspace downloads. */
(() => {
  const route = new URLSearchParams(location.hash.slice(1));
  if (route.get('enroll')) return;
  const explicitView = route.get('view');
  if (explicitView && explicitView !== 'home') return;
  if (!explicitView) {
    try {
      const saved = JSON.parse(localStorage.getItem('coach-desk-display-v1'));
      if (saved?.start && saved.start !== 'home') return;
    } catch { /* The workspace defaults to Overview when preferences are unreadable. */ }
  }
  const pending = fetch('/workspace/api/bootstrap', {
    credentials: 'same-origin', cache: 'no-store',
    headers: {
      'X-Coach-Desk': 'full', 'X-Coach-Roster': 'last-checked',
      'X-Coach-Overview': 'unpaid', 'X-Coach-Start': 'balances-first'
    }
  });
  // A connection can fail before the main bundle is ready to handle the rejection.
  pending.catch(() => {});
  window.CoachOverviewBootstrap = pending;
})();
