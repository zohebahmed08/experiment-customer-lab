import Papa from 'papaparse';
import { Chart, registerables } from 'chart.js';

Chart.register(...registerables);
Chart.defaults.font.family = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
Chart.defaults.color = '#555b65';
Chart.defaults.borderColor = '#e7e7e7';
Chart.defaults.plugins.legend.labels.boxWidth = 12;
Chart.defaults.animation = false;
export { Chart };

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

export const fmtInt = (n) => (Number.isFinite(n) ? Math.round(n).toLocaleString('en-US') : '—');
export const fmtMoney = (n, cur = '$', d = 0) => {
  if (!Number.isFinite(n)) return '—';
  const s = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  return `${n < 0 ? '−' : ''}${cur}${s}`;
};
export const fmtPct = (x, d = 2) => (Number.isFinite(x) ? `${(x * 100).toFixed(d)}%` : '—');
export const fmtSignedPct = (x, d = 2) => (Number.isFinite(x) ? `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(d)}%` : '—');
export const fmtPP = (x, d = 2) => (Number.isFinite(x) ? `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(d)} pp` : '—');

export function parseCSVFile(file) {
  return new Promise((resolve, reject) => {
    Papa.parse(file, {
      header: true, skipEmptyLines: 'greedy', dynamicTyping: false,
      complete: (res) => resolve({ rows: res.data, fields: res.meta.fields ?? [], errors: res.errors }),
      error: reject,
    });
  });
}

export function downloadText(filename, text, type = 'text/csv') {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function rowsToCSV(rows) {
  if (!rows.length) return '';
  const head = Object.keys(rows[0]);
  return [head.join(','), ...rows.map((r) => head.map((h) => r[h]).join(','))].join('\n');
}

export function debounce(fn, ms = 150) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

/** Destroy a previous Chart instance stored on the canvas and create a new one. */
export function makeChart(canvas, config) {
  const prev = Chart.getChart(canvas);
  if (prev) prev.destroy();
  return new Chart(canvas, config);
}

export const num = (v) => {
  if (v === '' || v == null) return NaN;
  return Number(v);
};
