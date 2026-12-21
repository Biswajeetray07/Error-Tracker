// Code map of a connected repo (Phase 12b): no AI, only the TypeScript parser.
//
//   parseSource(path, text) -> the file's functions, classes, types, imports,
//                              exports, and every place it uses one of them
//   new CodeMap(files)      -> joins the files: "who calls whom", "which
//                              function is at line N", "which tests import X"
//
// The fix agent uses it to give the model ALL callers of a function before it
// changes one, and to check the model's plan against the real code (12c).
//
// Parsing uses TypeScript 6's classic API (package alias "typescript6"):
// TypeScript 7, which the backend uses for its own typecheck, offers only a
// new API that runs the compiler as a separate process.
//
// Limits (no type checker, on purpose: fast, and works on one file at a time):
// method calls on objects (cart.total()) and path aliases (@/x) are not
// resolved; calls to functions, `new Class()`, and namespace imports are.
import { posix } from "node:path";
import ts from "typescript6";

/** Bump when the parser output changes: stored files are parsed again on the next build. */
export const PARSE_VERSION = 1;

export const MODULE = "<module>";

export type SymbolKind = "function" | "method" | "class" | "interface" | "type" | "enum" | "variable" | "callback";
export type RefKind = "call" | "new" | "ref" | "type";

export interface CodeSymbol {
  /** "applyPromo", "Cart.total", 'app.post("/checkout") handler' */
  name: string;
  kind: SymbolKind;
  /** First and last line, 1-based (the line where the code starts, after its doc comment) */
  line: number;
  endLine: number;
  exported: boolean;
  /** The declaration without its body, e.g. "export function applyPromo(total: number, promo: Promo | undefined): number" */
  signature: string;
}

export interface CodeImport {
  /** Module as written: "./promo.js", "express" */
  from: string;
  typeOnly: boolean;
  /** imported: a name, "default" or "*" (namespace) */
  names: { imported: string; local: string }[];
}

export interface CodeRef {
  /** Symbol whose code contains the use, or "<module>" for top-level code */
  from: string;
  /** Local name used: "applyPromo", or "ns.member" for a namespace import */
  name: string;
  line: number;
  kind: RefKind;
}

export interface ParsedFile {
  symbols: CodeSymbol[];
  imports: CodeImport[];
  /** export { local as exported } and export default <name> (exported = "default") */
  exports: { local: string; exported: string }[];
  /** export { a as b } from "./x" (names) and export * from "./x" (star) */
  reexports: { from: string; star: boolean; names: { imported: string; exported: string }[] }[];
  refs: CodeRef[];
}

export interface StoredFile extends ParsedFile {
  /** Path inside the app (the repo's root folder removed): "src/checkout/promo.ts", as in stack traces */
  path: string;
  isTest: boolean;
}

// --- Parsing one file -------------------------------------------------------------------

