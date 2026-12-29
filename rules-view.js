// Money rules. The page only names them, so nobody is graded before they ask to
// be. "Calculate mine" opens the numbers: what the statements say, anything you
// type over them, and a verdict that moves as you type.
import { $, $$, newId, debounce, openModal, closeModal } from './dom.js';
import { dollars as formatCompact, escapeHtml } from './format.js';
import { evaluateRules, overallVerdict, VERDICT_WEIGHT } from './rules.js';
import { storage } from './storage.js';

export const WORD = { good: 'Good', warn: 'Close', bad: 'Failing', unknown: 'For reference' };
const word = (r) => r.word || (r.verdict === 'unknown' && r.needs ? 'Needs a number' : WORD[r.verdict]);
export const ICON = {
  good: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 8.4 6.8 11 12 5.4"/></svg>',
  warn: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 4v4.8M8 11.6v.1"/></svg>',
  bad: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m5 5 6 6M11 5l-6 6"/></svg>',
  unknown: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 8h6"/></svg>',
};
/** The rules in one line each, before anyone's numbers are involved. */
export const BOOK = [
  ['50/30/20', 'Half on needs, 30% on lifestyle, keep 20%.'],
  ['Pay yourself first', 'Move 10 to 20% to savings the day you get paid.'],
  ['Emergency fund', 'Three to six months of essentials, in cash.'],
  ['28% on housing', 'Rent or mortgage stays under 28% of income.'],
  ['36% with debt', 'Housing plus every debt payment, under 36%.'],
  ['30% of your limit', 'Owe less than 30% of what your cards allow.'],
  ['10% on getting around', 'Car, fuel, rides and transit, under 10%.'],
  ['Debt before investing', 'Clear any debt that costs more than you earn.'],
  ['Rule of 72', '72 divided by your return is the years to double.'],
  ['4% rule', 'Invest 25 years of essentials and work is optional.'],
];
let state, ruleInput;
const opened = new Set();

