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
| Average / worst stroke | 0.16 / 0.34 | 0.11 / 0.24 | 0.06 / 0.13 |
| Width/height stretch | 2× | 1.5× | 1.2× |
| Elastic slide (of 20 points) | 4 | 3 | 2 |
| Stroke length balance | off | ±50% | ±30% |

Customisation (colours, grid type dots/lines and their settings, pen thickness, pencil/pen style) comes in its own settings step after the game loop. Pencil = even line; pen = width varies with speed (plus real pressure where the device has it).

## Checker rules
- **Stroke order and direction are always enforced**, using the textbook order.
- Size and position on the pad don't matter (the drawing is normalised to the kana's box).
- A drawing must match the target **better than every other kana with the same stroke count**.
- へ and ヘ: either is accepted for either target at lenient neatness. At higher neatness, the peak's sharpness must match (へ rounded, ヘ sharp).

### Accepted only with strict mode off
- **Alternative stroke orders:**
  - も: horizontals first, hook last
  - せ: left vertical before right vertical
  - や: diagonal before the dot
  - ゆ: vertical first, then the loop
  - オ, ホ: vertical before horizontal
  - ヲ: フ-shape (top + sweep as one stroke) → middle horizontal; or top → sweep → middle
- **Joined / split strokes:** き (3+4 joined), さ (2+3), り (1+2), ふ (1+2), そ (split into 2).
- **Dropped hooks:** any hook may be dropped.

### Strict mode
- No alternative orders, no joined/split variants, all hooks required.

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
   - 4d variants + strict mode
   - 4e specific rules (end loops, starting strokes, へ peak, さ/き guard)
   - 4f accidental lifts
5. Game loop (round logic, practice mode, learning rules, audio-only vs text mode, kana selection)
6. Audio files
7. Settings step (strictness, neatness, quickness, customisation)
8. Later: words, logins, stats, chat
