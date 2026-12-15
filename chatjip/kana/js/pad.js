// Drawing pad: collects strokes from mouse, finger or pen, and draws them.
// A stroke is a list of points: { x, y, t, p } (position in CSS pixels,
// time in ms, pen pressure 0–1). The checker will use these points later.
//
// Two canvases keep drawing fast:
//   ink  – finished strokes. Only redrawn on undo, clear, theme change or resize.
//   live – the stroke being drawn right now. Redrawn once per screen frame.

import { settings } from './settings.js';
import { getTheme } from './theme.js';

export function createPad(inkCanvas, liveCanvas) {
  const ink = inkCanvas.getContext('2d');
  // "desynchronized" lets Chrome send the live stroke to the screen sooner.
  // Browsers that don't support it just ignore the option.
  const live = liveCanvas.getContext('2d', { desynchronized: true });

  const strokes = [];        // finished strokes
  let current = null;        // stroke being drawn right now
  let predicted = [];        // browser's guess of where the pen is heading (drawn, never saved)
  let activePointer = null;  // only one pointer draws at a time (ignores palms/second fingers)
  let framePending = false;  // is a live redraw already booked for the next frame?
  let rect = null;           // pad position on screen, measured on resize only

  // ---------- Sizing ----------
  // Canvases are drawn at the screen's real pixel density so lines stay sharp.
  function resize() {
    rect = liveCanvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    for (const [canvas, ctx] of [[inkCanvas, ink], [liveCanvas, live]]) {
      canvas.width = Math.round(rect.width * dpr);
      canvas.height = Math.round(rect.height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    redraw();
  }

  // ---------- Drawing ----------
  function styleInk(ctx) {
    ctx.strokeStyle = settings.penColour[getTheme()];
    ctx.fillStyle = ctx.strokeStyle;
    ctx.lineWidth = settings.penWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
  }

  // Draws a whole stroke as a smooth curve through its points
  function drawStroke(ctx, points) {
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

  function clearCanvas(ctx) {
    ctx.clearRect(0, 0, rect.width, rect.height);
  }

  function redrawInk() {
    clearCanvas(ink);
    styleInk(ink);
    for (const s of strokes) drawStroke(ink, s);
  }

  function redrawLive() {
    framePending = false;
    clearCanvas(live);
    if (!current) return;
    styleInk(live);
    drawStroke(live, predicted.length ? current.concat(predicted) : current);
  }

  // Books one live redraw for the next screen frame, however many events arrive
  function requestLiveFrame() {
    if (framePending) return;
    framePending = true;
    requestAnimationFrame(redrawLive);
  }

  function redraw() {
    redrawInk();
    redrawLive();
  }

  // ---------- Input ----------
  function toPoint(e) {
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
      t: e.timeStamp,
      p: e.pressure || 0.5,
    };
  }

  liveCanvas.addEventListener('pointerdown', e => {
    if (activePointer !== null) return;                     // already drawing with another pointer
    if (e.pointerType === 'mouse' && e.button !== 0) return; // left click only
    activePointer = e.pointerId;
    liveCanvas.setPointerCapture(e.pointerId);               // keep the stroke even when passing under buttons
    current = [toPoint(e)];
    predicted = [];
    requestLiveFrame();
  });

  liveCanvas.addEventListener('pointermove', e => {
    if (e.pointerId !== activePointer) return;
    // Coalesced events give the in-between points for smoother lines
    const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    for (const ev of (events.length ? events : [e])) current.push(toPoint(ev));
    // Predicted events (Chrome) let the line run slightly ahead of the finger
    predicted = e.getPredictedEvents ? e.getPredictedEvents().map(toPoint) : [];
    requestLiveFrame();
  });

  function endStroke(e) {
    if (e.pointerId !== activePointer) return;
    activePointer = null;
    if (current) {
      strokes.push(current);
      styleInk(ink);
      drawStroke(ink, current);   // add just this stroke to the ink canvas
    }
    current = null;
    predicted = [];
    requestLiveFrame();           // clears the live canvas
  }
  liveCanvas.addEventListener('pointerup', endStroke);
  liveCanvas.addEventListener('pointercancel', endStroke);

  // ---------- Public actions ----------
  function undo() {
    if (current) return;   // don't undo mid-stroke
    strokes.pop();
    redrawInk();
  }

  function clear() {
    if (current) return;
    strokes.length = 0;
    redrawInk();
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
