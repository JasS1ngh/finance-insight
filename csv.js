// Content-inference CSV parser. Banks export CSV with wildly different (or
// missing) headers — TD and CIBC are headerless, RBC calls columns "Description 1"
// and "CAD$". Rather than match names, this reads what each COLUMN contains
// (dates? money? text?) so a CSV from almost any bank just works.

const MONTHS = { jan:0,feb:1,mar:2,apr:3,may:4,jun:5,jul:6,aug:7,sep:8,oct:9,nov:10,dec:11 };
const pad = (n) => String(n).padStart(2, '0');
const iso = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`;

/** Parse a date cell to ISO, or null if it isn't a date. Handles the common
 *  bank shapes; for ambiguous dd/mm vs mm/dd it assumes mm/dd unless the first
 *  number is clearly > 12. */
export function parseDate(s) {
  if (s == null) return null;
  const v = String(s).trim();
  if (!v) return null;
  let m;
  if ((m = v.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/))) {            // YYYY-MM-DD
    const y = +m[1], mo = +m[2], d = +m[3];
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) return iso(y, mo - 1, d);
  }
  if ((m = v.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/))) {          // M/D/Y or D/M/Y
    let a = +m[1], b = +m[2], y = +m[3];
    if (y < 100) y += 2000;
    let mo = a, d = b;
    if (a > 12 && b <= 12) { mo = b; d = a; }                             // clearly D/M
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) return iso(y, mo - 1, d);
  }
  if ((m = v.match(/^([A-Za-z]{3,})\.?\s+(\d{1,2}),?\s+(\d{4})$/))) {      // Mon DD, YYYY
    const mo = MONTHS[m[1].slice(0, 3).toLowerCase()];
    if (mo != null) return iso(+m[3], mo, +m[2]);
  }
  if ((m = v.match(/^(\d{1,2})\s+([A-Za-z]{3,})\.?\s+(\d{4})$/))) {        // DD Mon YYYY
    const mo = MONTHS[m[2].slice(0, 3).toLowerCase()];
    if (mo != null) return iso(+m[3], mo, +m[1]);
  }
  return null;
}

/** Parse a money cell to a number, or null if it isn't money-shaped. Empty is
 *  null (an empty debit/credit cell), not 0. */
export function parseMoney(s) {
  if (s == null) return null;
  let v = String(s).trim();
  if (!v) return null;
  let neg = false;
  if (/^\(.*\)$/.test(v)) { neg = true; v = v.slice(1, -1); }             // (123.45) = -123.45
  if (/-\s*$/.test(v)) { neg = true; }                                     // trailing minus
  v = v.replace(/[$£€\s,]/g, '').replace(/-/g, (neg ? '' : '-'));
  if (!/^-?\d*\.?\d+$/.test(v)) return null;
  const n = parseFloat(v);
  if (!Number.isFinite(n)) return null;
  return neg ? -Math.abs(n) : n;
}

const rate = (cells, pred) => {
  const nonEmpty = cells.filter((c) => String(c ?? '').trim() !== '');
  if (!nonEmpty.length) return 0;
  return nonEmpty.filter(pred).length / nonEmpty.length;
};
const filledRate = (cells) => cells.filter((c) => String(c ?? '').trim() !== '').length / (cells.length || 1);

/**
 * @param {string[][]} matrix rows of string cells (Papa.parse with header:false)
 * @returns {{date, description, amount, balance}[]}
 */
export function inferTransactions(matrix) {
  let rows = (matrix || []).filter((r) => r.some((c) => String(c ?? '').trim() !== ''));
  if (rows.length < 1) return [];

  // Header detection: a header row contains no date cell. If row 0 has no date
  // but later rows do, drop row 0.
  const hasDate = (r) => r.some((c) => parseDate(c));
  if (!hasDate(rows[0]) && rows.slice(1).some(hasDate)) rows = rows.slice(1);

  const nCols = Math.max(...rows.map((r) => r.length));
  const col = (i) => rows.map((r) => r[i]);

  // Column profiles.
  const prof = [];
  for (let i = 0; i < nCols; i++) {
    const cells = col(i);
    prof.push({
      i,
      dateRate: rate(cells, (c) => parseDate(c)),
      numRate: rate(cells, (c) => parseMoney(c) != null),
      filled: filledRate(cells),
      avgLen: cells.reduce((s, c) => s + String(c ?? '').trim().length, 0) / cells.length,
    });
  }

  const dateCol = prof.filter((p) => p.dateRate >= 0.6).sort((a, b) => b.dateRate - a.dateRate)[0];
  if (!dateCol) return [];                                                 // no date column → not a transaction CSV

  const numCols = prof.filter((p) => p.i !== dateCol.i && p.numRate >= 0.6);
  // Description = the non-numeric, non-date column with the most text.
  const descCol = prof
    .filter((p) => p.i !== dateCol.i && p.numRate < 0.6)
    .sort((a, b) => b.avgLen - a.avgLen)[0];

  // Decide how amount is encoded.
  let amountFn;
  if (numCols.length === 1) {
    amountFn = (r) => parseMoney(r[numCols[0].i]) || 0;                    // one signed amount column
  } else if (numCols.length >= 2) {
    // Look for a debit/credit PAIR: two columns where, per row, exactly one is
    // filled. Bank convention is debit (out) then credit (in), left to right.
    let pair = null;
    for (let a = 0; a < numCols.length && !pair; a++)
      for (let b = a + 1; b < numCols.length; b++) {
        const ca = col(numCols[a].i), cb = col(numCols[b].i);
        let xor = 0, both = 0;
        for (let r = 0; r < rows.length; r++) {
          const fa = parseMoney(ca[r]) != null, fb = parseMoney(cb[r]) != null;
          if (fa !== fb) xor++; else if (fa && fb) both++;
        }
        if (xor / rows.length >= 0.7 && both / rows.length < 0.2) {
          pair = numCols[a].i < numCols[b].i ? [numCols[a].i, numCols[b].i] : [numCols[b].i, numCols[a].i];
        }
      }
    if (pair) {
      const [debit, credit] = pair;
      amountFn = (r) => (Math.abs(parseMoney(r[credit]) || 0)) - (Math.abs(parseMoney(r[debit]) || 0));
    } else {
      // Two always-filled numeric cols = amount + running balance. Balance is the
      // one that changes gradually and keeps its sign; amount is the other. Pick
      // the column with the most sign changes as the amount.
      const signChanges = (i) => {
        const vals = col(i).map(parseMoney).filter((n) => n != null);
        let c = 0; for (let k = 1; k < vals.length; k++) if (Math.sign(vals[k]) !== Math.sign(vals[k - 1])) c++;
        return c;
      };
      const amountIdx = numCols.map((p) => p.i).sort((a, b) => signChanges(b) - signChanges(a))[0];
      amountFn = (r) => parseMoney(r[amountIdx]) || 0;
    }
  } else {
    return [];                                                             // no money column
  }

  const balCol = prof.find((p) => p.i !== dateCol.i && p.numRate >= 0.6 && p.filled > 0.95
    && !(numCols.length >= 2));                                            // only call it balance in the single-amount case
  const out = [];
  for (const r of rows) {
    const date = parseDate(r[dateCol.i]);
    if (!date) continue;                                                   // skip stray non-transaction rows
    const amount = amountFn(r);
    const description = descCol ? String(r[descCol.i] ?? '').trim() : '';
    out.push({
      date, amount,
      description: description || 'Transaction',
      balance: balCol ? (parseMoney(r[balCol.i]) || 0) : 0,
    });
  }
  return out;
}
