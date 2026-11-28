// A/B test statistics. Each exported function is a pure function of its inputs and
// is covered by reference-value tests (tests/abtest.test.js).
import {
  normInv, normSf, normCdf, chiSqSf, tTwoSidedP, tInv, lbeta, lgamma, betaInv,
  mulberry32, makeBeta,
} from './dist.js';

const isPosInt = (v) => Number.isFinite(v) && v >= 0 && Math.floor(v) === v;

// ------------------------------------------------------------------ Planning
/**
 * Required sample size per variant for comparing two proportions
 * (normal approximation, unpooled variance under H1, pooled under H0 — the
 * formula R's power.prop.test solves; Fleiss, Levin & Paik 2003 eq. 4.14 without
 * continuity correction).
 */
export function sampleSizeProportions({ p1, p2, alpha = 0.05, power = 0.8, twoSided = true }) {
  if (!(p1 > 0 && p1 < 1 && p2 > 0 && p2 < 1)) throw new Error('Rates must be strictly between 0 and 1.');
  if (p1 === p2) throw new Error('Minimum detectable effect must be non-zero.');
  if (!(alpha > 0 && alpha < 1 && power > 0 && power < 1)) throw new Error('alpha and power must be in (0, 1).');
  const za = normInv(1 - (twoSided ? alpha / 2 : alpha));
  const zb = normInv(power);
  const pbar = (p1 + p2) / 2;
  const num = za * Math.sqrt(2 * pbar * (1 - pbar)) + zb * Math.sqrt(p1 * (1 - p1) + p2 * (1 - p2));
  const raw = (num * num) / ((p2 - p1) * (p2 - p1));
  return { nPerVariant: Math.ceil(raw), raw };
}

/** Power of the two-proportion test at n per variant (R power.prop.test, strict = FALSE). */
export function powerProportions({ n, p1, p2, alpha = 0.05 }) {
  const za = normInv(1 - alpha / 2);
  const num = Math.sqrt(n) * Math.abs(p1 - p2) - za * Math.sqrt(((p1 + p2) * (2 - p1 - p2)) / 2);
  return normCdf(num / Math.sqrt(p1 * (1 - p1) + p2 * (1 - p2)));
}

/** Sample size per variant for a difference in means (normal approximation). */
export function sampleSizeMeans({ sd, delta, alpha = 0.05, power = 0.8, twoSided = true }) {
  if (!(sd > 0)) throw new Error('Standard deviation must be positive.');
  if (!delta) throw new Error('Minimum detectable effect must be non-zero.');
  const za = normInv(1 - (twoSided ? alpha / 2 : alpha));
  const zb = normInv(power);
  const raw = (2 * sd * sd * (za + zb) ** 2) / (delta * delta);
  return { nPerVariant: Math.ceil(raw), raw };
}

/** Days needed given daily eligible traffic split across `variants` arms. */
export function durationDays({ nPerVariant, dailyTraffic, variants = 2, allocation = 1 }) {
  if (!(dailyTraffic > 0) || !(allocation > 0)) return null;
  const days = Math.ceil((nPerVariant * variants) / (dailyTraffic * allocation));
  return { days, weeks: Math.ceil(days / 7), roundedToWeeks: Math.ceil(days / 7) * 7 };
}

// ------------------------------------------------------------------ Validation
export function validateCounts({ nA, cA, nB, cB }) {
  const errs = [];
  for (const [k, v] of Object.entries({ 'Visitors A': nA, 'Conversions A': cA, 'Visitors B': nB, 'Conversions B': cB })) {
    if (!isPosInt(v)) errs.push(`${k} must be a whole number ≥ 0.`);
  }
  if (!errs.length) {
    if (nA === 0 || nB === 0) errs.push('Each variant needs at least one visitor.');
    if (cA > nA) errs.push('Conversions A cannot exceed visitors A.');
    if (cB > nB) errs.push('Conversions B cannot exceed visitors B.');
  }
  return errs;
}

// ------------------------------------------------------------------ Frequentist
/**
 * Two-proportion z-test (pooled SE for the test statistic, as in R prop.test
 * without continuity correction), Wald 95% CI for the difference (unpooled SE),
 * and relative lift with a log-ratio (Katz) CI.
 */
