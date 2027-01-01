// Evaluate local task pane scripts in the same order as the deployed HTML.
// Office.js is provided by the per-test Office/Word doubles.
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "../bunkenn/word-app/static");
const read = file => fs.readFileSync(path.join(root, file), "utf8");
module.exports = Array.from(read("taskpane.html").matchAll(/<script src="\.\/([\w.-]+\.js)/g),
  match => read(match[1])).join("\n");
