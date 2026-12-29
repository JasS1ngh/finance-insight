// Cash flow analysis: the whole picture as a workbook. The page outside is the
// five-second version; this is where the detail lives, one question per tab.
// Every figure comes from the same ledger the page uses, so they cannot disagree.
import { $, $$, debounce, openModal, closeModal, topModal } from './dom.js';
import { dollars, cents, signed, figure, shares, day, dayShort, monthName, monthShort, escapeHtml, plural } from './format.js';
import { OUT_GROUPS, balancesAt, isoOf, monthOf } from './ledger.js';
import { groupOf, groupLabel, categoryLabel } from './categories.js';
import { recurringTotals } from './recurring.js';
import { incomeTax, salaryBefore, PROVINCES, TAX_YEAR } from './tax.js';
import { storage } from './storage.js';

let ctx, tab = 'flow';
export const TABS = [['flow', 'Cash flow'], ['months', 'Month by month'], ['out', 'Expenses'], ['in', 'Income'], ['bills', 'Bills'],
  ['accounts', 'Cards and balances'], ['people', 'Transfers'], ['tax', 'Taxes'], ['tx', 'Transactions']];

// ---- the grid ---------------------------------------------------------------
const letter = (i) => (i < 26 ? String.fromCharCode(65 + i) : letter(Math.floor(i / 26) - 1) + letter(i % 26));
const amt = (v) => (v == null || Math.abs(v) < 0.005 ? '<span class="nil">\u2013</span>' : v < 0 ? `<span class="neg">${cents(v)}</span>` : cents(v));
const net = (v) => (v == null ? '<span class="nil">\u2013</span>' : `<span class="${v < 0 ? 'neg' : 'pos'}">${signed(v)}</span>`);
const data = (o) => Object.entries(o || {}).map(([k, v]) => ` data-${k}="${escapeHtml(v)}"`).join('');

/**
 * @param {Array} cols  [{t, w, cls}] the first is the name column
 * @param {Array} rows  [{k:'sec'|'grp'|'row'|'total'|'bottom', c:[html], go:{}}]
 */
const grid = (cols, rows, label) => `<table class="xl" aria-label="${label}"><colgroup><col class="n">${cols.map((c) => `<col${/\bopt\b/.test(c.cls || '') ? ' class="opt"' : ''} style="--w:${c.w}px">`).join('')}</colgroup>
  <thead><tr class="letters" aria-hidden="true"><td></td>${cols.map((c, i) => `<td${/\bopt\b/.test(c.cls || '') ? ' class="opt"' : ''}>${letter(i)}</td>`).join('')}</tr>
  <tr class="heads"><td class="n" aria-hidden="true">1</td>${cols.map((c) => `<th scope="col" class="${c.cls || ''}">${c.t}</th>`).join('')}</tr></thead>
  <tbody>${rows.map((r, i) => `<tr class="${r.k || 'row'}${r.go ? ' go' : ''}"${data(r.go)}><td class="n" aria-hidden="true">${i + 2}</td>${cols.map((c, j) => {
    const v = r.c[j] ?? '';
    return j ? `<td class="${c.cls || ''}">${v}</td>` : `<th scope="row">${r.go ? `<button>${v}</button>` : v}</th>`;
  }).join('')}</tr>`).join('')}</tbody></table>`;

const inLabel = (c) => ({ 'people:etransfer': 'E-transfers in' }[c] || categoryLabel(c));
const outLabel = (c) => ({ 'people:etransfer': 'E-transfers out' }[c] || categoryLabel(c));
const dot = (g) => `<i class="dot" style="background:var(--${g})"></i>`;
const isIncome = (c) => c.startsWith('income:');
const sum = (o, keep = () => true) => Object.entries(o).reduce((s, [k, v]) => s + (keep(k) ? v : 0), 0);
const byValue = (o) => Object.entries(o).filter(([, v]) => Math.abs(v) >= 0.005).sort((a, b) => b[1] - a[1]);
const note = (html) => (html ? `<p class="book-note">${html}</p>` : '');

