// Lets people keep Finance Insight as an app: its own window and icon, and it opens offline.
// Only the web version loads this file.
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

const btn = document.querySelector('#installBtn'), how = document.querySelector('#installHow');
const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
let ask = null;

const steps = () => {
  const ua = navigator.userAgent, touch = navigator.maxTouchPoints > 1;
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touch)) return 'Tap the Share button, then "Add to Home Screen".';
  if (/Android/.test(ua)) return 'Open the browser menu, then tap "Install app" or "Add to Home screen".';
  if (/Edg\//.test(ua)) return 'Open the Edge menu, then Apps, then "Install this site as an app".';
  if (/Chrome\//.test(ua)) return 'Click the install icon at the right end of the address bar. Or open the Chrome menu, then "Cast, save and share", then "Install page as app".';
  if (/Safari\//.test(ua) && /Macintosh/.test(ua)) return 'In the menu bar at the top of the screen, click File, then "Add to Dock".';
  return 'This browser cannot install apps. Open this page in Chrome, Edge or Safari and try again.';
};

addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); ask = e; });
addEventListener('appinstalled', () => { btn.hidden = true; how.hidden = false; how.textContent = 'Installed. Look for Finance Insight with your other apps.'; });

if (installed) {
  // An installed app holds statements, so ask the browser never to clear them to save space.
  navigator.storage?.persist?.().catch(() => {});
} else {
  btn.hidden = false;
  btn.onclick = async () => {
    if (ask) { const e = ask; ask = null; e.prompt(); await e.userChoice; return; }
    how.textContent = steps(); how.hidden = false;
  };
}
