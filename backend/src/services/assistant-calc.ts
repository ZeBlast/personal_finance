/**
 * The assistant's calculator: arithmetic on figures from other tools, so the model never works a
 * sum out in its head. Numbers, + - * /, parentheses, unary minus, and a trailing % (a fraction:
 * 20% is 0.2). Anything else is refused; nothing is ever run as code.
 */

const MAX_LENGTH = 200;

type Token = { kind: "number"; value: number } | { kind: "op"; value: string };

function tokenize(expression: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < expression.length) {
    const ch = expression[i]!;
    if (ch === " ") {
      i++;
    } else if (/[0-9.]/.test(ch)) {
      const match = /^(\d+(\.\d+)?|\.\d+)/.exec(expression.slice(i));
      if (!match) throw new Error(`Cannot read the number at "${expression.slice(i, i + 8)}".`);
      tokens.push({ kind: "number", value: Number(match[0]) });
      i += match[0].length;
    } else if ("+-*/()%".includes(ch)) {
      tokens.push({ kind: "op", value: ch });
      i++;
    } else {
      throw new Error(
        `Only numbers, + - * /, parentheses and % are allowed (found "${ch}"). Write 1000, not 1,000.`,
      );
    }
  }
  return tokens;
}

/** The value of an arithmetic expression. Throws on anything else. */
export function evaluate(expression: string): number {
  if (expression.length > MAX_LENGTH) throw new Error("That expression is too long.");
  const tokens = tokenize(expression);
  if (tokens.length === 0) throw new Error("Give an expression to work out, such as 1200 * 12.");
  let pos = 0;
  const peek = (): Token | undefined => tokens[pos];
  const isOp = (value: string): boolean => {
    const t = peek();
    return t?.kind === "op" && t.value === value;
  };

  // expression := term (("+" | "-") term)*
  const expr = (): number => {
    let value = term();
    while (isOp("+") || isOp("-")) {
      const op = (tokens[pos++] as Token).value;
      const right = term();
      value = op === "+" ? value + right : value - right;
    }
    return value;
  };
  // term := unary (("*" | "/") unary)*
  const term = (): number => {
    let value = unary();
    while (isOp("*") || isOp("/")) {
      const op = (tokens[pos++] as Token).value;
      const right = unary();
      if (op === "/" && right === 0) throw new Error("Cannot divide by zero.");
      value = op === "*" ? value * right : value / right;
    }
    return value;
  };
  // unary := "-" unary | postfix
  const unary = (): number => {
    if (isOp("-")) {
      pos++;
      return -unary();
    }
    return postfix();
  };
  // postfix := primary "%"?
  const postfix = (): number => {
    const value = primary();
    if (isOp("%")) {
      pos++;
      return value / 100;
    }
    return value;
  };
  // primary := number | "(" expression ")"
  const primary = (): number => {
    const t = peek();
    if (t?.kind === "number") {
      pos++;
      return t.value;
    }
    if (isOp("(")) {
      pos++;
      const value = expr();
      if (!isOp(")")) throw new Error("A parenthesis is not closed.");
      pos++;
      return value;
    }
    throw new Error("The expression is incomplete or has an operator out of place.");
  };

  const result = expr();
  if (pos !== tokens.length) throw new Error("The expression has something extra at the end.");
  if (!Number.isFinite(result)) throw new Error("The result is not a number.");
  return result;
}

/**
 * An amount the model gave, in major units (dollars): a number, or text such as "$1,500" or
 * "2,345.67 USD". Null when it is not an amount.
 */
export function parseMoney(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const cleaned = value
    .trim()
    .replace(/^\$/, "")
    .replace(/\s*[A-Z]{3}$/, "")
    .replace(/,/g, "");
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
  return Number(cleaned);
}
