// A 2026 income tax estimate for one person with no dependants, outside Quebec.
//
// Rates and amounts are the Canada Revenue Agency's:
//   brackets          canada.ca, "Tax rates and income brackets for individuals, current year"
//   personal amounts  T4127 table 8.23, and the CRA indexation page
//   CPP and EI        T4127 tables 8.24 to 8.28
// Left out on purpose: RRSP room, tuition, medical, dependants, benefits and
// British Columbia's low-income reduction. Those can only make the bill smaller.

export const TAX_YEAR = 2026;
const TOP = Infinity;

const FED = { bands: [[58523, .14], [117045, .205], [181440, .26], [258482, .29], [TOP, .33]], basic: 16452, floor: 14829, from: 181440, to: 258482, work: 1501 };
export const PROVINCES = {
  ON: { name: 'Ontario', basic: 12989, bands: [[53891, .0505], [107785, .0915], [150000, .1116], [220000, .1216], [TOP, .1316]] },
  AB: { name: 'Alberta', basic: 22769, bands: [[61200, .08], [154259, .10], [185111, .12], [246813, .13], [370220, .14], [TOP, .15]] },
  BC: { name: 'British Columbia', basic: 13216, bands: [[50363, .056], [100728, .077], [115648, .105], [140430, .1229], [190405, .147], [265545, .168], [TOP, .205]] },
  MB: { name: 'Manitoba', basic: 15780, bands: [[47564, .108], [101200, .1275], [TOP, .174]] },
  NB: { name: 'New Brunswick', basic: 13664, bands: [[52333, .094], [104666, .14], [193861, .16], [TOP, .195]] },
  NL: { name: 'Newfoundland and Labrador', basic: 13094, bands: [[44678, .087], [89354, .145], [159528, .158], [223340, .178], [285319, .198], [570638, .208], [1141275, .213], [TOP, .218]] },
  NS: { name: 'Nova Scotia', basic: 11932, bands: [[30995, .0879], [61991, .1495], [97417, .1667], [157124, .175], [TOP, .21]] },
  PE: { name: 'Prince Edward Island', basic: 15000, bands: [[33928, .095], [65820, .1347], [106890, .166], [142520, .1762], [200000, .19], [TOP, .20]] },
  SK: { name: 'Saskatchewan', basic: 20381, bands: [[54532, .105], [155805, .125], [TOP, .145]] },
  NT: { name: 'Northwest Territories', basic: 18198, bands: [[53003, .059], [106009, .086], [172346, .122], [TOP, .1405]] },
  NU: { name: 'Nunavut', basic: 19659, bands: [[55801, .04], [111602, .07], [181439, .09], [TOP, .115]] },
  YT: { name: 'Yukon', basic: null, bands: [[58523, .064], [117045, .09], [181440, .109], [500000, .128], [TOP, .15]] },
};
const CPP = { ympe: 74600, exempt: 3500, rate: .0595, credit: .0495 / .0595, top: 85000, rate2: .04 };
const EI = { max: 68900, rate: .0163 };

const banded = (x, bands) => { let tax = 0, low = 0; for (const [hi, r] of bands) { if (x > low) tax += (Math.min(x, hi) - low) * r; low = hi; } return tax; };
const num = (v) => Math.max(0, Number(v) || 0);

/**
 * @param {{salary?:number, self?:number, costs?:number, other?:number, prov?:string}} o  yearly amounts, before tax
 */
export function incomeTax({ salary = 0, self = 0, costs = 0, other = 0, prov = 'ON' }) {
  const P = PROVINCES[prov] || PROVINCES.ON;
  salary = num(salary); other = num(other);
  const own = Math.max(0, num(self) - num(costs)), work = salary + own;

  // CPP: an employee pays one half, someone self-employed pays both halves on the rest of the room.
  const upTo = (x) => Math.max(0, Math.min(x, CPP.ympe) - CPP.exempt), above = (x) => Math.max(0, Math.min(x, CPP.top) - CPP.ympe);
  const cppPay = upTo(salary) * CPP.rate, cpp2Pay = above(salary) * CPP.rate2;
  const half = (upTo(work) - upTo(salary)) * CPP.rate, half2 = (above(work) - above(salary)) * CPP.rate2;
  const cpp = cppPay + cpp2Pay + 2 * (half + half2);
  const ei = Math.min(salary, EI.max) * EI.rate;

  // The employer's half, and the newer "enhanced" part of your own, come off income. The rest is a credit.
  const base = (cppPay + half) * CPP.credit;
  const deduct = (half + half2) + (cppPay + half) * (1 - CPP.credit) + cpp2Pay + half2;
  const taxable = Math.max(0, work + other - deduct);

  const basicFed = FED.basic - (FED.basic - FED.floor) * Math.min(1, Math.max(0, (taxable - FED.from) / (FED.to - FED.from)));
  const federal = Math.max(0, banded(taxable, FED.bands) - (basicFed + Math.min(FED.work, salary) + base + ei) * FED.bands[0][1]);

  let provincial = Math.max(0, banded(taxable, P.bands) - ((P.basic ?? basicFed) + (prov === 'YT' ? Math.min(FED.work, salary) : 0) + base + ei) * P.bands[0][1]);
  let health = 0;
  if (prov === 'ON') {
    provincial += Math.max(0, provincial - 5818) * .2 + Math.max(0, provincial - 7446) * .36;   // surtax
    provincial -= Math.max(0, Math.min(provincial, 600 - provincial));                          // low-income reduction
    health = taxable <= 20000 ? 0 : taxable <= 36000 ? Math.min(300, .06 * (taxable - 20000)) : taxable <= 48000 ? Math.min(450, 300 + .06 * (taxable - 36000))
      : taxable <= 72000 ? Math.min(600, 450 + .25 * (taxable - 48000)) : taxable <= 200000 ? Math.min(750, 600 + .25 * (taxable - 72000)) : Math.min(900, 750 + .25 * (taxable - 200000));
  }
  const total = federal + provincial + health + cpp + ei, gross = work + other;
  return { gross, own, taxable, federal, provincial, health, cpp, ei, total, rate: gross > 0 ? total / gross : 0, province: P.name };
}

/** Pay lands after tax. Work back to the salary that would leave this much. */
export function salaryBefore(takeHome, prov = 'ON') {
  if (!(takeHome > 0)) return 0;
  let lo = takeHome, hi = takeHome * 2.5;
  for (let i = 0; i < 50; i++) { const mid = (lo + hi) / 2; if (mid - incomeTax({ salary: mid, prov }).total < takeHome) lo = mid; else hi = mid; }
  return Math.round(hi);
}
