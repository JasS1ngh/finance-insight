// Numbers and dates, written one way everywhere.

const whole = new Intl.NumberFormat('en-CA', { maximumFractionDigits: 0 });
const exact = new Intl.NumberFormat('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const MINUS = '\u2212';

/** $1,235 */
export const dollars = (n) => { const v = Math.round(Number(n) || 0); return `${v < 0 ? MINUS : ''}$${whole.format(Math.abs(v))}`; };
/** $1,234.56 */
export const cents = (n) => { const v = clean(n); return `${v < 0 ? MINUS : ''}$${exact.format(Math.abs(v))}`; };
/** +$1,234.56 / −$1,234.56 */
export const signed = (n) => { const v = clean(n); return `${v < 0 ? MINUS : '+'}$${exact.format(Math.abs(v))}`; };
/** $22k, for axes */
export const short = (n) => `${n < 0 ? MINUS : ''}${Math.abs(n) >= 1000 ? `$${+(Math.abs(n) / 1000).toFixed(1)}k` : `$${Math.round(Math.abs(n))}`}`;

/** Same as cents(), with the cents set small so the dollars read first. */
export const figure = (n, { sign = false } = {}) => {
  const text = sign ? signed(n) : cents(n);
  return `${text.slice(0, -3)}<span class="cents">${text.slice(-3)}</span>`;
};

/** Half-cent noise from adding floats must never print as −$0.00. */
function clean(n) { const v = Math.round((Number(n) || 0) * 100) / 100; return v === 0 ? 0 : v; }

/** Whole percentages, each rounded on its own. They may add to 99 or 101; each one is right. */
export function shares(values) {
  const total = values.reduce((a, b) => a + b, 0);
  return values.map((v) => (total > 0 ? Math.round((v / total) * 100) : 0));
}

const local = (iso) => new Date(`${iso}T00:00:00`);
export const day = (iso) => local(iso).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' });
export const dayShort = (iso) => local(iso).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' }).replace(' ', '\u00a0'); // never split over two lines
export const weekday = (iso) => local(iso).toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric' });
export const monthName = (ym, year = true) =>
  local(`${ym}-01`).toLocaleDateString('en-CA', year ? { month: 'long', year: 'numeric' } : { month: 'long' });
export const monthShort = (ym) => local(`${ym}-01`).toLocaleDateString('en-CA', { month: 'short' }).replace('.', '');

export const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const plural = (n, one, many = `${one}s`) => `${whole.format(n)} ${n === 1 ? one : many}`;
