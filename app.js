import { storage } from './storage.js';
import { parseStatement } from './parser.js';
import { evaluateRules, overallVerdict } from './rules.js';
import { findRecurring, recurringTotals, merchantKey, findFlows, findInterest, findBills } from './recurring.js';
import { describe } from './merchants.js';
import { GROUPS, CATEGORIES, currentCat, groupOf, groupLabel, categoryLabel } from './categories.js';
import { buildLedger, balancesAt, WORK, possibleDoubles, observations, monthOf, nextMonth, daysInMonth, isoOf, OUT_GROUPS, DAY } from './ledger.js';
import { drawStrip, drawRing } from './charts.js';
import { readFiles, readPdf, initPdfJs } from './importer.js';
import { dollars, cents, signed, figure, shares, day, dayShort, weekday, monthName, escapeHtml, plural } from './format.js';
import { $, $$, debounce, showToast, openModal, closeModal, topModal } from './dom.js';
import { incomeTax, salaryBefore } from './tax.js';
import { initSheet, renderSheet, openSheet, sheetOpen, currentTab } from './sheet.js';
import { renderRules, initRules, ICON } from './rules-view.js';

const isDesktop = !!window.desktop?.isDesktop;
const PAGE = 60;

const state = {
  allTransactions: [], statements: [], categorizations: {}, merchantRules: {}, goals: [], profile: {},
  filteredTransactions: [],
  currentPeriod: 'month', currentPeriodKey: null,
  selectedCategoryFilter: '', searchQuery: '',
  expandedRowId: null, editingTransactionId: null,
  open: new Set(), shown: PAGE, allReview: false,
  ledger: null, bills: [], strip: null, stripFor: '',
};

// ============================================
// CATEGORIES
// ============================================
/** Everything from one merchant, in one direction, shares a key. */
const similarityKey = (t) => `${describe(t).name.toLowerCase()}|${t.amount >= 0 ? 'in' : 'out'}`;
/** How versions before 5 wrote the key, so choices saved then still apply. */
const oldKey = (t) => t.description.toLowerCase().replace(/\d+/g, '').replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim()
  + (t.amount >= 0 ? '|in' : '|out');

const categorizeTransaction = (t) => {
  const mine = state.categorizations[t.id];
  if (mine) return { category: currentCat(mine), confidence: 1, source: 'user' };
  const rule = state.merchantRules[similarityKey(t)] || state.merchantRules[oldKey(t)];
  if (rule) return { category: currentCat(rule), confidence: 1, source: 'rule' };
  const d = describe(t);
  return { category: d.category, confidence: d.confidence, source: d.confidence < 0.4 ? 'guess' : 'known' };
};
const catOf = (t) => categorizeTransaction(t).category;
const nameOf = (t) => describe(t).name;

const buildCategoryOptions = (selected = '', first = 'Choose a category') => {
  let html = `<option value="">${first}</option>`;
  for (const [g, meta] of Object.entries(GROUPS)) {
    if (g === 'unseen') continue;
    const items = Object.entries(CATEGORIES).filter(([k]) => groupOf(k) === g);
    html += `<optgroup label="${meta.label}">${items.map(([k, l]) => `<option value="${k}"${k === selected ? ' selected' : ''}>${l}</option>`).join('')}</optgroup>`;
  }
  return html;
};

// ============================================
// THE BOOKS: worked out once per change, shared by every view
// ============================================
const refresh = () => {
  state.ledger = buildLedger(state.allTransactions, state.statements, { catOf, keptPassThrough: state.profile.kept });
  const last = {};
  for (const s of state.statements) if (!last[s.account] || s.end > last[s.account]) last[s.account] = s.end;
  state.bills = findBills(state.ledger.rows.filter((r) => state.ledger.placeOf(r)).map((r) =>
    ({ date: r.date, amount: r.amount, account: r.account, cat: r.cat, name: nameOf(r.t) })), { seenUntil: (a) => last[a] });
};

const lastFull = () => state.ledger.full[state.ledger.full.length - 1] || state.ledger.months[state.ledger.months.length - 1] || null;

/**
 * Rules are judged on an average of complete months, never on one good or bad
 * one, and never on a month whose card statements are missing.
 */
const buildRuleInput = (asPrinted = false) => {
  const L = state.ledger || buildLedger([], [], { catOf });
  const t = L.full.length ? L.typical : { months: 0, in: 0, groups: {}, cats: {}, inflow: {}, invested: 0, unseen: 0 };
  const g = (k) => Math.max(0, t.groups[k] || 0), c = (k) => Math.max(0, t.cats[k] || 0);
  const help = t.inflow['people:wire'] || 0;
  const typed = (state.profile.debts || []);
  const now = lastFull();
  const cards = now ? balancesAt(state.statements, `${now}-${daysInMonth(now)}`, state.allTransactions).cards : [];
  const fromPaper = cards.filter((s) => s.closing > 0 || s.limit)
    .filter((s) => !typed.some((d) => (d.name || '').toLowerCase() === s.account.toLowerCase()))
    .map((s) => ({ name: s.account, balance: Math.max(0, s.closing), limit: s.limit, rate: s.rate }));
  // The rent you pay now, not an average that includes months before the lease.
  const rent = state.bills.filter((b) => b.status !== 'ended' && b.category === 'essential:rent').reduce((s, b) => s + b.monthlyCost, 0);
  const input = {
    months: t.months, income: t.in - help, help,
    needs: g('essential') + g('insurance') + g('remittance'), needsNow: g('essential') + g('insurance') + g('remittance') + Math.max(0, rent - c('essential:rent')), wants: g('frivolous'),
    other: g('business') + g('people') + g('giving') + g('cash'),
    invested: Math.max(0, t.invested), housing: rent || c('essential:rent'),
    transport: ['essential:transport', 'essential:car', 'essential:fuel', 'frivolous:rideshare', 'frivolous:carrental', 'insurance:auto'].reduce((s, k) => s + c(k), 0),
    cardPayments: t.unseen || 0,
    profile: { ...state.profile, debts: [...typed, ...fromPaper] }, goals: state.goals,
  };
  if (asPrinted) return input;
  // Anything typed under "Calculate mine" wins over the statements.
  const mine = state.profile.mine || {};
  if (mine.income != null) input.help = 0;
  if (mine.needs != null) input.needsNow = mine.needs;
  return Object.assign(input, mine);
};

// ============================================
// PERIODS
// ============================================
const keyFor = (ym, period = state.currentPeriod) =>
  period === 'month' ? ym : period === 'quarter' ? `${ym.slice(0, 4)}-Q${Math.ceil(+ym.slice(5, 7) / 3)}` : ym.slice(0, 4);

