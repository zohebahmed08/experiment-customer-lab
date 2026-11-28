// RFM segmentation engine: cleaning, metrics, tie-safe quintile scores, segment mapping.
const DAY = 86400000;

const ALIASES = {
  customer: ['customer_id', 'customerid', 'customer id', 'customer', 'client_id', 'user_id'],
  date: ['date', 'invoicedate', 'invoice_date', 'order_date', 'orderdate', 'transaction_date', 'purchase_date'],
  amount: ['amount', 'revenue', 'sales', 'total', 'order_value', 'value', 'monetary'],
  quantity: ['quantity', 'qty'],
  price: ['unitprice', 'unit_price', 'price'],
  invoice: ['invoice', 'invoiceno', 'invoice_no', 'order_id', 'orderid', 'transaction_id'],
};

/** Map raw CSV headers to the fields we need. Returns {mapping, errors}. */
export function detectColumns(headers) {
  const norm = headers.map((h) => String(h).trim().toLowerCase());
  const find = (key) => { const i = norm.findIndex((h) => ALIASES[key].includes(h)); return i >= 0 ? headers[i] : null; };
  const mapping = {
    customer: find('customer'), date: find('date'), amount: find('amount'),
    quantity: find('quantity'), price: find('price'), invoice: find('invoice'),
  };
  const errors = [];
  if (!mapping.customer) errors.push('No customer ID column found (expected e.g. "customer_id" or "CustomerID").');
  if (!mapping.date) errors.push('No date column found (expected e.g. "date" or "InvoiceDate").');
  if (!mapping.amount && !(mapping.quantity && mapping.price)) errors.push('No amount column found (expected "amount", or "Quantity" + "UnitPrice"/"Price").');
  return { mapping, errors };
}

/**
 * Parse a date string to a UTC day timestamp. Supports ISO (2024-03-05, with optional
 * time) and slash dates (3/5/2024 8:26). `slashOrder` is 'mdy' or 'dmy'.
 */
export function parseDate(s, slashOrder = 'mdy') {
  if (s == null) return null;
  const str = String(s).trim();
  if (!str) return null;
  let m = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return utc(+m[1], +m[2], +m[3]);
  m = str.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/);
  if (m) {
    let [a, b, y] = [+m[1], +m[2], +m[3]];
    if (y < 100) y += 2000;
    const [mo, d] = slashOrder === 'dmy' ? [b, a] : [a, b];
    return utc(y, mo, d);
  }
  return null;
}
function utc(y, mo, d) {
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const t = Date.UTC(y, mo - 1, d);
  const dt = new Date(t);
  return dt.getUTCDate() === d ? t : null; // rejects 31 Feb etc.
}
/** Infer m/d/y vs d/m/y from the data: any first component > 12 means d/m/y. */
export function inferSlashOrder(values) {
  let firstBig = false, secondBig = false;
  for (const v of values) {
    const m = String(v ?? '').trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-]\d{2,4}/);
    if (!m) continue;
    if (+m[1] > 12) firstBig = true;
    if (+m[2] > 12) secondBig = true;
  }
  if (firstBig && !secondBig) return 'dmy';
  return 'mdy';
}

/**
 * Clean raw rows into transactions and report every row that was dropped and why.
 * Options: removeDuplicates (exact duplicate rows), excludeNonPositive (returns / cancellations).
 */