export function twoProportionZTest({ nA, cA, nB, cB, alpha = 0.05 }) {
  const pA = cA / nA, pB = cB / nB;
  const diff = pB - pA;
  const pPool = (cA + cB) / (nA + nB);
  const sePool = Math.sqrt(pPool * (1 - pPool) * (1 / nA + 1 / nB));
  const seUnpooled = Math.sqrt((pA * (1 - pA)) / nA + (pB * (1 - pB)) / nB);
  const zCrit = normInv(1 - alpha / 2);
  const out = { pA, pB, diff, pPool, sePool, seUnpooled, zCrit, valid: true, warnings: [] };

  if (sePool === 0) {
    out.valid = false;
    out.reason = cA + cB === 0
      ? 'Both variants have zero conversions — there is no variation to test.'
      : 'Every visitor in both variants converted — there is no variation to test.';
    return out;
  }
  out.z = diff / sePool;
  out.pValue = 2 * normSf(Math.abs(out.z));
  out.ciDiff = [diff - zCrit * seUnpooled, diff + zCrit * seUnpooled];
  if (seUnpooled === 0) out.warnings.push('Observed rates are 0% or 100% in both arms; the Wald interval collapses to a point and is not meaningful.');

  if (cA > 0 && cB > 0) {
    out.relLift = pB / pA - 1;
    const seLog = Math.sqrt((1 - pA) / cA + (1 - pB) / cB);
    const lr = Math.log(pB / pA);
    out.ciRelLift = [Math.exp(lr - zCrit * seLog) - 1, Math.exp(lr + zCrit * seLog) - 1];
  } else {
    out.relLift = cA === 0 ? null : -1;
    out.warnings.push('Relative lift is undefined or unstable when a variant has zero conversions.');
  }
  const minExpected = Math.min(nA * pPool, nA * (1 - pPool), nB * pPool, nB * (1 - pPool));
  if (minExpected < 10) {
    out.warnings.push(`Small expected counts (min ≈ ${minExpected.toFixed(1)} < 10): the normal approximation is unreliable. Use Fisher's exact p-value instead.`);
    out.smallSample = true;
  }
  return out;
}

/** Log of hypergeometric pmf */
function lHyper(k, K, n, N) {
  const lc = (a, b) => lgamma(a + 1) - lgamma(b + 1) - lgamma(a - b + 1);
  return lc(K, k) + lc(N - K, n - k) - lc(N, n);
}

/**
 * Fisher's exact test, two-sided (sum of probabilities of tables no more likely
 * than the observed one — the same definition as R fisher.test and SciPy).
 * 2x2 table: [[cA, nA-cA], [cB, nB-cB]].
 */
export function fisherExact({ nA, cA, nB, cB }) {
  const N = nA + nB, K = cA + cB, n = nA;
  const lo = Math.max(0, n - (N - K)), hi = Math.min(K, n);
  if (hi - lo > 2e6) return { pValue: null, reason: 'Table too large for exact enumeration.' };
  const lObs = lHyper(cA, K, n, N);
  let p = 0;
  const rel = 1 + 1e-7;
  for (let k = lo; k <= hi; k++) {
    const lk = lHyper(k, K, n, N);
    if (lk <= lObs + Math.log(rel)) p += Math.exp(lk);
  }
  return { pValue: Math.min(1, p) };
}

/** Welch's unequal-variance t-test from summary statistics; diff = meanB - meanA. */
export function welchTTest({ meanA, sdA, nA, meanB, sdB, nB, alpha = 0.05 }) {
  if (!(nA >= 2 && nB >= 2)) return { valid: false, reason: 'Each variant needs at least 2 observations.' };
  const vA = (sdA * sdA) / nA, vB = (sdB * sdB) / nB;
  const se = Math.sqrt(vA + vB);
  if (!(se > 0)) return { valid: false, reason: 'Both variants have zero variance — the test is undefined.' };
  const diff = meanB - meanA;
  const t = diff / se;
  const df = (vA + vB) ** 2 / ((vA * vA) / (nA - 1) + (vB * vB) / (nB - 1));
  const pValue = tTwoSidedP(t, df);
  const tCrit = tInv(1 - alpha / 2, df);
  return {
    valid: true, diff, se, t, df, pValue, tCrit,
    ciDiff: [diff - tCrit * se, diff + tCrit * se],
    relLift: meanA !== 0 ? diff / meanA : null,
  };
}

