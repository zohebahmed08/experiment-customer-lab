import {
  sampleSizeProportions, sampleSizeMeans, durationDays, validateCounts, twoProportionZTest, fisherExact,
  welchTTest, summarize, srmCheck, bayesianAB, PEEKING_FPR, businessImpact, decideVerdict, decideVerdictMeans, fmtP,
} from '../stats/abtest.js';
import { betaPdf } from '../stats/dist.js';
import { AB_SCENARIOS, syntheticRevenue } from '../data/synthetic.js';
import {
  $, esc, fmtInt, fmtMoney, fmtPct, fmtSignedPct, fmtPP, parseCSVFile, downloadText, rowsToCSV, debounce, makeChart, num,
} from './util.js';

const state = {
  mode: 'conv',
  synthetic: false,
  syntheticLabel: '',
  revDetail: null, // zero-share etc. when revenue loaded from raw rows
  csvNote: '',
};

export function mountAB(root) {
  root.innerHTML = `
  <h2>A/B Test Analyzer</h2>
  <p class="lede">Plan the test, then read the result two ways — a frequentist significance test and a Bayesian posterior — and get a plain-English ship decision with its business impact.</p>

  <div class="row" style="margin-bottom:12px">
    <span class="small muted" id="mode-label">Metric:</span>
    <div class="seg" role="group" aria-labelledby="mode-label">
      <button type="button" data-mode="conv" aria-pressed="true">Conversion rate</button>
      <button type="button" data-mode="rev" aria-pressed="false">Revenue per visitor</button>
    </div>
  </div>

  <div class="section-title"><h3><span class="step">1</span>Pre-test planner</h3><span class="small muted">Set this <em>before</em> the test starts — it fixes the stopping point.</span></div>
  <div class="card">
    <div class="field-grid" id="planner-conv">
      <div><label for="pl-base">Baseline conversion rate <span class="hint">%</span></label><input id="pl-base" type="number" step="0.1" min="0.01" max="99" value="5"></div>
      <div><label for="pl-mdetype">MDE type</label><select id="pl-mdetype"><option value="rel">Relative lift (%)</option><option value="abs">Absolute (pp)</option></select></div>
      <div><label for="pl-mde">Minimum detectable effect</label><input id="pl-mde" type="number" step="0.1" value="10"></div>
    </div>
    <div class="field-grid" id="planner-rev" hidden>
      <div><label for="pl-rmean">Baseline revenue / visitor <span class="hint">$</span></label><input id="pl-rmean" type="number" step="0.01" value="2.75"></div>
      <div><label for="pl-rsd">Std. dev. per visitor <span class="hint">$</span></label><input id="pl-rsd" type="number" step="0.01" value="15"></div>
      <div><label for="pl-rmde">MDE <span class="hint">$ per visitor</span></label><input id="pl-rmde" type="number" step="0.01" value="0.35"></div>
    </div>
    <div class="field-grid" style="margin-top:12px">
      <div><label for="pl-alpha">Significance level α</label><select id="pl-alpha"><option value="0.01">0.01</option><option value="0.05" selected>0.05</option><option value="0.1">0.10</option></select></div>
      <div><label for="pl-power">Power (1 − β)</label><select id="pl-power"><option value="0.8" selected>80%</option><option value="0.85">85%</option><option value="0.9">90%</option><option value="0.95">95%</option></select></div>
      <div><label for="pl-daily">Daily eligible visitors</label><input id="pl-daily" type="number" min="1" step="100" value="5000"></div>
      <div><label for="pl-alloc">Traffic in test <span class="hint">%</span></label><input id="pl-alloc" type="number" min="1" max="100" value="100"></div>
    </div>
    <div id="planner-out" style="margin-top:16px" aria-live="polite"></div>
  </div>

  <div class="section-title"><h3><span class="step">2</span>Test data</h3>
    <div class="row">
      <label class="sr-only" for="scenario">Sample scenario</label>
      <select id="scenario" style="width:auto"></select>
      <button class="btn" id="load-sample" type="button">Load synthetic sample</button>
      <label class="btn secondary file-btn">Upload CSV<input type="file" id="ab-csv" accept=".csv,text/csv"></label>
      <button class="btn secondary" id="ab-template" type="button">CSV template</button>
    </div>
  </div>
  <div class="card stack">
    <div id="ab-banner"></div>
    <div class="field-grid" id="data-conv">
      <div><label for="nA"><span class="swatch" style="background:var(--series-a)"></span>Visitors A (control)</label><input id="nA" type="number" min="0" step="1"></div>
      <div><label for="cA">Conversions A</label><input id="cA" type="number" min="0" step="1"></div>
      <div><label for="nB"><span class="swatch" style="background:var(--series-b)"></span>Visitors B (variant)</label><input id="nB" type="number" min="0" step="1"></div>
      <div><label for="cB">Conversions B</label><input id="cB" type="number" min="0" step="1"></div>
    </div>
    <div class="field-grid" id="data-rev" hidden>
      <div><label for="rnA"><span class="swatch" style="background:var(--series-a)"></span>Visitors A</label><input id="rnA" type="number" min="0" step="1"></div>
      <div><label for="rmA">Mean revenue A <span class="hint">$</span></label><input id="rmA" type="number" step="0.01"></div>
      <div><label for="rsA">Std. dev. A</label><input id="rsA" type="number" step="0.01" min="0"></div>
      <div><label for="rnB"><span class="swatch" style="background:var(--series-b)"></span>Visitors B</label><input id="rnB" type="number" min="0" step="1"></div>
      <div><label for="rmB">Mean revenue B <span class="hint">$</span></label><input id="rmB" type="number" step="0.01"></div>
      <div><label for="rsB">Std. dev. B</label><input id="rsB" type="number" step="0.01" min="0"></div>
    </div>
    <details>
      <summary>Settings: expected split, prior, business inputs</summary>
      <div class="field-grid" style="margin-top:12px">
        <div><label for="split">Expected share in A <span class="hint">% (for SRM check)</span></label><input id="split" type="number" min="1" max="99" value="50"></div>
        <div><label for="prior">Bayesian prior <span class="hint">Beta(α, β)</span></label><select id="prior"><option value="1,1" selected>Beta(1, 1) — uniform</option><option value="2,2">Beta(2, 2)</option><option value="1,19">Beta(1, 19) — weak, centred ~5%</option></select></div>
        <div><label for="usePlan" class="check" style="margin-top:22px"><input id="usePlan" type="checkbox" checked> Use planner sample size as stopping point</label></div>
      </div>
    </details>
    <div class="field-grid">
      <div><label for="monthly">Monthly visitors affected</label><input id="monthly" type="number" min="0" step="1000" value="150000"></div>
      <div id="vpc-wrap"><label for="vpc">Value per conversion <span class="hint">$ (margin, ideally)</span></label><input id="vpc" type="number" min="0" step="1" value="60"></div>
    </div>
    <div id="input-errors" aria-live="polite"></div>
  </div>

  <div class="section-title"><h3><span class="step">3</span>Recommendation</h3></div>
  <div id="ab-results" aria-live="polite"></div>
  `;

  const scen = $('#scenario', root);
  scen.innerHTML = Object.entries(AB_SCENARIOS).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join('');

  root.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => setMode(root, b.dataset.mode)));
  $('#load-sample', root).addEventListener('click', () => loadSample(root));
  $('#ab-csv', root).addEventListener('change', (e) => handleCSV(root, e.target.files[0]).finally(() => { e.target.value = ''; }));
  $('#ab-template', root).addEventListener('click', () => {
    if (state.mode === 'conv') downloadText('ab_template_conversion.csv', 'variant,visitors,conversions\nA,10000,500\nB,10000,560\n');
    else downloadText('ab_template_revenue.csv', 'variant,revenue\nA,0\nA,54.20\nB,0\nB,0\nB,61.75\n');
  });

  const recompute = debounce(() => compute(root), 120);
  root.addEventListener('input', (e) => {
    if (['nA', 'cA', 'nB', 'cB', 'rnA', 'rmA', 'rsA', 'rnB', 'rmB', 'rsB'].includes(e.target.id)) { state.synthetic = false; state.revDetail = null; state.csvNote = ''; }
    recompute();
  });
  root.addEventListener('change', recompute);

  loadSample(root); // start with the default synthetic scenario so the page is never empty
}

