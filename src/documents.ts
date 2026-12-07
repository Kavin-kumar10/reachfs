import { availableParallelism } from 'node:os';
import { extname } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { SupportedFileType } from 'officeparser';
import type { DocumentSection, WorkerInput, WorkerOutput } from './document-worker.js';
import { FileAccessError } from './errors.js';
import { decodeText, type SharedFilesystem } from './filesystem.js';
import { DEFAULT_MAX_CHARS, selectLines, validateWindow, type LineWindowOptions } from './lines.js';

type Signature = 'zip' | 'pdf' | 'rtf' | 'text';

interface FormatInfo {
  fileType: SupportedFileType;
  signature: Signature;
  label: string;
  csvDelimiter?: string;
}

/** Extension → how to read it. Reading never runs macros, so macro-enabled workbooks are fine. */
export const DOCUMENT_FORMATS: Readonly<Record<string, FormatInfo>> = {
  pdf: { fileType: 'pdf', signature: 'pdf', label: 'PDF' },
  docx: { fileType: 'docx', signature: 'zip', label: 'Word document' },
  pptx: { fileType: 'pptx', signature: 'zip', label: 'PowerPoint presentation' },
  xlsx: { fileType: 'xlsx', signature: 'zip', label: 'Excel workbook' },
  xlsm: { fileType: 'xlsx', signature: 'zip', label: 'Excel workbook' },
  odt: { fileType: 'odt', signature: 'zip', label: 'OpenDocument text' },
  odp: { fileType: 'odp', signature: 'zip', label: 'OpenDocument presentation' },
  ods: { fileType: 'ods', signature: 'zip', label: 'OpenDocument spreadsheet' },
  rtf: { fileType: 'rtf', signature: 'rtf', label: 'RTF document' },
  csv: { fileType: 'csv', signature: 'text', label: 'CSV file' },
  tsv: { fileType: 'csv', signature: 'text', label: 'TSV file', csvDelimiter: '\t' },
};

const LEGACY_FORMATS: Readonly<Record<string, string>> = { doc: 'docx', xls: 'xlsx', ppt: 'pptx' };

export const SUPPORTED_DOCUMENT_EXTENSIONS = Object.keys(DOCUMENT_FORMATS).map(ext => `.${ext}`);

function startsWith(bytes: Uint8Array, prefix: readonly number[], offset = 0): boolean {
  return prefix.every((value, index) => bytes[offset + index] === value);
}

/** Picks the format from the extension, then checks the content really is that kind of file. */
export function detectFormat(path: string, bytes: Uint8Array): { extension: string; format: FormatInfo } {
  const extension = extname(path).slice(1).toLowerCase();
  const legacy = LEGACY_FORMATS[extension];
  if (legacy) {
    throw new FileAccessError('UNSUPPORTED_FORMAT', `The old binary .${extension} format is not supported. Save the file as .${legacy} and read that.`);
  }
  const format = DOCUMENT_FORMATS[extension];
  if (!format) {
    throw new FileAccessError('UNSUPPORTED_FORMAT', `read_document supports ${SUPPORTED_DOCUMENT_EXTENSIONS.join(', ')}. Use read_text_file for plain-text files.`);
  }
  const bom = startsWith(bytes, [0xef, 0xbb, 0xbf]) ? 3 : 0;
  let matches: boolean;
  switch (format.signature) {
    case 'zip': matches = startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]); break;
    case 'pdf': matches = Buffer.from(bytes.subarray(0, 1024)).includes('%PDF-'); break;
    case 'rtf': matches = startsWith(bytes, [...Buffer.from('{\\rtf')], bom); break;
    case 'text':
      try { decodeText(bytes); matches = true; } catch { matches = false; }
      break;
  }
  if (!matches) {
    throw new FileAccessError('TYPE_MISMATCH', `The file's content is not a valid ${format.label} (.${extension}). It may be corrupt or renamed from another format.`);
  }
  return { extension, format };
}

interface ParsedDocument {
  lines: string[];
  sections: DocumentSection[];
  metadata: Record<string, unknown>;
  warnings: string[];
  chars: number;
}

export interface DocumentReaderOptions {
  /** Memory for each parsing thread (default 4096 MB). */
  workerMemoryMb?: number;
  /** Override the parse deadline; by default 60 s plus 2 s per MiB, at most 10 minutes. */
  timeoutMs?: number;
  /** Documents parsed at the same time (default: 2, or 1 on a single-core machine). */
  maxConcurrentParses?: number;
}

const MAX_CACHED_DOCUMENTS = 8;
const MAX_CACHED_CHARS = 100_000_000;
const MAX_LISTED_SECTIONS = 500;

export class DocumentReader {
  private readonly cache = new Map<string, ParsedDocument>();
  private readonly inFlight = new Map<string, Promise<ParsedDocument>>();
  private readonly waiting: (() => void)[] = [];
  private running = 0;
  private parses = 0;
  private readonly maxConcurrent: number;

  constructor(private readonly filesystem: SharedFilesystem, private readonly options: DocumentReaderOptions = {}) {
    this.maxConcurrent = options.maxConcurrentParses ?? Math.min(2, availableParallelism());
  }