const periodOf = (key, period = state.currentPeriod) => {
  const months = state.ledger.months.filter((m) => keyFor(m, period) === key);
  const [y, q] = key.split('-Q');
  const label = period === 'month' ? monthName(key) : period === 'quarter' ? `Q${q} ${y}` : key;
  const status = months.map((m) => state.ledger.byMonth.get(m).status);
  const full = status.filter((s) => s === 'full').length;
  return {
    key, months, label, name: period === 'month' ? monthName(key, false) : label, status, span: months.length,
    // One ragged month at the end of a year does not make the year unreadable.
    strict: full === months.length,
    whole: full === months.length || (months.length > 6 && full >= months.length - 1),
    end: `${months[months.length - 1]}-${daysInMonth(months[months.length - 1])}`,
    has: (iso) => months.includes(monthOf(iso)),
  };
};

const getAvailablePeriods = () => [...new Set(state.ledger.months.map((m) => keyFor(m)))];

const goTo = (key) => {
  if (key === state.currentPeriodKey) return;
  state.currentPeriodKey = key; state.expandedRowId = null; state.shown = PAGE; state.allReview = false;
  renderPeriod();
};
const stepPeriod = (dir) => {
  if (!state.period || state.home) return;
  const all = getAvailablePeriods(), next = all[all.indexOf(state.currentPeriodKey) + dir];
  // At the end, say so. A button that silently does nothing looks broken.
  if (next) goTo(next); else showToast(`${state.period.label} is the ${dir < 0 ? 'first' : 'newest'} ${state.currentPeriod} in your statements`);
};
const setPeriod = (period, ym) => {
  const from = ym || (state.currentPeriodKey && periodOf(state.currentPeriodKey).months.slice(-1)[0]) || lastFull();
  // Leaving a year for its months should land on a month you can trust.
  const months = state.currentPeriodKey && !ym ? periodOf(state.currentPeriodKey).months : [from];
  const best = [...months].reverse().find((m) => state.ledger.byMonth.get(m)?.status === 'full') || from;
  state.currentPeriod = period; state.currentPeriodKey = null;
  $$('.period-btn[data-period]').forEach((b) => {
    b.classList.toggle('active', b.dataset.period === period); b.setAttribute('aria-pressed', b.dataset.period === period);
  });
  goTo(keyFor(ym || best));
};

// ============================================
// IMPORT AND BACKUP
// ============================================
async function importFiles(files) {
  if (!files.length) return;
  const status = $('#importStatus'), done = $('#importDone'), sum = $('#importSummary');
  done.hidden = true;
  $('#importTitle').textContent = 'Reading your statements';
  sum.textContent = `0 of ${files.length}`;
  $('#importProgress').style.width = '0%';
  status.innerHTML = files.map((f, i) => `<div class="import-row" data-i="${i}"><span class="name">${escapeHtml(f.name)}</span><span class="result"></span></div>`).join('');
  openModal('#importModal');

  const batch = await readFiles(files, state, (i, r) => {
    const row = status.querySelector(`[data-i="${i}"]`), res = row.querySelector('.result');
    if (r.st) row.querySelector('.name').innerHTML = `<b>${escapeHtml(r.st.account)}</b> ${dayShort(r.st.start)} to ${day(r.st.end)}`;
    const off = r.ok && r.st?.reconciled === false;
    res.className = `result ${r.ok && !off ? 'ok' : 'err'}`;
    res.textContent = !r.ok ? r.error : r.already ? 'Already here' : off ? `${r.added} rows, does not add up` : `${r.added} rows${r.st?.reconciled ? ', adds up' : ''}`;
    row.scrollIntoView({ block: 'nearest' });
    sum.textContent = `${i + 1} of ${files.length}`;
    $('#importProgress').style.width = `${Math.round(((i + 1) / files.length) * 100)}%`;
  });

  const failed = batch.results.filter((r) => !r.ok).length;
  let saved = true;
  try { await storage.commitImport(batch); } catch (err) {
    saved = false; console.error(err);
    showToast(`Nothing was saved: ${err?.message || err}`, 'error');
  }
  if (saved) {
    const gone = new Set(batch.removeIds);
    gone.forEach((id) => delete state.categorizations[id]);
    state.allTransactions = state.allTransactions.filter((t) => !gone.has(t.id)).concat(batch.transactions);
    state.statements.push(...batch.statements);
    Object.assign(state.categorizations, batch.categorizations);
    if (batch.transactions.length) state.currentPeriodKey = null;
    state.home = false; renderDashboard();
  }
  const n = batch.transactions.length, fits = batch.statements.filter((s) => s.reconciled).length;
  $('#importTitle').textContent = !saved ? 'Not saved' : n ? 'Your statements are in' : batch.repeats ? 'You already had these' : 'Nothing could be read';
  sum.textContent = [
    n ? `${plural(n, 'transaction')} added.` : '',
    fits ? `${fits} of ${plural(batch.statements.length, 'statement')} add up to the cent.` : '',
    batch.repeats ? `${plural(batch.repeats, 'row')} you already had.` : '',
    failed ? `${plural(failed, 'file')} could not be read.` : ''].filter(Boolean).join(' ');
  done.textContent = n ? 'See the picture' : 'Close';
  done.hidden = false; done.focus();
}

const importStatements = async () => {
  if (!isDesktop) { $('#fileInput').click(); return; }
  try {
    const picked = await window.desktop.pickStatements();
    if (picked.length) await importFiles(picked.map((p) => new File([new Uint8Array(p.data)], p.name)));
  } catch (err) { console.error(err); showToast(`Could not open files: ${err?.message || err}`, 'error'); }
};

