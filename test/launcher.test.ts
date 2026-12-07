import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import nodeTest, { type TestContext } from 'node:test';
import { callReachFsTool } from '../src/client.js';
import { fixture, IS_WINDOWS } from './helpers.js';

// The fake ngrok these tests put on PATH is a Unix shebang script, which Windows cannot run.
const test = (name: string, fn: (t: TestContext) => Promise<void>) =>
  nodeTest(name, { skip: IS_WINDOWS ? 'launcher tests use a Unix fake ngrok' : false }, fn);

const launcher = fileURLToPath(new URL('../dist/src/launch.js', import.meta.url));

async function launch(t: TestContext, args: string[], env: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, [launcher, ...args], {
    env, cwd: '/', stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  const exited = once(child, 'close').then(([code, signal]) => ({ code, signal }));
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    const force = setTimeout(() => child.kill('SIGKILL'), 7000).unref();
    await exited;
    clearTimeout(force);
  });
  async function waitFor(text: string) {
    if (output.includes(text)) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error(`Timed out waiting for ${text}: ${output}`)), 8000);
      const check = () => { if (output.includes(text)) finish(); };
      const onClose = () => finish(new Error(`Launcher exited before ${text}: ${output}`));
      function finish(error?: Error) {
        clearTimeout(timer);
        child.stdout.off('data', check);
        child.stderr.off('data', check);
        child.off('close', onClose);
        error ? reject(error) : resolve();
      }
      child.stdout.on('data', check);
      child.stderr.on('data', check);
      child.once('close', onClose);
    });
  }
  return { child, exited, waitFor, output: () => output };
}

async function environment(t: TestContext, mode = 'stay') {
  const { base, root } = await fixture(t);
  const bin = join(base, 'bin');
  await mkdir(bin);
  await writeFile(join(bin, 'ngrok'), `#!${process.execPath}
const fs = require('node:fs');
fs.writeFileSync(process.env.FAKE_ARGS, JSON.stringify(process.argv.slice(2)));
fs.writeFileSync(process.env.FAKE_PID, String(process.pid));
if (process.env.FAKE_MODE === 'fail') {
  console.error('ngrok account configuration required');
  process.exit(2);
}
process.stdout.write(JSON.stringify({lvl:'info',msg:'started tunnel',url:'https://test.ngrok.example'}) + '\\n');
process.stderr.write('fake diagnostic on stderr\\n');
process.on('SIGTERM', () => {
  if (process.env.FAKE_MODE === 'ignore-term') return;
  fs.writeFileSync(process.env.FAKE_STOPPED, 'stopped');
  process.exit(0);
});
setInterval(() => {}, 1000);
`, { mode: 0o755 });
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_MODE: mode,
    FAKE_ARGS: join(base, 'ngrok-args.json'), FAKE_PID: join(base, 'ngrok.pid'), FAKE_STOPPED: join(base, 'ngrok-stopped') };
  delete env.REACHFS_ROOT;
  delete env.REACHFS_PORT;
  return { base, root, bin, env };
}

test('launcher help explains the single-command interface', async t => {
  const { env } = await environment(t);
  const run = await launch(t, ['--help'], env);
  assert.equal((await run.exited).code, 0);
  assert.match(run.output(), /reachfs.*shared-folder/);
  assert.match(run.output(), /ngrok/);
});

test('one launcher serves a root with spaces, runs ngrok, shows its URL/logs, and stops both', async t => {
  const { base, env } = await environment(t);
  const root = join(base, 'shared folder with spaces');
  await mkdir(root);
  const run = await launch(t, [root, '--port', '0'], env);
  await run.waitFor('Public MCP: https://test.ngrok.example/mcp');
  await run.waitFor('fake diagnostic on stderr');
  // The public URL is printed in its own block, with the health URL and a privacy warning,
  // and without colour codes when the output is not a terminal.
  assert.match(run.output(), /={72}\n.*ReachFS is live[^\n]*\n\n {2}Public MCP: https:\/\/test\.ngrok\.example\/mcp\n/);
  assert.ok(run.output().includes('Health check: https://test.ngrok.example/health'));
  assert.ok(run.output().includes('Keep this URL private'));
  assert.ok(!run.output().includes('\x1b['), 'no colour codes in piped output');
  const local = run.output().match(/Local MCP: (http:\/\/127\.0\.0\.1:\d+\/mcp)/)![1]!;
  const result = await callReachFsTool({ url: local }, 'create_text_file', { path: 'new.txt', content: 'One command works.\n' });
  assert.equal(result.written, true);
  assert.equal(await readFile(join(root, 'new.txt'), 'utf8'), 'One command works.\n');
  const args = JSON.parse(await readFile(env.FAKE_ARGS!, 'utf8')) as string[];
  assert.equal(args[0], 'http');
  assert.equal(args[1], new URL(local).origin);
  const policy = args[args.indexOf('--traffic-policy-file') + 1]!;
  assert.match(await readFile(policy, 'utf8'), /host: "127.0.0.1"/);
  assert.ok(args.includes('--inspect=false'));
  assert.ok(args.includes('--log-format=json'));
  assert.match(run.output(), /No authentication/);
  run.child.kill('SIGINT');
  assert.equal((await run.exited).code, 0);
  assert.equal(await readFile(env.FAKE_STOPPED!, 'utf8'), 'stopped');
  await assert.rejects(fetch(new URL('/health', local), { signal: AbortSignal.timeout(1000) }));
  const pid = Number(await readFile(env.FAKE_PID!, 'utf8'));
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});

