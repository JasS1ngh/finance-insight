// The two charts. Plain SVG coloured by CSS variables, so switching theme
// needs no redraw, and nothing ever flashes empty.

import { cents, dollars, short, monthShort, monthName, escapeHtml } from './format.js';

const r1 = (n) => Math.round(n * 10) / 10;

/** A bar standing on the zero line: square where it stands, rounded at its end. */
function bar(x, w, zero, tip) {
  const h = Math.abs(tip - zero);
  if (h < 0.5) return '';
  const r = Math.min(4, w / 2, h);
  const d = tip < zero ? 1 : -1; // direction back towards the axis
  return `M${r1(x)} ${r1(zero)}V${r1(tip + d * r)}Q${r1(x)} ${r1(tip)} ${r1(x + r)} ${r1(tip)}`
    + `H${r1(x + w - r)}Q${r1(x + w)} ${r1(tip)} ${r1(x + w)} ${r1(tip + d * r)}V${r1(zero)}Z`;
}

/** Round steps: 1, 2, 2.5 or 5 times a power of ten. */
function niceStep(span, target) {
  const raw = span / target, p = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw);
}

/**
 * Month by month: money in stands above the line, money out hangs below it, and
 * the violet line is what was left. Drawn once; choosing a month only slides the
 * highlight, so the chart never redraws under the pointer.
 *
 * @param {HTMLElement} host
 * @param {Array} months  [{ym, status, in, out, net, count}]
 * @param {{onPick:Function, tip:HTMLElement}} opts
 */
