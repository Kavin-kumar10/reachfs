import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startServer } from '../src/server.js';

export async function fixture(t: TestContext) {
  const base = await mkdtemp(join(tmpdir(), 'laptop-mcp-test-'));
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
