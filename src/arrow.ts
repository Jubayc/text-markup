export interface GridPoint {
  line: number;
  character: number;
}

export type ArrowCells = Map<number, Map<number, string>>;

export function applyArrowCellsToLine(
  originalLine: string,
  cells: Map<number, string>,
): string {
  let line = originalLine;
  for (const [character, value] of cells) {
    if (character >= line.length) {
      line = line.padEnd(character, ' ');
    }
    line = line.slice(0, character) + value + line.slice(character + 1);
  }
  return line;
}

export function createArrow(start: GridPoint, end: GridPoint): ArrowCells | undefined {
  const cells: ArrowCells = new Map();
  const setCell = (line: number, character: number, value: string): void => {
    let row = cells.get(line);
    if (!row) {
      row = new Map();
      cells.set(line, row);
    }
    row.set(character, value);
  };

  const lineDelta = end.line - start.line;
  const characterDelta = end.character - start.character;
  if (lineDelta === 0 && characterDelta === 0) {
    return undefined;
  }

  if (lineDelta === 0) {
    const direction = Math.sign(characterDelta);
    for (
      let character = start.character;
      character !== end.character;
      character += direction
    ) {
      setCell(start.line, character, '-');
    }
    setCell(end.line, end.character-1, direction > 0 ? '>' : '<');
    return cells;
  }

  if (characterDelta === 0) {
    const direction = Math.sign(lineDelta);
    for (let line = start.line; line !== end.line; line += direction) {
      setCell(line, start.character, '|');
    }
    setCell(end.line, end.character, direction > 0 ? 'v' : '^');
    return cells;
  }

  const firstVerticalDirection = Math.sign(lineDelta);
  const firstCornerLine = start.line + firstVerticalDirection;
  setCell(start.line, start.character, '|');
  setCell(firstCornerLine, start.character, '+');

  const horizontalDirection = Math.sign(characterDelta);
  const hasFinalVerticalSegment = firstCornerLine !== end.line;
  for (
    let character = start.character + horizontalDirection;
    character !== end.character;
    character += horizontalDirection
  ) {
    setCell(firstCornerLine, character, '-');
  }

  if (!hasFinalVerticalSegment) {
    setCell(
      end.line,
      end.character,
      horizontalDirection > 0 ? '>' : '<',
    );
    return cells;
  }

  setCell(firstCornerLine, end.character, '+');
  const finalVerticalDirection = Math.sign(end.line - firstCornerLine);
  for (
    let line = firstCornerLine + finalVerticalDirection;
    line !== end.line;
    line += finalVerticalDirection
  ) {
    setCell(line, end.character, '|');
  }
  setCell(end.line, end.character, finalVerticalDirection > 0 ? 'v' : '^');
  return cells;
}