function scriptKind(path: string): ts.ScriptKind {
  if (path.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (path.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (/\.[cm]?js$/.test(path)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

const hasModifier = (node: ts.Node, kind: ts.SyntaxKind) =>
  ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((m) => m.kind === kind);

/** Text of a name node, if it has a plain one */
function nameText(name: ts.Node | undefined): string | null {
  if (!name) return null;
  if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text;
  return null;
}

/** A declaration without its body, on one line, at most 300 characters */
function signatureOf(sf: ts.SourceFile, node: ts.Node, bodyStart?: number): string {
  const start = node.getStart(sf);
  const end = bodyStart ?? node.getEnd();
  const text = sf.text.slice(start, end).replace(/\s+/g, " ").trim().replace(/[{=]\s*$/, "").trim();
  return text.length > 300 ? `${text.slice(0, 297)}...` : text;
}

function functionBodyStart(fn: ts.Node): number | undefined {
  if ((ts.isFunctionLike(fn) || ts.isArrowFunction(fn)) && "body" in fn && fn.body) return (fn.body as ts.Node).getStart();
  return undefined;
}

export function parseSource(path: string, text: string): ParsedFile {
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, scriptKind(path));
  const lineOf = (pos: number) => sf.getLineAndCharacterOfPosition(pos).line + 1;

  const symbols: CodeSymbol[] = [];
  const imports: CodeImport[] = [];
  const exports: ParsedFile["exports"] = [];
  const reexports: ParsedFile["reexports"] = [];
  const refs: CodeRef[] = [];
  /** Nodes that start a named symbol: refs inside them belong to it */
  const owners = new Map<ts.Node, string>();

  function addSymbol(node: ts.Node, name: string, kind: SymbolKind, exported: boolean, signature: string) {
    symbols.push({ name, kind, line: lineOf(node.getStart(sf)), endLine: lineOf(node.getEnd()), exported, signature });
    owners.set(node, name);
  }

  // 1. Top-level declarations, imports and exports
  for (const statement of sf.statements) {
    const exported = hasModifier(statement, ts.SyntaxKind.ExportKeyword);
    const isDefault = hasModifier(statement, ts.SyntaxKind.DefaultKeyword);

    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const clause = statement.importClause;
      const names: CodeImport["names"] = [];
      if (clause?.name) names.push({ imported: "default", local: clause.name.text });
      const bindings = clause?.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) names.push({ imported: "*", local: bindings.name.text });
      if (bindings && ts.isNamedImports(bindings)) {
        for (const el of bindings.elements) names.push({ imported: (el.propertyName ?? el.name).text, local: el.name.text });
      }
      imports.push({ from: statement.moduleSpecifier.text, typeOnly: clause?.phaseModifier === ts.SyntaxKind.TypeKeyword, names });
    } else if (ts.isExportDeclaration(statement)) {
      const from = statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier) ? statement.moduleSpecifier.text : null;
      const clause = statement.exportClause;
      const pairs = clause && ts.isNamedExports(clause) ? clause.elements.map((el) => ({ inner: (el.propertyName ?? el.name).text, outer: el.name.text })) : [];
      if (from) {
        reexports.push({ from, star: !clause, names: pairs.map((p) => ({ imported: p.inner, exported: p.outer })) });
      } else {
        for (const p of pairs) exports.push({ local: p.inner, exported: p.outer });
      }
    } else if (ts.isExportAssignment(statement) && !statement.isExportEquals && ts.isIdentifier(statement.expression)) {
      exports.push({ local: statement.expression.text, exported: "default" });
    } else if (ts.isFunctionDeclaration(statement)) {
      const name = statement.name?.text ?? (isDefault ? "default" : null);
      if (name) addSymbol(statement, name, "function", exported, signatureOf(sf, statement, functionBodyStart(statement)));
      if (name && isDefault && name !== "default") exports.push({ local: name, exported: "default" });
    } else if (ts.isClassDeclaration(statement)) {
      const className = statement.name?.text ?? (isDefault ? "default" : null);
      if (!className) continue;
      const header = statement.members[0]?.getStart(sf) ?? statement.getEnd();
      addSymbol(statement, className, "class", exported, signatureOf(sf, statement, header));
      if (isDefault && className !== "default") exports.push({ local: className, exported: "default" });
      for (const member of statement.members) {
        const memberName = ts.isConstructorDeclaration(member) ? "constructor" : nameText(member.name);
        if (!memberName) continue;
        const isFunction =
          ts.isMethodDeclaration(member) ||
          ts.isConstructorDeclaration(member) ||
          ts.isGetAccessorDeclaration(member) ||
          ts.isSetAccessorDeclaration(member) ||
          (ts.isPropertyDeclaration(member) && member.initializer && (ts.isArrowFunction(member.initializer) || ts.isFunctionExpression(member.initializer)));
        if (!isFunction) continue;
        const fn = ts.isPropertyDeclaration(member) ? member.initializer! : member;
        addSymbol(member, `${className}.${memberName}`, "method", exported, signatureOf(sf, member, functionBodyStart(fn)));
      }
    } else if (ts.isInterfaceDeclaration(statement)) {
      addSymbol(statement, statement.name.text, "interface", exported, signatureOf(sf, statement));
    } else if (ts.isTypeAliasDeclaration(statement)) {
      addSymbol(statement, statement.name.text, "type", exported, signatureOf(sf, statement));
    } else if (ts.isEnumDeclaration(statement)) {
      addSymbol(statement, statement.name.text, "enum", exported, signatureOf(sf, statement));
    } else if (ts.isVariableStatement(statement)) {
      const single = statement.declarationList.declarations.length === 1;
      for (const decl of statement.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name)) continue; // destructuring: skipped
        const init = decl.initializer;
        const isFunction = init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init));
        // One declaration: the signature keeps "export const"; otherwise just this declaration
        const node = single ? statement : decl;
        const signature = signatureOf(sf, node, isFunction && init ? functionBodyStart(init) : undefined);
        symbols.push({
          name: decl.name.text,
          kind: isFunction ? "function" : "variable",
          line: lineOf(node.getStart(sf)),
          endLine: lineOf(decl.getEnd()),
          exported,
          signature,
        });
        owners.set(decl, decl.name.text);
      }
    }
  }

  // `export { a }` and `export default a` make a local declaration exported
  for (const e of exports) {
    const s = symbols.find((x) => x.name === e.local);
    if (s) s.exported = true;
  }

  // 2. Uses of top-level names and imports, by the symbol that contains them
  const topLevel = new Set(symbols.filter((s) => !s.name.includes(".")).map((s) => s.name));
  const importLocals = new Map(imports.flatMap((i) => i.names.map((n) => [n.local, n.imported] as const)));
  const callbackNames = new Map<string, number>();

  /** Name for an anonymous function in top-level code, e.g. 'app.post("/checkout") handler' */
  function callbackName(fn: ts.Node): string {
    const parent = fn.parent;
    let name = "<anonymous>";
    if (parent && ts.isCallExpression(parent) && parent.arguments.some((a) => a === fn)) {
      const callee = parent.expression.getText(sf).replace(/\s+/g, "").slice(0, 60);
      const first = parent.arguments[0];
      const label = first && first !== fn && (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first)) ? JSON.stringify(first.text) : "";
      name = label ? `${callee}(${label}) handler` : `${callee}() callback`;
    }
    const seen = (callbackNames.get(name) ?? 0) + 1;
    callbackNames.set(name, seen);
    return seen > 1 ? `${name} #${seen}` : name;
  }

  function isDeclarationName(node: ts.Identifier): boolean {
    const p = node.parent;
    if (ts.isShorthandPropertyAssignment(p)) return false; // { applyPromo } uses the value
    if (ts.isImportSpecifier(p) || ts.isExportSpecifier(p) || ts.isImportClause(p) || ts.isNamespaceImport(p)) return true;
    if (ts.isPropertyAccessExpression(p) && p.name === node) return true; // obj.applyPromo is another thing
    if (ts.isQualifiedName(p) && p.right === node) return true;
    if (ts.isBindingElement(p) && p.propertyName === node) return true;
    return "name" in p && (p as { name?: ts.Node }).name === node;
  }

  function refKind(node: ts.Node): RefKind {
    const p = node.parent;
    if (ts.isCallExpression(p) && p.expression === node) return "call";
    if (ts.isNewExpression(p) && p.expression === node) return "new";
    if (ts.isTypeReferenceNode(p) || ts.isExpressionWithTypeArguments(p) || ts.isTypeQueryNode(p)) return "type";
    return "ref";
  }

  function visit(node: ts.Node, owner: string) {
    let current = owner;
    const named = owners.get(node);
    if (named) current = named;
    else if (owner === MODULE && (ts.isArrowFunction(node) || ts.isFunctionExpression(node))) {
      current = callbackName(node);
      symbols.push({
        name: current,
        kind: "callback",
        line: lineOf(node.getStart(sf)),
        endLine: lineOf(node.getEnd()),
        exported: false,
        signature: signatureOf(sf, node, functionBodyStart(node)),
      });
    }

    if (ts.isIdentifier(node) && !isDeclarationName(node)) {
      const name = node.text;
      const parent = node.parent;
      if (importLocals.get(name) === "*" && (ts.isPropertyAccessExpression(parent) || ts.isQualifiedName(parent))) {
        // ns.member / ns.Type: a use of the member
        const member = ts.isPropertyAccessExpression(parent) ? (parent.expression === node ? parent.name.text : null) : parent.left === node ? parent.right.text : null;
        if (member) refs.push({ from: current, name: `${name}.${member}`, line: lineOf(node.getStart(sf)), kind: refKind(parent) });
      } else if (topLevel.has(name) || importLocals.has(name)) {
        refs.push({ from: current, name, line: lineOf(node.getStart(sf)), kind: refKind(node) });
      }
    }

    ts.forEachChild(node, (child) => visit(child, current));
  }

  for (const statement of sf.statements) {
    if (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) continue;
    visit(statement, MODULE);
  }

  symbols.sort((a, b) => a.line - b.line || b.endLine - a.endLine);
  return { symbols, imports, exports, reexports, refs };
}

