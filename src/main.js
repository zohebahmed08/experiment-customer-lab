import './style.css';
import { mountAB } from './ui/ab.js';
import { mountRFM } from './ui/rfm.js';
import { mountMethod } from './ui/method.js';

const tabs = [...document.querySelectorAll('[role="tab"]')];
const mounted = new Set();
const mounters = { 'panel-ab': mountAB, 'panel-rfm': mountRFM, 'panel-method': mountMethod };

function select(tab, focus = false) {
  for (const t of tabs) {
    const on = t === tab;
    t.setAttribute('aria-selected', String(on));
    t.tabIndex = on ? 0 : -1;
    const panel = document.getElementById(t.getAttribute('aria-controls'));
    panel.hidden = !on;
    if (on && !mounted.has(panel.id)) { mounters[panel.id](panel); mounted.add(panel.id); }
  }
  if (focus) tab.focus();
  const hash = `#${tab.id.replace('tab-', '')}`;
  if (location.hash !== hash) history.replaceState(null, '', hash);
}

tabs.forEach((t, i) => {
  t.addEventListener('click', () => select(t));
  t.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
      select(next, true);
      e.preventDefault();
    }
  });
});

const fromHash = () => tabs.find((t) => `#${t.id.replace('tab-', '')}` === location.hash);
select(fromHash() ?? tabs[0]);
window.addEventListener('hashchange', () => { const t = fromHash(); if (t) select(t); });
