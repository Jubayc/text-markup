const assert = require('node:assert/strict');
const test = require('node:test');
const { applyArrowCellsToLine, createArrow } = require('../out/arrow.js');
const {
  normalizeTemporaryRanges,
  rebaseTemporaryRanges,
  removeRetainedRanges,
} = require('../out/temporaryPadding.js');

function renderArrow(start, end) {
  const cells = createArrow(start, end);
  if (!cells) {
    return undefined;
  }

  const minLine = Math.min(...cells.keys());
  const maxLine = Math.max(...cells.keys());
  const allCharacters = [...cells.values()].flatMap((row) => [...row.keys()]);
  const minCharacter = Math.min(...allCharacters);
  const maxCharacter = Math.max(...allCharacters);
  const rendered = [];

  for (let line = minLine; line <= maxLine; line += 1) {
    const row = cells.get(line);
    let text = '';
    for (let character = minCharacter; character <= maxCharacter; character += 1) {
      text += row?.get(character) ?? ' ';
    }
    rendered.push(text);
  }

  return rendered;
}

test('draws horizontal arrows in either direction', () => {
  assert.deepEqual(renderArrow({ line: 0, character: 0 }, { line: 0, character: 4 }), ['---->']);
  assert.deepEqual(renderArrow({ line: 0, character: 4 }, { line: 0, character: 0 }), ['<----']);
});

test('draws vertical arrows in either direction', () => {
  assert.deepEqual(renderArrow({ line: 0, character: 0 }, { line: 3, character: 0 }), ['|', '|', '|', 'v']);
  assert.deepEqual(renderArrow({ line: 3, character: 0 }, { line: 0, character: 0 }), ['^', '|', '|', '|']);
});

test('routes diagonally with right-angle corners and a vertical final segment', () => {
  assert.deepEqual(
    renderArrow({ line: 0, character: 0 }, { line: 3, character: 4 }),
    ['|    ', '+---+', '    |', '    v'],
  );
});

test('uses the horizontal direction when the final vertical segment is zero', () => {
  assert.deepEqual(
    renderArrow({ line: 0, character: 4 }, { line: 1, character: 0 }),
    ['    |', '<---+'],
  );
});

test('does not draw a zero-length arrow', () => {
  assert.equal(renderArrow({ line: 2, character: 3 }, { line: 2, character: 3 }), undefined);
});

test('pads an empty line only up to the requested character', () => {
  assert.equal(applyArrowCellsToLine('', new Map([[4, '|']])), '    |');
});

test('pads a short line only up to the requested character', () => {
  assert.equal(applyArrowCellsToLine('abc', new Map([[5, '|']])), 'abc  |');
});

test('preserves original trailing spaces when extending a line', () => {
  assert.equal(applyArrowCellsToLine('abc   ', new Map([[8, '|']])), 'abc     |');
});

test('replaces cells on a sufficiently long line and preserves following text', () => {
  assert.equal(applyArrowCellsToLine('abcdefgh', new Map([[2, '+']])), 'ab+defgh');
});

test('places multiple cells on the same line without losing existing characters', () => {
  assert.equal(
    applyArrowCellsToLine('abc', new Map([[5, '>'], [3, '-'], [4, '-']])),
    'abc-->',
  );
});

test('tracks temporary spaces around text inserted by the user', () => {
  assert.deepEqual(
    rebaseTemporaryRanges(
      [{ start: 3, end: 8 }],
      [{ rangeOffset: 5, rangeLength: 0, text: 'x' }],
    ),
    [{ start: 3, end: 5 }, { start: 6, end: 9 }],
  );
});

test('drops replaced temporary spaces and shifts the remaining range', () => {
  assert.deepEqual(
    rebaseTemporaryRanges(
      [{ start: 3, end: 8 }],
      [{ rangeOffset: 5, rangeLength: 2, text: 'Q' }],
    ),
    [{ start: 3, end: 5 }, { start: 6, end: 7 }],
  );
});

test('shifts temporary ranges when the user edits before them', () => {
  assert.deepEqual(
    rebaseTemporaryRanges(
      [{ start: 3, end: 8 }],
      [{ rangeOffset: 1, rangeLength: 0, text: 'x' }],
    ),
    [{ start: 4, end: 9 }],
  );
});

test('merges temporary padding appended in a later visible range', () => {
  const firstPadding = [{ start: 3, end: 5 }];
  const nextPadding = [{ rangeOffset: 5, rangeLength: 0, text: '   ' }];
  assert.deepEqual(
    normalizeTemporaryRanges([
      ...rebaseTemporaryRanges(firstPadding, nextPadding),
      { start: 5, end: 8 },
    ]),
    [{ start: 3, end: 8 }],
  );
});

test('keeps spaces before the final arrow cell and removes only trailing padding', () => {
  assert.deepEqual(
    removeRetainedRanges(
      [{ start: 5, end: 15 }, { start: 20, end: 30 }],
      [{ start: 5, end: 10 }, { start: 20, end: 25 }],
    ),
    [{ start: 10, end: 15 }, { start: 25, end: 30 }],
  );
});
