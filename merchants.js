// Turns a bank's raw description into a name a person recognizes and a category.
//
//   "Point of sale purchase Opos Remitly* A1b2c Vancouver BCCA" -> Remitly, sent abroad
//   "PRESTO FARE/ABCD123456 TORONTO ON"                         -> Presto, transit
//
// Order matters: the first rule that matches wins, so specific names sit above
// generic words. This file is a dictionary of national chains, common words and the
// phrases Canadian banks print, and it is public. Names that say something about one
// person (a local shop, a clinic, an employer) go in merchants-own.js, which never
// leaves this computer: the web and single-file builds swap in an empty one.
import { OWN, OWN_CITIES } from './merchants-own.js';

/** [pattern, display name (null = tidy the raw text), category, confidence] */
const RULES = [
  // ---- the bank's own mechanics -------------------------------------------
  [/returned nsf cheque (.+)/i, null, 'REVERSAL'],
  [/interac e-?transfer rtn|e-?transfer (return|cancel)/i, 'Returned e-transfer', 'people:etransfer'],
  [/interac|\be-?transfer\b/i, 'E-transfer', 'people:etransfer'],
  [/^cash back reward|misc\. payment cash back/i, 'Card cash back', 'income:rewards'],
  [/cash back (redeemed|sent)/i, 'Cash back paid out', 'transfer:internal'],
  [/cash back|remises|spend bonus|statement credit|welcome bonus/i, 'Card cash back', 'income:rewards'],
  [/transfer to credit card|credit card\/loc|bill payment .*(mastercard|visa|amex|american express)|cc payment|credit card payment/i, 'Card payment', 'transfer:credit_payment'],
  [/^payment from\b|payment,? thank you|^payment received|^scotiabank transit/i, 'Card payment', 'transfer:credit_payment'],
  [/temp auth hold/i, null, 'KEEP'],
  [/purchase interest|interest charges?|overdraft interest|cash advance interest|balance transfer interest/i, 'Interest', 'essential:interest'],
  [/annual fee/i, 'Card annual fee', 'essential:fees'],
  [/nsf cheque charge|nsf fee/i, 'NSF fee', 'essential:fees'],
  [/service charge .*(wire|mts)/i, 'Wire fee', 'essential:fees'],
  [/service charge|monthly (plan )?fee|overdrawn|account fee|transaction fee|overdraft (fee|charge)/i, 'Bank fee', 'essential:fees'],
  [/abm withdrawal|atm withdrawal|cash withdrawal/i, 'Cash withdrawal', 'cash:out'],
  [/abm deposit|atm deposit|cash deposit/i, 'Cash deposit', 'cash:in'],
  [/wire payment|incoming wire|credit memo/i, 'Wire received', 'people:wire'],
  [/draft purchase|bank draft/i, 'Bank draft', 'essential:rent', .5],
  [/^deposit$/i, 'Counter deposit', 'cash:in', .6],

  ...OWN,

  // ---- income and government ----------------------------------------------
  [/tax refund/i, 'CRA tax refund', 'income:taxrefund'],
  [/\bgst\b|hst credit/i, 'GST/HST credit', 'income:government'],
  [/carbon rebate/i, 'Carbon rebate', 'income:government'],
  [/canada essentials|groceries.*benefit/i, 'Canada Essentials Benefit', 'income:government'],
  [/provincial payment|trillium|ontario works|\bodsp\b/i, 'Provincial benefit', 'income:government'],
  [/\bccb\b|child benefit|canada rit|old age security|\bcpp\b|employment insurance/i, 'Government benefit', 'income:government'],
  [/pension/i, 'Pension payout', 'income:pension'],
  [/payroll|salary|wages|paycheque|direct deposit|ceridian/i, null, 'income:paycheck'],
  [/interest paid|dividend|distribution/i, 'Interest earned', 'income:interest'],

  // ---- money sent abroad --------------------------------------------------
  [/remitly|\brly\*/i, 'Remitly', 'remittance:sent'],
  [/transferwise|wise transfer|\bwise\.com/i, 'Wise', 'remittance:sent'],
  [/western union|moneygram|world ?remit|xoom|sendwave|instarem|ria money|remittance|remit to/i, null, 'remittance:sent'],
  [/international business/i, 'International transfer', 'remittance:sent', .6],

  // ---- savings and investing ----------------------------------------------
  [/wealthsimple/i, 'Wealthsimple', 'investment:account'],
  [/questrade|\bibkr\b|interactive brokers|td direct inv|rbc direct inv|itrade|investorline|vanguard/i, null, 'investment:account'],
  [/coinbase|binance|kraken|bitbuy|shakepay|\bnewton\b|ndax/i, null, 'investment:crypto'],
  [/transfer from inv|\brrsp\b|\btfsa\b|tax free savings|retirement savings/i, 'Investment account', 'investment:account'],
  [/^investment /i, null, 'investment:account'],

  // ---- insurance ----------------------------------------------------------
  [/ind all life|industrial alliance|\bia financial/i, 'Industrial Alliance', 'insurance:life'],
  [/ivari|canada life|sun life|manulife|equitable life|life insurance|term life|assurance/i, null, 'insurance:life'],
  [/blue cross|green shield|claimsecure/i, null, 'insurance:health'],
  [/(honda|toyota|hyundai|kia|nissan|ford|gm|bmw|mercedes.?benz|vw|volkswagen|mazda|tesla) (canada )?(fin|credit|leas)|\b(auto|car) (loan|lease|financ)/i, null, 'essential:car'],
  [/auto insurance|car insurance|\bintact\b|belairdirect|aviva|wawanesa/i, null, 'insurance:auto'],
  [/home insurance|tenant insurance|renters insurance/i, null, 'insurance:home'],
  [/^insurance /i, null, 'insurance:other'],

  // ---- giving -------------------------------------------------------------
  [/united way|\buw greater/i, 'United Way', 'giving:charity'],
  [/red cross|rotary|unicef|world vision|salvation army|charity|donation|foundation/i, null, 'giving:charity'],

  // ---- business -----------------------------------------------------------
  [/linkedin/i, 'LinkedIn', 'business:tools'],
  [/docusign/i, 'DocuSign', 'business:tools'],
  [/squarespace|sqsp/i, 'Squarespace', 'business:tools'],
  [/claude\.ai|anthropic/i, 'Claude', 'business:tools'],
  [/openai|chatgpt/i, 'ChatGPT', 'business:tools'],
  [/perplexit/i, 'Perplexity', 'business:tools'],
  [/notion|figma|adobe|canva|zoom\.us|calendly|mailchimp|hubspot|godaddy|namecheap|webflow/i, null, 'business:tools'],
  [/\bdhl\b/i, 'DHL', 'business:courier'],
  [/ups store/i, 'UPS Store', 'business:courier'],
  [/\bfedex\b|canada post|purolator/i, null, 'business:courier'],

  // ---- home ---------------------------------------------------------------
  [/\brent\b(?!.a.car)|mortgage|property management|condo fee|landlord/i, null, 'essential:rent'],
  [/hydro|enbridge|water bill|enercare|alectra/i, null, 'essential:utilities'],
  [/telus (stream|subscription)/i, 'TELUS Stream+', 'frivolous:apps'],
  [/^rogers\b/i, 'Rogers', 'essential:phone'],
  [/bell (mobility|canada)|telus|\bfido\b|koodo|virgin plus|freedom mobile|chatr|public mobile/i, null, 'essential:phone'],
  [/medical clini|dental|clinic|pharmacy|optical|optometr|physio|rexall/i, null, 'essential:healthcare'],

  // ---- getting around -----------------------------------------------------
  [/uber ?\*?eats|ubereats/i, 'Uber Eats', 'frivolous:dining'],
  [/\buber\b/i, 'Uber', 'frivolous:rideshare'],
  [/\blyft\b/i, 'Lyft', 'frivolous:rideshare'],
  [/\bprest(o)?\b|metrolinx/i, 'Presto', 'essential:transport'],
  [/mto tsd|service ?ontario/i, 'ServiceOntario', 'essential:transport'],
  [/\bttc\b|go transit|via rail|parking|parksmart|target park|\btaxi\b/i, null, 'essential:transport'],
  [/esso/i, 'Esso', 'essential:fuel'],
  [/petro-?canada/i, 'Petro-Canada', 'essential:fuel'],
  [/\bmobil\b/i, 'Mobil', 'essential:fuel'],
  [/ultramar|\bshell\b|centex|pioneer|husky/i, null, 'essential:fuel'],
  [/avis rent/i, 'Avis', 'frivolous:carrental'],
  [/enterprise (canada|rent)/i, 'Enterprise', 'frivolous:carrental'],
  [/communauto/i, 'Communauto', 'frivolous:carrental'],
  [/\bturo\b/i, 'Turo', 'frivolous:carrental'],
  [/zipcar|hertz|budget rent/i, null, 'frivolous:carrental'],
  [/air can\b|air canada/i, 'Air Canada', 'frivolous:travel'],
  [/united air/i, 'United Airlines', 'frivolous:travel'],
  [/westjet/i, 'WestJet', 'frivolous:travel'],
  [/flighthub/i, 'FlightHub', 'frivolous:travel'],
  [/flair|porter air|expedia|booking\.com|airbnb|marriott|hilton/i, null, 'frivolous:travel'],

  // ---- food at home (before restaurants: "INDIAN GROCERIES") -------------
  [/t&t super/i, 'T&T Supermarket', 'essential:groceries'],
  [/dollarama/i, 'Dollarama', 'essential:groceries'],
  [/costco/i, 'Costco', 'essential:groceries'],
  [/sobeys/i, 'Sobeys', 'essential:groceries'],
  [/freshco/i, 'FreshCo', 'essential:groceries'],
  [/food basics/i, 'Food Basics', 'essential:groceries'],
  [/loblaws|no frills|walmart|superstore|\biga\b|metro inc|farm boy|longo|grocer|supermarket|convenience|\bmacs\b/i, null, 'essential:groceries'],

  // ---- lifestyle ----------------------------------------------------------
  [/tim hortons/i, 'Tim Hortons', 'frivolous:coffee'],
  [/starbucks/i, 'Starbucks', 'frivolous:coffee'],
  [/second cup/i, 'Second Cup', 'frivolous:coffee'],
  [/balzac/i, "Balzac's Coffee", 'frivolous:coffee'],
  [/burger|pizza|burrito|grill|chicken|kebob|dhaba|buffet|thai|sushi|pattie/i, null, 'frivolous:dining'],
  [/eventbrite\/(.*)/i, 'Eventbrite', 'frivolous:entertainment'],
  [/coffee|caf[eé]\b|espresso|bak(ery|eshop)|bagel|pastry|gelat|dessert|booster juice|chai\b|ice cream/i, null, 'frivolous:coffee'],
  [/mcdonald/i, "McDonald's", 'frivolous:dining'],
  [/wendy/i, "Wendy's", 'frivolous:dining'],
  [/freshslice/i, 'Freshslice Pizza', 'frivolous:dining'],
  [/cookunity/i, 'CookUnity', 'frivolous:dining'],
  [/\btgtg\b/i, 'Too Good To Go', 'frivolous:dining'],
  [/^a&w/i, 'A&W', 'frivolous:dining'],
  [/tgi friday/i, 'TGI Fridays', 'frivolous:dining'],
  [/restaurant|doordash|skip ?the ?dishes|subway|chipotle|deluxe|hakka|paratha|biryani|breakfast|tapas/i, null, 'frivolous:dining'],
  [/lcbo|beer store|wine rack/i, 'LCBO', 'frivolous:alcohol'],
  [/cineplex|famous player/i, 'Cineplex', 'frivolous:entertainment'],
  [/public library/i, 'Public library', 'frivolous:entertainment'],
  [/cinema|ticketmaster|art gallery|distillery|theatr|comedy|museum|steam games/i, null, 'frivolous:entertainment'],
  [/apple\.com\/bill/i, 'Apple subscriptions', 'frivolous:apps'],
  [/kobo/i, 'Kobo', 'frivolous:apps'],
  [/netflix|spotify|disney|prime (video|membership)|apple tv|crave|youtube|patreon|substack|subscription|membership/i, null, 'frivolous:apps'],
  [/f45/i, 'F45 Training', 'frivolous:wellness'],
  [/fresha|saje|goodlife|\bgym\b|salon|barber|\bspa\b|yoga/i, null, 'frivolous:wellness'],
  [/flower|florist/i, null, 'frivolous:gifts'],
  [/apple store|apple\.com\/ca/i, 'Apple Store', 'frivolous:shopping'],
  [/amazon|amzn/i, 'Amazon', 'frivolous:shopping'],
  [/google ?\*google store/i, 'Google Store', 'frivolous:shopping'],
  [/shoppers ?drug|\bsdm\b|shop\.shoppers/i, 'Shoppers Drug Mart', 'frivolous:shopping'],
  [/marshalls|homesense|winners/i, 'Winners / HomeSense', 'frivolous:shopping'],
  [/^hm ca/i, 'H&M', 'frivolous:shopping'],
  [/nayax/i, 'Vending machine', 'frivolous:shopping'],
  [/new balance/i, 'New Balance', 'frivolous:shopping'],
  [/shein/i, 'Shein', 'frivolous:shopping'],
  [/aldo|indigo|urban planet|sport chek|\blids\b|kitchen stuff|staples|canadian tire|best buy|ikea|ebay|etsy|zara|uniqlo|nike|aliexpress|jewell/i, null, 'frivolous:shopping'],
];