const exportBackup = async () => {
  try {
    const json = JSON.stringify(await storage.exportAll(), null, 2), filename = `finance-insight-backup-${isoOf(new Date())}.json`;
    if (isDesktop) {
      if ((await window.desktop.exportBackup(json))?.ok) showToast('Backup saved', 'success');
      return;
    }
    // Hosted viewers mediate saving: a plain download link there is silently inert.
    if (typeof window.claude?.use === 'function') {
      const hosted = await window.claude.use('downloads').catch(() => null);
      if (!hosted) { showToast('Saving files is not available in this view', 'error'); return; }
      try { await hosted.save({ filename, data: json }); showToast('Backup saved', 'success'); }
      catch (err) { if (err?.code !== 'declined') throw err; }
      return;
    }
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    Object.assign(document.createElement('a'), { href: url, download: filename }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('Backup saved to your downloads', 'success');
  } catch (err) { showToast(`Backup failed: ${err?.message || err}`, 'error'); }
};

const load = async () => {
  const { transactions, categorizations } = await storage.loadAll();
  Object.assign(state, { allTransactions: transactions, categorizations, statements: await storage.loadStatements(),
    goals: await storage.loadGoals(), profile: await storage.loadProfile(), merchantRules: await storage.loadRules(), currentPeriodKey: null });
};

const confirmFirst = ({ title, text, yes, act }) => {
  $('#eraseTitle').textContent = title; $('#eraseModal .modal-hint').textContent = text; $('#eraseConfirm').textContent = yes;
  $('#eraseConfirm').onclick = async () => { closeModal('#eraseModal'); await act(); };
  openModal('#eraseModal', '#eraseCancel');
};

const restoreBackup = async (file) => {
  let data;
  try { data = JSON.parse(await file.text()); } catch { showToast('That file is not a Finance Insight backup', 'error'); return; }
  const act = async () => {
    try { await storage.restoreAll(data); await load(); state.home = false; renderDashboard(); showToast('Backup restored', 'success'); }
    catch (err) { showToast(err?.message || 'Could not restore that file', 'error'); }
  };
  if (!state.allTransactions.length) { await act(); return; }
  confirmFirst({ title: 'Replace what is here?', yes: 'Replace', act,
    text: `The backup has ${plural(data.transactions?.length || 0, 'transaction')}. It replaces the ${plural(state.allTransactions.length, 'transaction')} on this device now.` });
};

const eraseAll = () => confirmFirst({ title: 'Erase everything?', yes: 'Erase',
  text: 'This removes every transaction, category and number you typed from this device. It cannot be undone. Your PDF files are not touched.',
  act: async () => { await storage.clearAll(); await load(); renderDashboard(); showToast('Everything is gone from this device'); } });

// ============================================
// RENDER
// ============================================
const renderDashboard = () => {
  refresh();
  const any = state.allTransactions.length > 0;
  // The home page: always there before the first statement, and behind the logo after it.
  const home = !any || state.home;
  $('#welcome').hidden = !home; $('#dashboard').hidden = home; $('#periodControls').hidden = home; $('#homeBack').hidden = !any;
  $('#backupBtn').hidden = $('#eraseBtn').hidden = !any;
  document.body.classList.toggle('empty', home);
  renderFooter();
  if (!any) { state.currentPeriodKey = null; return; }
  if (home) return;
  const periods = getAvailablePeriods();
  if (!periods.includes(state.currentPeriodKey)) state.currentPeriodKey = keyFor(lastFull());
  renderPeriod(true);
  renderRules();
};

/** An average month, with rent at the rent you pay: it did not go up because older months had none on a statement. */
const usual = (p) => {
  const t = state.ledger.typical, rent = state.bills.filter((b) => b.category === 'essential:rent' && b.status !== 'ended' && b.dates[0] <= p.end).reduce((s, b) => s + b.monthlyCost, 0);
  if (!rent) return t;
  const was = t.cats['essential:rent'] || 0;
  return { ...t, cats: { ...t.cats, 'essential:rent': rent }, groups: { ...t.groups, essential: (t.groups.essential || 0) - was + rent } };
};
const perMonth = (t, n) => ({ in: t.in / n, out: t.out / n, net: t.net / n, ...Object.fromEntries(['groups', 'cats'].map((k) => [k, Object.fromEntries(Object.entries(t[k]).map(([c, v]) => [c, v / n]))])) });

/** Everything that depends on the chosen period, and nothing that does not. */
const renderPeriod = (still) => {
  const L = state.ledger, p = periodOf(state.currentPeriodKey);
  const now = L.totals((r) => p.has(r.date));
  state.filteredTransactions = state.allTransactions.filter((t) => p.has(t.date));
  state.period = p; state.now = now;
  const rows = L.rows.filter((r) => p.has(r.date));
  // Judge a month against a normal one only when both are complete.
  const typ = p.span === 1 && p.whole && L.full.length >= 3 ? usual(p) : null;
  // "A month" over a quarter or a year uses only the months that are complete.
  const good = p.span > 1 ? p.months.filter((m) => L.byMonth.get(m).status === 'full') : [];
  p.avg = good.length >= 2 ? { n: good.length, ...perMonth(L.totals((r) => good.includes(monthOf(r.date))), good.length) } : null;
  // The bank statement can stop a few days short of the month. Say what is not in it yet.
  p.until = {};
  for (const s of state.statements) if (!p.until[s.account] || s.end > p.until[s.account]) p.until[s.account] = s.end;
  p.late = p.span === 1 && p.strict ? state.bills.filter((b) => b.status !== 'ended' && b.cadence === 'monthly' && p.until[b.account] < p.end && b.nextDate > p.until[b.account] && p.has(b.nextDate)) : [];
  p.over = p.avg ? (p.strict ? `over ${plural(p.span, 'month')}` : `over the ${p.avg.n} full months`) : '';

  renderPeriodNav();
  renderHero(p, now, typ);
  renderStrip(p, still);
  renderWhere(p, now, typ);
  renderBiggest(rows, now);
  renderStands(p, now, rows);
  renderIncome(p, now);
  renderSheet();
};

const renderPeriodNav = () => {
  const all = getAvailablePeriods(), sel = $('#periodSelect'), sig = `${state.currentPeriod}:${all.join()}`;
  // Rebuilding the options under an open menu slams it shut, so only when they change.
  if (sel.dataset.sig !== sig) {
    sel.innerHTML = [...all].reverse().map((k) => `<option value="${k}">${periodOf(k).label}</option>`).join('');
    sel.dataset.sig = sig;
  }
  sel.value = state.currentPeriodKey;
  const i = all.indexOf(state.currentPeriodKey);
  $('#periodPrev').setAttribute('aria-disabled', i <= 0); $('#periodNext').setAttribute('aria-disabled', i >= all.length - 1);
};

/** Which side of the books is missing for this period, if any. */
const missing = (p) => (p.strict ? null : p.status.every((s) => s === 'no-bank' || s === 'none') ? 'bank'
  : p.status.every((s) => s === 'no-cards') ? 'cards' : 'some');

const PLAIN = { 'income:government': 'benefits', 'income:taxrefund': 'a tax refund', 'income:rewards': 'cash back', 'income:pension': 'a pension', 'income:interest': 'interest', 'income:refund': 'refunds', 'income:other': 'elsewhere' };

const renderHero = (p, now, typ) => {
  const gone = missing(p);
  const others = Object.entries(now.inflow).filter(([k]) => k.startsWith('people:')).reduce((s, [, v]) => s + v, 0);
  // Being ahead only because someone else paid is worth saying in the same breath.
  const propped = !gone && now.net >= 1 && others > now.net;
  $('#pageTitle').textContent = p.label;
  $('#headline').textContent = gone === 'bank' ? `${p.name}${state.statements.some((s) => s.kind === 'bank') ? ' so far' : ''}: ${dollars(now.out)} on your cards.`
    // With a side missing, a verdict would be a guess. Say what is here and stop.
    : gone === 'cards' ? `${p.name}: ${dollars(now.in)} in. The\u00a0card\u00a0side\u00a0is\u00a0missing.`
    : gone ? `${p.name}${p.status[p.span - 1] === 'no-bank' ? ' so far' : ''}: ${dollars(now.in)}\u00a0in, ${dollars(now.out)}\u00a0out.`
    : Math.abs(now.net) < 1 ? `${p.name} came out even.`
      : now.net > 0 ? `${p.name} left you ${dollars(now.net)} ahead${propped ? `, on ${dollars(others)} from other people` : ''}.`
        : `${p.name} cost you ${dollars(-now.net)} more than it brought in.`;

  const cashIn = now.inflow.cash || Object.entries(now.inflow).filter(([k]) => k.startsWith('cash')).reduce((s, [, v]) => s + v, 0);
  const life = now.groups.frivolous || 0;
  const given = Object.entries(now.inflow).filter(([k, v]) => k.startsWith('income:') && !WORK.test(k) && v >= 1).sort((a, b) => b[1] - a[1]);
  const said = given.slice(0, 3).map(([k]) => PLAIN[k] || categoryLabel(k).toLowerCase());
  const from = said.length > 1 ? `${said.slice(0, -1).join(', ')} and ${said[said.length - 1]}` : said[0];
  $('#pageSub').textContent = gone === 'bank' ? 'The chequing side is not in yet, so there is no income or balance to judge.'
    : [now.earned >= 1 ? `You earned ${dollars(now.earned)}.` : 'You earned nothing.', given.length ? `${dollars(given.reduce((s, [, v]) => s + v, 0))} came from ${from}.` : '', others >= 1 && !propped ? `Other people sent ${dollars(others)}.` : '', cashIn >= 1 ? `You paid in ${dollars(cashIn)} of cash.` : '', life >= 1 && gone !== 'cards' ? `Lifestyle took ${dollars(life)}.` : ''].filter(Boolean).join(' ');

  const note = $('#notice'), lastBank = Math.max(...state.statements.filter((s) => s.kind === 'bank').map((s) => new Date(`${s.end}T00:00:00`)));
  const odd = p.months.filter((m) => state.ledger.byMonth.get(m).status !== 'full');
  const names = odd.length === p.span ? p.name : odd.length > 2 ? `${monthName(odd[0], false)} to ${monthName(odd[odd.length - 1])}` : odd.map((m) => monthName(m)).join(' and ');
  const statuses = new Set(odd.map((m) => state.ledger.byMonth.get(m).status));
  note.hidden = !odd.length && !p.late.length && !(state.allTransactions.length && !state.statements.length && state.allTransactions.some((t) => t.source !== 'csv'));
  note.innerHTML = !odd.length && p.late.length ? `<span><b>${p.late.length === 1 ? `${escapeHtml(p.late[0].name)}, ${cents(p.late[0].monthlyCost)}, is not in ${p.name} yet.` : `${p.late.length} bills are not in ${p.name} yet.`}</b> The bank statement stops on ${dayShort(p.until[p.late[0].account])}. ${p.late.length === 1 ? 'That bill usually lands' : `${escapeHtml(p.late.map((b) => b.name).join(' and '))} usually land`} after it, around ${dayShort(p.late[0].nextDate)}.</span>`
    : !odd.length ? '<span>These rows came from an older version. Add the same PDFs again to get balances, due dates and cleaner names. Your categories carry over.</span>'
    : statuses.has('no-cards') ? `<span><b>No card statements for ${names}.</b> Card spending then is missing, not zero, so it is left out of every average here.</span>`
      : statuses.has('no-bank') ? `<span><b>No bank statement for ${names} yet.</b> ${Number.isFinite(lastBank) ? `The newest one ends ${day(isoOf(new Date(lastBank)))}. ` : ''}${Number.isFinite(lastBank) ? 'Add the next one' : 'Cards show what you spent, never what you earned. Add the bank side'} and this fills in.</span>`
        : `<span><b>${names} is only partly covered</b> by your statements.</span>`;

  // One side alone has no net. Lead with the side that is known.
  $('#netLabel').textContent = gone === 'bank' ? 'Spent on cards' : gone === 'cards' ? 'Came into the bank' : p.strict ? 'Net' : 'Net, from what is here';
  $('#netValue').innerHTML = gone === 'bank' ? figure(now.out) : gone === 'cards' ? figure(now.in) : figure(now.net, { sign: true });
  $('#netIn').innerHTML = figure(now.in); $('#netOut').innerHTML = figure(now.out);
  const per = p.avg;
  $('#typNet').textContent = gone === 'bank' ? 'No net until the bank statement is in' : gone === 'cards' ? 'No net without the card statements' : typ ? `${signed(state.ledger.typical.net)} in an average month` : per ? `${signed(per.net)} a month ${p.strict ? '' : p.over}`.trim() : '';
  $('#typIn').textContent = typ ? `${cents(typ.in)} in an average month` : per ? `${cents(per.in)} a month` : '';
  $('#typOut').textContent = typ ? `${cents(typ.out)} in an average month` : per ? `${cents(per.out)} a month` : '';
};

const renderStrip = (p, still) => {
  const L = state.ledger, host = $('#strip'), all = L.months.map((m) => L.byMonth.get(m));
  // A phone fits a year of bars. Slide that window back if you pick an older month.
  const room = host.clientWidth < 480 ? 12 : 24, first = all.findIndex((m) => m.ym === p.months[0]);
  const from = Math.max(0, Math.min(all.length - room, first)), months = all.slice(from, from + room);
  const sig = `${host.clientWidth}|${months.map((m) => `${m.ym}${m.status}${m.in.toFixed(2)}${m.out.toFixed(2)}`).join()}`;
  const redraw = sig !== state.stripFor;
  if (redraw) {
    $('#stripTip').removeAttribute('style');
    state.strip = drawStrip(host, months, { tip: $('#stripTip'), onPick: (ym) => setPeriod('month', ym) });
    state.stripFor = sig;
    $('#gapKey').hidden = !months.some((m) => m.status !== 'full');
  }
  state.strip.select(p.months, still || redraw);
};

/** Colour is for changes worth acting on: big enough, and in money you choose to spend. */
const YOURS = /^(frivolous|business|essential$|essential:(fees|interest|phone|groceries|fuel))/;
const delta = (v, base, key) => {
  const d = v - base, big = Math.abs(d) >= 50 && Math.abs(d) >= base * 0.25;
  if (state.period.late.some((b) => b.category === key || groupOf(b.category) === key)) return '<span class="delta same">not all in</span>';
  if (Math.abs(d) < 15 || Math.abs(d) < base * 0.1) return '<span class="delta same">as usual</span>';
  return `<span class="delta ${!big || !YOURS.test(key) ? 'mild' : d > 0 ? 'up' : 'down'}">${d > 0 ? '\u2191' : '\u2193'} ${dollars(Math.abs(d))}</span>`;
};

const renderWhere = (p, now, typ) => {
  const L = state.ledger;
  const groups = OUT_GROUPS.map((key) => ({ key, label: groupLabel(key), value: now.groups[key] || 0 })).filter((g) => Math.abs(g.value) >= 0.005);
  const slices = groups.filter((g) => g.value > 0), pct = shares(slices.map((s) => s.value));
  slices.forEach((s, i) => { s.share = pct[i]; });
  $('#whereNote').textContent = typ ? 'against an average month' : p.avg ? `average ${p.over}` : '';
  const ring = drawRing($('#ring'), slices, { total: now.out, onHover: (key, click) => {
    $$('#groupList .group').forEach((el) => el.classList.toggle('lit', el.dataset.g === key));
    if (click) toggleGroup(key);
  } });
  $('#groupList').dataset.span = typ ? 'one' : 'many';
  $('#groupList').innerHTML = groups.sort((a, b) => b.value - a.value).map((g) => {
    const cats = Object.entries(now.cats).filter(([c, v]) => groupOf(c) === g.key && Math.abs(v) >= 0.005).sort((a, b) => b[1] - a[1]);
    const open = state.open.has(g.key);
    return `<div class="group${open ? ' open' : ''}" data-g="${g.key}">
      <button class="group-row" aria-expanded="${open}"><i class="dot" style="background:var(--${g.key})"></i><span class="group-name">${g.label}</span>
        ${typ ? delta(g.value, typ.groups[g.key] || 0, g.key) : p.avg ? `<span class="delta same">${dollars(p.avg.groups[g.key] || 0)}/mo</span>` : '<span></span>'}<span class="group-amt">${cents(g.value)}</span><span class="group-pct">${g.share != null ? `${g.share || '<1'}%` : ''}</span>
        <svg class="chev" viewBox="0 0 16 16" aria-hidden="true"><path d="m6 4 4 4-4 4"/></svg></button>
      <div class="group-body"><div>${cats.map(([c, v]) => `<button class="cat-row" data-cat="${c}" ${open ? '' : 'tabindex="-1"'}><span>${categoryLabel(c)}</span>
        ${typ ? delta(v, typ.cats[c] || 0, c) : '<span></span>'}<span class="group-amt">${cents(v)}</span></button>`).join('')}</div></div></div>`;
  }).join('') || '<p class="none">Nothing went out.</p>';
  $$('#groupList .group').forEach((el) => {
    el.onpointerenter = () => ring.focus(slices.some((s) => s.key === el.dataset.g) ? el.dataset.g : null);
    el.onpointerleave = () => ring.focus(null);
    $('.group-row', el).onclick = () => toggleGroup(el.dataset.g);
    $$('.cat-row', el).forEach((b) => { b.onclick = () => showRows({ cat: b.dataset.cat, dir: TWO_WAY.test(b.dataset.cat) ? -1 : 0 }); });
  });
};
/** Groups money moves through both ways, so a figure needs to say which way. */
const TWO_WAY = /^(people|cash)/;
/** The names behind the categories. Transfers have no merchant, so they stay out. */
const renderBiggest = (rows, now) => {
  const by = new Map();
  for (const r of rows) {
    const g = state.ledger.placeOf(r), v = -state.ledger.amountOf(r);
    if (!g || ['investment', 'people', 'cash', 'unseen'].includes(g) || groupOf(r.cat) === 'people' || groupOf(r.cat) === 'cash') continue;
    const name = nameOf(r.t), m = by.get(name) || { name, g: groupOf(r.cat), n: 0, v: 0 };
    if (v > 0) m.n++; m.v += v; by.set(name, m);
  }
  const top = [...by.values()].filter((m) => m.v > 0).sort((a, b) => b.v - a.v).slice(0, 12), max = top[0]?.v || 1;
  $('#biggest').innerHTML = top.length < 3 ? '' : `<h3 class="sub">Where the most went</h3>${top.map((m, i) => `<button class="big-row"${i > 4 ? ' hidden' : ''} data-name="${escapeHtml(m.name)}">
    <span>${escapeHtml(m.name)}${m.n > 1 ? ` <small>${m.n} times</small>` : ''}</span><i><u style="width:${Math.max(1.5, (m.v / max) * 100).toFixed(1)}%;background:var(--${m.g})"></u></i><b>${cents(m.v)}</b></button>`).join('')}`;
  // If the column beside this one is taller, use the room for more names.
  requestAnimationFrame(fillBiggest);
  $$('#biggest [data-name]').forEach((b) => { b.onclick = () => showRows({ q: b.dataset.name }); });
};

const fillBiggest = () => {
  const rows = $$('#biggest .big-row'), card = $('#biggest').closest('.card'); if (rows.length < 6) return;
  rows.forEach((r, i) => { r.hidden = i > 4; });
  if (card.offsetWidth > card.parentElement.offsetWidth * 0.8) return;
  const free = card.getBoundingClientRect().bottom - 24 - $('#biggest').getBoundingClientRect().bottom, n = Math.floor(free / rows[0].offsetHeight);
  rows.forEach((r, i) => { r.hidden = i > 4 + Math.max(0, n); });
};

const toggleGroup = (key) => {
  const el = $(`#groupList .group[data-g="${key}"]`); if (!el) return;
  const open = el.classList.toggle('open');
  state.open[open ? 'add' : 'delete'](key);
  $('.group-row', el).setAttribute('aria-expanded', open);
  $$('.cat-row', el).forEach((b) => { b.tabIndex = open ? 0 : -1; });
};

const renderStands = (p, now, rows) => {
  const list = observations({ ledger: state.ledger, now, span: p.span, avg: p.avg, over: p.strict ? '' : ` ${p.over}`, label: p.label, whole: p.whole, bankMissing: missing(p) === 'bank',
    bills: state.bills, balances: balancesAt(state.statements, p.end, state.allTransactions), doubles: possibleDoubles(rows, nameOf), rows, nameOf, labelOf: categoryLabel });
  $('#standsList').innerHTML = list.map((o, i) => `<li><${o.filter ? `button data-i="${i}"` : 'div'} class="stand">
    <span class="mark ${o.tone}">${ICON[o.tone]}</span><span><b>${escapeHtml(o.title)}</b><span>${escapeHtml(o.text)}</span></span></${o.filter ? 'button' : 'div'}></li>`).join('')
    || `<li><p class="none">${p.whole ? 'Nothing unusual. A quiet month is a good month.' : 'Not enough here yet to say anything worth your time.'}</p></li>`;
  $$('#standsList button').forEach((b) => { b.onclick = () => showRows(list[b.dataset.i].filter); });
};

const avatar = (name, g) => `<span class="avatar" style="--g:var(--${g === 'transfer' || g === 'investment' ? 'grey-2' : g})" aria-hidden="true">${escapeHtml((name.match(/[A-Za-z0-9]/) || ['?'])[0].toUpperCase())}</span>`;

const renderIncome = (p, now) => {
  const list = Object.entries(now.inflow).filter(([, v]) => v >= 0.005).sort((a, b) => b[1] - a[1]), pct = shares(list.map(([, v]) => v));
  $('#inNote').innerHTML = list.length ? `<b>${cents(now.in)}</b>` : '';
  $('#inList').innerHTML = list.map(([c, v], i) => `<button class="line" data-cat="${c}"><span>${categoryLabel(c)}</span><b>${cents(v)}</b><em>${pct[i] || '<1'}%</em></button>`).join('')
    || `<p class="none">${missing(p) === 'bank' ? 'Income shows up once the bank statement is in.' : 'Nothing came in.'}</p>`;
  $$('#inList [data-cat]').forEach((b) => { b.onclick = () => showRows({ cat: b.dataset.cat, dir: TWO_WAY.test(b.dataset.cat) ? 1 : 0 }); });
};

// ============================================
// TRANSACTIONS
// ============================================
/** Every figure on the page can show the rows it came from. */
const showRows = ({ cat, cats, q, dir = 0, everywhere }) => {
  state.dir = dir;
  state.selectedCategoryFilter = cat || (cats ? cats.join(',') : ''); state.searchQuery = q || ''; state.shown = PAGE; state.expandedRowId = null;
  $('#searchInput').value = state.searchQuery; state.everywhere = !!everywhere;
  openSheet('tx');
};
/** The last tab of the sheet. Filled in only when it is the one on screen. */
const renderTransactionsTab = () => { populateCategoryFilter(scopeRows()); renderTransactions(); renderReview(); };
const scopeRows = () => state.ledger.rows.filter((r) => state.everywhere || state.period.has(r.date));
const clearFilter = () => { state.selectedCategoryFilter = ''; state.searchQuery = ''; state.everywhere = false; state.dir = 0; $('#searchInput').value = ''; state.shown = PAGE;
  if (sheetOpen() && currentTab() === 'tx') renderTransactionsTab(); };
const matches = (cat, f) => f.split(',').some((x) => cat === x || cat.startsWith(`${x}:`));
const shownCat = (r) => (state.ledger.placeOf(r) === 'unseen' ? 'unseen:card' : r.cat);

const populateCategoryFilter = (rows) => {
  const cats = [...new Set(rows.map(shownCat))], groups = Object.keys(GROUPS).filter((g) => cats.some((c) => groupOf(c) === g));
  const cur = state.selectedCategoryFilter;
  // A filter left over from another period must not leave the list looking empty.
  if (cur && !cats.some((c) => matches(c, cur))) state.selectedCategoryFilter = '';
  const f = state.selectedCategoryFilter;
  $('#categoryFilter').innerHTML = `<option value="">All categories</option>${f.includes(',') ? `<option value="${f}">${f.split(',').map(categoryLabel).join(' and ')}</option>` : ''}`
    + groups.map((g) => `<optgroup label="${groupLabel(g)}"><option value="${g}">All ${groupLabel(g).toLowerCase()}</option>${cats.filter((c) => groupOf(c) === g).sort().map((c) => `<option value="${c}">${categoryLabel(c)}</option>`).join('')}</optgroup>`).join('');
  $('#categoryFilter').value = f;
};

const roleNote = (r) => ({ settled: 'moving between your own accounts', through: 'passing through, not yours' }[state.ledger.roles.get(r.id)]
  || (groupOf(r.cat) === 'transfer' ? 'moving between your own accounts' : null));

const renderTransactions = () => {
  const L = state.ledger, f = state.selectedCategoryFilter, q = state.searchQuery.trim().toLowerCase();
  const rows = scopeRows().filter((r) => (!f || matches(shownCat(r), f)) && (!state.dir || (state.dir > 0 ? r.amount > 0 : r.amount < 0))
    && (!q || `${nameOf(r.t)} ${r.t.description} ${r.account} ${categoryLabel(shownCat(r))} ${Math.abs(r.amount).toFixed(2)}`.toLowerCase().includes(q)))
    .sort((a, b) => b.date.localeCompare(a.date) || a.amount - b.amount);
  const filtered = !!(f || q), total = rows.reduce((s, r) => s + (L.placeOf(r) ? L.amountOf(r) : 0), 0);
  $('#txScope').innerHTML = `<option value="">${state.period.label}</option><option value="all">Every month</option>`; $('#txScope').value = state.everywhere ? 'all' : '';
  $('#txnNote').innerHTML = `${plural(rows.length, 'row')}${filtered && rows.length ? `, <b>${signed(total)}</b>` : ''}${filtered ? ' <button class="link" id="clearFilter">Clear</button>' : ''}`;
  if ($('#clearFilter')) $('#clearFilter').onclick = clearFilter;
  $('#emptyTransactions').hidden = rows.length > 0;
  $('#emptyTransactions').textContent = filtered ? 'Nothing matches that.' : 'No transactions in this period.';

  let last = '';
  $('#transactionsBody').innerHTML = rows.slice(0, state.shown).map((r) => {
    const t = r.t, cat = shownCat(r), g = groupOf(cat), auto = categorizeTransaction(t), open = state.expandedRowId === t.id, note = roleNote(r), name = nameOf(t);
    let head = '';
    if (r.date !== last) {
      last = r.date;
      const spent = -rows.filter((x) => x.date === r.date && L.placeOf(x) && L.amountOf(x) < 0).reduce((s, x) => s + L.amountOf(x), 0);
      head = `<tr class="day"><th colspan="4" scope="rowgroup"><span>${weekday(r.date)}${state.everywhere ? `, ${r.date.slice(0, 4)}` : ''}</span>${spent ? `<span>${cents(spent)} out</span>` : ''}</th></tr>`;
    }
    return `${head}<tr data-id="${t.id}" class="${open ? 'expanded' : ''}${note ? ' moved' : ''}" tabindex="0" aria-expanded="${open}">
      <td class="who">${avatar(name, g)}<span><b>${escapeHtml(name)}</b>${note ? `<small>${note}</small>` : ''}</span></td>
      <td class="cat"><span class="category-badge ${g}"><i class="dot" style="background:var(--${g})"></i>${categoryLabel(cat)}</span>${auto.confidence < 0.7 ? '<span class="tag warn">a guess</span>' : ''}</td>
      <td class="acc">${escapeHtml(r.account)}</td><td class="amount ${r.amount >= 0 ? 'income' : 'expense'}">${r.amount >= 0 ? signed(r.amount) : cents(-r.amount)}</td></tr>
      ${open ? `<tr class="detail"><td colspan="4"><dl><div><dt>As printed</dt><dd>${escapeHtml(t.description)}</dd></div><div><dt>Account</dt><dd>${escapeHtml(t.account)}</dd></div>
        ${t.posted && t.posted !== t.date ? `<div><dt>Posted</dt><dd>${day(t.posted)}</dd></div>` : ''}${t.balance != null ? `<div><dt>Balance after</dt><dd>${cents(t.balance)}</dd></div>` : ''}
        <div><dt>Category</dt><dd>${{ user: 'Set by you', rule: 'From a rule you made', known: 'Recognized', guess: 'A guess' }[auto.source]}</dd></div></dl>
        <button class="btn small solid recategorize-btn" data-id="${t.id}">Change category</button></td></tr>` : ''}`;
  }).join('');
  const left = rows.length - state.shown;
  $('#moreTxns').hidden = left <= 0; $('#moreTxns').textContent = `Show ${Math.min(PAGE, left)} more of ${left}`;
  $$('#transactionsBody tr[data-id]').forEach((el) => {
    const flip = () => { state.expandedRowId = state.expandedRowId === el.dataset.id ? null : el.dataset.id; renderTransactions(); $(`#transactionsBody tr[data-id="${el.dataset.id}"]`)?.focus({ preventScroll: true }); };
    el.onclick = flip; el.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(); } };
  });
  $$('.recategorize-btn').forEach((b) => { b.onclick = () => openCategoryModal(b.dataset.id); });
};

