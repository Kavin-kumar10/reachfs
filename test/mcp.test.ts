import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { callReachFsTool } from '../src/client.js';
import { startServer, MAX_REQUEST_BYTES } from '../src/server.js';
import { connectedClient, fixture, runningServer, NEEDS_SYMLINKS } from './helpers.js';

function toolData(result: unknown) {
  return CallToolResultSchema.parse(result).structuredContent!;
}

test('standard MCP client discovers tools and performs the chat read-then-edit sequence', async t => {
  const { client, root } = await connectedClient(t);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), ['create_text_file', 'edit_text_file', 'list_directory', 'read_document', 'read_text_file']);
  assert.equal(tools.find(tool => tool.name === 'edit_text_file')!.annotations!.readOnlyHint, false);
  const listing = await client.callTool({ name: 'list_directory', arguments: { path: '.' } });
  assert.equal(listing.isError, undefined);
  assert.ok(JSON.stringify(listing.structuredContent).includes('notes.md'));
  const before = await client.callTool({ name: 'read_text_file', arguments: { path: 'notes.md' } });
  const edited = await client.callTool({ name: 'edit_text_file', arguments: {
    path: 'notes.md', expectedVersion: toolData(before).version,
    operation: { type: 'append', text: 'Reviewed the deployment plan\n' },
  } });
  assert.equal(edited.isError, undefined);
  assert.equal(toolData(edited).written, true);
  assert.equal(await readFile(join(root, 'notes.md'), 'utf8'), '# Deployment plan\nKeep this line.\nReviewed the deployment plan\n');
  const after = await client.callTool({ name: 'read_text_file', arguments: { path: 'notes.md' } });
  assert.equal(toolData(after).version, toolData(edited).version);
});

test('MCP returns useful errors for missing files, traversal, symlinks and conflicts', { skip: NEEDS_SYMLINKS }, async t => {
  const { client, root, base } = await connectedClient(t);
  await symlink(join(base, 'outside.txt'), join(root, 'escape'));
  for (const [path, code] of [['missing.md', 'NOT_FOUND'], ['../outside.txt', 'FORBIDDEN_PATH'], ['escape', 'FORBIDDEN_PATH']]) {
    const result = await client.callTool({ name: 'read_text_file', arguments: { path } });
    assert.equal(result.isError, true);
    assert.equal(toolData(result).code, code);
    assert.ok(!JSON.stringify(result).includes(base));
  }
  const original = await client.callTool({ name: 'read_text_file', arguments: { path: 'notes.md' } });
  await writeFile(join(root, 'notes.md'), 'External update\n');
  const result = await client.callTool({ name: 'edit_text_file', arguments: {
    path: 'notes.md', expectedVersion: toolData(original).version, operation: { type: 'append', text: 'bad' },
  } });
  assert.equal(result.isError, true);
  assert.equal(toolData(result).code, 'CONFLICT');
  assert.equal(await readFile(join(root, 'notes.md'), 'utf8'), 'External update\n');
});

test('rejects invalid edit schema and never creates a missing file', async t => {
  const { client, root } = await connectedClient(t);
  const invalid = await client.callTool({ name: 'edit_text_file', arguments: {
    path: 'notes.md', operation: { type: 'append', text: 'no version' },
  } });
  assert.equal(invalid.isError, true);
  const missing = await client.callTool({ name: 'edit_text_file', arguments: {
    path: 'missing.md', expectedVersion: `sha256:${'0'.repeat(64)}`, operation: { type: 'append', text: 'bad' },
  } });
  assert.equal(missing.isError, true);
  assert.equal(toolData(missing).code, 'NOT_FOUND');
  await assert.rejects(readFile(join(root, 'missing.md')), { code: 'ENOENT' });
});

test('MCP and health endpoints work without authentication or custom headers', async t => {
  const { server } = await runningServer(t);
  const health = await fetch(new URL('/health', server.url));
  assert.equal(health.status, 200);
  assert.equal(health.headers.get('www-authenticate'), null);
  assert.equal((await health.json() as { status: string }).status, 'ok');
  const healthWithQuery = await fetch(new URL('/health?probe=1', server.url));
  assert.equal(healthWithQuery.status, 200);
  const client = new Client({ name: 'no-auth-test', version: '1.0.0' });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL(server.url)));
  assert.equal((await client.listTools()).tools.length, 5);
});