// ---- tax, from the statements unless you type your own ----------------------
const taxFrom = (prov) => {
  const t = ctx.state.ledger.typical, yr = (c) => (t.inflow[c] || 0) * 12, gross = Number(ctx.state.profile.grossAnnual) || 0;
  const self = yr('income:commission') + yr('income:freelance'), pay = yr('income:paycheck');
  return { self, costs: self > 0 ? Math.max(0, (t.groups.business || 0) * 12) : 0, salary: gross && !self ? gross : salaryBefore(pay, prov), other: yr('income:pension') + yr('income:interest') };
};
const taxNow = () => {
  const mine = ctx.state.profile.tax || {}, prov = mine.prov || 'ON', from = taxFrom(prov);
  const used = { prov, ...Object.fromEntries(Object.entries(from).map(([k, v]) => [k, mine[k] ?? v])) };
  const t = incomeTax(used), withheld = incomeTax({ salary: used.salary, prov }).total;
  return { ...t, used, from, withheld, owed: Math.max(0, t.total - withheld) };
};

// ---- tabs -------------------------------------------------------------------
const views = {
  flow() {
    const { ledger: L, period: p, now, bills } = ctx.state, t = L.typical, n = t.months, ok = n > 0, gone = ctx.missing(p);
    const tax = taxNow(), help = t.inflow['people:wire'] || 0, income = sum(t.inflow, isIncome), rest = t.in - income;
    const fixed = recurringTotals(bills).monthlyOut, year = n === 12 ? '12 months' : 'A year';
    const head = ok
      ? `<div class="left-over ${t.net < 0 ? 'bad' : 'good'}"><span>Left at the end of an average month</span><b>${figure(t.net, { sign: true })}</b>
          <small>${dollars(t.in)} comes in, ${dollars(t.out)} goes out.${help >= 50 ? ` Without the ${dollars(help)} a month that arrives by wire, it is ${dollars(t.net - help)}.` : ''}</small></div>
        <dl class="tiles"><div><dt>Monthly expenses</dt><dd>${figure(t.out)}</dd><small>${fixed ? `${dollars(fixed)} of it is regular bills` : 'every account together'}</small></div>
          <div><dt>Annual income</dt><dd>${figure(income * 12)}</dd><small>${rest >= 1 ? `plus ${dollars(rest * 12)} from people and cash` : 'as it landed in the bank'}</small></div>
          <div><dt>Tax on that, a year</dt><dd>${figure(tax.total)}</dd><small>${tax.federal + tax.provincial + tax.cpp < 1 ? (tax.used.costs >= 1 ? `only ${dollars(tax.taxable)} is taxable after costs, too little to owe income tax` : 'too little taxable income to owe any') : tax.owed >= 1 ? `set aside ${dollars(tax.owed / 12)} a month` : 'already taken off your pay'}</small></div></dl>`
      : `<div class="left-over"><span>Left at the end of the month</span><b>Not yet</b><small>This needs one month with every statement in. ${gone === 'bank' ? 'Add the bank side.' : 'Add the statements that are missing.'}</small></div>`;

    const pctIn = (v) => (ok && t.in > 0 ? `${Math.round((v / t.in) * 100)}%` : ''), pctOut = (v) => (ok && t.out > 0 ? `${Math.round((v / t.out) * 100)}%` : '');
    const line = (k, name, a, v, share, go) => ({ k, go, c: [name, ok ? amt(a) : amt(null), share, ok ? amt(a * 12) : amt(null), amt(v)] });
    const all = (x, y) => byValue({ ...Object.fromEntries(Object.keys(y).map((c) => [c, x[c] || 0.006])), ...x }).map(([c]) => c);
    const rows = [{ k: 'sec', c: ['Coming in'] }];
    for (const c of all(t.inflow, now.inflow)) rows.push(line('row', inLabel(c), t.inflow[c] || 0, now.inflow[c] || 0, pctIn(t.inflow[c] || 0), { cat: c, dir: isIncome(c) ? 0 : 1 }));
    rows.push(line('total', 'Total coming in', t.in, now.in, ok ? '100%' : ''), { k: 'sec', c: ['Going out'] });
    const groups = OUT_GROUPS.filter((g) => Math.abs(t.groups[g] || 0) >= 0.005 || Math.abs(now.groups[g] || 0) >= 0.005).sort((a, b) => (t.groups[b] || 0) - (t.groups[a] || 0));
    for (const g of groups) {
      const of = (o) => Object.fromEntries(Object.entries(o).filter(([c]) => groupOf(c) === g)), cats = all(of(t.cats), of(now.cats));
      const go = (c) => ({ cat: c, dir: /^(people|cash)/.test(g) ? -1 : 0 });
      // A group of one is its own line, not a heading over a copy of itself.
      rows.push(line('grp', `${dot(g)}${cats.length === 1 ? outLabel(cats[0]) : groupLabel(g)}`, t.groups[g] || 0, now.groups[g] || 0, pctOut(t.groups[g] || 0), go(cats.length === 1 ? cats[0] : g)));
      if (cats.length > 1) for (const c of cats) rows.push(line('row in', outLabel(c), t.cats[c] || 0, now.cats[c] || 0, pctOut(t.cats[c] || 0), go(c)));
    }
    rows.push(line('total', 'Total going out', t.out, now.out, ok ? '100%' : ''));
    rows.push({ k: 'bottom', c: ['Left at the end', ok ? net(t.net) : amt(null), '', ok ? net(t.net * 12) : amt(null), gone ? '<span class="nil">statements missing</span>' : net(now.net)] });
    if (ok && tax.owed >= 1) rows.push({ k: 'row', c: ['Tax to set aside, estimate', amt(-tax.owed / 12), '', amt(-tax.owed), ''], go: { tab: 'tax' } }, { k: 'bottom', c: ['Left after tax', net(t.net - tax.owed / 12), '', net(t.net * 12 - tax.owed), ''] });
    if (Math.abs(t.invested) >= 1 || Math.abs(now.invested) >= 1) rows.push(line('row', 'Moved to investments, not counted above', t.invested, now.invested, '', { cat: 'investment' }));

    // Rent that began partway through the year pulls the average down. Say what the month costs now.
    const rent = bills.filter((b) => b.status !== 'ended' && b.category === 'essential:rent').reduce((s, b) => s + b.monthlyCost, 0), was = t.cats['essential:rent'] || 0;
    return `<div class="flow-head">${head}</div>${note(ok ? `Averages use your ${n === 1 ? 'one complete month' : `${n} complete months`}, ${n > 1 ? `${monthName(L.full[0])} to ${monthName(L.full[n - 1])}` : monthName(L.full[0])}.${was > 0 && rent > was + 25 ? ` Rent is ${cents(rent)} now, more than the average shows, because some of those months had none. At today's rent you would be left with <b>${signed(t.net - rent + was)}</b>.` : ''}` : '')}
      ${grid([{ t: 'Item', w: 290 }, { t: 'Average month', w: 140, cls: 'num lead' }, { t: 'Share', w: 76, cls: 'num opt' }, { t: year, w: 140, cls: 'num opt' }, { t: escapeHtml(p.label), w: 150, cls: 'num' }], rows, 'Cash flow')}`;
  },

  months() {
    const { ledger: L } = ctx.state, t = L.typical, list = [...L.months].reverse().map((m) => L.byMonth.get(m));
    const groups = OUT_GROUPS.filter((g) => list.some((m) => Math.abs(m.groups[g] || 0) >= 0.005));
    const SAY = { full: 'all in', 'no-cards': 'no card statements', 'no-bank': 'no bank statement', part: 'partly covered', none: 'none' };
    const cells = (m) => { const inc = sum(m.inflow, isIncome), ppl = sum(m.inflow, (k) => k.startsWith('people:')); return [amt(inc), amt(ppl), amt(m.in - inc - ppl), amt(m.in), ...groups.map((g) => amt(m.groups[g] || 0)), amt(m.out)]; };
    const rows = list.map((m) => ({ k: `row${m.status === 'full' ? '' : ' thin'}${ctx.state.period.months.includes(m.ym) ? ' on' : ''}`, go: { ym: m.ym }, c: [monthName(m.ym), ...cells(m), m.status === 'full' ? net(m.net) : amt(null), SAY[m.status]] }));
    if (t.months) rows.push({ k: 'total', c: ['Average month', ...cells(t), net(t.net), `${t.months} complete`] });
    return note('One row a month, every account together. Paying a card and moving money between your own accounts are left out, so nothing is counted twice. Shaded months have statements missing: they show what is there and stay out of the average.')
      + grid([{ t: 'Month', w: 150 }, { t: 'Income', w: 108, cls: 'num' }, { t: 'From people', w: 108, cls: 'num' }, { t: 'Cash in', w: 104, cls: 'num' }, { t: 'Total in', w: 112, cls: 'num lead' },
        ...groups.map((g) => ({ t: groupLabel(g).replace('Card with no statement', 'Unknown card'), w: 112, cls: 'num' })), { t: 'Total out', w: 112, cls: 'num lead' }, { t: 'Left', w: 116, cls: 'num lead' }, { t: 'Statements', w: 150 }], rows, 'Month by month');
  },

  out: () => matrix('cats', 'out'),
  in: () => matrix('inflow', 'in'),

  bills() {
    const bills = ctx.state.bills, live = bills.filter((b) => b.status !== 'ended'), gone = bills.filter((b) => b.status === 'ended'), t = recurringTotals(bills);
    if (!bills.length) return note('Three months of statements are enough to spot what bills you every month.');
    const today = isoOf(new Date());
    const row = (b) => ({ k: b.status === 'ended' ? 'row ended' : 'row', go: { q: b.name }, c: [`${escapeHtml(b.name)}${b.detail ? ` <em>${b.detail}</em>` : ''}`, categoryLabel(b.category), b.cadence === 'monthly' ? ord(Math.round(b.day)) : b.cadenceLabel,
      b.status === 'ended' ? amt(null) : amt(b.monthlyCost), b.status === 'ended' ? amt(null) : amt(b.yearlyCost), amt(b.lastAmount),
      b.status === 'ended' ? `stopped after ${day(b.lastDate)}` : b.status === 'late' ? `<span class="neg">due ${dayShort(b.nextDate)}, not seen</span>` : `${b.nextDate < today ? 'due' : 'next'} about ${dayShort(b.nextDate)}`] });
    const rows = [...live.map(row), { k: 'total', c: ['Regular bills', '', '', amt(t.monthlyOut), amt(t.yearlyOut), '', plural(live.length, 'bill')] }, ...(gone.length ? [{ k: 'sec', c: ['Stopped'] }, ...gone.map(row)] : [])];
    const on = {}, put = (d, name, v, g) => { (on[d] ||= []).push(`<span style="--g:var(--${g})"><b>${escapeHtml(name)}</b> ${dollars(v)}</span>`); };
    for (const b of live) if (b.cadence === 'monthly') put(Math.min(31, Math.max(1, Math.round(b.day))), b.name, b.monthlyCost, groupOf(b.category));
    return note(`What is already spoken for every month: <b>${cents(t.monthlyOut)}</b>.`)
      + grid([{ t: 'Bill', w: 250 }, { t: 'What for', w: 180 }, { t: 'Day', w: 100 }, { t: 'A month', w: 112, cls: 'num lead' }, { t: 'A year', w: 118, cls: 'num' }, { t: 'Last charge', w: 112, cls: 'num' }, { t: 'Next', w: 190 }], rows, 'Regular bills')
      + `<h3 class="book-sub">Payment calendar</h3><div class="cal" role="list" aria-label="The day each bill is next expected">${Array.from({ length: 31 }, (_, i) => `<div role="listitem" class="${on[i + 1] ? 'due' : ''}"><i>${i + 1}</i>${(on[i + 1] || []).join('')}</div>`).join('')}</div>`;
  },

  accounts() {
    const { statements, allTransactions, period: p } = ctx.state, b = balancesAt(statements, p.end, allTransactions), all = [...b.bank, ...b.cards];
    if (!statements.length) return note('No balances yet. They come from PDF statements.');
    const tile = (s) => { const used = s.kind === 'card' && s.limit ? Math.max(0, s.closing) / s.limit : null, tone = used > 0.5 ? 'bad' : used > 0.3 ? 'warn' : 'good';
      return `<div class="acct"><span>${escapeHtml(s.account)}</span><b>${s.kind === 'card' && s.closing < 0 ? `${cents(-s.closing)} in credit` : cents(s.closing)}</b>${used != null ? `<div class="meter ${tone}" role="img" aria-label="${Math.round(used * 100)}% of the limit used"><i style="width:${Math.min(100, used * 100).toFixed(1)}%"></i><u></u></div>` : ''}
        <small>${[s.kind === 'card' ? 'owed' : 'held', `on ${dayShort(s.asOf)}`, used != null ? `${Math.round(used * 100)}% of ${dollars(s.limit)}` : '', s.printed && s.due && s.closing > 0 ? `due ${dayShort(s.due)}` : ''].filter(Boolean).join(' \u00b7 ')}</small></div>`; };
    const moved = new Map();
    for (const t of allTransactions) if (t.sid) { const m = moved.get(t.sid) || { up: 0, down: 0 }; m[t.amount > 0 ? 'up' : 'down'] += Math.abs(t.amount); moved.set(t.sid, m); }
    const names = [...new Set([...statements].sort((a, z) => (a.kind === z.kind ? a.account.localeCompare(z.account) : a.kind === 'card' ? 1 : -1)).map((s) => s.account))], rows = [];
    for (const name of names) {
      const mine = statements.filter((s) => s.account === name).sort((a, z) => z.end.localeCompare(a.end)), card = mine[0].kind === 'card';
      rows.push({ k: 'sec', c: [`${escapeHtml(name)}<em>${card ? 'what you owed' : 'what you held'}</em>`] });
      for (const s of mine) { const m = moved.get(s.id) || { up: 0, down: 0 };
        rows.push({ k: 'row', c: [`${dayShort(s.start)} to ${day(s.end)}`, amt(s.opening), amt(m.up), amt(m.down), s.closing == null ? amt(null) : cents(s.closing), s.limit ? `${Math.max(0, Math.round((s.closing / s.limit) * 100))}%` : '', s.reconciled ? 'adds up' : s.reconciled === false ? '<span class="neg">does not add up</span>' : 'not checked'] }); }
    }
    return (all.length ? `<div class="accts">${all.map(tile).join('')}${b.bank.length && b.cards.length ? `<div class="acct sum"><span>${b.net < 0 ? 'Owed beyond what you hold' : 'Left after paying every card'}</span><b class="${b.net < 0 ? 'neg' : ''}">${cents(Math.abs(b.net))}</b><small>end of ${escapeHtml(p.label)}</small></div>` : ''}</div>` : '')
      + grid([{ t: 'Statement', w: 230 }, { t: 'Before', w: 118, cls: 'num' }, { t: 'Paid in', w: 118, cls: 'num' }, { t: 'Paid out', w: 118, cls: 'num' }, { t: 'After', w: 118, cls: 'num lead' }, { t: 'Of limit', w: 86, cls: 'num' }, { t: 'Check', w: 130 }], rows, 'Every statement');
  },

  people() {
    const { ledger: L } = ctx.state, months = [...L.months].reverse(), lines = [
      ['interac|in', 'E-transfers in', 'people:etransfer', 1], ['interac|out', 'E-transfers out', 'people:etransfer', -1], ['wire|in', 'Wires received', 'people:wire', 1],
      ['abroad|out', 'Sent abroad', 'remittance', -1], ['cash|in', 'Cash paid in', 'cash', 1], ['cash|out', 'Cash taken out', 'cash', -1]]
      .map(([id, label, cat, dir]) => { const by = {}; let n = 0;
        for (const r of L.rows) { if (!L.placeOf(r) || !(r.cat === cat || r.cat.startsWith(`${cat}:`))) continue; const v = L.amountOf(r); if (dir > 0 ? v <= 0 : v >= 0) continue; by[monthOf(r.date)] = (by[monthOf(r.date)] || 0) + Math.abs(v); n++; }
        return { id, label, cat, dir, by, n, total: sum(by), avg: L.full.reduce((s, m) => s + (by[m] || 0), 0) / (L.full.length || 1) }; }).filter((l) => l.n);
    if (!lines.length && !L.through.length) return note('No transfers, wires or cash.');
    return note('Money that moved between you and other people, and cash. It has no shop name on it, so this is the part only you can explain.')
      + grid([{ t: 'Moved', w: 190 }, { t: 'Average month', w: 128, cls: 'num lead' }, { t: 'Since the start', w: 128, cls: 'num' }, { t: 'How many', w: 90, cls: 'num' }, ...months.map(head)],
        lines.map((l) => ({ k: 'row', go: { flow: l.id, cat: l.cat, dir: l.dir }, c: [l.label, L.full.length ? amt(l.avg) : amt(null), amt(l.total), l.n, ...months.map((m) => amt(l.by[m]))] })), 'Transfers')
      + L.through.map((x) => `<div class="through"><p><b>${cents(x.sent)} was only passing through.</b> ${x.ins.length} e-transfers came in and the same money went abroad on ${day(x.out.date)}. ${x.active ? 'It is not counted as income or spending.' : 'You asked to count it, so it is in the totals.'}</p>
        <button class="btn small" data-pass="${escapeHtml(x.id)}">${x.active ? 'It was mine, count it' : 'Leave it out'}</button></div>`).join('');
  },

  tax() {
    const { used, from } = taxNow(), mine = ctx.state.profile.tax || {};
    const field = (k, label, why) => `<label>${label}<input type="number" min="0" step="100" inputmode="decimal" data-tax="${k}" placeholder="${Math.round(from[k])}" value="${mine[k] ?? ''}"><small>${why}</small></label>`;
    return `<div class="tax-form"><label>Where you live<select data-tax="prov">${Object.entries(PROVINCES).map(([k, v]) => `<option value="${k}"${k === used.prov ? ' selected' : ''}>${v.name}</option>`).join('')}</select><small>Quebec runs its own system, so it is not here</small></label>
        ${field('salary', 'Salary, before tax', 'a year, from a job')}${field('self', 'Commission and self-employed', 'a year, before costs')}${field('costs', 'Costs of earning it', 'an accountant decides what counts')}${field('other', 'Other taxable income', 'pension, interest')}</div>
      ${note('The grey numbers come from your statements, stretched to a full year. Type over any of them.')}
      <div id="taxOut">${taxTable()}</div>
      ${note(`An estimate for one person on ${TAX_YEAR} rates from the Canada Revenue Agency. It leaves out RRSPs, tuition, dependants and other credits, which can only lower it. It is not tax advice.`)}`;
  },
};