// ============================================
// REVIEW AND RECATEGORISE
// ============================================
/** Names shared by many different people or purposes. One choice must not cover them all. */
const SHARED = /^(people|cash|transfer|remittance):/;

const renderReview = () => {
  const open = (state.everywhere ? state.allTransactions : state.filteredTransactions).filter((t) => t.dateAmbiguous || categorizeTransaction(t).confidence < 0.7);
  const by = new Map();
  for (const t of open) { const k = similarityKey(t); by.set(k, [...(by.get(k) || []), t]); }
  const groups = [...by.values()].map((g) => ({ g, v: g.reduce((s, t) => s + t.amount, 0) })).sort((a, b) => Math.abs(b.v) - Math.abs(a.v));
  $('#reviewCard').hidden = !groups.length;
  $('#uncertaintyCount').textContent = groups.length ? `${plural(open.length, 'row')} I had to guess, biggest first` : '';
  const cut = 6, some = state.allReview ? groups : groups.slice(0, cut);
  $('#uncertaintyList').innerHTML = some.map(({ g, v }) => {
    const t = g[0], auto = categorizeTransaction(t), ids = g.map((x) => x.id).join(), dated = g.some((x) => x.dateAmbiguous);
    return `<div class="uncertainty-item" data-ids="${ids}">
      <span class="uncertainty-main"><b>${escapeHtml(nameOf(t))}</b><small title="${escapeHtml(t.description)}">${g.length > 1 ? `<span class="group-count">${g.length} times</span>` : dayShort(t.date)} · ${escapeHtml(t.description)}</small></span>
      <span class="uncertainty-amt">${v >= 0 ? signed(v) : cents(-v)}</span>
      <span class="uncertainty-controls">${dated ? `<input type="date" aria-label="Correct date" value="${t.date}">` : ''}
        <select aria-label="Category for ${escapeHtml(nameOf(t))}">${buildCategoryOptions(auto.category)}</select>
        <button class="btn small accept-btn" data-ids="${ids}">Confirm</button></span></div>`;
  }).join('') + (groups.length > some.length ? `<button class="link" id="moreReview">Show ${groups.length - some.length} more</button>` : '');
  if ($('#moreReview')) $('#moreReview').onclick = () => { state.allReview = true; renderReview(); };
  $$('#uncertaintyList .uncertainty-item').forEach((el) => {
    const save = () => settle(el.dataset.ids.split(','), $('select', el).value, $('input[type=date]', el)?.value);
    $('.accept-btn', el).onclick = save;
    $('select', el).onchange = () => { $('.accept-btn', el).textContent = 'Save'; $('.accept-btn', el).classList.add('solid'); };
  });
};

