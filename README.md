# My VS Code Extension

## Development

- Run `npm install` to install dependencies.
- Press `F5` to compile the extension and launch a new Extension Development Host window.
- Run `npm run watch` to compile automatically when source files change.
- In a `.txt` file, place the cursor at the start, open the editor context menu, and choose **Dessiner une flèche**. Click the destination in the same file to write the ASCII arrow into the text.
- In a `.txt` file, place the cursor at one corner, choose **Draw Rectangle** from the editor context menu, then click the opposite corner to draw an ASCII rectangle.
- Select text in a `.txt` file and use **Highlight**, **Choose Highlight Color**, or **Remove Highlight** from the editor context menu. Highlights are stored beside the text file in a `.highlights.json` companion file.
- Press **Escape** while drawing a shape to cancel and remove temporary padding. Run `npm test` to compile and test the drawing and highlighting logic.