const ord = (n) => `${n}${['th', 'st', 'nd', 'rd'][n % 100 > 10 && n % 100 < 14 ? 0 : n % 10] || 'th'}`;
const head = (m) => { const full = ctx.state.ledger.byMonth.get(m).status === 'full'; return { t: `${monthShort(m)} ${m.slice(0, 4)}${full ? '' : '*'}`, w: 104, cls: `num${full ? '' : ' thin'}` }; };

/** Categories down the side, months across the top, newest first. */
const matrix = (key, way) => {
  const { ledger: L } = ctx.state, t = L.typical, months = [...L.months].reverse(), at = (m) => L.byMonth.get(m)[key], total = way === 'out' ? t.out : t.in, ok = t.months > 0;
  const ever = {}; for (const m of months) for (const [c, v] of Object.entries(at(m))) ever[c] = (ever[c] || 0) + v;
  const share = (v) => (ok && total > 0 ? `${Math.round((v / total) * 100)}%` : ''), name = way === 'out' ? outLabel : inLabel;
  const line = (k, label, cats, go) => { const f = (o) => cats.reduce((s, c) => s + (o[c] || 0), 0); return { k, go, c: [label, ok ? amt(f(t[key])) : amt(null), share(f(t[key])), amt(f(ever)), ...months.map((m) => amt(f(at(m))))] }; };
  const cats = byValue(ever).map(([c]) => c).sort((a, b) => (t[key][b] || 0) - (t[key][a] || 0) || ever[b] - ever[a]);
  const kinds = way === 'out' ? OUT_GROUPS : ['income', 'people', 'cash'], rows = [];
  const groups = kinds.map((g) => ({ g, cats: cats.filter((c) => groupOf(c) === g) })).filter((x) => x.cats.length);
  for (const { g, cats: list } of groups) {
    const dir = /^(people|cash)/.test(g) ? (way === 'out' ? -1 : 1) : 0, title = way === 'in' ? { income: 'Income', people: 'From other people', cash: 'Cash' }[g] : groupLabel(g);
    rows.push(line('grp', `${way === 'out' ? dot(g) : ''}${list.length === 1 ? name(list[0]) : title}`, list, { cat: list.length === 1 ? list[0] : g, dir }));
    if (list.length > 1) for (const c of list) rows.push(line('row in', name(c), [c], { cat: c, dir }));
  }
  rows.push(line('total', way === 'out' ? 'Total going out' : 'Total coming in', cats));
  const thin = months.some((m) => L.byMonth.get(m).status !== 'full');
  return note(`${way === 'out' ? 'Every dollar that went out, by what it bought.' : 'Money you were paid, money people sent you and cash you paid in are different things, so they are kept apart.'}${thin ? ' * Statements are missing that month, so it is left out of the average.' : ''} Click a line to see the charges behind it.`)
    + grid([{ t: way === 'out' ? 'Expense' : 'Source', w: 250 }, { t: 'Average month', w: 128, cls: 'num lead' }, { t: 'Share', w: 70, cls: 'num' }, { t: 'Since the start', w: 128, cls: 'num' }, ...months.map(head)], rows, way === 'out' ? 'Expenses by month' : 'Income by month');
};

