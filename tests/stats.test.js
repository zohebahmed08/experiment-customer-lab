import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  normCdf, normInv, tTwoSidedP, tInv, ibeta, betaInv, chiSqSf, lgamma,
} from '../src/stats/dist.js';
import {
  sampleSizeProportions, sampleSizeMeans, powerProportions, durationDays, twoProportionZTest,
  fisherExact, welchTTest, srmCheck, bayesianAB, validateCounts, decideVerdict, summarize, PEEKING_FPR,
} from '../src/stats/abtest.js';

// Reference values generated independently by SciPy 1.18 / statsmodels 0.15
// (scripts/reference_values.py), plus published values quoted from R documentation.
const REF = JSON.parse(readFileSync(new URL('./reference_values.json', import.meta.url)));

const rel = (a, b) => Math.abs(a - b) / Math.max(Math.abs(b), 1e-300);

describe('Distributions vs SciPy', () => {
  it('lgamma matches known values', () => {
    expect(lgamma(1)).toBeCloseTo(0, 12);
    expect(lgamma(0.5)).toBeCloseTo(Math.log(Math.sqrt(Math.PI)), 12);
    expect(lgamma(101)).toBeCloseTo(363.73937555556347, 9); // ln(100!)
  });
  it.each(REF.normCdf)('normCdf(%f)', (x, ref) => expect(rel(normCdf(x), ref)).toBeLessThan(1e-9));
  it.each(REF.normInv)('normInv(%g)', (p, ref) => expect(Math.abs(normInv(p) - ref)).toBeLessThan(1e-9));
  it.each(REF.tTwoSidedP)('t two-sided p (t=%f, df=%f)', (t, df, ref) => expect(rel(tTwoSidedP(t, df), ref)).toBeLessThan(1e-8));
  it.each(REF.tInv)('tInv(%f, df=%f)', (p, df, ref) => expect(Math.abs(tInv(p, df) - ref)).toBeLessThan(1e-8));
  it.each(REF.ibeta)('Beta CDF x=%f a=%f b=%f', (x, a, b, ref) => expect(Math.abs(ibeta(x, a, b) - ref)).toBeLessThan(1e-10));
  it.each(REF.betaInv)('Beta quantile p=%f a=%f b=%f', (p, a, b, ref) => expect(Math.abs(betaInv(p, a, b) - ref)).toBeLessThan(1e-10));
  it.each(REF.chiSqSf)('chi-square sf x=%f df=%f', (x, df, ref) => expect(rel(chiSqSf(x, df), ref)).toBeLessThan(1e-9));
});

describe('Sample size — two proportions', () => {
  it('R documentation: power.prop.test(p1=.50, p2=.75, power=.90) => n = 76.7', () => {
    const r = sampleSizeProportions({ p1: 0.5, p2: 0.75, alpha: 0.05, power: 0.9 });
    expect(r.raw).toBeCloseTo(76.7, 1);
    expect(r.nPerVariant).toBe(77);
  });
  it('R documentation: power.prop.test(n=50, p1=.50, p2=.75) => power = 0.740', () => {
    expect(powerProportions({ n: 50, p1: 0.5, p2: 0.75 })).toBeCloseTo(0.740, 3);
  });
  it.each(REF.sampleSizeProportions)('matches root-solved power equation: %o', (c) => {
    const r = sampleSizeProportions(c);
    expect(rel(r.raw, c.n)).toBeLessThan(1e-6);
  });
  it('rejects zero effect and invalid rates', () => {
    expect(() => sampleSizeProportions({ p1: 0.05, p2: 0.05 })).toThrow();
    expect(() => sampleSizeProportions({ p1: 0, p2: 0.05 })).toThrow();
    expect(() => sampleSizeProportions({ p1: 0.05, p2: 1.2 })).toThrow();
  });
  it('duration rounds up and handles zero traffic', () => {
    expect(durationDays({ nPerVariant: 31234, dailyTraffic: 5000 })).toEqual({ days: 13, weeks: 2, roundedToWeeks: 14 });
    expect(durationDays({ nPerVariant: 100, dailyTraffic: 0 })).toBeNull();
  });
});

describe('Sample size — means (normal approximation)', () => {
  // statsmodels solves with the exact non-central t; the normal approximation is
  // slightly smaller. We assert the documented discrepancy stays < 1 visitor + 1%.
  it.each(REF.sampleSizeMeans)('within 1 visitor + 1%% of statsmodels t-based n: %o', (c) => {
    const r = sampleSizeMeans(c);
    expect(r.raw).toBeLessThanOrEqual(c.n_t);
    expect(c.n_t - r.raw).toBeLessThan(1 + 0.01 * c.n_t);
  });
});

