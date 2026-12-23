/**
 * The references in a stylesheet, found by tokenizing it as CSS Syntax Level 3 does, so a url()
 * inside a comment or a string is never one, escapes are read, and `@import` is found only at the
 * top level, with its conditions (layer, supports, media) kept.
 */

type TokenType = 'ws' | 'comment' | 'string' | 'bad-string' | 'url' | 'bad-url' | 'function' | 'at' | 'ident' | 'number' | '(' | ')' | '[' | ']' | '{' | '}' | ';' | 'delim';

interface Token {
  type: TokenType;
  start: number;
  end: number;
  /** The unescaped value of a string, url, function name, at-keyword or ident. */
  value: string;
}

const isHex = (char: string) => /^[0-9a-fA-F]$/.test(char);
const isNameStart = (char: string | undefined) => char !== undefined && (/^[A-Za-z_]$/.test(char) || char.charCodeAt(0) >= 0x80);
const isName = (char: string | undefined) => char !== undefined && (isNameStart(char) || /^[0-9-]$/.test(char));
const isWs = (char: string | undefined) => char === ' ' || char === '\t' || char === '\n' || char === '\r' || char === '\f';
const isDigit = (char: string | undefined) => char !== undefined && char >= '0' && char <= '9';

function validEscape(text: string, at: number): boolean {
  return text[at] === '\\' && at + 1 < text.length && text[at + 1] !== '\n' && text[at + 1] !== '\r' && text[at + 1] !== '\f';
}

/** Reads one escape after its backslash at `at`; returns the character and where it ends. */
interface Escaped { char: string; end: number }

function readEscape(text: string, at: number): Escaped {
  let index = at + 1;
  if (index >= text.length) return { char: '�', end: index };
  if (isHex(text[index])) {
    let hex = '';
    while (index < text.length && hex.length < 6 && isHex(text[index])) hex += text[index++];
    if (text[index] === '\r' && text[index + 1] === '\n') index += 2;
    else if (isWs(text[index])) index++;
    const code = Number.parseInt(hex, 16);
    const char = code === 0 || (code >= 0xd800 && code <= 0xdfff) || code > 0x10ffff ? '�' : String.fromCodePoint(code);
    return { char, end: index };
  }
  return { char: text[index], end: index + 1 };
}

function startsIdent(text: string, at: number): boolean {
  if (text[at] === '-') return isNameStart(text[at + 1]) || text[at + 1] === '-' || validEscape(text, at + 1);
  return isNameStart(text[at]) || validEscape(text, at);
}

interface NameRead { value: string; end: number }

function readName(text: string, at: number): NameRead {
  let value = '';
  let index = at;
  while (index < text.length) {
    if (isName(text[index])) value += text[index++];
    else if (validEscape(text, index)) {
      const escape = readEscape(text, index);
      value += escape.char;
      index = escape.end;
    } else break;
  }
  return { value, end: index };
}

