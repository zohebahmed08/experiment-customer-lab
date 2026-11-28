# Experiment & Customer Lab

**A/B test analysis and RFM customer segmentation that turn statistics into marketing decisions. Runs entirely in the browser.**

🔗 **Live app:** https://experiment-customer-lab.netlify.app

![A/B Test Analyzer](docs/screenshots/ab-winner.png)

---

## The problem

Marketing teams run experiments and CRM campaigns all the time, but two decisions often go wrong:

1. **"Did the test win?"** Teams stop tests early when the dashboard turns green, ignore broken traffic splits, and confuse statistical significance with business value. As a result, many reported "wins" are noise.
2. **"Who should we target, and with what?"** Customer lists get blasted with the same discount, which subsidises loyal buyers who would have purchased anyway and wastes spend on customers who are gone.

This app addresses both. Every output ends in a **Recommendation** panel that states a decision, the reasoning, and the money involved.

## What it does

### Tab 1: A/B Test Analyzer
| Feature | Details |
|---|---|
| **Pre-test planner** | Sample size per variant from baseline rate, MDE (relative or absolute), α and power, plus test duration from daily traffic, rounded up to full weeks |
| **Frequentist result** | Two-proportion z-test, two-sided p-value, Wald 95% CI for the difference, relative lift with a log-ratio CI, and Fisher's exact p-value for small samples |
| **Bayesian result** | Beta-Binomial posteriors, **exact** P(B > A), exact expected loss for each choice, credible intervals, and a posterior density chart |
| **Revenue mode** | Revenue per visitor with **Welch's t-test**, a skewness and zero-inflation warning, and a buyer spend histogram |
| **Peeking warning** | Triggered when the observed sample is below the planned sample, with a table showing how the false-positive rate grows with repeated looks |
| **SRM check** | χ² test of the traffic split; a mismatch (p < 0.001) overrides the verdict |
| **Verdict** | **Ship B / Keep A / Keep testing**, with reasons plus monthly and annual incremental revenue (with a 95% range) |

### Tab 2: RFM Segmentation
| Feature | Details |
|---|---|
| **Input** | Transaction CSV (`customer_id, date, amount`, optional `invoice`). UCI Online Retail columns (`CustomerID, InvoiceDate, InvoiceNo, Quantity × UnitPrice`) are detected automatically |
| **Cleaning report** | Counts of dropped rows: duplicates, missing or invalid dates, missing IDs, non-numeric amounts, returns. Day-first vs month-first dates are inferred |
| **Scoring** | Recency, Frequency and Monetary, scored 1–5 by **tie-safe quintiles**, with a configurable snapshot date |
| **Segments** | 10 named segments on an R × F grid (or R × average(F, M)); the mapping rules are shown in the UI |
| **Visuals** | Segment sizes, revenue share by segment, RFM scatter, and an R × F heatmap |
| **Playbook** | For each segment: campaign, channel, offer type and KPI, each with the marketing reasoning |
| **Export** | Segmented customers as CSV |

### Tab 3: Methodology & Limitations
Formulas, assumptions (independence, fixed horizon, novelty effects, SRM, heavy tails), RFM caveats, references, and a **live validation table** that re-runs reference checks in your browser.

## How to use

