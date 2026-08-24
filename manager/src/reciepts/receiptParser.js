/**
 * Receipt text parsing.
 *
 * Mirrors backend/receipt_ocr.py from the production app. Production OCRs on
 * the server; the demo has no backend, so it runs tesseract.js in the browser
 * and parses the text here with the same rules.
 *
 * Fields are read off the labels the receipt prints ("TOTAL", "SUBTOTAL",
 * "TAX") rather than by picking the biggest number on the page — receipts are
 * full of numbers that look like money but are not (phone numbers, card
 * digits, item counts, unit prices), so "largest wins" guesses wrong on most
 * real receipts. Anything we had to guess at comes back flagged so the UI can
 * highlight only the values that need a human to check them.
 */

export const CATEGORIES = [
  'Fuel',
  'Meals',
  'Supplies',
  'Materials and Supplies',
  'Equipment and Tools',
  'Insurance',
  'Licenses',
  'Dump Waste',
  'Other',
];

// Known merchants are the most reliable signal available: a match fixes the
// vendor name and the category at once, with no guessing.
const MERCHANTS = [
  ['Home Depot', ['home depot', 'homedepot'], 'Materials and Supplies'],
  ["Lowe's", ["lowe's", 'lowes'], 'Materials and Supplies'],
  ['Menards', ['menards'], 'Materials and Supplies'],
  ['Ace Hardware', ['ace hardware'], 'Materials and Supplies'],
  ['True Value', ['true value'], 'Materials and Supplies'],
  ['Sherwin-Williams', ['sherwin', 'sherwin-williams'], 'Materials and Supplies'],
  ['Ferguson', ['ferguson'], 'Materials and Supplies'],
  ['84 Lumber', ['84 lumber'], 'Materials and Supplies'],
  ['Harbor Freight', ['harbor freight'], 'Equipment and Tools'],
  ['Northern Tool', ['northern tool'], 'Equipment and Tools'],
  ['Grainger', ['grainger'], 'Equipment and Tools'],
  ['Fastenal', ['fastenal'], 'Equipment and Tools'],
  ['United Rentals', ['united rentals'], 'Equipment and Tools'],
  ['Sunbelt Rentals', ['sunbelt'], 'Equipment and Tools'],
  ['Tractor Supply', ['tractor supply'], 'Equipment and Tools'],
  ["O'Reilly Auto Parts", ["o'reilly", 'oreilly', 'o reilly'], 'Equipment and Tools'],
  ['AutoZone', ['autozone', 'auto zone'], 'Equipment and Tools'],
  ['NAPA Auto Parts', ['napa auto', 'napa parts', 'genuine parts'], 'Equipment and Tools'],
  ['Shell', ['shell oil', 'shell'], 'Fuel'],
  ['Chevron', ['chevron'], 'Fuel'],
  ['Exxon', ['exxon', 'exxonmobil'], 'Fuel'],
  ['Mobil', ['mobil'], 'Fuel'],
  ['Union 76', ['union 76', 'u76', '76 gas'], 'Fuel'],
  ['Arco', ['arco'], 'Fuel'],
  ['BP', ['bp gas', 'british petroleum'], 'Fuel'],
  ['Valero', ['valero'], 'Fuel'],
  ['Sinclair', ['sinclair'], 'Fuel'],
  ['Circle K', ['circle k'], 'Fuel'],
  ['Pilot Travel Center', ['pilot travel', 'flying j'], 'Fuel'],
  ['Loves Travel Stop', ["love's travel", 'loves travel'], 'Fuel'],
  ['Costco', ['costco'], 'Supplies'],
  ['Walmart', ['walmart', 'wal-mart'], 'Supplies'],
  ["Sam's Club", ["sam's club", 'sams club'], 'Supplies'],
  ['Target', ['target store', 'target.com'], 'Supplies'],
  ['Office Depot', ['office depot', 'officemax'], 'Supplies'],
  ['Staples', ['staples'], 'Supplies'],
  ['Amazon', ['amazon.com', 'amzn'], 'Supplies'],
  ['Waste Management', ['waste management', 'wm.com'], 'Dump Waste'],
  ['Republic Services', ['republic services'], 'Dump Waste'],
  ['Transfer Station', ['transfer station', 'landfill', 'recycling center'], 'Dump Waste'],
];

