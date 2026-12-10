const assert = require('node:assert/strict');
const test = require('node:test');
const {
  addHighlight,
  companionFilePath,
  highlightPalette,
  parseHighlightDocument,
  rebaseHighlightPositions,
  rebaseHighlights,
  removeIntersectingHighlights,
  serializeHighlightDocument,
} = require('../out/highlightLogic.js');

const existing = [
  { start: 2, end: 6, color: 'green' },
  { start: 9, end: 14, color: 'blue' },
];

test('uses orange as the fixed default highlight color', () => {
  assert.deepEqual(
    addHighlight([], { start: 1, end: 4 }, 'orange'),
    [{ start: 1, end: 4, color: 'orange' }],
  );
  assert.equal(highlightPalette.find((color) => color.id === 'orange').hex, '#FF9100');
  assert.equal(highlightPalette.find((color) => color.id === 'orange').opacity, 0.45);
});

test('supports the exact highlight palette and selected colors', () => {
  assert.deepEqual(
    highlightPalette.map(({ label, hex, opacity }) => [label, hex, opacity]),
    [
      ['Green', '#00FF09', 0.45],
      ['Coral', '#FF6B6B', 0.65],
      ['Orange (default)', '#FF9100', 0.45],
      ['Yellow', '#EEFF00', 0.55],
      ['Blue', '#0084FF', 0.55],
      ['Cyan', '#00F7FF', 0.4],
    ],
  );
  assert.deepEqual(
    addHighlight([], { start: 4, end: 8 }, 'coral'),
    [{ start: 4, end: 8, color: 'coral' }],
  );
});

test('replaces every old highlight overlapping the new selection', () => {
  assert.deepEqual(
    addHighlight(existing, { start: 5, end: 11 }, 'orange'),
    [
      { start: 5, end: 11, color: 'orange' },
    ],
  );
});

test('removes whole highlights that intersect the selection', () => {
  assert.deepEqual(
    removeIntersectingHighlights(existing, { start: 5, end: 10 }),
    [],
  );
  assert.deepEqual(
    removeIntersectingHighlights(existing, { start: 6, end: 9 }),
    existing,
  );
});

test('serializes and restores persisted ranges and colors', () => {
  const serialized = serializeHighlightDocument(existing);
  assert.deepEqual(parseHighlightDocument(serialized), existing);
  assert.throws(() => parseHighlightDocument('not json'));
  assert.throws(() => parseHighlightDocument('{"version":1,"highlights":[{"start":0,"end":2,"color":"unknown"}]}'));
});

test('uses an isolated companion file beside each text file', () => {
  assert.equal(companionFilePath('C:/notes.txt'), 'C:/notes.highlights.json');
  assert.equal(companionFilePath('C:/class/cours.txt'), 'C:/class/cours.highlights.json');
});

test('shifts ranges after earlier edits and preserves exact boundary insertions', () => {
  assert.deepEqual(
    rebaseHighlights([{ start: 3, end: 8, color: 'orange' }], [
      { rangeOffset: 1, rangeLength: 0, text: 'abc' },
      { rangeOffset: 3, rangeLength: 0, text: 'x' },
      { rangeOffset: 8, rangeLength: 0, text: 'y' },
    ]),
    [{ start: 7, end: 12, color: 'orange' }],
  );
});

test('removes a whole range touched by a multiline or interior edit', () => {
  assert.deepEqual(
    rebaseHighlights(
      [{ start: 2, end: 12, color: 'yellow' }, { start: 15, end: 20, color: 'cyan' }],
      [
        { rangeOffset: 6, rangeLength: 3, text: '\nnew\nline' },
        { rangeOffset: 18, rangeLength: 1, text: '' },
      ],
    ),
    [],
  );
});

test('applies multiple changes in original document coordinates', () => {
  assert.deepEqual(
    rebaseHighlights([{ start: 20, end: 24, color: 'blue' }], [
      { rangeOffset: 2, rangeLength: 0, text: 'abc' },
      { rangeOffset: 10, rangeLength: 2, text: '' },
    ]),
    [{ start: 21, end: 25, color: 'blue' }],
  );
});

test('preserves highlight ranges while arrow drawing edits the text', () => {
  assert.deepEqual(
    rebaseHighlightPositions([{ start: 4, end: 9, color: 'green' }], [
      { rangeOffset: 0, rangeLength: 0, text: '   ' },
      { rangeOffset: 12, rangeLength: 3, text: '' },
    ]),
    [{ start: 7, end: 12, color: 'green' }],
  );
});
