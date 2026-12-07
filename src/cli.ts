#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { DEFAULT_MAX_WRITE_BYTES } from './filesystem.js';
import { startServer } from './server.js';

/** --max-file-mb or REACHFS_MAX_FILE_MB: the largest file that can be read. Writes stay at most 50 MiB. */
function fileLimits(value: string | undefined): { maxReadBytes?: number; maxWriteBytes?: number } {
  if (value === undefined || value === '') return {};
  const mb = Number(value);
  if (!Number.isFinite(mb) || mb <= 0) throw new Error('--max-file-mb must be a positive number of megabytes.');
  const maxReadBytes = Math.floor(mb * 1024 * 1024);
  return { maxReadBytes, maxWriteBytes: Math.min(maxReadBytes, DEFAULT_MAX_WRITE_BYTES) };
}

async function main() {
  const { values } = parseArgs({
    options: {
      root: { type: 'string' },
      port: { type: 'string' },
      'max-file-mb': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(`ReachFS server (Streamable HTTP)

Usage: npm start -- --root /absolute/shared/folder [--port 3333] [--max-file-mb 200]

Environment:
  REACHFS_ROOT          Shared folder, unless --root is given
  REACHFS_PORT          Loopback port (default 3333)
  REACHFS_MAX_FILE_MB   Largest readable file in MB (default 200)

The server binds only to 127.0.0.1. Forward /mcp using ngrok.
See README.md for macOS/Linux/Windows setup and backend integration.`);
    return;
  }
  const root = values.root ?? process.env.REACHFS_ROOT;
  if (!root) throw new Error('Set REACHFS_ROOT or pass --root /absolute/shared/folder.');
  const server = await startServer({
    root, port: Number(values.port ?? process.env.REACHFS_PORT ?? 3333),
    ...fileLimits(values['max-file-mb'] ?? process.env.REACHFS_MAX_FILE_MB),
  });
  console.log(`ReachFS ready at ${server.url}`);
  console.warn('No authentication: anyone with the tunnel URL can read and edit files in the shared folder.');
  console.log('One shared folder. Keep this process and ngrok running for remote access.');
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      const force = setTimeout(() => process.exit(1), 5000).unref();
      void server.close().then(() => { clearTimeout(force); process.exit(0); });
    });
  }
}

main().catch(error => {
  const code = (error as NodeJS.ErrnoException).code;
  const message = code === 'EADDRINUSE' ? 'Port is already in use. Choose another --port.'
    : code === 'ENOENT' ? 'The configured shared folder does not exist.'
    : code === 'EACCES' || code === 'EPERM' ? 'The operating system denied access to the shared folder. Check its permissions (on macOS, also the Files and Folders privacy setting for your terminal).'
    : error instanceof Error ? error.message : 'Unable to start ReachFS.';
  console.error(`Cannot start ReachFS: ${message}`);
  process.exitCode = 1;
});