test('binds only on loopback, rejects browser origins and unexpected hosts', async t => {
  const { server } = await runningServer(t);
  assert.equal(new URL(server.url).hostname, '127.0.0.1');
  const origin = await fetch(server.url, { headers: { Origin: 'https://untrusted.example' } });
  assert.equal(origin.status, 403);
  assert.equal((await origin.json() as { code: string }).code, 'FORBIDDEN_ORIGIN');
  const status = await new Promise<number>(resolve => {
    const req = request(server.url, { headers: { Host: 'untrusted.example' } }, response => {
      response.resume();
      resolve(response.statusCode!);
    });
    req.end();
  });
  assert.equal(status, 403);
});

test('accepts the rewritten Host used by the ngrok traffic policy', async t => {
  const { server } = await runningServer(t);
  const response = await new Promise<{ status: number; body: string }>(resolve => {
    const req = request(new URL('/health', server.url), { headers: { Host: '127.0.0.1' } }, res => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode!, body }));
    });
    req.end();
  });
  assert.equal(response.status, 200);
  assert.equal(JSON.parse(response.body).status, 'ok');
});

test('reports malformed JSON, oversized requests, unsupported methods and content types', async t => {
  const { server } = await runningServer(t);
  const headers = { 'Content-Type': 'application/json' };
  const malformed = await fetch(server.url, { method: 'POST', headers, body: '{' });
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json() as { code: string }).code, 'INVALID_JSON');
  const oversized = await fetch(server.url, { method: 'POST', headers, body: ' '.repeat(MAX_REQUEST_BYTES + 1) });
  assert.equal(oversized.status, 413);
  await oversized.text();
  const wrongType = await fetch(server.url, { method: 'POST', body: '{}' });
  assert.equal(wrongType.status, 415);
  await wrongType.text();
  for (const method of ['GET', 'DELETE', 'OPTIONS']) {
    const response = await fetch(server.url, { method, headers });
    assert.equal(response.status, 405);
    await response.text();
  }
});

test('rejects oversized chunked requests, not only Content-Length', async t => {
  const { server } = await runningServer(t);
  const status = await new Promise<number>((resolve, reject) => {
    const req = request(server.url, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked' },
    }, response => { response.resume(); resolve(response.statusCode!); });
    req.on('error', reject);
    req.write(' '.repeat(MAX_REQUEST_BYTES));
    req.end('x');
  });
  assert.equal(status, 413);
});

test('reusable backend client browses, reads and edits with no LLM dependency', async t => {
  const { connection, root } = await runningServer(t);
  const listing = await callReachFsTool(connection, 'list_directory', { path: '.' });
  assert.ok(JSON.stringify(listing.entries).includes('notes.md'));
  const original = await callReachFsTool(connection, 'read_text_file', { path: 'notes.md' });
  const edited = await callReachFsTool(connection, 'edit_text_file', {
    path: 'notes.md', expectedVersion: original.version,
    operation: { type: 'replace', oldText: 'Keep this line.', newText: 'Reviewed the deployment plan' },
  });
  assert.equal(edited.written, true);
  assert.equal(await readFile(join(root, 'notes.md'), 'utf8'), '# Deployment plan\nReviewed the deployment plan\n');
});

test('backend client preserves useful filesystem errors', async t => {
  const { connection } = await runningServer(t);
  await assert.rejects(callReachFsTool(connection, 'read_text_file', { path: 'missing' }), { code: 'NOT_FOUND' });
  await assert.rejects(callReachFsTool(connection, 'read_text_file', { path: '../outside.txt' }), { code: 'FORBIDDEN_PATH' });
});

test('backend client sends no authentication or ngrok-specific headers', async t => {
  let authorization: string | undefined;
  let ngrokHeader: string | string[] | undefined;
  const endpoint = createServer((req, res) => {
    authorization = req.headers.authorization;
    ngrokHeader = req.headers['ngrok-skip-browser-warning'];
    res.writeHead(403).end('Connection rejected');
  });
  await new Promise<void>(resolve => endpoint.listen(0, '127.0.0.1', resolve));
  t.after(() => { endpoint.closeAllConnections(); endpoint.close(); });
  const address = endpoint.address() as { port: number };
  await assert.rejects(callReachFsTool({ url: `http://127.0.0.1:${address.port}/mcp` }, 'list_directory', {}), { code: 'CONNECTION_REJECTED' });
  assert.equal(authorization, undefined);
  assert.equal(ngrokHeader, undefined);
});

