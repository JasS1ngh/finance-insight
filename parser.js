// Geometry-aware bank statement parser.
// Reconstructs visual lines from y-coordinates and classifies amounts into the
// withdrawn / deposited / balance columns by their right edge, so debits and
// credits are read from layout rather than guessed from text order.
// Each statement is checked against itself: opening balance + net == closing balance.

const MONTHS = { jan:0,feb:1,mar:2,apr:3,may:4,jun:5,jul:6,aug:7,sep:8,oct:9,nov:10,dec:11 };
export const monthIdx = (n) => (n ? MONTHS[n.slice(0,3).toLowerCase()] : undefined);

const AMOUNT_RE = /^-?\$?-?\d[\d,]*\.\d{2}$/;
const AMOUNT_G  = /-?\$?-?\d[\d,]*\.\d{2}/g;

const parseNum = (s) => {
  const v = parseFloat(String(s).replace(/[$,\s]/g, ''));
  return Number.isFinite(v) ? v : null;
};

/** Group text items into visual lines by y coordinate.
 *  `bounds` clips to the table's x-range, dropping left-margin form codes and
 *  the right-hand marketing column that otherwise corrupt rows. */
export function buildLines(items, yTol = 2.5, bounds = null) {
  const rows = [];
  for (const it of items) {
    if (!it.str || !it.str.trim()) continue;
    const x = it.transform[4], y = it.transform[5], w = it.width || 0;
    if (bounds && (x < bounds.left || x + w > bounds.right)) continue;
    let row = rows.find((r) => Math.abs(r.y - y) <= yTol);
    if (!row) { row = { y, parts: [] }; rows.push(row); }
    row.parts.push({ x, right: x + w, str: it.str });
  }
  rows.sort((a, b) => b.y - a.y);
  for (const r of rows) r.parts.sort((a, b) => a.x - b.x);
  return rows.map((r) => ({
    y: r.y,
    parts: r.parts,
    text: r.parts.map((p) => p.str).join(' ').replace(/\s+/g, ' ').trim(),
  }));
}

/** Locate money columns via their header right-edges (amounts are right-aligned). */
export function findColumns(items) {
  const cols = {};
  for (const it of items) {
    const s = (it.str || '').trim();
    if (!s) continue;
    const left = it.transform[4];
    const right = left + (it.width || 0);
    // Scotiabank says "Withdrawn/Deposited", CIBC "Withdrawals ($)/Deposits ($)",
    // others "Debit/Credit" — match the stem so every dialect lands.
    if (/withdrawn|withdrawals?\s*\(\$?\)/i.test(s)) cols.debit = right;
    else if (/deposited|deposits?\s*\(\$?\)/i.test(s)) cols.credit = right;
    else if (/^balance\s*\(\$?\)$/i.test(s)) cols.balance = right;
    else if (/^amount\s*\(\$?\)$/i.test(s)) cols.amount = right;
    else if (/^(trans(action)?\s*)?date$/i.test(s)) cols.dateX = Math.min(cols.dateX ?? Infinity, left);
  }

  // Two-column layout: separate money-in and money-out columns.
  if (cols.debit != null && cols.credit != null) {
    cols.mode = 'inout';
    cols.left = (cols.dateX ?? 60) - 8;
    cols.right = (cols.balance ?? cols.credit) + 10;
    return cols;
  }
  // Credit-card layout: one Amount column, sign carried by the row itself.
  if (cols.amount != null) {
    cols.mode = 'single';
    cols.left = (cols.dateX ?? 20) - 8;
    cols.right = cols.amount + 14;
    return cols;
  }
  return null;
}

/** Statement date range.
 *  Primary: "Opening/Closing Balance on <Month D, YYYY>" — explicit years on both,
 *  so December→January rollovers resolve without guessing.
 *  Fallback: "Month D[, YYYY] to Month D, YYYY". */