const settle = async (ids, category, date) => {
  if (!category) { showToast('Choose a category first', 'error'); return; }
  const rows = ids.map((id) => state.allTransactions.find((t) => t.id === id)).filter(Boolean);
  for (const t of rows) {
    if (t.dateAmbiguous) { t.dateAmbiguous = false; if (date && rows.length === 1) t.date = date; await storage.putTransaction(t); }
  }
  await applyCategory(rows, category, !SHARED.test(describe(rows[0]).category));
};

/** Save a choice for these rows and, if asked, for the merchant from now on. */
const applyCategory = async (rows, category, always) => {
  const map = Object.fromEntries(rows.map((t) => [t.id, category]));
  Object.assign(state.categorizations, map);
  await storage.setCategorizations(map);
  let also = 0;
  if (always) {
    const key = similarityKey(rows[0]);
    also = state.allTransactions.filter((t) => !state.categorizations[t.id] && similarityKey(t) === key).length;
    state.merchantRules[key] = category; await storage.putRule(key, category);
  }
  renderDashboard();
  showToast(`${nameOf(rows[0])} is now ${categoryLabel(category)}${also ? `, and so are ${also} more` : ''}`, 'success');
};

const openCategoryModal = (id) => {
  const t = state.allTransactions.find((x) => x.id === id); if (!t) return;
  state.editingTransactionId = id;
  $('#modalDescription').value = t.description; $('#modalAmount').value = signed(t.amount); $('#modalDate').value = day(t.date);
  $('#modalCategory').innerHTML = buildCategoryOptions(catOf(t));
  const n = state.allTransactions.filter((x) => similarityKey(x) === similarityKey(t)).length, shared = SHARED.test(describe(t).category);
  $('#modalAll').checked = !shared && n > 0;
  $('#modalAllText').textContent = n > 1 ? `Do this for all ${n} from ${nameOf(t)}, and new ones` : `Do this for ${nameOf(t)} from now on`;
  openModal('#categoryModal', '#modalCategory');
};
const saveCategoryModal = async () => {
  const category = $('#modalCategory').value, t = state.allTransactions.find((x) => x.id === state.editingTransactionId);
  if (!category) { showToast('Choose a category', 'error'); return; }
  closeModal('#categoryModal');
  if (t) await applyCategory([t], category, $('#modalAll').checked);
};