/** Noise banks and payment processors bolt onto the front of a name. */
const LEAD = /^(point of sale purchase|visa debit( retail)? purchase|retail purchase|pre-?authorized (payment|debit)|recurring payment|mb-(bill payment|transfer to)|(bill|misc\.?|electronic|automatic|direct debit|debit memo|credit memo|comm\.) ?(payment|payroll|funds transfer)?|payroll dep\.?|returned nsf cheque|insurance|investment|hydro bill)\s+/i;
const PROCESSOR = /^(opos|fpos|sq ?\*|tst[-*] ?|spo\*|sp |ic\* ?|bam\*|hcm\*|paypal ?\*|google ?\*|ritual-)\s*/i;
const CITY = new RegExp(`\\s+(${[...'toronto|north york|mississauga|brampton|scarborough|etobicoke|vaughan|markham|richmond hill|thornhill|concord|woodbridge|aurora|newmarket|cambridge|niagara falls|st catharines|ottawa|gatineau|hamilton|london|windsor|kingston|sudbury|kitchener|waterloo|guelph|barrie|oshawa|pickering|ajax|whitby|milton|oakville|burlington|calgary|edmonton|red deer|vancouver|burnaby|surrey|richmond|victoria|kelowna|winnipeg|regina|saskatoon|montreal|laval|quebec|halifax|saint john|moncton|fredericton|charlottetown|st johns'.split('|'), ...OWN_CITIES].join('|')})\\s*$`, 'i');
const REGION = /\s*(ON|BC|AB|QC|NS|NB|MB|SK|PE|NL|CA|NY|WA|WY|CO|IN|IND|PRA|IRL|ONCA|BCCA)$/;
const SMALL = new Set(['of', 'and', 'the', 'to', 'n', 'for', 'de', 'la', 'le']);

