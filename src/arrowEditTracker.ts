export interface ArrowEditFlags {
  internal: boolean;
  temporary: boolean;
}

const edits = new Map<string, Map<number, ArrowEditFlags>>();

export function trackArrowEdit(
  documentUri: string,
  version: number,
  temporary: boolean,
): void {
  let documentEdits = edits.get(documentUri);
  if (!documentEdits) {
    documentEdits = new Map();
    edits.set(documentUri, documentEdits);
  }
  documentEdits.set(version, { internal: true, temporary });
}

export function getArrowEdit(
  documentUri: string,
  version: number,
): ArrowEditFlags | undefined {
  return edits.get(documentUri)?.get(version);
}

export function clearArrowEdit(documentUri: string, version: number): void {
  const documentEdits = edits.get(documentUri);
  if (!documentEdits) {
    return;
  }
  documentEdits.delete(version);
  if (documentEdits.size === 0) {
    edits.delete(documentUri);
  }
}
