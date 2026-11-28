// SYNTHETIC data generators. Nothing here is real customer or experiment data.
import { mulberry32, makeNormal } from '../stats/dist.js';

const DAY = 86400000;
const iso = (t) => new Date(t).toISOString().slice(0, 10);

/**
 * ~2,000 synthetic customers over two years (2023-01-01 to 2024-12-31).
 * Each customer: acquisition date, a personal purchase rate (lognormal), an
 * exponential "active lifetime", and lognormal order values. Purchases follow a
 * Poisson process while active. This produces realistic skew: many one-time buyers,
 * a small high-frequency core, and a long tail of lapsed customers.
 *
 * Deliberately injected data-quality issues (so the cleaning report has something to show):
 *   - 12 exact duplicate rows
 *   - 6 rows with a missing date
 */
export function syntheticTransactions({ customers = 2000, seed = 2024 } = {}) {
  const rng = mulberry32(seed);
  const norm = makeNormal(rng);
  const start = Date.UTC(2023, 0, 1), end = Date.UTC(2024, 11, 31);
  const span = (end - start) / DAY;
  const rows = [];
  for (let i = 1; i <= customers; i++) {
    const id = `C${String(10000 + i)}`;
    const acq = start + Math.floor(rng() ** 0.8 * span) * DAY; // slightly more recent acquisition
    const ratePerYear = Math.exp(norm() * 0.9 + Math.log(3)); // median 3 orders/yr
    const lifetimeDays = -Math.log(1 - rng()) * 320; // mean 320 active days
    const basket = Math.exp(norm() * 0.5 + Math.log(55)); // customer's typical order value
    const stop = Math.min(end, acq + lifetimeDays * DAY);
    let t = acq;
    for (;;) {
      const amount = Math.max(3, basket * Math.exp(norm() * 0.35));
      rows.push({ customer_id: id, date: iso(t), amount: amount.toFixed(2) });
      t += (-Math.log(1 - rng()) * 365 / ratePerYear) * DAY;
      if (t > stop) break;
    }
  }
  rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  for (let k = 0; k < 12; k++) rows.push({ ...rows[Math.floor(rng() * rows.length)] });
  for (let k = 0; k < 6; k++) rows.push({ customer_id: `C${10001 + Math.floor(rng() * customers)}`, date: '', amount: '42.00' });
  return rows;
}

/** A/B scenarios (SYNTHETIC). Planned n per variant for 5% baseline, +10% relative MDE, 80% power ≈ 31,234. */
export const AB_SCENARIOS = {
  winner: { label: 'Clear winner (test complete)', nA: 32000, cA: 1600, nB: 32100, cB: 1771 },
  flat: { label: 'No difference (test complete)', nA: 31800, cA: 1590, nB: 31950, cB: 1610 },
  peeking: { label: 'Early peek (underpowered)', nA: 8200, cA: 390, nB: 8150, cB: 455 },
  srm: { label: 'Broken split (SRM)', nA: 30000, cA: 1500, nB: 34000, cB: 1830 },
  tiny: { label: 'Tiny sample', nA: 40, cA: 2, nB: 42, cB: 6 },
};

/**
 * Synthetic per-visitor revenue: zero-inflated lognormal (most visitors spend 0).
 * B has a slightly higher conversion rate and the same basket distribution.
 */
export function syntheticRevenue({ n = 30000, seed = 7 } = {}) {
  const rng = mulberry32(seed);
  const norm = makeNormal(rng);
  const rows = [];
  for (const [variant, conv] of [['A', 0.048], ['B', 0.054]]) {
    for (let i = 0; i < n; i++) {
      const rev = rng() < conv ? Math.exp(norm() * 0.6 + Math.log(48)) : 0;
      rows.push({ variant, revenue: rev.toFixed(2) });
    }
  }
  return rows;
}
