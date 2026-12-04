# Coronet

A queens logic puzzle for the browser. Place one queen in every row, every
column and every colour region, with no two queens touching, not even at a
corner.

> [!WARNING]
> Coronet was written by an AI, and nobody has audited the code by hand. Read
> the [AI Disclaimer](#ai-disclaimer) and
> [Dead Dove: Do Not Eat](#dead-dove-do-not-eat) before you rely on any of it.

Coronet is its own game in the single-star "Star Battle" family of puzzles:
its own name, artwork, palette and generator. Every board is made on the
spot, has exactly one solution, and can be solved by reasoning alone.

It is a plain static site. No build step, no server, no dependencies.

## Features

- **Any size.** 5×5 to 14×14 one tap away, or any custom size from 4 to 100.
- **Big boards you can move around in.** A board too large to play at a
  glance opens zoomed out. Press it to zoom in, pinch or Ctrl + scroll to
  zoom, and scroll, drag with the right mouse button or use two fingers to
  move; one finger still marks cells, and a right click that goes nowhere is
  still a queen. A stroke of ✕ that reaches the edge of what is showing draws
  the board gently along under it, so a long row can be crossed out in one go.
  Boards past 20×20 are drawn on a canvas, only the part in view, so a
  100×100 moves as easily as a 30×30.
- **Four difficulties** graded by the hardest deduction a board needs, not by
  its size: Beginner, Easy, Medium, Hard.
- **Puzzle codes.** Twelve characters hold the size, difficulty and seed.
  Share the code or the link and the other person gets the identical board.
- **Daily puzzle** that grows through the week, Monday's the gentlest and
  Sunday's the biggest, with a streak. A calendar goes back through earlier
  days: play one you missed, pick up one you left half done, or look again
  at one you solved.
- **Hints that teach.** A hint names the deduction, outlines the cells it
  rests on and shows what follows. It also tells you if a mark is wrong.
- **Fair clock.** Hide it, pause it, and it stops by itself, with the board
  hidden, when the window loses focus. That last part can be switched off;
  in a tab that is out of sight the clock waits regardless.
- **Comfortable input.** Click to cycle, drag to cross out a run (or erase
  one), right-click or long-press for a queen, full keyboard play, undo and
  redo, auto ✕ (on to begin with), and a what-if mode for trying an idea.
- **Lettered columns, numbered rows.** A to Z, then AA, across the top and
  again along the bottom; 1 upward down both sides. They keep to their cells
  as a big board zooms and scrolls, and thin out to every second, fifth or
  tenth where cells are small.
- **A history you can go back through.** Every move is listed by its cells
  ("✕ B6–G6", "♛ C4", "Hint: ✕ 5 cells"). Press a line to take the board
  back to it, or a later one to go forward again. It is saved with the game.
- **Direction lock.** A drag keeps to the row or the column it sets off
  along, so a stroke meant for one line cannot stray into the next. Such a
  stroke is only set when it is let go: drawn back along its line it gives
  up the cells it has left, so going too far is put right without lifting
  the pointer. It is on to begin with, and one press switches it off.
- **Three view sizes.** Small fits the board and its controls in the window
  together. Medium and Large draw the board a quarter and a half bigger where
  the window is wide enough, and let the page scroll if it has to.
- **Colours chosen by algorithm** to be as far apart as the eye can tell, for
  every board size, with a colour-blind-safe option and optional region
  letters.
- Light and dark themes, best times, works offline once visited.

## Run it

Open `index.html` in a browser. That's all.

For exactly what the hosted site will do (service worker aside), serve the
folder instead:

```sh
python3 -m http.server 8000
# then visit http://localhost:8000
```

## Put it on GitHub Pages

1. Create an empty repository on GitHub.
2. From this folder:

   ```sh
   git init
   git add .
   git commit -m "Coronet"
   git branch -M main
   git remote add origin https://github.com/YOUR-NAME/YOUR-REPO.git
   git push -u origin main
   ```

3. On GitHub: **Settings → Pages → Build and deployment**. Choose
   **Deploy from a branch**, branch `main`, folder `/ (root)`, and save.

A minute later the game is live at `https://YOUR-NAME.github.io/YOUR-REPO/`.
All paths are relative, so it works from a project sub-path or a custom
domain without changes.

## How it works

### Boards (`js/engine.js`)

1. Start from the answer: N queens, each a one-cell region.
2. Grow the regions cell by cell. An addition is kept only if a logic solver,
   limited to the requested difficulty's deductions, can still finish the
   board.
3. Refine: move single border cells between regions until the shapes are
   sound (no region swallowing the board, no pile of one-cell giveaways) and
   the board needs exactly the requested tier. Every move is re-checked.

Because the solver only makes sound deductions, a board it can finish has
exactly one solution, so uniqueness never needs a separate search and no
board ever needs a guess.

| Difficulty | Hardest deduction it needs |
| --- | --- |
| Beginner | A region that fits in one row or column (or a row or column that fits in one region) |
| Easy | A cell that would attack every open cell of a small (2 to 3 cell) row, column or region |
| Medium | Two rows, columns or regions that use up two others; or a cell that would block a larger one |
| Hard | Three or four that use up as many; or a short what-if chain that ends in a contradiction |

The same solver produces the hints, so a hint is always the simplest step
available from wherever you are.

Tiny boards cannot reach every tier: a 4×4 tops out at Medium, and is labelled
with what it actually is.

### Big boards

Past 20×20 the steps above stop working: growing regions into empty space
leaves a few cells nobody will take, and fixing those by trial and error
fails almost every time on a large board. So bigger boards are built the
other way round. Every cell starts in one "sea" region, with each of the
other queens an island of one cell, which is already a complete board that
solves itself. Islands then take cells from the sea one at a time, and a
cell is kept only if the solver can still finish the board. There is a whole,
valid puzzle on the table at every step, and nothing is left over at the
end. A few pairs of islands are shaped first so the solve has somewhere to
start that is not a free one-cell region.

These boards have their own solver, which makes the same deductions from
counters instead of row masks (a row no longer fits in a machine word), and
remembers the hard steps of the last board it solved so it need not search
for them again on the next, one cell different. One difference is
deliberate: on a big board a what-if only starts from a row, column or
region with at most three open cells, and follows at most eight forced
queens.

Boards up to 20×20 still come from the original generator, unchanged, so
every code shared before still opens the same board. A 100×100 takes a few
seconds to compose.

### Drawing big boards (`js/app.js`)

Up to 20×20 every cell is an element, which keeps the animations and lets a
screen reader walk the grid. Past that, ten thousand elements are too slow
to lay out and scroll, so the board is one canvas that fills the frame's
window and never moves. The view scrolls over it, holding an empty box the
size of the board, and each frame draws the cells the view has reached and
nothing else. Zooming is just drawing at another size, and the board itself
is a single focusable element that reads out the cell under the keyboard
cursor.

The frame is the same size whatever the zoom. Its height is pinned in the
stylesheet along with its width, because an aspect ratio by itself is only a
preference: inside a column, a browser stretches a box to fit what it holds,
and a zoomed board is thousands of pixels tall.

### Dailies

The daily board for a date is made from that date alone, so everyone gets
the same one and any earlier day can be made again: the calendar stores
results, not boards. The first solve of a day is the one that is kept. Only
today's board, solved today, moves the streak; catching up on an earlier day
fills in the calendar and nothing else. A daily left half done is put away
when another board is opened and comes back from the calendar.

### Codes

A code is nine bytes in URL-safe base64: a checksum, the generator version,
the difficulty, the size and a 48-bit seed, lightly scrambled so codes look
random. A mistyped code fails its checksum instead of opening some other
puzzle. The generator uses only integer arithmetic, so a code gives the same
board in every browser.

**If you change anything that alters generated boards, bump `VERSION` in
`js/engine.js`.** Old codes then say they are from another version rather
than silently producing a different puzzle.

### Colours (`js/palette.js`)

For each board size the palette is computed, not looked up:

- distances are measured in OKLab, a perceptually uniform colour space;
- colours are picked by max-min dispersion, pushing the two most similar
  colours as far apart as possible;
- the search uses the gentlest range of colours that still separates the
  closest pair by about eight just-noticeable differences, so small boards
  get soft pastels and large boards get bolder colours only because they
  need them;
- the colour-blind-safe option also measures every pair as seen with
  protanopia and deuteranopia and optimises the worst case;
- colours are then assigned so the most similar ones are not neighbours and
  large regions get the calmer ones;
- no screen can show a hundred colours that all look different, so past
  20×20 the regions share sixteen, the way a map does: regions that touch
  never match, and regions that match are kept well apart.

## Layout

```
index.html            page and dialogs
css/style.css         all styling, light and dark
js/engine.js          generator, solver, hints, codes (no DOM)
js/palette.js         colour science and palette search (no DOM)
js/app.js             the interface
sw.js                 offline cache (network first)
manifest.webmanifest  install metadata
assets/               icons and the Fraunces font (SIL Open Font License)
tests/                engine and page self-tests
```

## Tests

```sh
node tests/engine.test.js          # quick
node tests/engine.test.js --full   # more sizes and seeds
node tests/page.test.js            # the interface, without a browser
```

For every size and difficulty the test checks that generation is
deterministic, that each board has exactly one solution, that it needs
exactly the advertised tier, that the regions are well formed, and that the
hint engine alone can walk the board from empty to solved.

Uniqueness is checked two ways that share no code with the engine. Small
boards are counted by brute force. And on every board, each hint of the walk
is re-checked against the rules by the test itself: a queen is accepted only
where its row, column or region really has one open cell, a cross only when
the stated reason really rules the cell out. A walk that passes and places
every queen is a proof that there is exactly one solution, and it works at
any size. The two solvers are also graded against each other on small
boards, where both can run.

The quick run goes up to 50×50; `--full` goes to 100×100 and takes a few
minutes.

Deno runs them too: `deno run -A --unstable-detect-cjs tests/page.test.js`.

The page test runs the real page script against a small stand-in for the
browser (`tests/dom-stub.js`) and plays with it: clicks, drags, keys, hints,
the history, the direction lock, the view sizes, the daily calendar, pausing
when the player looks away, and the zooming and moving about that big boards
need. It has no layout
engine, so it checks behaviour (does a click still land on the right cell
after a pinch?) and says nothing about looks. The canvas a big board is drawn on is a
stand-in too: it keeps a list of what it was asked to draw, so the test can
check that every pixel is covered and that a mark is drawn in the cell that
was pressed, but nothing is ever put on a screen.

## AI Disclaimer

- **The code is machine-written.** The generator, the solver, the hint
  engine, the colour search, the interface and the styling were all written
  by a large language model. So was this README.
- **So is the look.** The icons, the palette and the layout come from
  AI-written code. No image generators were involved.
- **The human part was direction.** I chose what to build, set the
  constraints, and approved or refused changes. I did not write this code.
- **The checking was done by AI too.** The test suite, and the claims in this
  README about what it proves, were written by the same kind of model that
  wrote the game.

If you don't want AI-generated software, this repo isn't for you.

## Dead Dove: Do Not Eat

The label on the bag is accurate. If you open it anyway and find exactly what
it says, I don't know what you expected.

- **It looks more finished than it is.** Themes, a tidy interface, an offline
  mode: the polish is the most convincing thing here, and it says nothing
  about whether the logic underneath holds up.
- **"Exactly one solution" is a tested claim, not a proven one.** The tests
  check a sample of sizes and seeds. A board outside that sample could still
  be wrong, and so could its difficulty label or a hint.
- **Nobody has read every line.** Expect bugs in the corners: odd sizes,
  unusual browsers, the service worker, the clock.
- **Codes and best times can break.** A change to the generator invalidates
  old codes, and nothing here promises to keep them working.
- **The source is all you get.** No support, no roadmap, no promise of fixes.

## Credits

The wordmark and headings use [Fraunces](https://github.com/undercasetype/Fraunces),
bundled under the SIL Open Font License (see `assets/fonts/OFL.txt`).