test('launcher accepts a configured root and positional path takes precedence', async t => {
  const { root, env } = await environment(t);
  env.REACHFS_ROOT = '/missing-configured-root';
  const run = await launch(t, [root, '--port', '0'], env);
  await run.waitFor('Public MCP:');
  assert.ok(run.output().includes(root));
  run.child.kill('SIGTERM');
  assert.equal((await run.exited).code, 0);
});

test('launcher can use the environment root without a positional path', async t => {
  const { root, env } = await environment(t);
  env.REACHFS_ROOT = root;
  const run = await launch(t, ['--port', '0'], env);
  await run.waitFor('Public MCP:');
  run.child.kill('SIGTERM');
  assert.equal((await run.exited).code, 0);
});

test('launcher closes the local server when ngrok exits with an error', async t => {
  const { root, env } = await environment(t, 'fail');
  const run = await launch(t, [root, '--port', '0'], env);
  assert.equal((await run.exited).code, 2);
  assert.match(run.output(), /ngrok account configuration required/);
  const local = run.output().match(/Local MCP: (http:\/\/127\.0\.0\.1:\d+\/mcp)/)![1]!;
  await assert.rejects(fetch(new URL('/health', local), { signal: AbortSignal.timeout(1000) }));
});

test('launcher reports a missing ngrok binary and cleans up the local server', async t => {
  const { root, bin, env } = await environment(t);
  const { unlink } = await import('node:fs/promises');
  await unlink(join(bin, 'ngrok'));
  env.PATH = bin;
  const run = await launch(t, [root, '--port', '0'], env);
  assert.equal((await run.exited).code, 1);
  assert.match(run.output(), /ngrok.*not found/i);
  const local = run.output().match(/Local MCP: (http:\/\/127\.0\.0\.1:\d+\/mcp)/)![1]!;
  await assert.rejects(fetch(new URL('/health', local), { signal: AbortSignal.timeout(1000) }));
});

test('invalid roots and arguments fail before starting ngrok', async t => {
  const { root, env } = await environment(t);
  for (const args of [[], [join(root, 'missing')], [root, 'extra'], [root, '--port', 'invalid']]) {
    const run = await launch(t, args, env);
    assert.equal((await run.exited).code, 1);
  }
  await assert.rejects(readFile(env.FAKE_PID!), { code: 'ENOENT' });
});

test('a busy local port does not start or kill another service', async t => {
  const { root, env } = await environment(t);
  const other = createServer();
  await new Promise<void>(resolve => other.listen(0, '127.0.0.1', resolve));
  t.after(() => other.close());
  const { port } = other.address() as { port: number };
  const run = await launch(t, [root, '--port', String(port)], env);
  assert.equal((await run.exited).code, 1);
  assert.match(run.output(), /already in use/);
  assert.equal(other.listening, true);
  await assert.rejects(readFile(env.FAKE_PID!), { code: 'ENOENT' });
});

test('launcher force-stops an unresponsive ngrok child instead of leaving it running', async t => {
  const { root, env } = await environment(t, 'ignore-term');
  const run = await launch(t, [root, '--port', '0'], env);
  await run.waitFor('Public MCP:');
  const pid = Number(await readFile(env.FAKE_PID!, 'utf8'));
  run.child.kill('SIGTERM');
  assert.equal((await run.exited).code, 0);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});