export function parseStatementPeriod(text) {
  const open = text.match(/Opening\s+Balance\s+on\s+([A-Z][a-z]{2,8})\.?\s+(\d{1,2}),?\s*(\d{4})/i);
  const close = text.match(/Closing\s+Balance\s+on\s+([A-Z][a-z]{2,8})\.?\s+(\d{1,2}),?\s*(\d{4})/i);
  if (open && close) {
    const sM = monthIdx(open[1]), eM = monthIdx(close[1]);
    if (sM != null && eM != null) {
      const startYear = +open[3], endYear = +close[3];
      return { start: new Date(startYear, sM, +open[2]), end: new Date(endYear, eM, +close[2]), startYear, endYear };
    }
  }
  // "Aug 1 to Aug 31, 2025" (CIBC) and "Jun 16, 2026 - Jul 15, 2026" (Rogers).
  const m = text.match(/([A-Z][a-z]{2,8})\.?\s+(\d{1,2})(?:,?\s*(\d{4}))?\s*(?:to|[-–—])\s*([A-Z][a-z]{2,8})\.?\s+(\d{1,2}),?\s*(\d{4})/);
  if (!m) return null;
  const sM = monthIdx(m[1]), eM = monthIdx(m[4]);
  if (sM == null || eM == null) return null;
  const endYear = +m[6];
  const startYear = m[3] ? +m[3] : (sM > eM ? endYear - 1 : endYear);
  return { start: new Date(startYear, sM, +m[2]), end: new Date(endYear, eM, +m[5]), startYear, endYear };
}

/** Give a bare "Jun 25" the right calendar year using the statement period. */
export function resolveYear(month, day, period) {
  if (!period) {
    const now = new Date();
    let y = now.getFullYear();
    if (new Date(y, month, day) > now) y -= 1;
    return { year: y, ambiguous: true };
  }
  // Allow a small margin: statements can carry a few prior-period items.
  const pad = 45 * 864e5;
  for (const y of new Set([period.startYear, period.endYear])) {
    const d = new Date(y, month, day);
    if (d >= new Date(period.start.getTime() - pad) && d <= new Date(period.end.getTime() + pad)) {
      return { year: y, ambiguous: false };
    }
  }
  return { year: period.endYear, ambiguous: false };
}

