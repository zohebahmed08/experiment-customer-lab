import {
  detectColumns, cleanTransactions, computeRFM, scoreAndSegment, segmentSummary, rfHeatmap, scoreDistribution,
  toCSV, SEGMENT_RULES, segmentFor,
} from '../rfm/rfm.js';
import { PLAYBOOK } from '../rfm/playbook.js';
import { syntheticTransactions } from '../data/synthetic.js';
import { $, esc, fmtInt, fmtMoney, fmtPct, parseCSVFile, downloadText, rowsToCSV, makeChart } from './util.js';

const DAY = 86400000;
const iso = (t) => new Date(t).toISOString().slice(0, 10);
// Ordinal blue ramp (dataviz reference palette steps 250→650), for R score 1→5
const R_RAMP = ['#84b9f3', '#519ced', '#257de0', '#1b64be', '#0f4a96'];
const HEAT = ['#f3f8fe', '#cce3fd', '#9dc8f7', '#6aabf1', '#338ced', '#2370cd', '#1757ac', '#0e3d7e'];

const state = { rows: null, mapping: null, source: '', synthetic: false, scored: null };

export function mountRFM(root) {
  root.innerHTML = `
  <h2>RFM Segmentation</h2>
  <p class="lede">Score every customer on <strong>Recency</strong> (days since last purchase), <strong>Frequency</strong> (number of orders) and <strong>Monetary</strong> value (total spend), map them to named segments, and get a campaign playbook for each one.</p>

  <div class="card stack">
    <div class="row">
      <button class="btn" id="rfm-sample" type="button">Load synthetic sample (2,000 customers)</button>
      <label class="btn secondary file-btn">Upload transactions CSV<input type="file" id="rfm-csv" accept=".csv,text/csv"></label>
      <button class="btn secondary" id="rfm-sample-dl" type="button">Download sample CSV</button>
    </div>
    <p class="small muted" style="margin:0">
      Expected columns: <code>customer_id, date, amount</code> (one row per transaction). Optional <code>invoice</code> / <code>order_id</code>: if present, Frequency counts distinct invoices.
      <strong>Real-data option:</strong> the <a href="https://archive.ics.uci.edu/dataset/352/online+retail" target="_blank" rel="noopener">UCI Online Retail dataset</a>
      (UK online retailer, 2010–2011, ~540k line items). Save it as CSV and upload it: <code>CustomerID</code>, <code>InvoiceDate</code>, <code>InvoiceNo</code>, <code>Quantity × UnitPrice</code> are detected automatically.
    </p>
    <div id="rfm-banner"></div>
    <div class="field-grid">
      <div><label for="snap">Snapshot date <span class="hint">recency measured to this date</span></label><input id="snap" type="date"></div>
      <div><label for="faxis">Segment grid axis</label><select id="faxis"><option value="F">R × F (standard)</option><option value="FM">R × average(F, M)</option></select></div>
      <div><label class="check" style="margin-top:22px"><input type="checkbox" id="dedupe" checked> Remove exact duplicate rows</label></div>
      <div><label class="check" style="margin-top:22px"><input type="checkbox" id="nonpos" checked> Exclude returns / amounts ≤ 0</label></div>
    </div>
  </div>
  <div id="rfm-out" aria-live="polite"></div>`;

  $('#rfm-sample', root).addEventListener('click', () => loadSample(root));
  $('#rfm-sample-dl', root).addEventListener('click', () => downloadText('synthetic_transactions.csv', rowsToCSV(syntheticTransactions())));
  $('#rfm-csv', root).addEventListener('change', async (e) => {
    const file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    $('#rfm-banner', root).innerHTML = '<div class="banner info"><span class="ico">…</span>Parsing file…</div>';
    try {
      const { rows, fields } = await parseCSVFile(file);
      const { mapping, errors } = detectColumns(fields);
      if (errors.length) throw new Error(`${errors.join(' ')} Found columns: ${fields.join(', ')}`);
      Object.assign(state, { rows, mapping, source: file.name, synthetic: false });
      $('#snap', root).value = '';
      run(root);
    } catch (err) {
      $('#rfm-banner', root).innerHTML = `<div class="banner bad"><span class="ico">!</span><span>${esc(err.message)}</span></div>`;
    }
  });
  for (const id of ['snap', 'faxis', 'dedupe', 'nonpos']) $(`#${id}`, root).addEventListener('change', () => run(root));
  loadSample(root);
}

