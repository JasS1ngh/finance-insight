// Classic personal-finance rules of thumb, evaluated against real numbers.
//
// Three hard commitments in here:
//  1. Never invent an input. A rule that needs data we don't have returns
//     verdict 'unknown' with a prompt, rather than a confident wrong number.
//  2. Only show rules that apply to this person. Someone with no mortgage and
//     no loans should never see a debt-service cap.
//  3. The voice is blunt. Good numbers get praised, bad numbers get told off.
//     Sharp about the arithmetic, never about the person.

export const RULE_CATEGORIES = ['Budget', 'Savings', 'Debt', 'Investing'];

const pct = (n) => `${Math.round(n)}%`;
const money = (n) =>
  new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD', maximumFractionDigits: 0 }).format(n || 0);
const money2 = (n) =>
  new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD', maximumFractionDigits: 2 }).format(n || 0);
const safeDiv = (a, b) => (b > 0 ? a / b : null);

export const VERDICT_WEIGHT = { bad: 0, warn: 1, good: 2, unknown: 3 };

/** Which profile answers unlock which rules. */
export const ALWAYS_ON = ['50-30-20', 'pay-yourself-first', 'emergency-fund', 'rule-72', 'rule-4pct'];

/**
 * @param {object} i
 * @param {number} i.months         months of statement data
 * @param {number} i.income         avg monthly money in
 * @param {number} i.needs          avg monthly essential + insurance + remittance
 * @param {number} i.wants          avg monthly lifestyle
 * @param {number} i.invested       avg monthly money moved to investments
 * @param {number} i.housing        avg monthly rent/mortgage seen in statements
 * @param {number} i.transport      avg monthly transport
 * @param {number} i.cardPayments   avg monthly money sent to cards we have no statement for
 * @param {number} [i.other]         avg monthly money out that is neither: business, people, giving, cash
 * @param {number} [i.help]          avg monthly wires received, already left out of income
 * @param {object} i.profile
 * @param {Array}  i.goals
 */
