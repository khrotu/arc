import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { createHash } from "node:crypto";

const posix = path.posix;

function toPosix(p) {
  return String(p).replace(/\\/g, "/");
}

function decodeUriPath(pathname) {
  return decodeURIComponent(String(pathname || ""));
}

function filePathFromUriPath(uriPath) {
  let p = decodeUriPath(uriPath);
  if (process.platform === "win32" && /^\/[A-Za-z]:/.test(p)) p = p.slice(1);
  return process.platform === "win32" ? p.replace(/\//g, "\\") : p;
}

export class Uri {
  constructor(components = {}) {
    this.scheme = components.scheme ?? "file";
    this.authority = components.authority ?? "";
    this.query = components.query ?? "";
    this.fragment = components.fragment ?? "";
    this._path = components.path ?? "/";
  }
  get path() {
    return this._path;
  }
  get fsPath() {
    if (this.scheme !== "file") return this._path;
    return filePathFromUriPath(this._path);
  }
  static file(fsPath) {
    const abs = path.resolve(String(fsPath));
    return new Uri({ scheme: "file", path: toPosix(abs) });
  }
  static parse(value) {
    const raw = String(value);
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) return Uri.file(raw);
    const url = new URL(raw);
    if (url.protocol === "file:") {
      return new Uri({
        scheme: "file",
        authority: url.host,
        path: url.pathname,
        query: url.search.replace(/^\?/, ""),
        fragment: url.hash.replace(/^#/, ""),
      });
    }
    return new Uri({
      scheme: url.protocol.replace(/:$/, ""),
      authority: url.host,
      path: url.pathname,
      query: url.search.replace(/^\?/, ""),
      fragment: url.hash.replace(/^#/, ""),
    });
  }
  static from(components) {
    return new Uri(components);
  }
  static joinPath(base, ...segments) {
    const joined = posix.join(base.path, ...segments.map((s) => toPosix(s)));
    return base.with({ path: joined.startsWith("/") ? joined : `/${joined}` });
  }
  with(changes) {
    return new Uri({
      scheme: changes.scheme ?? this.scheme,
      authority: changes.authority ?? this.authority,
      path: changes.path ?? this._path,
      query: changes.query ?? this.query,
      fragment: changes.fragment ?? this.fragment,
    });
  }
  toString() {
    const suffix = `${this.query ? `?${this.query}` : ""}${this.fragment ? `#${this.fragment}` : ""}`;
    if (this.scheme === "file") return `file://${this.authority}${this._path}${suffix}`;
    return `${this.scheme}://${this.authority}${this._path}${suffix}`;
  }
  toJSON() {
    return { scheme: this.scheme, authority: this.authority, path: this._path, query: this.query, fragment: this.fragment };
  }
}

class EventEmitter {
  constructor() {
    this._listeners = new Set();
    this.event = (listener) => {
      this._listeners.add(listener);
      return new Disposable(() => this._listeners.delete(listener));
    };
  }
  fire(data) {
    for (const listener of [...this._listeners]) {
      try {
        listener(data);
      } catch {}
    }
  }
  dispose() {
    this._listeners.clear();
  }
}

class Disposable {
  constructor(callOnDispose) {
    this._call = callOnDispose;
  }
  dispose() {
    const fn = this._call;
    this._call = undefined;
    if (fn) fn();
  }
  static from(...items) {
    return new Disposable(() => {
      for (const item of items) {
        try {
          item?.dispose?.();
        } catch {}
      }
    });
  }
}

class Position {
  constructor(line, character) {
    this.line = line;
    this.character = character;
  }
  compareTo(other) {
    return this.line !== other.line ? this.line - other.line : this.character - other.character;
  }
  isBefore(other) {
    return this.compareTo(other) < 0;
  }
  isBeforeOrEqual(other) {
    return this.compareTo(other) <= 0;
  }
  isAfter(other) {
    return this.compareTo(other) > 0;
  }
  isEqual(other) {
    return this.line === other.line && this.character === other.character;
  }
  translate(lineDelta = 0, characterDelta = 0) {
    return new Position(this.line + lineDelta, this.character + characterDelta);
  }
  with(line = this.line, character = this.character) {
    return new Position(line, character);
  }
}

class Range {
  constructor(startOrLine, startOrCharacter, endLine, endCharacter) {
    if (typeof startOrLine === "number") {
      this.start = new Position(startOrLine, startOrCharacter);
      this.end = new Position(endLine, endCharacter);
    } else {
      this.start = startOrLine;
      this.end = startOrCharacter;
    }
  }
  get isEmpty() {
    return this.start.isEqual(this.end);
  }
  get isSingleLine() {
    return this.start.line === this.end.line;
  }
  contains(positionOrRange) {
    const pos = positionOrRange.start ?? positionOrRange;
    const end = positionOrRange.end ?? positionOrRange;
    return pos.compareTo(this.start) >= 0 && end.compareTo(this.end) <= 0;
  }
  intersection(range) {
    const start = this.start.compareTo(range.start) >= 0 ? this.start : range.start;
    const end = this.end.compareTo(range.end) <= 0 ? this.end : range.end;
    if (start.compareTo(end) > 0) return undefined;
    return new Range(start, end);
  }
  with(start = this.start, end = this.end) {
    return new Range(start, end);
  }
}

class Selection extends Range {
  constructor(anchorOrLine, activeOrCharacter, activeLine, activeCharacter) {
    if (typeof anchorOrLine === "number") {
      const anchor = new Position(anchorOrLine, activeOrCharacter);
      const active = new Position(activeLine, activeCharacter);
      super(anchor, active);
      this.anchor = anchor;
      this.active = active;
    } else {
      super(anchorOrLine, activeOrCharacter);
      this.anchor = anchorOrLine;
      this.active = activeOrCharacter;
      this.start = anchorOrLine.compareTo(activeOrCharacter) <= 0 ? anchorOrLine : activeOrCharacter;
      this.end = anchorOrLine.compareTo(activeOrCharacter) <= 0 ? activeOrCharacter : anchorOrLine;
    }
  }
}

class MarkdownString {
  constructor(value = "", supportThemeIcons = false) {
    this.value = value;
    this.supportThemeIcons = supportThemeIcons;
    this.isTrusted = false;
    this.supportHtml = false;
  }
  appendText(value) {
    this.value += value;
    return this;
  }
  appendMarkdown(value) {
    this.value += value;
    return this;
  }
  appendCodeblock(value, language = "") {
    this.value += `\n\`\`\`${language}\n${value}\n\`\`\`\n`;
    return this;
  }
}

class CodeAction {
  constructor(kind, title, command) {
    this.kind = kind;
    this.title = title;
    this.command = command;
    this.diagnostics = [];
    this.isPreferred = false;
  }
}

class Diagnostic {
  constructor(range, message, severity = 0) {
    this.range = range;
    this.message = message;
    this.severity = severity;
  }
}

class CommentAction {
  constructor() {}
}

class TabInputTextDiff {
  constructor(original, modified) {
    this.original = original;
    this.modified = modified;
  }
}

class Tab {
  constructor() {}
}

class CodeActionKind {
  constructor(value) {
    this.value = value;
  }
}

CodeActionKind.Empty = new CodeActionKind("");
CodeActionKind.QuickFix = new CodeActionKind("quickfix");
CodeActionKind.Refactor = new CodeActionKind("refactor");
CodeActionKind.RefactorExtract = new CodeActionKind("refactor.extract");

function loadJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(16).slice(2)}`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  try {
    fs.renameSync(tmp, file);
  } catch {
    fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    fs.rmSync(tmp, { force: true });
  }
}

function cloneValue(value) {
  if (value === undefined) return undefined;
  try {
    return structuredClone(value);
  } catch {
    return value;
  }
}

class Memento {
  constructor(file, initial = {}) {
    this.file = file;
    this.data = { ...initial, ...loadJson(file, {}) };
  }
  get(key, defaultValue) {
    return Object.prototype.hasOwnProperty.call(this.data, key) ? cloneValue(this.data[key]) : defaultValue;
  }
  async update(key, value) {
    if (value === undefined) delete this.data[key];
    else this.data[key] = cloneValue(value);
    writeJsonAtomic(this.file, this.data);
  }
  keys() {
    return Object.keys(this.data);
  }
  setKeysForSync() {}
}

class SecretStorage {
  constructor(file) {
    this.file = file;
    this.data = loadJson(file, {});
    this._onDidChange = new EventEmitter();
    this.onDidChange = this._onDidChange.event;
  }
  async get(key) {
    return Object.prototype.hasOwnProperty.call(this.data, key) ? this.data[key] : undefined;
  }
  async store(key, value) {
    this.data[key] = String(value);
    writeJsonAtomic(this.file, this.data);
    this._onDidChange.fire({ key });
  }
  async delete(key) {
    delete this.data[key];
    writeJsonAtomic(this.file, this.data);
    this._onDidChange.fire({ key });
  }
}

function globToRegExpSource(glob) {
  let src = "";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === "\\") {
      if (i + 1 < glob.length) {
        const next = glob[++i];
        src += /[\\^$.*+?()[\]{}|]/.test(next) ? `\\${next}` : next;
      }
      continue;
    }
    if (ch === "{") {
      const close = glob.indexOf("}", i + 1);
      if (close > i) {
        const inner = glob.slice(i + 1, close).split(",").map((part) => globToRegExpSource(part)).join("|");
        src += `(?:${inner})`;
        i = close;
        continue;
      }
    }
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        i++;
        if (glob[i + 1] === "/") {
          i++;
          src += "(?:.*/)?";
        } else {
          src += ".*";
        }
      } else {
        src += "[^/]*";
      }
      continue;
    }
    if (ch === "?") {
      src += "[^/]";
      continue;
    }
    if (ch === "[") {
      const close = glob.indexOf("]", i + 1);
      if (close > i) {
        let cls = glob.slice(i + 1, close);
        if (cls.startsWith("!")) cls = `^${cls.slice(1)}`;
        src += `[${cls}]`;
        i = close;
        continue;
      }
    }
    src += /[\\^$.*+?()[\]{}|]/.test(ch) ? `\\${ch}` : ch;
  }
  return src;
}

function normalizeGlob(glob) {
  let g = toPosix(glob.trim());
  while (g.startsWith("./")) g = g.slice(2);
  return g;
}

function matchesGlob(rel, patterns) {
  const target = toPosix(rel);
  for (const raw of patterns) {
    const glob = normalizeGlob(raw);
    if (!glob) continue;
    const variants = [glob];
    if (!glob.startsWith("**/")) variants.push(`**/${glob}`);
    if (!glob.includes("/")) variants.push(`**/${glob}`, `${glob}/**`);
    if (glob.endsWith("/")) variants.push(`${glob.slice(0, -1)}/**`);
    for (const variant of variants) {
      try {
        const re = new RegExp(`^${globToRegExpSource(variant)}$`, "i");
        if (re.test(target)) return true;
      } catch {}
    }
  }
  return false;
}

function defaultExcludeDirs() {
  return new Set([".git", ".svn", ".hg", "CVS", "node_modules"]);
}

function makeTextDocument(uri, text) {
  const lines = text.split(/\r?\n/);
  return {
    uri,
    fileName: uri.fsPath,
    languageId: path.extname(uri.fsPath).replace(/^\./, "") || "plaintext",
    lineCount: lines.length,
    isUntitled: false,
    isDirty: false,
    isClosed: false,
    version: 1,
    eol: 1,
    getText(range) {
      if (!range) return text;
      const start = lines.slice(0, range.start.line).reduce((n, l) => n + l.length + 1, 0) + range.start.character;
      const end = lines.slice(0, range.end.line).reduce((n, l) => n + l.length + 1, 0) + range.end.character;
      return text.slice(start, end);
    },
    lineAt(lineOrPos) {
      const line = typeof lineOrPos === "number" ? lineOrPos : lineOrPos.line;
      const value = lines[line] ?? "";
      return {
        lineNumber: line,
        text: value,
        range: new Range(line, 0, line, value.length),
        rangeIncludingLineBreak: new Range(line, 0, Math.min(lines.length - 1, line + 1), line + 1 < lines.length ? 0 : value.length),
        firstNonWhitespaceCharacterIndex: value.search(/\S/),
        isEmptyOrWhitespace: value.trim().length === 0,
      };
    },
    offsetAt(position) {
      return lines.slice(0, position.line).reduce((n, l) => n + l.length + 1, 0) + position.character;
    },
    positionAt(offset) {
      let remaining = Math.max(0, offset);
      for (let line = 0; line < lines.length; line++) {
        const len = lines[line].length + 1;
        if (remaining < len || line === lines.length - 1) return new Position(line, Math.min(remaining, lines[line].length));
        remaining -= len;
      }
      return new Position(0, 0);
    },
    getWordRangeAtPosition(position) {
      const line = lines[position.line] ?? "";
      let start = position.character;
      let end = position.character;
      while (start > 0 && /[\w$]/.test(line[start - 1] ?? "")) start--;
      while (end < line.length && /[\w$]/.test(line[end] ?? "")) end++;
      if (start === end) return undefined;
      return new Range(position.line, start, position.line, end);
    },
  };
}

export function createVscodeShim(options) {
  const workspaceRoot = path.resolve(options.workspaceRoot);
  const profileDir = path.resolve(options.profileDir);
  const extensionRoot = path.resolve(options.extensionRoot);
  const output = options.output ?? {
    append() {},
    appendLine() {},
    replace() {},
    clear() {},
    show() {},
    hide() {},
    dispose() {},
  };

  const globalStorage = path.join(profileDir, "globalStorage");
  const workspaceStorage = path.join(profileDir, "workspaceStorage", createHash("sha1").update(workspaceRoot).digest("hex").slice(0, 12));
  fs.mkdirSync(globalStorage, { recursive: true });
  fs.mkdirSync(workspaceStorage, { recursive: true });

  const pkgPath = path.join(extensionRoot, "package.json");
  const packageJSON = loadJson(pkgPath, { name: "arc-code", version: "0.0.0-cli", contributes: { configuration: { properties: {} } } });
  const contributed = packageJSON?.contributes?.configuration?.properties ?? {};
  const defaultConfig = {};
  for (const [key, value] of Object.entries(contributed)) {
    if (value && typeof value === "object" && "default" in value) defaultConfig[key] = cloneValue(value.default);
  }
  const settingsFile = path.join(profileDir, "settings.json");
  let overrides = { ...loadJson(settingsFile, {}), ...(options.settings ?? {}) };
  const configChangeEmitter = new EventEmitter();

  const configState = {
    get(key, defaultValue) {
      if (Object.prototype.hasOwnProperty.call(overrides, key)) return cloneValue(overrides[key]);
      if (Object.prototype.hasOwnProperty.call(defaultConfig, key)) return cloneValue(defaultConfig[key]);
      return defaultValue;
    },
    has(key) {
      return Object.prototype.hasOwnProperty.call(overrides, key) || Object.prototype.hasOwnProperty.call(defaultConfig, key);
    },
    inspect(key) {
      return {
        key,
        defaultValue: Object.prototype.hasOwnProperty.call(defaultConfig, key) ? cloneValue(defaultConfig[key]) : undefined,
        globalValue: Object.prototype.hasOwnProperty.call(overrides, key) ? cloneValue(overrides[key]) : undefined,
        workspaceValue: undefined,
        workspaceFolderValue: undefined,
      };
    },
    async update(key, value, target) {
      if (value === undefined) delete overrides[key];
      else overrides[key] = cloneValue(value);
      writeJsonAtomic(settingsFile, overrides);
      configChangeEmitter.fire({
        affectsConfiguration(section) {
          return key === section || key.startsWith(`${section}.`) || section.startsWith(`${key}.`);
        },
      });
    },
  };

  function resolveConfigKey(section, key) {
    if (!section) return key;
    if (key.startsWith(`${section}.`)) return key;
    return `${section}.${key}`;
  }

  function makeWorkspaceConfiguration(section) {
    return {
      get(key, defaultValue) {
        return configState.get(resolveConfigKey(section, key), defaultValue);
      },
      has(key) {
        return configState.has(resolveConfigKey(section, key));
      },
      inspect(key) {
        return configState.inspect(resolveConfigKey(section, key));
      },
      update(key, value, target) {
        return configState.update(resolveConfigKey(section, key), value, target);
      },
    };
  }

  const diagnostics = new Map();
  const registeredCommands = new Map();
  const contentProviders = new Map();

  function emitOutput(level, message) {
    if (options.onLog) {
      try {
        options.onLog(level, message);
      } catch {}
    }
  }

  function messageHandler(level, message, items) {
    emitOutput(level, String(message));
    if (options.onDialog) {
      try {
        const result = options.onDialog(level, String(message), items);
        if (result !== undefined) return result;
      } catch {}
    }
    return undefined;
  }

  function normalizeDialogItems(optionsOrItem, items) {
    if (optionsOrItem && typeof optionsOrItem === "object") {
      return { dialogOptions: optionsOrItem, items: items.filter((item) => typeof item === "string") };
    }
    return { dialogOptions: {}, items: [optionsOrItem, ...items].filter((item) => typeof item === "string") };
  }

  const windowState = { focused: true };
  const outputChannels = new Map();

  function makeOutputChannel(name) {
    if (outputChannels.has(name)) return outputChannels.get(name);
    const channel = {
      name,
      append(value) {
        emitOutput("append", String(value));
      },
      appendLine(value) {
        emitOutput("appendLine", String(value));
      },
      replace(value) {
        emitOutput("replace", String(value));
      },
      clear() {},
      show() {},
      hide() {},
      dispose() {},
    };
    outputChannels.set(name, channel);
    return channel;
  }

  function makeWebview() {
    const receiveListeners = new Set();
    const disposeEmitter = new EventEmitter();
    const webview = {
      options: {},
      html: "",
      cspSource: "vscode-webview:",
      _disposeEmitter: disposeEmitter,
      asWebviewUri(uri) {
        return uri;
      },
      postMessage(message) {
        if (options.onWebviewMessage) {
          try {
            options.onWebviewMessage(message);
          } catch {}
        }
        return Promise.resolve(true);
      },
      onDidReceiveMessage(listener) {
        receiveListeners.add(listener);
        return new Disposable(() => receiveListeners.delete(listener));
      },
      async _emitFromClient(message) {
        for (const listener of [...receiveListeners]) {
          await listener(message);
        }
      },
    };
    return webview;
  }

  function makeWebviewPanel(title, viewType, viewColumn, panelOptions) {
    const webview = makeWebview();
    const disposeEmitter = new EventEmitter();
    const panel = {
      viewType,
      title,
      active: true,
      visible: true,
      viewColumn: viewColumn ?? 1,
      webview,
      options: panelOptions ?? {},
      iconPath: undefined,
      onDidDispose: disposeEmitter.event,
      onDidChangeViewState: new EventEmitter().event,
      reveal() {},
      dispose() {
        disposeEmitter.fire();
      },
    };
    return panel;
  }

  function makeEditor(document) {
    return {
      document,
      selection: new Selection(0, 0, 0, 0),
      selections: [new Selection(0, 0, 0, 0)],
      viewColumn: 1,
      options: { tabSize: 2, insertSpaces: true },
      revealRange() {},
      edit() {
        return Promise.resolve(true);
      },
    };
  }

  async function findWorkspaceFiles(include, exclude, maxResults) {
    const max = Number.isFinite(maxResults) && maxResults > 0 ? maxResults : Number.MAX_SAFE_INTEGER;
    const includePatterns = Array.isArray(include) ? include : [String(include ?? "**/*")];
    const excludePatterns = exclude
      ? (Array.isArray(exclude) ? exclude : [exclude])
      : ["**/node_modules/**", "**/.git/**"];
    const results = [];
    const skipDirs = defaultExcludeDirs();
    const excludedDirNames = new Set();
    for (const pattern of excludePatterns) {
      const simple = normalizeGlob(pattern).replace(/^\*\*\//, "").replace(/\/\*\*$/, "");
      if (simple && !simple.includes("*") && !simple.includes("?")) excludedDirNames.add(simple);
    }
    const walk = async (dir, relDir = "") => {
      if (results.length >= max) return;
      let entries;
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (results.length >= max) return;
        const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (skipDirs.has(entry.name) || excludedDirNames.has(entry.name)) continue;
          if (matchesGlob(`${rel}/`, excludePatterns)) continue;
          await walk(abs, rel);
          continue;
        }
        if (!entry.isFile() && !entry.isSymbolicLink()) continue;
        if (entry.isSymbolicLink()) continue;
        if (!matchesGlob(rel, includePatterns)) continue;
        if (matchesGlob(rel, excludePatterns)) continue;
        results.push(Uri.file(abs));
      }
    };
    await walk(workspaceRoot);
    return results;
  }

  const workspaceEmitter = {
    config: configChangeEmitter,
    folders: new EventEmitter(),
  };

  const workspaceApi = {
    get workspaceFolders() {
      return [{ uri: Uri.file(workspaceRoot), name: path.basename(workspaceRoot) || workspaceRoot, index: 0 }];
    },
    get workspaceFile() {
      return undefined;
    },
    get isTrusted() {
      return true;
    },
    textDocuments: [],
    onDidChangeConfiguration: configChangeEmitter.event,
    onDidChangeWorkspaceFolders: workspaceEmitter.folders.event,
    onDidSaveTextDocument: new EventEmitter().event,
    onDidOpenTextDocument: new EventEmitter().event,
    onDidCloseTextDocument: new EventEmitter().event,
    onDidChangeTextDocument: new EventEmitter().event,
    getConfiguration(section) {
      return makeWorkspaceConfiguration(section);
    },
    asRelativePath(pathOrUri, includeWorkspaceFolder = false) {
      const fsPath = typeof pathOrUri === "string" ? pathOrUri : pathOrUri?.fsPath ?? "";
      const abs = path.isAbsolute(fsPath) ? fsPath : path.resolve(workspaceRoot, fsPath);
      const rel = path.relative(workspaceRoot, abs);
      if (!includeWorkspaceFolder) return rel;
      return path.join(path.basename(workspaceRoot), rel);
    },
    getWorkspaceFolder(uri) {
      const fsPath = typeof uri === "string" ? uri : uri?.fsPath;
      if (!fsPath) return undefined;
      const rel = path.relative(workspaceRoot, path.resolve(fsPath));
      if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) {
        return { uri: Uri.file(workspaceRoot), name: path.basename(workspaceRoot), index: 0 };
      }
      return undefined;
    },
    findFiles(include, exclude, maxResults) {
      return findWorkspaceFiles(include, exclude, maxResults);
    },
    async openTextDocument(uriOrPath) {
      const uri = typeof uriOrPath === "string" ? Uri.file(uriOrPath) : uriOrPath;
      const text = await fsp.readFile(uri.fsPath, "utf8");
      const doc = makeTextDocument(uri, text);
      workspaceApi.textDocuments.push(doc);
      return doc;
    },
    async openNotebookDocument(uriOrPath) {
      const uri = typeof uriOrPath === "string" ? Uri.file(uriOrPath) : uriOrPath;
      let cells = [];
      try {
        const raw = JSON.parse(await fsp.readFile(uri.fsPath, "utf8"));
        cells = (raw.cells ?? []).map((cell) => {
          const source = Array.isArray(cell.source) ? cell.source.join("") : String(cell.source ?? "");
          return {
            kind: cell.cell_type === "markdown" ? 1 : 2,
            document: makeTextDocument(Uri.file(uri.fsPath), source),
            outputs: [],
            executionSummary: undefined,
          };
        });
      } catch {}
      return {
        uri,
        notebookType: "jupyter-notebook",
        cellCount: cells.length,
        cellAt(index) {
          return cells[index];
        },
        getCells() {
          return cells;
        },
        save() {
          return Promise.resolve(true);
        },
        isDirty: false,
        isUntitled: false,
        isClosed: false,
      };
    },
    registerTextDocumentContentProvider(scheme, provider) {
      contentProviders.set(scheme, provider);
      return new Disposable(() => contentProviders.delete(scheme));
    },
    fs: {
      async stat(uri) {
        const st = await fsp.stat(uri.fsPath);
        const type = st.isDirectory() ? 2 : 1;
        return {
          type,
          ctime: st.ctimeMs,
          mtime: st.mtimeMs,
          size: st.size,
          permissions: undefined,
        };
      },
      async readFile(uri) {
        return new Uint8Array(await fsp.readFile(uri.fsPath));
      },
      async writeFile(uri, content) {
        await fsp.mkdir(path.dirname(uri.fsPath), { recursive: true });
        await fsp.writeFile(uri.fsPath, content);
      },
      async createDirectory(uri) {
        await fsp.mkdir(uri.fsPath, { recursive: true });
      },
      async readDirectory(uri) {
        const entries = await fsp.readdir(uri.fsPath, { withFileTypes: true });
        return entries.map((entry) => [entry.name, entry.isDirectory() ? 2 : 1]);
      },
      async delete(uri, opts) {
        await fsp.rm(uri.fsPath, { recursive: !!opts?.recursive, force: true });
      },
      async rename(source, target) {
        await fsp.rename(source.fsPath, target.fsPath);
      },
    },
  };

  const commentsApi = {
    createCommentController(id, label) {
      return {
        id,
        label,
        options: undefined,
        commentingRangeProvider: undefined,
        createCommentThread(uri, range, comments) {
          return { uri, range, comments, collapsibleState: 0, canReply: true, dispose() {} };
        },
        dispose() {},
      };
    },
  };

  const languagesApi = {
    getDiagnostics(uriOrResource) {
      if (uriOrResource) {
        const uri = typeof uriOrResource === "string" ? Uri.file(uriOrResource) : uriOrResource;
        const list = diagnostics.get(uri.fsPath) ?? diagnostics.get(uri.toString()) ?? [];
        return list;
      }
      return [...diagnostics.entries()].map(([key, list]) => [Uri.parse(key.startsWith("file:") ? key : Uri.file(key).toString()), list]);
    },
    registerCodeActionsProvider() {
      return new Disposable();
    },
    registerHoverProvider() {
      return new Disposable();
    },
    registerCodeLensProvider() {
      return new Disposable();
    },
    registerDocumentFormattingEditProvider() {
      return new Disposable();
    },
    createDiagnosticCollection(name) {
      return {
        name,
        set(uriOrList, list) {
          if (Array.isArray(uriOrList)) {
            for (const [u, items] of uriOrList) diagnostics.set(u.fsPath, items);
          } else if (uriOrList) {
            diagnostics.set(uriOrList.fsPath, list ?? []);
          }
        },
        delete(uri) {
          if (uri) diagnostics.delete(uri.fsPath);
          else diagnostics.clear();
        },
        clear() {
          diagnostics.clear();
        },
        dispose() {
          diagnostics.clear();
        },
      };
    },
  };

  const commandsApi = {
    registerCommand(id, callback) {
      registeredCommands.set(id, callback);
      return new Disposable(() => registeredCommands.delete(id));
    },
    async executeCommand(id, ...args) {
      const fn = registeredCommands.get(id);
      if (fn) return fn(...args);
      if (options.onCommand) {
        try {
          const result = await options.onCommand(id, ...args);
          if (result !== undefined) return result;
        } catch {}
      }
      return undefined;
    },
    async getCommands() {
      return [...registeredCommands.keys()];
    },
  };

  const envApi = {
    appName: "Visual Studio Code",
    appRoot: extensionRoot,
    uriScheme: "vscode",
    language: "en",
    clipboard: {
      _text: "",
      async writeText(value) {
        this._text = String(value);
      },
      async readText() {
        return this._text;
      },
    },
    async openExternal(uri) {
      emitOutput("openExternal", typeof uri === "string" ? uri : uri?.toString?.() ?? "");
      return true;
    },
    async asExternalUri(uri) {
      return uri;
    },
  };

  const windowApi = {
    state: windowState,
    activeTextEditor: undefined,
    activeNotebookEditor: undefined,
    visibleTextEditors: [],
    terminal: undefined,
    tabGroups: {
      all: [],
      activeTabGroup: undefined,
      close() {},
      onDidChangeTabs: new EventEmitter().event,
      onDidChangeTabGroups: new EventEmitter().event,
    },
    createOutputChannel(name) {
      return makeOutputChannel(name);
    },
    registerWebviewViewProvider() {
      return new Disposable();
    },
    registerWebviewPanelSerializer() {
      return new Disposable();
    },
    createWebviewPanel(title, viewType, viewColumn, panelOptions) {
      return makeWebviewPanel(title, viewType, viewColumn, panelOptions);
    },
    async showErrorMessage(message, optionsOrItem, ...items) {
      const { items: labels } = normalizeDialogItems(optionsOrItem, items);
      return messageHandler("error", message, labels);
    },
    async showWarningMessage(message, optionsOrItem, ...items) {
      const { items: labels } = normalizeDialogItems(optionsOrItem, items);
      return messageHandler("warning", message, labels);
    },
    async showInformationMessage(message, optionsOrItem, ...items) {
      const { items: labels } = normalizeDialogItems(optionsOrItem, items);
      return messageHandler("info", message, labels);
    },
    async showQuickPick(items, quickPickOptions) {
      const resolved = typeof items === "function" ? await items() : await items;
      const entries = (resolved ?? []).map((item) => ({
        item,
        label: typeof item === "string" ? item : item?.label ?? String(item),
      }));
      const labels = entries.map((entry) => entry.label);
      const resolvePick = (picked) => {
        if (picked === undefined) return undefined;
        if (Array.isArray(picked)) {
          return picked.map((label) => entries.find((entry) => entry.label === label)?.item ?? label);
        }
        return entries.find((entry) => entry.label === picked)?.item ?? picked;
      };
      if (options.onQuickPick) {
        const picked = await options.onQuickPick(labels, quickPickOptions ?? {});
        if (picked !== undefined) return resolvePick(picked);
      }
      if (options.onDialog) {
        const picked = await options.onDialog("quickPick", String(quickPickOptions?.title ?? ""), labels);
        if (picked !== undefined) return resolvePick(picked);
      }
      return undefined;
    },
    async showInputBox(inputOptions) {
      if (options.onInputBox) {
        const result = await options.onInputBox(inputOptions ?? {});
        if (result !== undefined) return result;
      }
      if (options.onDialog) {
        const result = await options.onDialog("inputBox", String(inputOptions?.prompt ?? inputOptions?.title ?? ""), []);
        if (result !== undefined) return result;
      }
      return undefined;
    },
    async showOpenDialog() {
      return undefined;
    },
    async showSaveDialog() {
      return undefined;
    },
    async showTextDocument(documentOrUri) {
      const document = documentOrUri?.uri ? documentOrUri : await workspaceApi.openTextDocument(documentOrUri);
      const editor = makeEditor(document);
      windowApi.activeTextEditor = editor;
      return editor;
    },
    async withProgress(progressOptions, task) {
      const progress = { report() {} };
      return task(progress, { isCancellationRequested: false, onCancellationRequested: new EventEmitter().event });
    },
  };

  const extensionsApi = {
    getExtension() {
      return undefined;
    },
    get all() {
      return [];
    },
    onDidChange: new EventEmitter().event,
  };

  const api = {
    Uri,
    EventEmitter,
    Disposable,
    Position,
    Range,
    Selection,
    MarkdownString,
    CodeAction,
    CodeActionKind,
    Diagnostic,
    DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
    CommentMode: { Editing: 0, Preview: 1 },
    CommentThreadCollapsibleState: { Collapsed: 0, Expanded: 1 },
    ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
    NotebookCellKind: { Markup: 1, Code: 2 },
    ProgressLocation: { SourceControl: 1, Window: 10, Notification: 15 },
    TextEditorRevealType: { Default: 0, InCenter: 1, InCenterIfOutsideViewport: 2, AtTop: 3 },
    ViewColumn: { Active: -1, Beside: -2, One: 1, Two: 2, Three: 3 },
    TabInputTextDiff,
    Tab,
    workspace: workspaceApi,
    window: windowApi,
    commands: commandsApi,
    comments: commentsApi,
    languages: languagesApi,
    env: envApi,
    extensions: extensionsApi,
  };

  const stateDir = path.join(profileDir, "state");
  const globalState = new Memento(path.join(globalStorage, "globalState.json"), loadJson(path.join(stateDir, "globalState.json"), {}));
  const workspaceState = new Memento(path.join(workspaceStorage, "workspaceState.json"));
  const secrets = new SecretStorage(path.join(globalStorage, "secrets.json"));

  const extensionUri = Uri.file(extensionRoot);
  const context = {
    subscriptions: [],
    extension: {
      id: "khrotu.arc-code",
      extensionUri,
      extensionPath: extensionRoot,
      packageJSON,
      isActive: true,
      exports: undefined,
      activate: async () => undefined,
    },
    extensionUri,
    extensionPath: extensionRoot,
    globalStorageUri: Uri.file(globalStorage),
    globalStoragePath: globalStorage,
    storageUri: Uri.file(workspaceStorage),
    storagePath: workspaceStorage,
    logUri: Uri.file(path.join(profileDir, "logs")),
    logPath: path.join(profileDir, "logs"),
    globalState,
    workspaceState,
    secrets,
    asAbsolutePath(relativePath) {
      return path.join(extensionRoot, relativePath);
    },
    environmentVariableCollection: {
      persistent: false,
      replace() {},
      append() {},
      prepend() {},
      get() {
        return undefined;
      },
      delete() {},
      clear() {},
      [Symbol.iterator]() {
        return [][Symbol.iterator]();
      },
    },
  };

  const webview = makeWebview();
  const webviewView = {
    viewType: "arc-sidebar",
    title: "Arc",
    description: undefined,
    badge: undefined,
    visible: true,
    webview,
    show() {},
    onDidChangeVisibility: new EventEmitter().event,
    onDidDispose: webview._disposeEmitter.event,
    dispose() {
      webview._disposeEmitter.fire();
    },
  };

  const logger = {
    info: (msg) => emitOutput("INFO", msg),
    warning: (msg) => emitOutput("WARNING", msg),
    error: (msg) => emitOutput("ERROR", msg),
  };

  return {
    api,
    context,
    output,
    webview,
    webviewView,
    workspaceRoot,
    profileDir,
    globalStorage,
    workspaceStorage,
    extensionRoot,
    packageJSON,
    defaultConfig,
    overrides,
    logger,
    setSettings(next) {
      overrides = { ...overrides, ...next };
    },
    getSettings() {
      return { ...overrides };
    },
  };
}