const taxTable = () => {
  const t = taxNow(), u = t.used, line = (name, v, how, k = 'row') => ({ k, c: [name, amt(v), amt(v / 12), how] });
  const rows = [{ k: 'sec', c: ['What is taxed'] }];
  if (u.salary >= 1) rows.push(line('Salary', u.salary, 'before tax'));
  if (u.self >= 1) rows.push(line('Commission and self-employed', u.self, 'before costs'));
  if (u.costs >= 1 && u.self >= 1) rows.push(line('Costs of earning it', -Math.min(u.costs, u.self), 'taken off first'));
  if (u.other >= 1) rows.push(line('Other', u.other, 'pension, interest'));
  rows.push(line('Annual income for tax', t.gross, '', 'total'), { k: 'sec', c: ['The tax'] },
    line('Federal income tax', t.federal, t.federal < 1 ? 'the first $16,452 is not taxed' : 'on five rising steps, from 14%'), line(`${t.province} income tax`, t.provincial, ''));
  if (t.health >= 1) rows.push(line('Ontario health premium', t.health, ''));
  rows.push(line('Canada Pension Plan', t.cpp, t.own >= 1 && t.cpp >= 1 ? 'self-employed people pay both halves' : t.cpp < 1 ? 'starts above $3,500' : 'your half'));
  if (t.ei >= 1) rows.push(line('Employment Insurance', t.ei, 'on salary only'));
  rows.push(line('Total', t.total, t.gross > 0 ? `${(t.rate * 100).toFixed(1)}% of what you make` : '', 'total'));
  if (t.withheld >= 1) rows.push(line('Already taken off your pay', -t.withheld, 'by your employer'));
  rows.push({ k: 'bottom', c: ['Still to set aside', t.owed >= 0.005 ? cents(t.owed) : '$0.00', t.owed >= 0.005 ? cents(t.owed / 12) : '$0.00', t.owed >= 1 ? 'due 30 April' : 'nothing'] });
  return grid([{ t: 'Line', w: 270 }, { t: 'A year', w: 140, cls: 'num lead' }, { t: 'A month', w: 130, cls: 'num' }, { t: 'Note', w: 270 }], rows, 'Tax estimate');
};

