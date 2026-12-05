import { FileAccessError } from './errors.js';

/** Default number of characters one read returns before it pages. */
export const DEFAULT_MAX_CHARS = 100_000;
/** The most characters one read may return, whatever the caller asks for. */
export const MAX_CHARS_LIMIT = 1_000_000;

export interface LineWindowOptions {
  /** First line to return, counted from 1. */
  startLine?: number;
  /** Last line to return, inclusive. Defaults to the end. */
  endLine?: number;
  /** Stop before the window exceeds this many characters. */
  maxChars?: number;
}

export interface LineWindow {
  text: string;
  totalLines: number;
  startLine: number;
  /** Last line returned, or startLine - 1 when no line was returned. */
  endLine: number;
  /** Where the next read should start, or null at the end of the requested range and file. */
  nextStartLine: number | null;
  /** True when maxChars stopped the window before the requested end. */
  truncated: boolean;
  /** True when a single line was longer than maxChars and was cut. */
  lineCut: boolean;
}

/** Splits on LF, CRLF or CR. A final line break does not start an extra empty line. */
export function splitLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.split(/\r\n|\r|\n/);
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

export function validateWindow(options: LineWindowOptions): Required<Pick<LineWindowOptions, 'startLine' | 'maxChars'>> & { endLine?: number } {
  const startLine = options.startLine ?? 1;
  const maxChars = options.maxChars ?? DEFAULT_MAX_CHARS;
  if (!Number.isSafeInteger(startLine) || startLine < 1) {
    throw new FileAccessError('INVALID_ARGUMENT', 'startLine must be a whole number of 1 or more.');
  }
  if (options.endLine !== undefined && (!Number.isSafeInteger(options.endLine) || options.endLine < startLine)) {
    throw new FileAccessError('INVALID_ARGUMENT', 'endLine must be a whole number no smaller than startLine.');
  }
  if (!Number.isSafeInteger(maxChars) || maxChars < 1 || maxChars > MAX_CHARS_LIMIT) {
    throw new FileAccessError('INVALID_ARGUMENT', `maxChars must be between 1 and ${MAX_CHARS_LIMIT}.`);
  }
  return { startLine, maxChars, ...(options.endLine === undefined ? {} : { endLine: options.endLine }) };
}

/** Returns lines startLine..endLine (1-based, inclusive), bounded by maxChars. */
export function selectLines(lines: readonly string[], options: LineWindowOptions = {}): LineWindow {
  const { startLine, endLine, maxChars } = validateWindow(options);
  const totalLines = lines.length;
  if (startLine > Math.max(totalLines, 1)) {
    throw new FileAccessError('INVALID_ARGUMENT', `startLine ${startLine} is past the end: there are ${totalLines} lines.`);
  }
  const lastWanted = Math.min(endLine ?? totalLines, totalLines);
  const out: string[] = [];
  let chars = 0;
  let truncated = false;
  let lineCut = false;
  for (let number = startLine; number <= lastWanted; number++) {
    const line = lines[number - 1]!;
    const cost = line.length + (out.length ? 1 : 0);
    if (chars + cost > maxChars) {
      if (out.length === 0) {
        // One line longer than the whole budget: return its start rather than nothing.
        out.push(line.slice(0, maxChars));
        lineCut = true;
      }
      truncated = true;
      break;
    }
    out.push(line);
    chars += cost;
  }
  const last = startLine + out.length - 1;
  const nextStartLine = last < totalLines ? last + 1 : null;
  return { text: out.join('\n'), totalLines, startLine, endLine: last, nextStartLine, truncated, lineCut };
}