describe('Two-proportion z-test vs statsmodels', () => {
  it.each(REF.zTest)('z, p, Wald CI, log-ratio CI, Fisher: %o', (c) => {
    const r = twoProportionZTest(c);
    expect(rel(r.z, c.z)).toBeLessThan(1e-9);
    expect(rel(r.pValue, c.p)).toBeLessThan(1e-7);
    expect(r.ciDiff[0]).toBeCloseTo(c.ciDiff[0], 10);
    expect(r.ciDiff[1]).toBeCloseTo(c.ciDiff[1], 10);
    expect(r.ciRelLift[0]).toBeCloseTo(c.ciRelLift[0], 9);
    expect(r.ciRelLift[1]).toBeCloseTo(c.ciRelLift[1], 9);
    expect(rel(fisherExact(c).pValue, c.fisherP)).toBeLessThan(1e-6);
  });
  it('textbook identity: z² equals the Pearson chi-square of the 2×2 table', () => {
    // 2x2 chi-square computed by hand for A: 500/10000, B: 570/10000
    const obs = [[500, 9500], [570, 9430]];
    const rowT = [10000, 10000], colT = [1070, 18930], N = 20000;
    let chi = 0;
    for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) { const e = (rowT[i] * colT[j]) / N; chi += (obs[i][j] - e) ** 2 / e; }
    const r = twoProportionZTest({ nA: 10000, cA: 500, nB: 10000, cB: 570 });
    expect(r.z ** 2).toBeCloseTo(chi, 9);
  });
});

describe('Fisher exact (small samples) vs SciPy', () => {
  it.each(REF.fisherSmall)('%o', (c) => expect(rel(fisherExact(c).pValue, c.p)).toBeLessThan(1e-9));
});

describe('Welch t-test', () => {
  it('R documentation: t.test(extra ~ group, data = sleep) => t = -1.8608, df = 17.776, p = 0.07939', () => {
    const g1 = [0.7, -1.6, -0.2, -1.2, -0.1, 3.4, 3.7, 0.8, 0.0, 2.0];
    const g2 = [1.9, 0.8, 1.1, 0.1, -0.1, 4.4, 5.5, 1.6, 4.6, 3.4];
    const a = summarize(g1), b = summarize(g2);
    // R reports group1 - group2; we report B - A, so the sign flips.
    const r = welchTTest({ meanA: a.mean, sdA: a.sd, nA: a.n, meanB: b.mean, sdB: b.sd, nB: b.n });
    expect(r.t).toBeCloseTo(1.8608, 4);
    expect(r.df).toBeCloseTo(17.776, 3);
    expect(r.pValue).toBeCloseTo(0.07939, 5);
    expect(r.ciDiff[0]).toBeCloseTo(-0.2054832, 6);
    expect(r.ciDiff[1]).toBeCloseTo(3.3654832, 6);
  });
  it.each(REF.welch)('vs scipy.ttest_ind_from_stats: %o', (c) => {
    const r = welchTTest(c);
    expect(rel(r.t, c.t)).toBeLessThan(1e-9);
    expect(rel(r.df, c.df)).toBeLessThan(1e-9);
    expect(rel(r.pValue, c.p)).toBeLessThan(1e-7);
    expect(r.ciDiff[0]).toBeCloseTo(c.ciDiff[0], 8);
    expect(r.ciDiff[1]).toBeCloseTo(c.ciDiff[1], 8);
  });
  it('rejects n < 2 and zero variance', () => {
    expect(welchTTest({ meanA: 1, sdA: 1, nA: 1, meanB: 1, sdB: 1, nB: 5 }).valid).toBe(false);
    expect(welchTTest({ meanA: 1, sdA: 0, nA: 5, meanB: 2, sdB: 0, nB: 5 }).valid).toBe(false);
  });
});

describe('SRM check vs scipy.chisquare', () => {
  it.each(REF.srm)('%o', (c) => {
    const r = srmCheck({ nA: c.nA, nB: c.nB, expectedShareA: c.share });
    expect(r.chi2).toBeCloseTo(c.chi2, 9);
    expect(rel(r.pValue, c.p)).toBeLessThan(1e-7);
  });
});