/** The strip along the bottom of the sheet: how much is in here, and whether it can be trusted. */
const renderFooter = () => {
  const total = state.allTransactions.length, st = state.statements, fits = st.filter((s) => s.reconciled).length;
  $('#sheetStatus').textContent = [plural(total, 'transaction'), st.length ? `${fits} of ${plural(st.length, 'statement')} add up to the cent` : ''].filter(Boolean).join(' \u00b7 ');
  $('#year').textContent = new Date().getFullYear();
};

// ============================================
// THEME, EVENTS, INIT
// ============================================
const THEME_KEY = 'finance-insight-theme';
let theme = 'light';                              // what was asked for, even mid-fade
const applyTheme = (t) => { theme = t; document.documentElement.dataset.theme = t; $('#themeToggle').setAttribute('aria-pressed', String(t === 'dark')); };
const toggleTheme = () => {
  const next = theme === 'dark' ? 'light' : 'dark';
  theme = next;
  try { localStorage.setItem(THEME_KEY, next); } catch { /* private mode */ }
  // Everything changes at once. Without this, hovered panels fade over from the
  // old theme on their own clock and flash.
  const root = document.documentElement, swap = () => { root.classList.add('swap'); applyTheme(next); root.offsetWidth; };
  const done = () => requestAnimationFrame(() => root.classList.remove('swap'));
  if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches || document.hidden) { swap(); done(); return; }
  document.startViewTransition(swap).finished.then(done, done);
};