// Fallback scoring when no known merchant matched. Terms are matched on word
// boundaries so a price like "76.40" cannot be read as a gas station.
const CATEGORY_KEYWORDS = {
  Fuel: ['fuel', 'gasoline', 'unleaded', 'diesel', 'pump', 'gallons', 'gal', 'regular unlead'],
  Meals: ['restaurant', 'cafe', 'coffee', 'burger', 'grill', 'pizza', 'deli', 'diner', 'bakery', 'tip', 'server', 'gratuity', 'dine in', 'takeout'],
  Supplies: ['office', 'printer', 'paper', 'supply', 'supplies', 'stationery', 'ink', 'toner'],
  'Materials and Supplies': ['lumber', 'hardware', 'material', 'materials', 'concrete', 'drywall', 'paint', 'plywood', 'insulation', 'roofing', 'pipe', 'fittings'],
  'Equipment and Tools': ['tool', 'tools', 'equipment', 'rental', 'rentals', 'repair', 'blade', 'drill', 'saw', 'compressor', 'parts'],
  Insurance: ['insurance', 'premium', 'policy', 'coverage', 'underwriter'],
  Licenses: ['license', 'licenses', 'licence', 'permit', 'registration', 'renewal fee', 'dmv'],
  'Dump Waste': ['dump', 'waste', 'landfill', 'disposal', 'dumpster', 'debris', 'tonnage', 'tipping fee'],
};

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordPattern = (term, flags = '') =>
  new RegExp(`\\b${escapeRegExp(term).replace(/ /g, '\\s+')}\\b`, flags);

const MERCHANT_PATTERNS = MERCHANTS.map(([name, terms, category]) => [
  name,
  terms.map((term) => wordPattern(term)),
  category,
]);

const CATEGORY_PATTERNS = Object.entries(CATEGORY_KEYWORDS).map(([category, terms]) => [
  category,
  terms.map((term) => wordPattern(term)),
]);

// Written without a lookbehind so older Safari can still run it.
const MONEY_SOURCE = '(^|[^\\d.,])\\$?\\s*(\\d{1,3}(?:,\\d{3})+|\\d{1,6})[.,](\\d{2})(?!\\d)';
const moneyRegex = () => new RegExp(MONEY_SOURCE, 'g');

const TOTAL_STRONG_RE = /\b(grand\s*total|total\s*due|amount\s*due|balance\s*due|total\s*sale|order\s*total|total\s*charged?)\b/;
const TOTAL_WEAK_RE = /\btotal\b/;
const SUBTOTAL_RE = /\b(sub\s*-?\s*total|subtotal|merchandise|net\s*sale)\b/;
const TAX_RE = /\b(sales\s*tax|tax|hst|gst|vat|pst)\b/;
// Lines that mention a total but are not the amount owed.
const TOTAL_DISQUALIFIERS = /\b(sub\s*-?\s*total|subtotal|total\s*tax|tax\s*total|total\s*items?|total\s*qty|items?\s*sold|change|tender(ed)?|cash\s*back|savings|you\s*saved|discount|previous|balance\s*forward|points|rewards)\b/;
const TAX_DISQUALIFIERS = /\b(tax\s*exempt|non\s*-?\s*tax|taxable|tax\s*id|tax\s*rate)\b/;

