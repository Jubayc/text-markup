import * as vscode from 'vscode';
import { createArrow, type GridPoint } from './arrow';
import { createRectangle } from './rectangle';
import {
  mapOffset,
  normalizeTemporaryRanges,
  removeRetainedRanges,
  rebaseTemporaryRanges,
  type OffsetChange,
  type OffsetRange,
} from './temporaryPadding';
import { clearArrowEdit, trackArrowEdit } from './arrowEditTracker';
import { HighlightController } from './highlights';

const commandId = 'my-vscode-extension.drawArrow';
const rectangleCommandId = 'my-vscode-extension.drawRectangle';
const cancelCommandId = 'my-vscode-extension.cancelDrawing';
const drawingContextKey = 'my-vscode-extension.arrowDrawing';

type DrawingMode = 'arrow' | 'rectangle';

interface InsertedPadding {
  line: number;
  offset: number;
  length: number;
}

interface DrawingState {
  mode: DrawingMode;
  documentUri: string;
  editor: vscode.TextEditor;
  start: GridPoint;
  statusMessage: vscode.Disposable;
  temporaryRanges: OffsetRange[];
  internalEditVersions: Set<number>;
  hasPrepared: boolean;
  preparing: boolean;
  prepareAgain: boolean;
  finishing: boolean;
}

let drawingState: DrawingState | undefined;

function isTxtDocument(document: vscode.TextDocument): boolean {
  return document.uri.path.toLowerCase().endsWith('.txt');
}

function visibleLineNumbers(editor: vscode.TextEditor): number[] {
  const lines = new Set<number>();
  for (const range of editor.visibleRanges) {
    let lastLine = range.end.line;
    if (range.end.character === 0 && lastLine > range.start.line) {
      lastLine -= 1;
    }
    for (let line = range.start.line; line <= lastLine; line += 1) {
      if (line >= 0 && line < editor.document.lineCount) {
        lines.add(line);
      }
    }
  }
  return [...lines];
}

function setDrawingContext(enabled: boolean): void {
  void vscode.commands.executeCommand('setContext', drawingContextKey, enabled);
}

function clearDrawingState(state: DrawingState): void {
  if (drawingState === state) {
    drawingState = undefined;
    setDrawingContext(false);
  }
  state.statusMessage.dispose();
}

async function removeTemporaryPadding(
  editor: vscode.TextEditor,
  state: DrawingState,
  undoStops: { undoStopBefore: boolean; undoStopAfter: boolean },
): Promise<boolean> {
  const document = editor.document;
  const deletions: vscode.Range[] = [];
  for (const range of state.temporaryRanges) {
    const start = document.positionAt(range.start);
    const end = document.positionAt(range.end);
    const currentText = document.getText(new vscode.Range(start, end));
    if (currentText !== ' '.repeat(range.end - range.start)) {
      void vscode.window.showErrorMessage(
        'Impossible de nettoyer tous les espaces temporaires sans risquer de modifier votre texte.',
      );
      return false;
    }
    deletions.push(new vscode.Range(start, end));
  }
  if (deletions.length === 0) {
    return true;
  }

  if (document.isClosed) {
    const edit = new vscode.WorkspaceEdit();
    for (const range of deletions) {
      edit.delete(document.uri, range);
    }
    return vscode.workspace.applyEdit(edit);
  }

  const expectedVersion = document.version + 1;
  state.internalEditVersions.add(expectedVersion);
  trackArrowEdit(document.uri.toString(), expectedVersion, true);
  try {
    const applied = await editor.edit((builder) => {
      for (const range of deletions) {
        builder.delete(range);
      }
    }, undoStops);
    clearArrowEdit(document.uri.toString(), expectedVersion);
    if (!applied) {
      state.internalEditVersions.delete(expectedVersion);
    } else {
      state.temporaryRanges = [];
    }
    return applied;
  } catch (error) {
    state.internalEditVersions.delete(expectedVersion);
    clearArrowEdit(document.uri.toString(), expectedVersion);
    void vscode.window.showErrorMessage(`Impossible de nettoyer les espaces temporaires : ${String(error)}`);
    return false;
  }
}

async function cancelDrawing(
  state: DrawingState,
  editor: vscode.TextEditor = state.editor,
): Promise<void> {
  if (state.finishing) {
    return;
  }
  clearDrawingState(state);
  const applied = await removeTemporaryPadding(editor, state, {
    undoStopBefore: true,
    undoStopAfter: true,
  });
  if (!applied && !editor.document.isClosed) {
    void vscode.window.showErrorMessage('Les espaces temporaires n’ont pas pu être supprimés.');
  }
}