const NOISE = /^(opening balance|closing balance|balance forward|total|subtotal|page \d|date\b|transactions\b|amounts\b|here'?s what happened|your .*account|continued)/i;

/** Card and account products we can name outright. Everything else falls back to
 *  "<Bank> chequing" / "<Bank> card", and finally to the file name. */
const PRODUCTS = [
  [/momentum/i, 'Momentum Visa'], [/scene\s*\+/i, 'Scene+ Visa'], [/passport/i, 'Passport Visa'],
  [/rogers bank/i, 'Rogers Mastercard'], [/aventura/i, 'Aventura Visa'], [/aeroplan/i, 'Aeroplan Visa'],
  [/avion/i, 'Avion Visa'], [/cobalt/i, 'Amex Cobalt'], [/pc financial|president'?s choice/i, 'PC Mastercard'],
  [/triangle/i, 'Triangle Mastercard'],
];
const BANKS = [
  [/rogersbank|rogers bank/i, 'Rogers Bank'], [/scotia/i, 'Scotiabank'], [/\bCIBC\b/, 'CIBC'],
  [/royal bank|\bRBC\b/, 'RBC'], [/toronto-dominion|\bTD Canada Trust\b/i, 'TD'],
  [/bank of montreal|\bBMO\b/, 'BMO'], [/tangerine/i, 'Tangerine'], [/national bank/i, 'National Bank'],
  [/american express|\bamex\b/i, 'Amex'], [/simplii/i, 'Simplii'], [/desjardins/i, 'Desjardins'],
];

/** Which account is this? Named by product, never by number: the account number
 *  is deliberately not read, stored or shown anywhere. */
export function identifyAccount(text, mode) {
  // Near the top only: statements advertise the bank's OTHER cards further down.
  const head = text.slice(0, 2600);
  // Earliest mention wins: the bank prints its own name before any bill payment
  // that happens to name a different one.
  const firstOf = (list, str) => list
    .map(([re, name]) => ({ name, at: str.search(re) }))
    .filter((x) => x.at >= 0).sort((a, b) => a.at - b.at)[0]?.name || null;
  const bank = firstOf(BANKS, head) || firstOf(BANKS, text);
  if (mode === 'single') {
    const product = firstOf(PRODUCTS, head);
    return { kind: 'card', bank, name: product || (bank ? `${bank} card` : null) };
  }
  const type = /savings account summary/i.test(head) ? 'savings' : 'chequing';
  return { kind: 'bank', bank, name: bank ? `${bank} ${type}` : null };
}

/** The summary box on a card statement: owed before, owed now, the limit, the
 *  purchase rate and the due date. The bank prints all of it, so read it. */
export function cardSummary(pages) {
  const money = (s) => {
    const m = s.match(/(-?)\s*\$\s*(-?)([\d,]+\.\d{2})(?:\s*(CR|-)(?=\s|$))?/);
    if (!m) return null;
    const v = parseFloat(m[3].replace(/,/g, ''));
    return m[1] || m[2] || m[4] ? -v : v;
  };
  const lines = buildLines((pages[0] || { items: [] }).items, 2.5);
  const after = (re) => {
    for (const l of lines) {
      const m = re.exec(l.text);
      const v = m && money(l.text.slice(m.index + m[0].length));
      if (v != null) return v;
    }
    return null;
  };
  const all = lines.map((l) => l.text).join('\n');
  const rate = all.match(/purchases\s+(\d{1,2}\.\d{2})\s*%/i);
  const due = all.match(/payment due date\s+([A-Z][a-z]{2,8})\.?\s+(\d{1,2}),?\s*(\d{4})/i);
  const dueMonth = due ? monthIdx(due[1]) : null;
  return {
    opening: after(/previous balance[^$]*?(?=-?\s*\$)/i),
    closing: after(/account balance\s*=/i) ?? after(/new balance\s*=?/i),
    limit: after(/credit limit/i),
    minimum: after(/minimum payment/i),
    rate: rate ? +rate[1] : null,
    due: dueMonth == null ? null
      : `${due[3]}-${String(dueMonth + 1).padStart(2, '0')}-${String(+due[2]).padStart(2, '0')}`,
  };
}

/** Boilerplate that trails a real description on card statements. Trimmed from
 *  the END of a description rather than dropping the whole row. */
const TRAILING_NOISE = [
  /\s*interest rate chart\b.*$/i,
  /\s*balance\s+interest\s+rate\b.*$/i,
  /\s*annual\s+interest\s+rate\b.*$/i,
  /\s*amount\s+new\s+due\s+balance\b.*$/i,
  /\s*p\.?o\.?\s*box\s+\d+.*$/i,
  /\s*minimum\s+payment\b.*$/i,
  /\s*payment\s+due\s+date\b.*$/i,
  /\s*credit\s+limit\b.*$/i,
  /\s*available\s+credit\b.*$/i,
];
const trimTrailingNoise = (d) => {
  let out = String(d || '');
  for (const re of TRAILING_NOISE) out = out.replace(re, '');
  return out.replace(/\s+/g, ' ').trim();
};

/**
 * Parse one statement's pages.
 * @param {Array<{items:Array}>} pages raw pdf.js text content per page
 * @returns {{transactions:Array, period:Object|null, meta:Object}}
 */
export function parseStatement(pages, sourceName = '') {
  const allText = pages.map((p) => p.items.map((i) => i.str).join(' ')).join('\n');
  const period = parseStatementPeriod(allText);

  const transactions = [];
  let cols = null, current = null, lastDate = null;
  let opening = null, closing = null;
  // If this statement marks credits with a minus anywhere, trust the minus and
  // never guess from words: "Klarna payment" is a purchase, not money back.
  const signed = pages.some((p) => p.items.some((i) =>
    /^(-\$?[\d,]+\.\d{2}|\$?[\d,]+\.\d{2}-)$/.test((i.str || '').trim())
    || ((i.str || '').trim() === '-' && i.transform[4] > 340 && i.transform[4] < 370)));

  const push = () => {
    if (current && current.description && current.amount !== 0) transactions.push(current);
    current = null;
  };

  for (const page of pages) {
    const found = findColumns(page.items);
    if (found) cols = found;

    for (const line of buildLines(page.items, 2.5, cols)) {
      const t = line.text;
      if (!t || t.length < 2) continue;

      const bal = /(opening|closing) balance/i.exec(t);
      if (bal) {
        const nums = t.match(AMOUNT_G);
        if (nums) {
          const v = parseNum(nums[nums.length - 1]);
          if (/opening/i.test(bal[1])) { if (opening == null) opening = v; } else closing = v;
        }
        push();
        continue;
      }
      if (NOISE.test(t)) { push(); continue; }
      if (!cols) continue;

      let debit = null, credit = null, balance = null;
      if (cols.mode === 'single') {
        // Credit card: one Amount column. A trailing/leading minus or a CR
        // marker means money came back to the card (payment, refund, reversal).
        line.parts.forEach((p, i) => {
          const raw = p.str.trim();
          if (!AMOUNT_RE.test(raw.replace(/-$/, ''))) return;
          if (Math.abs(p.right - cols.amount) > 14) return;
          const v = Math.abs(parseNum(raw.replace(/-$/, '')));
          // Scotia prints the minus as its OWN word after the amount ("x.xx" "-").
          // Reading only the amount's text turned every refund into a purchase.
          const next = line.parts[i + 1];
          const tail = next && next.x - p.right < 6 ? next.str.trim() : '';
          const isCredit = /^-/.test(raw) || /-$/.test(raw) || /^(-|CR)$/i.test(tail) || /\bCR\b/.test(t)
            || (!signed && /payment|thank you|refund|reversal|credit voucher/i.test(t));
          if (isCredit) credit = v; else debit = v;
        });
      } else {
        for (const p of line.parts) {
          const s = p.str.trim();
          if (!AMOUNT_RE.test(s)) continue;
          const v = parseNum(s);
          const near = (target) => target != null && Math.abs(p.right - target) <= 6;
          if (near(cols.debit)) debit = v;
          else if (near(cols.credit)) credit = v;
          else if (near(cols.balance)) balance = v;
        }
      }

      const dm = t.match(/\b([A-Z][a-z]{2})\.?\s+(\d{1,2})\b/);
      const hasDate = !!dm && monthIdx(dm[1]) != null && t.indexOf(dm[0]) <= 12;
      const isMoneyRow = (debit != null || credit != null)
        && (cols.mode !== 'single' || hasDate);

      if (isMoneyRow) {
        push();
        let dateStr = lastDate, ambiguous = !lastDate;
        if (hasDate) {
          const mo = monthIdx(dm[1]), day = +dm[2];
          const r = resolveYear(mo, day, period);
          dateStr = `${r.year}-${String(mo + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
          lastDate = dateStr;
          ambiguous = r.ambiguous;
        }
        let desc = (hasDate ? t.slice(t.indexOf(dm[0]) + dm[0].length) : t)
          .replace(AMOUNT_G, ' ').replace(/\s+/g, ' ').trim();
        // A card row starts "Jun 20  Jun 22  MERCHANT" — drop the posting date too.
        // Keep it, though: a charge can post weeks after it happened, and the
        // POSTING date is what decides which statement it belongs to.
        let posted = null;
        if (cols.mode === 'single') {
          const pm = desc.match(/^([A-Z][a-z]{2})\.?\s+(\d{1,2})\s+/);
          const pMonth = pm ? monthIdx(pm[1]) : null;
          if (pMonth != null) {
            const r = resolveYear(pMonth, +pm[2], period);
            posted = `${r.year}-${String(pMonth + 1).padStart(2, '0')}-${String(+pm[2]).padStart(2, '0')}`;
            desc = desc.slice(pm[0].length).trim();
          }
        }

        if (cols.mode === 'single' && period && dateStr) {
          const d = new Date((posted || dateStr) + 'T00:00:00');
          if (d > new Date(period.end.getTime() + 3 * 864e5) ||
              d < new Date(period.start.getTime() - 40 * 864e5)) { current = null; continue; }
        }
        current = {
          date: dateStr || new Date().toISOString().split('T')[0],
          description: desc,
          amount: credit != null ? credit : -debit,
          balance,
          posted,
          account: sourceName || 'Statement',
          dateAmbiguous: ambiguous,
          dateNote: ambiguous ? 'Could not determine the year from this statement' : null,
          _y: line.y,
        };
      } else if (current && cols.mode !== 'single' && current._y - line.y < 26) {
        // A bank row wraps onto the next line or two. Anything further down is
        // page furniture, which used to end up inside descriptions.
        const extra = t.replace(AMOUNT_G, ' ').replace(/\s+/g, ' ').trim();
        if (extra && extra.length > 2 && !/^[\d\s\-|]+$/.test(extra)) {
          current.description = `${current.description} ${extra}`.trim();
          current._y = line.y;
        }
      }
    }
    push();
  }
  push();

  for (const t of transactions) {
    delete t._y;
    t.description = trimTrailingNoise(t.description)
      .replace(/\s{2,}/g, ' ').replace(/^[-|\s]+/, '').trim() || 'Transaction';
  }

  // Reconciliation check — surfaced to the user so a bad parse can't pass silently.
  // Bank: opening + net = closing. Card: owed before + charges - credits = owed now.
  const mode = cols && cols.mode;
  const account = identifyAccount(allText, mode);
  const card = mode === 'single' ? cardSummary(pages) : null;
  if (card) { opening = card.opening; closing = card.closing; }
  let reconciled = null;
  if (opening != null && closing != null) {
    const net = transactions.reduce((s, t) => s + t.amount, 0);
    reconciled = Math.abs((card ? opening - net : opening + net) - closing) <= 0.02;
  }
  if (account.name) for (const t of transactions) t.account = account.name;

  return { transactions, period, account, card,
    meta: { opening, closing, reconciled, hasColumns: !!cols, mode } };
}
