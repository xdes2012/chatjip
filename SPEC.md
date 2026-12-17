# Chatjip – kana trainer spec

What we've agreed so far. Anything not covered here gets decided case by case.

## Principles
- **Lightweight first:** plain HTML, CSS and JavaScript, no frameworks, no extras that weren't agreed.
- **Hosting:** GitHub Pages for now; logins, stats and chat later (all saving goes through one module so it can move to a server).
- **Phones are required:** mouse, finger and pen all work (Pointer Events).
- **Good drawings rejected matter more than bad drawings passed.** When a rule can't do both, it errs on the side of passing.

## Kana set
- First version: the 46 base hiragana and 46 base katakana (no ゐ ゑ ヰ ヱ). Two modes: hiragana, katakana.
- Later, as separate sections: dakuten, small kana, combinations.
- Romaji: Hepburn (shi, chi, tsu, fu, n), を/ヲ = "wo".
- Stroke data: KanjiVG (CC BY-SA 3.0, credited), built into `data/kana.json` by `tools/build_kana_data.py`.

## Settings
| Setting | Options | Default |
|---|---|---|
| Strict mode | on / off | off |
| Neatness | lenient / fair / rigorous (the setting notes that lenient shouldn't be used while learning the language) | fair |
| Quickness | relaxed / fast / lightning (time scaled by stroke count) | relaxed |

Neatness profiles (in `kana/js/checker.js`):

| | Lenient | Fair | Rigorous |
|---|---|---|---|
| Average / worst stroke | 0.16 / 0.34 | 0.11 / 0.24 | 0.075 / 0.16 (stopgap, see below) |
| Width/height stretch | 2× | 1.5× | 1.2× |
| Elastic slide (of 20 points) | 4 | 3 | 2 |
| Stroke length balance | off | ±50% | ±30% |
| Stroke ends (each stroke's start-to-finish span near the model's; see below) | within 0.35 | within 0.25 | within 0.25 |
| Hook direction (either side of the model's) | not checked (strict: 90°) | 60° | 45° |
| Curves stay curves (model stroke clearly curved) | off | bow ≥ 40% of model's | bow ≥ 60% |
| Not squarish (see below) | off | corner ≥ 35° sharper than the model's, plus an extra side or bunched turning (≥ 0.2) | ≥ 25° sharper, bunching ≥ 0.15 |
| Corners stay corners (model turns > 70°) | off | off | turn ≥ 45° |

- At every level: stroke order and direction enforced, the lookalike check, and the swapped-similar-strokes order check.
- The shape check only looks at the middle of each stroke (the ends are left out, more on short strokes), so pen flicks when landing or lifting off don't count. It skips short strokes (dots, ticks), leaves out hooks, and only asks clearly curved strokes (bow over 0.2) to stay curved, so slightly bowed lines may be drawn straight.
- Rule: the shape check must never reject natural variations that passed before it existed (checked by the "natural variations" self-test).
- **Squarishness** (tuned on the recorded feedback, so that it rejects none of the good drawings at fair): judged on the middle 60% of each curved stroke (hooks left out; strokes shorter than half the character and straight model strokes skipped, and only where the model turns at least 60° in total). A section is squarish when a corner is much sharper than the model's at that point **and** either it adds an extra side (a corner over 55° where the model curves smoothly) or the turning is bunched into a few sharp corners (share of the turning in the 3 sharpest points, compared with the model's).
- **Stroke ends:** each stroke's start-to-finish span must be close to the model's (with strict off, the hookless span also counts). A stroke that runs on past the model's end (or starts before it) still passes when the extra bit continues in the same direction (within 45°) and crosses nothing, its own stroke included, so it can't make a new shape such as a loop. So お's and し's natural run-ons pass, while た's overlong second stroke, which crosses, is still caught.
- Hook direction isn't checked on tiny flicks (with strict off). A pen flick after a proper hook can be picked up as the hook; when it's under half the model hook's length, the hook before it is checked instead.
- Lookalikes from the other script (e.g. う/ラ) need a clearer match to reject a drawing (70% of its score, instead of 85% within the same script).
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

## Planned: katakana "straight stays straight"
- Katakana strokes that are straight in the model should stay straight (e.g. a curved ク should be caught). To be added when katakana testing starts.

## Planned: accuracy score
- A separate score, apart from pass/fail: how much of the model the drawing covers, plus how much ink falls inside the model (at a set thickness), calibrated per kana.
- After the checker, before minigames.

## Testing
- Self-tests and recorded drawings on `tests/index.html` (feedback saved in the browser, downloaded as `tests/feedback.json`; "Remove all" clears what's in the browser, the file is deleted by hand).
- Every checker change is checked against all recorded feedback and against generated natural variations (flicks, ticks, slight straightening, wobble), so nothing that passed before is newly rejected.
- Real handwriting is tested as kana (and later kanji) are learned; anything unfairly rejected or wrongly accepted gets fixed case by case.