  /** How many documents this reader has parsed (cache misses). */
  get parseCount(): number {
    return this.parses;
  }

  async readDocument(input: string, window: LineWindowOptions = {}) {
    validateWindow(window);
    const { path, bytes, version, size } = await this.filesystem.readFileBytes(input);
    const { extension, format } = detectFormat(path, bytes);
    const parsed = await this.parsed(`${version}:${extension}`, bytes, format, size);
    const selected = selectLines(parsed.lines, { ...window, maxChars: window.maxChars ?? DEFAULT_MAX_CHARS });
    const allListed = parsed.sections.length <= MAX_LISTED_SECTIONS;
    const sections = allListed ? parsed.sections
      : parsed.sections.filter(section => section.line >= selected.startLine && section.line <= selected.endLine).slice(0, MAX_LISTED_SECTIONS);
    return {
      path, format: extension, version, bytes: size, ...selected,
      sections, sectionCount: parsed.sections.length, sectionsComplete: allListed,
      metadata: parsed.metadata, warnings: parsed.warnings,
    };
  }

  private async parsed(key: string, bytes: Uint8Array, format: FormatInfo, size: number): Promise<ParsedDocument> {
    const cached = this.cache.get(key);
    if (cached) {
      // Refresh its place in the least-recently-used order.
      this.cache.delete(key);
      this.cache.set(key, cached);
      return cached;
    }
    const pending = this.inFlight.get(key);
    if (pending) return pending;
    const task = this.limited(() => this.parseInWorker(bytes, format, size)).then(result => {
      this.remember(key, result);
      return result;
    }).finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, task);
    return task;
  }

  private remember(key: string, document: ParsedDocument): void {
    if (document.chars > MAX_CACHED_CHARS) return;
    this.cache.set(key, document);
    let total = 0;
    for (const entry of this.cache.values()) total += entry.chars;
    for (const [oldKey, entry] of this.cache) {
      if (this.cache.size <= MAX_CACHED_DOCUMENTS && total <= MAX_CACHED_CHARS) break;
      this.cache.delete(oldKey);
      total -= entry.chars;
    }
  }

  private async limited<T>(work: () => Promise<T>): Promise<T> {
    if (this.running >= this.maxConcurrent) await new Promise<void>(resolve => this.waiting.push(resolve));
    this.running++;
    try {
      return await work();
    } finally {
      this.running--;
      this.waiting.shift()?.();
    }
  }

  private parseInWorker(bytes: Uint8Array, format: FormatInfo, size: number): Promise<ParsedDocument> {
    this.parses++;
    const timeoutMs = this.options.timeoutMs ?? Math.min(60_000 + Math.ceil(size / (1024 * 1024)) * 2_000, 600_000);
    // Copy into a buffer the worker can own; the original stays with the caller.
    const copy = new Uint8Array(bytes);
    const input: WorkerInput = { bytes: copy, fileType: format.fileType, ...(format.csvDelimiter ? { csvDelimiter: format.csvDelimiter } : {}) };
    // Built: run the compiled .js worker. Under tsx (development and tests): register tsx
    // inside the worker, then load the .ts source. (Passing --import tsx in execArgv is not
    // honoured by every Node 22 release.)
    const fromSource = import.meta.url.endsWith('.ts');
    const options = {
      workerData: input,
      transferList: [copy.buffer],
      resourceLimits: { maxOldGenerationSizeMb: this.options.workerMemoryMb ?? 4096 },
      stdout: true,
      stderr: true,
    };
    const worker = fromSource
      ? new Worker(`import(${JSON.stringify(import.meta.resolve('tsx/esm/api'))}).then(tsx => { tsx.register(); return import(${JSON.stringify(new URL('./document-worker.ts', import.meta.url).href)}); });`, { ...options, eval: true })
      : new Worker(new URL('./document-worker.js', import.meta.url), options);
    // Discard parser console noise (pdf.js warnings) instead of mixing it into the server log.
    worker.stdout.resume();
    worker.stderr.resume();
    return new Promise<ParsedDocument>((resolve, reject) => {
      let settled = false;
      const finish = (action: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        void worker.terminate();
        action();
      };
      const timer = setTimeout(() => finish(() => reject(new FileAccessError('TOO_COMPLEX',
        `Reading the document took longer than ${Math.round(timeoutMs / 1000)} seconds and was stopped.`))), timeoutMs);
      worker.once('message', (output: WorkerOutput) => finish(() => {
        if (!output.ok) {
          reject(new FileAccessError(output.code, output.message));
          return;
        }
        const chars = output.lines.reduce((sum, line) => sum + line.length + 1, 0);
        resolve({ lines: output.lines, sections: output.sections, metadata: output.metadata, warnings: output.warnings, chars });
      }));
      worker.once('error', error => finish(() => reject((error as NodeJS.ErrnoException).code === 'ERR_WORKER_OUT_OF_MEMORY'
        ? new FileAccessError('TOO_COMPLEX', 'The document needed more memory than allowed while being read.')
        : new FileAccessError('PARSE_FAILED', 'The document could not be read; it may be corrupt or not the format its name says.'))));
      worker.once('exit', () => finish(() => reject(new FileAccessError('PARSE_FAILED', 'The document reader stopped unexpectedly.'))));
    });
  }
}
