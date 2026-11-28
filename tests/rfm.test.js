import { describe, it, expect } from 'vitest';
import {
  quintileScores, segmentFor, SEGMENT_RULES, detectColumns, cleanTransactions, computeRFM,
  scoreAndSegment, parseDate, inferSlashOrder, segmentSummary, toCSV,
} from '../src/rfm/rfm.js';
import { syntheticTransactions } from '../src/data/synthetic.js';

describe('Tie-safe quintile scoring', () => {
  it('no ties: 10 distinct values -> two per quintile', () => {
    expect(quintileScores([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])).toEqual([1, 1, 2, 2, 3, 3, 4, 4, 5, 5]);
  });
  it('order of input does not matter', () => {
    expect(quintileScores([10, 1, 5, 3])).toEqual([4, 1, 3, 2]);
  });
  it('matches pandas rank(method="min", pct=True) bucketing', () => {
    // pandas: s.rank(method='min') - 1 = count strictly below -> [0,0,0,0,0,0,6,6,8,9]
    // score = floor(5*k/10)+1 -> [1,1,1,1,1,1,4,4,5,5]
    expect(quintileScores([1, 1, 1, 1, 1, 1, 2, 2, 3, 7])).toEqual([1, 1, 1, 1, 1, 1, 4, 4, 5, 5]);
  });
  it('identical values ALWAYS share a score (heavy ties)', () => {
    const vals = Array.from({ length: 1000 }, (_, i) => (i < 600 ? 1 : i < 800 ? 2 : i % 7 + 3));
    const s = quintileScores(vals);
    const byVal = new Map();
    vals.forEach((v, i) => { if (!byVal.has(v)) byVal.set(v, new Set()); byVal.get(v).add(s[i]); });
    for (const set of byVal.values()) expect(set.size).toBe(1);
  });
  it('recency: lower days = higher score, ties shared', () => {
    expect(quintileScores([1, 1, 50, 100, 365], false)).toEqual([4, 4, 3, 2, 1]);
  });
  it('all identical values -> everyone gets the lowest score of 1', () => {
    expect(quintileScores([3, 3, 3])).toEqual([1, 1, 1]);
  });
});

describe('Segment mapping', () => {
  it('every one of the 25 R×F cells maps to exactly one named segment', () => {
    for (let r = 1; r <= 5; r++) for (let f = 1; f <= 5; f++) {
      const matches = SEGMENT_RULES.filter((s) => r >= s.r[0] && r <= s.r[1] && f >= s.f[0] && f <= s.f[1]);
      expect(matches.length, `R${r}F${f}`).toBe(1);
    }
  });
  it('spot checks', () => {
    expect(segmentFor(5, 5)).toBe('Champions');
    expect(segmentFor(5, 1)).toBe('New Customers');
    expect(segmentFor(1, 5)).toBe("Can't Lose Them");
    expect(segmentFor(1, 1)).toBe('Hibernating');
    expect(segmentFor(2, 3)).toBe('At Risk');
  });
});

describe('Parsing & cleaning', () => {
  it('detects UCI Online Retail columns', () => {
    const { mapping, errors } = detectColumns(['InvoiceNo', 'StockCode', 'Description', 'Quantity', 'InvoiceDate', 'UnitPrice', 'CustomerID', 'Country']);
    expect(errors).toEqual([]);
    expect(mapping).toMatchObject({ customer: 'CustomerID', date: 'InvoiceDate', quantity: 'Quantity', price: 'UnitPrice', invoice: 'InvoiceNo' });
  });
  it('reports missing required columns', () => {
    expect(detectColumns(['foo', 'bar']).errors).toHaveLength(3);
  });
  it('parses ISO, US and day-first dates; rejects impossible dates', () => {
    expect(parseDate('2024-03-05')).toBe(Date.UTC(2024, 2, 5));
    expect(parseDate('12/1/2010 8:26')).toBe(Date.UTC(2010, 11, 1));
    expect(parseDate('25/12/2023', 'dmy')).toBe(Date.UTC(2023, 11, 25));
    expect(parseDate('2024-02-31')).toBeNull();
    expect(parseDate('')).toBeNull();
    expect(inferSlashOrder(['01/02/2024', '25/12/2023'])).toBe('dmy');
  });
  it('drops missing dates, duplicates, bad amounts and returns — and counts each', () => {
    const rows = [
      { c: 'A', d: '2024-01-01', a: '10' },
      { c: 'A', d: '2024-01-01', a: '10' }, // exact duplicate
      { c: 'B', d: '', a: '5' }, // missing date
      { c: '', d: '2024-01-02', a: '5' }, // missing customer
      { c: 'C', d: '2024-01-03', a: 'abc' }, // bad amount
      { c: 'C', d: '2024-01-03', a: '-4' }, // return
      { c: 'C', d: '2024-01-04', a: '$1,200.50' },
    ];
    const { tx, report } = cleanTransactions(rows, { customer: 'c', date: 'd', amount: 'a' });
    expect(report).toMatchObject({ totalRows: 7, duplicates: 1, badDate: 1, missingCustomer: 1, badAmount: 1, nonPositive: 1, kept: 2 });
    expect(tx[1].amount).toBe(1200.5);
  });
});

