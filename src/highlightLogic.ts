export const highlightPalette = [
  { id: 'green', label: 'Green', hex: '#00FF09', opacity: 0.45 },
  { id: 'coral', label: 'Coral', hex: '#FF6B6B', opacity: 0.65 },
  { id: 'orange', label: 'Orange (default)', hex: '#FF9100', opacity: 0.45 },
  { id: 'yellow', label: 'Yellow', hex: '#EEFF00', opacity: 0.55 },
  { id: 'blue', label: 'Blue', hex: '#0084FF', opacity: 0.55 },
  { id: 'cyan', label: 'Cyan', hex: '#00F7FF', opacity: 0.4 },
] as const;

export type HighlightColor = (typeof highlightPalette)[number]['id'];

export interface HighlightRange {
  start: number;
  end: number;
  color: HighlightColor;
}

export interface TextChange {
  rangeOffset: number;
  rangeLength: number;
  text: string;
}

export interface HighlightDocumentData {
  version: 1;
  highlights: HighlightRange[];
}

const paletteIds = new Set<string>(highlightPalette.map((color) => color.id));

export function companionFilePath(filePath: string): string {
  return filePath.replace(/\.txt$/i, '.highlights.json');
}

export function addHighlight(
  highlights: readonly HighlightRange[],
  selection: { start: number; end: number },
  color: HighlightColor,
): HighlightRange[] {
  if (selection.start >= selection.end) {
    return [...highlights];
  }
  return [
    ...highlights.filter(
      (highlight) => selection.start >= highlight.end || selection.end <= highlight.start,
    ),
    { ...selection, color },
  ].sort((left, right) => left.start - right.start);
}

export function removeIntersectingHighlights(
  highlights: readonly HighlightRange[],
  selection: { start: number; end: number },
): HighlightRange[] {
  return highlights.filter(
    (highlight) => selection.start >= highlight.end || selection.end <= highlight.start,
  );
}

export function rebaseHighlights(
  highlights: readonly HighlightRange[],
  changes: readonly TextChange[],
): HighlightRange[] {
  const rebased: HighlightRange[] = [];
  for (const highlight of highlights) {
    const touched = changes.some((change) => {
      const start = change.rangeOffset;
      const end = start + change.rangeLength;
      if (change.rangeLength === 0) {
        return start > highlight.start && start < highlight.end;
      }
      return start < highlight.end && end > highlight.start;
    });
    if (touched) {
      continue;
    }

    const start = mapHighlightOffset(highlight.start, 'right', changes);
    const end = mapHighlightOffset(highlight.end, 'left', changes);
    if (start < end) {
      rebased.push({ ...highlight, start, end });
    }
  }
  return rebased;
}

function mapHighlightOffset(
  offset: number,
  affinity: 'left' | 'right',
  changes: readonly TextChange[],
): number {
  let delta = 0;
  for (const change of changes) {
    const start = change.rangeOffset;
    const end = start + change.rangeLength;
    if (change.rangeLength === 0) {
      if (start < offset || (start === offset && affinity === 'right')) {
        delta += change.text.length;
      }
    } else if (end <= offset) {
      delta += change.text.length - change.rangeLength;
    }
  }
  return offset + delta;
}

export function parseHighlightDocument(serialized: string): HighlightRange[] {
  const data: unknown = JSON.parse(serialized);
  if (
    typeof data !== 'object' ||
    data === null ||
    !('version' in data) ||
    data.version !== 1 ||
    !('highlights' in data) ||
    !Array.isArray(data.highlights)
  ) {
    throw new Error('Invalid highlight document format.');
  }

  const highlights: HighlightRange[] = [];
  for (const value of data.highlights) {
    if (
      typeof value !== 'object' ||
      value === null ||
      !('start' in value) ||
      !('end' in value) ||
      !('color' in value) ||
      typeof value.start !== 'number' ||
      !Number.isInteger(value.start) ||
      value.start < 0 ||
      typeof value.end !== 'number' ||
      !Number.isInteger(value.end) ||
      value.end <= value.start ||
      typeof value.color !== 'string' ||
      !paletteIds.has(value.color)
    ) {
      throw new Error('Invalid highlight entry.');
    }
    const color = highlightPalette.find((entry) => entry.id === value.color)?.id;
    if (!color) {
      throw new Error('Invalid highlight color.');
    }
    highlights.push({ start: value.start, end: value.end, color });
  }

  highlights.sort((left, right) => left.start - right.start);
  for (let index = 1; index < highlights.length; index += 1) {
    if (highlights[index].start < highlights[index - 1].end) {
      throw new Error('Overlapping highlights are not valid.');
    }
  }
  return highlights;
}

export function serializeHighlightDocument(
  highlights: readonly HighlightRange[],
): string {
  const data: HighlightDocumentData = { version: 1, highlights: [...highlights] };
  return `${JSON.stringify(data, null, 2)}\n`;
}

export function rebaseHighlightPositions(
  highlights: readonly HighlightRange[],
  changes: readonly TextChange[],
): HighlightRange[] {
  return highlights.map((highlight) => ({
    ...highlight,
    start: mapHighlightOffset(highlight.start, 'right', changes),
    end: mapHighlightOffset(highlight.end, 'left', changes),
  }));
}
