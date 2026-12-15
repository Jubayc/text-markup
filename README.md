# TEXTMarkup

TEXTMarkup is a Visual Studio Code extension designed to enhance plain text note-taking with visual annotations while preserving the simplicity of `.txt` files.

## Features

- **Highlighting:** Highlight text using different colors.
- **Rectangles:** Draw ASCII rectangles around important concepts.
- **Arrows:** Draw ASCII arrows to connect related concepts.
- **Persistent highlights:** Save highlights in a separate `.highlights.json` file associated with each text file.

## Requirements

Before building and installing the extension, make sure you have:

- [Visual Studio Code](https://code.visualstudio.com/) — version 1.80.0 or later (1.x).
- [Node.js](https://nodejs.org/) — version 22 recommended.
- npm — included with standard Node.js installations.
- [Git](https://git-scm.com/) — optional if downloading the repository as a ZIP file.

TypeScript and the other project dependencies are installed automatically through npm.

## Installation

1. Clone or download the repository and open its directory.

2. Install the dependencies:

   ```bash
   npm install
   ```

3. Compile the TypeScript source code:

   ```bash
   npm run compile
   ```

4. Generate the VSIX package:

   ```bash
   npx @vscode/vsce package
   ```

5. Open VS Code and press `Ctrl + Shift + P`.

6. Search for **Extensions: Install from VSIX...**

7. Select the generated `.vsix` file.

The extension is now installed and ready to use in `.txt` files.

## Usage

### Highlighting

Select text in a `.txt` file and use one of the following commands from the editor context menu:

- **Highlight**
- **Choose Highlight Color**
- **Remove Highlight**

Highlights are stored in a `.highlights.json` companion file. Keep both files in the same directory to preserve the highlights.

### Drawing Arrows

1. Place the cursor at the starting point.
2. Right-click and select **Draw Arrow**.
3. Click the destination point.

### Drawing Rectangles

1. Place the cursor at the first corner.
2. Right-click and select **Draw Rectangle**.
3. Click the opposite corner.

Press `Escape` to cancel a drawing operation.

## Development

Install the dependencies:

```bash
npm install
```

Press `F5` to compile the extension and launch a new Extension Development Host window.

To automatically compile when source files change:

```bash
npm run watch
```

## Testing

Run the automated tests:

```bash
npm test
```

## Technologies

- TypeScript
- Visual Studio Code Extension API
- Node.js
- JSON

## License

This project is licensed under the MIT License. See the [LICENSE](LICENSE) file for details.