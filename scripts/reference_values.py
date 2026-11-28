"""
Generate independent reference values for the JavaScript statistics tests.

Uses SciPy and statsmodels, which are independent, widely used implementations,
so the JS code is checked against third-party numbers rather than against itself.
Run:  python3 scripts/reference_values.py  > tests/reference_values.json

Requires: scipy, statsmodels, numpy
"""
import json
import numpy as np
from scipy import stats, integrate, optimize
from statsmodels.stats.proportion import proportions_ztest, confint_proportions_2indep
from statsmodels.stats.power import tt_ind_solve_power

out = {}

# ---- distributions
out["normCdf"] = [[x, stats.norm.cdf(x)] for x in [-8, -5, -3, -1.959963984540054, -1, 0, 0.5, 1.6448536269514722, 2.5, 6]]
out["normInv"] = [[p, stats.norm.ppf(p)] for p in [1e-10, 1e-4, 0.001, 0.025, 0.2, 0.5, 0.8, 0.975, 0.999, 0.999999]]
out["tTwoSidedP"] = [[t, df, 2 * stats.t.sf(abs(t), df)] for t, df in [(1.0, 1), (2.0, 5), (-1.8608, 17.776), (2.5, 30), (4.0, 100), (0.3, 2.5), (10, 8)]]
out["tInv"] = [[p, df, stats.t.ppf(p, df)] for p, df in [(0.975, 1), (0.975, 5), (0.975, 17.776), (0.975, 120), (0.995, 10), (0.9, 3.5)]]
out["ibeta"] = [[x, a, b, stats.beta.cdf(x, a, b)] for x, a, b in [(0.3, 2, 5), (0.5, 0.5, 0.5), (0.05, 51, 951), (0.9, 10, 1.5), (0.0011, 2, 3000)]]
out["betaInv"] = [[p, a, b, stats.beta.ppf(p, a, b)] for p, a, b in [(0.025, 51, 951), (0.975, 51, 951), (0.5, 2, 2), (0.025, 1, 1), (0.975, 1601, 30401)]]
out["chiSqSf"] = [[x, df, stats.chi2.sf(x, df)] for x, df in [(3.841458820694124, 1), (0.5, 1), (10.83, 1), (25, 1), (6, 3)]]

# ---- sample size: solve R power.prop.test's power equation (strict = FALSE) by root-finding.
# This is a different numerical route (root-finding on the power function) from the closed
# form used in JS, so agreement checks the algebra.
def r_power_prop(n, p1, p2, alpha):
    q1, q2 = 1 - p1, 1 - p2
    za = stats.norm.isf(alpha / 2)
    return stats.norm.cdf((np.sqrt(n) * abs(p1 - p2) - za * np.sqrt((p1 + p2) * (q1 + q2) / 2)) / np.sqrt(p1 * q1 + p2 * q2))

ss = []
for p1, p2, alpha, power in [(0.5, 0.75, 0.05, 0.9), (0.05, 0.055, 0.05, 0.8), (0.10, 0.12, 0.05, 0.8), (0.02, 0.025, 0.01, 0.9), (0.3, 0.25, 0.1, 0.8)]:
    n = optimize.brentq(lambda n: r_power_prop(n, p1, p2, alpha) - power, 2, 1e9, xtol=1e-10)
    ss.append({"p1": p1, "p2": p2, "alpha": alpha, "power": power, "n": n})
out["sampleSizeProportions"] = ss

# ---- sample size for means: statsmodels uses the exact noncentral t, our JS uses the normal
# approximation. We record both so the test can bound the (expected, small) discrepancy.
sm = []
for sd, delta, alpha, power in [(10, 1, 0.05, 0.8), (25, 2, 0.05, 0.8), (5, 2, 0.05, 0.9), (3, 3, 0.05, 0.8)]:
    n = tt_ind_solve_power(effect_size=delta / sd, alpha=alpha, power=power, ratio=1.0, alternative="two-sided")
    sm.append({"sd": sd, "delta": delta, "alpha": alpha, "power": power, "n_t": n})
out["sampleSizeMeans"] = sm

# ---- two-proportion z-test
zt = []
for nA, cA, nB, cB in [(10000, 500, 10000, 570), (32000, 1600, 32100, 1771), (1000, 30, 1000, 22), (200, 5, 210, 14), (50000, 2510, 49800, 2490)]:
    z, p = proportions_ztest([cB, cA], [nB, nA], alternative="two-sided")
    lo, hi = confint_proportions_2indep(cB, nB, cA, nA, method="wald", compare="diff", alpha=0.05)
    rlo, rhi = confint_proportions_2indep(cB, nB, cA, nA, method="log", compare="ratio", alpha=0.05)
    fisher_p = stats.fisher_exact([[cA, nA - cA], [cB, nB - cB]], alternative="two-sided").pvalue
    zt.append({"nA": nA, "cA": cA, "nB": nB, "cB": cB, "z": z, "p": p, "ciDiff": [lo, hi],
               "ciRelLift": [rlo - 1, rhi - 1], "fisherP": fisher_p})