export function drawStrip(host, months, { onPick, tip }) {
  const W = Math.max(280, host.clientWidth), H = W < 520 ? 210 : 248;
  const pad = { l: 40, r: 4, t: 22, b: 40 };
  const plotW = W - pad.l - pad.r, plotH = H - pad.t - pad.b;
  const slot = plotW / months.length;
  const w = Math.max(5, Math.min(22, slot * 0.46));

  const top = Math.max(1, ...months.map((m) => m.in)), low = Math.max(1, ...months.map((m) => m.out));
  const step = niceStep(top + low, 4);
  const hi = Math.max(step, Math.ceil(top / step) * step), lo = Math.max(step, Math.ceil(low / step) * step);
  const y = (v) => pad.t + ((hi - v) / (hi + lo)) * plotH;
  const x = (i) => pad.l + slot * (i + 0.5);
  const zero = y(0);

  const grid = [];
  for (let v = -lo; v <= hi + 1; v += step) {
    grid.push(`<line x1="${pad.l}" x2="${W - pad.r}" y1="${r1(y(v))}" y2="${r1(y(v))}" class="${Math.abs(v) < 1 ? 'zero' : 'grid'}"/>`
      + `<text x="${pad.l - 8}" y="${r1(y(v) + 3.5)}" class="tick" text-anchor="end">${short(Math.abs(v) < 1 ? 0 : v)}</text>`);
  }

  // Runs of months that a whole kind of statement is missing from.
  const gaps = [];
  months.forEach((m, i) => {
    if (m.status === 'full') return;
    const last = gaps[gaps.length - 1];
    if (last && last.status === m.status && last.to === i - 1) last.to = i; else gaps.push({ status: m.status, from: i, to: i });
  });
  const GAP = { 'no-cards': 'no card statements', 'no-bank': 'no bank statement yet', part: 'part month', none: 'no statements' };
  const shade = gaps.map((g) => {
    const x0 = pad.l + slot * g.from + 1, gw = slot * (g.to - g.from + 1) - 2;
    const label = GAP[g.status] || '';
    return `<rect x="${r1(x0)}" y="${pad.t}" width="${r1(gw)}" height="${r1(plotH)}" class="gap" rx="6"/>`
      + (gw > label.length * 5.6 ? `<text x="${r1(x0 + gw / 2)}" y="${pad.t + 15}" class="gap-label" text-anchor="middle">${label}</text>` : '');
  }).join('');

  const every = slot > 14 ? 1 : 3;                       // initials on a phone, short names elsewhere
  const lastYear = {};
  const labels = months.map((m, i) => {
    const yr = m.ym.slice(0, 4), first = !lastYear[yr]; lastYear[yr] = true;
    const name = (months.length - 1 - i) % every === 0
      ? `<text x="${r1(x(i))}" y="${H - pad.b + 17}" class="month" data-ym="${m.ym}" text-anchor="middle">${slot > 30 ? monthShort(m.ym) : monthShort(m.ym)[0]}</text>` : '';
    return name + (first ? `<text x="${r1(pad.l + slot * i + 4)}" y="${H - 6}" class="year">${yr}</text>` : '');
  }).join('');

  // A net figure for a month with half its accounts missing would be fiction.
  const lines = []; let run = [];
  months.forEach((m, i) => { if (m.status === 'full') run.push([x(i), y(m.net)]); else if (run.length) { lines.push(run); run = []; } });
  if (run.length) lines.push(run);
  const net = lines.map((pts) => (pts.length > 1 ? `<path class="net-line" d="M${pts.map((p) => p.map(r1).join(' ')).join('L')}"/>` : '')
    + pts.map((p) => `<circle class="net-dot" cx="${r1(p[0])}" cy="${r1(p[1])}" r="${slot < 26 ? 2.5 : 3.5}"/>`).join('')).join('');

  host.innerHTML = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="group" aria-label="Money in, money out and what was left, month by month">
    <defs><pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" class="hatch"/></pattern></defs>
    <rect class="band" x="0" y="${pad.t - 12}" width="${r1(slot)}" height="${H - pad.t - 6}" rx="10"/>
    <rect class="band-hover" x="0" y="${pad.t - 12}" width="${r1(slot)}" height="${H - pad.t - 6}" rx="10"/>
    ${shade}
    ${grid.join('')}
    ${months.map((m, i) => `<path class="bar-in" d="${bar(x(i) - w / 2, w, zero - 1, y(m.in))}"/><path class="bar-out" d="${bar(x(i) - w / 2, w, zero + 1, y(-m.out))}"/>`).join('')}
    ${net}${labels}
    ${months.map((m, i) => `<rect class="hit" data-ym="${m.ym}" x="${r1(pad.l + slot * i)}" y="0" width="${r1(slot)}" height="${H}" tabindex="0" role="button"
      aria-label="${escapeHtml(`${monthName(m.ym)}: ${dollars(m.in)} in, ${dollars(m.out)} out${m.status === 'full' ? `, ${dollars(m.net)} net` : `, ${GAP[m.status] || ''}`}`)}"/>`).join('')}
  </svg>`;

  const band = host.querySelector('.band'), over = host.querySelector('.band-hover');
  const place = (el, from, to) => { el.style.transform = `translateX(${r1(pad.l + slot * from)}px)`; el.setAttribute('width', r1(slot * (to - from + 1))); };

  const show = (i) => {
    const m = months[i];
    place(over, i, i); over.classList.add('on');
    tip.innerHTML = `<b>${monthName(m.ym)}</b>
      <span><i class="key in"></i>In<em>${cents(m.in)}</em></span>
      <span><i class="key out"></i>Out<em>${cents(m.out)}</em></span>
      ${m.status === 'full' ? `<span><i class="key net"></i>Net<em>${cents(m.net)}</em></span>` : `<small>${GAP[m.status] || ''}</small>`}`;
    tip.classList.add('on');
    const wrap = host.getBoundingClientRect(), half = tip.offsetWidth / 2;
    const cx = Math.max(half, Math.min(wrap.width - half, x(i)));
    tip.style.transform = `translate(${r1(cx - half)}px, ${-tip.offsetHeight + 6}px)`;
  };
  const hide = () => { over.classList.remove('on'); tip.classList.remove('on'); };
  host.querySelectorAll('.hit').forEach((el, i) => {
    el.addEventListener('pointerenter', () => show(i));
    el.addEventListener('focus', () => { if (el.matches(':focus-visible')) show(i); });
    el.addEventListener('blur', hide);
    el.addEventListener('click', () => onPick(el.dataset.ym));
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(el.dataset.ym); }
      const to = { ArrowLeft: i - 1, ArrowRight: i + 1 }[e.key];
      if (to != null && months[to]) { e.preventDefault(); host.querySelectorAll('.hit')[to].focus(); }
    });
  });
  host.onpointerleave = hide;

  return {
    /** Slide the highlight. `still` skips the slide on first paint. */
    select(yms, still) {
      const at = yms.map((ym) => months.findIndex((m) => m.ym === ym)).filter((i) => i >= 0);
      if (!at.length) { band.style.opacity = 0; return; }
      if (still) band.style.transition = 'none';
      band.style.opacity = 1;
      place(band, Math.min(...at), Math.max(...at));
      if (still) { void band.getBoundingClientRect(); band.style.transition = ''; }
      host.querySelectorAll('.month').forEach((t) => t.classList.toggle('on', yms.includes(t.dataset.ym)));
      host.querySelectorAll('.hit').forEach((t) => t.setAttribute('aria-pressed', yms.includes(t.dataset.ym)));
    },
  };
}

/**
 * A ring of the period's spending groups. The total lives in the middle and
 * swaps to a slice while you point at it, so there is no floating tooltip.
 * @param {Array} slices [{key,label,value,share}] largest groups first is NOT
 *   required: order is fixed so neighbouring colours stay easy to tell apart.
 */
export function drawRing(host, slices, { onHover, label = 'Money out', total }) {
  const S = 208, R = 84, T = 24, C = 2 * Math.PI * R;
  const sum = slices.reduce((s, x) => s + x.value, 0);
  const gap = slices.length > 1 ? 2.5 : 0;
  let at = 0;
  const arcs = slices.map((s) => {
    const len = (s.value / sum) * C, draw = Math.max(1, len - gap);
    const out = `<circle class="arc" data-key="${s.key}" cx="${S / 2}" cy="${S / 2}" r="${R}" stroke-width="${T}"
      style="stroke:var(--${s.key})" stroke-dasharray="${r1(draw)} ${r1(C - draw)}" stroke-dashoffset="${r1(-at - gap / 2)}"/>`;
    at += len;
    return out;
  }).join('');
  host.innerHTML = `<svg viewBox="0 0 ${S} ${S}" role="img" aria-label="${escapeHtml(`${label} ${cents(total)}: ${slices.map((s) => `${s.label} ${s.share}%`).join(', ')}`)}">
      <g transform="rotate(-90 ${S / 2} ${S / 2})">${sum > 0 ? arcs : `<circle class="arc none" cx="${S / 2}" cy="${S / 2}" r="${R}" stroke-width="${T}"/>`}</g></svg>
    <div class="ring-mid"><span></span><b></b><small></small></div>`;
  const [t, b, s] = host.querySelector('.ring-mid').children;
  const focus = (key) => {
    const one = slices.find((x) => x.key === key);
    host.classList.toggle('picking', !!one);
    host.querySelectorAll('.arc').forEach((a) => a.classList.toggle('on', a.dataset.key === key));
    t.textContent = one ? one.label : label;
    b.textContent = dollars(one ? one.value : total);
    s.textContent = one ? `${one.share}% of the total` : '';
  };
  host.querySelectorAll('.arc[data-key]').forEach((a) => {
    a.addEventListener('pointerenter', () => { focus(a.dataset.key); onHover?.(a.dataset.key); });
    a.addEventListener('pointerleave', () => { focus(null); onHover?.(null); });
    a.addEventListener('click', () => onHover?.(a.dataset.key, true));
  });
  focus(null);
  return { focus };
}