async function prepareVisibleLines(state: DrawingState): Promise<void> {
  state.prepareAgain = true;
  if (state.preparing || state.finishing) {
    return;
  }

  state.preparing = true;
  try {
    while (state.prepareAgain && drawingState === state && !state.finishing) {
      state.prepareAgain = false;
      const editor = state.editor;
      const document = editor.document;
      const lineNumbers = visibleLineNumbers(editor);
      if (lineNumbers.length === 0) {
        lineNumbers.push(state.start.line);
      }

      const lines = lineNumbers.map((line) => document.lineAt(line));
      const maximumLength = Math.max(...lines.map((line) => line.text.length));
      const additions: InsertedPadding[] = [];
      for (const line of lines) {
        const paddingLength = maximumLength - line.text.length;
        if (paddingLength <= 0) {
          continue;
        }
        additions.push({
          line: line.lineNumber,
          offset: document.offsetAt(line.range.end),
          length: paddingLength,
        });
      }

      if (additions.length === 0) {
        continue;
      }

      const expectedVersion = document.version + 1;
      state.internalEditVersions.add(expectedVersion);
      trackArrowEdit(document.uri.toString(), expectedVersion, true);
      try {
        const applied = await editor.edit((builder) => {
          for (const addition of additions) {
            const line = document.lineAt(addition.line);
            builder.insert(line.range.end, ' '.repeat(addition.length));
          }
        }, {
          undoStopBefore: !state.hasPrepared,
          undoStopAfter: false,
        });
        clearArrowEdit(document.uri.toString(), expectedVersion);
        if (!applied) {
          state.internalEditVersions.delete(expectedVersion);
          void vscode.window.showErrorMessage('Impossible de préparer les lignes visibles.');
          await cancelDrawing(state);
          return;
        }
      } catch (error) {
        state.internalEditVersions.delete(expectedVersion);
        clearArrowEdit(document.uri.toString(), expectedVersion);
        void vscode.window.showErrorMessage(`Impossible de préparer les lignes visibles : ${String(error)}`);
        await cancelDrawing(state);
        return;
      }

      const insertions = additions.map((addition) => ({
        rangeOffset: addition.offset,
        rangeLength: 0,
        text: ' '.repeat(addition.length),
      }));
      const rebased = rebaseTemporaryRanges(state.temporaryRanges, insertions);
      const newRanges = additions.map((addition) => {
        const start = mapOffset(addition.offset, 'left', insertions);
        return { start, end: start + addition.length };
      });
      state.temporaryRanges = normalizeTemporaryRanges([...rebased, ...newRanges]);
      state.hasPrepared = true;
    }
  } finally {
    state.preparing = false;
  }
}

async function drawRectangleInEditor(
  state: DrawingState,
  editor: vscode.TextEditor,
  end: GridPoint,
): Promise<void> {
  const rectangle = createRectangle(state.start, end);
  if (!rectangle) {
    await cancelDrawing(state);
    return;
  }
  await applyDrawing(state, editor, rectangle);
}

async function applyDrawing(
  state: DrawingState,
  editor: vscode.TextEditor,
  cellsByLine: ReadonlyMap<number, ReadonlyMap<number, string>>,
): Promise<void> {
  state.finishing = true;
  const document = editor.document;
  const changes: OffsetChange[] = [];
  const expectedVersion = document.version + 1;
  state.internalEditVersions.add(expectedVersion);
  if (state.mode === 'arrow') {
    trackArrowEdit(document.uri.toString(), expectedVersion, false);
  }
  try {
    const applied = await editor.edit((builder) => {
      for (const [lineNumber, cells] of cellsByLine) {
        if (cells.size === 0) {
          continue;
        }
        const line = document.lineAt(lineNumber);
        const lastCharacter = Math.max(...cells.keys());
        if (lastCharacter >= line.text.length) {
          const appended = Array.from(
            { length: lastCharacter - line.text.length + 1 },
            (_, index) => cells.get(line.text.length + index) ?? ' ',
          ).join('');
          builder.insert(line.range.end, appended);
          changes.push({
            rangeOffset: document.offsetAt(line.range.end),
            rangeLength: 0,
            text: appended,
          });
        }

        for (const [character, value] of cells) {
          if (character >= line.text.length || line.text[character] === value) {
            continue;
          }
          const start = new vscode.Position(lineNumber, character);
          builder.replace(new vscode.Range(start, start.translate(0, 1)), value);
          changes.push({
            rangeOffset: document.offsetAt(start),
            rangeLength: 1,
            text: value,
          });
        }
      }
    }, {
      undoStopBefore: !state.hasPrepared,
      undoStopAfter: false,
    });
    clearArrowEdit(document.uri.toString(), expectedVersion);
    if (!applied) {
      state.internalEditVersions.delete(expectedVersion);
      void vscode.window.showErrorMessage('Impossible d’écrire le dessin dans le fichier.');
      await removeTemporaryPadding(editor, state, {
        undoStopBefore: false,
        undoStopAfter: true,
      });
      return;
    }

    state.temporaryRanges = rebaseTemporaryRanges(state.temporaryRanges, changes);
    const retainedAlignment: OffsetRange[] = [];
    for (const [lineNumber, cells] of cellsByLine) {
      if (cells.size === 0) {
        continue;
      }
      const lastDrawnCharacter = Math.max(...cells.keys());
      const requiredEnd = document.offsetAt(new vscode.Position(lineNumber, lastDrawnCharacter + 1));
      for (const range of state.temporaryRanges) {
        const start = document.positionAt(range.start);
        if (start.line === lineNumber && requiredEnd > range.start) {
          retainedAlignment.push({
            start: range.start,
            end: Math.min(range.end, requiredEnd),
          });
        }
      }
    }
    state.temporaryRanges = removeRetainedRanges(state.temporaryRanges, retainedAlignment);
    const cleaned = await removeTemporaryPadding(editor, state, {
      undoStopBefore: false,
      undoStopAfter: true,
    });
    if (!cleaned && !document.isClosed) {
      void vscode.window.showErrorMessage('Les espaces temporaires inutilisés n’ont pas pu être supprimés.');
    }
  } catch (error) {
    state.internalEditVersions.delete(expectedVersion);
    clearArrowEdit(document.uri.toString(), expectedVersion);
    void vscode.window.showErrorMessage(`Impossible d’écrire le dessin : ${String(error)}`);
    await removeTemporaryPadding(editor, state, {
      undoStopBefore: false,
      undoStopAfter: true,
    });
  } finally {
    clearDrawingState(state);
  }
}