/** Mean, sample SD, n, and share of zeros for a numeric array */
export function summarize(values) {
  const n = values.length;
  if (!n) return { n: 0, mean: NaN, sd: NaN };
  let s = 0;
  for (const v of values) s += v;
  const mean = s / n;
  let ss = 0, zeros = 0;
  for (const v of values) { ss += (v - mean) ** 2; if (v === 0) zeros++; }
  return { n, mean, sd: n > 1 ? Math.sqrt(ss / (n - 1)) : 0, zeroShare: zeros / n };
}

/** Sample-ratio-mismatch check: chi-square goodness of fit, df = 1. */
export function srmCheck({ nA, nB, expectedShareA = 0.5, threshold = 0.001 }) {
  const N = nA + nB;
  const eA = N * expectedShareA, eB = N * (1 - expectedShareA);
  const chi2 = (nA - eA) ** 2 / eA + (nB - eB) ** 2 / eB;
  const pValue = chiSqSf(chi2, 1);
  return { chi2, pValue, observedShareA: nA / N, expectedShareA, mismatch: pValue < threshold, threshold };
}

// ------------------------------------------------------------------ Bayesian
/**
 * Exact P(X > Y) for X ~ Beta(aX, bX), Y ~ Beta(aY, bY) with integer aX or aY
 * (Evan Miller's closed form). Sums over the smaller integer shape.
 */
export function probGreater(aX, bX, aY, bY) {
  const exactYgtX = (aA, bA, aB, bB) => {
    // P(B > A), sum over i = 0..aB-1 (aB integer)
    let total = 0;
    const base = lbeta(aA, bA);
    for (let i = 0; i < aB; i++) {
      total += Math.exp(lbeta(aA + i, bA + bB) - Math.log(bB + i) - lbeta(1 + i, bB) - base);
    }
    return total;
  };
  const intX = Number.isInteger(aX), intY = Number.isInteger(aY);
  const LIMIT = 300000;
  if (intX && (!intY || aX <= aY) && aX <= LIMIT) return exactYgtX(aY, bY, aX, bX); // P(X > Y)
  if (intY && aY <= LIMIT) return 1 - exactYgtX(aX, bX, aY, bY); // 1 - P(Y > X)
  // Normal approximation fallback for huge or non-integer shapes
  const m = (a, b) => a / (a + b);
  const v = (a, b) => (a * b) / ((a + b) ** 2 * (a + b + 1));
  return normCdf((m(aX, bX) - m(aY, bY)) / Math.sqrt(v(aX, bX) + v(aY, bY)));
}

/**
 * Beta-Binomial analysis with Beta(priorA, priorB) priors on each arm.
 * Expected loss uses the exact identity
 *   E[max(pA - pB, 0)] = E[pA]·P(A' > B) − E[pB]·P(A > B'),
 * where A' ~ Beta(αA+1, βA) and B' ~ Beta(αB+1, βB).
 */
export function bayesianAB({ nA, cA, nB, cB, prior = [1, 1], mcDraws = 100000, seed = 42 }) {
  const [a0, b0] = prior;
  const aA = a0 + cA, bA = b0 + nA - cA, aB = a0 + cB, bB = b0 + nB - cB;
  const meanA = aA / (aA + bA), meanB = aB / (aB + bB);
  const pBbeatsA = probGreater(aB, bB, aA, bA);
  const lossB = meanA * probGreater(aA + 1, bA, aB, bB) - meanB * probGreater(aA, bA, aB + 1, bB);
  const lossA = meanB * probGreater(aB + 1, bB, aA, bA) - meanA * probGreater(aB, bB, aA + 1, bA);

  // Monte Carlo only for the difference / relative-lift credible intervals
  const rng = mulberry32(seed);
  const beta = makeBeta(rng);
  const diffs = new Float64Array(mcDraws), lifts = new Float64Array(mcDraws);
  for (let i = 0; i < mcDraws; i++) {
    const x = beta(aA, bA), y = beta(aB, bB);
    diffs[i] = y - x; lifts[i] = y / x - 1;
  }
  diffs.sort(); lifts.sort();
  const q = (arr, p) => arr[Math.min(arr.length - 1, Math.floor(p * arr.length))];

  return {
    posteriorA: [aA, bA], posteriorB: [aB, bB], meanA, meanB,
    pBbeatsA,
    expectedLossChooseB: Math.max(0, lossB),
    expectedLossChooseA: Math.max(0, lossA),
    credA: [betaInv(0.025, aA, bA), betaInv(0.975, aA, bA)],
    credB: [betaInv(0.025, aB, bB), betaInv(0.975, aB, bB)],
    credDiff: [q(diffs, 0.025), q(diffs, 0.975)],
    credRelLift: [q(lifts, 0.025), q(lifts, 0.975)],
    mcDraws,
  };
}

