import { existsSync, readFileSync } from 'fs';
import { createRequire } from 'module';
import { dirname, isAbsolute, join, resolve } from 'path';
import type { GeneratorConfig } from '../config.js';

/**
 * The parameter names of each NSwag client method, in the order the method
 * declares them, keyed by {@link clientMethodKey}. The trailing `AbortSignal`
 * is left out: no generated call passes one.
 */
export type ClientSignatures = ReadonlyMap<string, readonly string[]>;

export function clientMethodKey(className: string, methodName: string): string {
  return `${className}.${methodName}`;
}

const CLASS_DECLARATION = /^export\s+(?:declare\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/;
const MEMBER_START = /^(\s+)(?:public\s+)?(?:async\s+)?([A-Za-z_$][\w$]*)\(/;
const PARAMETER = /^\s*(?:\.\.\.)?([A-Za-z_$][\w$]*)\??\s*(?::\s*([\s\S]*?))?\s*(?:=[\s\S]*)?$/;
const ABORT_SIGNAL = /^AbortSignal(?:\s*\|\s*undefined)?$/;

/**
 * Read the method signatures out of an NSwag TypeScript client, from its `.ts`
 * source or its `.d.ts` declarations. A method is a member of a top-level
 * `export class` with a return type annotation, which leaves out constructors,
 * `protected` response processors and the DTO classes' `init` and `toJSON`.
 * A parameter it cannot read, a destructured one say, throws: dropping it would
 * shift every later argument into the wrong position.
 *
 * It reads text rather than a syntax tree because TypeScript 7 ships no
 * compiler API to parse with, and the client is generated in a fixed shape.
 */
export function readClientSignatures(source: string): ClientSignatures {
  const signatures = new Map<string, readonly string[]>();
  const lines = source.split(/\r?\n/);
  let className: string | undefined;
  let memberIndent: string | undefined;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const declared = line.match(CLASS_DECLARATION);
    if (declared) {
      className = declared[1];
      memberIndent = undefined;
      continue;
    }
    if (line.startsWith('}')) {
      className = undefined;
      continue;
    }
    if (!className || line.trim() === '') continue;

    memberIndent ??= line.match(/^\s*/)![0];
    const member = line.match(MEMBER_START);
    if (!member || member[1] !== memberIndent || member[2] === 'constructor') continue;

    // A formatter may wrap a long signature, so the parameter list can run on.
    const open = member[0].length - 1;
    let text = line;
    let close = matchingParen(text, open);
    for (let next = i + 1; close === -1 && next < lines.length; next++) {
      text += `\n${lines[next]}`;
      close = matchingParen(text, open);
    }
    if (close === -1 || !/^\s*:/.test(text.slice(close + 1))) continue;

    const pieces = splitTopLevel(text.slice(open + 1, close))
      .map(piece => stripComments(piece).trim())
      .filter(piece => piece !== '')
      .map(piece => {
        const parsed = piece.match(PARAMETER);
        if (!parsed) {
          throw new Error(
            `Could not read the parameter '${piece}' of ${className}.${member[2]} in the NSwag client. ` +
            'Only plain parameters (name, optional marker, type, default) are supported, not destructured ones.',
          );
        }
        return parsed;
      });
    const signal = pieces.findIndex(p => ABORT_SIGNAL.test(p[2] ?? ''));
    if (signal !== -1 && signal !== pieces.length - 1) {
      throw new Error(
        `${className}.${member[2]} in the NSwag client takes an AbortSignal before its last parameter; ` +
        'only a trailing one can be left out of the generated call.',
      );
    }
    const parameters = (signal === -1 ? pieces : pieces.slice(0, -1)).map(p => p[1]);
    signatures.set(clientMethodKey(className, member[2]), parameters);
  }

  return signatures;
}

type Scanned = { index: number; char: string; kind: 'code' | 'quote' | 'comment' };

/**
 * Walk `text` from `from`, telling code from the string literals and comments in it,
 * so a bracket or comma inside either is not mistaken for structure.
 */
function* scan(text: string, from = 0): Generator<Scanned> {
  let i = from;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === '/' && (next === '*' || next === '/')) {
      const end = next === '*' ? text.indexOf('*/', i + 2) : text.indexOf('\n', i + 2);
      const stop = end === -1 ? text.length : next === '*' ? end + 2 : end;
      for (; i < stop; i++) yield { index: i, char: text[i], kind: 'comment' };
    } else if (ch === '"' || ch === "'" || ch === '`') {
      yield { index: i++, char: ch, kind: 'quote' };
      for (; i < text.length; i++) {
        yield { index: i, char: text[i], kind: 'quote' };
        if (text[i] === '\\') {
          if (++i < text.length) yield { index: i, char: text[i], kind: 'quote' };
        } else if (text[i] === ch) {
          i++;
          break;
        }
      }
    } else {
      yield { index: i++, char: ch, kind: 'code' };
    }
  }
}

