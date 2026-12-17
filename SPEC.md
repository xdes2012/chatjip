# Chatjip – kana trainer spec

What we've agreed so far. Anything not covered here gets decided case by case.

## Principles
- **Lightweight first:** plain HTML, CSS and JavaScript, no frameworks, no extras that weren't agreed.
- **Hosting:** GitHub Pages for now; logins, stats and chat later (all saving goes through one module so it can move to a server).
- **Phones are required:** mouse, finger and pen all work (Pointer Events).

## Kana set
- First version: the 46 base hiragana and 46 base katakana (no ゐ ゑ ヰ ヱ). Two modes: hiragana, katakana.
- Later, as separate sections: dakuten, small kana, combinations.
- Romaji: Hepburn (shi, chi, tsu, fu, n), を/ヲ = "wo".
- Stroke data: KanjiVG (CC BY-SA 3.0, credited), built into `data/kana.json` by `tools/build_kana_data.py`.

## Settings
| Setting | Options | Default |
|---|---|---|
| Strict mode | on / off | off |
| Neatness | lenient / fair / rigorous | fair |
| Quickness | relaxed / fast / lightning (time scaled by stroke count) | relaxed |

Neatness profiles (in `kana/js/checker.js`):

| | Lenient | Fair | Rigorous |
|---|---|---|---|
| Average / worst stroke | 0.16 / 0.34 | 0.11 / 0.24 | 0.075 / 0.16 (stopgap, see below) |
| Width/height stretch | 2× | 1.5× | 1.2× |
| Elastic slide (of 20 points) | 4 | 3 | 2 |
| Stroke length balance | off | ±50% | ±30% |
| Stroke ends (start and finish near the model's) | within 0.28 | within 0.25 | within 0.25 |
| Hook direction (either side of the model's) | not checked (strict: 90°) | 60° | 45° |
| Curves stay curves (model stroke clearly curved) | off | bow ≥ 40% of model's | bow ≥ 60% |
| Not squarish (section by section: no corner much sharper than the model's at that point) | off | at most 40° sharper, and corners under 80° allowed | at most 25° sharper, corners under 70° allowed |
| Corners stay corners (model turns > 70°) | off | off | turn ≥ 45° |

- At every level: stroke order and direction enforced, the lookalike check, and the swapped-similar-strokes order check.
- The shape check only looks at the middle of each stroke (the ends are left out, more on short strokes), so pen flicks when landing or lifting off don't count. It skips short strokes (dots, ticks), leaves out hooks, and only asks clearly curved strokes (bow over 0.2) to stay curved, so slightly bowed lines may be drawn straight.
- Rule: the shape check must never reject natural variations that passed before it existed (checked by the "natural variations" self-test).
- Squarishness skips the first and last 20% of a stroke and strokes shorter than half the character. Hook direction isn't checked on tiny flicks (with strict off).
- Rigorous's 0.075 / 0.16 is a stopgap: it lets other neat styles through (flatter あ, inward-leaning い, longer お). Once a second handwriting set exists (font-based forms), those styles can match their own form and rigorous can tighten again.
- へ/ヘ: never treated as lookalikes of each other. Otherwise the general levels decide: lenient accepts either shape for either, rigorous wants the peak to match.

Customisation (colours, grid type dots/lines and their settings, pen thickness, pencil/pen style) comes in its own settings step after the game loop. Pencil = even line; pen = width varies with speed (plus real pressure where the device has it).

## Checker rules
- **Stroke order and direction are always enforced**, using the textbook order.
- Size and position on the pad don't matter (the drawing is normalised to the kana's box).
- A drawing is rejected if **another kana with the same stroke count is a clearly better match**.
- **One textbook model per kana (KanjiVG)**, plus rule-built variant forms with strict mode off. On a pass, the closest form is shown.
- **Hooked strokes** (textbook hane): い1, う1, え1, か1, き3, け1, こ1, さ2, せ2, た3, な3, に1, は1, ほ1, り1, オ2, カ1, ホ2. More can be added case by case.

### Accepted only with strict mode off
- **Alternative stroke orders:**
  - も: horizontals first, hook last
  - せ: left vertical before right vertical
  - や: diagonal before the dot
  - ゆ: vertical first, then the loop
  - オ, ホ: vertical before horizontal
  - ヲ: フ-shape (top + sweep as one stroke) → middle horizontal; or top → sweep → middle
- **Joined / split strokes:** き (3+4 joined), さ (2+3), り (1+2), ふ (1+2), そ (split into 2).
- **Dropped hooks:** any hook may be dropped. A hook drawn the wrong way is still rejected on fair and rigorous.
- **Style forms** (case by case, as they come up): e.g. a leaned or straighter stroke, built from the textbook form with a rule.

### Strict mode
- Textbook (KanjiVG) form only: no alternative orders, no joined/split variants, no style or font forms, all hooks required.

### Never accepted
- Alternative orders for な, た, ナ, メ, ヌ.
- Cursive joins (い, こ, け, etc.).

### Specific rules
- **End loops:** ぬ/め and ろ/る differ only by a closed loop at the end of the final stroke. Curves in the middle (e.g. ろ) never count.
- **Starting strokes:** ね, れ, わ start with a straight vertical, and the next stroke starts from its left. ぬ, め start with a slanted stroke, and the next stroke starts from its right.
- **さ/き joined variant:** the joined stroke must end below where the hook normally starts, so a plain diagonal can't pass early.
- **Accidental lifts:** a stroke that restarts right where the last one ended (within a fraction of a second) is joined to it, and a tiny tap-dot is dropped, but only if that turns a non-match into a match. Fully forgiven.

## Round logic
- **Checking:** after each stroke. When the stroke count matches an accepted form:
  - fits → **pass**
  - doesn't fit → nothing happens (no "wrong" message); the user undoes and retries, or gives up.
- **Pass:** green tick, the best-matching form shown behind the drawing, next kana after ~0.8 s.
- **Wrong order/direction (right character) or give up:** red cross, the reason and stroke number (if applicable), and the **textbook** form shown behind (always textbook, whatever the strictness).
- **Answer animation:** faint outline, filled stroke by stroke in a more opaque colour at a natural pace (ease in/out, longer strokes take longer, short pause between strokes). Loops with ~0.8 s pause. Lightweight (SVG + CSS animation).
- **Practice mode (after a wrong):** writing over it clears the old drawing and stops the animation. Each attempt resets automatically. The outline fades 15% → 10% → 5% → 0% with each correct attempt. A wrong attempt replays the animation and resets the outline to 15%. **Next** replaces **Give up** and exits the loop.
- **Timer:** text visible → starts immediately; audio only → starts when the clip ends.

## Learning rules
- Correct within the quickness limit, with no undo/clear and the right order → **learned**.
- Undo or clear, too slow, or wrong order/direction → needs **1 more** correct attempt.
- Give up → needs **2 more** successive correct attempts. Only another give-up resets this to 2; other imperfect attempts don't count towards it but don't reset it.

## Keys
- Backspace: undo. Shift+Backspace: clear.

## Build order
1. Skeleton ✔
2. Drawing pad ✔
3. Kana data ✔
4. Checker
   - 4a core match + wrong-order/direction diagnosis + self-test
   - 4b test kit (record and run; drawings saved in `tests/`)
   - 4c record a test set, tune neatness
   - 4d variants + strict mode + shape check ✔
   - 4e specific rules (end loops, starting strokes, さ/き guard)
   - 4f accidental lifts
5. Game loop (round logic, practice mode, learning rules, audio-only vs text mode, kana selection)
6. Audio files
7. Settings step (strictness, neatness, quickness, customisation)
8. Later: words, logins, stats, chat

## Planned: font-based handwriting forms
- Idea: warp KanjiVG's strokes onto the centrelines of handwriting-style fonts, so each font becomes another accepted form (strict mode off). Stroke order, direction and count stay KanjiVG's; only the shape takes the font's style.
- Python script: font glyph → skeleton (centreline) → smooth non-rigid warp of KanjiVG's strokes onto it, plus an overlay sheet per font for review.
- **Review the fonts first:** neat, handwriting-like, free (OFL), covering all kana (and ideally the kanji KanjiVG covers), and reflecting writing styles that genuinely differ from KanjiVG. Candidates to look at: Klee One, Zen Kurenaido, Yomogi.
- Could also give the answer animation a handwriting style.
- After the core checker and the game loop.

## Testing
- Self-tests and recorded drawings on `tests/index.html`.
- Real handwriting is tested as kana (and later kanji) are learned; anything unfairly rejected or wrongly accepted gets fixed case by case.