/** CSS tokens with their offsets in `text`, at most `limit` of them. */
function tokenize(text: string, limit: number): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  const push = (type: TokenType, start: number, end: number, value = '') => {
    tokens.push({ type, start, end, value });
    index = end;
  };
  while (index < text.length && tokens.length < limit) {
    const start = index;
    const char = text[index];
    if (char === '/' && text[index + 1] === '*') {
      const close = text.indexOf('*/', index + 2);
      push('comment', start, close < 0 ? text.length : close + 2);
    } else if (isWs(char)) {
      let end = index;
      while (isWs(text[end])) end++;
      push('ws', start, end);
    } else if (char === '"' || char === "'") {
      let value = '';
      let end = index + 1;
      let type: TokenType = 'string';
      while (end < text.length) {
        const next = text[end];
        if (next === char) { end++; break; }
        if (next === '\n' || next === '\r' || next === '\f') { type = 'bad-string'; break; }
        if (next === '\\') {
          if (end + 1 >= text.length) { end++; continue; }
          if (text[end + 1] === '\n' || text[end + 1] === '\f') { end += 2; continue; }
          if (text[end + 1] === '\r') { end += text[end + 2] === '\n' ? 3 : 2; continue; }
          const escape = readEscape(text, end);
          value += escape.char;
          end = escape.end;
          continue;
        }
        value += next;
        end++;
      }
      push(type, start, end, value);
    } else if (isDigit(char) || ((char === '.' || char === '+' || char === '-') && (isDigit(text[index + 1]) || (text[index + 1] === '.' && isDigit(text[index + 2]))))) {
      let end = index + 1;
      while (end < text.length && (isDigit(text[end]) || text[end] === '.' || ((text[end] === 'e' || text[end] === 'E') && (isDigit(text[end + 1]) || ((text[end + 1] === '+' || text[end + 1] === '-') && isDigit(text[end + 2])))))) {
        end += text[end] === 'e' || text[end] === 'E' ? (isDigit(text[end + 1]) ? 1 : 2) : 1;
      }
      // A unit or % is part of the number: `5url(` is a dimension then a bracket, never a function.
      if (text[end] === '%') end++;
      else if (startsIdent(text, end)) end = readName(text, end).end;
      push('number', start, end);
    } else if (startsIdent(text, index)) {
      const name = readName(text, index);
      if (text[name.end] === '(') {
        if (name.value.toLowerCase() === 'url') {
          let look = name.end + 1;
          while (isWs(text[look])) look++;
          if (text[look] === '"' || text[look] === "'") push('function', start, name.end + 1, 'url');
          else consumeUrl(text, start, name.end + 1, push);
        } else push('function', start, name.end + 1, name.value);
      } else push('ident', start, name.end, name.value);
    } else if (char === '@' && startsIdent(text, index + 1)) {
      const name = readName(text, index + 1);
      push('at', start, name.end, name.value);
    } else if ('()[]{};'.includes(char)) {
      // SAFETY: the branch tested that char is one of these single-character token types.
      push(char as TokenType, start, index + 1);
    } else if (char === '\\' && !validEscape(text, index)) {
      push('delim', start, index + 1);
    } else {
      push('delim', start, index + 1);
    }
  }
  return tokens;
}

/** An unquoted url( … ): its value, or a bad url that runs to the next `)`. */
function consumeUrl(text: string, start: number, from: number, push: (type: TokenType, start: number, end: number, value?: string) => void): void {
  let index = from;
  while (isWs(text[index])) index++;
  let value = '';
  const bad = () => {
    while (index < text.length && text[index] !== ')') index += validEscape(text, index) ? readEscape(text, index).end - index : 1;
    push('bad-url', start, Math.min(index + 1, text.length));
  };
  while (index < text.length) {
    const char = text[index];
    if (char === ')') return push('url', start, index + 1, value);
    if (isWs(char)) {
      while (isWs(text[index])) index++;
      if (text[index] === ')' ) return push('url', start, index + 1, value);
      if (index >= text.length) return push('url', start, index, value);
      return bad();
    }
    if (char === '"' || char === "'" || char === '(' || char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f) return bad();
    if (char === '\\') {
      if (!validEscape(text, index)) return bad();
      const escape = readEscape(text, index);
      value += escape.char;
      index = escape.end;
      continue;
    }
    value += char;
    index++;
  }
  push('url', start, index, value);
}

/** A reference a stylesheet makes. `start`/`end` span the text to replace. */
type CssReference =
  | { kind: 'url'; start: number; end: number; value: string }
  | { kind: 'import'; start: number; end: number; value: string; conditions: ImportConditions };

/** An @import's conditions, as the rule that wraps the imported sheet's rules keeps them. */
export interface ImportConditions {
  /** `layer` alone is an anonymous layer (''); absent: no layer. */
  layer?: string;
  supports?: string;
  media?: string;
}

/** The text inside a function token's brackets, from just after `(` to its matching `)`. */
interface Bracketed { inner: string; next: number }