function setMode(root, mode) {
  state.mode = mode;
  root.querySelectorAll('[data-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
  $('#planner-conv', root).hidden = mode !== 'conv';
  $('#planner-rev', root).hidden = mode !== 'rev';
  $('#data-conv', root).hidden = mode !== 'conv';
  $('#data-rev', root).hidden = mode !== 'rev';
  $('#vpc-wrap', root).hidden = mode !== 'conv';
  $('#scenario', root).hidden = mode !== 'conv';
  $('#load-sample', root).textContent = mode === 'conv' ? 'Load synthetic sample' : 'Load synthetic revenue sample';
  loadSample(root);
}

function loadSample(root) {
  if (state.mode === 'conv') {
    const s = AB_SCENARIOS[$('#scenario', root).value];
    for (const k of ['nA', 'cA', 'nB', 'cB']) $(`#${k}`, root).value = s[k];
    state.syntheticLabel = s.label;
  } else {
    const rows = syntheticRevenue();
    applyRevenueRows(root, rows);
    state.syntheticLabel = 'Zero-inflated revenue, 30,000 visitors per arm';
  }
  state.synthetic = true;
  state.csvNote = '';
  compute(root);
}

function applyRevenueRows(root, rows) {
  const g = { A: [], B: [] };
  for (const r of rows) { const v = String(r.variant ?? '').trim().toUpperCase(); const x = Number(r.revenue); if ((v === 'A' || v === 'B') && Number.isFinite(x)) g[v].push(x); }
  const a = summarize(g.A), b = summarize(g.B);
  $('#rnA', root).value = a.n; $('#rmA', root).value = a.mean.toFixed(4); $('#rsA', root).value = a.sd.toFixed(4);
  $('#rnB', root).value = b.n; $('#rmB', root).value = b.mean.toFixed(4); $('#rsB', root).value = b.sd.toFixed(4);
  const skew = (vals, s) => { let m3 = 0; for (const v of vals) m3 += (v - s.mean) ** 3; return m3 / vals.length / s.sd ** 3; };
  state.revDetail = { zeroA: a.zeroShare, zeroB: b.zeroShare, skewA: skew(g.A, a), skewB: skew(g.B, b), rawA: g.A, rawB: g.B };
  return { a, b };
}

async function handleCSV(root, file) {
  if (!file) return;
  const errBox = $('#input-errors', root);
  try {
    const { rows, fields } = await parseCSVFile(file);
    const f = fields.map((x) => x.trim().toLowerCase());
    const col = (name) => fields[f.indexOf(name)];
    if (!f.includes('variant')) throw new Error('CSV needs a "variant" column with values A and B.');
    if (state.mode === 'conv') {
      if (f.includes('visitors') && f.includes('conversions')) {
        const get = (v) => rows.find((r) => String(r[col('variant')]).trim().toUpperCase() === v);
        const A = get('A'), B = get('B');
        if (!A || !B) throw new Error('Could not find rows for both variant A and variant B.');
        $('#nA', root).value = Number(A[col('visitors')]); $('#cA', root).value = Number(A[col('conversions')]);
        $('#nB', root).value = Number(B[col('visitors')]); $('#cB', root).value = Number(B[col('conversions')]);
        state.csvNote = `Loaded summary rows from ${file.name}.`;
      } else if (f.includes('converted')) {
        const agg = { A: [0, 0], B: [0, 0] }; let skipped = 0;
        for (const r of rows) {
          const v = String(r[col('variant')]).trim().toUpperCase(); const c = Number(r[col('converted')]);
          if (!(v in agg) || !(c === 0 || c === 1)) { skipped++; continue; }
          agg[v][0]++; agg[v][1] += c;
        }
        $('#nA', root).value = agg.A[0]; $('#cA', root).value = agg.A[1]; $('#nB', root).value = agg.B[0]; $('#cB', root).value = agg.B[1];
        state.csvNote = `Aggregated ${fmtInt(rows.length - skipped)} visitor rows from ${file.name}${skipped ? `; skipped ${fmtInt(skipped)} rows with an unknown variant or a non-0/1 "converted" value` : ''}.`;
      } else throw new Error('Expected columns variant,visitors,conversions (summary) or variant,converted (one row per visitor, 0/1).');
    } else {
      if (!f.includes('revenue')) throw new Error('Expected columns variant,revenue (one row per visitor, 0 for non-buyers).');
      const mapped = rows.map((r) => ({ variant: r[col('variant')], revenue: r[col('revenue')] }));
      const bad = mapped.filter((r) => !Number.isFinite(Number(r.revenue)) || String(r.revenue).trim() === '').length;
      applyRevenueRows(root, mapped);
      state.csvNote = `Loaded per-visitor revenue from ${file.name}${bad ? `; skipped ${fmtInt(bad)} rows with missing or non-numeric revenue` : ''}.`;
    }
    state.synthetic = false;
    errBox.innerHTML = '';
    compute(root);
  } catch (e) {
    errBox.innerHTML = `<div class="banner bad"><span class="ico">!</span><span>${esc(e.message)}</span></div>`;
  }
}

function readPlanner(root) {
  const alpha = num($('#pl-alpha', root).value), power = num($('#pl-power', root).value);
  const daily = num($('#pl-daily', root).value), alloc = num($('#pl-alloc', root).value) / 100;
  try {
    let res, p1, p2;
    if (state.mode === 'conv') {
      p1 = num($('#pl-base', root).value) / 100;
      const mde = num($('#pl-mde', root).value);
      p2 = $('#pl-mdetype', root).value === 'rel' ? p1 * (1 + mde / 100) : p1 + mde / 100;
      res = sampleSizeProportions({ p1, p2, alpha, power });
    } else {
      res = sampleSizeMeans({ sd: num($('#pl-rsd', root).value), delta: num($('#pl-rmde', root).value), alpha, power });
    }
    return { ...res, p1, p2, alpha, power, dur: durationDays({ nPerVariant: res.nPerVariant, dailyTraffic: daily, allocation: alloc }) };
  } catch (e) {
    return { error: e.message, alpha };
  }
}

function renderPlanner(root, plan) {
  const out = $('#planner-out', root);
  if (plan.error) { out.innerHTML = `<div class="banner bad"><span class="ico">!</span>${esc(plan.error)}</div>`; return; }
  const d = plan.dur;
  const extra = state.mode === 'conv'
    ? `Detecting a change from ${fmtPct(plan.p1)} to ${fmtPct(plan.p2)} (${fmtPP(plan.p2 - plan.p1)}).`
    : 'Normal approximation. Revenue is heavy-tailed, so treat this as a lower bound and use the SD from your own historical data.';
  out.innerHTML = `
    <div class="grid g4">
      <div class="stat"><div class="k">Sample size per variant</div><div class="v">${fmtInt(plan.nPerVariant)}</div><div class="s">${extra}</div></div>
      <div class="stat"><div class="k">Total visitors needed</div><div class="v">${fmtInt(plan.nPerVariant * 2)}</div><div class="s">2 variants, 50/50 split</div></div>
      <div class="stat"><div class="k">Estimated duration</div><div class="v">${d ? `${d.days} days` : '—'}</div><div class="s">${d ? 'at the daily traffic entered' : 'Enter daily traffic'}</div></div>
      <div class="stat"><div class="k">Recommended run</div><div class="v">${d ? `${d.weeks} week${d.weeks > 1 ? 's' : ''}` : '—'}</div><div class="s">Round up to full weeks to cover day-of-week effects</div></div>
    </div>`;
}

function compute(root) {
  const plan = readPlanner(root);
  renderPlanner(root, plan);
  const alpha = plan.alpha ?? 0.05;
  const plannedN = $('#usePlan', root).checked && !plan.error ? plan.nPerVariant : null;
  const expectedShareA = num($('#split', root).value) / 100;
  const monthly = num($('#monthly', root).value);
  const banner = $('#ab-banner', root);
  banner.innerHTML = [
    state.synthetic ? `<div class="banner synthetic"><span class="ico">ⓘ</span><span><strong>Synthetic data</strong> — "${esc(state.syntheticLabel)}". These numbers are invented for demonstration and are not from a real experiment.</span></div>` : '',
    state.csvNote ? `<div class="banner info"><span class="ico">✓</span><span>${esc(state.csvNote)}</span></div>` : '',
  ].join('');
  if (state.mode === 'conv') computeConv(root, { plannedN, alpha, expectedShareA, monthly });
  else computeRev(root, { plannedN, alpha, expectedShareA, monthly });
}

function verdictCard(v, extraHtml = '') {
  if (extraHtml && v.verdict === 'Keep testing') {
    extraHtml = `<p class="small" style="margin:14px 0 0;color:var(--warn)"><strong>Interim estimate only.</strong> Early effect sizes are noisy and, if selected for looking good, systematically too large (the "winner's curse"). Do not put these figures in a business case yet.</p>${extraHtml}`;
  }
  return `<div class="card reco ${v.tone}">
    <div class="kicker">Recommendation</div>
    <div class="verdict"><span class="pill ${v.tone}">${v.tone === 'good' ? '✓' : v.tone === 'danger' ? '✕' : v.tone === 'warn' ? '⏸' : '•'} ${esc(v.verdict)}</span><strong>${esc(v.headline)}</strong></div>
    <ul>${v.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
    ${extraHtml}
  </div>`;
}

function peekingCard(nA, nB, plannedN) {
  if (!plannedN || Math.min(nA, nB) >= plannedN) return '';
  const pct = (Math.min(nA, nB) / plannedN) * 100;
  return `<div class="banner warn" role="alert"><span class="ico">⚠</span><div>
    <strong>Peeking warning: ${fmtInt(Math.min(nA, nB))} of ${fmtInt(plannedN)} planned visitors per variant (${pct.toFixed(0)}%).</strong>
    A p-value is only valid at the sample size fixed in advance. If you check repeatedly and stop the first time p &lt; 0.05, random noise will eventually cross the line.
    With a true effect of zero, the chance of a false "winner" grows with the number of looks:
    <div class="table-wrap" style="margin-top:6px"><table style="max-width:520px"><thead><tr><th>Looks at the data</th>${PEEKING_FPR.slice(0, 7).map((r) => `<th class="num">${r.looks}</th>`).join('')}</tr></thead>
    <tbody><tr><td>False-positive rate</td>${PEEKING_FPR.slice(0, 7).map((r) => `<td class="num">${(r.fpr * 100).toFixed(1)}%</td>`).join('')}</tr></tbody></table></div>
    <span class="small">Source: Armitage, McPherson &amp; Rowe (1969); reproduced by our own 200,000-run simulation (see Methodology). If you need to monitor continuously, use a sequential method (e.g. group-sequential boundaries or always-valid p-values) — not this fixed-horizon test.</span>
  </div></div>`;
}

function srmCard(srm) {
  const cls = srm.mismatch ? 'bad' : 'good';
  return `<div class="banner ${cls}"><span class="ico">${srm.mismatch ? '✕' : '✓'}</span><span><strong>Sample ratio check:</strong>
  observed split ${fmtPct(srm.observedShareA)} / ${fmtPct(1 - srm.observedShareA)} vs. expected ${fmtPct(srm.expectedShareA, 0)} / ${fmtPct(1 - srm.expectedShareA, 0)};
  χ² = ${srm.chi2.toFixed(2)}, p = ${fmtP(srm.pValue)}.
  ${srm.mismatch ? 'p &lt; 0.001 — the assignment is likely broken. Do not interpret the lift until the cause is found.' : 'No evidence of a mismatch (threshold p &lt; 0.001).'}</span></div>`;
}

function computeConv(root, { plannedN, alpha, expectedShareA, monthly }) {
  const nA = num($('#nA', root).value), cA = num($('#cA', root).value), nB = num($('#nB', root).value), cB = num($('#cB', root).value);
  const res = $('#ab-results', root);
  const errs = validateCounts({ nA, cA, nB, cB });
  if (!(expectedShareA > 0 && expectedShareA < 1)) errs.push('Expected share in A must be between 1% and 99%.');
  $('#input-errors', root).innerHTML = errs.length ? `<div class="banner bad"><span class="ico">!</span><ul class="errors">${errs.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></div>` : '';
  if (errs.length) { res.innerHTML = '<div class="card muted">Fix the inputs above to see results.</div>'; return; }

  const freq = twoProportionZTest({ nA, cA, nB, cB, alpha });
  const fisher = fisherExact({ nA, cA, nB, cB });
  const prior = $('#prior', root).value.split(',').map(Number);
  const bayes = bayesianAB({ nA, cA, nB, cB, prior });
  const srm = srmCheck({ nA, nB, expectedShareA });
  const verdict = decideVerdict({ freq, bayes, srm, plannedN, nA, nB, alpha });
  const vpc = num($('#vpc', root).value);
  const impact = freq.valid ? businessImpact({ diff: freq.diff, ci: freq.ciDiff, monthlyVisitors: monthly, valuePerConversion: vpc }) : null;

  const impactHtml = impact ? `<div class="grid g3" style="margin-top:14px">
      <div class="stat"><div class="k">Est. incremental revenue / month</div><div class="v">${fmtMoney(impact.monthly)}</div><div class="s">${fmtInt(monthly)} visitors × ${fmtPP(freq.diff)} × ${fmtMoney(vpc)}</div></div>
      <div class="stat"><div class="k">95% range / month</div><div class="v" style="font-size:1.05rem">${fmtMoney(impact.monthlyLow)} to ${fmtMoney(impact.monthlyHigh)}</div><div class="s">From the CI of the difference</div></div>
      <div class="stat"><div class="k">Annualised (point estimate)</div><div class="v">${fmtMoney(impact.annual)}</div><div class="s">Assumes the effect persists (novelty effects often fade)</div></div>
    </div>` : '';

  const freqRows = freq.valid ? `
      <tr><td>Conversion rate A / B</td><td class="num">${fmtPct(freq.pA)} / ${fmtPct(freq.pB)}</td></tr>
      <tr><td>Absolute difference (B − A)</td><td class="num">${fmtPP(freq.diff, 3)}</td></tr>
      <tr><td>95% CI for difference (Wald)</td><td class="num">${fmtPP(freq.ciDiff[0], 3)} to ${fmtPP(freq.ciDiff[1], 3)}</td></tr>
      <tr><td>Relative lift</td><td class="num">${freq.relLift == null ? '—' : fmtSignedPct(freq.relLift)}</td></tr>
      <tr><td>95% CI for relative lift (log ratio)</td><td class="num">${freq.ciRelLift ? `${fmtSignedPct(freq.ciRelLift[0])} to ${fmtSignedPct(freq.ciRelLift[1])}` : '—'}</td></tr>
      <tr><td>z statistic (pooled SE)</td><td class="num">${freq.z.toFixed(3)}</td></tr>
      <tr><td><strong>p-value (two-sided)</strong></td><td class="num"><strong>${fmtP(freq.pValue)}</strong></td></tr>
      <tr><td>Fisher's exact p-value</td><td class="num">${fmtP(fisher.pValue)}</td></tr>` : `<tr><td colspan="2">${esc(freq.reason)}</td></tr>`;

  res.innerHTML = `
    <div class="stack">
      ${verdictCard(verdict, impactHtml)}
      ${peekingCard(nA, nB, plannedN)}
      ${srmCard(srm)}
      ${freq.warnings?.length ? `<div class="banner warn"><span class="ico">⚠</span><ul class="errors">${freq.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>` : ''}
      <div class="grid g2">
        <div class="card"><h3>Frequentist: two-proportion z-test</h3>
          <div class="table-wrap"><table><tbody>${freqRows}</tbody></table></div>
          <p class="small muted" style="margin-bottom:0">Significant at α = ${alpha}? <strong>${freq.valid ? (freq.pValue < alpha ? 'Yes' : 'No') : '—'}</strong>. The p-value is the probability of a difference at least this large <em>if there were truly no difference</em>. It is not the probability that B is better.</p>
        </div>
        <div class="card"><h3>Bayesian: Beta-Binomial</h3>
          <div class="table-wrap"><table><tbody>
            <tr><td><strong>P(B beats A)</strong></td><td class="num"><strong>${(bayes.pBbeatsA * 100).toFixed(2)}%</strong></td></tr>
            <tr><td>Expected loss if we ship B</td><td class="num">${fmtPP(bayes.expectedLossChooseB, 4)}</td></tr>
            <tr><td>Expected loss if we keep A</td><td class="num">${fmtPP(bayes.expectedLossChooseA, 4)}</td></tr>
            <tr><td>95% credible interval, A</td><td class="num">${fmtPct(bayes.credA[0])} – ${fmtPct(bayes.credA[1])}</td></tr>
            <tr><td>95% credible interval, B</td><td class="num">${fmtPct(bayes.credB[0])} – ${fmtPct(bayes.credB[1])}</td></tr>
            <tr><td>95% credible interval, B − A</td><td class="num">${fmtPP(bayes.credDiff[0], 3)} to ${fmtPP(bayes.credDiff[1], 3)}</td></tr>
            <tr><td>95% credible interval, relative lift</td><td class="num">${fmtSignedPct(bayes.credRelLift[0])} to ${fmtSignedPct(bayes.credRelLift[1])}</td></tr>
          </tbody></table></div>
          <p class="small muted" style="margin-bottom:0">Prior Beta(${prior.join(', ')}). P(B beats A) and expected loss are exact closed forms; the B − A and lift intervals use ${fmtInt(bayes.mcDraws)} seeded Monte Carlo draws.</p>
        </div>
      </div>
      <div class="card"><h3>Posterior distributions of the conversion rate</h3>
        <div class="chart-box"><canvas id="post-chart" role="img" aria-label="Posterior density curves for variants A and B"></canvas></div>
        <p class="small muted" style="margin-bottom:0">Each curve shows where the true conversion rate plausibly lies, given the data and prior. The more the curves overlap, the less certain the winner.
        A: mean ${fmtPct(bayes.meanA, 3)}; B: mean ${fmtPct(bayes.meanB, 3)}.</p>
      </div>
    </div>`;
  drawPosterior($('#post-chart', res), bayes);
}

function drawPosterior(canvas, bayes) {
  const [aA, bA] = bayes.posteriorA, [aB, bB] = bayes.posteriorB;
  const sd = (a, b) => Math.sqrt((a * b) / ((a + b) ** 2 * (a + b + 1)));
  const lo = Math.max(0, Math.min(bayes.meanA - 5 * sd(aA, bA), bayes.meanB - 5 * sd(aB, bB)));
  const hi = Math.min(1, Math.max(bayes.meanA + 5 * sd(aA, bA), bayes.meanB + 5 * sd(aB, bB)));
  const xs = Array.from({ length: 301 }, (_, i) => lo + ((hi - lo) * i) / 300);
  const pts = (a, b) => xs.map((x) => ({ x: x * 100, y: betaPdf(Math.min(Math.max(x, 1e-12), 1 - 1e-12), a, b) / 100 }));
  makeChart(canvas, {
    type: 'line',
    data: { datasets: [
      { label: 'A (control)', data: pts(aA, bA), borderColor: '#257de0', backgroundColor: 'rgba(37,125,224,0.12)', fill: true, borderWidth: 2, pointRadius: 0, tension: 0.2 },
      { label: 'B (variant)', data: pts(aB, bB), borderColor: '#f47230', backgroundColor: 'rgba(244,114,48,0.12)', fill: true, borderWidth: 2, pointRadius: 0, tension: 0.2, borderDash: [6, 3] },
    ] },
    options: {
      responsive: true, maintainAspectRatio: false, parsing: false,
      interaction: { mode: 'index', intersect: false },
      scales: {
        x: { type: 'linear', title: { display: true, text: 'Conversion rate (%)' }, ticks: { callback: (v) => `${Number(v).toFixed(2)}%` }, grid: { display: false } },
        y: { title: { display: true, text: 'Density' }, beginAtZero: true, ticks: { display: false } },
      },
      plugins: {
        legend: { position: 'top', align: 'start' },
        tooltip: { callbacks: { title: (it) => `Rate ${Number(it[0].parsed.x).toFixed(3)}%`, label: (it) => `${it.dataset.label}: density ${it.parsed.y.toFixed(2)}` } },
      },
    },
  });
}

function computeRev(root, { plannedN, alpha, expectedShareA, monthly }) {
  const g = (id) => num($(`#${id}`, root).value);
  const nA = g('rnA'), meanA = g('rmA'), sdA = g('rsA'), nB = g('rnB'), meanB = g('rmB'), sdB = g('rsB');
  const res = $('#ab-results', root);
  const errs = [];
  if (![nA, nB].every((n) => Number.isInteger(n) && n >= 2)) errs.push('Visitors in each variant must be whole numbers ≥ 2.');
  if (![meanA, meanB].every(Number.isFinite)) errs.push('Enter mean revenue for both variants.');
  if (![sdA, sdB].every((s) => Number.isFinite(s) && s >= 0)) errs.push('Standard deviations must be ≥ 0.');
  $('#input-errors', root).innerHTML = errs.length ? `<div class="banner bad"><span class="ico">!</span><ul class="errors">${errs.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></div>` : '';
  if (errs.length) { res.innerHTML = '<div class="card muted">Fix the inputs above to see results.</div>'; return; }

  const welch = welchTTest({ meanA, sdA, nA, meanB, sdB, nB, alpha });
  const srm = srmCheck({ nA, nB, expectedShareA });
  const verdict = decideVerdictMeans({ welch, srm, plannedN, nA, nB, alpha, unit: '$' });
  const impact = welch.valid ? businessImpact({ diff: welch.diff, ci: welch.ciDiff, monthlyVisitors: monthly, valuePerConversion: 1 }) : null;
  const d = state.revDetail;
  const tailWarn = d && (d.skewA > 3 || d.skewB > 3 || d.zeroA > 0.8)
    ? `<div class="banner warn"><span class="ico">⚠</span><span><strong>Heavy-tailed metric.</strong> ${fmtPct(d.zeroA, 1)} (A) and ${fmtPct(d.zeroB, 1)} (B) of visitors spent nothing; skewness ≈ ${d.skewA.toFixed(1)} / ${d.skewB.toFixed(1)}.
      Welch's t-test relies on the central limit theorem. It is usually fine at thousands of visitors per arm, but a few very large orders can swing the result. Consider capping outliers (e.g. at the 99th percentile) and checking that the conclusion holds.</span></div>` : '';
  const impactHtml = impact ? `<div class="grid g3" style="margin-top:14px">
      <div class="stat"><div class="k">Est. incremental revenue / month</div><div class="v">${fmtMoney(impact.monthly)}</div><div class="s">${fmtInt(monthly)} visitors × ${fmtMoney(welch.diff, '$', 3)}</div></div>
      <div class="stat"><div class="k">95% range / month</div><div class="v" style="font-size:1.05rem">${fmtMoney(impact.monthlyLow)} to ${fmtMoney(impact.monthlyHigh)}</div><div class="s">From the Welch CI</div></div>
      <div class="stat"><div class="k">Annualised (point estimate)</div><div class="v">${fmtMoney(impact.annual)}</div><div class="s">Assumes the effect persists</div></div></div>` : '';

  res.innerHTML = `<div class="stack">
    ${verdictCard(verdict, impactHtml)}
    ${peekingCard(nA, nB, plannedN)}
    ${srmCard(srm)}
    ${tailWarn}
    <div class="grid g2">
      <div class="card"><h3>Welch's t-test (unequal variances)</h3>
        <div class="table-wrap"><table><tbody>${welch.valid ? `
          <tr><td>Mean revenue / visitor A / B</td><td class="num">${fmtMoney(meanA, '$', 3)} / ${fmtMoney(meanB, '$', 3)}</td></tr>
          <tr><td>Difference (B − A)</td><td class="num">${fmtMoney(welch.diff, '$', 3)}</td></tr>
          <tr><td>95% CI for difference</td><td class="num">${fmtMoney(welch.ciDiff[0], '$', 3)} to ${fmtMoney(welch.ciDiff[1], '$', 3)}</td></tr>
          <tr><td>Relative lift</td><td class="num">${welch.relLift == null ? '—' : fmtSignedPct(welch.relLift)}</td></tr>
          <tr><td>t statistic</td><td class="num">${welch.t.toFixed(3)}</td></tr>
          <tr><td>Welch–Satterthwaite df</td><td class="num">${welch.df.toFixed(1)}</td></tr>
          <tr><td><strong>p-value (two-sided)</strong></td><td class="num"><strong>${fmtP(welch.pValue)}</strong></td></tr>` : `<tr><td>${esc(welch.reason)}</td></tr>`}
        </tbody></table></div>
      </div>
      <div class="card"><h3>Distribution of spend (buyers only)</h3>
        ${d ? '<div class="chart-box"><canvas id="rev-chart" role="img" aria-label="Histogram of order values for buyers in A and B"></canvas></div>' : '<p class="muted">Upload per-visitor rows (variant,revenue) to see the distribution and a skewness check. With summary statistics only, the shape of the data cannot be checked.</p>'}
      </div>
    </div></div>`;
  if (d) drawRevHist($('#rev-chart', res), d);
}

function drawRevHist(canvas, d) {
  const buyersA = d.rawA.filter((v) => v > 0), buyersB = d.rawB.filter((v) => v > 0);
  const all = [...buyersA, ...buyersB].sort((a, b) => a - b);
  if (!all.length) return;
  const cap = all[Math.floor(all.length * 0.99)] || all[all.length - 1];
  const bins = 20, w = cap / bins;
  const hist = (arr) => { const h = new Array(bins).fill(0); for (const v of arr) h[Math.min(bins - 1, Math.floor(v / w))]++; return h.map((c) => c / arr.length); };
  makeChart(canvas, {
    type: 'bar',
    data: {
      labels: Array.from({ length: bins }, (_, i) => `$${(i * w).toFixed(0)}`),
      datasets: [
        { label: 'A buyers', data: hist(buyersA), backgroundColor: '#257de0', borderRadius: 2 },
        { label: 'B buyers', data: hist(buyersB), backgroundColor: '#f47230', borderRadius: 2 },
      ],
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      scales: { y: { ticks: { callback: (v) => `${(v * 100).toFixed(0)}%` }, title: { display: true, text: 'Share of buyers' } }, x: { grid: { display: false }, title: { display: true, text: 'Order value (top 1% grouped into the last bin)' } } },
      plugins: { legend: { position: 'top', align: 'start' }, tooltip: { callbacks: { label: (it) => `${it.dataset.label}: ${(it.parsed.y * 100).toFixed(1)}%` } } },
    },
  });
}

export function sampleRevenueCSV() { return rowsToCSV(syntheticRevenue()); }