/** `text` without its block and line comments. */
function stripComments(text: string): string {
  let out = '';
  for (const { char, kind } of scan(text)) if (kind !== 'comment') out += char;
  return out;
}

/** The index of the `)` closing the `(` at `open`, or -1 when the text ends first. */
function matchingParen(text: string, open: number): number {
  let depth = 0;
  for (const { index, char, kind } of scan(text, open)) {
    if (kind !== 'code') continue;
    if (char === '(') depth++;
    else if (char === ')' && --depth === 0) return index;
  }
  return -1;
}

/** Split a parameter list on the commas between parameters, not those inside a type. */
function splitTopLevel(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (const { index, char, kind } of scan(list)) {
    if (kind !== 'code') continue;
    if ('([{<'.includes(char)) depth++;
    else if (')]}'.includes(char) || (char === '>' && list[index - 1] !== '=')) depth--;
    else if (char === ',' && depth === 0) {
      parts.push(list.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(list.slice(start));
  return parts;
}

/**
 * The file holding the NSwag client's TypeScript, to read its signatures from.
 * {@link GeneratorConfig.nswagClientSource} names it outright; otherwise
 * {@link GeneratorConfig.nswagClientPath} is resolved the way the ApiClient
 * wrapper imports it, to its `.ts` source or `.d.ts` declarations.
 */
export function locateClientSource(config: GeneratorConfig, cwd: string): string {
  if (config.nswagClientSource) {
    const explicit = resolve(cwd, config.nswagClientSource);
    if (!existsSync(explicit)) throw new Error(`NSwag client source not found: ${explicit}`);
    return explicit;
  }

  const importer = resolve(cwd, config.outputDir, config.apiClientOutput);
  const specifier = config.nswagClientPath;
  const relative = specifier.startsWith('.') || isAbsolute(specifier);
  const resolved = relative
    ? resolve(dirname(importer), specifier)
    : resolvePackage(specifier, dirname(importer));
  const found = (resolved ? sourceCandidates(resolved).find(existsSync) : undefined)
    ?? (relative ? undefined : typesSource(specifier, dirname(importer)));
  if (!found) {
    throw new Error(
      `Could not find the TypeScript of the NSwag client '${specifier}' imported from ${importer}. ` +
      'Set nswagClientSource to its .ts or .d.ts file.',
    );
  }
  return found;
}

/** The source beside the package's `types` (else `import`) entry: a split layout's `require` target has none beside it. */
function typesSource(specifier: string, fromDir: string): string | undefined {
  const types = resolveTypes(specifier, fromDir);
  return types ? sourceCandidates(types).find(existsSync) : undefined;
}

function resolvePackage(specifier: string, fromDir: string): string | undefined {
  try {
    return createRequire(join(fromDir, 'index.js')).resolve(specifier);
  } catch {
    return resolveTypes(specifier, fromDir);
  }
}

/**
 * Resolve a package the `require` conditions cannot reach, an ESM-only one whose
 * `exports` offers `types` and `import` and no `default`, by the `types` entry the
 * ApiClient wrapper's imports are checked against.
 */
function resolveTypes(specifier: string, fromDir: string): string | undefined {
  const parts = specifier.split('/');
  const name = parts.slice(0, specifier.startsWith('@') ? 2 : 1).join('/');
  const subpath = `.${specifier.slice(name.length)}`;

  for (let dir = fromDir; ; dir = dirname(dir)) {
    const root = join(dir, 'node_modules', name);
    const manifestPath = join(root, 'package.json');
    if (existsSync(manifestPath)) {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
        exports?: unknown;
        types?: string;
        typings?: string;
      };
      const exports = manifest.exports;
      const entries = exports !== null && typeof exports === 'object' && !Array.isArray(exports) && Object.keys(exports).some(k => k.startsWith('.'))
        ? (exports as Record<string, unknown>)
        : { '.': exports };
      const target = typesTarget(entries[subpath]) ?? (subpath === '.' ? manifest.types ?? manifest.typings : undefined);
      return target ? resolve(root, target) : undefined;
    }
    if (dirname(dir) === dir) return undefined;
  }
}

/** The file a conditional `exports` target offers under `types`, or failing that `import`. */
function typesTarget(target: unknown): string | undefined {
  if (typeof target === 'string') return target;
  if (target === null || typeof target !== 'object') return undefined;
  const conditions = target as Record<string, unknown>;
  for (const condition of ['types', 'import', 'default']) {
    const found = typesTarget(conditions[condition]);
    if (found) return found;
  }
  return undefined;
}

function sourceCandidates(path: string): string[] {
  if (/\.[cm]?ts$/.test(path)) return [path];
  const stem = path.replace(/\.[cm]?js$/, '');
  return [`${stem}.ts`, `${stem}.d.ts`, join(path, 'index.ts'), join(path, 'index.d.ts')];
}
