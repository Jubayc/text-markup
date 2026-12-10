import * as vscode from 'vscode';
import { getArrowEdit } from './arrowEditTracker';
import {
  addHighlight,
  companionFilePath,
  highlightPalette,
  parseHighlightDocument,
  rebaseHighlightPositions,
  rebaseHighlights,
  removeIntersectingHighlights,
  serializeHighlightDocument,
  type HighlightColor,
  type HighlightRange,
  type TextChange,
} from './highlightLogic';

const defaultCommand = 'my-vscode-extension.highlight';
const chooseColorCommand = 'my-vscode-extension.chooseHighlightColor';
const removeCommand = 'my-vscode-extension.removeHighlight';

interface DocumentHighlights {
  document: vscode.TextDocument;
  uri: vscode.Uri;
  companionUri: vscode.Uri;
  highlights: HighlightRange[];
  updateQueue: Promise<void>;
  writeQueue: Promise<void>;
  savePending: boolean;
}

function isTxtDocument(document: vscode.TextDocument): boolean {
  return document.uri.path.toLowerCase().endsWith('.txt');
}

function selectionOffsets(editor: vscode.TextEditor): { start: number; end: number } {
  const first = editor.document.offsetAt(editor.selection.start);
  const second = editor.document.offsetAt(editor.selection.end);
  return { start: Math.min(first, second), end: Math.max(first, second) };
}

function cssColor(color: (typeof highlightPalette)[number]): string {
  const red = Number.parseInt(color.hex.slice(1, 3), 16);
  const green = Number.parseInt(color.hex.slice(3, 5), 16);
  const blue = Number.parseInt(color.hex.slice(5, 7), 16);
  return `rgba(${red}, ${green}, ${blue}, ${color.opacity})`;
}

export class HighlightController implements vscode.Disposable {
  private readonly documents = new Map<string, DocumentHighlights>();
  private readonly decorations = new Map<HighlightColor, vscode.TextEditorDecorationType>();
  private readonly disposables: vscode.Disposable[] = [];

