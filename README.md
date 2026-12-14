# My VS Code Extension

## Development

- Run `npm install` to install dependencies.
- Press `F5` to compile the extension and launch a new Extension Development Host window.
- Run `npm run watch` to compile automatically when source files change.
- In a `.txt` file, place the cursor at the start, open the editor context menu, and choose **Dessiner une flèche**. Click the destination in the same file to write the ASCII arrow into the text.
- In a `.txt` file, place the cursor at one corner, choose **Draw Rectangle** from the editor context menu, then click the opposite corner to draw an ASCII rectangle.
- Select text in a `.txt` file and use **Highlight**, **Choose Highlight Color**, or **Remove Highlight** from the editor context menu. Highlights are stored beside the text file in a `.highlights.json` companion file.
- Press **Escape** while drawing a shape to cancel and remove temporary padding. Run `npm test` to compile and test the drawing and highlighting logic.
Ou
Installation

To build and install the extension in your own VS Code:

1. Clone the repository and open its directory.

2. Install the dependencies:
   
   "npm install"

3. Compile the TypeScript source code:
   
   "npm run compile"

4. Generate the VSIX package:
   
   "npx @vscode/vsce package"

5. Open VS Code and press "Ctrl + Shift + P".

6. Search for Extensions: Install from VSIX...

7. Select the generated ".vsix" file.

The extension is now installed and ready to use in ".txt" files.