function insideBrackets(text: string, tokens: Token[], at: number): Bracketed {
  let depth = 1;
  let index = at + 1;
  while (index < tokens.length && depth > 0) {
    const type = tokens[index].type;
    if (type === '(' || type === 'function') depth++;
    else if (type === ')') depth--;
    index++;
  }
  const end = depth === 0 ? tokens[index - 1].start : text.length;
  return { inner: text.slice(tokens[at].end, end), next: index };
}

function significant(token: Token | undefined): boolean {
  return token !== undefined && token.type !== 'ws' && token.type !== 'comment';
}

/** What a stylesheet references, and how many tokens reading it took (a pass caps the total). */
export interface CssScan {
  references: CssReference[];
  tokens: number;
  /** The token cap was reached: references after that point were not looked for. */
  truncated: boolean;
}

/**
 * The url() values, image-set() strings and top-level @import rules in a stylesheet, reading at
 * most `tokenLimit` tokens. An @import counts only where a browser applies it: before any other
 * rule (only @charset and @layer statements may come first). Each token is looked at a bounded
 * number of times: a malformed rule is skipped past, never read again.
 */
export function cssReferences(text: string, tokenLimit = Number.POSITIVE_INFINITY): CssScan {
  const tokens = tokenize(text, tokenLimit);
  // Stopped at the cap before the end of the text: a rule still open at the last token is cut off, not ended.
  const truncated = tokens.length >= tokenLimit && (tokens.at(-1)?.end ?? 0) < text.length;
  const found: CssReference[] = [];
  let braces = 0;
  // Function names open around the current token, innermost last.
  const functions: string[] = [];
  // A top-level statement starts here (nothing significant yet since the last `;` or `}`).
  let statementStart = true;
  // An ordinary rule has been seen: later @imports are ignored, as a browser ignores them.
  let importsClosed = false;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    const topLevel = braces === 0 && functions.length === 0;
    if (topLevel && statementStart && significant(token)) {
      statementStart = false;
      const keyword = token.type === 'at' ? token.value.toLowerCase() : '';
      if (keyword === 'import') {
        // After an ordinary rule a browser ignores the @import: it is left as written, and nothing in it loads.
        const rule = importsClosed ? { next: skipRule(tokens, index) } : importRule(text, tokens, index, truncated);
        if ('reference' in rule) found.push(rule.reference);
        // Valid or not, the rule ends where its reading stopped: never read twice.
        index = rule.next - 1;
        statementStart = true;
        continue;
      }
      if (keyword !== 'charset' && keyword !== 'import' && !(keyword === 'layer' && endsAtSemicolon(tokens, index))) importsClosed = true;
    }
    if (token.type === '{') braces++;
    else if (token.type === '}') {
      braces = Math.max(0, braces - 1);
      if (braces === 0) statementStart = true;
    } else if (token.type === ';' && braces === 0) statementStart = true;
    else if (token.type === 'function') functions.push(token.value.toLowerCase());
    else if (token.type === '(') functions.push('');
    else if (token.type === ')') functions.pop();
    if (token.type === 'url') {
      found.push({ kind: 'url', start: token.start, end: token.end, value: token.value });
    } else if (token.type === 'function' && token.value.toLowerCase() === 'url') {
      // url( "x" ): the string, then the bracket.
      let look = index + 1;
      while (look < tokens.length && !significant(tokens[look])) look++;
      const value = tokens[look];
      let close = look + 1;
      while (close < tokens.length && !significant(tokens[close])) close++;
      if (value?.type === 'string' && tokens[close]?.type === ')') {
        found.push({ kind: 'url', start: token.start, end: tokens[close].end, value: value.value });
        functions.pop();
        index = close;
      }
    } else if (token.type === 'string' && /^(?:-webkit-)?image-set$/.test(functions.at(-1) ?? '')) {
      // image-set("a.png" 1x, …): a bare string there is a URL.
      found.push({ kind: 'url', start: token.start, end: token.end, value: token.value });
    }
  }
  return { references: found, tokens: tokens.length, truncated };
}

/** An at-rule's prelude ends at `;` (a statement) rather than `{` (a block), looking no further than either. */
function endsAtSemicolon(tokens: Token[], at: number): boolean {
  for (let index = at + 1; index < tokens.length; index++) {
    if (tokens[index].type === ';') return true;
    if (tokens[index].type === '{') return false;
  }
  return true;
}