// ---- the window -------------------------------------------------------------
export const sheetOpen = () => $('#sheetModal').classList.contains('open');
export const currentTab = () => tab;

export const renderSheet = () => {
  if (!sheetOpen() || !ctx.state.period) return;
  const pane = $('#sheetPane'), tx = tab === 'tx';
  $$('#sheetTabs button').forEach((b) => { const on = b.dataset.tab === tab; b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; });
  pane.hidden = tx; $('#txPane').hidden = !tx;
  if (tx) { ctx.renderTransactionsTab(); return; }
  pane.innerHTML = views[tab](); pane.setAttribute('aria-labelledby', `tab-${tab}`);
  if (tab === 'tax') wireTax();
  $$('[data-pass]', pane).forEach((b) => { b.onclick = async () => {
    const s = ctx.state, kept = new Set(s.profile.kept || []); kept[kept.has(b.dataset.pass) ? 'delete' : 'add'](b.dataset.pass);
    s.profile = { ...s.profile, kept: [...kept] }; await storage.saveProfile(s.profile); ctx.renderDashboard();
  }; });
};

const wireTax = () => {
  const save = debounce(() => storage.saveProfile(ctx.state.profile), 300);
  $$('[data-tax]').forEach((el) => { el.oninput = () => {
    const s = ctx.state, t = { ...(s.profile.tax || {}) }, k = el.dataset.tax;
    if (el.value === '') delete t[k]; else t[k] = k === 'prov' ? el.value : Math.max(0, Number(el.value) || 0);
    s.profile = { ...s.profile, tax: t };
    if (k === 'prov') $('[data-tax="salary"]').placeholder = Math.round(taxFrom(t.prov).salary);
    $('#taxOut').innerHTML = taxTable(); save();
  }; });
};

