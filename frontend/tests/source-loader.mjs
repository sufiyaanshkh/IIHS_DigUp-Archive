import fs from "node:fs";
import Module from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const directory = path.dirname(fileURLToPath(import.meta.url));

const DEFAULT_REACT_BITS_ALIASES = {
  "@/components/react-bits/ClickSpark": {
    __esModule: true,
    default: ({ children }) => children ?? null,
  },
  "@/components/react-bits/AnimatedContent": {
    __esModule: true,
    default: ({ children }) => children ?? null,
  },
  "@/components/react-bits/SplitText": {
    __esModule: true,
    default: ({ text }) => text ?? null,
  },
};

export function loadSource(relative, aliases = {}) {
  const mergedAliases = { ...DEFAULT_REACT_BITS_ALIASES, ...aliases };
  const file = path.resolve(directory, "..", relative);
  const code = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const loaded = new Module(file);
  loaded.filename = file;
  loaded.paths = Module._nodeModulePaths(path.dirname(file));
  const originalRequire = loaded.require.bind(loaded);
  loaded.require = (name) => Object.hasOwn(mergedAliases, name) ? mergedAliases[name] : originalRequire(name);
  loaded._compile(code, file);
  return loaded.exports;
}