export function evaluateRules(i) {
  const p = i.profile || {};
  const grossMonthly = p.grossAnnual > 0 ? p.grossAnnual / 12 : null;
  const incomeBase = grossMonthly || i.income;
  const caveat = grossMonthly ? '' : ' Measured against what came in. Add your income before tax for the real ratio.';

  // Money sent to a credit card is NOT saved. It either settles spending already
  // made on the card or pays down a balance. Counting it as leftover (the old
  // behaviour) inflated the savings rate enormously.
  const cardOut = i.cardPayments || 0;
  const otherOut = i.other || 0;
  const trackedSpend = i.needs + i.wants + otherOut;
  const leftover = i.income - trackedSpend - i.invested - cardOut;
  const saved = i.invested + leftover;
  const savingsRate = safeDiv(saved, i.income);
  // Whatever the card bought is invisible to us — say so rather than pretend.
  const blindNote = cardOut > 0
    ? `${money(cardOut)}/mo goes to cards you have not added. What those cards bought is not in here. Add those card statements for the full picture.`
    : null;
  const helpNote = i.help > 1 ? `Wires you received (${money(i.help)}/mo) are left out of income. That is help, not a budget.` : null;
  const budgetNote = [helpNote, blindNote].filter(Boolean).join(' ') || null;
  const others = [
    ...(otherOut > 0 ? [['Everything else: business, people, giving, cash', money2(otherOut)]] : []),
    ...(cardOut > 0 ? [['To cards with no statement', money2(cardOut)]] : []),
  ];

  // Housing: statements first, then what you told us in Profile.
  const housingCost = i.housing > 0 ? i.housing : (Number(p.monthlyHousing) || 0);
  const housingFromProfile = i.housing <= 0 && housingCost > 0;
  // Looking forward (a buffer, a retirement) uses the rent you pay now. Looking back uses what was paid.
  const needsNow = i.needsNow || i.needs;
  const rentNote = needsNow - i.needs > 25 ? `This uses the rent you pay now, ${money(housingCost)}. Your 12-month average is lower because some of those months show no rent.` : null;

  // Debts and investments are free-form lists — any number of named accounts.
  const debts = (p.debts || []).filter((d) => Number(d.balance) > 0 || Number(d.limit) > 0);
  const investments = (p.investments || []).filter((v) => Number(v.value) > 0);
  // Typing 0 is an answer. Leaving it blank is not.
  const portfolioKnown = (p.investments || []).some((v) => v.value !== '' && v.value != null);
  const nameOf = (r, fallback) => (r?.name || '').trim() || fallback;

  const debtTotal = debts.reduce((s, d) => s + (Number(d.balance) || 0), 0);
  const revolving = debts.filter((d) => Number(d.limit) > 0);
  const limitTotal = revolving.reduce((s, d) => s + Number(d.limit), 0);
  const revolvingBalance = revolving.reduce((s, d) => s + (Number(d.balance) || 0), 0);
  const worstDebt = debts.filter((d) => Number(d.rate) > 0)
    .sort((a, b) => Number(b.rate) - Number(a.rate))[0] || null;

  const portfolio = investments.reduce((s, v) => s + Number(v.value), 0);
  // Blended return, weighted by how much sits in each account.
  const weighted = investments.reduce((s, v) => s + Number(v.value) * (Number(v.rate) || 0), 0);
  const anyRate = investments.some((v) => Number(v.rate) > 0);
  const blendedReturn = portfolio > 0 && anyRate ? weighted / portfolio : 0;

  const hasDebt = debts.length > 0;
  const owns = Number(p.homeValue) > 0;

  const out = [];
  const add = (r) => out.push(r);

  // ---------------------------------------------------------------- 50/30/20
  if (i.income > 0) {
    const nPct = (i.needs / i.income) * 100;
    const wPct = (i.wants / i.income) * 100;
    const sPct = (saved / i.income) * 100;
    const cPct = ((cardOut + otherOut) / i.income) * 100;
    const verdict = sPct < 0 ? 'bad' : nPct <= 55 && wPct <= 33 && sPct >= 18 ? 'good' : sPct < 5 ? 'bad' : 'warn';
    add({
      id: '50-30-20', category: 'Budget', name: '50/30/20 budget',
      target: '50% · 30% · 20%',
      actual: `${pct(nPct)} · ${pct(wPct)} · ${pct(sPct)}`,
      verdict,
      detail:
        sPct < 0
          ? `Needs take ${pct(nPct)}, lifestyle ${pct(wPct)}${cPct >= 1 ? `, everything else ${pct(cPct)}` : ''}. That is ${money(Math.abs(saved))} a month more than comes in. Fix this before anything else on this page.`
          : verdict === 'good'
            ? `Needs ${pct(nPct)}, lifestyle ${pct(wPct)}, saved ${pct(sPct)}. This is a working budget. Keep it exactly here.`
            : verdict === 'bad'
              ? `Needs ${pct(nPct)}, lifestyle ${pct(wPct)}, and only ${pct(sPct)} left over. Something big has to go, not something small.`
              : `Needs ${pct(nPct)}, lifestyle ${pct(wPct)}, saved ${pct(sPct)}. The gap to 20% is ${money(Math.max(0, i.income * 0.2 - saved))}/mo.`,
      note: budgetNote,
      how: 'What comes in, split three ways: needs (what you cannot cancel), lifestyle (what you choose), and what is left over. It uses the average of your complete months. Paying a card off is not counted, because the purchases already were.',
      inputs: [
        [i.help > 1 ? 'Money in each month, without wires' : 'Money in each month', money2(i.income)],
        ['− Needs: essentials, insurance, money sent home', money2(i.needs)],
        ['− Lifestyle', money2(i.wants)],
        ...others.map(([k, v]) => [`− ${k}`, v]),
        [saved < 0 ? '= Short each month' : '= Saved each month', money2(saved)],
        ...(i.help > 1 ? [['+ Wires received', money2(i.help)], ['= What your statements show', money2(saved + i.help)]] : []),
      ],
      viz: {
        type: 'stack',
        total: i.income,
        parts: [
          { label: 'Needs', value: i.needs, color: 'var(--essential)', target: 50 },
          { label: 'Lifestyle', value: i.wants, color: 'var(--frivolous)', target: 30 },
          { label: 'Everything else', value: otherOut + cardOut, color: 'var(--grey-2)' },
          { label: saved < 0 ? 'Short' : 'Saved', value: Math.max(0, saved), shown: saved, color: saved < 0 ? 'var(--bad)' : 'var(--insurance)', target: saved < 0 ? null : 20 },
        ],
      },
    });
  }

  // ---------------------------------------------------------------- pay yourself first
  if (i.income > 0) {
    const r = savingsRate * 100;
    const verdict = r >= 20 ? 'good' : r >= 10 ? 'warn' : 'bad';
    add({
      id: 'pay-yourself-first', category: 'Savings', name: 'Pay yourself first',
      target: '10–20% of income, automated',
      actual: pct(r),
      verdict,
      detail:
        r < 0
          ? `You are going backwards by ${money(Math.abs(saved))} a month. Get this above zero before you invest anything.`
          : verdict === 'good'
            ? `You put away ${pct(r)}, or ${money(saved)} a month. That clears the 20% bar. Automate it on payday so it survives a bad month.`
            : verdict === 'bad'
              ? `${pct(r)}. Everyone gets paid before you do. Set a standing transfer of ${money(i.income * 0.1)} for the morning you get paid, and make the rest of your life fit what's left.`
              : `${pct(r)} saved. It clears the 10% floor and nothing more. Push it to ${money(i.income * 0.2)} to hit 20%.`,
      note: budgetNote,
      how: 'What actually stays with you each month (money moved to investments, plus whatever is left after everything that went out), divided by income.',
      inputs: [
        [i.help > 1 ? 'Money in, without wires' : 'Money in', money2(i.income)],
        ['− Needs', money2(i.needs)],
        ['− Lifestyle', money2(i.wants)],
        ...others.map(([k, v]) => [`− ${k}`, v]),
        ['= Left in account', money2(leftover)],
        ['+ Moved to investments', money2(i.invested)],
        ['= Saved', money2(saved)],
      ],
      viz: { type: 'gauge', value: Math.max(0, r), bands: [[0, 10], [10, 20], [20, 40]], max: 40, unit: '%' },
    });
  }

  // ---------------------------------------------------------------- emergency fund
  {
    const monthlyEssential = needsNow;
    const lo = monthlyEssential * 3, hi = monthlyEssential * 6;
    const efGoal = (i.goals || []).find((g) => /emergency|rainy|buffer/i.test(g.name || ''));
    const typed = p.emergencyFund != null;
    const have = typed ? Number(p.emergencyFund) || 0 : efGoal ? Number(efGoal.saved) || 0 : 0;
    const known = typed || !!efGoal;
    const monthsCovered = safeDiv(have, monthlyEssential);

    const base = { id: 'emergency-fund', category: 'Savings', name: 'Emergency fund (3–6 months)', note: rentNote,
      how: 'Three to six months of essential spending, held in cash you can reach the same day. Sized on your own essentials, not a round number.',
      inputs: [['Monthly essentials', money2(monthlyEssential)], ['3-month floor', money2(lo)], ['6-month ceiling', money2(hi)], ['You have', known ? money2(have) : 'not set']] };

    if (!monthlyEssential) {
      add({ ...base, target: '3–6 months of essentials', actual: 'not yet', verdict: 'unknown',
        detail: 'Not enough categorized spending yet to know what one month of survival costs you.' });
    } else if (!known) {
      add({ ...base, target: `${money(lo)} – ${money(hi)}`, actual: 'not tracked', verdict: 'unknown', needs: 'emergencyFund',
        detail: `Your essentials run ${money(monthlyEssential)}/mo, so your buffer needs to be ${money(lo)} to ${money(hi)}. Type what you have. If it is nothing, type 0.` });
    } else {
      const verdict = monthsCovered >= 3 ? 'good' : monthsCovered >= 1.5 ? 'warn' : 'bad';
      add({ ...base, target: `${money(lo)} – ${money(hi)}`, actual: `${money(have)} · ${monthsCovered.toFixed(1)} mo`, verdict,
        detail:
          verdict === 'good'
            ? `${monthsCovered.toFixed(1)} months covered. You can lose your income tomorrow and be fine. Keep it somewhere that pays interest and leave it alone.`
            : verdict === 'bad'
              ? `${have > 0 ? `${monthsCovered.toFixed(1)} months.` : 'Nothing set aside.'} One broken transmission and you are borrowing at 20%. Get to ${money(lo)} before you invest another dollar.`
              : `${monthsCovered.toFixed(1)} months. Enough for a scare, not for a lost job. ${money(lo - have)} more gets you to the floor.`,
        viz: { type: 'progress', value: have, milestones: [[lo, '3 mo'], [hi, '6 mo']], max: Math.max(hi, have) } });
    }
  }

  // ---------------------------------------------------------------- housing (only if they pay for housing)
  {
    const label = owns ? 'mortgage, taxes and fees' : housingFromProfile ? 'rent or mortgage' : 'rent';
    if (housingCost > 0 && !(incomeBase > 0)) { /* no income on file: a share of nothing means nothing */ }
    else if (housingCost <= 0) {
      add({ id: 'housing-28', category: 'Debt', name: '28% housing cap', target: '28% of income at most',
        actual: 'not set', verdict: 'unknown', needs: 'monthlyHousing',
        how: 'Everything you pay to keep a roof over your head should stay under 28% of gross income. It applies to rent exactly as it does to a mortgage.',
        detail: 'No rent or mortgage found in these statements. If you pay it from another account or on a card, type the monthly amount.' });
    } else {
      const v = (housingCost / incomeBase) * 100;
      const verdict = v <= 28 ? 'good' : v <= 35 ? 'warn' : 'bad';
      add({ id: 'housing-28', category: 'Debt', name: '28% housing cap', target: '28% of income at most',
        actual: pct(v), verdict,
        detail:
          verdict === 'good'
            ? `Housing is ${pct(v)} of income, inside the 28% cap. That is what gives the rest of your budget room.${caveat}`
            : verdict === 'bad'
              ? `${pct(v)} of your income goes on ${label}. The cap is 28%. Skipping coffee will not fix a number this size. Earning more or moving will.${caveat}`
              : `${pct(v)} on ${label}, over the 28% cap. That is why saving feels hard. Send every raise to savings, not to a bigger place.${caveat}`,
        note: housingFromProfile ? 'Using the amount you typed, not one found in your statements.' : null,
        how: `Everything you pay for shelter (${label}), divided by gross (pre-tax) income. The rule applies to renters exactly as it does to owners.`,
        inputs: [['Monthly housing', money2(housingCost)], [grossMonthly ? 'Gross monthly income' : i.help > 1 ? 'Money in each month, without wires' : 'Money in each month', money2(incomeBase)], ['28% cap', money2(incomeBase * 0.28)]],
        viz: { type: 'ratio', value: v, cap: 28, warnAt: 35, max: 60 } });
    }
  }

  // ---------------------------------------------------------------- debt service (only if they owe)
  if (hasDebt && incomeBase > 0) {
    const loans = debts.reduce((s, d) => s + (Number(d.payment) || 0), 0), payments = i.cardPayments + loans;
    const totalDebt = housingCost + payments;
    const v = (totalDebt / incomeBase) * 100;
    const verdict = v <= 36 ? 'good' : v <= 45 ? 'warn' : 'bad';
    add({ id: 'debt-36', category: 'Debt', name: '28/36 rent plus debt cap', target: '36% of income at most',
      actual: pct(v), verdict,
      detail:
        verdict === 'good'
          ? `Rent plus debt payments take ${pct(v)}, under the 36% line lenders use.${caveat}`
          : verdict === 'bad'
            ? `Rent plus debt payments take ${pct(v)}. The cap is 36%. ${housingCost > payments * 2 ? `Most of it is the rent, ${money(housingCost)}. Do not add a single new payment.` : 'Clear the highest-rate balance first and do not add a single new payment.'}${caveat}`
            : `Rent plus debt payments take ${pct(v)}, over the 36% line. Clear one balance before you take on anything new.${caveat}`,
      how: 'Housing plus every debt payment (cards, loans, financing), divided by gross income. Lenders use this exact number to decide what you can borrow.',
      inputs: [['Housing', money2(housingCost)], ['Card & loan payments', money2(payments)], ['Total', money2(totalDebt)], [grossMonthly ? 'Gross monthly income' : i.help > 1 ? 'Money in each month, without wires' : 'Money in each month', money2(incomeBase)]],
      viz: { type: 'ratio', value: v, cap: 36, warnAt: 45, max: 70 } });
  }

  // ---------------------------------------------------------------- credit utilization (only if they have a card)
  if (revolving.length) {
    if (!(limitTotal > 0)) {
      add({ id: 'credit-30', category: 'Debt', name: '30% credit utilization', target: '≤30%, ideally ≤10%',
        actual: 'not set', verdict: 'unknown', needs: 'debts',
        how: 'Balance divided by total credit limit. It weighs heavily in your credit score.',
        detail: 'Add your total credit limit and current balance and I will check this.' });
    } else {
      const v = (revolvingBalance / limitTotal) * 100;
      const verdict = v <= 10 ? 'good' : v <= 30 ? 'warn' : 'bad';
      add({ id: 'credit-30', category: 'Debt', name: '30% credit utilization', target: '≤30%, ideally ≤10%',
        actual: pct(v), verdict,
        detail:
          verdict === 'good'
            ? `${pct(v)} utilization. That is the range lenders like best.`
            : verdict === 'bad'
              ? `${pct(v)} of your limit is used. Above 30% your score takes a hit and every future loan costs more. Get it under ${money(limitTotal * 0.3)}.`
              : `${pct(v)} used. Under the ceiling but above the 10% sweet spot. ${money(limitTotal * 0.1)} is the target.`,
        how: 'What you owe on cards divided by your total limit. Under 30% protects your score; under 10% optimizes it.',
        inputs: [...revolving.map((d, n) => [nameOf(d, `Card ${n + 1}`), `${money2(Number(d.balance) || 0)} of ${money2(Number(d.limit))}`]),
                 ['Total balance', money2(revolvingBalance)], ['Total limit', money2(limitTotal)], ['30% ceiling', money2(limitTotal * 0.3)]],
        viz: { type: 'ratio', value: v, cap: 30, warnAt: 60, max: 100, good: 10 } });
    }
  }

  // ---------------------------------------------------------------- home maintenance (owners only)
  if (owns) {
    const annual = Number(p.homeValue) * 0.01;
    add({ id: 'home-1pct', category: 'Debt', name: '1% home maintenance', bare: true, target: '1–2% of home value per year',
      actual: `${money(annual / 12)}/mo`, verdict: 'unknown',
      how: 'Set aside 1–2% of what the home cost, every year, in a separate account for repairs.',
      inputs: [['Home value', money2(p.homeValue)], ['1% per year', money2(annual)], ['Per month', money2(annual / 12)]],
      detail: `On a ${money(p.homeValue)} home, put ${money(annual / 12)} a month somewhere separate. Roofs and furnaces do not wait for a good month.` });
  }

  // ---------------------------------------------------------------- vehicle (only if there are transport costs)
  if (i.transport > 0 && incomeBase > 0) {
    const p10 = (i.transport / incomeBase) * 100;
    const verdict = p10 <= 10 ? 'good' : p10 <= 15 ? 'warn' : 'bad';
    add({ id: 'car-20-4-10', category: 'Debt', name: '10% cap on getting around', target: '≤10% of income',
      actual: pct(p10), verdict,
      detail:
        verdict === 'good'
          ? `Getting around costs ${pct(p10)} of income, inside the 10% cap. Keep it there.${caveat}`
          : verdict === 'bad'
            ? `${pct(p10)} of your income is moving you around. The cap is 10%, and rides are the part you can cut tomorrow.${caveat}`
            : `${pct(p10)} on getting around, over the 10% guideline. Swap a few rides for transit and it is fixed.${caveat}`,
      how: 'Transit, fuel, rides, rentals and parking, divided by income. If you buy a car, the 20/4/10 rule puts it under the same cap: 20% down, a 4-year loan at most, all costs under 10%.',
      inputs: [['Getting around, per month', money2(i.transport)], ['10% cap', money2(incomeBase * 0.1)]],
      viz: { type: 'ratio', value: p10, cap: 10, warnAt: 15, max: 30 } });
  }

  // ---------------------------------------------------------------- investing
  {
    const port = portfolio;
    const rate = blendedReturn > 0 ? Math.round(blendedReturn * 10) / 10 : 8;
    const isDefaultRate = !(blendedReturn > 0);
    const years = 72 / rate;
    // Ten years or so to double is the usual long-run yardstick; past fifteen, rising prices eat most of it.
    const verdict = portfolioKnown && port <= 0 ? 'bad' : !(port > 0) || isDefaultRate ? 'unknown' : years <= 10.5 ? 'good' : years <= 15 ? 'warn' : 'bad';
    add({ id: 'rule-72', category: 'Investing', name: 'Rule of 72 (doubling time)', bare: true,
      target: portfolioKnown && port <= 0 ? 'something invested' : `72 ÷ ${rate}% = ${years.toFixed(1)} years`,
      actual: port > 0 ? `${money(port)} → ${money(port * 2)}` : portfolioKnown ? money(0) : `${years.toFixed(1)} yrs to double`,
      verdict, needs: port > 0 && !isDefaultRate ? null : 'investments',
      how: 'Divide 72 by your yearly return to get the years it takes money to double. Here, about 10 years or less is good, 15 is close, and longer fails. It is arithmetic, not a forecast: nobody can promise a return, and higher ones swing more.',
      inputs: [...investments.map((v, n) => [nameOf(v, `Account ${n + 1}`), `${money2(Number(v.value))}${Number(v.rate) > 0 ? ` at ${v.rate}%` : ''}`]),
               ['Total invested', portfolioKnown ? money2(port) : 'not set'],
               [investments.length > 1 ? 'Blended return' : isDefaultRate ? 'Assumed return' : 'Return', `${rate}%${isDefaultRate ? ' (example)' : ''}`],
               ['Years to double', years.toFixed(1)]],
      detail: port > 0
        ? `At ${rate}%, ${money(port)} becomes ${money(port * 2)} in about ${years.toFixed(1)} years without you adding a cent. ${isDefaultRate ? 'That 8% is only an example. Type the return you really get.' : verdict === 'bad' ? 'That is slow. Rising prices take most of the gain.' : verdict === 'warn' ? 'It grows, but slowly.' : `By year ${(years * 2).toFixed(0)} it is ${money(port * 4)}.`}`
        : portfolioKnown ? `Nothing doubles from zero. At ${rate}%, every $1,000 you put in would be $2,000 in about ${years.toFixed(0)} years.`
          : `At ${rate}% a year money doubles every ${years.toFixed(1)} years. Type what you have invested and what it earns.`,
      viz: port > 0 ? { type: 'doubling', start: port, rate, periods: 4 } : null });

    // debt rate vs market return — only when there is debt with a rate
    const debtBal = Number(worstDebt?.balance) || 0;
    const dRate = Number(worstDebt?.rate) || 0;
    const debtName = nameOf(worstDebt, 'that debt');
    if (hasDebt && debtBal > 0 && dRate > 0) {
      const annualCost = debtBal * (dRate / 100);
      const beatsMarket = dRate > rate;
      add({ id: 'debt-vs-invest', category: 'Investing', name: 'Card rate vs investing', bare: true,
        target: `clear anything above ${rate}% first`, actual: `${dRate}% vs ${rate}%`,
        note: debts.length > 1 ? `Comparing your highest-rate debt (${debtName}) against your blended return.` : null,
        verdict: beatsMarket ? 'bad' : 'warn',
        detail: beatsMarket
          ? `${debtName} charges ${dRate}%. Investing might earn ${rate}%. Clear the card first. Carrying ${money(debtBal)} for a year would cost ${money(annualCost)}, or ${money(annualCost / 12)} a month.`
          : `${dRate}% debt against a ${rate}% expected return. Close enough that investing the difference is defensible, but ${money(annualCost)}/yr of interest is certain while the market return is not.`,
        how: 'Paying off debt returns exactly its interest rate, guaranteed. Compare that to what you expect to earn investing; the higher number wins.',
        inputs: [...debts.map((d, n) => [nameOf(d, `Debt ${n + 1}`), `${money2(Number(d.balance) || 0)}${Number(d.rate) > 0 ? ` at ${d.rate}%` : ''}`]),
                 ['Total owed', money2(debtTotal)], ['Highest rate', `${dRate}%, ${debtName}`],
                 ['Interest per year on it', money2(annualCost)], ['Expected return', `${rate}%`]],
        viz: { type: 'compare', left: { label: 'Debt costs', value: dRate }, right: { label: 'Investing earns', value: rate } } });
    }

    // 4% rule
    const annualNeeds = needsNow * 12;
    if (annualNeeds > 0) {
      const fiNumber = annualNeeds * 25;
      const safeWithdrawal = port * 0.04;
      add({ id: 'rule-4pct', category: 'Investing', name: '4% rule (retirement)', note: rentNote, target: `${money(fiNumber)} invested`,
        actual: portfolioKnown ? money(port) : 'not set',
        // Nobody is meant to be there at thirty, so partway says how far, not "failing".
        verdict: !portfolioKnown ? 'unknown' : port >= fiNumber ? 'good' : port > 0 ? 'warn' : 'bad',
        word: port > 0 && port < fiNumber ? `${port / fiNumber < 0.01 ? '<1' : Math.floor((port / fiNumber) * 100)}% there` : null,
        needs: portfolioKnown ? null : 'investments',
        how: 'Withdraw 4% of your portfolio in year one and adjust for inflation after, and it historically lasts 30+ years. Flip it around: you need 25× your annual spending invested.',
        inputs: [['Annual essentials', money2(annualNeeds)], ['× 25', money2(fiNumber)], ['Portfolio', port > 0 ? money2(port) : 'not set'], ['4% of it per month', port > 0 ? money2(safeWithdrawal / 12) : 'not set']],
        detail: port > 0
          ? (port >= fiNumber
              ? `You're there. ${money(port)} supports ${money(safeWithdrawal / 12)}/mo indefinitely and your essentials are ${money(needsNow)}/mo. Work is optional.`
              : `Your essentials cost ${money(annualNeeds)}/yr, so you need about ${money(fiNumber)} invested to never work again. You have ${money(port)}, ${port / fiNumber < 0.01 ? 'under 1%' : `${Math.floor((port / fiNumber) * 100)}%`} of the way. Today it safely pays you ${money(safeWithdrawal / 12)}/mo.`)
          : `Your essentials run ${money(annualNeeds)} a year, so ${money(fiNumber)} invested would cover them. ${portfolioKnown ? 'You are at zero, so the first thousand matters more than the last.' : 'Type what you have invested to see how close you are.'}`,
        viz: port > 0 ? { type: 'progress', value: port, milestones: [[fiNumber, 'Financially independent']], max: Math.max(fiNumber, port) } : null });
    }
  }

  return out;
}