  constructor(context: vscode.ExtensionContext) {
    for (const color of highlightPalette) {
      const decoration = vscode.window.createTextEditorDecorationType({
        backgroundColor: cssColor(color),
      });
      this.decorations.set(color.id, decoration);
      this.disposables.push(decoration);
    }

    this.disposables.push(
      vscode.commands.registerCommand(defaultCommand, async () => {
        await this.applyToSelection('orange');
      }),
      vscode.commands.registerCommand(chooseColorCommand, async () => {
        const selected = await vscode.window.showQuickPick(
          highlightPalette.map((color) => ({ label: color.label, colorId: color.id })),
          { placeHolder: 'Choose a highlight color' },
        );
        if (selected) {
          await this.applyToSelection(selected.colorId);
        }
      }),
      vscode.commands.registerCommand(removeCommand, async () => {
        await this.removeFromSelection();
      }),
      vscode.workspace.onDidOpenTextDocument((document) => {
        if (isTxtDocument(document)) {
          this.loadAndRefresh(document);
        }
      }),
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        if (editor && isTxtDocument(editor.document)) {
          this.loadAndRefresh(editor.document);
        }
      }),
      vscode.workspace.onDidChangeTextDocument((event) => {
        const { document, contentChanges } = event;
        if (!isTxtDocument(document) || contentChanges.length === 0) {
          return;
        }
        const arrowEdit = getArrowEdit(document.uri.toString(), document.version);
        const state = this.ensureDocument(document, contentChanges);
        void this.enqueueUpdate(state, () =>
          this.handleDocumentChange(
            state,
            contentChanges,
            arrowEdit?.internal === true,
          ),
        );
      }),
      vscode.workspace.onDidSaveTextDocument((document) => {
        const state = this.documents.get(document.uri.toString());
        if (state?.document === document) {
          void this.enqueueUpdate(state, () => this.scheduleSave(state));
        }
      }),
      vscode.workspace.onDidCloseTextDocument((document) => {
        const key = document.uri.toString();
        const state = this.documents.get(key);
        if (state?.document === document && document.isClosed) {
          this.clearEditorDecorations(document);
          void state.updateQueue.then(() => state.writeQueue).then(() => {
            if (this.documents.get(key) === state) {
              this.documents.delete(key);
            }
          });
        }
      }),
    );

    for (const editor of vscode.window.visibleTextEditors) {
      if (isTxtDocument(editor.document)) {
        this.loadAndRefresh(editor.document);
      }
    }
    context.subscriptions.push(this);
  }

  dispose(): void {
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
    this.documents.clear();
    this.decorations.clear();
  }

  private async applyToSelection(color: HighlightColor): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor || !isTxtDocument(editor.document)) {
      void vscode.window.showErrorMessage('Highlighting is available only in .txt files.');
      return;
    }
    const selection = selectionOffsets(editor);
    if (selection.start === selection.end) {
      return;
    }

    const saveImmediately = !editor.document.isDirty;
    const state = this.ensureDocument(editor.document);
    await this.enqueueUpdate(state, () => {
      state.highlights = addHighlight(state.highlights, selection, color);
      this.highlightsChanged(state, saveImmediately);
    });
  }

  private async removeFromSelection(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor || !isTxtDocument(editor.document)) {
      void vscode.window.showErrorMessage('Highlighting is available only in .txt files.');
      return;
    }
    const selection = selectionOffsets(editor);
    if (selection.start === selection.end) {
      return;
    }

    const saveImmediately = !editor.document.isDirty;
    const state = this.ensureDocument(editor.document);
    await this.enqueueUpdate(state, () => {
      const remaining = removeIntersectingHighlights(state.highlights, selection);
      if (remaining.length !== state.highlights.length) {
        state.highlights = remaining;
        this.highlightsChanged(state, saveImmediately);
      }
    });
  }

  private loadAndRefresh(document: vscode.TextDocument): void {
    const state = this.ensureDocument(document);
    void this.enqueueUpdate(state, () => this.refreshDocument(document));
  }

  private enqueueUpdate(state: DocumentHighlights, update: () => void): Promise<void> {
    state.updateQueue = state.updateQueue.then(update).catch((error: unknown) => {
      void vscode.window.showErrorMessage(`Impossible de mettre à jour les surlignages : ${String(error)}`);
    });
    return state.updateQueue;
  }

  private ensureDocument(
    document: vscode.TextDocument,
    changes: readonly vscode.TextDocumentContentChangeEvent[] = [],
  ): DocumentHighlights {
    const key = document.uri.toString();
    const cached = this.documents.get(key);
    if (cached?.document === document) {
      return cached;
    }

    const initialTextLength = changes.reduce(
      (length, change) => length + change.rangeLength - change.text.length,
      document.getText().length,
    );
    const previousWrites = cached?.updateQueue.then(() => cached.writeQueue) ?? Promise.resolve();
    const state: DocumentHighlights = {
      document,
      uri: document.uri,
      companionUri: document.uri.with({
        path: companionFilePath(document.uri.path),
      }),
      highlights: [],
      updateQueue: previousWrites.then(() => this.load(state, initialTextLength)),
      writeQueue: Promise.resolve(),
      savePending: false,
    };
    this.documents.set(key, state);
    return state;
  }

  private async load(state: DocumentHighlights, initialTextLength: number): Promise<void> {
    try {
      const contents = await vscode.workspace.fs.readFile(state.companionUri);
      state.highlights = parseHighlightDocument(new TextDecoder().decode(contents));
      if (state.highlights.some((highlight) => highlight.end > initialTextLength)) {
        throw new Error('A highlight position is outside the text document.');
      }
    } catch (error) {
      if (error instanceof vscode.FileSystemError && error.code === 'FileNotFound') {
        return;
      }
      void vscode.window.showErrorMessage(
        `Impossible de lire les surlignages de ${state.document.uri.fsPath} : ${String(error)}`,
      );
      state.highlights = [];
    }
  }

  private handleDocumentChange(
    state: DocumentHighlights,
    contentChanges: readonly vscode.TextDocumentContentChangeEvent[],
    arrowInternal: boolean,
  ): void {
    const changes: TextChange[] = contentChanges.map((change) => ({
      rangeOffset: change.rangeOffset,
      rangeLength: change.rangeLength,
      text: change.text,
    }));
    const original = state.highlights;
    state.highlights = arrowInternal
      ? rebaseHighlightPositions(original, changes)
      : rebaseHighlights(original, changes);
    this.refreshDocument(state.document);

    const changed = state.highlights.some(
      (highlight, index) =>
        highlight.start !== original[index]?.start ||
        highlight.end !== original[index]?.end ||
        highlight.color !== original[index]?.color,
    ) || state.highlights.length !== original.length;
    state.savePending ||= changed;
  }

  private highlightsChanged(state: DocumentHighlights, saveImmediately: boolean): void {
    state.savePending = true;
    this.refreshDocument(state.document);
    if (saveImmediately) {
      this.scheduleSave(state);
    }
  }

  private refreshDocument(document: vscode.TextDocument): void {
    const state = this.documents.get(document.uri.toString());
    if (state?.document !== document || document.isClosed) {
      return;
    }
    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document.uri.toString() !== document.uri.toString()) {
        continue;
      }
      for (const color of highlightPalette) {
        const ranges = state.highlights
          .filter((highlight) => highlight.color === color.id)
          .map(
            (highlight) =>
              new vscode.Range(
                document.positionAt(highlight.start),
                document.positionAt(highlight.end),
              ),
          );
        editor.setDecorations(this.decorations.get(color.id)!, ranges);
      }
    }
  }

  private clearEditorDecorations(document: vscode.TextDocument): void {
    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document.uri.toString() === document.uri.toString()) {
        for (const decoration of this.decorations.values()) {
          editor.setDecorations(decoration, []);
        }
      }
    }
  }

  private scheduleSave(state: DocumentHighlights): void {
    if (!state.savePending) {
      return;
    }
    state.savePending = false;
    // Capture the ranges for this save before later edits update the in-memory ranges.
    const highlights = state.highlights;
    state.writeQueue = state.writeQueue.then(async () => {
      const contents = serializeHighlightDocument(highlights);
      await vscode.workspace.fs.writeFile(
        state.companionUri,
        Buffer.from(contents, 'utf8'),
      );
    }).catch((error: unknown) => {
      void vscode.window.showErrorMessage(
        `Impossible d’enregistrer les surlignages dans ${state.companionUri.fsPath} : ${String(error)}`,
      );
    });
  }
}