/** Last line of the import statements at the top of a file (0 if none) */
export function importBlockEnd(path: string, text: string): number {
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, scriptKind(path));
  let end = 0;
  for (const statement of sf.statements) {
    if (!ts.isImportDeclaration(statement)) break;
    end = sf.getLineAndCharacterOfPosition(statement.getEnd()).line + 1;
  }
  return end;
}

/** First line of the comment block directly above `line` (or `line` itself) */
export function commentStart(text: string, line: number): number {
  const lines = text.split("\n");
  let start = line;
  while (start > 1 && /^\s*(\/\/|\/\*|\*)/.test(lines[start - 2] ?? "")) start--;
  return start;
}

/** Syntax errors (not type errors: those are found by the repo's typecheck in GitHub Actions) */
export function syntaxErrors(path: string, text: string): string[] {
  const result = ts.transpileModule(text, {
    fileName: path,
    reportDiagnostics: true,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.Preserve },
  });
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false, scriptKind(path));
  return (result.diagnostics ?? [])
    .filter((d) => d.file && d.start !== undefined)
    .map((d) => `line ${sf.getLineAndCharacterOfPosition(d.start!).line + 1}: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`);
}

/**
 * Lines of it(...) / test(...) calls at the top level of a file but indented,
 * as if inside a describe block: a test appended after the block's closing "});"
 */