export const showTab = (id) => { tab = id; renderSheet(); $('#sheetBody').scrollTo(0, 0); $(`#tab-${id}`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); };
export const openSheet = (id = 'flow') => { const was = sheetOpen(); if (!was) openModal('#sheetModal', `#tab-${id}`); showTab(id); };

export const initSheet = (c) => {
  ctx = c;
  $('#sheetTabs').innerHTML = TABS.map(([k, l]) => `<button role="tab" id="tab-${k}" data-tab="${k}" aria-controls="${k === 'tx' ? 'txPane' : 'sheetPane'}">${l}</button>`).join('');
  $$('#sheetTabs button').forEach((b, i, all) => {
    b.onclick = () => { if (b.dataset.tab === 'tx') ctx.clearFilter(); showTab(b.dataset.tab); };
    b.onkeydown = (e) => { const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: all.length - 1 }[e.key]; if (to == null) return; e.preventDefault(); const n = all[(to + all.length) % all.length]; n.focus(); n.click(); };
  });
  $('#sheetClose').onclick = () => closeModal('#sheetModal');
  // One listener for every row: a month opens that month, anything else shows its charges.
  $('#sheetPane').onclick = (e) => {
    const r = e.target.closest('tr.go'); if (!r || topModal() !== '#sheetModal') return;
    const d = r.dataset;
    if (d.tab) showTab(d.tab);
    else if (d.ym) { ctx.setPeriod('month', d.ym); showTab('flow'); }
    else ctx.showRows({ cat: d.cat, q: d.q, dir: Number(d.dir) || 0, everywhere: true });
  };
};
