// Light/dark theme toggle. Remembers the choice in this browser.

const STORAGE_KEY = 'chatjip-theme';
const listeners = [];

function load() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch (e) { /* storage unavailable – fall through */ }
  // No saved choice: follow the device's setting
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function save(theme) {
  try { localStorage.setItem(STORAGE_KEY, theme); } catch (e) { /* ignore */ }
}

let current = load();

export function getTheme() {
  return current;
}

export function onThemeChange(fn) {
  listeners.push(fn);
}

function apply(button) {
  document.documentElement.dataset.theme = current;
  button.textContent = current === 'dark' ? '☀' : '☾';
  listeners.forEach(fn => fn(current));
}

export function initTheme(button) {
  apply(button);
  button.addEventListener('click', () => {
    current = current === 'dark' ? 'light' : 'dark';
    save(current);
    apply(button);
  });
}