type ImportRead = { reference: CssReference; next: number } | { next: number };

/** The end of a rule that isn't a valid @import: its `;`, or past its `{…}` block, as CSS error recovery reads it. */
function skipRule(tokens: Token[], at: number): number {
  let depth = 0;
  for (let index = at; index < tokens.length; index++) {
    const type = tokens[index].type;
    if (type === '{' || type === '(' || type === '[' || type === 'function') depth++;
    else if (type === '}' || type === ')' || type === ']') {
      depth--;
      if (depth === 0 && type === '}') return index + 1;
    } else if (type === ';' && depth === 0) return index + 1;
  }
  return tokens.length;
}

/**
 * An @import rule from its at-keyword: target, conditions, and the token after its `;`; else where
 * the invalid rule ends. `truncated`: the tokens stop at the cap, so a rule that runs past the last
 * one isn't known to end there, and is left as written.
 */
function importRule(text: string, tokens: Token[], at: number, truncated: boolean): ImportRead {
  let index = at + 1;
  while (index < tokens.length && !significant(tokens[index])) index++;
  const target = tokens[index];
  let value: string | undefined;
  if (target?.type === 'string' || target?.type === 'url') {
    value = target.value;
    index++;
  } else if (target?.type === 'function' && target.value === 'url') {
    let look = index + 1;
    while (look < tokens.length && !significant(tokens[look])) look++;
    const string = tokens[look];
    let close = look + 1;
    while (close < tokens.length && !significant(tokens[close])) close++;
    if (string?.type !== 'string' || tokens[close]?.type !== ')') return { next: skipRule(tokens, at) };
    value = string.value;
    index = close + 1;
  }
  if (value === undefined) return { next: skipRule(tokens, at) };
  const conditions: ImportConditions = {};
  const mediaStart = (): number => {
    while (index < tokens.length && !significant(tokens[index])) index++;
    return index;
  };
  let next = mediaStart();
  const layerToken = tokens[next];
  if (layerToken?.type === 'ident' && layerToken.value.toLowerCase() === 'layer') {
    conditions.layer = '';
    index = next + 1;
  } else if (layerToken?.type === 'function' && layerToken.value.toLowerCase() === 'layer') {
    const inside = insideBrackets(text, tokens, next);
    conditions.layer = inside.inner.trim();
    index = inside.next;
  }
  next = mediaStart();
  const supportsToken = tokens[next];
  if (supportsToken?.type === 'function' && supportsToken.value.toLowerCase() === 'supports') {
    const inside = insideBrackets(text, tokens, next);
    conditions.supports = inside.inner.trim();
    index = inside.next;
  }
  const media = mediaStart();
  // The rule ends at the first `;` (or `{`, which makes it invalid: left as written).
  let end = media;
  while (end < tokens.length && tokens[end].type !== ';' && tokens[end].type !== '{') end++;
  if (tokens[end]?.type === '{') return { next: skipRule(tokens, at) };
  if (end >= tokens.length && truncated) return { next: tokens.length };
  const mediaText = text.slice(tokens[media]?.start ?? text.length, tokens[end]?.start ?? text.length).trim();
  if (mediaText) conditions.media = mediaText;
  const stop = tokens[end] ? tokens[end].end : text.length;
  return { reference: { kind: 'import', start: tokens[at].start, end: stop, value, conditions }, next: end + 1 };
}

/** The rules that hold an imported sheet's rules under its import's conditions: an opening and a closing. */
export function conditionWrap(conditions: ImportConditions): [string, string] {
  let open = '';
  let close = '';
  if (conditions.media) { open += `@media ${conditions.media}{`; close = `}${close}`; }
  if (conditions.supports) { open += `@supports (${conditions.supports}){`; close = `}${close}`; }
  if (conditions.layer !== undefined) { open += conditions.layer ? `@layer ${conditions.layer}{` : '@layer{'; close = `}${close}`; }
  return [open, close];
}
