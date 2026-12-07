import assert from 'node:assert/strict';
import { copyFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { callReachFsTool } from '../src/client.js';
import { DocumentReader, detectFormat } from '../src/documents.js';
import { SharedFilesystem } from '../src/filesystem.js';
import { connectedClient, fixture, runningServer, NEEDS_SYMLINKS } from './helpers.js';

const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url));

async function documentRoot(t: TestContext) {
  const files = await fixture(t);
  for (const name of await readdir(FIXTURES)) await copyFile(join(FIXTURES, name), join(files.root, name));
  const filesystem = await SharedFilesystem.create(files.root);
  return { ...files, filesystem, reader: new DocumentReader(filesystem) };
}

test('reads PDF pages as numbered sections and pages through them', async t => {
  const { reader } = await documentRoot(t);
  const first = await reader.readDocument('sample.pdf', { maxChars: 200 });
  assert.equal(first.format, 'pdf');
  assert.equal(first.metadata.pages, 2);
  assert.deepEqual(first.sections.map(section => section.title), ['Page 1', 'Page 2']);
  assert.ok(first.text.startsWith('=== Page 1 ===\nInvoice summary page one\nTotal due: 4200 USD'));
  assert.equal(first.truncated, true);
  const page2 = first.sections[1]!.line;
  const second = await reader.readDocument('sample.pdf', { startLine: page2, endLine: page2 + 1 });
  assert.equal(second.text, '=== Page 2 ===\nFiller line 61');
  const end = await reader.readDocument('sample.pdf', { startLine: first.totalLines });
  assert.equal(end.text, 'Final line: signed by Finance');
  assert.equal(end.nextStartLine, null);
});

test('reads PowerPoint and OpenDocument slides with their tables', async t => {
  const { reader } = await documentRoot(t);
  for (const name of ['sample.pptx', 'sample.odp']) {
    const deck = await reader.readDocument(name);
    assert.equal(deck.metadata.slides, 3, name);
    assert.deepEqual(deck.sections.map(section => section.title), ['Slide 1', 'Slide 2', 'Slide 3'], name);
    assert.match(deck.text, /=== Slide 2 ===\nDetails\n\n\| Region \| Q3 +\|\n\| North +\| 120 \|/, name);
    assert.equal(deck.nextStartLine, null);
  }
});

test('reads spreadsheets row by row with sheet sections and row numbers', async t => {
  const { reader } = await documentRoot(t);
  for (const name of ['sample.xlsx', 'sample.ods']) {
    const book = await reader.readDocument(name);
    assert.equal(book.metadata.sheets, 2, name);
    assert.equal(book.text.split('\n').slice(0, 4).join('\n'),
      '=== Sheet: Details ===\n[row 1] Region | Q3\n[row 2] North | 120\n[row 3] South | 95', name);
    const textSheet = book.sections.find(section => section.title === 'Sheet: Text')!;
    const rows = await reader.readDocument(name, { startLine: textSheet.line + 1, endLine: textSheet.line + 2 });
    assert.equal(rows.text, '[row 1] Quarterly report\n[row 2] Revenue grew strongly.', name);
  }
});

test('reads CSV and TSV, keeping multi-line cells and separators on one row', async t => {
  const { reader } = await documentRoot(t);
  const csv = await reader.readDocument('sample.csv');
  assert.equal(csv.text, '=== Sheet: Sheet1 ===\n[row 1] name | amount | note\n[row 2] Alice | 10 | multi\\nline\n[row 3] Bob | 20 | has \\| pipe');
  const tsv = await reader.readDocument('sample.tsv');
  assert.equal(tsv.text, '=== Sheet: Sheet1 ===\n[row 1] city | population\n[row 2] Paris | 2100000\n[row 3] Oslo | 700000');
});

test('reads Word and OpenDocument text with headings as sections', async t => {
  const { reader } = await documentRoot(t);
  for (const name of ['sample.docx', 'sample.odt']) {
    const doc = await reader.readDocument(name);
    assert.deepEqual(doc.sections, [{ title: 'Quarterly report', line: 1 }, { title: 'Details', line: 3 }], name);
    assert.match(doc.text, /^Quarterly report\nRevenue grew strongly\.\nDetails\n/, name);
    assert.match(doc.text, /Second paragraph line\.$/, name);
  }
});