export function strayTests(path: string, text: string): number[] {
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, scriptKind(path));
  const lines: number[] = [];
  for (const statement of sf.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isCallExpression(statement.expression)) continue;
    const callee = statement.expression.expression; // it(...), it.each(...)(...) is not handled
    const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) ? callee.expression.text : "";
    if (name !== "it" && name !== "test") continue;
    const { line, character } = sf.getLineAndCharacterOfPosition(statement.getStart(sf));
    if (character > 0) lines.push(line + 1);
  }
  return lines;
}

// --- Test files -----------------------------------------------------------------------

export function isTestFile(path: string): boolean {
  return /(^|\/)(__tests__|tests?)\//.test(path) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(path);
}

// --- The map across files ---------------------------------------------------------------

export interface SymbolRef {
  path: string;
  name: string;
}

/** A resolved use: code in `path`, inside symbol `from`, uses `target` */
export interface Use {
  path: string;
  from: string;
  line: number;
  kind: RefKind;
  target: SymbolRef;
}

const CODE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
/** NodeNext imports name the compiled file: "./promo.js" means promo.ts */
const SOURCE_FOR: Record<string, string[]> = {
  ".js": [".ts", ".tsx", ".js"],
  ".jsx": [".tsx", ".jsx"],
  ".mjs": [".mts", ".mjs"],
  ".cjs": [".cts", ".cjs"],
};

export class CodeMap {
  readonly files = new Map<string, StoredFile>();
  /** Every use of an app symbol that could be resolved */
  readonly uses: Use[] = [];

  constructor(files: StoredFile[]) {
    for (const f of files) this.files.set(f.path, f);
    for (const f of files) {
      for (const ref of f.refs) {
        const target = this.resolveLocal(f, ref.name);
        if (target) this.uses.push({ path: f.path, from: ref.from, line: ref.line, kind: ref.kind, target });
      }
    }
  }

  /** "./promo.js" imported from src/server.ts -> "src/checkout/promo.ts"; packages and unknown files -> null */
  resolveModule(fromPath: string, specifier: string): string | null {
    if (!specifier.startsWith(".")) return null;
    const base = posix.normalize(posix.join(posix.dirname(fromPath), specifier));
    if (base.startsWith("..")) return null;
    const ext = posix.extname(base);
    const sources = SOURCE_FOR[ext];
    const candidates = sources
      ? sources.map((e) => base.slice(0, -ext.length) + e)
      : [base, ...CODE_EXTENSIONS.map((e) => base + e), ...CODE_EXTENSIONS.map((e) => `${base}/index${e}`)];
    return candidates.find((c) => this.files.has(c)) ?? null;
  }

