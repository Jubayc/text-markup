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
  preparation?: Promise<void>;
  preparationChanges?: { version: number; changes: readonly OffsetChange[] }[];
  prepareAgain: boolean;
  cancelled: boolean;
  cancellation?: Promise<boolean>;
  finishing: boolean;
}

let drawingState: DrawingState | undefined;
const pendingCleanups = new WeakMap<vscode.TextDocument, DrawingState>();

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
    state.statusMessage.dispose();
  }
  if (!drawingState) {
    const document = vscode.window.activeTextEditor?.document;
    setDrawingContext(!!document && pendingCleanups.has(document));
  }
}

async function removeTemporaryPadding(
  editor: vscode.TextEditor,
  state: DrawingState,
  undoStops: { undoStopBefore: boolean; undoStopAfter: boolean },
): Promise<boolean> {
  const document = editor.document;
  if (state.cancelled && document.isClosed) {
    return state.temporaryRanges.length === 0;
  }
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

  const expectedVersion = document.version + 1;
  trackArrowEdit(document.uri.toString(), expectedVersion, true);
  try {
    let applied: boolean;
    if (document.isClosed || (state.cancelled && !vscode.window.visibleTextEditors.includes(editor))) {
      const edit = new vscode.WorkspaceEdit();
      for (const range of deletions) {
        edit.delete(document.uri, range);
      }
      applied = await vscode.workspace.applyEdit(edit);
    } else {
      applied = await editor.edit((builder) => {
        for (const range of deletions) {
          builder.delete(range);
        }
      }, undoStops);
    }
    if (applied) {
      state.temporaryRanges = [];
    }
    return applied;
  } catch (error) {
    void vscode.window.showErrorMessage(`Impossible de nettoyer les espaces temporaires : ${String(error)}`);
    return false;
  } finally {
    clearArrowEdit(document.uri.toString(), expectedVersion);
  }
}

function cancelDrawing(state: DrawingState): Promise<boolean> {
  if (state.finishing) {
    return Promise.resolve(false);
  }
  if (state.cancellation) {
    return state.cancellation;
  }
  state.cancelled = true;
  const document = state.editor.document;
  pendingCleanups.set(document, state);
  state.cancellation = Promise.resolve(state.preparation).then(async () => {
    const applied = await removeTemporaryPadding(state.editor, state, {
      undoStopBefore: true,
      undoStopAfter: true,
    });
    if (applied) {
      pendingCleanups.delete(document);
    } else {
      void vscode.window.showErrorMessage('Les espaces temporaires n’ont pas pu être supprimés.');
    }
    return applied;
  }).finally(() => {
    state.cancellation = undefined;
    clearDrawingState(state);
  });
  return state.cancellation;
}

