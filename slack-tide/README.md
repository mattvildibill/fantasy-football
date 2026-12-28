# Slack Tide

Three daily puzzles for a phone, in a private page. It is separate from Sideline: nothing here is built or deployed by this
repository's GitHub Pages workflow.

| Game | What you do | Levels |
|---|---|---|
| **Signal** | Guess a five-letter word in six tries | Optional strict mode; each word is rated easy, medium or hard once you finish |
| **Cargo** | Place every domino so each coloured area's rule is met | Easy (4–6 dominoes), medium (7–8), hard (11–15); called calm, choppy and rough in the code |
| **Crews** | Sort sixteen words into four groups of four, with four wrong tries allowed | Each board has one easy, two middling and one tricky group |

The kinds of puzzle are familiar ones. The name, look, word lists, boards and generator are this project's own; no puzzles are
taken from anywhere else.

## How the puzzles are made

- **Signal** (`words.js`): 1,986 everyday answers from the SCOWL word lists, with plurals, past tenses and unkind or awkward words
  pruned. `DECK` is the fixed daily order, spaced so similar words don't fall close together: never reorder or insert, only swap a
  word in place for a day still to come. The first 1,400 are dailies; practice uses the rest, so it never spoils one. The easy,
  medium and hard ratings come from a simulated solver's average number of guesses.
- **Cargo** (`cargo.js`): a seeded generator works through the steps a person would. It picks an emphasis for the day, draws a
  board (often symmetrical), divides it into areas (`holds` in the code), labels them loosely, then hunts for a second answer and
  tightens rules until only one arrangement of dots is left. Each draft is then test-solved: an easy board must have an obvious
  first move, a hard one must not, and each level has a band for how many "what if?" steps it may need, counting dots across areas as people do. The best draft wins.
  `cargo-bank.json` is a baked copy of the first 366 days and 100 practice boards, at each level.
- **Crews** (`crews.js`): 366 boards written by hand, one a day through 21 December 2027. After that they repeat, so add more by appending to the list (never reorder it: that would change past days).

Day 1 is 21 December 2026, and a new day starts at midnight on the device's clock.

## Working on it

```sh
node slack-tide/tests/cargo.test.cjs 40        # every generated board has exactly one answer
node slack-tide/tests/bank.test.cjs            # the baked boards: one answer each, no two alike
node slack-tide/tests/content.test.cjs         # word list and Crews boards
python3 -m http.server 8123 -d slack-tide &    # then open http://localhost:8123
node slack-tide/tests/play.test.cjs            # plays all three games in a phone-sized browser (needs Playwright)
node slack-tide/tests/cargo-ui.test.cjs        # touch, undo and hints in Cargo
node slack-tide/tests/sync.test.cjs            # two devices, one account
```

After changing `cargo.js`, bake the bank again (`tools/bake.cjs` says how) or stored days will not match the generator.

Word data: SCOWL, copyright 2000–2016 Kevin Atkinson, used under its permissive notice; extra accepted guesses from
`an-array-of-english-words` (MIT).
