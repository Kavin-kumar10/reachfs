import { parseArgs } from 'node:util';
import { callReachFsTool } from '../src/client.js';

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { append: { type: 'string' }, create: { type: 'string' } },
  });
  if (positionals.length > 1) throw new Error('Usage: npm run smoke -- [relative-file] [--append TEXT | --create CONTENT]');
  if (values.create !== undefined && values.append !== undefined) throw new Error('Use --create or --append, not both.');
  const connection = { url: process.env.REACHFS_URL ?? 'http://127.0.0.1:3333/mcp' };
  const path = positionals[0] ?? 'notes.md';
  console.log('Directory:', JSON.stringify(await callReachFsTool(connection, 'list_directory', { path: '.' }), null, 2));
  if (values.create !== undefined) {
    console.log('Create:', JSON.stringify(await callReachFsTool(connection, 'create_text_file', {
      path, content: values.create,
    }), null, 2));
  }
  const original = await callReachFsTool(connection, 'read_text_file', { path });
  console.log('Read:', JSON.stringify(original, null, 2));
  if (values.append !== undefined) {
    console.log('Edit:', JSON.stringify(await callReachFsTool(connection, 'edit_text_file', {
      path, expectedVersion: original.version, operation: { type: 'append', text: values.append },
    }), null, 2));
    console.log('Read back:', JSON.stringify(await callReachFsTool(connection, 'read_text_file', { path }), null, 2));
  }
  console.log('PASS: MCP calls completed directly, without an LLM.');
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : 'Smoke check failed.');
  process.exitCode = 1;
});
