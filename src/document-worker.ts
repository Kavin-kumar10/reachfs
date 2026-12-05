// Runs in a worker thread: parses one document and turns it into plain-text lines.
// Isolated so that a hostile or huge file can exhaust only this thread's memory
// (resourceLimits) or time (terminated by the parent), never the server.
import { parentPort, workerData } from 'node:worker_threads';
import { OfficeGenerator, OfficeParser, type OfficeContentNode, type OfficeParserAST, type SupportedFileType } from 'officeparser';
import { splitLines } from './lines.js';

export interface WorkerInput {
  bytes: Uint8Array;
  fileType: SupportedFileType;
  csvDelimiter?: string;
}

export interface DocumentSection {
  title: string;
  line: number;
}

export type WorkerOutput =
  | {
    ok: true;
    lines: string[];
    sections: DocumentSection[];
    metadata: { title?: string; author?: string; pages?: number; slides?: number; sheets?: number };
    warnings: string[];
  }
  | { ok: false; code: string; message: string };

const ENCRYPTED = new Set(['PASSWORD_REQUIRED', 'PASSWORD_INCORRECT', 'DOCUMENT_DECRYPTION_FAILED']);
const TOO_COMPLEX = new Set(['XML_ELEMENT_LIMIT_EXCEEDED', 'MAX_NESTING_DEPTH_EXCEEDED', 'OUTPUT_TOO_LARGE', 'PDF_PROCESS_FAILED']);

function cleanLines(text: string): string[] {
  const lines = splitLines(text).map(line => line.trimEnd());
  while (lines.length && lines[0] === '') lines.shift();
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** A spreadsheet cell on one line: escape the separator and keep embedded line breaks visible. */
function cellText(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r\n|\r|\n/g, '\\n');
}

function metadataNumber(node: OfficeContentNode, key: string): number | undefined {
  const value = (node.metadata as Record<string, unknown> | undefined)?.[key];
  return typeof value === 'number' ? value : undefined;
}

function metadataString(node: OfficeContentNode, key: string): string | undefined {
  const value = (node.metadata as Record<string, unknown> | undefined)?.[key];
  return typeof value === 'string' ? value : undefined;
}

async function nodeText(ast: OfficeParserAST, nodes: OfficeContentNode[]): Promise<string[]> {
  const { value } = await OfficeGenerator.generate({ ...ast, content: nodes } as OfficeParserAST, 'text', { includeImages: false });
  return cleanLines(typeof value === 'string' ? value : String(value));
}

async function render(ast: OfficeParserAST): Promise<Omit<Extract<WorkerOutput, { ok: true }>, 'ok' | 'warnings'>> {
  const lines: string[] = [];
  const sections: DocumentSection[] = [];
  const startSection = (title: string) => {
    sections.push({ title, line: lines.length + 1 });
    lines.push(`=== ${title} ===`);
  };
  const meta = ast.metadata as Record<string, unknown> | undefined;
  const metadata: Extract<WorkerOutput, { ok: true }>['metadata'] = {
    ...(typeof meta?.title === 'string' && meta.title ? { title: meta.title } : {}),
    ...(typeof meta?.author === 'string' && meta.author ? { author: meta.author } : {}),
  };
  const top = ast.content;

  if (top.some(node => node.type === 'sheet')) {
    const sheets = top.filter(node => node.type === 'sheet');
    metadata.sheets = sheets.length;
    for (const [index, sheet] of sheets.entries()) {
      startSection(`Sheet: ${metadataString(sheet, 'sheetName') ?? `Sheet${index + 1}`}`);
      for (const [rowIndex, row] of (sheet.children ?? []).entries()) {
        if (row.type !== 'row') continue;
        const cells: string[] = [];
        for (const [cellIndex, cell] of (row.children ?? []).entries()) {
          cells[metadataNumber(cell, 'col') ?? cellIndex] = cellText(cell.text ?? '');
        }
        const filled = Array.from(cells, value => value ?? '');
        while (filled.length && filled[filled.length - 1] === '') filled.pop();
        if (!filled.length) continue;
        const rowNumber = (metadataNumber(row.children?.[0] ?? row, 'row') ?? rowIndex) + 1;
        lines.push(`[row ${rowNumber}] ${filled.join(' | ')}`);
      }
    }
  } else if (top.some(node => node.type === 'slide' || node.type === 'page')) {
    let slides = 0;
    let pages = 0;
    for (const node of top) {
      if (node.type === 'slide') {
        slides++;
        startSection(`Slide ${metadataNumber(node, 'slideNumber') ?? slides}`);
      } else if (node.type === 'page') {
        pages++;
        startSection(`Page ${metadataNumber(node, 'pageNumber') ?? pages}`);
      }
      lines.push(...await nodeText(ast, [node]));
      const notes = (node.notes ?? []).map(note => note.text?.trim()).filter(Boolean);
      if (notes.length) lines.push(...notes.flatMap(note => cleanLines(`Notes: ${note}`)));
    }
    if (slides) metadata.slides = slides;
    if (pages) metadata.pages = pages;
  } else {
    lines.push(...await nodeText(ast, top));
    // Headings become sections, matched in order against the rendered lines.
    let cursor = 0;
    for (const node of top) {
      if (node.type !== 'heading' || !node.text?.trim()) continue;
      const wanted = node.text.trim();
      const found = lines.findIndex((line, index) => index >= cursor && line.trim() === wanted);
      if (found === -1) continue;
      sections.push({ title: wanted, line: found + 1 });
      cursor = found + 1;
    }
  }
  return { lines, sections, metadata };
}

async function main(input: WorkerInput): Promise<WorkerOutput> {
  try {
    const ast = await OfficeParser.parseOffice(Buffer.from(input.bytes), {
      fileType: input.fileType,
      // Work offline: never fetch the pdf.js worker, CMaps or OCR data from a CDN.
      allowRemoteAssets: false,
      // This worker thread already bounds memory and time, and terminating it
      // must not leave a separate pdf.js process behind.
      pdfParserConfig: { separateProcess: false, extractTextColor: false },
      ignoreSlideMasters: true,
      ignoreComments: true,
      ...(input.csvDelimiter ? { csvDelimiter: input.csvDelimiter } : {}),
    });
    const rendered = await render(ast);
    return { ok: true, ...rendered, warnings: [...new Set(ast.warnings.map(warning => String(warning.code)))] };
  } catch (error) {
    const issue = (error as { officeIssue?: { code?: string } }).officeIssue?.code;
    if (issue && ENCRYPTED.has(issue)) {
      return { ok: false, code: 'ENCRYPTED_DOCUMENT', message: 'The document is password-protected. Remove the password and save it again to read it here.' };
    }
    if (issue && (TOO_COMPLEX.has(issue) || issue.endsWith('_LIMIT_EXCEEDED'))) {
      return { ok: false, code: 'TOO_COMPLEX', message: `The document exceeded a safety limit while being read (${issue}).` };
    }
    return { ok: false, code: 'PARSE_FAILED', message: `The document could not be read; it may be corrupt or not the format its name says${issue ? ` (${issue})` : ''}.` };
  }
}

if (parentPort) {
  const output = await main(workerData as WorkerInput);
  parentPort.postMessage(output);
}
