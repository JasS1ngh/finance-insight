// Reading files and deciding what is new.
//
// A PDF statement is identified by what it is (account, dates, closing balance),
// never by its file name, so the same statement under two names is added once and
// two identical charges on two different cards are both kept.

import { parseStatement } from './parser.js';
import { inferTransactions } from './csv.js';
import { isoOf } from './ledger.js';
import { newId } from './dom.js';

let pdfjsLib = null;
export async function initPdfJs() {
  if (pdfjsLib) return pdfjsLib;
  const mod = await import('./vendor/pdf.mjs');
  mod.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.mjs', import.meta.url).href;
  return (pdfjsLib = mod);
}

export async function readPdf(file) {
  const pdfjs = await initPdfJs();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) pages.push(await (await doc.getPage(i)).getTextContent());
  doc.destroy();
  // A report this app saved lists every charge again. Reading it back would invent a statement.
  const first = (pages[0]?.items || []).map((t) => t.str).join('').replace(/\s+/g, '');
  if (/Canadiandollars\.Prepared/.test(first) && /FinanceInsight/.test(first)) throw new Error('This is a report saved from here, not a statement');
  return parseStatement(pages, stemOf(file));
}

const parseCsv = (file) => new Promise((resolve, reject) => {
  Papa.parse(file, { header: false, skipEmptyLines: true, complete: (r) => resolve(r.data), error: reject });
});

const stemOf = (file) => file.name.replace(/\.(pdf|csv)$/i, '');
const contentKey = (t) => `${t.date}|${t.description.toLowerCase().slice(0, 40)}|${t.amount}`;

/** Two identical rows in one file are two real charges, so each gets a number. */
export function numbered(rows) {
  const seen = new Map();
  return rows.map((t) => { const k = contentKey(t), n = seen.get(k) || 0; seen.set(k, n + 1); return `${k}#${n}`; });
}

function statementOf(parsed, file) {
  const rows = parsed.transactions, dates = rows.map((t) => t.posted || t.date).sort();
  const start = parsed.period?.start ? isoOf(parsed.period.start) : dates[0];
  const end = parsed.period?.end ? isoOf(parsed.period.end) : dates[dates.length - 1];
  const account = parsed.account?.name || stemOf(file);
  const { closing = null, opening = null, reconciled = null } = parsed.meta || {};
  return {
    id: [account, start, end, closing ?? ''].join('|'),
    account, kind: parsed.account?.kind || (parsed.card ? 'card' : 'bank'),
    start, end, opening, closing, reconciled, rows: rows.length,
    limit: parsed.card?.limit ?? null, rate: parsed.card?.rate ?? null,
    due: parsed.card?.due ?? null, minimum: parsed.card?.minimum ?? null,
  };
}

/**
 * Read every file against what is already saved. Nothing is written here: the
 * caller commits the whole batch at once.
 */
export async function readFiles(files, state, onFile) {
  const out = { transactions: [], statements: [], removeIds: [], categorizations: {}, repeats: 0, results: [] };
  const known = new Set(state.statements.map((s) => s.id));
  const loose = state.allTransactions.filter((t) => !t.sid);          // CSV rows, or rows from before v5
  const looseKeys = new Set(numbered(loose.filter((t) => t.source === 'csv')));
  const allKeys = new Set(numbered(state.allTransactions));

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    let result;
    try {
      if (/\.pdf$/i.test(file.name)) {
        const parsed = await readPdf(file);
        // A quiet month is real only if the statement prints its balances.
        if (!parsed.transactions.length && !(parsed.period && parsed.meta?.closing != null)) throw new Error('No statement found in this PDF');
        const st = statementOf(parsed, file);
        if (known.has(st.id)) {
          out.repeats += parsed.transactions.length;
          result = { ok: true, st, added: 0, already: true };
        } else {
          known.add(st.id);
          const keys = numbered(parsed.transactions);
          const fresh = parsed.transactions.filter((t, n) => !looseKeys.has(keys[n]));
          out.repeats += parsed.transactions.length - fresh.length;
          fresh.forEach((t) => { t.id = newId(); t.sid = st.id; });
          takeOver(loose, stemOf(file), fresh, state, out);
          out.transactions.push(...fresh);
          out.statements.push(st);
          result = { ok: true, st, added: fresh.length };
        }
      } else {
        const rows = inferTransactions(await parseCsv(file)).map((r) => ({
          id: newId(), date: r.date, description: r.description, amount: r.amount,
          account: stemOf(file), balance: r.balance ?? null, source: 'csv' }));
        if (!rows.length) throw new Error('No transactions found in this file');
        const keys = numbered(rows), fresh = rows.filter((_, n) => !allKeys.has(keys[n]));
        keys.forEach((k) => allKeys.add(k));
        out.repeats += rows.length - fresh.length;
        out.transactions.push(...fresh);
        result = { ok: true, added: fresh.length, already: !fresh.length };
      }
    } catch (err) {
      console.warn(`${file.name}: ${err?.message || err}`);
      result = { ok: false, error: /password/i.test(err?.message || '') ? 'Locked with a password' : /invalid pdf|no pdf header/i.test(err?.message || '') ? 'Not a PDF I can open' : (err?.message || 'Could not read this file') };
    }
    out.results.push(result);
    onFile(i, result);
  }
  return out;
}

/**
 * Rows saved by an older version carry the file name as their account. When that
 * file comes in again its rows are replaced by the better reading, and any
 * category the user had set on them moves across.
 */
function takeOver(loose, stem, fresh, state, out) {
  const old = loose.filter((t) => t.source !== 'csv' && t.account === stem);
  if (!old.length) return;
  const oldKeys = numbered(old), at = new Map(numbered(fresh).map((k, i) => [k, fresh[i]]));
  old.forEach((t, i) => {
    out.removeIds.push(t.id);
    const cat = state.categorizations[t.id], next = at.get(oldKeys[i]);
    if (cat && next) out.categorizations[next.id] = cat;
  });
}
