// Drawing pad: collects strokes from mouse, finger or pen, and draws them.
// A stroke is a list of points: { x, y, t, p } (position in CSS pixels,
// time in ms, pen pressure 0–1). The checker will use these points later.

import { settings } from './settings.js';
import { getTheme } from './theme.js';

export function createPad(canvas) {
  const ctx = canvas.getContext('2d');
  const strokes = [];        // finished strokes
  let current = null;        // stroke being drawn right now
  let activePointer = null;  // only one pointer draws at a time (ignores palms/second fingers)

  // ---------- Sizing ----------
  // The canvas is drawn at the screen's real pixel density so lines stay sharp.
  function resize() {
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    redraw();
  }

  // ---------- Drawing ----------
  function styleInk() {
    ctx.strokeStyle = settings.penColour[getTheme()];
    ctx.fillStyle = ctx.strokeStyle;
    ctx.lineWidth = settings.penWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
  }

  // Draws a whole stroke as a smooth curve through its points
  function drawStroke(points) {
    if (points.length === 1) {
      // A single tap: draw a dot
      ctx.beginPath();
      ctx.arc(points[0].x, points[0].y, settings.penWidth / 2, 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length - 1; i++) {
      const midX = (points[i].x + points[i + 1].x) / 2;
      const midY = (points[i].y + points[i + 1].y) / 2;
      ctx.quadraticCurveTo(points[i].x, points[i].y, midX, midY);
    }
    const last = points[points.length - 1];
    ctx.lineTo(last.x, last.y);
    ctx.stroke();
  }

  function redraw() {
    const rect = canvas.getBoundingClientRect();
    ctx.clearRect(0, 0, rect.width, rect.height);
    styleInk();
    strokes.forEach(drawStroke);
    if (current) drawStroke(current);
  }

  // ---------- Input ----------
  function toPoint(e) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
      t: e.timeStamp,
      p: e.pressure || 0.5,
    };
  }

  canvas.addEventListener('pointerdown', e => {
    if (activePointer !== null) return;           // already drawing with another pointer
    if (e.pointerType === 'mouse' && e.button !== 0) return; // left click only
    activePointer = e.pointerId;
    canvas.setPointerCapture(e.pointerId);        // keep the stroke even when passing under buttons
    current = [toPoint(e)];
    redraw();
  });

  canvas.addEventListener('pointermove', e => {
    if (e.pointerId !== activePointer) return;
    // Coalesced events give the in-between points for smoother lines
    const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ev of (events.length ? events : [e])) {
      current.push(toPoint(ev));
    }
    redraw();
  });

  function endStroke(e) {
    if (e.pointerId !== activePointer) return;
    activePointer = null;
    if (current) strokes.push(current);
    current = null;
    redraw();
  }
  canvas.addEventListener('pointerup', endStroke);
  canvas.addEventListener('pointercancel', endStroke);

  // ---------- Public actions ----------
  function undo() {
    if (current) return;   // don't undo mid-stroke
    strokes.pop();
    redraw();
  }

  function clear() {
    if (current) return;
    strokes.length = 0;
    redraw();
  }

  window.addEventListener('resize', resize);
  resize();

  return {
    undo,
    clear,
    redraw,
    getStrokes: () => strokes,
  };
}
