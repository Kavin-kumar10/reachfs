import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startServer } from '../src/server.js';

export async function fixture(t: TestContext) {
  const base = await mkdtemp(join(tmpdir(), 'reachfs-test-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'shared');
  await mkdir(root);
  await writeFile(join(root, 'notes.md'), '# Deployment plan\nKeep this line.\n');
  await writeFile(join(base, 'outside.txt'), 'Never expose or modify this.\n');
  return { base, root };
}

export async function runningServer(t: TestContext) {
  const files = await fixture(t);
  const server = await startServer({ root: files.root, port: 0 });
  t.after(() => server.close());
  return { ...files, server, connection: { url: server.url } };
}

export async function connectedClient(t: TestContext) {
  const running = await runningServer(t);
  const client = new Client({ name: 'integration-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(running.server.url)));
  t.after(() => client.close());
  return { ...running, client };
}

export const IS_WINDOWS = process.platform === 'win32';

/** Windows needs admin rights or Developer Mode to create symlinks; tests that need them skip otherwise. */
export const CAN_SYMLINK = await (async () => {
  const base = await mkdtemp(join(tmpdir(), 'reachfs-probe-'));
  try {
    await writeFile(join(base, 'target'), '');
    await symlink(join(base, 'target'), join(base, 'link'));
    return true;
  } catch {
    return false;
  } finally {
    await rm(base, { recursive: true, force: true });
  }
})();

export const NEEDS_SYMLINKS = CAN_SYMLINK ? false : 'creating symlinks needs admin rights or Developer Mode here';
export const NEEDS_UNIX_PERMISSIONS = IS_WINDOWS ? 'Windows has no Unix permission bits' : false;
