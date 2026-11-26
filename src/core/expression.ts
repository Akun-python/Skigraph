import { canonicalJson, isRecord } from "./json.js";
import { SkillGraphError } from "./types.js";
import type { JsonObject, JsonValue } from "./types.js";

type Token = { kind: "value" | "identifier" | "operator" | "paren" | "comma"; value: string };

export interface ExpressionNodeState {
  status?: string;
  visits?: number;
  completed?: boolean;
}

/**
 * Expression context is intentionally data-only: the parser never reaches into
 * the filesystem or the runtime. The engine supplies a snapshot so a route can
 * depend on upstream completion, artifacts, loop progress and cross-node
 * results without giving expressions arbitrary code execution.
 */
export interface ExpressionContext {
  result: JsonObject;
  loop?: JsonObject;
  nodes?: Record<string, ExpressionNodeState>;
  artifacts?: Set<string>;
  results?: Record<string, JsonObject>;
  inputs?: JsonObject;
}

function tokenize(source: string): Token[] {
  if (source.length > 2048) throw new SkillGraphError("invalid_route", "Route expression is too long");
  const tokens: Token[] = [];
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    if (/\s/.test(char)) { index++; continue; }
    if (char === "(" || char === ")") { tokens.push({ kind: "paren", value: char }); index++; continue; }
    if (char === ",") { tokens.push({ kind: "comma", value: char }); index++; continue; }
    if (char === "\"" || char === "'") {
      const quote = char;
      let end = index + 1;
      let escaped = false;
      for (; end < source.length; end++) {
        const current = source[end];
        if (!escaped && current === quote) break;
        escaped = !escaped && current === "\\";
        if (current !== "\\") escaped = false;
      }
      if (end >= source.length) throw new SkillGraphError("invalid_route", "Unterminated string in route expression");
      const raw = source.slice(index + 1, end);
      tokens.push({ kind: "value", value: quote === '"' ? JSON.parse(`"${raw}"`) : raw.replace(/\\'/g, "'").replace(/\\\\/g, "\\") });
      index = end + 1;
      continue;
    }
    const operator = source.slice(index).match(/^(===|!==|==|!=|>=|<=|&&|\|\||>|<|!)/)?.[1];
    if (operator) { tokens.push({ kind: "operator", value: operator }); index += operator.length; continue; }
    const identifier = source.slice(index).match(/^[A-Za-z_][A-Za-z0-9_.:-]*/)?.[0];
    if (identifier) { tokens.push({ kind: "identifier", value: identifier }); index += identifier.length; continue; }
    const number = source.slice(index).match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?/ )?.[0];
    if (number) { tokens.push({ kind: "value", value: number }); index += number.length; continue; }
    throw new SkillGraphError("invalid_route", `Unsupported token near ${source.slice(index, index + 16)}`);
  }
  if (tokens.length > 200) throw new SkillGraphError("invalid_route", "Route expression has too many tokens");
  return tokens;
}

const MAX_REGEX_LENGTH = 256;

function asString(value: JsonValue | undefined): string { return value === undefined || value === null ? "" : String(value); }
function asNumber(value: JsonValue | undefined): number { return typeof value === "number" ? value : Number(value); }

class Parser {
  private index = 0;
  constructor(private readonly tokens: Token[], private readonly context: ExpressionContext) {}

  parse(): boolean {
    const value = this.parseOr();
    if (this.index !== this.tokens.length) throw new SkillGraphError("invalid_route", "Unexpected token in route expression");
    return Boolean(value);
  }

  private parseOr(): JsonValue {
    let value = this.parseAnd();
    while (this.take("||")) {
      const right = this.parseAnd();
      value = Boolean(value) || Boolean(right);
    }
    return value;
  }

  private parseAnd(): JsonValue {
    let value = this.parseComparison();
    while (this.take("&&")) {
      const right = this.parseComparison();
      value = Boolean(value) && Boolean(right);
    }
    return value;
  }

  private parseComparison(): JsonValue {
    const left = this.parseUnary();
    const operator = this.peek("==") || this.peek("===") || this.peek("!=") || this.peek("!==") || this.peek(">=") || this.peek("<=") || this.peek(">") || this.peek("<");
    if (!operator) return left;
    this.index++;
    const right = this.parseUnary();
    switch (operator) {
      case "==": case "===": return canonicalJson(left) === canonicalJson(right);
      case "!=": case "!==": return canonicalJson(left) !== canonicalJson(right);
      case ">": return typeof left === "number" && typeof right === "number" && left > right;
      case ">=": return typeof left === "number" && typeof right === "number" && left >= right;
      case "<": return typeof left === "number" && typeof right === "number" && left < right;
      case "<=": return typeof left === "number" && typeof right === "number" && left <= right;
      default: return false;
    }
  }

  private parseUnary(): JsonValue {
    if (this.take("!")) return !Boolean(this.parseUnary());
    if (this.take("(")) {
      const value = this.parseOr();
      if (!this.take(")")) throw new SkillGraphError("invalid_route", "Missing closing parenthesis");
      return value;
    }
    const token = this.tokens[this.index++];
    if (!token) throw new SkillGraphError("invalid_route", "Missing expression value");
    if (token.kind === "value") {
      if (token.value === "true") return true;
      if (token.value === "false") return false;
      if (token.value === "null") return null;
      if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(token.value)) return Number(token.value);
      return token.value;
    }
    if (token.kind !== "identifier") throw new SkillGraphError("invalid_route", "Expected a value");
    if (this.peek("(")) return this.call(token.value);
    return this.resolve(token.value);
  }

  private call(name: string): JsonValue {
    const fn = name.toLowerCase();
    const normalized = fn.replace(/[_-]/g, "");
    this.index++; // consume "("
    const args: JsonValue[] = [];
    if (!this.peek(")")) {
      do {
        args.push(this.parseOr());
      } while (this.take(","));
    }
    if (!this.take(")")) throw new SkillGraphError("invalid_route", `Missing closing parenthesis for ${name}()`);
    switch (normalized) {
      case "len": case "length":
        this.assertArgs(name, args, 1, 1);
        return Array.isArray(args[0]) ? args[0].length : typeof args[0] === "string" ? args[0].length : args[0] === null || args[0] === undefined ? 0 : 1;
      case "contains": case "includes":
        this.assertArgs(name, args, 2, 2);
        return Array.isArray(args[0]) ? args[0].some((item) => canonicalJson(item) === canonicalJson(args[1])) : asString(args[0]).includes(asString(args[1]));
      case "startswith":
        this.assertArgs(name, args, 2, 2);
        return asString(args[0]).startsWith(asString(args[1]));
      case "endswith":
        this.assertArgs(name, args, 2, 2);
        return asString(args[0]).endsWith(asString(args[1]));
      case "matches": {
        this.assertArgs(name, args, 2, 2);
        const pattern = asString(args[1]);
        if (pattern.length > MAX_REGEX_LENGTH) throw new SkillGraphError("invalid_route", "matches() pattern is too long");
        try { return new RegExp(pattern).test(asString(args[0])); } catch { throw new SkillGraphError("invalid_route", "matches() pattern is not a valid regular expression"); }
      }
      case "coalesce": case "default": {
        for (const value of args) if (value !== null && value !== undefined && value !== "") return value;
        return null;
      }
      case "number": {
        this.assertArgs(name, args, 1, 1);
        const value = asNumber(args[0]);
        return Number.isFinite(value) ? value : null;
      }
      case "string":
        this.assertArgs(name, args, 1, 1);
        return asString(args[0]);
      case "lower":
        this.assertArgs(name, args, 1, 1);
        return asString(args[0]).toLowerCase();
      case "upper":
        this.assertArgs(name, args, 1, 1);
        return asString(args[0]).toUpperCase();
      case "trim":
        this.assertArgs(name, args, 1, 1);
        return asString(args[0]).trim();
      case "empty": {
        this.assertArgs(name, args, 1, 1);
        const value = args[0];
        return value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0);
      }
      case "completed":
        this.assertArgs(name, args, 1, 1);
        return this.context.nodes?.[asString(args[0])]?.completed === true;
      case "visits":
        this.assertArgs(name, args, 1, 1);
        return this.context.nodes?.[asString(args[0])]?.visits ?? 0;
      case "nodestatus":
        this.assertArgs(name, args, 1, 1);
        return this.context.nodes?.[asString(args[0])]?.status ?? "pending";
      case "hasartifact": case "artifactexists":
        this.assertArgs(name, args, 1, 1);
        return this.context.artifacts?.has(asString(args[0])) === true;
      case "result": {
        this.assertArgs(name, args, 1, 2);
        const value = this.context.results?.[asString(args[0])];
        if (args.length === 1) return value ?? null;
        return this.readPath(value, asString(args[1]));
      }
      case "input": {
        this.assertArgs(name, args, 1, 2);
        const value = this.context.inputs?.[asString(args[0])];
        if (args.length === 1) return value ?? null;
        return this.readPath(value, asString(args[1]));
      }
      case "loopiterations":
        return typeof this.context.loop?.iterations === "number" ? this.context.loop.iterations : 0;
      case "looplimit":
        return typeof this.context.loop?.max_iterations === "number" ? this.context.loop.max_iterations : typeof this.context.loop?.maxIterations === "number" ? this.context.loop.maxIterations : 0;
      default:
        throw new SkillGraphError("invalid_route", `Unknown function ${name}()`);
    }
  }

  private assertArgs(name: string, args: JsonValue[], min: number, max: number): void {
    if (args.length < min || args.length > max) throw new SkillGraphError("invalid_route", `${name}() expects ${min === max ? min : `${min}-${max}`} argument(s)`);
  }

  private readPath(value: JsonValue | undefined, path: string): JsonValue {
    let current: unknown = value;
    for (const part of path.split(".").filter(Boolean)) {
      if (part === "length" && Array.isArray(current)) current = current.length;
      else if (isRecord(current)) current = current[part];
      else current = undefined;
    }
    return current === undefined ? null : (current as JsonValue);
  }

  private resolve(path: string): JsonValue {
    if (/^(?:result|loop|inputs?|nodes?)(?:\.[A-Za-z_][A-Za-z0-9_:.-]*|\.length)*$/.test(path)) {
      const parts = path.split(".");
      let current: unknown;
      if (parts[0] === "result") current = this.context.result;
      else if (parts[0] === "loop") current = this.context.loop;
      else if (parts[0] === "input" || parts[0] === "inputs") current = this.context.inputs;
      else if (parts[0] === "node" || parts[0] === "nodes") {
        current = this.context.nodes;
        if (parts[1] && parts.length > 2) current = this.context.nodes?.[parts[1]];
      }
      for (const part of parts.slice(1)) {
        if (part === "length" && Array.isArray(current)) current = current.length;
        else if (isRecord(current)) current = current[part];
        else current = undefined;
      }
      return current === undefined ? null : (current as JsonValue);
    }
    if (/^[A-Za-z_][A-Za-z0-9_-]*:$/.test(path)) throw new SkillGraphError("invalid_route", `Reference ${path} is not allowed`);
    // Bare identifiers resolve against the node result first, then loop state.
    // This keeps old workflows (`decision == "pass"`) working while still
    // rejecting arbitrary host-scope access.
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(path)) {
      if (isRecord(this.context.result) && Object.hasOwn(this.context.result, path)) return this.context.result[path] as JsonValue;
      if (isRecord(this.context.loop) && Object.hasOwn(this.context.loop, path)) return this.context.loop[path] as JsonValue;
      return null;
    }
    throw new SkillGraphError("invalid_route", `Reference ${path} is not allowed`);
  }

  private peek(value: string): string | undefined {
    return this.tokens[this.index]?.value === value ? value : undefined;
  }

  private take(value: string): boolean {
    if (this.peek(value)) { this.index++; return true; }
    return false;
  }
}

export function evaluateExpression(source: string | undefined, context: ExpressionContext): boolean {
  if (!source || !source.trim()) return true;
  return new Parser(tokenize(source), context).parse();
}