out["zTest"] = zt

out["fisherSmall"] = [{"nA": nA, "cA": cA, "nB": nB, "cB": cB, "p": stats.fisher_exact([[cA, nA - cA], [cB, nB - cB]]).pvalue}
                      for nA, cA, nB, cB in [(10, 1, 10, 6), (20, 0, 20, 5), (8, 8, 9, 3), (100, 0, 100, 0), (3, 1, 4, 2)]]

# ---- Welch
we = []
for mA, sA, nA, mB, sB, nB in [(2.10, 8.5, 5000, 2.45, 9.8, 5000), (10, 2, 12, 12, 5, 8), (0.75, 1.789010, 10, 2.33, 2.002249, 10)]:
    t, p = stats.ttest_ind_from_stats(mB, sB, nB, mA, sA, nA, equal_var=False)
    vA, vB = sA**2 / nA, sB**2 / nB
    df = (vA + vB) ** 2 / (vA**2 / (nA - 1) + vB**2 / (nB - 1))
    tc = stats.t.ppf(0.975, df)
    d = mB - mA
    we.append({"meanA": mA, "sdA": sA, "nA": nA, "meanB": mB, "sdB": sB, "nB": nB, "t": t, "p": p, "df": df,
               "ciDiff": [d - tc * np.sqrt(vA + vB), d + tc * np.sqrt(vA + vB)]})
out["welch"] = we

# ---- SRM
out["srm"] = [{"nA": a, "nB": b, "share": s, "chi2": stats.chisquare([a, b], [(a + b) * s, (a + b) * (1 - s)]).statistic,
               "p": stats.chisquare([a, b], [(a + b) * s, (a + b) * (1 - s)]).pvalue}
              for a, b, s in [(50000, 50500, 0.5), (10000, 10400, 0.5), (32000, 32100, 0.5), (9000, 11000, 0.45)]]

# ---- Bayesian: P(B > A) and expected loss by numerical integration
def p_b_beats_a(aA, bA, aB, bB):
    lo = min(stats.beta.ppf(1e-12, aA, bA), stats.beta.ppf(1e-12, aB, bB))
    hi = max(stats.beta.isf(1e-12, aA, bA), stats.beta.isf(1e-12, aB, bB))
    return integrate.quad(lambda x: stats.beta.pdf(x, aB, bB) * stats.beta.cdf(x, aA, bA), lo, hi, limit=500, points=[aA/(aA+bA), aB/(aB+bB)])[0]

def loss_choose_b(aA, bA, aB, bB):
    # E[max(A - B, 0)] = ∫ f_A(x) [x F_B(x) - E[B] F_{B'}(x)] dx
    mB = aB / (aB + bB)
    lo = min(stats.beta.ppf(1e-12, aA, bA), stats.beta.ppf(1e-12, aB, bB))
    hi = max(stats.beta.isf(1e-12, aA, bA), stats.beta.isf(1e-12, aB, bB))
    f = lambda x: stats.beta.pdf(x, aA, bA) * (x * stats.beta.cdf(x, aB, bB) - mB * stats.beta.cdf(x, aB + 1, bB))
    return integrate.quad(f, lo, hi, limit=500, points=[aA/(aA+bA), aB/(aB+bB)])[0]

by = []
for nA, cA, nB, cB in [(10000, 500, 10000, 570), (1000, 30, 1000, 22), (200, 5, 210, 14), (50, 0, 50, 0), (32000, 1600, 32100, 1771)]:
    aA, bA, aB, bB = 1 + cA, 1 + nA - cA, 1 + cB, 1 + nB - cB
    by.append({"nA": nA, "cA": cA, "nB": nB, "cB": cB, "pBbeatsA": p_b_beats_a(aA, bA, aB, bB),
               "lossB": loss_choose_b(aA, bA, aB, bB), "lossA": loss_choose_b(aB, bB, aA, bA),
               "credA": [stats.beta.ppf(0.025, aA, bA), stats.beta.ppf(0.975, aA, bA)]})
out["bayes"] = by

# ---- Peeking: simulate K equally spaced looks under H0 and check Armitage et al. (1969)
rng = np.random.default_rng(7)
sims = 200_000
peek = []
for K in [1, 2, 3, 5, 10, 20]:
    inc = rng.standard_normal((sims, K))
    s = np.cumsum(inc, axis=1)
    z = s / np.sqrt(np.arange(1, K + 1))
    fpr = np.mean(np.any(np.abs(z) > 1.959963984540054, axis=1))
    peek.append({"looks": K, "fpr_sim": float(fpr), "se": float(np.sqrt(fpr * (1 - fpr) / sims))})
out["peekingSimulation"] = peek

print(json.dumps(out, indent=1, default=float))
