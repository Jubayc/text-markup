export interface OffsetRange {
  start: number;
  end: number;
}

export interface OffsetChange {
  rangeOffset: number;
  rangeLength: number;
  text: string;
}

export function mapOffset(
  offset: number,
  affinity: 'left' | 'right',
  changes: readonly OffsetChange[],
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

export function normalizeTemporaryRanges(ranges: OffsetRange[]): OffsetRange[] {
  const sorted = ranges
    .filter((range) => range.start < range.end)
    .sort((left, right) => left.start - right.start);
  const normalized: OffsetRange[] = [];
  for (const range of sorted) {
    const previous = normalized[normalized.length - 1];
    if (previous && range.start <= previous.end) {
      previous.end = Math.max(previous.end, range.end);
    } else {
      normalized.push({ ...range });
    }
  }
  return normalized;
}

export function rebaseTemporaryRanges(
  ranges: readonly OffsetRange[],
  changes: readonly OffsetChange[],
): OffsetRange[] {
  const rebased: OffsetRange[] = [];
  for (const range of ranges) {
    let segments: OffsetRange[] = [{ ...range }];
    for (const change of changes) {
      const start = change.rangeOffset;
      const end = start + change.rangeLength;
      if (change.rangeLength === 0) {
        segments = segments.flatMap((segment) => {
          if (start <= segment.start || start >= segment.end) {
            return [segment];
          }
          return [
            { start: segment.start, end: start },
            { start, end: segment.end },
          ];
        });
      } else {
        segments = segments.flatMap((segment) => {
          if (end <= segment.start || start >= segment.end) {
            return [segment];
          }
          const remaining: OffsetRange[] = [];
          if (start > segment.start) {
            remaining.push({ start: segment.start, end: start });
          }
          if (end < segment.end) {
            remaining.push({ start: end, end: segment.end });
          }
          return remaining;
        });
      }
    }

    for (const segment of segments) {
      const start = mapOffset(segment.start, 'right', changes);
      const end = mapOffset(segment.end, 'left', changes);
      if (start < end) {
        rebased.push({ start, end });
      }
    }
  }
  return normalizeTemporaryRanges(rebased);
}
