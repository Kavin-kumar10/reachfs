import assert from 'node:assert/strict';
import { constants } from 'node:fs';
import { chmod, link, lstat, mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { DEFAULT_MAX_READ_BYTES, DEFAULT_MAX_WRITE_BYTES, SharedFilesystem, normalizePath } from '../src/filesystem.js';

// Small limits keep the size tests fast; the defaults are checked separately.
const LIMIT = 4096;
import { fixture, NEEDS_SYMLINKS, NEEDS_UNIX_PERMISSIONS } from './helpers.js';

test('lists folders and paginates without reading file contents', async t => {
  const { root } = await fixture(t);
  await mkdir(join(root, 'nested'));
  await writeFile(join(root, 'nested', 'child.txt'), 'child');
  const fs = await SharedFilesystem.create(root);
  const first = await fs.listDirectory('.', 0, 1);
  assert.equal(first.entries.length, 1);
  assert.equal(first.nextOffset, 1);
  const second = await fs.listDirectory('.', first.nextOffset!, 1);
  assert.equal(second.nextOffset, null);
  assert.notEqual(first.entries[0]!.name, second.entries[0]!.name);
  assert.equal((await fs.listDirectory('nested')).entries[0]!.path, 'nested/child.txt');
  await assert.rejects(fs.listDirectory('.', 0, 501), { code: 'INVALID_ARGUMENT' });
});

test('reads and appends actual file content, preserving existing lines and mode', { skip: NEEDS_UNIX_PERMISSIONS }, async t => {
  const { root } = await fixture(t);
  const fs = await SharedFilesystem.create(root);
  await chmod(join(root, 'notes.md'), 0o640);
  const before = await fs.readTextFile('notes.md');
  const text = 'Reviewed the deployment plan\n';
  const result = await fs.editTextFile('notes.md', before.version, { type: 'append', text });
  assert.equal(result.written, true);
  assert.notEqual(result.version, before.version);
  assert.equal(await readFile(join(root, 'notes.md'), 'utf8'), before.text + text);
  assert.equal((await lstat(join(root, 'notes.md'))).mode & 0o777, 0o640);
  assert.equal((await fs.readTextFile('notes.md')).version, result.version);
  assert.deepEqual(await readdir(root), ['notes.md']);
});

test('exact replacement preserves CRLF, Unicode and UTF-8 BOM', async t => {
  const { root } = await fixture(t);
  const fs = await SharedFilesystem.create(root);
  const original = '\uFEFF# Café ☕\r\nstatus: pending\r\nuntouched\r\n';
  await writeFile(join(root, 'notes.md'), original);
  const before = await fs.readTextFile('notes.md');
  assert.equal(before.text, original);
  await fs.editTextFile('notes.md', before.version, { type: 'replace', oldText: 'status: pending', newText: 'status: reviewed' });
  assert.equal(await readFile(join(root, 'notes.md'), 'utf8'), original.replace('status: pending', 'status: reviewed'));
});

test('rejects stale versions, does not overwrite external edits', async t => {
  const { root } = await fixture(t);
  const fs = await SharedFilesystem.create(root);
  const before = await fs.readTextFile('notes.md');
  await writeFile(join(root, 'notes.md'), 'An external editor changed this.\n');
  await assert.rejects(fs.editTextFile('notes.md', before.version, { type: 'append', text: 'do not write' }), { code: 'CONFLICT' });
  assert.equal(await readFile(join(root, 'notes.md'), 'utf8'), 'An external editor changed this.\n');
});

test('serializes simultaneous edits to equivalent paths: exactly one succeeds', async t => {
  const { root } = await fixture(t);
  const fs = await SharedFilesystem.create(root);
  const before = await fs.readTextFile('notes.md');
  const results = await Promise.allSettled([
    fs.editTextFile('notes.md', before.version, { type: 'append', text: 'first\n' }),
    fs.editTextFile('./notes.md', before.version, { type: 'append', text: 'second\n' }),
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  const rejected = results.find(result => result.status === 'rejected') as PromiseRejectedResult;
  assert.equal(rejected.reason.code, 'CONFLICT');
  assert.equal(await readFile(join(root, 'notes.md'), 'utf8'), before.text + 'first\n');
});

test('serializes simultaneous edits to differently-cased paths on case-insensitive volumes', async t => {
  const { root } = await fixture(t);
  const caseInsensitive = await lstat(join(root, 'NOTES.md')).then(() => true, () => false);
  if (!caseInsensitive) { t.skip('volume is case-sensitive'); return; }
  const fs = await SharedFilesystem.create(root);
  const before = await fs.readTextFile('notes.md');
  const results = await Promise.allSettled([
    fs.editTextFile('notes.md', before.version, { type: 'append', text: 'first\n' }),
    fs.editTextFile('NOTES.md', before.version, { type: 'append', text: 'second\n' }),
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  const rejected = results.find(result => result.status === 'rejected') as PromiseRejectedResult;
  assert.equal(rejected.reason.code, 'CONFLICT');
  assert.equal(await readFile(join(root, 'notes.md'), 'utf8'), before.text + 'first\n');
});

test('rejects missing or ambiguous replacements without modifying the file', async t => {
  const { root } = await fixture(t);
  const fs = await SharedFilesystem.create(root);
  await writeFile(join(root, 'notes.md'), 'same same');
  const before = await fs.readTextFile('notes.md');
  for (const oldText of ['', 'missing', 'same', 'a']) {
    await assert.rejects(fs.editTextFile('notes.md', before.version, { type: 'replace', oldText, newText: 'bad' }), { code: 'EDIT_MISMATCH' });
  }
  assert.equal(await readFile(join(root, 'notes.md'), 'utf8'), 'same same');
});

test('rejects traversal, absolute paths and cross-platform path tricks', async t => {
  const { root } = await fixture(t);
  const fs = await SharedFilesystem.create(root);
  for (const path of ['../outside.txt', 'nested/../../outside.txt', '/etc/passwd', 'C:\\outside.txt', 'C:outside', '..\\outside.txt', '~/.ssh/id_rsa', 'bad\0path']) {
    await assert.rejects(fs.readTextFile(path), { code: 'FORBIDDEN_PATH' });
    await assert.rejects(fs.listDirectory(path), { code: 'FORBIDDEN_PATH' });
    await assert.rejects(fs.editTextFile(path, 'unused', { type: 'append', text: 'bad' }), { code: 'FORBIDDEN_PATH' });
  }
  assert.equal(normalizePath('./nested//file.txt'), 'nested/file.txt');
});

test('rejects file and directory symlinks, even when the target is inside the root', { skip: NEEDS_SYMLINKS }, async t => {
  const { root, base } = await fixture(t);
  const fs = await SharedFilesystem.create(root);
  await symlink(join(base, 'outside.txt'), join(root, 'escape.txt'));
  await symlink(base, join(root, 'escape-dir'));
  await symlink('notes.md', join(root, 'inside-link'));
  const before = await fs.readTextFile('notes.md');
  for (const path of ['escape.txt', 'escape-dir/outside.txt', 'inside-link']) {
    await assert.rejects(fs.readTextFile(path), { code: 'FORBIDDEN_PATH' });
    await assert.rejects(fs.editTextFile(path, before.version, { type: 'append', text: 'bad' }), { code: 'FORBIDDEN_PATH' });
  }
  await assert.rejects(fs.listDirectory('escape-dir'), { code: 'FORBIDDEN_PATH' });
  assert.equal((await fs.listDirectory('.')).entries.find(entry => entry.name === 'escape.txt')!.type, 'symlink');
  assert.equal(await readFile(join(base, 'outside.txt'), 'utf8'), 'Never expose or modify this.\n');
});

test('rejects hard-linked files', async t => {
  const { root, base } = await fixture(t);
  await link(join(base, 'outside.txt'), join(root, 'hard-link.txt'));
  const fs = await SharedFilesystem.create(root);
  await assert.rejects(fs.readTextFile('hard-link.txt'), { code: 'FORBIDDEN_PATH' });
});

test('limits reads and edits by bytes, rejects binary files and directories', async t => {
  const { root } = await fixture(t);
  const fs = await SharedFilesystem.create(root, { maxReadBytes: LIMIT, maxWriteBytes: LIMIT });
  await writeFile(join(root, 'large.txt'), Buffer.alloc(LIMIT + 1, 'a'));
  await assert.rejects(fs.readTextFile('large.txt'), { code: 'FILE_TOO_LARGE' });
  for (const bytes of [Buffer.from([0xff, 0xfe]), Buffer.from('text\0binary')]) {
    await writeFile(join(root, 'binary'), bytes);
    await assert.rejects(fs.readTextFile('binary'), { code: 'NOT_TEXT' });
  }
  await assert.rejects(fs.readTextFile('.'), { code: 'NOT_FILE' });
  const original = await fs.readTextFile('notes.md');
  await assert.rejects(fs.editTextFile('notes.md', original.version, { type: 'append', text: 'é'.repeat(LIMIT) }), { code: 'FILE_TOO_LARGE' });
  await assert.rejects(fs.editTextFile('notes.md', original.version, { type: 'append', text: '\0' }), { code: 'NOT_TEXT' });
  assert.equal(await readFile(join(root, 'notes.md'), 'utf8'), original.text);
});

test('refuses a replaced root instead of silently sharing a different folder', async t => {
  const { root, base } = await fixture(t);
  const fs = await SharedFilesystem.create(root);
  const { rename } = await import('node:fs/promises');
  await rename(root, join(base, 'old-root'));
  await mkdir(root);
  await assert.rejects(fs.listDirectory('.'), { code: 'FORBIDDEN_PATH' });
});

test('a failed write reports failure and leaves existing content intact', { skip: NEEDS_UNIX_PERMISSIONS }, async t => {
  const { root } = await fixture(t);
  if (process.getuid?.() === 0) { t.skip('root bypasses directory permissions'); return; }
  const fs = await SharedFilesystem.create(root);
  const original = await fs.readTextFile('notes.md');
  await chmod(root, 0o500);
  try {
    await assert.rejects(fs.editTextFile('notes.md', original.version, { type: 'append', text: 'not written' }), { code: 'EACCES' });
    assert.equal(await readFile(join(root, 'notes.md'), 'utf8'), original.text);
  } finally {
    await chmod(root, constants.S_IRWXU);
  }
});

test('creates a new text file in an existing subfolder and returns its version', async t => {
  const { root } = await fixture(t);
  await mkdir(join(root, 'nested'));
  const fs = await SharedFilesystem.create(root);
  const content = '\uFEFF# Café ☕\r\nCreated content\r\n';
  const result = await fs.createTextFile('nested/new.md', content);
  assert.equal(result.written, true);
  assert.equal(result.bytes, Buffer.byteLength(content));
  assert.equal((await fs.readTextFile('nested/new.md')).version, result.version);
  assert.equal(await readFile(join(root, 'nested/new.md'), 'utf8'), content);
  assert.deepEqual(await readdir(join(root, 'nested')), ['new.md']);
  const empty = await fs.createTextFile('empty.txt', '');
  assert.equal(empty.bytes, 0);
  assert.equal(await readFile(join(root, 'empty.txt'), 'utf8'), '');
});

test('creation refuses existing files, folders and symlinks without overwriting', { skip: NEEDS_SYMLINKS }, async t => {
  const { root, base } = await fixture(t);
  const fs = await SharedFilesystem.create(root);
  const original = await fs.readTextFile('notes.md');
  await mkdir(join(root, 'existing-dir'));
  await symlink(join(base, 'outside.txt'), join(root, 'escape'));
  await symlink(join(base, 'missing.txt'), join(root, 'dangling'));
  for (const path of ['notes.md', 'existing-dir']) {
    await assert.rejects(fs.createTextFile(path, 'bad'), { code: 'ALREADY_EXISTS' });
  }
  for (const path of ['escape', 'dangling']) {
    await assert.rejects(fs.createTextFile(path, 'bad'), { code: 'FORBIDDEN_PATH' });
  }
  assert.equal(await readFile(join(root, 'notes.md'), 'utf8'), original.text);
  assert.equal(await readFile(join(base, 'outside.txt'), 'utf8'), 'Never expose or modify this.\n');
  await assert.rejects(lstat(join(base, 'missing.txt')), { code: 'ENOENT' });
});

test('creation rejects traversal and symlink parents; does not create parent folders', { skip: NEEDS_SYMLINKS }, async t => {
  const { root, base } = await fixture(t);
  const fs = await SharedFilesystem.create(root);
  await symlink(base, join(root, 'escape-dir'));
  for (const path of ['../new.txt', '/outside.txt', 'escape-dir/new.txt']) {
    await assert.rejects(fs.createTextFile(path, 'bad'), { code: 'FORBIDDEN_PATH' });
  }
  await assert.rejects(fs.createTextFile('missing-parent/new.txt', 'bad'), { code: 'ENOENT' });
  await assert.rejects(fs.createTextFile('.', 'bad'), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(lstat(join(base, 'new.txt')), { code: 'ENOENT' });
});

test('creation enforces byte and text limits without leaving files behind', async t => {
  const { root } = await fixture(t);
  const fs = await SharedFilesystem.create(root, { maxReadBytes: LIMIT, maxWriteBytes: LIMIT });
  for (const [content, code] of [['é'.repeat(LIMIT), 'FILE_TOO_LARGE'], ['bad\0text', 'NOT_TEXT'], ['\uD800', 'NOT_TEXT']]) {
    await assert.rejects(fs.createTextFile('invalid.txt', content!), { code });
  }
  assert.deepEqual(await readdir(root), ['notes.md']);
});

test('simultaneous creation never overwrites the winning file', async t => {
  const { root } = await fixture(t);
  const fs = await SharedFilesystem.create(root);
  const results = await Promise.allSettled([
    fs.createTextFile('new.txt', 'first'), fs.createTextFile('./new.txt', 'second'),
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  const rejected = results.find(result => result.status === 'rejected') as PromiseRejectedResult;
  assert.equal(rejected.reason.code, 'ALREADY_EXISTS');
  assert.ok(['first', 'second'].includes(await readFile(join(root, 'new.txt'), 'utf8')));
  assert.deepEqual((await readdir(root)).sort(), ['new.txt', 'notes.md']);
});

test('default limits allow large files: 200 MiB to read, 50 MiB to write', async t => {
  const { root } = await fixture(t);
  const fs = await SharedFilesystem.create(root);
  assert.equal(DEFAULT_MAX_READ_BYTES, 200 * 1024 * 1024);
  assert.equal(DEFAULT_MAX_WRITE_BYTES, 50 * 1024 * 1024);
  assert.deepEqual(fs.limits, { maxReadBytes: DEFAULT_MAX_READ_BYTES, maxWriteBytes: DEFAULT_MAX_WRITE_BYTES });
  // A 5 MiB text file, far past the old 1 MiB limit, reads in pages.
  const line = 'x'.repeat(99);
  await writeFile(join(root, 'big.log'), `${line}\n`.repeat(50_000) + 'last line\n');
  const first = await fs.readTextFile('big.log');
  assert.equal(first.truncated, true);
  assert.equal(first.totalLines, 50_001);
  assert.ok(first.text.length <= 100_000);
  const last = await fs.readTextFile('big.log', { startLine: 50_001 });
  assert.equal(last.text, 'last line');
  assert.equal(last.nextStartLine, null);
  assert.equal(last.version, first.version);
});

test('reads text files line by line with paging', async t => {
  const { root } = await fixture(t);
  await writeFile(join(root, 'lines.txt'), 'one\r\ntwo\nthree\nfour\nfive\n');
  const fs = await SharedFilesystem.create(root);
  const whole = await fs.readTextFile('lines.txt');
  assert.equal(whole.text, 'one\r\ntwo\nthree\nfour\nfive\n', 'a whole-file read returns the exact text');
  assert.equal(whole.totalLines, 5);
  assert.equal(whole.nextStartLine, null);
  const middle = await fs.readTextFile('lines.txt', { startLine: 2, endLine: 3 });
  assert.deepEqual([middle.text, middle.startLine, middle.endLine, middle.nextStartLine], ['two\nthree', 2, 3, 4]);
  assert.equal(middle.version, whole.version, 'the version always covers the whole file');
  const tail = await fs.readTextFile('lines.txt', { startLine: 4 });
  assert.deepEqual([tail.text, tail.endLine, tail.nextStartLine], ['four\nfive', 5, null]);
  const paged = await fs.readTextFile('lines.txt', { startLine: 1, maxChars: 8 });
  assert.deepEqual([paged.text, paged.truncated, paged.nextStartLine], ['one\ntwo', true, 3]);
  const cut = await fs.readTextFile('lines.txt', { startLine: 3, maxChars: 2 });
  assert.deepEqual([cut.text, cut.lineCut, cut.nextStartLine], ['th', true, 4]);
  await assert.rejects(fs.readTextFile('lines.txt', { startLine: 9 }), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(fs.readTextFile('lines.txt', { startLine: 3, endLine: 2 }), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(fs.readTextFile('lines.txt', { startLine: 0 }), { code: 'INVALID_ARGUMENT' });
  const empty = await fs.readTextFile('lines.txt', { startLine: 1, endLine: 1 });
  assert.equal(empty.text, 'one');
  await writeFile(join(root, 'empty.txt'), '');
  assert.equal((await fs.readTextFile('empty.txt', { startLine: 1 })).totalLines, 0);
});