  /** What `name` exported from `path` really is (follows re-exports) */
  resolveExport(path: string, name: string, depth = 0): SymbolRef | null {
    const file = this.files.get(path);
    if (!file || depth > 8) return null;

    const alias = file.exports.find((e) => e.exported === name);
    if (alias) return this.resolveLocal(file, alias.local, depth + 1);
    if (name !== "default" && file.symbols.some((s) => s.name === name && s.exported)) return { path, name };

    for (const re of file.reexports) {
      const target = this.resolveModule(path, re.from);
      if (!target) continue;
      const named = re.names.find((n) => n.exported === name);
      if (named) return this.resolveExport(target, named.imported, depth + 1);
      if (re.star && name !== "default") {
        const found = this.resolveExport(target, name, depth + 1);
        if (found) return found;
      }
    }
    return null;
  }

  /** What a name used inside `file` points to: its own top-level symbol, or an imported one */
  resolveLocal(file: StoredFile, name: string, depth = 0): SymbolRef | null {
    const dot = name.indexOf(".");
    if (dot > 0) {
      const ns = name.slice(0, dot);
      const imp = file.imports.find((i) => i.names.some((n) => n.local === ns && n.imported === "*"));
      const target = imp && this.resolveModule(file.path, imp.from);
      return target ? this.resolveExport(target, name.slice(dot + 1), depth + 1) : null;
    }
    if (file.symbols.some((s) => s.name === name)) return { path: file.path, name };
    for (const imp of file.imports) {
      const n = imp.names.find((x) => x.local === name);
      if (!n || n.imported === "*") continue;
      const target = this.resolveModule(file.path, imp.from);
      return target ? this.resolveExport(target, n.imported, depth + 1) : null;
    }
    return null;
  }

  /** Repo file for a stack-frame path: "src/x.ts", "./src/x.ts" or "/app/src/x.ts" -> "src/x.ts" (null if none) */
  fileForFramePath(framePath: string): string | null {
    const clean = framePath.replace(/\\/g, "/").replace(/^file:\/\//, "").replace(/^webpack:\/\/\/?/, "").replace(/[?#].*$/, "");
    const relative = clean.replace(/^\.\//, "");
    if (this.files.has(relative)) return relative;
    // An absolute path: the longest repo path it ends with
    let best: string | null = null;
    for (const path of this.files.keys()) {
      if (clean.endsWith(`/${path}`) && (!best || path.length > best.length)) best = path;
    }
    return best;
  }

  symbol(ref: SymbolRef): CodeSymbol | undefined {
    return this.files.get(ref.path)?.symbols.find((s) => s.name === ref.name);
  }

  /** The innermost symbol containing a line: where a stack frame points */
  symbolAt(path: string, line: number): CodeSymbol | null {
    const inside = (this.files.get(path)?.symbols ?? []).filter((s) => s.line <= line && line <= s.endLine);
    return inside.sort((a, b) => a.endLine - a.line - (b.endLine - b.line))[0] ?? null;
  }

  /** Every place that uses the symbol (calls it, passes it, or uses the type), except itself */
  callersOf(target: SymbolRef): Use[] {
    return this.uses.filter(
      (u) => u.target.path === target.path && u.target.name === target.name && !(u.path === target.path && u.from === target.name),
    );
  }

  /** What the symbol's own code uses (for a class: also its methods' code) */
  calleesOf(target: SymbolRef): Use[] {
    return this.uses.filter(
      (u) => u.path === target.path && (u.from === target.name || u.from.startsWith(`${target.name}.`)) && !(u.target.path === target.path && u.target.name === target.name),
    );
  }

  /** Files that import this file */
  importersOf(path: string): string[] {
    const result: string[] = [];
    for (const f of this.files.values()) {
      const modules = [...f.imports.map((i) => i.from), ...f.reexports.map((r) => r.from)];
      if (modules.some((m) => this.resolveModule(f.path, m) === path)) result.push(f.path);
    }
    return result.sort();
  }

  /** Test files that import this file */
  testsFor(path: string): string[] {
    return this.importersOf(path).filter((p) => this.files.get(p)?.isTest);
  }
}
