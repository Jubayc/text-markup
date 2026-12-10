import type { GridPoint } from './arrow';

export type RectangleCells = Map<number, Map<number, string>>;

export function createRectangle(
  first: GridPoint,
  second: GridPoint,
): RectangleCells | undefined {
  const top = Math.min(first.line, second.line);
  const bottom = Math.max(first.line, second.line);
  const left = Math.min(first.character, second.character);
  const right = Math.max(first.character, second.character);
  if (top === bottom || left === right) {
    return undefined;
  }

  const cells: RectangleCells = new Map();
  for (let line = top; line <= bottom; line += 1) {
    const row = new Map<number, string>();
    for (let character = left; character <= right; character += 1) {
      const horizontalEdge = line === top || line === bottom;
      const verticalEdge = character === left || character === right;
      if (!horizontalEdge && !verticalEdge) {
        continue;
      }

      const corner = horizontalEdge && verticalEdge;
      row.set(character, corner ? '+' : horizontalEdge ? '-' : '|');
    }
    cells.set(line, row);
  }
  return cells;
}

export function applyRectangleCellsToLine(
  originalLine: string,
  cells: ReadonlyMap<number, string>,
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