// The captured value must contain a digit: without that, "DISPOSAL RECEIPT"
// followed by "TICKET # 88214" captures the word TICKET off the line above.
const RECEIPT_NUM_RE = /\b(?:receipt|invoice|trans(?:action)?|order|ticket|ref(?:erence)?)\s*(?:#|no\.?|number|num)?\s*[:#]?\s*((?=[A-Za-z0-9-]*\d)[A-Za-z0-9][A-Za-z0-9-]{3,20})\b/gi;

const CARD_BRANDS = [
  ['Visa', /\bvisa\b/i],
  ['Mastercard', /\b(master\s*card|mastercard|mc)\b/i],
  ['American Express', /\b(american\s*express|amex)\b/i],
  ['Discover', /\bdiscover\b/i],
  ['Debit Card', /\bdebit\b/i],
  ['Credit Card', /\bcredit\b/i],
  ['Check', /\b(check|cheque)\b/i],
  ['Cash', /\bcash\b/i],
];
const CARD_LAST4_RE = /(?:[x*#]{2,}|ending(?:\s*in)?)\s*(\d{4})\b/i;

const MONTHS = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};
const NUMERIC_DATE_RE = /\b(\d{1,4})[/\-.](\d{1,2})[/\-.](\d{2,4})\b/g;
const TEXT_DATE_RE = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{2,4})\b/gi;
const TEXT_DATE_REVERSED_RE = /\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?,?\s+(\d{2,4})\b/gi;
const DATE_LABEL_RE = /\b(date|sold|purchased|transaction|trans|issued)\b/;

const NOISE_LINE_RE = /\b(thank\s*you|welcome|customer\s*copy|merchant\s*copy|survey|www\.|http|\.com|store\s*#|reg\s*#|cashier|operator|tel|phone|fax|return\s*policy|visit\s*us|follow\s*us|sign\s*here|approved|auth\s*code)\b/i;

const cleanLine = (line) => line.replace(/\s+/g, ' ').trim();

const toLines = (text) =>
  String(text || '')
    .replace(/\r/g, '')
    .split('\n')
    .map(cleanLine)
    .filter(Boolean);

function moneyValues(line) {
  const values = [];
  for (const match of line.matchAll(moneyRegex())) {
    const value = Number(`${match[2].replace(/,/g, '')}.${match[3]}`);
    if (Number.isFinite(value)) values.push(Math.round(value * 100) / 100);
  }
  return values;
}

/** The amount a label refers to: the last money value on the line. */
function labelledAmount(line) {
  const values = moneyValues(line);
  return values.length ? values[values.length - 1] : null;
}

function findTotals(lines) {
  const strong = [];
  const weak = [];
  const subtotals = [];
  const taxes = [];

  lines.forEach((line) => {
    const lowered = line.toLowerCase();
    const amount = labelledAmount(line);
    if (amount === null) return;

    if (SUBTOTAL_RE.test(lowered)) {
      subtotals.push(amount);
      return;
    }

    if (TAX_RE.test(lowered) && !TAX_DISQUALIFIERS.test(lowered)) {
      // "TOTAL 45.67  TAX 3.21" would double count; only take the line when
      // tax is the thing being labelled.
      if (!TOTAL_STRONG_RE.test(lowered)) {
        taxes.push(amount);
        return;
      }
    }

    if (TOTAL_DISQUALIFIERS.test(lowered)) return;

    if (TOTAL_STRONG_RE.test(lowered)) {
      strong.push(amount);
    } else if (TOTAL_WEAK_RE.test(lowered)) {
      weak.push(amount);
    }
  });

  let subtotal = subtotals.length ? Math.max(...subtotals) : null;
  const tax = taxes.length ? Math.max(...taxes) : null;

  let total = null;
  let confidence = 'low';
  // Receipts repeat the total (itemised, then again in the card section); the
  // last one printed is the one that was actually charged.
  if (strong.length) {
    total = strong[strong.length - 1];
    confidence = 'high';
  } else if (weak.length) {
    total = weak[weak.length - 1];
    confidence = 'medium';
  } else if (subtotal !== null && tax !== null) {
    total = Math.round((subtotal + tax) * 100) / 100;
    confidence = 'medium';
  }

  if (total === null) {
    // Last resort, and the reason we flag it: the biggest number in the bottom
    // half of the receipt is a guess, not a reading.
    const tail = lines.slice(Math.floor(lines.length / 2));
    const candidates = (tail.length ? tail : lines).flatMap(moneyValues);
    if (candidates.length) {
      total = Math.max(...candidates);
      confidence = 'low';
    }
  }

  // Cross-check: a total that matches subtotal + tax is almost certainly right.
  if (total !== null && subtotal !== null && tax !== null) {
    if (Math.abs(Math.round((subtotal + tax) * 100) / 100 - total) <= 0.02) {
      confidence = 'high';
    } else if (total < subtotal) {
      const swap = total;
      total = subtotal;
      subtotal = swap;
      confidence = 'low';
    }
  }

  return { total, subtotal, tax, confidence };
}

function plausibleDate(year, month, day) {
  const fullYear = year < 100 ? year + 2000 : year;
  if (!month || month < 1 || month > 12 || !day || day < 1 || day > 31) return null;

  const value = new Date(Date.UTC(fullYear, month - 1, day));
  if (
    value.getUTCFullYear() !== fullYear ||
    value.getUTCMonth() !== month - 1 ||
    value.getUTCDate() !== day
  ) {
    return null;
  }

  const now = new Date();
  const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const day_ms = 86400000;
  if (fullYear < 2000) return null;
  if (value.getTime() > todayUtc + 2 * day_ms) return null;
  if (value.getTime() < todayUtc - 3650 * day_ms) return null;
  return value.toISOString().slice(0, 10);
}

function findDate(lines) {
  const labelled = [];
  const unlabelled = [];

  lines.forEach((line) => {
    const isLabelled = DATE_LABEL_RE.test(line.toLowerCase());
    const push = (value) => {
      if (value) (isLabelled ? labelled : unlabelled).push(value);
    };

    for (const match of line.matchAll(NUMERIC_DATE_RE)) {
      const [, first, second, third] = match.map((part) => part);
      const a = Number(first);
      const b = Number(second);
      const c = Number(third);
      let parsed = null;
      if (first.length === 4) {
        parsed = plausibleDate(a, b, c); // YYYY-MM-DD
      } else {
        parsed = plausibleDate(c, a, b); // US M/D/Y
        if (!parsed && a > 12) parsed = plausibleDate(c, b, a); // D/M/Y
      }
      push(parsed);
    }

    for (const match of line.matchAll(TEXT_DATE_RE)) {
      const month = MONTHS[match[1].toLowerCase().slice(0, 3)];
      push(plausibleDate(Number(match[3]), month, Number(match[2])));
    }

    for (const match of line.matchAll(TEXT_DATE_REVERSED_RE)) {
      const month = MONTHS[match[2].toLowerCase().slice(0, 3)];
      push(plausibleDate(Number(match[3]), month, Number(match[1])));
    }
  });

  if (labelled.length) return { date: labelled[0], confidence: 'high' };
  if (unlabelled.length) return { date: unlabelled[0], confidence: 'medium' };
  return { date: '', confidence: 'low' };
}

function findMerchant(textLower) {
  for (const [name, patterns, category] of MERCHANT_PATTERNS) {
    if (patterns.some((pattern) => pattern.test(textLower))) {
      return { name, category };
    }
  }
  return { name: '', category: '' };
}

function findVendor(lines, textLower) {
  const merchant = findMerchant(textLower);
  if (merchant.name) return { vendor: merchant.name, confidence: 'high' };

  for (const line of lines.slice(0, 6)) {
    if (NOISE_LINE_RE.test(line)) continue;
    const letters = (line.match(/[A-Za-z]/g) || []).length;
    if (letters < 3) continue;
    if (letters / Math.max(line.length, 1) < 0.5) continue;
    if (/\d{3}[-.\s]?\d{3,4}/.test(line)) continue; // phone number / address line
    const cleaned = line.replace(/[^A-Za-z0-9&.'\- ]/g, '').trim();
    if (cleaned) return { vendor: cleaned.slice(0, 120), confidence: 'medium' };
  }

  return { vendor: '', confidence: 'low' };
}

function findCategory(textLower) {
  const merchant = findMerchant(textLower);
  if (merchant.category) return { category: merchant.category, confidence: 'high' };

  // Score every category instead of taking the first keyword that hits, so a
  // single stray word cannot outrank a receipt full of matching terms.
  const scores = CATEGORY_PATTERNS.map(([category, patterns]) => [
    category,
    patterns.filter((pattern) => pattern.test(textLower)).length,
  ]).filter(([, score]) => score > 0);

  if (!scores.length) return { category: '', confidence: 'low' };

  scores.sort((a, b) => b[1] - a[1]);
  const [category, score] = scores[0];
  const confident = score >= 2 && (scores.length < 2 || score > scores[1][1]);
  return { category, confidence: confident ? 'medium' : 'low' };
}

function findReceiptNumber(text) {
  for (const match of String(text || '').matchAll(RECEIPT_NUM_RE)) {
    return match[1].slice(0, 40);
  }
  return '';
}

function findPaymentMethod(textLower) {
  for (const [label, pattern] of CARD_BRANDS) {
    if (pattern.test(textLower)) {
      const last4 = textLower.match(CARD_LAST4_RE);
      return last4 ? `${label} ****${last4[1]}` : label;
    }
  }
  return '';
}

/** Lines that look like purchased items: text on the left, price on the right. */
function itemLines(lines) {
  const items = [];
  lines.forEach((line) => {
    const lowered = line.toLowerCase();
    if (TOTAL_WEAK_RE.test(lowered) || SUBTOTAL_RE.test(lowered) || TAX_RE.test(lowered)) return;
    if (TOTAL_DISQUALIFIERS.test(lowered)) return;
    if (NOISE_LINE_RE.test(line)) return;
    if (!moneyValues(line).length) return;

    const label = line
      .replace(moneyRegex(), '$1')
      .replace(/^\d{6,}\s*/, '') // strip leading SKU
      .replace(/[\s.\-*x]+$/, '')
      .trim();
    if ((label.match(/[A-Za-z]/g) || []).length >= 3) {
      items.push(label.replace(/\s+/g, ' ').slice(0, 60));
    }
  });
  return items;
}

/** A description worth saving, instead of the first five lines glued together. */
function buildDescription(vendor, items, category) {
  if (items.length) {
    let summary = items.slice(0, 3).join(', ');
    if (items.length > 3) summary += `, +${items.length - 3} more`;
    return (vendor ? `${vendor}: ${summary}` : summary).slice(0, 255);
  }
  if (vendor && category) return `${vendor} - ${category}`.slice(0, 255);
  return (vendor || category || '').slice(0, 255);
}

export function parseReceiptText(text) {
  const lines = toLines(text);
  const textLower = lines.join('\n').toLowerCase();

  const { total, subtotal, tax, confidence: amountConfidence } = findTotals(lines);
  const { date, confidence: dateConfidence } = findDate(lines);
  const { vendor, confidence: vendorConfidence } = findVendor(lines, textLower);
  const { category, confidence: categoryConfidence } = findCategory(textLower);
  const items = itemLines(lines);

  return {
    expense_date: date,
    category: CATEGORIES.includes(category) ? category : '',
    amount: total !== null ? total.toFixed(2) : '',
    subtotal: subtotal !== null ? subtotal.toFixed(2) : '',
    tax_amount: tax !== null ? tax.toFixed(2) : '',
    vendor_name: vendor,
    description: buildDescription(vendor, items, category),
    receipt_number: findReceiptNumber(text),
    payment_method: findPaymentMethod(textLower),
    confidence: {
      amount: amountConfidence,
      expense_date: dateConfidence,
      vendor_name: vendorConfidence,
      category: categoryConfidence,
    },
  };
}

export default parseReceiptText;
