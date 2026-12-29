// The one list of groups and categories. Everything that names, colours or
// orders a category reads it from here.

/** Fixed order. Chart colours were checked for colour-blind separation in it. */
export const GROUPS = {
  essential:  { label: 'Essentials',        kind: 'out' },
  frivolous:  { label: 'Lifestyle',         kind: 'out' }, // key kept so saved choices still resolve
  business:   { label: 'Business',          kind: 'out' },
  insurance:  { label: 'Insurance',         kind: 'out' },
  remittance: { label: 'Sent abroad',       kind: 'out' },
  people:     { label: 'People',            kind: 'both' },
  giving:     { label: 'Giving',            kind: 'out' },
  cash:       { label: 'Cash',              kind: 'both' },
  unseen:     { label: 'Card with no statement', kind: 'out' },
  income:     { label: 'Income',            kind: 'in' },
  investment: { label: 'Investments',       kind: 'move' },
  transfer:   { label: 'Own transfers',     kind: 'move' },
};

export const CATEGORIES = {
  'essential:rent': 'Rent or mortgage', 'essential:groceries': 'Groceries & household', 'essential:transport': 'Transit & parking',
  'essential:car': 'Car payment', 'essential:fuel': 'Fuel', 'essential:phone': 'Phone & internet', 'essential:utilities': 'Utilities',
  'essential:healthcare': 'Health', 'essential:laundry': 'Laundry', 'essential:fees': 'Bank & card fees',
  'essential:interest': 'Interest', 'essential:other': 'Other essentials',

  'frivolous:shopping': 'Shopping', 'frivolous:rideshare': 'Rideshare', 'frivolous:travel': 'Flights & travel',
  'frivolous:dining': 'Restaurants & takeout', 'frivolous:coffee': 'Coffee, bakery & sweets', 'frivolous:wellness': 'Gym, supplements & grooming',
  'frivolous:carrental': 'Car rental', 'frivolous:apps': 'Apps & subscriptions', 'frivolous:entertainment': 'Going out',
  'frivolous:alcohol': 'Alcohol', 'frivolous:gifts': 'Gifts & flowers', 'frivolous:other': 'Other lifestyle',

  'business:tools': 'Tools & software', 'business:licence': 'Licences, fees & courses', 'business:events': 'Events & merch',
  'business:courier': 'Courier', 'business:other': 'Other business',

  'insurance:life': 'Life insurance', 'insurance:health': 'Health insurance', 'insurance:auto': 'Auto insurance',
  'insurance:home': 'Home / tenant insurance', 'insurance:other': 'Other insurance',

  'remittance:sent': 'Money sent abroad', 'remittance:family': 'Family support', 'remittance:other': 'Other remittance',
  'people:etransfer': 'E-transfers', 'people:wire': 'Wires received', 'people:other': 'Other people',
  'giving:charity': 'Charity', 'giving:other': 'Other giving',
  'cash:out': 'Cash withdrawn', 'cash:in': 'Cash deposited',
  'unseen:card': 'Card with no statement',

  'income:commission': 'Commission', 'income:paycheck': 'Paycheque', 'income:freelance': 'Freelance',
  'income:government': 'Government benefits', 'income:taxrefund': 'Tax refund', 'income:pension': 'Pension',
  'income:interest': 'Interest & dividends', 'income:rewards': 'Card cash back', 'income:refund': 'Refund',
  'income:other': 'Other income',

  'investment:account': 'Investment account', 'investment:crypto': 'Crypto', 'investment:other': 'Other investment',
  'transfer:credit_payment': 'Card payment', 'transfer:internal': 'Between own accounts', 'transfer:other': 'Other transfer',
};

/** Names used by earlier versions, so old saved choices keep working. */
export const LEGACY = {
  'frivolous:subscriptions': 'frivolous:apps', 'investment:stocks': 'investment:account',
  'investment:retirement': 'investment:account',
};
export const currentCat = (c) => LEGACY[c] || c;

export const groupOf = (c) => String(c || '').split(':')[0];
export const groupLabel = (g) => GROUPS[g]?.label || 'Uncategorized';
export const categoryLabel = (c) => CATEGORIES[c] || (c && !c.includes(':') ? groupLabel(c) : 'Uncategorized');
