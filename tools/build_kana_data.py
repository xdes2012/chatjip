"""
Builds data/kana.json from KanjiVG stroke data.

Run from anywhere:  python tools/build_kana_data.py
Needs internet the first time (downloads 92 small SVG files from GitHub).
Uses only Python's standard library.

Stroke data: KanjiVG (https://kanjivg.tagaini.net), copyright Ulrich Apel,
licensed CC BY-SA 3.0. The output file is shared under the same licence.
"""

import json
import math
import re
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

# ---------- Settings ----------
KANJIVG_URL = "https://raw.githubusercontent.com/KanjiVG/kanjivg/master/kanji/{:05x}.svg"
POINT_SPACING = 3.0   # distance between stored points, in KanjiVG units (grid is 109 x 109)
DECIMALS = 0          # rounding for stored coordinates

ROOT = Path(__file__).resolve().parent.parent
CACHE_DIR = ROOT / "tools" / "kanjivg_cache"     # downloaded SVGs, so re-runs work offline
OUTPUT = ROOT / "data" / "kana.json"

# ---------- The 46 base kana, in gojūon order, with Hepburn romaji ----------
ROMAJI = [
    "a", "i", "u", "e", "o",
    "ka", "ki", "ku", "ke", "ko",
    "sa", "shi", "su", "se", "so",
    "ta", "chi", "tsu", "te", "to",
    "na", "ni", "nu", "ne", "no",
    "ha", "hi", "fu", "he", "ho",
    "ma", "mi", "mu", "me", "mo",
    "ya", "yu", "yo",
    "ra", "ri", "ru", "re", "ro",
    "wa", "wo",
    "n",
]
HIRAGANA = "あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをん"
KATAKANA = "アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワヲン"


# ---------- Downloading ----------
def get_svg(char):
    """Returns the KanjiVG SVG text for a character, downloading it once."""
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    cached = CACHE_DIR / f"{ord(char):05x}.svg"
    if not cached.exists():
        url = KANJIVG_URL.format(ord(char))
        with urllib.request.urlopen(url) as response:
            cached.write_bytes(response.read())
    return cached.read_text(encoding="utf-8")


def stroke_paths(svg_text):
    """Returns the 'd' text of each stroke path, in stroke order."""
    root = ET.fromstring(svg_text)
    paths = []
    for el in root.iter("{http://www.w3.org/2000/svg}path"):
        if re.search(r"-s\d+$", el.get("id", "")):   # stroke paths are named like kvg:03042-s1
            paths.append(el.get("d"))
    return paths


# ---------- Turning SVG path text into points ----------
TOKEN = re.compile(r"[MmLlHhVvCcSsZz]|-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?")


def cubic(p0, p1, p2, p3, steps=16):
    """Points along a cubic Bézier curve (excluding the start point)."""
    pts = []
    for i in range(1, steps + 1):
        t = i / steps
        u = 1 - t
        x = u**3 * p0[0] + 3 * u**2 * t * p1[0] + 3 * u * t**2 * p2[0] + t**3 * p3[0]
        y = u**3 * p0[1] + 3 * u**2 * t * p1[1] + 3 * u * t**2 * p2[1] + t**3 * p3[1]
        pts.append((x, y))
    return pts