async function drawInEditor(
  state: DrawingState,
  editor: vscode.TextEditor,
  end: GridPoint,
): Promise<void> {
  if (state.mode === 'rectangle') {
    await drawRectangleInEditor(state, editor, end);
    return;
  }

  const arrow = createArrow(state.start, end);
  if (!arrow) {
    void vscode.window.showInformationMessage('Choisissez un point d’arrivée différent du départ.');
  }
  await applyDrawing(state, editor, arrow ?? new Map());
}

export function activate(context: vscode.ExtensionContext): void {
  new HighlightController(context);
  const startDrawing = async (mode: DrawingMode): Promise<void> => {
    const editor = vscode.window.activeTextEditor;
    if (!editor || !isTxtDocument(editor.document)) {
      void vscode.window.showErrorMessage('Cette commande est disponible uniquement dans les fichiers .txt.');
      return;
    }

    if (drawingState) {
      await cancelDrawing(drawingState);
    }
    const state: DrawingState = {
      mode,
      documentUri: editor.document.uri.toString(),
      editor,
      start: editor.selection.active,
      statusMessage: vscode.window.setStatusBarMessage(
        mode === 'arrow'
          ? 'Cliquez dans le même fichier .txt pour choisir l’arrivée de la flèche. Échap annule.'
          : 'Cliquez dans le même fichier .txt pour choisir le coin opposé du rectangle. Échap annule.',
      ),
      temporaryRanges: [],
      internalEditVersions: new Set(),
      hasPrepared: false,
      preparing: false,
      prepareAgain: false,
      finishing: false,
    };
    drawingState = state;
    setDrawingContext(true);
    await prepareVisibleLines(state);
  };

  context.subscriptions.push(
    vscode.commands.registerCommand(commandId, async () => startDrawing('arrow')),
    vscode.commands.registerCommand(rectangleCommandId, async () => startDrawing('rectangle')),
    vscode.commands.registerCommand(cancelCommandId, async () => {
      if (drawingState) {
        await cancelDrawing(drawingState);
      }
    }),
    vscode.window.onDidChangeTextEditorSelection(async (event) => {
      const state = drawingState;
      if (
        !state ||
        state.finishing ||
        event.kind !== vscode.TextEditorSelectionChangeKind.Mouse
      ) {
        return;
      }

      const editor = event.textEditor;
      if (
        editor.document.uri.toString() !== state.documentUri ||
        !isTxtDocument(editor.document)
      ) {
        await cancelDrawing(state);
        void vscode.window.showErrorMessage('Le point d’arrivée doit être dans le même fichier .txt.');
        return;
      }

      state.editor = editor;
      await drawInEditor(state, editor, editor.selection.active);
    }),
    vscode.window.onDidChangeTextEditorVisibleRanges((event) => {
      const state = drawingState;
      if (
        state &&
        !state.finishing &&
        event.textEditor.document.uri.toString() === state.documentUri
      ) {
        state.editor = event.textEditor;
        void prepareVisibleLines(state);
      }
    }),
    vscode.workspace.onDidChangeTextDocument((event) => {
      const state = drawingState;
      if (
        !state ||
        state.finishing ||
        event.document.uri.toString() !== state.documentUri
      ) {
        return;
      }
      if (state.internalEditVersions.delete(event.document.version)) {
        clearArrowEdit(state.documentUri, event.document.version);
        return;
      }

      state.temporaryRanges = rebaseTemporaryRanges(
        state.temporaryRanges,
        event.contentChanges,
      );
      void cancelDrawing(state, state.editor);
    }),
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      const state = drawingState;
      if (state && (!editor || editor.document.uri.toString() !== state.documentUri)) {
        void cancelDrawing(state);
      } else if (state && editor) {
        state.editor = editor;
      }
    }),
    vscode.workspace.onDidCloseTextDocument((document) => {
      const state = drawingState;
      if (state && document.uri.toString() === state.documentUri) {
        void cancelDrawing(state);
      }
    }),
    { dispose: () => {
      if (drawingState) {
        void cancelDrawing(drawingState);
      }
    } },
  );
}

export async function deactivate(): Promise<void> {
  if (drawingState) {
    await cancelDrawing(drawingState);
  }
}
