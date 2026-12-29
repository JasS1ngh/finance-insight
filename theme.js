// Runs before the first paint, so a dark-mode user never sees a white flash.
(function () {
  var saved = null;
  try { saved = localStorage.getItem('finance-insight-theme'); } catch (e) { /* private mode */ }
  var root = document.documentElement;
  var dark = window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches;
  root.dataset.theme = saved || root.dataset.theme || (dark ? 'dark' : 'light');
})();