1. Open the [live app](https://experiment-customer-lab.netlify.app).
2. **A/B tab:** set the planner inputs → pick a scenario and click **Load synthetic sample**, or **Upload CSV** → read the Recommendation panel.
   - Accepted CSVs: `variant,visitors,conversions` (summary) · `variant,converted` (one row per visitor, 0/1) · `variant,revenue` (revenue mode). Use the **CSV template** button to get an example.
3. **RFM tab:** click **Load synthetic sample** or upload transactions → set the snapshot date → review segments → **Export**.
4. Example files are in [`public/sample-data/`](public/sample-data/).

### Run locally
```bash
npm install
npm run dev      # http://localhost:5173
npm test         # 123 unit tests
npm run build    # static build to dist/
```

## Method

| Calculation | Implementation | Verified against |
|---|---|---|
| Sample size (proportions) | Closed form of the equation solved by R `power.prop.test` (Fleiss et al., no continuity correction) | R docs: `power.prop.test(p1=.5, p2=.75, power=.9)` ⇒ **n = 76.7** ✔, `power = 0.740` at n = 50 ✔; SciPy root-solve on 5 more cases |
| Sample size (means) | Normal approximation | statsmodels `tt_ind_solve_power`: our n is ≤ 1 visitor + 1% smaller (documented, tested) |
| z-test, Wald CI, log-ratio CI | Pooled SE for z, unpooled for the CI | statsmodels `proportions_ztest`, `confint_proportions_2indep` (5 cases, p to 1e-7 relative error) |
| Fisher's exact | Hypergeometric enumeration | `scipy.stats.fisher_exact` (10 cases) |
| Welch's t-test | Welch–Satterthwaite df; t CDF via regularised incomplete beta | R docs: `t.test(extra ~ group, data = sleep)` ⇒ t = −1.8608, df = 17.776, p = 0.07939 ✔; SciPy `ttest_ind_from_stats` |
| SRM | χ² goodness of fit, 1 df | `scipy.stats.chisquare` |
| P(B > A) | Evan Miller's exact closed-form sum | SciPy numerical integration (to 1e-8) |
| Expected loss | Exact identity E[max(A−B,0)] = E[A]·P(A′>B) − E[B]·P(A>B′) | SciPy numerical integration (to 1e-9) |
| Normal, t, β, χ² distributions | Lanczos log-gamma, continued fractions, Acklam + Halley | SciPy (to ~1e-9 or better) |
| Peeking false-positive table | Armitage, McPherson & Rowe (1969) | Our own 200,000-run simulation agrees to within simulation error |
| Quintile scores | `⌊5·(# strictly worse)/N⌋ + 1` | Hand-worked cases, pandas `rank(method="min")` convention |

Reference values are generated by [`scripts/reference_values.py`](scripts/reference_values.py) (SciPy 1.18, statsmodels 0.15) and stored in [`tests/reference_values.json`](tests/reference_values.json). R values are quoted from the official R documentation.

### Test results
```
Test Files  2 passed (2)
     Tests  123 passed (123)
```
The full list is in [`docs/test-results.txt`](docs/test-results.txt). To check that the tests are sensitive, I injected two small errors (changed the pooled-rate denominator from 2 to 2.02, and multiplied the p-value by 1.001); **11 tests failed**, as they should.

Edge cases covered: zero conversions in one or both arms, 100% conversion, conversions > visitors, non-integer counts, tiny samples (small-sample warning plus Fisher), zero-variance revenue, missing dates, duplicate rows, returns, impossible dates (31 Feb), day-first dates, transactions after the snapshot, and heavy ties in Frequency.

## Limitations

These are also shown in the app.

- **Fixed-horizon tests only.** The p-values are valid at the planned sample size. There is no sequential testing (O'Brien–Fleming, mSPRT), and Bayesian P(B > A) is *not* a safe stopping rule either.
- **Assumes independent visitors.** Analysing sessions or pageviews when you randomised users understates uncertainty.
- **Two variants only.** There is no multiple-comparison correction for A/B/n tests or for multiple metrics.
- **Novelty effects.** Short-run lifts often fade, and the annualised impact assumes they persist.
- **Revenue is heavy-tailed.** Welch's test relies on the CLT; the app warns when skew is high, but it does not cap outliers or bootstrap.
- **The sample size for means is a normal approximation** (slightly optimistic for small n).
- **RFM is relative and descriptive.** Quintiles rank customers against each other, the cut-offs are arbitrary, lifetime monetary value favours tenure, and RFM does not predict churn or CLV (see BG/NBD for that). Measure campaigns with hold-out groups.
- **Duplicate removal without an invoice ID** can drop genuine identical same-day purchases (this can be turned off).

## Data

> ⚠️ **All bundled data is SYNTHETIC.** It is generated from fixed random seeds in [`src/data/synthetic.js`](src/data/synthetic.js) and does not represent real customers or real experiments.

- **A/B scenarios:** hand-chosen counts illustrating a clear winner, a null result, peeking, SRM and a tiny sample.
- **Revenue sample:** 30,000 visitors per arm, zero-inflated lognormal spend.
- **RFM sample:** 2,000 customers over 2023–2024: lognormal purchase rates, exponential active lifetimes, lognormal order values. 12 duplicates and 6 missing dates are planted deliberately to exercise the cleaning step.
- **Real-data option:** [UCI Online Retail](https://archive.ics.uci.edu/dataset/352/online+retail) (Chen, 2015), a UK online retailer, 2010–2011. Download it, save the sheet as CSV, and upload it in the RFM tab.

## Screenshots

| | |
|---|---|
| **A/B: clear winner with business impact** ![](docs/screenshots/ab-winner.png) | **A/B: peeking warning on an underpowered test** ![](docs/screenshots/ab-peeking.png) |
| **A/B: revenue per visitor (Welch)** ![](docs/screenshots/ab-revenue.png) | **RFM segmentation and playbook** ![](docs/screenshots/rfm.png) |
| **Methodology with live validation** ![](docs/screenshots/method.png) | **Mobile** ![](docs/screenshots/mobile-ab.png) |

## Tech
Vanilla JavaScript + [Vite](https://vitejs.dev), [Chart.js](https://www.chartjs.org), [PapaParse](https://www.papaparse.com), and [Vitest](https://vitest.dev). All statistical functions are written from scratch (no stats library) so they can be read and tested directly. There is no backend, no API keys, and no tracking; uploaded files never leave the browser. Deployed on Netlify.

## References
- Armitage, McPherson & Rowe (1969). Repeated significance tests on accumulating data. *JRSS A* 132(2).
- Fleiss, Levin & Paik (2003). *Statistical Methods for Rates and Proportions*, 3rd ed.
- Kohavi, Tang & Xu (2020). *Trustworthy Online Controlled Experiments*. Cambridge University Press.
- Miller, E. Formulas for Bayesian A/B testing. evanmiller.org.
- Chen, D. (2015). Online Retail. UCI Machine Learning Repository.

## License
MIT