export function overallVerdict(rules, i = null) {
  const scored = rules.filter((r) => r.verdict !== 'unknown');
  if (!scored.length) return { tone: 'unknown', text: 'Not enough yet. Type a few numbers, or add your statements.' };
  // One or two rules is a glimpse, not a verdict on someone's money.
  if (i && !(i.income > 0)) return { tone: 'unknown', text: 'Not enough to judge yet. Most of these need to know what comes in, so type your monthly income.' };
  const bad = scored.filter((r) => r.verdict === 'bad').length;
  const good = scored.filter((r) => r.verdict === 'good').length;
  const ratio = good / scored.length;

  if (bad === 0 && ratio >= 0.8)
    return { tone: 'good', text: `${good} of ${scored.length} pass and nothing fails. This is well run. Keep going.` };
  if (bad === 0)
    return { tone: 'warn', text: `${good} of ${scored.length} pass and none fail. Your next raise should go to the ones marked Close.` };
  const short = i ? i.needs + i.wants + (i.other || 0) + (i.cardPayments || 0) - i.income : 0;
  if (short > 1)
    return { tone: 'bad', text: `${bad} of ${scored.length} fail, and most trace back to one number: ${money(short)} a month more goes out than comes in.` };
  return { tone: 'bad', text: `${bad} of ${scored.length} ${bad > 1 ? 'fail' : 'fails'}, ${good} pass. Fix the failures first.` };
}