describe('Bayesian Beta-Binomial vs numerical integration (SciPy quad)', () => {
  it.each(REF.bayes)('P(B>A), expected loss, credible interval: %o', (c) => {
    const r = bayesianAB({ ...c, mcDraws: 20000 });
    expect(Math.abs(r.pBbeatsA - c.pBbeatsA)).toBeLessThan(1e-8);
    expect(Math.abs(r.expectedLossChooseB - c.lossB)).toBeLessThan(1e-9);
    expect(Math.abs(r.expectedLossChooseA - c.lossA)).toBeLessThan(1e-9);
    expect(r.credA[0]).toBeCloseTo(c.credA[0], 9);
    expect(r.credA[1]).toBeCloseTo(c.credA[1], 9);
  });
  it('Monte Carlo difference interval is consistent with exact P(B>A)', () => {
    const r = bayesianAB({ nA: 10000, cA: 500, nB: 10000, cB: 570 });
    expect(r.credDiff[0]).toBeLessThan(0.007);
    expect(r.credDiff[1]).toBeGreaterThan(0.007);
  });
});

describe('Peeking table (Armitage et al. 1969) vs our simulation', () => {
  it.each(REF.peekingSimulation)('%o', (s) => {
    const row = PEEKING_FPR.find((r) => r.looks === s.looks);
    expect(Math.abs(row.fpr - s.fpr_sim)).toBeLessThan(4 * s.se + 0.001);
  });
});

describe('Edge cases', () => {
  it('zero conversions in both arms is flagged, not computed', () => {
    const r = twoProportionZTest({ nA: 100, cA: 0, nB: 100, cB: 0 });
    expect(r.valid).toBe(false);
    expect(r.reason).toMatch(/zero conversions/);
  });
  it('zero conversions in one arm still returns a p-value but warns', () => {
    const r = twoProportionZTest({ nA: 100, cA: 0, nB: 100, cB: 5 });
    expect(r.valid).toBe(true);
    expect(r.warnings.join(' ')).toMatch(/zero conversions/);
    expect(r.smallSample).toBe(true);
  });
  it('100% conversion in both arms is flagged', () => {
    expect(twoProportionZTest({ nA: 10, cA: 10, nB: 10, cB: 10 }).valid).toBe(false);
  });
  it('tiny samples trigger the small-sample warning', () => {
    expect(twoProportionZTest({ nA: 20, cA: 2, nB: 20, cB: 5 }).smallSample).toBe(true);
  });
  it('input validation catches impossible counts', () => {
    expect(validateCounts({ nA: 10, cA: 11, nB: 10, cB: 1 })).toHaveLength(1);
    expect(validateCounts({ nA: 0, cA: 0, nB: 10, cB: 1 })).toHaveLength(1);
    expect(validateCounts({ nA: 10.5, cA: 1, nB: 10, cB: -1 })).toHaveLength(2);
    expect(validateCounts({ nA: 10, cA: 1, nB: 10, cB: 1 })).toHaveLength(0);
  });
});

describe('Verdict logic', () => {
  const mk = (nA, cA, nB, cB) => ({
    freq: twoProportionZTest({ nA, cA, nB, cB }), bayes: bayesianAB({ nA, cA, nB, cB, mcDraws: 2000 }),
    srm: srmCheck({ nA, nB }), nA, nB,
  });
  it('ships B when significant and sample reached', () => {
    expect(decideVerdict({ ...mk(32000, 1600, 32100, 1771), plannedN: 31234 }).verdict).toBe('Ship B');
  });
  it('says keep testing when below planned sample, even if significant', () => {
    expect(decideVerdict({ ...mk(10000, 500, 10000, 600), plannedN: 31234 }).verdict).toBe('Keep testing');
  });
  it('keeps A when no significant difference at full sample', () => {
    expect(decideVerdict({ ...mk(32000, 1600, 32000, 1620), plannedN: 31234 }).verdict).toBe('Keep A');
  });
  it('keeps A when B is significantly worse', () => {
    const v = decideVerdict({ ...mk(32000, 1771, 32000, 1600), plannedN: 31234 });
    expect(v.verdict).toBe('Keep A');
    expect(v.tone).toBe('danger');
  });
  it('SRM overrides a significant result', () => {
    const v = decideVerdict({ ...mk(30000, 1500, 34000, 1900), plannedN: 29000 });
    expect(v.headline).toMatch(/sample ratio mismatch/);
  });
});
