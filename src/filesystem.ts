import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, opendir, realpath, stat, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { FileAccessError } from './errors.js';
import { IS_WINDOWS, publishNewFile, replaceFile, windowsPathProblem } from './platform.js';
import { DEFAULT_MAX_CHARS, MAX_CHARS_LIMIT, selectLines, splitLines, validateWindow, type LineWindowOptions } from './lines.js';

const MIB = 1024 * 1024;
/** Default largest file that can be read (text or document). */
export const DEFAULT_MAX_READ_BYTES = 200 * MIB;
/** Default largest file that create/edit may produce. */
export const DEFAULT_MAX_WRITE_BYTES = 50 * MIB;
/** A whole-file text read (no line range) returns the exact text up to this many characters. */
export const FULL_TEXT_MAX_CHARS = MAX_CHARS_LIMIT;
export const MAX_DIRECTORY_ENTRIES = 500;

export interface FilesystemLimits {
  maxReadBytes: number;
  maxWriteBytes: number;
}

export type EditOperation =
  | { type: 'append'; text: string }
  | { type: 'replace'; oldText: string; newText: string };

function version(bytes: Uint8Array): string {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

// O_NOFOLLOW does not exist on Windows; there the per-segment lstat check in
// checkedPath() is the symlink/junction protection.
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;
const NON_BLOCK = constants.O_NONBLOCK ?? 0;

export function normalizePath(input: string, windows = IS_WINDOWS): string {
  if (typeof input !== 'string' || input.length > 4096 || input.includes('\0') ||
      input.includes('\\') || isAbsolute(input) || /^[A-Za-z]:/.test(input) ||
      input.startsWith('~') || input.split('/').includes('..')) {
    throw new FileAccessError('FORBIDDEN_PATH', 'Use a relative path inside the shared folder; traversal is not allowed.');
  }
  const segments = input.split('/').filter(part => part && part !== '.');
  const problem = windows ? windowsPathProblem(segments) : null;
  if (problem) throw new FileAccessError('FORBIDDEN_PATH', problem);
  return segments.join('/') || '.';
}

function describeBytes(bytes: number): string {
  return bytes % MIB === 0 ? `${bytes / MIB} MiB` : `${bytes} bytes`;
}

function ensureSize(size: number, limit: number, action: 'read' | 'written'): void {
  if (size > limit) {
    throw new FileAccessError('FILE_TOO_LARGE', `Files ${action} through this server must be at most ${describeBytes(limit)}. The laptop owner can raise this with --max-file-mb.`);
  }
}

export function decodeText(bytes: Uint8Array): string {
  try {
    // ignoreBOM preserves an existing UTF-8 BOM when the content is re-encoded.
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    if (text.includes('\0')) throw new Error('binary');
    return text;
  } catch {
    throw new FileAccessError('NOT_TEXT', 'Only UTF-8 text files without NUL bytes are supported.');
  }
}

export class SharedFilesystem {
  private readonly pendingEdits = new Map<string, Promise<unknown>>();

  private constructor(
    private readonly root: string,
    private readonly rootIdentity: { dev: number; ino: number },
    readonly limits: FilesystemLimits,
  ) {}

  static async create(sharedRoot: string, limits: Partial<FilesystemLimits> = {}): Promise<SharedFilesystem> {
    if (!isAbsolute(sharedRoot)) throw new Error('REACHFS_ROOT must be an absolute path.');
    const resolved: FilesystemLimits = {
      maxReadBytes: limits.maxReadBytes ?? DEFAULT_MAX_READ_BYTES,
      maxWriteBytes: limits.maxWriteBytes ?? DEFAULT_MAX_WRITE_BYTES,
    };
    for (const [name, value] of Object.entries(resolved)) {
      if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${name} must be a positive whole number of bytes.`);
    }
    const root = await realpath(sharedRoot);
    const info = await stat(root);
    if (!info.isDirectory()) throw new Error('REACHFS_ROOT must be a directory.');
    return new SharedFilesystem(root, info, resolved);
  }

  private async checkedPath(input: string): Promise<string> {
    const path = normalizePath(input);
    const rootInfo = await lstat(this.root);
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink() ||
        rootInfo.dev !== this.rootIdentity.dev || rootInfo.ino !== this.rootIdentity.ino) {
      throw new FileAccessError('FORBIDDEN_PATH', 'The shared root changed. Restart the ReachFS server.');
    }
    let target = this.root;
    for (const part of path === '.' ? [] : path.split('/')) {
      target = join(target, part);
      if ((await lstat(target)).isSymbolicLink()) {
        throw new FileAccessError('FORBIDDEN_PATH', 'Symlinks cannot be opened, including symlinks inside the shared folder.');
      }
    }
    const canonical = await realpath(target);
    const difference = relative(this.root, canonical);
    if (difference === '..' || difference.startsWith(`..${sep}`) || isAbsolute(difference)) {
      throw new FileAccessError('FORBIDDEN_PATH', 'The path is outside the shared folder.');
    }
    return target;
  }

  async listDirectory(input = '.', offset = 0, limit = 200) {
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) ||
        limit < 1 || limit > MAX_DIRECTORY_ENTRIES) {
      throw new FileAccessError('INVALID_ARGUMENT', 'Use a nonnegative offset and a limit between 1 and 500.');
    }
    const path = normalizePath(input);
    const directory = await opendir(await this.checkedPath(path));
    const entries: { name: string; path: string; type: string }[] = [];
    let index = 0;
    let hasMore = false;
    for await (const entry of directory) {
      if (index++ < offset) continue;
      if (entries.length === limit) { hasMore = true; break; }
      entries.push({
        name: entry.name,
        path: path === '.' ? entry.name : `${path}/${entry.name}`,
        type: entry.isSymbolicLink() ? 'symlink' : entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : 'other',
      });
    }
    return { path, entries, nextOffset: hasMore ? offset + entries.length : null };
  }

  private async snapshot(path: string) {
    const absolute = await this.checkedPath(path);
    // Check before open as well: never open a FIFO or another special file.
    const before = await lstat(absolute);
    if (!before.isFile()) throw new FileAccessError('NOT_FILE', 'The requested path is not a regular file.');
    const handle = await open(absolute, constants.O_RDONLY | NO_FOLLOW | NON_BLOCK);
    try {
      const info = await handle.stat();
      if (!info.isFile()) throw new FileAccessError('NOT_FILE', 'The requested path is not a regular file.');
      if (info.nlink !== 1) throw new FileAccessError('FORBIDDEN_PATH', 'Hard-linked files cannot be opened.');
      ensureSize(info.size, this.limits.maxReadBytes, 'read');
      // Read at most one byte past the size stat() reported: bounded even if a
      // different process grows the file meanwhile, and growth is detected.
      const buffer = Buffer.alloc(info.size + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
        if (!bytesRead) break;
        length += bytesRead;
      }
      const after = await handle.stat();
      if (length !== info.size || after.size !== info.size || after.mtimeMs !== info.mtimeMs || after.ctimeMs !== info.ctimeMs) {
        throw new FileAccessError('CONFLICT', 'The file changed during the read. Read it again before editing.');
      }
      const currentPath = await this.checkedPath(path);
      const current = await lstat(currentPath);
      if (current.dev !== info.dev || current.ino !== info.ino) {
        throw new FileAccessError('CONFLICT', 'The file was replaced during the read. Read it again.');
      }
      const bytes = buffer.subarray(0, length);
      return { bytes, version: version(bytes), size: length, info, absolute };
    } finally {
      await handle.close();
    }
  }

  /**
   * Reads a UTF-8 text file. With no line range, the exact text is returned when it
   * fits in maxChars (default FULL_TEXT_MAX_CHARS). Otherwise, or with a range, the
   * requested lines are returned joined with \n, with paging information.
   */
  async readTextFile(input: string, options: LineWindowOptions = {}) {
    const path = normalizePath(input);
    const ranged = options.startLine !== undefined || options.endLine !== undefined;
    validateWindow(options);
    const { bytes, version, size } = await this.snapshot(path);
    const text = decodeText(bytes);
    const lines = splitLines(text);
    if (!ranged && text.length <= (options.maxChars ?? FULL_TEXT_MAX_CHARS)) {
      return {
        path, text, version, bytes: size, totalLines: lines.length, startLine: 1,
        endLine: lines.length, nextStartLine: null, truncated: false, lineCut: false,
      };
    }
    const window = selectLines(lines, { ...options, maxChars: options.maxChars ?? DEFAULT_MAX_CHARS });
    return { path, version, bytes: size, ...window };
  }

  /** Reads any regular file's bytes with the same path and race checks as text reads. */
  async readFileBytes(input: string) {
    const path = normalizePath(input);
    const { bytes, version, size } = await this.snapshot(path);
    return { path, bytes, version, size };
  }

  async createTextFile(input: string, content: string) {
    const path = normalizePath(input);
    if (path === '.') throw new FileAccessError('INVALID_ARGUMENT', 'Provide a file path, not the shared root.');
    const bytes = Buffer.from(content, 'utf8');
    ensureSize(bytes.length, this.limits.maxWriteBytes, 'written');
    if (decodeText(bytes) !== content) throw new FileAccessError('NOT_TEXT', 'The content must contain valid UTF-8 text.');
    const parent = await this.checkedPath(dirname(path));
    const target = join(parent, basename(path));
    try {
      const existing = await lstat(target);
      if (existing.isSymbolicLink()) throw new FileAccessError('FORBIDDEN_PATH', 'Symlink access is not allowed.');
      throw new FileAccessError('ALREADY_EXISTS', 'The path already exists. Read it and use edit_text_file to change its content.');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const temp = join(parent, `.reachfs-${randomUUID()}.tmp`);
    const handle = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NO_FOLLOW, 0o600);
    try {
      try {
        await handle.writeFile(bytes);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await this.checkedPath(dirname(path));
      // Publish without ever overwriting: a hard link (complete content at once), or an
      // exclusive create on drives without hard links (FAT32/exFAT, some network shares).
      await publishNewFile(temp, target, bytes);
    } finally {
      // Never let temp-file cleanup mask the real outcome or error.
      await unlink(temp).catch(() => undefined);
    }
    return { path, version: version(bytes), bytes: bytes.length, written: true };
  }

  async editTextFile(input: string, expectedVersion: string, operation: EditOperation) {
    const path = normalizePath(input);
    // Serialize edits through this process. External editors are checked separately.
    // macOS and Windows volumes are usually case-insensitive (and macOS also
    // normalization-insensitive), so Notes.md and notes.md may be the same file: queue them together. On a
    // case-sensitive volume this only serializes distinct files unnecessarily.
    const key = path.normalize('NFC').toLowerCase();
    const previous = this.pendingEdits.get(key) ?? Promise.resolve();
    const task = previous.catch(() => undefined).then(() => this.performEdit(path, expectedVersion, operation));
    this.pendingEdits.set(key, task);
    try {
      return await task;
    } finally {
      if (this.pendingEdits.get(key) === task) this.pendingEdits.delete(key);
    }
  }

  private async performEdit(path: string, expectedVersion: string, operation: EditOperation) {
    const original = await this.snapshot(path);
    if (original.version !== expectedVersion) {
      throw new FileAccessError('CONFLICT', 'The file changed since it was read. Read it again and reapply the intended edit.');
    }
    const originalText = decodeText(original.bytes);
    let text: string;
    if (operation.type === 'append') {
      text = originalText + operation.text;
    } else {
      const position = originalText.indexOf(operation.oldText);
      if (!operation.oldText || position === -1 || originalText.indexOf(operation.oldText, position + 1) !== -1) {
        throw new FileAccessError('EDIT_MISMATCH', 'oldText must be nonempty and match exactly once. Read the file and choose a unique exact match.');
      }
      text = originalText.slice(0, position) + operation.newText + originalText.slice(position + operation.oldText.length);
    }
    const bytes = Buffer.from(text, 'utf8');
    ensureSize(bytes.length, this.limits.maxWriteBytes, 'written');
    // Reject malformed surrogate input rather than silently replacing characters.
    if (decodeText(bytes) !== text) throw new FileAccessError('NOT_TEXT', 'The edit must contain valid UTF-8 text.');
    const temp = resolve(original.absolute, '..', `.reachfs-${randomUUID()}.tmp`);
    let staged = false;
    try {
      await this.checkedPath(path);
      const handle = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NO_FOLLOW, 0o600);
      staged = true;
      try {
        await handle.writeFile(bytes);
        await handle.chmod(original.info.mode & 0o777);
        await handle.sync();
      } finally {
        await handle.close();
      }
      // Re-read immediately before commit to catch external editors and inode swaps.
      const current = await this.snapshot(path);
      if (current.version !== original.version || current.info.ino !== original.info.ino ||
          current.info.dev !== original.info.dev || current.info.ctimeMs !== original.info.ctimeMs) {
        throw new FileAccessError('CONFLICT', 'The file changed while the edit was prepared. Read it again.');
      }
      // On Windows another program holding the file open makes this fail briefly; replaceFile retries.
      await replaceFile(temp, current.absolute);
      staged = false;
      return { path, version: version(bytes), bytes: bytes.length, written: true };
    } finally {
      if (staged) await unlink(temp).catch(() => undefined);
    }
  }
}