/** Best effort at a readable name when no rule supplies one. */
export function tidyName(raw) {
  let s = String(raw || '').replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 2; i++) s = s.replace(LEAD, '').replace(PROCESSOR, '').trim();
  s = s.replace(REGION, '').trim();
  // Some statements run the name straight into the city: "BAKERY & ESPToronto".
  s = s.replace(/([A-Za-z.])(Toronto|Brampton|Mississauga|Scarborough|Calgary|Vancouver|Montreal|Ottawa)$/, '$1 $2');
  s = s.replace(CITY, '').trim();
  s = s
    .replace(/\/[A-Z0-9]{6,}.*$/i, '')            // PRESTO FARE/ABCD123456
    .replace(/\*[A-Z0-9]{4,}\b.*$/i, '')          // AMZN Mktp CA*AB1234
    .replace(/(help|www)\.[a-z.]+\/?\S*/gi, '')
    .replace(/[#@]\s?\d+\S*/g, '').replace(/\b[a-z]?\d{2,}[-\d]*\b/gi, '')
    .replace(/\s-\s[A-Za-z]{1,3}$/, '').replace(/\(.*$/, '').replace(/\s+-\s*$/, '').replace(/[\s\-*.,/&]+$/, '')
    .replace(/\b(inc|ltd|llc|limited|corp|pds|dep)\.?$/i, '')
    .replace(/\s+/g, ' ').trim();
  if (!s) return String(raw || 'Transaction').trim() || 'Transaction';
  // Shouting becomes title case; anything with real mixed case is left alone.
  if (s === s.toUpperCase() || s === s.toLowerCase()) {
    s = s.toLowerCase().split(' ').map((w, i) =>
      (i && SMALL.has(w)) ? w : w.replace(/^[^a-z]*[a-z]/, (m) => m.toUpperCase())).join(' ');
  }
  return s;
}

const cache = new Map();

/**
 * @param {{description:string, amount:number}} txn
 * @returns {{name:string, category:string, confidence:number}}
 */
export function describe(txn) {
  const raw = String(txn.description || '');
  const inflow = Number(txn.amount) > 0;
  const key = `${inflow ? '+' : '-'}${Number(txn.amount) === 0 ? '0' : ''}${raw}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const out = classify(raw, inflow, txn.kind);
  cache.set(key, out);
  return out;
}

function classify(raw, inflow) {
  for (const [re, name, cat, conf] of RULES) {
    if (!re.test(raw) || cat === 'KEEP') continue;
    if (cat === 'REVERSAL') {
      // A bounced payment coming back belongs with the payment it undoes.
      const inner = classify(raw.replace(/returned nsf cheque\s*/i, ''), inflow);
      return { ...inner, name: `${inner.name} (returned)` };
    }
    return { name: name || tidyName(raw), category: cat, confidence: conf ?? .95 };
  }
  return {
    name: tidyName(raw),
    category: inflow ? 'income:other' : 'frivolous:other',
    confidence: .35,
  };
}