// ------------------------------------------------------------------ Peeking
/**
 * Overall false-positive rate when a two-sided z-test at nominal 5% is run after
 * each of K equally spaced looks and stopped at the first "significant" result.
 * Values from Armitage, McPherson & Rowe (1969), Table 2; independently
 * re-checked by simulation in scripts/reference_values.py.
 */
export const PEEKING_FPR = [
  { looks: 1, fpr: 0.05 }, { looks: 2, fpr: 0.083 }, { looks: 3, fpr: 0.107 },
  { looks: 5, fpr: 0.142 }, { looks: 10, fpr: 0.193 }, { looks: 20, fpr: 0.248 },
  { looks: 50, fpr: 0.320 }, { looks: 100, fpr: 0.374 },
];

// ------------------------------------------------------------------ Business impact
export function businessImpact({ diff, ci, monthlyVisitors, valuePerConversion = 1 }) {
  if (!(monthlyVisitors > 0) || !Number.isFinite(diff)) return null;
  const k = monthlyVisitors * valuePerConversion;
  return {
    monthly: diff * k,
    monthlyLow: ci ? ci[0] * k : null,
    monthlyHigh: ci ? ci[1] * k : null,
    annual: diff * k * 12,
  };
}

// ------------------------------------------------------------------ Verdict
/**
 * Turn the statistics into "Ship B" / "Keep A" / "Keep testing".
 * Fixed-horizon logic: the frequentist test is only treated as decisive once the
 * planned sample has been reached; SRM overrides everything.
 */
export function decideVerdict({ freq, bayes, srm, plannedN, nA, nB, alpha = 0.05, lossThreshold = null }) {
  const reasons = [];
  if (!freq || freq.valid === false) {
    return { verdict: 'Keep testing', tone: 'neutral', headline: 'Not enough signal to analyse yet.', reasons: [freq?.reason ?? 'Invalid input.'] };
  }
  if (srm?.mismatch) {
    return {
      verdict: 'Keep testing', tone: 'danger',
      headline: 'Do not trust these results yet — sample ratio mismatch detected.',
      reasons: [
        `Traffic split is ${(srm.observedShareA * 100).toFixed(2)}% / ${(100 - srm.observedShareA * 100).toFixed(2)}% vs. the expected ${(srm.expectedShareA * 100).toFixed(0)}/${(100 - srm.expectedShareA * 100).toFixed(0)} (χ² p = ${fmtP(srm.pValue)}).`,
        'A mismatch this large usually means a bug in assignment, redirects, bot filtering or tracking. Any lift estimate may be biased. Fix the cause and restart the test.',
      ],
    };
  }
  const sig = freq.pValue < alpha;
  const underpowered = plannedN && Math.min(nA, nB) < plannedN;
  if (underpowered) {
    const pct = ((Math.min(nA, nB) / plannedN) * 100).toFixed(0);
    reasons.push(`Only ${pct}% of the planned ${plannedN.toLocaleString()} visitors per variant have been collected.`);
    if (sig) reasons.push(`The interim p-value (${fmtP(freq.pValue)}) looks significant, but stopping early on a significant result inflates the false-positive rate well above ${alpha * 100}%.`);
    else reasons.push('A non-significant interim result is also not evidence of "no effect" — the test cannot yet detect the effect size you planned for.');
    reasons.push(`Bayesian view (for monitoring, not a stopping rule): P(B > A) = ${(bayes.pBbeatsA * 100).toFixed(1)}%.`);
    return { verdict: 'Keep testing', tone: 'warn', headline: 'Sample size not reached — keep the test running.', reasons };
  }
  if (!plannedN) reasons.push('No pre-test sample size was set, so we cannot confirm this test was adequately powered. Treat the result with caution.');

  if (sig && freq.diff > 0) {
    reasons.unshift(`B converts at ${pct(freq.pB)} vs. ${pct(freq.pA)} for A (p = ${fmtP(freq.pValue)} < α = ${alpha}).`);
    reasons.push(`95% CI for the absolute difference: ${pp(freq.ciDiff[0])} to ${pp(freq.ciDiff[1])} — it excludes zero.`);
    reasons.push(`Bayesian check: P(B > A) = ${(bayes.pBbeatsA * 100).toFixed(1)}%, expected loss if we ship B and are wrong = ${pp(bayes.expectedLossChooseB, 4)}.`);
    return { verdict: 'Ship B', tone: 'good', headline: 'B is a statistically significant improvement.', reasons };
  }
  if (sig && freq.diff < 0) {
    reasons.unshift(`B converts worse: ${pct(freq.pB)} vs. ${pct(freq.pA)} for A (p = ${fmtP(freq.pValue)}).`);
    reasons.push(`95% CI for the difference: ${pp(freq.ciDiff[0])} to ${pp(freq.ciDiff[1])}.`);
    return { verdict: 'Keep A', tone: 'danger', headline: 'B is significantly worse — keep the control.', reasons };
  }
  reasons.unshift(`No statistically significant difference (p = ${fmtP(freq.pValue)} ≥ α = ${alpha}).`);
  reasons.push(`95% CI for the difference: ${pp(freq.ciDiff[0])} to ${pp(freq.ciDiff[1])} — it includes zero, so the true effect could be positive, negative or nil.`);
  reasons.push('With the planned sample reached, the defensible decision is to keep the control and avoid the cost and risk of change. If B is cheaper or strategically preferred, the small expected loss below may justify shipping anyway — that is a business call, not a statistical one.');
  reasons.push(`Expected loss if we ship B anyway: ${pp(bayes.expectedLossChooseB, 4)} (absolute conversion rate).`);
  return { verdict: 'Keep A', tone: 'neutral', headline: 'No detectable difference — keep A.', reasons };
}