function loadSample(root) {
  Object.assign(state, {
    rows: syntheticTransactions(), mapping: { customer: 'customer_id', date: 'date', amount: 'amount' },
    source: 'synthetic sample', synthetic: true,
  });
  $('#snap', root).value = '';
  run(root);
}

function run(root) {
  if (!state.rows) return;
  const { tx, report } = cleanTransactions(state.rows, state.mapping, { removeDuplicates: $('#dedupe', root).checked, excludeNonPositive: $('#nonpos', root).checked });
  const banner = $('#rfm-banner', root);
  const out = $('#rfm-out', root);
  if (!tx.length) { banner.innerHTML = '<div class="banner bad"><span class="ico">!</span>No valid transactions after cleaning. Check the date and amount columns.</div>'; out.innerHTML = ''; return; }

  const snapInput = $('#snap', root).value;
  const snap = snapInput ? Date.parse(`${snapInput}T00:00:00Z`) : undefined;
  const { customers, snapshot, afterSnapshot, maxDate } = computeRFM(tx, snap);
  if (!snapInput) $('#snap', root).value = iso(snapshot);
  if (!customers.length) { out.innerHTML = '<div class="card">No transactions before the snapshot date.</div>'; return; }
  const scored = scoreAndSegment(customers, { fAxis: $('#faxis', root).value });
  state.scored = scored;
  const summary = segmentSummary(scored);
  const totalRev = scored.reduce((s, c) => s + c.monetary, 0);

  const dropped = report.totalRows - report.kept;
  banner.innerHTML = `
    ${state.synthetic ? '<div class="banner synthetic"><span class="ico">ⓘ</span><span><strong>Synthetic data</strong>: 2,000 simulated customers over 2023–2024 (seeded, reproducible). Not real customers. 12 duplicate rows and 6 missing dates were planted on purpose to demonstrate the cleaning step.</span></div>' : `<div class="banner info"><span class="ico">✓</span><span>Loaded <strong>${esc(state.source)}</strong>. Columns used: customer = <code>${esc(state.mapping.customer)}</code>, date = <code>${esc(state.mapping.date)}</code>, amount = <code>${esc(state.mapping.amount ?? `${state.mapping.quantity} × ${state.mapping.price}`)}</code>${state.mapping.invoice ? `, invoice = <code>${esc(state.mapping.invoice)}</code>` : ''}. Date format read as ${report.dateFormat === 'dmy' ? 'day/month/year' : 'month/day/year (or ISO)'}.</span></div>`}
    <div class="banner ${dropped ? 'warn' : 'good'}"><span class="ico">${dropped ? '⚠' : '✓'}</span><span><strong>Data quality:</strong> ${fmtInt(report.totalRows)} rows read, ${fmtInt(report.kept)} kept.
      ${dropped ? `Dropped: ${[
        report.duplicates && `${fmtInt(report.duplicates)} exact duplicates`,
        report.badDate && `${fmtInt(report.badDate)} missing/invalid dates`,
        report.missingCustomer && `${fmtInt(report.missingCustomer)} missing customer IDs`,
        report.badAmount && `${fmtInt(report.badAmount)} non-numeric amounts`,
        report.nonPositive && `${fmtInt(report.nonPositive)} returns or zero amounts`,
      ].filter(Boolean).join(', ')}.` : 'No rows dropped.'}
      ${afterSnapshot ? ` ${fmtInt(afterSnapshot)} transactions after the snapshot date were ignored.` : ''}
      ${report.duplicates ? ' Note: without an invoice ID, two genuine identical purchases on the same day look like duplicates. Untick "Remove exact duplicate rows" if that is plausible in your data.' : ''}</span></div>`;

  const sumBy = (names) => summary.filter((s) => names.includes(s.segment)).reduce((a, s) => ({ c: a.c + s.customers, r: a.r + s.revenue, sh: a.sh + s.customerShare, rs: a.rs + s.revenueShare }), { c: 0, r: 0, sh: 0, rs: 0 });
  const core = sumBy(['Champions', 'Loyal Customers']);
  const risk = sumBy(["Can't Lose Them", 'At Risk']);
  const grow = sumBy(['Potential Loyalists', 'New Customers', 'Promising']);
  const hib = sumBy(['Hibernating']);
  const fDist = scoreDistribution(scored, 'F');

  out.innerHTML = `
  <div class="grid g4" style="margin-top:16px">
    <div class="stat"><div class="k">Customers</div><div class="v">${fmtInt(scored.length)}</div><div class="s">${fmtInt(tx.length - afterSnapshot)} transactions</div></div>
    <div class="stat"><div class="k">Total revenue</div><div class="v">${fmtMoney(totalRev)}</div><div class="s">${fmtMoney(totalRev / scored.length, '$', 2)} per customer</div></div>
    <div class="stat"><div class="k">Snapshot date</div><div class="v" style="font-size:1.1rem">${iso(snapshot)}</div><div class="s">Last purchase in data: ${iso(maxDate)}</div></div>
    <div class="stat"><div class="k">One-time buyers</div><div class="v">${fmtPct(scored.filter((c) => c.frequency === 1).length / scored.length, 1)}</div><div class="s">Frequency = 1</div></div>
  </div>

  <div class="section-title"><h3>Recommendation</h3></div>
  <div class="card reco good">
    <div class="kicker">Where to put the CRM budget</div>
    <ul>
      <li><strong>Protect the core:</strong> Champions + Loyal are ${fmtPct(core.sh, 1)} of customers but ${fmtPct(core.rs, 1)} of revenue. Fund retention and VIP perks here first. Avoid blanket discounts, because these customers already buy at full price.</li>
      <li><strong>Win back high-value lapsers:</strong> Can't Lose Them + At Risk hold ${fmtPct(risk.rs, 1)} of historical revenue across ${fmtInt(risk.c)} customers. This is the highest-value reactivation pool, so justify a higher cost per contact, and use a hold-out group to measure true incremental effect.</li>
      <li><strong>Grow the pipeline:</strong> ${fmtInt(grow.c)} recent customers (New, Promising, Potential Loyalists) need a second or third purchase. Automated onboarding and nurture flows are the cheapest lever.</li>
      <li><strong>Cut waste:</strong> ${fmtInt(hib.c)} Hibernating customers (${fmtPct(hib.sh, 1)} of the base, ${fmtPct(hib.rs, 1)} of revenue). Suppress them from paid retargeting and keep only low-cost email.</li>
    </ul>
    <p class="small muted" style="margin:10px 0 0">RFM describes <em>past</em> behaviour. Segments are hypotheses for targeting, not predictions: validate each campaign with a randomised hold-out before scaling.</p>
  </div>

  <div class="section-title"><h3>Segments</h3><button class="btn" id="rfm-export" type="button">Export segmented customers (CSV)</button></div>
  <div class="grid g2">
    <div class="card"><h3>Customers per segment</h3><div class="chart-box tall"><canvas id="seg-size" role="img" aria-label="Bar chart of customers per segment"></canvas></div></div>
    <div class="card"><h3>Share of revenue by segment</h3><div class="chart-box tall"><canvas id="seg-rev" role="img" aria-label="Bar chart of revenue share by segment"></canvas></div></div>
  </div>
  <div class="card" style="margin-top:16px"><h3>Segment summary</h3><div class="table-wrap"><table>
    <thead><tr><th>Segment</th><th class="num">Customers</th><th class="num">% customers</th><th class="num">% revenue</th><th class="num">Avg recency (days)</th><th class="num">Avg orders</th><th class="num">Avg spend</th></tr></thead>
    <tbody>${summary.map((s) => `<tr><td>${esc(s.segment)}</td><td class="num">${fmtInt(s.customers)}</td><td class="num">${fmtPct(s.customerShare, 1)}</td><td class="num">${fmtPct(s.revenueShare, 1)}</td><td class="num">${s.customers ? s.avgRecency.toFixed(0) : '—'}</td><td class="num">${s.customers ? s.avgFrequency.toFixed(1) : '—'}</td><td class="num">${s.customers ? fmtMoney(s.avgMonetary) : '—'}</td></tr>`).join('')}</tbody>
  </table></div></div>

  <div class="grid g2" style="margin-top:16px">
    <div class="card"><h3>RFM scatter: frequency vs. spend, coloured by recency score</h3>
      <div class="chart-box tall"><canvas id="rfm-scatter" role="img" aria-label="Scatter plot of customers, frequency versus monetary, coloured by recency score"></canvas></div>
      <p class="small muted" style="margin-bottom:0">Log scales on both axes. Frequency jittered ±0.15 so overlapping points are visible. Darker = bought more recently.</p>
    </div>
    <div class="card"><h3>Heatmap: Recency score × Frequency score</h3>
      <div id="heatmap"></div>
      <div class="legend-ramp"><span>fewer customers</span><span class="bar"></span><span>more</span></div>
      <p class="small muted" style="margin-bottom:0">Cell = customer count (and average spend). Top-right = recent and frequent.</p>
    </div>
  </div>

  <div class="section-title"><h3>Scoring &amp; mapping rules</h3></div>
  <div class="grid g2">
    <div class="card">
      <h4 style="margin-top:0">Segment map (R score rows × ${$('#faxis', root).value === 'FM' ? 'rounded average of F and M' : 'F score'} columns)</h4>
      ${mappingGrid()}
      <div class="table-wrap" style="margin-top:12px"><table><thead><tr><th>Segment</th><th>R score</th><th>${$('#faxis', root).value === 'FM' ? 'FM score' : 'F score'}</th></tr></thead>
      <tbody>${SEGMENT_RULES.map((s) => `<tr><td>${esc(s.name)}</td><td>${rng(s.r)}</td><td>${rng(s.f)}</td></tr>`).join('')}</tbody></table></div>
    </div>
    <div class="card prose">
      <h4 style="margin-top:0">How scores are assigned</h4>
      <p class="small">Each metric is ranked across all customers and cut into quintiles:
      <code>score = ⌊5 × (customers strictly worse) ÷ N⌋ + 1</code>. Recency is reversed, so fewer days means a higher score.</p>
      <p class="small"><strong>Ties:</strong> customers with identical values always receive the same score. This is why quintiles are often unequal. Here, Frequency scores 1→5 hold
      ${fDist.map((n) => fmtInt(n)).join(' / ')} customers, because ${fmtPct(scored.filter((c) => c.frequency === 1).length / scored.length, 0)} bought exactly once and cannot be split fairly.
      Naïve quantile cuts would put some one-time buyers in a higher bucket than others, which is arbitrary.</p>
      <div class="table-wrap"><table><thead><tr><th>Score</th><th class="num">1</th><th class="num">2</th><th class="num">3</th><th class="num">4</th><th class="num">5</th></tr></thead><tbody>
        ${['R', 'F', 'M'].map((k) => `<tr><td>${k}</td>${scoreDistribution(scored, k).map((n) => `<td class="num">${fmtInt(n)}</td>`).join('')}</tr>`).join('')}
      </tbody></table></div>
      <p class="small">Monetary is scored and exported, but the default segment grid uses R and F only, which is the common convention. Switch the axis to "average(F, M)" to blend spend in.</p>
    </div>
  </div>

  <div class="section-title"><h3>Segment playbook</h3><span class="small muted">Ordered by share of revenue</span></div>
  <div class="grid g2">
    ${[...summary].filter((s) => s.customers).sort((a, b) => b.revenueShare - a.revenueShare).map((s) => playCard(s)).join('')}
  </div>`;

  $('#rfm-export', out).addEventListener('click', () => downloadText(`rfm_segments_${iso(snapshot)}.csv`, toCSV(state.scored)));
  drawBars(summary);
  drawScatter(scored);
  $('#heatmap', out).innerHTML = heatmapHtml(rfHeatmap(scored));
}

