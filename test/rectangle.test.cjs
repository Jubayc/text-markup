const assert = require('node:assert/strict');
const test = require('node:test');
const { applyRectangleCellsToLine, createRectangle } = require('../out/rectangle.js');
const {
  rebaseTemporaryRanges,
  removeRetainedRanges,
} = require('../out/temporaryPadding.js');
const {
  rebaseHighlights,
  rebaseHighlightPositions,
} = require('../out/highlightLogic.js');

function renderRectangle(first, second) {
  const cells = createRectangle(first, second);
  if (!cells) {
    return undefined;
  }
  const top = Math.min(first.line, second.line);
  const bottom = Math.max(first.line, second.line);
  const left = Math.min(first.character, second.character);
  const right = Math.max(first.character, second.character);
  const rows = [];
  for (let line = top; line <= bottom; line += 1) {
    let row = '';
    for (let character = left; character <= right; character += 1) {
      row += cells.get(line).get(character) ?? ' ';
    }
    rows.push(row);
  }
  return rows;
}

test('draws the same rectangle regardless of the order of the four corners', () => {
  const corners = [
    { line: 1, character: 2 },
    { line: 4, character: 8 },
  ];
  const expected = ['+-----+', '|     |', '|     |', '+-----+'];
  assert.deepEqual(renderRectangle(corners[0], corners[1]), expected);
  assert.deepEqual(renderRectangle(corners[1], corners[0]), expected);
  assert.deepEqual(renderRectangle({ line: 1, character: 8 }, { line: 4, character: 2 }), expected);
  assert.deepEqual(renderRectangle({ line: 4, character: 2 }, { line: 1, character: 8 }), expected);
});

test('draws the minimum rectangle as two rows and two columns', () => {
  assert.deepEqual(
    renderRectangle({ line: 0, character: 0 }, { line: 1, character: 1 }),
    ['++', '++'],
  );
});

test('rejects points on the same row or column', () => {
  assert.equal(createRectangle({ line: 2, character: 1 }, { line: 2, character: 8 }), undefined);
  assert.equal(createRectangle({ line: 1, character: 4 }, { line: 6, character: 4 }), undefined);
  assert.equal(createRectangle({ line: 1, character: 4 }, { line: 1, character: 4 }), undefined);
});

test('overwrites only rectangle borders and preserves inner and outer text', () => {
  const rectangle = createRectangle({ line: 0, character: 1 }, { line: 2, character: 5 });
  assert.equal(applyRectangleCellsToLine('abcdefg', rectangle.get(0)), 'a+---+g');
  assert.equal(applyRectangleCellsToLine('h123456', rectangle.get(1)), 'h|234|6');
  assert.equal(applyRectangleCellsToLine('klmnopq', rectangle.get(2)), 'k+---+q');
});

test('pads blank and short lines only through the rectangle edge', () => {
  const rectangle = createRectangle({ line: 0, character: 2 }, { line: 2, character: 6 });
  assert.equal(applyRectangleCellsToLine('', rectangle.get(0)), '  +---+');
  assert.equal(applyRectangleCellsToLine('x', rectangle.get(1)), 'x |   |');
  assert.equal(applyRectangleCellsToLine('abc', rectangle.get(2)), 'ab+---+');
});

test('preserves padding needed to align the border and cleans only its unused tail', () => {
  assert.deepEqual(
    removeRetainedRanges(
      [{ start: 10, end: 20 }, { start: 30, end: 40 }],
      [{ start: 10, end: 16 }],
    ),
    [{ start: 16, end: 20 }, { start: 30, end: 40 }],
  );
});

test('removes temporary cells replaced by drawing while preserving other padding', () => {
  assert.deepEqual(
    rebaseTemporaryRanges(
      [{ start: 2, end: 8 }],
      [
        { rangeOffset: 3, rangeLength: 1, text: '+' },
        { rangeOffset: 7, rangeLength: 1, text: '+' },
      ],
    ),
    [{ start: 2, end: 3 }, { start: 4, end: 7 }],
  );
  assert.deepEqual(
    removeRetainedRanges(
      [{ start: 2, end: 3 }, { start: 4, end: 7 }],
      [{ start: 2, end: 6 }],
    ),
    [{ start: 6, end: 7 }],
  );
});

test('cancellation cleanup removes the temporary padding range', () => {
  assert.deepEqual(
    rebaseTemporaryRanges(
      [{ start: 4, end: 10 }],
      [{ rangeOffset: 4, rangeLength: 6, text: '' }],
    ),
    [],
  );
});

test('temporary space insertion and cleanup do not remove an existing highlight', () => {
  const highlighted = [{ start: 0, end: 3, color: 'orange' }];
  const afterPadding = rebaseHighlightPositions(highlighted, [
    { rangeOffset: 3, rangeLength: 0, text: '        ' },
  ]);
  const afterDrawing = rebaseHighlights(afterPadding, [
    { rangeOffset: 4, rangeLength: 1, text: '+' },
    { rangeOffset: 8, rangeLength: 1, text: '+' },
  ]);
  assert.deepEqual(
    rebaseHighlightPositions(afterDrawing, [
      { rangeOffset: 9, rangeLength: 2, text: '' },
    ]),
    highlighted,
  );
});