def flatten_path(d):
    """Converts SVG path text into a dense list of (x, y) points."""
    tokens = TOKEN.findall(d)
    i = 0
    cmd = None
    pos = (0.0, 0.0)
    start = pos
    last_ctrl = None   # for smooth curves (S/s)
    pts = []

    def num():
        nonlocal i
        v = float(tokens[i])
        i += 1
        return v

    while i < len(tokens):
        if tokens[i].isalpha():
            cmd = tokens[i]
            i += 1
        rel = cmd.islower()
        c = cmd.upper()
        ox, oy = pos if rel else (0.0, 0.0)

        if c == "M":
            pos = (ox + num(), oy + num())
            start = pos
            pts.append(pos)
            cmd = "l" if rel else "L"   # extra pairs after M are lines
            last_ctrl = None
        elif c == "L":
            pos = (ox + num(), oy + num())
            pts.append(pos)
            last_ctrl = None
        elif c == "H":
            pos = ((ox if rel else 0) + num(), pos[1])
            pts.append(pos)
            last_ctrl = None
        elif c == "V":
            pos = (pos[0], (oy if rel else 0) + num())
            pts.append(pos)
            last_ctrl = None
        elif c == "C":
            p1 = (ox + num(), oy + num())
            p2 = (ox + num(), oy + num())
            p3 = (ox + num(), oy + num())
            pts.extend(cubic(pos, p1, p2, p3))
            last_ctrl, pos = p2, p3
        elif c == "S":
            # First control point mirrors the previous curve's second one
            p1 = (2 * pos[0] - last_ctrl[0], 2 * pos[1] - last_ctrl[1]) if last_ctrl else pos
            p2 = (ox + num(), oy + num())
            p3 = (ox + num(), oy + num())
            pts.extend(cubic(pos, p1, p2, p3))
            last_ctrl, pos = p2, p3
        elif c == "Z":
            pos = start
            pts.append(pos)
            last_ctrl = None
        else:
            raise ValueError(f"Unsupported path command: {cmd}")
    return pts


def resample(pts, spacing):
    """Re-spaces points evenly along the line, keeping both ends."""
    out = [pts[0]]
    carry = 0.0   # distance travelled since the last stored point
    for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
        seg = math.hypot(x1 - x0, y1 - y0)
        d = spacing - carry
        while d <= seg:
            t = d / seg
            out.append((x0 + (x1 - x0) * t, y0 + (y1 - y0) * t))
            d += spacing
        carry = (carry + seg) % spacing if seg else carry
    if math.hypot(out[-1][0] - pts[-1][0], out[-1][1] - pts[-1][1]) > 0.01:
        out.append(pts[-1])
    return out


def to_stroke(d):
    pts = resample(flatten_path(d), POINT_SPACING)
    # DECIMALS = 0 stores whole numbers (12, not 12.0), which keeps the file small
    r = (lambda v: round(v)) if DECIMALS == 0 else (lambda v: round(v, DECIMALS))
    out = []
    for x, y in pts:
        point = [r(x), r(y)]
        if not out or point != out[-1]:   # rounding can create repeats; skip them
            out.append(point)
    return out


# ---------- Main ----------
def main():
    kana = []
    for script, chars in (("hiragana", HIRAGANA), ("katakana", KATAKANA)):
        assert len(chars) == len(ROMAJI) == 46
        for char, romaji in zip(chars, ROMAJI):
            strokes = [to_stroke(d) for d in stroke_paths(get_svg(char))]
            kana.append({"char": char, "romaji": romaji, "script": script, "strokes": strokes})
            print(f"{char}  {romaji:<4} {len(strokes)} strokes")

    data = {
        "source": "KanjiVG (https://kanjivg.tagaini.net), copyright Ulrich Apel",
        "licence": "CC BY-SA 3.0 (https://creativecommons.org/licenses/by-sa/3.0/)",
        "grid": 109,
        "kana": kana,
    }

    # One kana per line: compact, but still readable in VS Code
    lines = [json.dumps(k, ensure_ascii=False, separators=(",", ":")) for k in kana]
    header = json.dumps({k: v for k, v in data.items() if k != "kana"}, ensure_ascii=False)[:-1]
    text = header + ',"kana":[\n' + ",\n".join(lines) + "\n]}\n"

    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text(text, encoding="utf-8")
    json.loads(text)   # sanity check that the file is valid JSON
    print(f"\nSaved {len(kana)} kana to {OUTPUT} ({OUTPUT.stat().st_size / 1024:.1f} KB)")


if __name__ == "__main__":
    main()