const rng = ([a, b]) => (a === b ? `${a}` : `${a}–${b}`);

function mappingGrid() {
  const cells = [];
  cells.push('<div class="hd"></div>');
  for (let f = 1; f <= 5; f++) cells.push(`<div class="hd">F${f}</div>`);
  const tint = { Champions: '#cce3fd', 'Loyal Customers': '#b6d5f8', 'Potential Loyalists': '#e1effd', 'New Customers': '#e6f4e8', Promising: '#eef8f0', 'Need Attention': '#fff5de', 'About to Sleep': '#fdf0e6', "Can't Lose Them": '#fdeceb', 'At Risk': '#fbe2e0', Hibernating: '#eceef1' };
  for (let r = 5; r >= 1; r--) {
    cells.push(`<div class="hd">R${r}</div>`);
    for (let f = 1; f <= 5; f++) { const s = segmentFor(r, f); cells.push(`<div class="cell map-cell" style="background:${tint[s]}">${esc(s)}</div>`); }
  }
  return `<div class="heat" role="group" aria-label="Segment map: R score rows by F score columns">${cells.join('')}</div>`;
}

function heatmapHtml(grid) {
  const max = Math.max(...grid.flat().map((c) => c.n), 1);
  const cells = ['<div class="hd"></div>'];
  for (let f = 1; f <= 5; f++) cells.push(`<div class="hd">F${f}</div>`);
  for (let r = 5; r >= 1; r--) {
    cells.push(`<div class="hd">R${r}</div>`);
    for (let f = 1; f <= 5; f++) {
      const c = grid[r - 1][f - 1];
      const idx = c.n === 0 ? 0 : Math.min(HEAT.length - 1, 1 + Math.floor((c.n / max) * (HEAT.length - 1)));
      const ink = idx >= 5 ? '#ffffff' : '#191919';
      cells.push(`<div class="cell" style="background:${HEAT[idx]};color:${ink}" title="R${r} F${f}: ${c.n} customers, avg spend ${fmtMoney(c.avgMonetary)}"><b>${fmtInt(c.n)}</b><span style="font-size:0.72rem">${c.n ? fmtMoney(c.avgMonetary) : ''}</span></div>`);
    }
  }
  return `<div class="heat" role="group" aria-label="Customer counts by recency and frequency score">${cells.join('')}</div>`;
}