export function cleanTransactions(rows, mapping, { removeDuplicates = true, excludeNonPositive = true } = {}) {
  const report = { totalRows: rows.length, missingCustomer: 0, badDate: 0, badAmount: 0, nonPositive: 0, duplicates: 0, kept: 0 };
  const order = inferSlashOrder(rows.slice(0, 5000).map((r) => r[mapping.date]));
  report.dateFormat = order;
  const seen = new Set();
  const tx = [];
  for (const r of rows) {
    const cust = r[mapping.customer];
    if (cust == null || String(cust).trim() === '') { report.missingCustomer++; continue; }
    const date = parseDate(r[mapping.date], order);
    if (date == null) { report.badDate++; continue; }
    let amount;
    if (mapping.amount) amount = toNum(r[mapping.amount]);
    else amount = toNum(r[mapping.quantity]) * toNum(r[mapping.price]);
    if (!Number.isFinite(amount)) { report.badAmount++; continue; }
    if (excludeNonPositive && amount <= 0) { report.nonPositive++; continue; }
    const invoice = mapping.invoice ? String(r[mapping.invoice] ?? '').trim() : null;
    if (removeDuplicates) {
      const key = JSON.stringify([String(cust).trim(), String(r[mapping.date]).trim(), amount, invoice, mapping.quantity ? r[mapping.quantity] : null]);
      if (seen.has(key)) { report.duplicates++; continue; }
      seen.add(key);
    }
    tx.push({ customer: String(cust).trim().replace(/\.0$/, ''), date, amount, invoice });
  }
  report.kept = tx.length;
  return { tx, report };
}
function toNum(v) {
  if (typeof v === 'number') return v;
  if (v == null) return NaN;
  const s = String(v).replace(/[$,£€₹\s]/g, '');
  return s === '' ? NaN : Number(s);
}

/**
 * Aggregate to one row per customer. Frequency = distinct invoices if an invoice column
 * exists, otherwise number of transaction rows. Transactions after the snapshot are excluded.
 */
export function computeRFM(tx, snapshot) {
  const maxDate = tx.reduce((m, t) => Math.max(m, t.date), -Infinity);
  const snap = snapshot ?? maxDate + DAY;
  const byCust = new Map();
  let afterSnapshot = 0;
  for (const t of tx) {
    if (t.date >= snap) { afterSnapshot++; continue; }
    let c = byCust.get(t.customer);
    if (!c) { c = { customer: t.customer, last: -Infinity, first: Infinity, n: 0, invoices: new Set(), monetary: 0 }; byCust.set(t.customer, c); }
    c.last = Math.max(c.last, t.date);
    c.first = Math.min(c.first, t.date);
    c.n++;
    if (t.invoice) c.invoices.add(t.invoice);
    c.monetary += t.amount;
  }
  const customers = [...byCust.values()].map((c) => ({
    customer: c.customer,
    recency: Math.round((snap - c.last) / DAY),
    frequency: c.invoices.size > 0 ? c.invoices.size : c.n,
    monetary: Math.round(c.monetary * 100) / 100,
    firstPurchase: c.first,
    lastPurchase: c.last,
  }));
  return { customers, snapshot: snap, afterSnapshot, maxDate };
}

/**
 * Tie-safe quintile score in 1..5. score = floor(5 · (#values strictly below x) / N) + 1.
 * Identical values always get the same score (min-rank percentile, like
 * pandas rank(method='min', pct=True)); with no ties the buckets are equal-sized
 * quintiles. With heavy ties (e.g. 60% one-time buyers) some scores are skipped —
 * that is the honest outcome, not a bug.
 * If higherIsBetter = false (recency), ranks by "#values strictly above x".
 */
export function quintileScores(values, higherIsBetter = true) {
  const N = values.length;
  const sorted = Float64Array.from(values).sort();
  const lowerBound = (x) => { let lo = 0, hi = N; while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m] < x) lo = m + 1; else hi = m; } return lo; };
  const upperBound = (x) => { let lo = 0, hi = N; while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m] <= x) lo = m + 1; else hi = m; } return lo; };
  return values.map((x) => {
    const k = higherIsBetter ? lowerBound(x) : N - upperBound(x);
    return Math.min(5, Math.floor((5 * k) / N) + 1);
  });
}

