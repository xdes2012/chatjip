// Entry point for the kana trainer: wires the modules together.

import { initTheme, onThemeChange } from './theme.js';
import { createPad } from './pad.js';

initTheme(document.getElementById('theme-toggle'));

const pad = createPad(
  document.getElementById('ink'),
  document.getElementById('live'),
);
onThemeChange(() => pad.redraw());   // pen colour changes with the theme

// Buttons
document.getElementById('undo-btn').addEventListener('click', pad.undo);
document.getElementById('clear-btn').addEventListener('click', pad.clear);

// Keyboard: Backspace = undo, Shift+Backspace = clear
document.addEventListener('keydown', e => {
  if (e.key !== 'Backspace') return;
  e.preventDefault();
  if (e.shiftKey) pad.clear();
  else pad.undo();
});