describe('RFM metrics', () => {
  const tx = [
    { customer: 'A', date: Date.UTC(2024, 0, 1), amount: 10, invoice: null },
    { customer: 'A', date: Date.UTC(2024, 0, 10), amount: 20, invoice: null },
    { customer: 'B', date: Date.UTC(2024, 0, 5), amount: 100, invoice: null },
  ];
  it('computes recency vs snapshot (default = last date + 1 day), frequency and monetary', () => {
    const { customers, snapshot } = computeRFM(tx);
    expect(snapshot).toBe(Date.UTC(2024, 0, 11));
    const a = customers.find((c) => c.customer === 'A');
    const b = customers.find((c) => c.customer === 'B');
    expect(a).toMatchObject({ recency: 1, frequency: 2, monetary: 30 });
    expect(b).toMatchObject({ recency: 6, frequency: 1, monetary: 100 });
  });
  it('respects a custom snapshot and excludes later transactions', () => {
    const { customers, afterSnapshot } = computeRFM(tx, Date.UTC(2024, 0, 6));
    expect(afterSnapshot).toBe(1);
    expect(customers.find((c) => c.customer === 'A')).toMatchObject({ recency: 5, frequency: 1, monetary: 10 });
  });
  it('frequency counts distinct invoices when invoice IDs exist (UCI style line items)', () => {
    const li = [
      { customer: 'X', date: Date.UTC(2024, 0, 1), amount: 5, invoice: 'INV1' },
      { customer: 'X', date: Date.UTC(2024, 0, 1), amount: 7, invoice: 'INV1' },
      { customer: 'X', date: Date.UTC(2024, 0, 3), amount: 1, invoice: 'INV2' },
    ];
    expect(computeRFM(li).customers[0]).toMatchObject({ frequency: 2, monetary: 13 });
  });
});

describe('Synthetic sample end-to-end', () => {
  const rows = syntheticTransactions();
  const { tx, report } = cleanTransactions(rows, { customer: 'customer_id', date: 'date', amount: 'amount' });
  const { customers } = computeRFM(tx);
  const scored = scoreAndSegment(customers);
  it('has ~2,000 customers and the injected data-quality issues are caught', () => {
    expect(customers.length).toBe(2000);
    expect(report.badDate).toBe(6);
    expect(report.duplicates).toBeGreaterThanOrEqual(12); // ≥ because natural same-day repeats can collide
  });
  it('is deterministic (seeded)', () => {
    expect(syntheticTransactions()).toEqual(rows);
  });
  it('every customer gets a named segment and shares sum to 1', () => {
    expect(scored.every((c) => c.segment !== 'Unclassified')).toBe(true);
    const sum = segmentSummary(scored);
    expect(sum.reduce((s, x) => s + x.customerShare, 0)).toBeCloseTo(1, 10);
    expect(sum.reduce((s, x) => s + x.revenueShare, 0)).toBeCloseTo(1, 10);
  });
  it('CSV export has a header plus one line per customer', () => {
    expect(toCSV(scored).split('\n')).toHaveLength(scored.length + 1);
  });
});