async function prepareVisibleLines(state: DrawingState): Promise<void> {
  if (state.cancelled || state.finishing) {
    return;
  }
  state.prepareAgain = true;
  if (state.preparation) {
    return;
  }

  let finishPreparation!: () => void;
  state.preparation = new Promise<void>((resolve) => { finishPreparation = resolve; });
  try {
    while (state.prepareAgain && drawingState === state && !state.cancelled && !state.finishing) {
      state.prepareAgain = false;
      const editor = state.editor;
      const document = editor.document;
      const lineNumbers = visibleLineNumbers(editor);
      if (lineNumbers.length === 0) {
        lineNumbers.push(state.start.line);
      }

      const lines = lineNumbers.map((line) => document.lineAt(line));
      const maximumLength = Math.max(80,...lines.map((line) => line.text.length));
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
      const changes: NonNullable<DrawingState['preparationChanges']> = [];
      state.preparationChanges = changes;
      let applied = false;
      try {
        applied = await editor.edit((builder) => {
          for (const addition of additions) {
            const line = document.lineAt(addition.line);
            builder.insert(line.range.end, ' '.repeat(addition.length));
          }
        }, {
          undoStopBefore: !state.hasPrepared,
          undoStopAfter: false,
        });
        if (!applied) {
          void vscode.window.showErrorMessage('Impossible de préparer les lignes visibles.');
          void cancelDrawing(state);
          return;
        }
      } finally {
        clearArrowEdit(document.uri.toString(), expectedVersion);
        if (!applied) {
          state.internalEditVersions.delete(expectedVersion);
          for (const change of changes) {
            state.temporaryRanges = rebaseTemporaryRanges(state.temporaryRanges, change.changes);
          }
        }
        state.preparationChanges = undefined;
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
      // Apply any user edits that arrived after VS Code inserted the spaces.
      for (const change of changes) {
        if (change.version !== expectedVersion) {
          state.temporaryRanges = rebaseTemporaryRanges(state.temporaryRanges, change.changes);
        }
      }
      state.hasPrepared = true;
    }
  } catch (error) {
    void vscode.window.showErrorMessage(`Impossible de préparer les lignes visibles : ${String(error)}`);
    void cancelDrawing(state);
  } finally {
    state.preparation = undefined;
    finishPreparation();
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
    if (drawingState || vscode.window.activeTextEditor !== editor) {
      return;
    }
    const pending = pendingCleanups.get(editor.document);
    if (pending) {
      pending.editor = editor;
      if (!(await cancelDrawing(pending)) || drawingState || vscode.window.activeTextEditor !== editor) {
        return;
      }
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
      prepareAgain: false,
      cancelled: false,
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
      const editor = vscode.window.activeTextEditor;
      const state = drawingState ?? (editor && pendingCleanups.get(editor.document));
      if (state) {
        if (editor?.document === state.editor.document) {
          state.editor = editor;
        }
        await cancelDrawing(state);
      }
    }),
    vscode.window.onDidChangeTextEditorSelection(async (event) => {
      const state = drawingState;
      if (
        !state ||
        state.cancelled ||
        state.finishing ||
        event.kind !== vscode.TextEditorSelectionChangeKind.Mouse
      ) {
        return;
      }

      const editor = event.textEditor;
      if (
        editor.document !== state.editor.document ||
        !isTxtDocument(editor.document)
      ) {
        await cancelDrawing(state);
        void vscode.window.showErrorMessage('Le point d’arrivée doit être dans le même fichier .txt.');
        return;
      }

      const end = editor.selection.active;
      if (state.preparation) {
        await state.preparation;
      }
      if (drawingState === state && !state.cancelled && !state.finishing) {
        state.editor = editor;
        await drawInEditor(state, editor, end);
      }
    }),
    vscode.window.onDidChangeTextEditorVisibleRanges((event) => {
      const state = drawingState;
      if (
        state &&
        !state.cancelled &&
        !state.finishing &&
        event.textEditor.document === state.editor.document
      ) {
        state.editor = event.textEditor;
        void prepareVisibleLines(state);
      }
    }),
    vscode.workspace.onDidChangeTextDocument((event) => {
      const { document, contentChanges } = event;
      const state = drawingState?.editor.document === document ? drawingState : pendingCleanups.get(document);
      if (!state || state.finishing || contentChanges.length === 0) {
        return;
      }
      const internal = state.internalEditVersions.delete(document.version);
      if (state.preparationChanges) {
        state.preparationChanges.push({ version: document.version, changes: contentChanges });
      } else if (!internal) {
        state.temporaryRanges = rebaseTemporaryRanges(state.temporaryRanges, contentChanges);
      }
      if (!internal && !state.cancelled) {
        void cancelDrawing(state);
      }
    }),
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      const state = drawingState;
      if (state && editor?.document !== state.editor.document) {
        void cancelDrawing(state);
      } else if (state && editor) {
        state.editor = editor;
      } else {
        setDrawingContext(!!editor && pendingCleanups.has(editor.document));
      }
    }),
    vscode.workspace.onDidCloseTextDocument((document) => {
      const state = drawingState;
      if (state?.editor.document === document) {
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