/** Segment grid on Recency score × Frequency score (or F/M average). Order matters: first match wins. */
export const SEGMENT_RULES = [
  { name: 'Champions', r: [5, 5], f: [4, 5] },
  { name: 'Loyal Customers', r: [3, 4], f: [4, 5] },
  { name: 'Potential Loyalists', r: [4, 5], f: [2, 3] },
  { name: 'New Customers', r: [5, 5], f: [1, 1] },
  { name: 'Promising', r: [4, 4], f: [1, 1] },
  { name: 'Need Attention', r: [3, 3], f: [3, 3] },
  { name: 'About to Sleep', r: [3, 3], f: [1, 2] },
  { name: "Can't Lose Them", r: [1, 2], f: [5, 5] },
  { name: 'At Risk', r: [1, 2], f: [3, 4] },
  { name: 'Hibernating', r: [1, 2], f: [1, 2] },
];
export const SEGMENT_ORDER = SEGMENT_RULES.map((s) => s.name);

export function segmentFor(r, f) {
  for (const s of SEGMENT_RULES) if (r >= s.r[0] && r <= s.r[1] && f >= s.f[0] && f <= s.f[1]) return s.name;
  return 'Unclassified';
}

/** Full pipeline on cleaned transactions. fAxis: 'F' (frequency score) or 'FM' (rounded mean of F and M). */
export function scoreAndSegment(customers, { fAxis = 'F' } = {}) {
  const R = quintileScores(customers.map((c) => c.recency), false);
  const F = quintileScores(customers.map((c) => c.frequency), true);
  const M = quintileScores(customers.map((c) => c.monetary), true);
  return customers.map((c, i) => {
    const fScore = fAxis === 'FM' ? Math.round((F[i] + M[i]) / 2) : F[i];
    return { ...c, R: R[i], F: F[i], M: M[i], rfm: `${R[i]}${F[i]}${M[i]}`, segment: segmentFor(R[i], fScore) };
  });
}

export function segmentSummary(scored) {
  const total = scored.length;
  const revenue = scored.reduce((s, c) => s + c.monetary, 0);
  const map = new Map(SEGMENT_ORDER.map((n) => [n, { segment: n, customers: 0, revenue: 0, recency: 0, frequency: 0 }]));
  for (const c of scored) {
    const s = map.get(c.segment) ?? map.set(c.segment, { segment: c.segment, customers: 0, revenue: 0, recency: 0, frequency: 0 }).get(c.segment);
    s.customers++; s.revenue += c.monetary; s.recency += c.recency; s.frequency += c.frequency;
  }
  return [...map.values()].map((s) => ({
    ...s,
    customerShare: total ? s.customers / total : 0,
    revenueShare: revenue ? s.revenue / revenue : 0,
    avgRecency: s.customers ? s.recency / s.customers : null,
    avgFrequency: s.customers ? s.frequency / s.customers : null,
    avgMonetary: s.customers ? s.revenue / s.customers : null,
  }));
}

/** 5×5 grid of counts and average monetary by R score (rows, 5 at top) × F score (cols). */
export function rfHeatmap(scored) {
  const grid = Array.from({ length: 5 }, () => Array.from({ length: 5 }, () => ({ n: 0, m: 0 })));
  for (const c of scored) { const cell = grid[c.R - 1][c.F - 1]; cell.n++; cell.m += c.monetary; }
  return grid.map((row) => row.map((c) => ({ n: c.n, avgMonetary: c.n ? c.m / c.n : 0 })));
}

export function scoreDistribution(scored, key) {
  const d = [0, 0, 0, 0, 0];
  for (const c of scored) d[c[key] - 1]++;
  return d;
}

export function toCSV(scored) {
  const head = ['customer_id', 'recency_days', 'frequency', 'monetary', 'R', 'F', 'M', 'RFM', 'segment', 'first_purchase', 'last_purchase'];
  const iso = (t) => new Date(t).toISOString().slice(0, 10);
  const esc = (v) => { const s = String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const lines = [head.join(',')];
  for (const c of scored) lines.push([c.customer, c.recency, c.frequency, c.monetary.toFixed(2), c.R, c.F, c.M, c.rfm, c.segment, iso(c.firstPurchase), iso(c.lastPurchase)].map(esc).join(','));
  return lines.join('\n');
}