const initEvents = () => {
  $$('.period-btn[data-period]').forEach((b) => { b.onclick = () => setPeriod(b.dataset.period); });
  $('#periodPrev').onclick = () => stepPeriod(-1); $('#periodNext').onclick = () => stepPeriod(1);
  $('#periodSelect').onchange = (e) => goTo(e.target.value);
  const goHome = (on) => { state.home = on; renderDashboard(); scrollTo(0, 0); };
  $('.logo').onclick = (e) => { e.preventDefault(); goHome(true); };
  $('#homeBack').onclick = () => goHome(false);
  $('#uploadBtn').onclick = $('#dropZone').onclick = importStatements;
  $('#fileInput').onchange = (e) => { const f = [...e.target.files]; e.target.value = ''; importFiles(f); };
  $('#importDone').onclick = () => closeModal('#importModal');
  $('#backupBtn').onclick = exportBackup; $('#eraseBtn').onclick = eraseAll;
  $$('[data-restore]').forEach((b) => { b.onclick = () => $('#restoreInput').click(); });
  $('#restoreInput').onchange = (e) => { const [f] = e.target.files; e.target.value = ''; if (f) restoreBackup(f); };
  $('#eraseCancel').onclick = () => closeModal('#eraseModal');
  $('#themeToggle').onclick = toggleTheme;

  // Files can be dropped anywhere. Moving across child elements fires leave and
  // enter in pairs, so count depth rather than hiding on every leave.
  let depth = 0; const veil = (on) => $('#dropVeil').classList.toggle('on', on);
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  document.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth++; veil(true); });
  document.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  document.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) veil(false); });
  document.addEventListener('drop', (e) => {
    e.preventDefault(); depth = 0; veil(false);
    const all = [...(e.dataTransfer?.files || [])], good = all.filter((f) => /\.(pdf|csv)$/i.test(f.name));
    if (good.length) importFiles(good); else if (all.length) showToast('Only PDF and CSV files can be read', 'error');
  });

  $('#flowBtn').onclick = () => openSheet('flow');
  $('#txScope').onchange = (e) => { state.everywhere = e.target.value === 'all'; state.shown = PAGE; renderTransactionsTab(); };
  $('#categoryFilter').onchange = (e) => { state.selectedCategoryFilter = e.target.value; state.dir = 0; state.shown = PAGE; renderTransactions(); };
  $('#searchInput').oninput = debounce((e) => { state.searchQuery = e.target.value; state.shown = PAGE; renderTransactions(); }, 120);
  $('#moreTxns').onclick = () => { state.shown += PAGE; renderTransactions(); };
  $('#modalClose').onclick = $('#modalCancel').onclick = () => closeModal('#categoryModal');
  $('#modalSave').onclick = saveCategoryModal;

  const dismiss = (m) => { if (m.id !== 'importModal' || !$('#importDone').hidden) closeModal(`#${m.id}`); };
  // Press AND release must both land on the backdrop, or selecting text in a
  // field and letting go outside would throw the dialog away.
  let pressed = null;
  $$('.modal-overlay').forEach((m) => { m.onpointerdown = (e) => { pressed = e.target; }; m.onclick = (e) => { if (e.target === m && pressed === m) dismiss(m); }; });
  document.addEventListener('keydown', (e) => {
    const top = topModal();
    if (e.key === 'Escape' && top) { dismiss($(top)); return; }
    // Left and right arrow keys step through the months, unless something else is using them.
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !top && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.defaultPrevented && !e.target.closest?.('input, select, textarea, .hit')) { e.preventDefault(); stepPeriod(e.key === 'ArrowLeft' ? -1 : 1); }
  });

  new ResizeObserver(debounce(() => { if (state.period && !$('#dashboard').hidden) renderStrip(state.period, true); }, 60)).observe($('#strip'));
  addEventListener('scroll', () => document.body.classList.toggle('scrolled', scrollY > 8), { passive: true });
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', (e) => {
    let own = null; try { own = localStorage.getItem(THEME_KEY); } catch { /* private mode */ }
    if (!own) applyTheme(e.matches ? 'dark' : 'light');
  });
  initRules(state, buildRuleInput);
  initSheet({ state, missing, showRows, setPeriod, clearFilter, renderTransactionsTab, renderDashboard: () => renderDashboard() });
  if (isDesktop) {
    document.body.classList.add('desktop');
    const menu = { 'menu:import': importStatements, 'menu:export': exportBackup, 'menu:cashflow': () => state.period && openSheet('flow'), 'menu:prev-period': () => stepPeriod(-1), 'menu:next-period': () => stepPeriod(1) };
    for (const [k, fn] of Object.entries(menu)) window.desktop.onMenu(k, fn);
  }
};

const init = async () => {
  applyTheme(document.documentElement.dataset.theme || 'light');
  initEvents();
  try { await load(); } catch (err) { console.error(err); showToast(`Could not load saved data: ${err?.message || err}`, 'error'); }
  if (!state.allTransactions.length) { document.body.classList.add('intro'); setTimeout(() => document.body.classList.remove('intro'), 1400); }
  renderDashboard();
};

// Lets the tests drive the real import path and the real accounting.
window.__initPdfJs = initPdfJs;
window.__app = { importFiles, readPdf, parseStatement, catOf, nameOf, describe, state, renderDashboard, storage, load, refresh, showRows, setPeriod, goTo, openSheet, incomeTax, salaryBefore,
  findRecurring, recurringTotals, merchantKey, findFlows, findInterest, findBills, categorizeTransaction, similarityKey,
  buildRuleInput, evaluateRules, overallVerdict, applyTheme, toggleTheme, restoreBackup };

init();
