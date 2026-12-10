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
  loaded: Promise<void>;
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
  private readonly changeQueues = new Map<string, Promise<void>>();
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
          void this.ensureDocument(document).then(() => this.refreshDocument(document));
        }
      }),
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        if (editor && isTxtDocument(editor.document)) {
          void this.ensureDocument(editor.document).then(() => this.refreshDocument(editor.document));
        }
      }),
      vscode.workspace.onDidChangeTextDocument((event) => {
        const key = event.document.uri.toString();
        const arrowEdit = getArrowEdit(key, event.document.version);
        const previous = this.changeQueues.get(key) ?? Promise.resolve();
        const next = previous.then(() =>
          this.handleDocumentChange(
            event.document,
            event.contentChanges,
            arrowEdit?.internal === true,
            arrowEdit?.temporary === true,
          ),
        ).catch((error: unknown) => {
          void vscode.window.showErrorMessage(`Impossible de mettre à jour les surlignages : ${String(error)}`);
        });
        this.changeQueues.set(key, next);
      }),
      vscode.workspace.onDidCloseTextDocument((document) => {
        const key = document.uri.toString();
        const state = this.documents.get(key);
        if (state) {
          this.clearEditorDecorations(document);
          void (this.changeQueues.get(key) ?? Promise.resolve()).then(() => state.writeQueue);
          this.documents.delete(key);
        }
      }),
    );

    for (const editor of vscode.window.visibleTextEditors) {
      if (isTxtDocument(editor.document)) {
        void this.ensureDocument(editor.document).then(() => this.refreshDocument(editor.document));
      }
    }
    context.subscriptions.push(this);
  }

  dispose(): void {
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
    this.documents.clear();
    this.changeQueues.clear();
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

    const state = await this.ensureDocument(editor.document);
    state.highlights = addHighlight(state.highlights, selection, color);
    this.refreshDocument(editor.document);
    this.scheduleSave(state);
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

    const state = await this.ensureDocument(editor.document);
    const remaining = removeIntersectingHighlights(state.highlights, selection);
    if (remaining.length === state.highlights.length) {
      return;
    }
    state.highlights = remaining;
    this.refreshDocument(editor.document);
    this.scheduleSave(state);
  }

  private ensureDocument(document: vscode.TextDocument): Promise<DocumentHighlights> {
    const key = document.uri.toString();
    const cached = this.documents.get(key);
    if (cached) {
      return cached.loaded.then(() => cached);
    }

    const state: DocumentHighlights = {
      document,
      uri: document.uri,
      companionUri: document.uri.with({
        path: companionFilePath(document.uri.path),
      }),
      highlights: [],
      loaded: Promise.resolve(),
      writeQueue: Promise.resolve(),
      savePending: false,
    };
    state.loaded = this.load(state);
    this.documents.set(key, state);
    return state.loaded.then(() => state);
  }

  private async load(state: DocumentHighlights): Promise<void> {
    try {
      const contents = await vscode.workspace.fs.readFile(state.companionUri);
      state.highlights = parseHighlightDocument(new TextDecoder().decode(contents));
      if (state.highlights.some((highlight) => highlight.end > state.document.getText().length)) {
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

  private async handleDocumentChange(
    document: vscode.TextDocument,
    contentChanges: readonly vscode.TextDocumentContentChangeEvent[],
    arrowInternal: boolean,
    arrowTemporary: boolean,
  ): Promise<void> {
    if (!isTxtDocument(document) || contentChanges.length === 0) {
      return;
    }
    const state = await this.ensureDocument(document);
    const changes: TextChange[] = contentChanges.map((change) => ({
      rangeOffset: change.rangeOffset,
      rangeLength: change.rangeLength,
      text: change.text,
    }));
    const original = state.highlights;
    state.highlights = arrowInternal
      ? rebaseHighlightPositions(original, changes)
      : rebaseHighlights(original, changes);
    this.refreshDocument(document);

    const changed = state.highlights.some(
      (highlight, index) =>
        highlight.start !== original[index]?.start ||
        highlight.end !== original[index]?.end ||
        highlight.color !== original[index]?.color,
    ) || state.highlights.length !== original.length;
    if (changed && !(arrowInternal && arrowTemporary)) {
      this.scheduleSave(state);
    }
  }

  private refreshDocument(document: vscode.TextDocument): void {
    const state = this.documents.get(document.uri.toString());
    if (!state) {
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
    state.savePending = true;
    state.writeQueue = state.writeQueue.then(async () => {
      while (state.savePending) {
        state.savePending = false;
        const contents = serializeHighlightDocument(state.highlights);
        await vscode.workspace.fs.writeFile(
          state.companionUri,
          Buffer.from(contents, 'utf8'),
        );
      }
    }).catch((error: unknown) => {
      void vscode.window.showErrorMessage(
        `Impossible d’enregistrer les surlignages dans ${state.companionUri.fsPath} : ${String(error)}`,
      );
    });
  }
}
