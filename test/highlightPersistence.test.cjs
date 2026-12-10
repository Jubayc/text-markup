const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('node:module');
const test = require('node:test');
const { setImmediate: settle } = require('node:timers/promises');
const { trackArrowEdit, clearArrowEdit } = require('../out/arrowEditTracker.js');

const originalText = 'abc DEF';
const originalHighlight = { start: 4, end: 7, color: 'green' };

function createUri(path) {
  return {
    path,
    fsPath: path,
    toString: () => `file://${path}`,
    with: ({ path: newPath }) => createUri(newPath),
  };
}

function activateHighlights(vscode) {
  // The controller imports vscode at runtime, so provide the API surface used by these tests.
  const load = Module._load;
  Module._load = function (id, ...args) {
    return id === 'vscode' ? vscode : load.call(this, id, ...args);
  };
  try {
    const { HighlightController } = require('../out/highlights.js');
    return new HighlightController({ subscriptions: [] });
  } finally {
    Module._load = load;
    delete require.cache[require.resolve('../out/highlights.js')];
  }
}

function setup(t, beforeWrite = () => {}) {
  const events = new EventEmitter();
  const commands = new Map();
  const decorations = new Map();
  const writes = [];
  const errors = [];
  let savedText = originalText;
  let json = { version: 1, highlights: [originalHighlight] };
  const subscribe = (name) => (listener) => {
    events.on(name, listener);
    return { dispose: () => events.off(name, listener) };
  };
  const workspace = {
    onDidOpenTextDocument: subscribe('open'),
    onDidChangeTextDocument: subscribe('change'),
    onDidSaveTextDocument: subscribe('save'),
    onDidCloseTextDocument: subscribe('close'),
    fs: {
      readFile: async () => Buffer.from(JSON.stringify(json)),
      async writeFile(uri, buffer) {
        assert.equal(uri.path, '/notes.highlights.json');
        await beforeWrite();
        json = JSON.parse(buffer.toString('utf8'));
        writes.push(json);
      },
    },
  };
  const window = {
    visibleTextEditors: [],
    onDidChangeActiveTextEditor: subscribe('active'),
    createTextEditorDecorationType: (options) => ({ ...options, dispose() {} }),
    showErrorMessage: (message) => errors.push(message),
  };
  const controller = activateHighlights({
    workspace,
    window,
    commands: {
      registerCommand(name, command) {
        commands.set(name, command);
        return { dispose: () => commands.delete(name) };
      },
    },
    Range: class {
      constructor(start, end) {
        Object.assign(this, { start, end });
      }
    },
  });
  t.after(() => {
    controller.dispose();
    assert.deepEqual(errors, []);
  });

  function open() {
    let text = savedText;
    const document = {
      uri: createUri('/notes.txt'),
      version: 1,
      isDirty: false,
      isClosed: false,
      getText: () => text,
      offsetAt: ({ character }) => character,
      positionAt: (character) => ({ line: 0, character }),
    };
    const editor = {
      document,
      setDecorations: (decoration, ranges) => decorations.set(decoration, ranges),
    };
    window.activeTextEditor = editor;
    window.visibleTextEditors = [editor];
    events.emit('open', document);

    return {
      edit(rangeOffset, rangeLength, replacement, temporary = false) {
        text = text.slice(0, rangeOffset) + replacement + text.slice(rangeOffset + rangeLength);
        document.version++;
        document.isDirty = true;
        const key = document.uri.toString();
        if (temporary) trackArrowEdit(key, document.version, true);
        events.emit('change', {
          document,
          contentChanges: [{ rangeOffset, rangeLength, text: replacement }],
        });
        if (temporary) clearArrowEdit(key, document.version);
      },
      save() {
        savedText = text;
        document.isDirty = false;
        events.emit('save', document);
      },
      close() {
        document.isClosed = true;
        events.emit('close', document);
        window.activeTextEditor = undefined;
        window.visibleTextEditors = [];
        decorations.clear();
      },
      run(command, start, end) {
        editor.selection = { start: document.positionAt(start), end: document.positionAt(end) };
        return commands.get(`my-vscode-extension.${command}`)();
      },
    };
  }

  return {
    open,
    writes,
    get json() { return json; },
    visibleRanges: () => [...decorations.values()].flat()
      .map(({ start, end }) => [start.character, end.character]),
  };
}

test('rebases highlights in memory and persists them when the text is saved', async (t) => {
  const env = setup(t);
  const file = env.open();
  file.edit(0, 0, 'XY');
  await settle();
  assert.deepEqual(env.visibleRanges(), [[6, 9]]);
  assert.deepEqual(env.writes, []);

  file.save();
  await settle();
  assert.deepEqual(env.writes, [{ version: 1, highlights: [{ ...originalHighlight, start: 6, end: 9 }] }]);
});

test('keeps saved offsets when dirty text is closed and reopened', async (t) => {
  const env = setup(t);
  const file = env.open();
  file.edit(0, 0, 'XY');
  file.close();
  env.open();
  await settle();
  assert.deepEqual(env.writes, []);
  assert.deepEqual(env.json.highlights, [originalHighlight]);
  assert.deepEqual(env.visibleRanges(), [[4, 7]]);
});

test('persists highlight additions and removals immediately for clean text', async (t) => {
  const env = setup(t);
  const file = env.open();
  await file.run('highlight', 0, 3);
  await settle();
  assert.deepEqual(env.json.highlights, [{ start: 0, end: 3, color: 'orange' }, originalHighlight]);

  await file.run('removeHighlight', 4, 7);
  await settle();
  assert.deepEqual(env.json.highlights, [{ start: 0, end: 3, color: 'orange' }]);
  assert.equal(env.writes.length, 2);
});

test('defers highlight additions and removals for dirty text', async (t) => {
  const env = setup(t);
  const file = env.open();
  file.edit(0, 0, 'XY');
  await file.run('highlight', 0, 2);
  await file.run('removeHighlight', 6, 9);
  assert.deepEqual(env.visibleRanges(), [[0, 2]]);
  assert.deepEqual(env.writes, []);

  file.save();
  await settle();
  assert.deepEqual(env.json.highlights, [{ start: 0, end: 2, color: 'orange' }]);
});

test('persists the saved snapshot despite later unsaved edits and an immediate reopen', async (t) => {
  let finishWrite;
  const writing = new Promise((resolve) => { finishWrite = resolve; });
  const env = setup(t, () => writing);
  const file = env.open();
  file.edit(0, 0, 'XY');
  file.save();
  file.edit(0, 0, 'Z');
  file.close();
  env.open();
  await settle();
  finishWrite();
  await settle();
  assert.deepEqual(env.writes, [{ version: 1, highlights: [{ ...originalHighlight, start: 6, end: 9 }] }]);
  assert.deepEqual(env.visibleRanges(), [[6, 9]]);
});

test('persists offsets after temporary drawing spaces are removed and text is saved', async (t) => {
  const env = setup(t);
  const file = env.open();
  file.edit(0, 0, '   ', true);
  file.edit(0, 0, '|');
  await settle();
  assert.deepEqual(env.visibleRanges(), [[8, 11]]);
  assert.deepEqual(env.writes, []);

  file.edit(1, 3, '', true);
  file.save();
  await settle();
  assert.deepEqual(env.json.highlights, [{ ...originalHighlight, start: 5, end: 8 }]);
});