function playCard(s) {
  const p = PLAYBOOK[s.segment];
  if (!p) return '';
  return `<div class="card play">
    <div class="row" style="justify-content:space-between"><h3 style="margin:0">${esc(s.segment)}</h3><span class="tag">${fmtInt(s.customers)} customers · ${fmtPct(s.revenueShare, 1)} of revenue</span></div>
    <p class="small" style="margin:6px 0 10px"><strong>Goal:</strong> ${esc(p.goal)}</p>
    <dl>
      <dt>Campaign</dt><dd>${esc(p.campaign)}</dd>
      <dt>Channel</dt><dd>${esc(p.channel)}</dd>
      <dt>Offer</dt><dd>${esc(p.offer)}</dd>
      <dt>KPI</dt><dd>${esc(p.kpi)}</dd>
    </dl>
    <p class="why">${esc(p.why)}</p>
  </div>`;
}

function drawBars(summary) {
  const labels = summary.map((s) => s.segment);
  const common = (fmt, title) => ({
    indexAxis: 'y', responsive: true, maintainAspectRatio: false,
    scales: { x: { beginAtZero: true, title: { display: true, text: title }, ticks: { callback: fmt } }, y: { grid: { display: false } } },
    plugins: { legend: { display: false }, tooltip: { callbacks: { label: (it) => fmt(it.parsed.x) } } },
  });
  makeChart(document.getElementById('seg-size'), {
    type: 'bar',
    data: { labels, datasets: [{ label: 'Customers', data: summary.map((s) => s.customers), backgroundColor: '#257de0', borderRadius: 4, barPercentage: 0.75 }] },
    options: common((v) => fmtInt(v), 'Customers'),
  });
  makeChart(document.getElementById('seg-rev'), {
    type: 'bar',
    data: { labels, datasets: [{ label: 'Revenue share', data: summary.map((s) => s.revenueShare), backgroundColor: '#1757ac', borderRadius: 4, barPercentage: 0.75 }] },
    options: common((v) => `${(v * 100).toFixed(0)}%`, 'Share of total revenue'),
  });
}