test('backend client handles a stopped laptop without initialization-time coupling', async t => {
  const { connection, server } = await runningServer(t);
  await server.close();
  await assert.rejects(callReachFsTool({ ...connection, timeoutMs: 500 }, 'list_directory', {}), { code: 'REACHFS_UNAVAILABLE' });
});

test('backend client bounds the complete request and does not retry a timed-out write', async t => {
  const { server } = await runningServer(t);
  let writes = 0;
  const stalled = createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks).toString('utf8');
      if (JSON.parse(body).method === 'tools/call') { writes++; return; }
      // Complete real MCP initialization, then stall the actual edit request.
      const upstream = await fetch(server.url, {
        method: 'POST', body,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      });
      res.writeHead(upstream.status, { 'Content-Type': upstream.headers.get('content-type') ?? 'application/json' });
      res.end(await upstream.text());
    })().catch(() => res.end());
  });
  await new Promise<void>(resolve => stalled.listen(0, '127.0.0.1', resolve));
  t.after(() => { stalled.closeAllConnections(); stalled.close(); });
  const address = stalled.address() as { port: number };
  const started = Date.now();
  await assert.rejects(callReachFsTool({ url: `http://127.0.0.1:${address.port}/mcp`, timeoutMs: 250 }, 'edit_text_file', {
    path: 'notes.md', expectedVersion: `sha256:${'0'.repeat(64)}`, operation: { type: 'append', text: 'once' },
  }), { code: 'REACHFS_TIMEOUT' });
  assert.ok(Date.now() - started < 2000);
  assert.equal(writes, 1);
});

test('backend client identifies an offline ngrok upstream as a laptop outage', async t => {
  const gateway = createServer((_req, res) => { res.writeHead(502).end('Tunnel upstream unavailable'); });
  await new Promise<void>(resolve => gateway.listen(0, '127.0.0.1', resolve));
  t.after(() => { gateway.closeAllConnections(); gateway.close(); });
  const address = gateway.address() as { port: number };
  await assert.rejects(callReachFsTool({ url: `http://127.0.0.1:${address.port}/mcp` }, 'list_directory', {}), { code: 'REACHFS_UNAVAILABLE' });
});

test('startup refuses missing and relative roots without requiring a token', async t => {
  const { root } = await fixture(t);
  await assert.rejects(startServer({ root: 'relative', port: 0 }), /absolute/);
  await assert.rejects(startServer({ root: join(root, 'missing'), port: 0 }), { code: 'ENOENT' });
});

test('MCP creates a file with supplied content and refuses to overwrite it', async t => {
  const { client, root } = await connectedClient(t);
  const created = await client.callTool({ name: 'create_text_file', arguments: { path: 'new.md', content: '# Created through MCP\n' } });
  assert.equal(created.isError, undefined);
  assert.equal(toolData(created).written, true);
  assert.equal(await readFile(join(root, 'new.md'), 'utf8'), '# Created through MCP\n');
  const read = await client.callTool({ name: 'read_text_file', arguments: { path: 'new.md' } });
  assert.equal(toolData(read).version, toolData(created).version);
  const duplicate = await client.callTool({ name: 'create_text_file', arguments: { path: 'new.md', content: 'Do not overwrite' } });
  assert.equal(duplicate.isError, true);
  assert.equal(toolData(duplicate).code, 'ALREADY_EXISTS');
  const traversal = await client.callTool({ name: 'create_text_file', arguments: { path: '../new.md', content: 'bad' } });
  assert.equal(toolData(traversal).code, 'FORBIDDEN_PATH');
  assert.equal(await readFile(join(root, 'new.md'), 'utf8'), '# Created through MCP\n');
});

test('backend client creates a file without credentials', async t => {
  const { connection, root } = await runningServer(t);
  const result = await callReachFsTool(connection, 'create_text_file', { path: 'from-client.txt', content: 'Hello laptop!\n' });
  assert.equal(result.written, true);
  assert.equal(await readFile(join(root, 'from-client.txt'), 'utf8'), 'Hello laptop!\n');
});
