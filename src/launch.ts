#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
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

/**
 * The block printed once ngrok is up: the public MCP URL, set apart from the ngrok log lines
 * so it is easy to find and copy. Coloured only in a terminal, and never when NO_COLOR is set.
 */
function publicUrlBanner(origin: string, color = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR): string {
  const paint = (codes: string, text: string) => color ? `\x1b[${codes}m${text}\x1b[0m` : text;
  const rule = paint('33', '='.repeat(72));
  return [
    '',
    rule,
    paint('1', '  ReachFS is live. Add this URL to your AI client as a remote MCP server:'),
    '',
    `  ${paint('1;32', `Public MCP: ${origin}/mcp`)}`,
    '',
    `  Health check: ${origin}/health`,
    paint('33', '  Keep this URL private: anyone who has it can read and edit your files.'),
    '  Keep this terminal open. Press Ctrl+C to stop both.',
    rule,
    '',
  ].join('\n');
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { port: { type: 'string' }, 'max-file-mb': { type: 'string' }, help: { type: 'boolean', short: 'h' } },
  });
  if (values.help) {
    console.log(`reachfs — share one laptop folder over MCP + ngrok

Usage: reachfs [shared-folder] [--port 3333] [--max-file-mb 200]
       npm run share -- /path/to/shared-folder

Starts the filesystem MCP server and ngrok in this terminal.
Prints the public /mcp endpoint and streams ngrok logs.
Press Ctrl+C to stop both. No MCP authentication is required.

The positional path overrides REACHFS_ROOT.
REACHFS_PORT sets the default port (3333).
REACHFS_MAX_FILE_MB or --max-file-mb sets the largest readable file (200).
Install ngrok and configure its account once before sharing:
  brew install ngrok/ngrok/ngrok
  ngrok config add-authtoken YOUR_NGROK_AUTHTOKEN

npm run share loads the project's .env. The installed binary uses
its arguments/exported environment, not a shared folder's .env.`);
    return;
  }
  if (positionals.length > 1) throw new Error('Provide one shared-folder path. Use reachfs --help for usage.');
  const requestedRoot = positionals[0] ?? process.env.REACHFS_ROOT;
  if (!requestedRoot) throw new Error('Provide a shared-folder path: reachfs /path/to/shared-folder');
  const root = resolve(requestedRoot);
  const port = Number(values.port ?? process.env.REACHFS_PORT ?? 3333);
  const server = await startServer({ root, port, ...fileLimits(values['max-file-mb'] ?? process.env.REACHFS_MAX_FILE_MB) });
  console.log(`[mcp] Shared folder: ${root}`);
  console.log(`[mcp] Local MCP: ${server.url}`);
  console.warn('[mcp] No authentication: anyone with the tunnel URL can read, create, and edit files in this folder.');

  // Resolve from the installed package, not the caller's working directory.
  const policy = fileURLToPath(new URL('../../ngrok.yml', import.meta.url));
  const tunnel = spawn('ngrok', [
    'http', new URL(server.url).origin,
    '--traffic-policy-file', policy, '--inspect=false',
    '--log=stdout', '--log-format=json',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  const tunnelClosed = new Promise<void>(resolve => tunnel.once('close', () => resolve()));
  let stopping = false;

  async function stop(exitCode: number) {
    if (stopping) return;
    stopping = true;
    console.log('[mcp] Stopping local server and ngrok…');
    const killTunnel = setTimeout(() => tunnel.kill('SIGKILL'), 3000).unref();
    const forceExit = setTimeout(() => {
      tunnel.kill('SIGKILL');
      process.exit(exitCode || 1);
    }, 5000).unref();
    if (tunnel.exitCode === null && tunnel.signalCode === null) tunnel.kill('SIGTERM');
    try {
      const results = await Promise.allSettled([server.close(), tunnelClosed]);
      if (results.some(result => result.status === 'rejected')) throw new Error('Shutdown failed');
      process.exitCode = exitCode;
    } catch {
      console.error('[mcp] Shutdown could not finish cleanly.');
      process.exitCode = 1;
    } finally {
      clearTimeout(killTunnel);
      clearTimeout(forceExit);
    }
  }

  tunnel.once('error', error => {
    const message = (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? 'ngrok was not found on PATH. Install it with: brew install ngrok/ngrok/ngrok'
      : `Could not start ngrok: ${error.message}`;
    console.error(`[ngrok] ${message}`);
    void stop(1);
  });
  tunnel.once('close', (code, signal) => {
    if (stopping) return;
    console.error(`[ngrok] Tunnel stopped (${signal ?? `exit ${code}`}). Check the ngrok logs above.`);
    void stop(code || 1);
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => { void stop(0); });
  }

  for (const stream of [tunnel.stdout, tunnel.stderr]) {
    createInterface({ input: stream }).on('line', line => {
      let log: { lvl?: string; msg?: string; err?: string; url?: string };
      try {
        log = JSON.parse(line);
      } catch {
        console.log(`[ngrok] ${line}`);
        return;
      }
      if (!log || typeof log.msg !== 'string') {
        console.log(`[ngrok] ${line}`);
        return;
      }
      console.log(`[ngrok] ${log.lvl ?? 'info'}: ${log.msg}${log.err ? ` — ${log.err}` : ''}`);
      if (log.msg === 'started tunnel' && typeof log.url === 'string') {
        try {
          const url = new URL(log.url);
          if (url.protocol === 'https:') console.log(publicUrlBanner(url.origin));
        } catch { /* Other ngrok logs are still shown even without a URL. */ }
      }
    });
  }
}

main().catch(error => {
  const code = (error as NodeJS.ErrnoException).code;
  const message = code === 'EADDRINUSE' ? 'Port is already in use. Stop the old server or choose --port 3334.'
    : code === 'ENOENT' ? 'The shared folder does not exist.'
    : code === 'EACCES' || code === 'EPERM' ? 'The operating system denied access to the shared folder. Check its permissions (on macOS, also the Files and Folders privacy setting for your terminal).'
    : error instanceof Error ? error.message : 'Unable to start sharing.';
  console.error(`[mcp] Cannot start: ${message}`);
  process.exitCode = 1;
});
