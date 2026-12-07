import assert from 'node:assert/strict';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { normalizePath } from '../src/filesystem.js';
import { publishNewFile, replaceFile, windowsPathProblem } from '../src/platform.js';
import { fixture } from './helpers.js';

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code });
}

test('Windows path rules refuse streams, reserved names and trailing dots or spaces', () => {
  for (const path of ['notes.md:hidden', 'a/b:c.txt', 'CON', 'nul.txt', 'docs/Com1.log', 'LPT9', 'notes.md.', 'folder /x', 'what?.txt', 'a<b', 'tab\there']) {
    assert.throws(() => normalizePath(path, true), { code: 'FORBIDDEN_PATH' }, path);
  }
  for (const path of ['notes.md', 'console.log', 'contract.docx', 'nullable.ts', 'com10.txt', 'reports/Q3 budget.xlsx', 'a.b.c', '.env']) {
    assert.equal(normalizePath(path, true), path, path);
  }
  // macOS and Linux allow these names, so they are only refused when serving on Windows.
  assert.equal(normalizePath('notes.md.', false), 'notes.md.');
  assert.equal(normalizePath('time 10:30.txt', false), 'time 10:30.txt');
  assert.match(windowsPathProblem(['ok', 'aux.txt'])!, /reserves/);
  assert.equal(windowsPathProblem(['ok', 'fine.txt']), null);
});

test('replaceFile retries while another program holds the file, then reports FILE_BUSY', async () => {
  let calls = 0;
  await replaceFile('from', 'to', {
    retryWhenBusy: true, delaysMs: [1, 1, 1],
    rename: async () => { if (++calls < 3) throw errno('EBUSY'); },
  });
  assert.equal(calls, 3, 'succeeds once the lock is released');

  calls = 0;
  await assert.rejects(replaceFile('from', 'to', {
    retryWhenBusy: true, delaysMs: [1, 1],
    rename: async () => { calls++; throw errno('EPERM'); },
  }), { code: 'FILE_BUSY' });
  assert.equal(calls, 3, 'one attempt plus one per delay');

  calls = 0;
  await assert.rejects(replaceFile('from', 'to', {
    retryWhenBusy: true, delaysMs: [1, 1],
    rename: async () => { calls++; throw errno('ENOSPC'); },
  }), { code: 'ENOSPC' });
  assert.equal(calls, 1, 'other errors are not retried');

  await assert.rejects(replaceFile('from', 'to', {
    retryWhenBusy: false, rename: async () => { throw errno('EPERM'); },
  }), { code: 'EPERM' }, 'off Windows a busy-looking error is reported as it is');
});

test('publishNewFile falls back to an exclusive create on drives without hard links', async t => {
  const { root } = await fixture(t);
  const temp = join(root, 'staged.tmp');
  await writeFile(temp, 'complete content');
  for (const code of ['ENOTSUP', 'EPERM', 'EISDIR']) {
    const target = join(root, `fallback-${code}.txt`);
    const method = await publishNewFile(temp, target, Buffer.from('complete content'), { link: async () => { throw errno(code); } });
    assert.equal(method, 'exclusive-write', code);
    assert.equal(await readFile(target, 'utf8'), 'complete content', code);
  }
  // The fallback never overwrites either.
  await assert.rejects(publishNewFile(temp, join(root, 'notes.md'), Buffer.from('x'), { link: async () => { throw errno('ENOTSUP'); } }),
    { code: 'ALREADY_EXISTS' });
  assert.equal(await readFile(join(root, 'notes.md'), 'utf8'), '# Deployment plan\nKeep this line.\n');
  await assert.rejects(publishNewFile(temp, join(root, 'x.txt'), Buffer.from('x'), { link: async () => { throw errno('EEXIST'); } }),
    { code: 'ALREADY_EXISTS' });
  // Unrelated link errors are not hidden by the fallback.
  await assert.rejects(publishNewFile(temp, join(root, 'y.txt'), Buffer.from('x'), { link: async () => { throw errno('ENOSPC'); } }),
    { code: 'ENOSPC' });
  assert.equal(await publishNewFile(temp, join(root, 'linked.txt'), Buffer.from('complete content')), 'link', 'hard links are used where supported');
  assert.ok(!(await readdir(root)).includes('y.txt'));
});