test('refuses unsupported, legacy and disguised files with clear codes', async t => {
  const { root, reader } = await documentRoot(t);
  await writeFile(join(root, 'old.ppt'), 'legacy');
  await assert.rejects(reader.readDocument('old.ppt'), { code: 'UNSUPPORTED_FORMAT', message: /\.pptx/ });
  await assert.rejects(reader.readDocument('notes.md'), { code: 'UNSUPPORTED_FORMAT', message: /read_text_file/ });
  await writeFile(join(root, 'fake.pdf'), 'just text, renamed');
  await assert.rejects(reader.readDocument('fake.pdf'), { code: 'TYPE_MISMATCH' });
  await writeFile(join(root, 'fake.xlsx'), '%PDF-1.4 not a workbook');
  await assert.rejects(reader.readDocument('fake.xlsx'), { code: 'TYPE_MISMATCH' });
  await writeFile(join(root, 'binary.csv'), Buffer.from([0xff, 0x00, 0xfe]));
  await assert.rejects(reader.readDocument('binary.csv'), { code: 'TYPE_MISMATCH' });
  // A zip header with garbage behind it is caught by the parser, not the signature check.
  await writeFile(join(root, 'broken.docx'), Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(64, 7)]));
  await assert.rejects(reader.readDocument('broken.docx'), { code: 'PARSE_FAILED' });
  assert.equal(detectFormat('a.PDF', Buffer.from('%PDF-1.7')).format.fileType, 'pdf', 'uppercase extensions are accepted');
});

test('document reads keep the shared-folder safety rules and size limit', { skip: NEEDS_SYMLINKS }, async t => {
  const { root, base, filesystem } = await documentRoot(t);
  await copyFile(join(FIXTURES, 'sample.pdf'), join(base, 'outside.pdf'));
  await symlink(join(base, 'outside.pdf'), join(root, 'link.pdf'));
  const reader = new DocumentReader(filesystem);
  await assert.rejects(reader.readDocument('link.pdf'), { code: 'FORBIDDEN_PATH' });
  await assert.rejects(reader.readDocument('../outside.pdf'), { code: 'FORBIDDEN_PATH' });
  // The raw ENOENT becomes NOT_FOUND at the MCP layer (asFileAccessError), as for text files.
  await assert.rejects(reader.readDocument('missing.pdf'), { code: 'ENOENT' });
  const small = new DocumentReader(await SharedFilesystem.create(root, { maxReadBytes: 1024 }));
  await assert.rejects(small.readDocument('sample.pdf'), { code: 'FILE_TOO_LARGE' });
});

test('caches parsed documents by version, re-reads a changed file, and stops slow parses', async t => {
  const { root, filesystem } = await documentRoot(t);
  const reader = new DocumentReader(filesystem);
  await reader.readDocument('sample.csv');
  assert.match((await reader.readDocument('sample.csv', { startLine: 2, endLine: 2 })).text, /name \| amount/);
  assert.equal(reader.parseCount, 1, 'paging through the same version does not parse again');
  await writeFile(join(root, 'sample.csv'), 'name,amount\nCarol,30\n');
  assert.equal((await reader.readDocument('sample.csv')).text, '=== Sheet: Sheet1 ===\n[row 1] name | amount\n[row 2] Carol | 30');
  assert.equal(reader.parseCount, 2);
  const impatient = new DocumentReader(filesystem, { timeoutMs: 1 });
  await assert.rejects(impatient.readDocument('sample.pdf'), { code: 'TOO_COMPLEX', message: /longer than/ });
});

test('MCP clients discover and call read_document; the backend client can too', async t => {
  const { client, root } = await connectedClient(t);
  await copyFile(join(FIXTURES, 'sample.pptx'), join(root, 'deck.pptx'));
  const tool = (await client.listTools()).tools.find(entry => entry.name === 'read_document');
  assert.ok(tool);
  assert.equal(tool.annotations?.readOnlyHint, true);
  const result = await client.callTool({ name: 'read_document', arguments: { path: 'deck.pptx', startLine: 1, endLine: 3 } });
  assert.equal(result.isError, undefined);
  assert.equal((result.structuredContent as { text: string }).text, '=== Slide 1 ===\nQuarterly report\nRevenue grew strongly.');
  const missing = await client.callTool({ name: 'read_document', arguments: { path: 'deck.ppt' } });
  assert.equal(missing.isError, true);

  const { server, root: otherRoot } = await runningServer(t);
  await copyFile(join(FIXTURES, 'sample.xlsx'), join(otherRoot, 'book.xlsx'));
  const rows = await callReachFsTool({ url: server.url, timeoutMs: 30_000 }, 'read_document', { path: 'book.xlsx', startLine: 2, endLine: 2 });
  assert.equal(rows.text, '[row 1] Region | Q3');
});