export function decideVerdictMeans({ welch, srm, plannedN, nA, nB, alpha = 0.05, unit = '' }) {
  if (!welch?.valid) return { verdict: 'Keep testing', tone: 'neutral', headline: 'Not enough data to analyse.', reasons: [welch?.reason ?? 'Invalid input.'] };
  if (srm?.mismatch) {
    return { verdict: 'Keep testing', tone: 'danger', headline: 'Sample ratio mismatch — results not trustworthy.', reasons: [`χ² p = ${fmtP(srm.pValue)}. Investigate assignment and tracking before reading the metric.`] };
  }
  const reasons = [];
  const f = (x) => `${unit}${x.toFixed(2)}`;
  if (plannedN && Math.min(nA, nB) < plannedN) {
    reasons.push(`Only ${((Math.min(nA, nB) / plannedN) * 100).toFixed(0)}% of the planned ${plannedN.toLocaleString()} visitors per variant collected. Stopping early inflates false positives.`);
    return { verdict: 'Keep testing', tone: 'warn', headline: 'Sample size not reached — keep the test running.', reasons };
  }
  if (!plannedN) reasons.push('No planned sample size was set; power is unknown.');
  const sig = welch.pValue < alpha;
  const ci = `95% CI for the difference: ${f(welch.ciDiff[0])} to ${f(welch.ciDiff[1])} per visitor.`;
  if (sig && welch.diff > 0) return { verdict: 'Ship B', tone: 'good', headline: 'B lifts revenue per visitor significantly.', reasons: [`Welch t = ${welch.t.toFixed(3)}, df = ${welch.df.toFixed(1)}, p = ${fmtP(welch.pValue)}.`, ci, ...reasons] };
  if (sig && welch.diff < 0) return { verdict: 'Keep A', tone: 'danger', headline: 'B lowers revenue per visitor.', reasons: [`p = ${fmtP(welch.pValue)}.`, ci, ...reasons] };
  return { verdict: 'Keep A', tone: 'neutral', headline: 'No detectable difference in revenue per visitor.', reasons: [`p = ${fmtP(welch.pValue)} ≥ α = ${alpha}.`, ci, ...reasons] };
}

// ------------------------------------------------------------------ formatting helpers
export function fmtP(p) {
  if (p == null || Number.isNaN(p)) return '—';
  if (p < 0.0001) return '< 0.0001';
  return p.toFixed(4);
}
export const pct = (x, d = 2) => `${(x * 100).toFixed(d)}%`;
export const pp = (x, d = 2) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(d)} pp`;
