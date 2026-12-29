// Recurring-payment detection.
//
// Works purely from transaction history — no merchant database, no network.
// A charge counts as recurring when the SAME merchant is billed on a REGULAR
// cadence for a STABLE amount. All three must hold: two out of three is how you
// end up calling a fortnightly grocery shop a subscription.

const DAY = 864e5;

/**
 * The reference "now" for recency. Anchored to the latest transaction in the
 * data, not the wall clock: a subscription is "stopped" only if it lapsed
 * BEFORE the statements end, not because the user hasn't imported this month's
 * yet. Falls back to real today when there is no data.
 */
function dataNow(transactions) {
  let max = '';
  for (const t of transactions) if (t.date > max) max = t.date;
  return max ? new Date(`${max}T00:00:00`) : new Date();
}

/** Transaction-type noise that banks bolt onto the front of a description. */
const PREFIXES = [
  'point of sale purchase', 'visa debit retail purchase', 'visa debit purchase',
  'retail purchase', 'pre-authorized payment', 'preauthorized payment',
  'pre-authorized debit', 'recurring payment', 'mb-bill payment', 'bill payment',
  'mb-transfer to', 'mb-transfer', 'internet banking', 'online banking',
  'misc. payment', 'misc payment', 'comm. payroll', 'service charge',
  'electronic funds transfer', 'automatic payment', 'direct debit', 'debit memo',
];

/**
 * Descriptions that name a MECHANISM rather than a merchant. Sixty-six Interac
 * transfers to sixty-six different people share one description, so they can
 * never be a single recurring bill — but the money is real, so instead of
 * discarding them they are reported separately as FLOWS.
 */
const FLOW_FAMILIES = [
  { id: 'interac', label: 'Interac e-transfers', test: /interac|\be[- ]?transfer\b/ },
  { id: 'atm',     label: 'ATM cash',            test: /^abm\b|^atm\b|cash withdrawal/ },
  { id: 'cheque',  label: 'Cheques',             test: /^cheque\b|^check\b/ },
  { id: 'branch',  label: 'Branch transfers',    test: /^br transfer|branch transfer|internal transfer/ },
];
const flowFamily = (key) => FLOW_FAMILIES.find((f) => f.test.test(key)) || null;

/** Interest is the price of borrowing — always worth its own line. */
const INTEREST = /interest/i;

/** Trailing location noise: province codes and the odd stray letter. */
const PROVINCES = /^(on|bc|ab|qc|ns|nb|mb|sk|pe|nl|yt|nt|nu|onca|bcca|abca|qcca)$/;

/**
 * Reduce a bank description to a stable merchant identity.
 * "Point of sale purchase Opos Remitly* A1b2c Vancouver BCCA" -> "remitly vancouver"
 */
export function merchantKey(description) {
  let s = String(description || '').toLowerCase();
  for (const p of PREFIXES) {
    if (s.startsWith(p)) { s = s.slice(p.length); break; }
  }
  const tokens = s
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    // reference numbers, store codes, anything carrying a digit
    .filter((t) => !/\d/.test(t))
    .filter((t) => t.length > 1)
    .filter((t) => !PROVINCES.test(t));
  return tokens.slice(0, 4).join(' ');
}

const median = (xs) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Cadence buckets, in days, with the tolerance we allow around each. */
const CADENCES = [
  { id: 'weekly',     label: 'Weekly',       days: 7,     tol: 2,  perMonth: 30.44 / 7 },
  { id: 'biweekly',   label: 'Every 2 wks',  days: 14,    tol: 3,  perMonth: 30.44 / 14 },
  { id: 'monthly',    label: 'Monthly',      days: 30.44, tol: 6,  perMonth: 1 },
  { id: 'bimonthly',  label: 'Every 2 mo',   days: 61,    tol: 9,  perMonth: 0.5 },
  { id: 'quarterly',  label: 'Quarterly',    days: 91,    tol: 18, perMonth: 1 / 3 },
  { id: 'semiannual', label: 'Twice a year', days: 182,   tol: 25, perMonth: 1 / 6 },
  { id: 'annual',     label: 'Yearly',       days: 365,   tol: 40, perMonth: 1 / 12 },
];

