// Small helpers shared by every view.
import { escapeHtml } from './format.js';

export const $ = (s, c = document) => c.querySelector(s);
export const $$ = (s, c = document) => [...c.querySelectorAll(s)];
export const newId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
export const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

export const showToast = (message, type = 'info') => {
  if ($$('.toast-message').some((m) => m.textContent === message)) return; // already on screen
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `<span class="toast-message">${escapeHtml(message)}</span><button class="toast-close" aria-label="Dismiss">&times;</button>`;
  el.querySelector('.toast-close').onclick = () => el.remove();
  $('#toastContainer').appendChild(el);
  setTimeout(() => el.remove(), 5200);
};

// Dialogs stack: changing a category opens on top of the sheet, and closing it
// leaves the sheet where it was. Everything below the top one is inert, so Tab
// stays inside, and focus goes back to whatever opened it.
const stack = [];
export const topModal = () => stack[stack.length - 1]?.id || null;
export const openModal = (id, focus) => {
  const el = $(id);
  if (!stack.some((m) => m.id === id)) {
    const below = stack[stack.length - 1];
    if (below) $(below.id).inert = true;
    stack.push({ id, from: document.activeElement });
    el.style.zIndex = 100 + stack.length;
  }
  el.classList.add('open');
  $(`${id} .modal`).scrollTop = 0;
  $('#app').inert = true;
  // The page stops scrolling and its scrollbar goes, without the page behind jumping sideways.
  if (!document.body.classList.contains('dialog')) { document.body.style.paddingRight = `${innerWidth - document.documentElement.clientWidth}px`; document.body.classList.add('dialog'); }
  if (focus) setTimeout(() => { $(focus)?.focus({ preventScroll: true }); }, 50);
};
export const closeModal = (id) => {
  $(id).classList.remove('open');
  const at = stack.findIndex((m) => m.id === id);
  if (at < 0) return;
  const [gone] = stack.splice(at, 1), top = stack[stack.length - 1];
  if (top) $(top.id).inert = false; else { $('#app').inert = false; document.body.classList.remove('dialog'); document.body.style.paddingRight = ''; }
  if (gone.from?.isConnected) gone.from.focus({ preventScroll: true });
};
