// The accounting layer: turns a pile of categorized transactions and the
// statements they came from into figures that add up.
//
// Four things make a multi-account picture lie if they are ignored:
//   1. Paying a card is not spending. The purchase already counted.
//   2. A month with no card statement is not a month with no card spending.
//   3. Money that comes in from friends and goes straight out again for them is
//      neither income nor an expense.
//   4. A refund is less spending, not more income.

export const DAY = 864e5;
const at = (iso) => new Date(`${iso}T00:00:00`).getTime();
export const isoOf = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const monthOf = (iso) => iso.slice(0, 7);
export const daysInMonth = (ym) => new Date(+ym.slice(0, 4), +ym.slice(5, 7), 0).getDate();
export const nextMonth = (ym, step = 1) => {
  const d = new Date(+ym.slice(0, 4), +ym.slice(5, 7) - 1 + step, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

/** Money that was genuinely spent, as opposed to moved. */
export const SPEND_GROUPS = ['essential', 'frivolous', 'business', 'insurance', 'giving'];
/** Pay for work. Benefits, refunds and cash back are income, but nobody earned them. */
export const WORK = /^income:(commission|paycheck|freelance)$/;
/** Everything that leaves for good, in the fixed order the charts use. */
export const OUT_GROUPS = ['essential', 'frivolous', 'business', 'insurance', 'remittance', 'people', 'giving', 'cash', 'unseen'];

// ---------------------------------------------------------------------------
// coverage
// ---------------------------------------------------------------------------

/** Share of each month's days that an account's statements actually cover. */
export function coverage(statements, loose = false) {
  const accounts = new Map();
  for (const s of statements) {
    if (!s.account || !s.start || !s.end) continue;
    if (!accounts.has(s.account)) accounts.set(s.account, { name: s.account, kind: s.kind, days: new Map(), first: s.start, last: s.end });
    const a = accounts.get(s.account);
    if (s.start < a.first) a.first = s.start;
    if (s.end > a.last) a.last = s.end;
    for (let t = at(s.start); t <= at(s.end); t += DAY) {
      // noon sidesteps the two daylight-saving days a year
      const iso = isoOf(new Date(t + DAY / 2));
      const m = monthOf(iso);
      if (!a.days.has(m)) a.days.set(m, new Set());
      a.days.get(m).add(iso);
    }
  }
  const share = (name, ym) => (accounts.get(name)?.days.get(ym)?.size || 0) / daysInMonth(ym);
  const best = (kind, ym) => Math.max(0, ...[...accounts.values()].filter((a) => a.kind === kind).map((a) => share(a.name, ym)));
  const has = (kind) => [...accounts.values()].some((a) => a.kind === kind);

  /** 'full' | 'no-cards' | 'no-bank' | 'part' | 'none' (a month nothing covers) */
  const status = (ym) => {
    if (!accounts.size) return 'full'; // CSV only: nothing to judge against
    // Cards alone never show what came in, so the bank side is missing, not covered.
    const bank = has('bank') ? best('bank', ym) : loose ? 1 : 0;
    const card = has('card') ? best('card', ym) : 1;
    // 80%: statement cycles never line up with the calendar at either end.
    if (bank >= 0.8 && card >= 0.8) return 'full';
    if (bank >= 0.8) return 'no-cards';
    if ((card >= 0.3 && bank < 0.3) || (!has('bank') && !loose && card > 0)) return 'no-bank';
    return 'part';
  };
  return { accounts, share, status };
}

// ---------------------------------------------------------------------------
// roles: what each row really is once you can see both sides
// ---------------------------------------------------------------------------

/**
 * Pair card payments leaving the bank with the credit arriving on the card.
 * A payment with no partner went to a card we have no statement for, so what it
 * bought is unknown. That is reported, never dropped and never guessed at.
 */
function pairCardPayments(rows, roles) {
  const outs = [], ins = [];
  for (const t of rows) {
    if (t.cat !== 'transfer:credit_payment') continue;
    (t.amount < 0 ? outs : ins).push(t);
  }
  const used = new Set();
  outs.sort((a, b) => a.date.localeCompare(b.date));
  for (const o of outs) {
    const want = Math.abs(o.amount);
    let best = null, bestGap = Infinity;
    for (const c of ins) {
      if (used.has(c.id) || Math.abs(c.amount - want) > 0.005) continue;
      const gap = (at(c.date) - at(o.date)) / DAY;
      if (gap < -4 || gap > 9) continue;
      if (Math.abs(gap) < bestGap) { best = c; bestGap = Math.abs(gap); }
    }
    if (best) { used.add(best.id); roles.set(o.id, 'settled'); roles.set(best.id, 'settled'); }
    else roles.set(o.id, 'unseen');
  }
  // A credit on the card with no bank side: paid from an account not imported.
  for (const c of ins) if (!used.has(c.id)) roles.set(c.id, 'settled');
}

/**
 * Spot money passed through on someone else's behalf: e-transfers arriving
 * within three days of a large transfer abroad, together matching it closely.
 * `kept` lets the user overrule a match.
 */
export function findPassThrough(rows, kept = []) {
  const found = [];
  const taken = new Set();
  const big = rows.filter((t) => t.cat.startsWith('remittance:') && t.amount <= -1000)
    .sort((a, b) => a.amount - b.amount);
  for (const o of big) {
    const want = Math.abs(o.amount);
    const near = rows.filter((t) => t.cat === 'people:etransfer' && t.amount >= 100 && !taken.has(t.id)
      && Math.abs(at(t.date) - at(o.date)) <= 3 * DAY).sort((a, b) => b.amount - a.amount);
    let sum = 0; const ins = [];
    for (const t of near) if (sum + t.amount <= want * 1.02) { ins.push(t); sum += t.amount; }
    if (ins.length >= 2 && sum >= want * 0.95) {
      ins.forEach((t) => taken.add(t.id));
      found.push({ id: `${o.date}|${want.toFixed(2)}`, out: o, ins, received: sum, sent: want,
        active: !kept.includes(`${o.date}|${want.toFixed(2)}`) });
    }
  }
  return found;
}

/**
 * Attach a role to every row and work out the period totals from it.
 * @param {Array} transactions
 * @param {{catOf:Function, keptPassThrough?:string[]}} opts
 */
export function buildLedger(transactions, statements, opts) {
  const rows = transactions.map((t) => ({
    id: t.id, date: t.date, amount: Number(t.amount) || 0, account: t.account, cat: opts.catOf(t), t,
  }));
  const roles = new Map();
  pairCardPayments(rows, roles);
  const through = findPassThrough(rows, opts.keptPassThrough);
  const partial = new Map(); // id -> amount that still counts
  for (const p of through) {
    if (!p.active) continue;
    p.ins.forEach((t) => roles.set(t.id, 'through'));
    roles.set(p.out.id, 'through');
    const gap = p.sent - p.received;
    if (gap > 0.005) partial.set(p.out.id, -gap); // the part that was his own
  }

  /** Where a row lands: a group key, or null if it is only money moving. */
  const placeOf = (r) => {
    const role = roles.get(r.id);
    if (role === 'settled') return null;
    if (role === 'unseen') return 'unseen';
    const g = r.cat.split(':')[0];
    if (role === 'through') return partial.has(r.id) ? g : null;
    return g === 'transfer' ? null : g;
  };
  const amountOf = (r) => (partial.has(r.id) ? partial.get(r.id) : r.amount);

  const totals = (keep) => {
    const sum = { in: 0, out: 0, earned: 0, spent: 0, invested: 0, count: 0,
      groups: {}, cats: {}, inflow: {}, unseen: 0 };
    for (const r of rows) {
      if (!keep(r)) continue;
      sum.count++;
      const g = placeOf(r);
      if (!g) continue;
      const amt = amountOf(r);
      if (g === 'investment') { sum.invested -= amt; continue; }
      const cat = g === 'unseen' ? 'unseen:card' : r.cat;
      const incoming = g === 'income' || ((g === 'people' || g === 'cash') && amt > 0);
      if (incoming) {
        sum.in += amt;
        if (WORK.test(cat)) sum.earned += amt;
        sum.inflow[cat] = (sum.inflow[cat] || 0) + amt;
      } else {
        // Refunds arrive positive here and simply reduce the category.
        sum.out -= amt;
        if (SPEND_GROUPS.includes(g)) sum.spent -= amt;
        if (g === 'unseen') sum.unseen -= amt;
        sum.groups[g] = (sum.groups[g] || 0) - amt;
        sum.cats[cat] = (sum.cats[cat] || 0) - amt;
      }
    }
    sum.net = sum.in - sum.out;
    return sum;
  };

  const cover = coverage(statements, transactions.some((t) => !t.sid));
  const months = [];
  if (rows.length) {
    let min = rows[0].date, max = rows[0].date;
    for (const r of rows) { if (r.date < min) min = r.date; if (r.date > max) max = r.date; }
    for (let m = monthOf(min); m <= monthOf(max); m = nextMonth(m)) months.push(m);
  }
  const byMonth = new Map(months.map((m) => [m, { ym: m, status: cover.status(m), ...totals((r) => monthOf(r.date) === m) }]));

  // A "typical month" only averages months that every kind of account covers.
  const full = months.filter((m) => byMonth.get(m).status === 'full').slice(-12);
  const typical = average(full.map((m) => byMonth.get(m)));

  return { rows, roles, through, totals, placeOf, amountOf, cover, months, byMonth, full, typical };
}

function average(list) {
  const n = list.length || 1;
  const out = { months: list.length, in: 0, out: 0, earned: 0, spent: 0, invested: 0, net: 0, unseen: 0, groups: {}, cats: {}, inflow: {} };
  for (const m of list) {
    for (const k of ['in', 'out', 'earned', 'spent', 'invested', 'net', 'unseen']) out[k] += m[k] / n;
    for (const k of ['groups', 'cats', 'inflow']) for (const [c, v] of Object.entries(m[k])) out[k][c] = (out[k][c] || 0) + v / n;
  }
  return out;
}

// ---------------------------------------------------------------------------
// balances
// ---------------------------------------------------------------------------

/**
 * What each account held on `iso`: the last printed balance, plus every row since
 * then that a later statement shows. `asOf` is the last day the paper can vouch for.
 */
export function balancesAt(statements, iso, txns = []) {
  const latest = new Map();
  for (const s of statements) {
    if (s.closing == null || s.end > iso) continue;
    const cur = latest.get(s.account);
    if (!cur || s.end > cur.end) latest.set(s.account, s);
  }
  const list = [...latest.values()].map((s) => {
    const later = statements.filter((x) => x.account === s.account && x.start <= iso && x.end > iso);
    if (!later.length || !txns.length) return { ...s, asOf: s.end, printed: true };
    const ids = new Set(later.map((x) => x.id)), moved = txns.filter((t) => ids.has(t.sid) && t.date <= iso).reduce((n, t) => n + t.amount, 0);
    return { ...s, closing: Math.round((s.closing + (s.kind === 'card' ? -moved : moved)) * 100) / 100, limit: later[0].limit || s.limit, asOf: iso, printed: false };
  }).filter((s) =>
    // a card nobody has used for four months is history, not a balance
    !(s.kind === 'card' && Math.abs(s.closing) < 5 && at(iso) - at(s.end) > 45 * DAY));
  const bank = list.filter((s) => s.kind !== 'card');
  const cards = list.filter((s) => s.kind === 'card').sort((a, b) => b.closing - a.closing);
  const cash = bank.reduce((s, x) => s + x.closing, 0);
  const owed = cards.reduce((s, x) => s + x.closing, 0);
  const limit = cards.reduce((s, x) => s + (x.limit || 0), 0);
  return { bank, cards, cash, owed, limit, net: cash - owed, used: limit ? owed / limit : null };
}

/** Same merchant, same amount, same or next day. Worth a look, not an accusation. */
export function possibleDoubles(rows, nameOf, floor = 40) {
  const seen = new Map(); const out = [];
  for (const r of [...rows].sort((a, b) => a.date.localeCompare(b.date))) {
    if (r.amount > -floor) continue;
    if (!SPEND_GROUPS.includes(r.cat.split(':')[0])) continue;
    const k = `${nameOf(r.t)}|${r.amount.toFixed(2)}`;
    const prev = seen.get(k);
    if (prev && at(r.date) - at(prev.date) <= DAY) out.push({ name: nameOf(r.t), amount: -r.amount, first: prev, second: r });
    seen.set(k, r);
  }
  return out;
}

// ---------------------------------------------------------------------------
// what stands out
// ---------------------------------------------------------------------------

const cad = (n) => new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD', maximumFractionDigits: 0 }).format(Math.round(n) || 0);
const md = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' }).replace(' ', '\u00a0');
const asOf = (list) => md(list.map((s) => s.asOf || s.end).sort().pop());
const cents = (n) => new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD' }).format(n || 0);

/**
 * Plain sentences, worst news first. Each carries the filter that proves it, so
 * a click shows the rows behind the claim.
 */
export function observations({ ledger, now, span, label, balances, doubles, rows, nameOf, labelOf, whole = true, bankMissing = false, avg = null, over = '', bills = [] }) {
  const out = [];
  const typ = ledger.typical;
  const monthly = span === 1;
  const add = (tone, title, text, filter) => out.push({ tone, title, text, filter });

  // income against the roof
  const rent = now.cats['essential:rent'] || 0;
  // Without the bank side there is no income to judge, and silence is not zero.
  if (bankMissing) { /* say nothing about income */ } else if (rent > 0 && now.earned < rent) {
    add('bad', now.earned < 1 ? 'Nothing earned, and the rent still came' : 'Your income did not cover the rent',
      now.earned < 1
        ? `No commission or pay landed in ${label}. ${cad(rent)} of rent went out anyway, on savings, other people or a card.`
        : `${cad(now.earned)} earned against ${cad(rent)} of rent, before you had eaten anything.`,
      { cat: 'essential:rent' });
  } else if (rent > 0 && now.earned > rent * 2) {
    add('good', 'Your income carried the rent', `${cad(now.earned)} earned, ${cad(rent)} of rent. That is how it is supposed to look.`, { cat: 'income' });
  }

  // rent twice in one month: the month looks worse than it was
  for (const b of monthly ? bills.filter((x) => x.category === 'essential:rent') : []) {
    const hits = rows.filter((r) => r.cat === b.category && nameOf(r.t) === b.name && r.amount < 0).sort((a, z) => a.date.localeCompare(z.date));
    if (hits.length === 2 && at(hits[1].date) - at(hits[0].date) > 14 * DAY) {
      add('warn', `Two rent payments landed in ${label.split(' ')[0]}`, `${cents(-hits[0].amount)} on ${md(hits[0].date)} and again on ${md(hits[1].date)}. The second looks like next month's, paid early.`, { cat: 'essential:rent' });
    }
  }

  // the category furthest above its usual level
  if (!whole) { /* half a month always looks thrifty */ } else if (monthly && typ.months >= 3) {
    const jump = Object.entries(now.cats)
      .filter(([c]) => /^(frivolous|business):/.test(c))
      .map(([c, v]) => ({ c, v, base: typ.cats[c] || 0, up: v - (typ.cats[c] || 0) }))
      .sort((a, b) => b.up - a.up)[0];
    if (jump && jump.up > 60 && jump.v > jump.base * 1.3) {
      const times = jump.base > 5 ? jump.v / jump.base : 0;
      const top = topMerchant(rows.filter((r) => r.cat === jump.c), nameOf, ledger);
      add('bad', `${labelOf(jump.c)} got away from you`,
        `${cad(jump.v)}, against ${cad(jump.base)} in an average month${times >= 1.6 ? `. That is ${times.toFixed(1)} times your usual` : ''}.`
        + (top ? ` ${top.name} took ${cad(top.total)} of it${top.count > 1 ? ` in ${top.count} charges` : ''}.` : ''),
        { cat: jump.c });
    }
    const w = now.groups.frivolous || 0, wb = typ.groups.frivolous || 0;
    if (wb > 100 && w < wb * 0.8) {
      add('good', 'Lifestyle spending came down', `${cad(w)} this month, ${cad(wb - w)} under your usual ${cad(wb)}. Do it again.`, { cat: 'frivolous' });
    }
  } else if (!monthly) {
    const top = Object.entries(now.cats).filter(([c]) => c.startsWith('frivolous:')).sort((a, b) => b[1] - a[1])[0];
    if (top && top[1] > 100) {
      add('warn', `${labelOf(top[0])} is your biggest lifestyle cost`,
        `${cad(top[1])} in ${label}${avg ? `, about ${cad(avg.cats[top[0]] || 0)} a month${over}` : ''}.`, { cat: top[0] });
    }
  }

  // transit he already pays for, against rides
  const rides = now.cats['frivolous:rideshare'] || 0, transit = now.cats['essential:transport'] || 0;
  if (whole && rides > 100 && !out.some((o) => o.filter?.cat === 'frivolous:rideshare')) {
    const n = rows.filter((r) => r.cat === 'frivolous:rideshare' && r.amount < 0).length;
    add('warn', `${n} rides, ${cad(rides)}`, transit > 5
      ? `You also paid ${cad(transit)} for transit. Each ride averaged ${cad(rides / n)}.`
      : `Each one averaged ${cad(rides / n)}.`, { cat: 'frivolous:rideshare' });
  }

  // paying for nothing
  const burn = (now.cats['essential:interest'] || 0) + (now.cats['essential:fees'] || 0);
  if (burn >= (monthly ? 10 : 60)) {
    const i = now.cats['essential:interest'] || 0;
    add('bad', `${cents(burn)} bought you nothing`,
      i > 1 ? `${cents(i)} of card and overdraft interest, ${cents(burn - i)} of bank fees. Clear the cards in full and most of this stops.`
        : 'All of it bank fees: monthly charges, bounced payments and wires.', { cats: ['essential:interest', 'essential:fees'] });
  }

  // debt against cash
  if (balances.cards.length && balances.bank.length && balances.owed > 50) {
    if (balances.net < 0) {
      add('bad', `You owe ${cad(-balances.net)} more than you hold`,
        `${cad(balances.cash)} in the bank on ${asOf(balances.bank)}, against ${cad(balances.owed)} on cards on ${asOf(balances.cards)}.`);
    } else if (balances.cash > balances.owed * 2) {
      add('good', 'Cash covers the cards', `${cad(balances.cash)} in the bank, ${cad(balances.owed)} owed. Pay them in full and keep the rest.`);
    }
  }

  for (const d of doubles.slice(0, 1)) {
    add('warn', 'Check this is not a double charge',
      `${d.name} charged ${cents(d.amount)} twice, ${d.first.date === d.second.date ? `both on ${md(d.first.date)}` : `on ${md(d.first.date)} and ${md(d.second.date)}`}. If only one was yours, ask for the other back.`,
      { q: d.name });
  }
  const order = { bad: 0, warn: 1, good: 2 };
  return out.map((o, i) => ({ ...o, i })).sort((a, b) => order[a.tone] - order[b.tone] || a.i - b.i).slice(0, 5);
}

export function topMerchant(rows, nameOf, ledger) {
  const by = new Map();
  for (const r of rows) {
    if (ledger && !ledger.placeOf(r)) continue;
    const n = nameOf(r.t);
    const c = by.get(n) || { name: n, total: 0, count: 0 };
    c.total -= ledger ? ledger.amountOf(r) : r.amount; c.count++;
    by.set(n, c);
  }
  return [...by.values()].sort((a, b) => b.total - a.total)[0] || null;
}
