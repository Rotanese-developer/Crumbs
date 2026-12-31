// The amount picker: a wheel you spin, with DEC (decimals) and FRAC (fractions).
// Each column is a normal scrolling list that snaps to a row, so an iPhone gives it the
// same flick and slow-down as its own pickers. It also takes taps, arrow keys and VoiceOver.
import { h } from './ui.js';
import { AMOUNT_FRACTIONS, isMetric, toFraction, isFraction } from './units.js';

const ROW = 40; // px, must match .wheel-row in app.css

const DIGITS = Array.from({ length: 10 }, (_, i) => String(i));
const upTo = (n) => Array.from({ length: n + 1 }, (_, i) => String(i));

/** One spinning column. onPick(index) runs only when the person changes it. */
function column({ label, rows, index, onPick }) {
  let at = index;
  let target = null; // row a tap is gliding to; the rows it passes on the way don't count
  const items = rows.map((text, i) => h('div', { class: 'wheel-row', 'aria-hidden': 'true', onclick: () => choose(i, true) }, text));
  const el = h('div', {
    class: 'wheel-col', role: 'slider', tabindex: '0', 'aria-label': label, 'aria-orientation': 'vertical',
    'aria-valuemin': '0', 'aria-valuemax': String(rows.length - 1),
  }, items);
  const mark = (i) => {
    items[at]?.classList.remove('on');
    at = i;
    items[at].classList.add('on');
    el.setAttribute('aria-valuenow', String(at));
    el.setAttribute('aria-valuetext', rows[at] === '–' ? 'none' : rows[at]);
  };
  const place = () => { target = null; el.scrollTop = at * ROW; };
  const choose = (i, glide = false) => {
    const next = Math.min(rows.length - 1, Math.max(0, i));
    const moved = next !== at;
    mark(next);
    if (glide && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      target = next;
      el.scrollTo({ top: next * ROW, behavior: 'smooth' });
    } else place();
    if (moved) onPick(at);
  };
  el.addEventListener('scroll', () => {
    if (!el.clientHeight) return; // being hidden or removed
    const i = Math.min(rows.length - 1, Math.max(0, Math.round(el.scrollTop / ROW)));
    if (target != null) { if (i === target) target = null; return; }
    if (i !== at) { mark(i); onPick(i); }
  }, { passive: true });
  for (const ev of ['touchstart', 'wheel', 'pointerdown']) el.addEventListener(ev, () => { target = null; }, { passive: true });
  el.addEventListener('keydown', (e) => {
    const by = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 5, PageDown: -5 }[e.key];
    if (by) choose(at + by);
    else if (e.key === 'Home') choose(0);
    else if (e.key === 'End') choose(rows.length - 1);
    else return;
    e.preventDefault();
  });
  // A list can only be scrolled once it is on screen, so line it up whenever it gets a size.
  new ResizeObserver(() => { if (el.clientHeight) place(); }).observe(el);
  mark(at);
  return { el, get index() { return at; } };
}

/**
 * amountWheel({ qty, unit, label, mode, readout, onChange, onMode }) → { el, set(qty, unit), settled() }
 * readout: an element to show beside the DEC / FRAC switch.
 * An amount it was given stays exactly as it was until someone moves the wheel.
 */
export function amountWheel({ qty, unit, label = 'Amount', mode = 'frac', readout = null, onChange, onMode }) {
  let value = qty, unitNow = unit, wanted = mode, now = mode;
  let cols = [];
  const drum = h('div', { class: 'wheel-drum' });
  const tab = (id, text, name) => h('button', { type: 'button', class: 'wheel-mode-btn', 'aria-label': name, onclick: () => setMode(id) }, text);
  const tabs = { dec: tab('dec', 'DEC', 'Decimals'), frac: tab('frac', 'FRAC', 'Fractions') };
  const el = h('div', { class: 'wheel', role: 'group', 'aria-label': label },
    h('div', { class: 'wheel-top' }, readout,
      h('div', { class: 'wheel-mode', role: 'group', 'aria-label': 'Decimals or fractions' }, tabs.dec, tabs.frac)), drum);

  const read = () => {
    const [whole, part] = [cols.whole.map(c => c.index), cols.part.map(c => c.index)];
    const n = whole.length === 3 ? whole[0] * 100 + whole[1] * 10 + whole[2] : whole[0];
    const extra = now === 'frac' ? AMOUNT_FRACTIONS[part[0]][0] : part[0] / 10 + part[1] / 100;
    return Math.round((n + extra) * 1000) / 1000;
  };
  const picked = () => { value = read(); onChange(value); };

  const draw = () => {
    const whole = Math.floor(value + 1e-9), rest = value - whole;
    const col = (name, rows, index) => column({ label: `${label}, ${name}`, rows, index, onPick: picked });
    // Grams and milliliters run into the hundreds: a digit per column beats spinning past 350 rows.
    const wholeCols = isMetric(unitNow)
      ? [col('hundreds', upTo(Math.max(30, Math.floor(whole / 100))), Math.floor(whole / 100)), col('tens', DIGITS, Math.floor(whole / 10) % 10), col('ones', DIGITS, whole % 10)]
      : [col('whole number', upTo(Math.max(100, whole)), whole)];
    let part;
    if (now === 'frac') part = [col('fraction', AMOUNT_FRACTIONS.map(f => f[1]), AMOUNT_FRACTIONS.findIndex(f => Math.abs(f[0] - rest) < 0.0045))];
    else {
      const cents = Math.min(99, Math.round(rest * 100));
      part = [col('tenths', DIGITS, Math.floor(cents / 10)), col('hundredths', DIGITS, cents % 10)];
    }
    cols = { whole: wholeCols, part };
    drum.replaceChildren(...wholeCols.map(c => c.el), ...(now === 'dec' ? [h('span', { class: 'wheel-dot', 'aria-hidden': 'true' }, '.')] : []), ...part.map(c => c.el));
    drum.classList.toggle('digits', wholeCols.length === 3);
    for (const [id, b] of Object.entries(tabs)) b.setAttribute('aria-pressed', String(id === now));
  };
  function setMode(id) {
    if (id === now) return;
    now = wanted = id;
    if (!isMetric(unitNow)) onMode?.(id); // grams open in DEC anyway, so that isn't a preference
    if (id === 'frac' && !isFraction(value)) { value = toFraction(value); draw(); onChange(value); }
    else draw();
  }
  /** Shows an amount. One that isn't a fraction (2.4) opens in DEC, so it is never rounded silently. */
  function set(q, u = unitNow) {
    value = q; unitNow = u;
    now = isMetric(u) || !isFraction(q) ? 'dec' : wanted;
    draw();
  }
  /** Resolves once a flicked wheel has come to rest, so saving takes the amount it lands on. */
  let moving = false, rest;
  drum.addEventListener('scroll', () => { moving = true; clearTimeout(rest); rest = setTimeout(() => { moving = false; }, 150); }, { capture: true, passive: true });
  async function settled() {
    for (let i = 0; moving && i < 100; i++) await new Promise(r => setTimeout(r, 30)); // 3 seconds at most
  }
  set(qty, unit);
  return { el, set, settled };
}