const classify = (gap) => CADENCES.find((c) => Math.abs(gap - c.days) <= c.tol) || null;
const monthKey = (d) => d.slice(0, 7);

/** Months from first to last inclusive, so we can ask "did it bill most months?" */
function monthsBetween(firstISO, lastISO) {
  const [fy, fm] = firstISO.split('-').map(Number);
  const [ly, lm] = lastISO.split('-').map(Number);
  return (ly - fy) * 12 + (lm - fm) + 1;
}

/** Same calendar day, next month — clamped for short months. */
function addMonth(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const target = new Date(Date.UTC(y, m, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return target.toISOString().split('T')[0];
}

/**
 * @param {Array} transactions  every transaction, any period
 * @param {object} opts
 * @param {(t:any)=>string} opts.categoryOf
 * @param {Date}  [opts.now]
 */
export function findRecurring(transactions, opts = {}) {
  const categoryOf = opts.categoryOf || (() => 'uncategorized');
  const now = opts.now || dataNow(transactions);

  const groups = new Map();
  for (const t of transactions) {
    const amt = Number(t.amount) || 0;
    if (!amt) continue;
    const key = merchantKey(t.description);
    if (!key || flowFamily(key)) continue;
    const id = `${key}|${amt > 0 ? 'in' : 'out'}`;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(t);
  }

  const found = [];
  for (const [id, rows] of groups) {
    if (rows.length < 3) continue;
    rows.sort((a, b) => a.date.localeCompare(b.date));

    // Same-day charges are one billing event; otherwise they read as 0-day gaps.
    const byDay = [];
    for (const r of rows) {
      const last = byDay[byDay.length - 1];
      if (last && last.date === r.date) last.amount += Number(r.amount) || 0;
      else byDay.push({ date: r.date, amount: Number(r.amount) || 0, description: r.description });
    }
    if (byDay.length < 3) continue;

    const first = byDay[0].date, last = byDay[byDay.length - 1];
    const times = byDay.map((r) => new Date(`${r.date}T00:00:00`).getTime());
    const gaps = times.slice(1).map((t, i) => (t - times[i]) / DAY);
    const amounts = byDay.map((r) => Math.abs(r.amount));
    const medAmt = median(amounts);
    if (medAmt <= 0) continue;

    // Amount stability decides FIXED vs VARIABLE, not whether it counts at all.
    const absDev = median(amounts.map((a) => Math.abs(a - medAmt)));
    const isFixed = absDev / medAmt <= 0.15 || absDev <= 1.5;

    // --- signal A: does it bill in most calendar months? (best for monthly bills,
    //     which drift by a few days and would otherwise fail a gap test)
    const span = monthsBetween(first, last.date);
    const covered = new Set(byDay.map((r) => monthKey(r.date))).size;
    const coverage = span > 0 ? covered / span : 0;
    // A monthly bill arrives about once a month. Several hits per month means
    // it is a spending habit at one merchant, not a subscription. A little slack
    // above 1 covers bills people split into two payments a month.
    const perMonth = byDay.length / Math.max(1, covered);
    const monthlyByCoverage = covered >= 3 && span >= 3 && coverage >= 0.7 && perMonth <= 2.2;

    // --- signal B: a consistent gap (catches weekly, quarterly, annual)
    const medGap = median(gaps);
    const cad = classify(medGap);
    // Long cadences have few samples and more drift, so ask a little less of them.
    const need = cad && cad.days >= 61 ? 0.5 : 0.6;
    const onBeat = cad ? gaps.filter((g) => Math.abs(g - cad.days) <= cad.tol).length / gaps.length : 0;
    const gapRecurring = !!cad && onBeat >= need;

    let cadence;
    if (monthlyByCoverage && (!cad || cad.id === 'monthly' || !gapRecurring)) {
      cadence = CADENCES.find((c) => c.id === 'monthly');
    } else if (gapRecurring) {
      cadence = cad;
    } else {
      continue;
    }

    // Completeness: a real subscription bills about as often as its cadence says.
    // Without this, two charges a fortnight apart plus one stray two months later
    // scores 2-of-3 "on beat" and masquerades as fortnightly.
    const spanDays = (times[times.length - 1] - times[0]) / DAY;
    const expected = spanDays / cadence.days + 1;
    if (byDay.length / expected < 0.7) continue;

    // A variable-amount charge needs more evidence than a fixed one.
    if (!isFixed && !(byDay.length >= 4 && monthlyByCoverage)) continue;

    const regularity = cadence.id === 'monthly' && monthlyByCoverage
      ? Math.max(coverage, onBeat) : onBeat;

    // For variable bills the useful number is what it actually costs per month.
    const total = amounts.reduce((a, b) => a + b, 0);
    const monthlyCost = isFixed ? medAmt * cadence.perMonth : total / Math.max(1, span);

    const nextDate = cadence.id === 'monthly'
      ? addMonth(last.date)
      : new Date(times[times.length - 1] + cadence.days * DAY).toISOString().split('T')[0];
    const overdueBy = (now.getTime() - new Date(`${nextDate}T00:00:00`).getTime()) / DAY;
    const status = overdueBy > cadence.days + cadence.tol ? 'ended'
      : overdueBy > cadence.tol ? 'late' : 'active';

    const priorMed = median(amounts.slice(0, -1));
    const lastAmt = Math.abs(last.amount);
    const changePct = priorMed > 0 ? ((lastAmt - priorMed) / priorMed) * 100 : 0;
    const priceChanged = isFixed && Math.abs(changePct) >= 5 && Math.abs(lastAmt - priorMed) >= 1;

    found.push({
      id,
      name: pickName(byDay),
      kind: isFixed ? 'fixed' : 'variable',
      direction: rows[0].amount > 0 ? 'in' : 'out',
      category: categoryOf(rows[rows.length - 1]),
      cadence: cadence.id,
      cadenceLabel: cadence.label,
      amount: medAmt,
      low: Math.min(...amounts),
      high: Math.max(...amounts),
      lastAmount: lastAmt,
      monthlyCost,
      yearlyCost: monthlyCost * 12,
      occurrences: byDay.length,
      firstDate: first,
      lastDate: last.date,
      nextDate,
      status,
      regularity,
      coverage,
      priceChanged,
      changePct,
      dates: byDay.map((r) => r.date),
      amounts,
    });
  }

  return found.sort((a, b) => b.monthlyCost - a.monthlyCost);
}

/** Longest common-looking label: prefer the most frequently seen raw description. */
function pickName(rows) {
  const counts = new Map();
  for (const r of rows) {
    const clean = String(r.description || '').replace(/\s+/g, ' ').trim();
    counts.set(clean, (counts.get(clean) || 0) + 1);
  }
  let best = '', bestN = -1;
  for (const [k, n] of counts) {
    // tie-break on the shorter label: it usually has fewer reference numbers
    if (n > bestN || (n === bestN && k.length < best.length)) { best = k; bestN = n; }
  }
  return best;
}

/**
 * Money moving through generic mechanisms — e-transfers, ATM, cheques. Reported
 * as an aggregate per month rather than pretending it is one merchant.
 */
export function findFlows(transactions, opts = {}) {
  const now = opts.now || dataNow(transactions);
  const buckets = new Map();
  for (const t of transactions) {
    const amt = Number(t.amount) || 0;
    if (!amt) continue;
    const fam = flowFamily(merchantKey(t.description));
    if (!fam) continue;
    const id = `${fam.id}|${amt > 0 ? 'in' : 'out'}`;
    if (!buckets.has(id)) buckets.set(id, { id, family: fam.id, label: fam.label,
      direction: amt > 0 ? 'in' : 'out', rows: [] });
    buckets.get(id).rows.push(t);
  }

  const out = [];
  for (const b of buckets.values()) {
    if (b.rows.length < 3) continue;
    b.rows.sort((a, c) => a.date.localeCompare(c.date));
    const first = b.rows[0].date, last = b.rows[b.rows.length - 1].date;
    const span = monthsBetween(first, last);
    if (span < 2) continue;
    const amounts = b.rows.map((r) => Math.abs(Number(r.amount) || 0));
    const total = amounts.reduce((x, y) => x + y, 0);
    const monthsSeen = new Set(b.rows.map((r) => monthKey(r.date))).size;
    const staleDays = (now.getTime() - new Date(`${last}T00:00:00`).getTime()) / DAY;
    out.push({
      ...b, rows: undefined,
      count: b.rows.length,
      total,
      monthlyAvg: total / Math.max(1, span),
      perMonth: b.rows.length / Math.max(1, monthsSeen),
      typical: median(amounts),
      low: Math.min(...amounts), high: Math.max(...amounts),
      firstDate: first, lastDate: last, months: span,
      status: staleDays > 75 ? 'ended' : 'active',
    });
  }
  return out.sort((a, b2) => b2.monthlyAvg - a.monthlyAvg);
}

/** Interest charged (and earned), which people rarely notice adding up. */
export function findInterest(transactions) {
  const rows = transactions.filter((t) => INTEREST.test(t.description || ''));
  const side = (sign) => {
    const rs = rows.filter((t) => (sign > 0 ? Number(t.amount) > 0 : Number(t.amount) < 0));
    if (!rs.length) return null;
    rs.sort((a, b) => a.date.localeCompare(b.date));
    const total = rs.reduce((s2, t) => s2 + Math.abs(Number(t.amount) || 0), 0);
    const span = monthsBetween(rs[0].date, rs[rs.length - 1].date);
    return {
      total, count: rs.length, months: span,
      monthly: total / Math.max(1, span),
      firstDate: rs[0].date, lastDate: rs[rs.length - 1].date,
      biggest: rs.reduce((a, b3) => (Math.abs(b3.amount) > Math.abs(a.amount) ? b3 : a)),
      items: rs.map((t) => ({ date: t.date, description: t.description, amount: Number(t.amount) })),
    };
  };
  return { charged: side(-1), earned: side(1) };
}

// ---------------------------------------------------------------------------
// bills: the regular payments a person would actually list
// ---------------------------------------------------------------------------

/** Categories where a repeating charge is a commitment, not a habit. */
const BILL = /^(essential:(rent|car|phone|utilities)|insurance:|frivolous:(apps|wellness)|business:(tools|licence)|giving:)/;
/** Of those, the ones whose amount may move from month to month. */
const VARIES = /^(essential:(rent|phone|utilities)|insurance:)/;

/**
 * Regular bills, by clean merchant name. One company can bill you for more than
 * one thing (two phone lines, a membership and a licence), so charges are first
 * separated by amount: $90 and $105 every month are two bills, not one bill that
 * cannot make up its mind.
 *
 * @param {Array} rows [{date, amount, name, cat, account}] money out only is considered
 * @param {(account:string)=>string|null} opts.seenUntil last day statements cover
 *   for an account. Without it, a bill paid from an account whose newest statement
 *   has not been imported yet would be called late, and it is not.
 */
export function findBills(rows, opts = {}) {
  const end = opts.now || dataNow(rows);
  const byName = new Map();
  for (const r of rows) {
    if (r.amount >= 0 || !BILL.test(r.cat)) continue;
    const k = `${r.name}|${r.cat}`;
    if (!byName.has(k)) byName.set(k, []);
    byName.get(k).push(r);
  }

  const out = [];
  for (const [key, group] of byName) {
    const [name, cat] = key.split('|');
    const found = [];
    for (const whole of clusters(group)) {
      const c = latestRun(whole);
      const seen = opts.seenUntil?.(c[c.length - 1].account);
      const now = seen ? new Date(Math.min(end, new Date(`${seen}T00:00:00`))) : end;
      const [hit] = findRecurring(
        c.map((r, i) => ({ id: i, date: r.date, amount: r.amount, description: 'bill' })), { now });
      if (!hit || (hit.kind !== 'fixed' && !VARIES.test(cat))) continue;
      const day = +hit.nextDate.slice(8); // one source for the day and the next date. An average breaks on a bill that drifts from the 30th to the 2nd
      // The current price is what matters, not the median of two years of it.
      // Metered bills are never the same twice, so those take the average.
      const recent = c.slice(-5).map((r) => -r.amount);
      const amount = cat === 'essential:utilities' ? recent.reduce((a, b) => a + b, 0) / recent.length : median(recent);
      const perMonth = hit.cadence === 'monthly' ? 1 : hit.monthlyCost / hit.amount;
      out.push(found[found.push({ ...hit, id: `${name}|${Math.round(amount * 100)}`, name, category: cat, day, account: c[c.length - 1].account,
        amount, monthlyCost: amount * perMonth, yearlyCost: amount * perMonth * 12 }) - 1]);
    }
    if (found.length > 1) found.forEach((f) => { f.detail = `${ordinal(Math.round(f.day))} of the month`; });
  }
  return out.sort((a, b) => b.monthlyCost - a.monthlyCost);
}

const ordinal = (n) => `${n}${n % 100 > 10 && n % 100 < 14 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th')}`;

/** Only the current stretch: a policy that lapsed and restarted is a new start. */
function latestRun(rows) {
  let from = 0;
  for (let i = 1; i < rows.length; i++) if ((new Date(rows[i].date) - new Date(rows[i - 1].date)) / DAY > 200 && rows.length - i >= 3) from = i;
  return rows.slice(from);
}

/** Split one merchant's charges into separate bills by amount. */
function clusters(rows) {
  const sorted = [...rows].sort((a, b) => a.amount - b.amount).reverse(); // smallest charge first
  const parts = [];
  for (const r of sorted) {
    const last = parts[parts.length - 1];
    const prev = last && -last[last.length - 1].amount;
    if (last && (-r.amount <= prev * 1.12 || -r.amount - prev < 1)) last.push(r);
    else parts.push([r]);
  }
  for (const p of parts) p.sort((a, b) => a.date.localeCompare(b.date));

  // Two amounts always taken within a day of each other are one bill in two lines.
  for (let i = 0; i < parts.length; i++) {
    for (let j = i + 1; j < parts.length; j++) {
      const [a, b] = [parts[i], parts[j]];
      if (a.length < 3 || b.length < 3) continue;
      const paired = a.filter((x) => b.some((y) => Math.abs(new Date(x.date) - new Date(y.date)) <= DAY));
      if (paired.length >= 0.8 * Math.max(a.length, b.length)) {
        const used = new Set();
        parts[i] = a.map((x) => {
          const y = b.find((z) => !used.has(z) && Math.abs(new Date(x.date) - new Date(z.date)) <= DAY);
          if (y) used.add(y);
          return { ...x, amount: x.amount + (y ? y.amount : 0) };
        });
        parts.splice(j--, 1);
      }
    }
  }
  // One amount that stops where the next begins is a price change, not a new bill.
  parts.sort((a, b) => a[0].date.localeCompare(b[0].date));
  for (let i = 0; i < parts.length - 1; i++) {
    const [a, b] = [parts[i], parts[i + 1]];
    const ratio = b[0].amount / a[a.length - 1].amount;
    const gap = (new Date(b[0].date) - new Date(a[a.length - 1].date)) / DAY;
    if (a[a.length - 1].date < b[0].date && gap < 45 && ratio < 1.4 && ratio > 0.7) { parts[i] = [...a, ...b]; parts.splice(i-- + 1, 1); }
  }
  return parts;
}

/** Totals for the summary line. */
export function recurringTotals(items) {
  const out = items.filter((i) => i.direction === 'out' && i.status !== 'ended');
  const inn = items.filter((i) => i.direction === 'in' && i.status !== 'ended');
  return {
    monthlyOut: out.reduce((s, i) => s + i.monthlyCost, 0),
    yearlyOut: out.reduce((s, i) => s + i.yearlyCost, 0),
    monthlyIn: inn.reduce((s, i) => s + i.monthlyCost, 0),
    countOut: out.length,
    countIn: inn.length,
    ended: items.filter((i) => i.status === 'ended').length,
  };
}
