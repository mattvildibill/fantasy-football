/* node slack-tide/tests/content.test.cjs : checks the word list and every Crews board. */
const assert = require('assert'), Crews = require('../crews.js'), W = require('../words.js');
Crews.forEach((b, i) => {
  assert.equal(b.length, 4, 'board ' + (i + 1));
  b.forEach(c => assert.equal(c.w.length, 4, `board ${i + 1}: ${c.t}`));
  const all = b.flatMap(c => c.w); assert.equal(new Set(all).size, 16, `board ${i + 1} repeats a word`);
  all.forEach(w => assert(/^[A-Z][A-Z -]{1,11}$/.test(w), w));
});
const ans = W.ANSWERS.flat(), g = new Set(W.GUESSES);
assert.equal(new Set(ans).size, ans.length); ans.forEach(w => assert(/^[a-z]{5}$/.test(w) && !g.has(w), w));
assert.deepEqual([...W.DECK].sort(), [...ans].sort(), 'the daily order holds every answer once');
const sets = Crews.flatMap(b => b.map(c => [...c.w].sort().join())); assert.equal(new Set(sets).size, sets.length, 'a group appears twice');
console.log(Crews.length, 'boards,', ans.length, 'answers,', g.size, 'extra guesses: all good');