function drawScatter(scored) {
  // deterministic jitter
  let seed = 1;
  const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const datasets = [5, 4, 3, 2, 1].map((r) => ({
    label: `R = ${r}`,
    data: scored.filter((c) => c.R === r).map((c) => ({ x: c.frequency * Math.exp((rand() - 0.5) * 0.3), y: Math.max(1, c.monetary), id: c.customer, seg: c.segment, rec: c.recency, f: c.frequency })),
    backgroundColor: R_RAMP[r - 1] + 'cc', borderColor: '#ffffff', borderWidth: 0.5, pointRadius: 3.5, pointHoverRadius: 6,
  }));
  makeChart(document.getElementById('rfm-scatter'), {
    type: 'scatter',
    data: { datasets },
    options: {
      responsive: true, maintainAspectRatio: false,
      scales: {
        x: { type: 'logarithmic', title: { display: true, text: 'Frequency (orders, log scale)' }, ticks: { callback: (v) => ([1, 2, 5, 10, 20, 50, 100].includes(v) ? v : '') } },
        y: { type: 'logarithmic', title: { display: true, text: 'Monetary (total spend, log scale)' }, ticks: { callback: (v) => ([10, 100, 1000, 10000, 100000].includes(v) ? `$${v.toLocaleString()}` : '') } },
      },
      plugins: {
        legend: { position: 'top', align: 'start', title: { display: true, text: 'Recency score' } },
        tooltip: { callbacks: { label: (it) => { const d = it.raw; return `${d.id} · ${d.seg} · ${d.f} orders · ${fmtMoney(d.y)} · ${d.rec} days ago`; } } },
      },
    },
  });
}