/** Whole sentences only, as many as fit in two lines. Opening the rule shows the rest. */
const lead = (text) => {
  const parts = text.match(/[^.]+(?:\.\d[^.]*)*\.+["']?\s*/g) || [text];
  let out = parts[0];
  for (const p of parts.slice(1)) { if ((out + p).length > 142) break; out += p; }
  return out.trim();
};
const minus = (s) => String(s).replace(/(^|[ \u00b7])-(?=[\d$])/g, '$1\u2212');

// ---- small charts -----------------------------------------------------------
const vizColor = { good: 'var(--good)', warn: 'var(--warn)', bad: 'var(--bad)', unknown: 'var(--faint)' };

/** Small inline infographics — one per rule shape. */
const renderViz = (viz, verdict) => {
  if (!viz) return '';
  const fmt = (n) => formatCompact(n);

  if (viz.type === 'stack') {
    // When more goes out than comes in, the bar is as long as the spending and a line marks the income.
    const spent = viz.parts.reduce((s, p) => s + p.value, 0), total = Math.max(viz.total || 0, spent), over = viz.total > 0 && spent > viz.total * 1.01;
    const shown = viz.parts.filter((p) => p.value > 0);
    return `${over ? `<div class="viz-income"><span style="left:${((viz.total / total) * 100).toFixed(1)}%">all that came in, ${fmt(viz.total)}</span></div>` : ''}
      <div class="viz-stack-wrap"><div class="viz-stack">
        ${shown.map((p) => {
          const w = total > 0 ? (p.value / total) * 100 : 0;
          return `<div class="viz-stack-seg" style="width:${w}%; background:${p.color}"
                    title="${escapeHtml(p.label)} ${fmt(p.value)}">${w > 9 ? Math.round((p.value / (viz.total || total)) * 100) + '%' : ''}</div>`;
        }).join('')}
      </div>${over ? `<i class="viz-line" style="left:${((viz.total / total) * 100).toFixed(1)}%"></i>` : ''}</div>
      <div class="viz-legend">
        ${viz.parts.map((p) => `
          <span class="viz-legend-item"><span class="viz-dot" style="background:${p.color}"></span>
            ${escapeHtml(p.label)} <span class="viz-legend-val">${fmt(p.shown != null ? Math.abs(p.shown) : p.value)}</span>
            ${p.target ? `<span class="viz-target">target ${p.target}%</span>` : ''}</span>`).join('')}
      </div>`;
  }

  if (viz.type === 'ratio') {
    const max = viz.max || 100;
    const w = Math.min(100, (viz.value / max) * 100);
    const capPos = Math.min(100, (viz.cap / max) * 100);
    return `
      <div class="viz-track">
        <div class="viz-fill" style="width:${w}%; background:${vizColor[verdict] || 'var(--accent)'}"></div>
        <div class="viz-cap" style="left:${capPos}%" title="cap ${viz.cap}%"></div>
      </div>
      <div class="viz-scale"><span>0%</span><span>cap ${viz.cap}%</span><span>${max}%</span></div>`;
  }

  if (viz.type === 'gauge') {
    const max = viz.max || 100;
    const w = Math.min(100, (viz.value / max) * 100);
    return `
      <div class="viz-track" style="height:15px">
        <div class="viz-fill" style="width:${w}%; background:${vizColor[verdict] || 'var(--accent)'}"></div>
        ${(viz.bands || []).map(([from]) => from > 0
          ? `<div class="viz-cap" style="left:${(from / max) * 100}%"></div>` : '').join('')}
      </div>
      <div class="viz-scale"><span>0${viz.unit || ''}</span><span>10${viz.unit || ''}</span><span>20${viz.unit || ''}</span><span>${max}${viz.unit || ''}</span></div>`;
  }

  if (viz.type === 'progress') {
    const max = viz.max || viz.value;
    const w = max > 0 ? Math.min(100, (viz.value / max) * 100) : 0;
    return `
      <div class="viz-track" style="height:15px">
        <div class="viz-fill" style="width:${w}%; background:${vizColor[verdict] || 'var(--accent)'}"></div>
        ${(viz.milestones || []).map(([v]) => max > 0
          ? `<div class="viz-milestone" style="left:${Math.min(100, (v / max) * 100)}%"></div>` : '').join('')}
      </div>
      <div class="viz-scale">
        <span>${fmt(0)}</span>
        ${(viz.milestones || []).map(([v, l]) => `<span>${escapeHtml(l)} ${fmt(v)}</span>`).join('')}
      </div>`;
  }

  if (viz.type === 'compare') {
    const top = Math.max(viz.left.value, viz.right.value) || 1;
    const bar = (o, color) => `
      <div class="viz-bar-wrap">
        <div class="viz-bar-val" style="color:${color}">${o.value}%</div>
        <div class="viz-bar" style="height:${Math.max(10, (o.value / top) * 92)}px; background:${color}"></div>
        <div class="viz-bar-label">${escapeHtml(o.label)}</div>
      </div>`;
    return `<div class="viz-compare">${bar(viz.left, 'var(--bad)')}${bar(viz.right, 'var(--good)')}</div>`;
  }

  if (viz.type === 'doubling') {
    const steps = [];
    for (let n = 0; n <= (viz.periods || 4); n++) steps.push({ v: viz.start * 2 ** n, y: (72 / viz.rate) * n });
    const top = steps[steps.length - 1].v;
    return `<div class="viz-double">${steps.map((s) => `
      <div class="viz-double-step">
        <div class="viz-double-val">${fmt(s.v)}</div>
        <div class="viz-double-bar" style="height:${Math.max(8, (s.v / top) * 96)}px"></div>
        <div class="viz-double-lbl">${s.y === 0 ? 'now' : `${s.y.toFixed(0)} yrs`}</div>
      </div>`).join('')}</div>`;
  }
  return '';
};

// ---- the calculator ---------------------------------------------------------
const results = () => {
  const input = ruleInput(), all = evaluateRules(input).map((r, i) => ({ r, i }))
    .sort((a, b) => VERDICT_WEIGHT[a.r.verdict] - VERDICT_WEIGHT[b.r.verdict] || a.i - b.i).map((x) => x.r);
  const v = overallVerdict(all, input);
  $('#rulesVerdict').className = `rules-verdict ${v.tone}`;
  $('#rulesVerdict').innerHTML = `<span class="mark ${v.tone}">${ICON[v.tone]}</span><span>${escapeHtml(v.text)}</span>`;
  $('#rulesList').innerHTML = all.map((r) => { const open = opened.has(r.id); return `<div class="rule-card ${r.verdict}${open ? ' open' : ''}" data-rule="${r.id}">
    <button aria-expanded="${open}"><span class="rule-top"><span class="rule-name">${escapeHtml(r.name)}</span><span class="rule-status ${r.verdict}">${word(r)}</span></span>
      <span class="rule-numbers"><span class="rule-actual">${minus(escapeHtml(r.actual))}</span><span class="rule-target">${r.bare ? '' : 'target '}${escapeHtml(r.target)}</span></span>
      <span class="rule-detail">${escapeHtml(open ? r.detail : lead(r.detail))}</span></button>
    ${open ? `<div class="rule-more">${r.viz ? `<div class="rule-viz">${renderViz(r.viz, r.verdict)}</div>` : ''}<p>${escapeHtml([r.how, r.note].filter(Boolean).join(' '))}</p>
      <table class="rule-inputs">${(r.inputs || []).map(([k, x]) => `<tr><td>${escapeHtml(k)}</td><td>${minus(escapeHtml(x))}</td></tr>`).join('')}</table></div>` : ''}</div>`; }).join('');
  $$('#rulesList .rule-card > button').forEach((b) => { b.onclick = () => {
    const id = b.parentElement.dataset.rule; opened[opened.has(id) ? 'delete' : 'add'](id); results();
    $(`#rulesList [data-rule="${id}"] > button`).focus({ preventScroll: true });
  }; });
};

const save = debounce(() => storage.saveProfile(state.profile), 300);
const change = (next) => { state.profile = { ...state.profile, ...next }; results(); save(); };
const numeric = (v) => (v === '' ? undefined : Math.max(0, Number(v) || 0));
const set = (obj, k, v) => { const o = { ...obj }; if (v === undefined) delete o[k]; else o[k] = v; return o; };

const MONTHLY = [['income', 'Comes in'], ['needs', 'Needs', 'rent, food, bills, insurance'], ['wants', 'Lifestyle'], ['other', 'Everything else', 'business, people, giving'], ['housing', 'Rent or mortgage', 'part of needs'], ['transport', 'Getting around', 'car, fuel, rides, transit']];
const LISTS = {
  investments: [['name', 'text', 'e.g. TFSA', 'Name'], ['value', 'number', '0', 'Worth'], ['rate', 'number', '4', 'Return %']],
  debts: [['name', 'text', 'e.g. Car loan', 'Name'], ['balance', 'number', '0', 'Owed'], ['rate', 'number', '0', 'Rate %'], ['limit', 'number', '', 'Limit'], ['payment', 'number', '0', 'Paid / mo']],
};

const renderList = (which) => {
  // Always one empty line to type in, so nobody has to find an "add" button first.
  const rows = state.profile[which]?.length ? state.profile[which] : [{ id: newId() }], host = $(`#${which}Rows`), cols = LISTS[which];
  host.innerHTML = `<div class="prof-cols">${cols.map((c) => `<span>${c[3]}</span>`).join('')}<span></span></div>` + rows.map((r) => `<div class="prof-row" data-id="${r.id}">${cols.map(([k, type, ph, label]) =>
    `<input type="${type}" data-k="${k}" aria-label="${label}" placeholder="${ph}" value="${escapeHtml(r[k] ?? '')}"${type === 'number' ? ' min="0" step="any" inputmode="decimal"' : ''}>`).join('')}<button type="button" class="row-del" aria-label="Remove">&times;</button></div>`).join('');
  $$('.prof-row', host).forEach((el, i) => {
    $$('input', el).forEach((inp) => { inp.oninput = () => {
      rows[i] = { ...rows[i], [inp.dataset.k]: inp.type === 'number' ? (inp.value === '' ? '' : Math.max(0, Number(inp.value) || 0)) : inp.value };
      change({ [which]: rows.filter((r) => Object.entries(r).some(([k, v]) => k !== 'id' && v !== '' && v != null)) });
    }; });
    $('.row-del', el).onclick = () => { change({ [which]: rows.filter((_, n) => n !== i) }); renderList(which); };
  });
  $(`#add_${which}`).onclick = () => {
    change({ [which]: [...rows.filter((r) => Object.keys(r).length > 1), { id: newId() }] }); renderList(which);
    $$('.prof-row', host).pop().querySelector('input').focus();
  };
};

const renderForm = () => {
  const from = ruleInput(true), mine = state.profile.mine || {}, p = state.profile, has = from.months > 0;
  $('#calcFrom').textContent = has ? `The grey numbers are your average month, from ${from.months} complete month${from.months === 1 ? '' : 's'}${from.help >= 50 ? `, without the ${formatCompact(from.help)} that arrives by wire` : ''}. Type over any of them.` : 'Type what a normal month looks like.';
  $('#calcMonthly').innerHTML = MONTHLY.map(([k, label, why]) => `<label>${label}${why ? `<small>${why}</small>` : ''}<input type="number" min="0" step="any" inputmode="decimal" data-mine="${k}" placeholder="${has ? Math.round(from[k] || 0) : 0}" value="${mine[k] ?? ''}"></label>`).join('');
  $('#calcHave').innerHTML = [['emergencyFund', 'Emergency fund', 'cash set aside. None? Type 0'], ['grossAnnual', 'Income before tax, a year', 'optional'], ['homeValue', 'Home value', 'only if you own']]
    .map(([k, label, why]) => `<label>${label}<small>${why}</small><input type="number" min="0" step="any" inputmode="decimal" data-prof="${k}" placeholder="" value="${p[k] ?? ''}"></label>`).join('');
  $$('[data-mine]').forEach((el) => { el.oninput = () => { change({ mine: set(state.profile.mine, el.dataset.mine, numeric(el.value)) }); $('#calcReset').hidden = !Object.keys(state.profile.mine).length; }; });
  $$('[data-prof]').forEach((el) => { el.oninput = () => { state.profile = set(state.profile, el.dataset.prof, numeric(el.value)); change({}); }; });
  $('#calcReset').hidden = !has || !Object.keys(mine).length;
  renderList('investments'); renderList('debts');
};

/** The dialog follows the statements: a new import or a changed category moves it. */
export const renderRules = () => { if ($('#calcModal').classList.contains('open')) { renderForm(); results(); } };
export const openCalculator = () => { renderForm(); results(); openModal('#calcModal'); };

export const initRules = (s, input) => {
  state = s; ruleInput = input;
  $('#ruleBook').innerHTML = BOOK.map(([name, says]) => `<li><b>${name}</b><span>${says}</span></li>`).join('');
  $('.calc-form').onsubmit = (e) => e.preventDefault(); // Enter must not reload the page
  $('#calcBtn').onclick = openCalculator;
  $('#calcClose').onclick = $('#calcDone').onclick = () => closeModal('#calcModal');
  $('#calcReset').onclick = () => { change({ mine: {} }); renderForm(); };
};
