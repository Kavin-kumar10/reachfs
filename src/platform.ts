// Operating-system differences, kept in one place so they can be tested on any OS.
import { constants } from 'node:fs';
import { link as fsLink, open, rename as fsRename, unlink } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { FileAccessError } from './errors.js';

export const IS_WINDOWS = process.platform === 'win32';

// Characters Windows forbids in names (":" would also open an NTFS alternate data stream).
const WINDOWS_FORBIDDEN_CHARACTERS = /[<>:"|?*\u0001-\u001f]/;
// Device names Windows reserves in every folder, with or without an extension (CON, nul.txt, COM1…).
const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i;

/**
 * Returns why a relative path's segments are unsafe on Windows, or null. Windows silently
 * strips trailing dots and spaces ("notes.md." opens notes.md), so those are refused too.
 */
export function windowsPathProblem(segments: readonly string[]): string | null {
  for (const segment of segments) {
    if (WINDOWS_FORBIDDEN_CHARACTERS.test(segment)) return `"${segment}" contains a character Windows does not allow in names (< > : " | ? * or a control character).`;
    if (/[. ]$/.test(segment)) return `"${segment}" ends with a dot or space, which Windows silently removes.`;
    if (WINDOWS_RESERVED_NAME.test(segment)) return `"${segment}" is a name Windows reserves for devices.`;
  }
  return null;
}

// Errors Windows gives when another program (an editor, antivirus, OneDrive, the search
// indexer) has the destination open. They are usually gone within a second.
const BUSY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

export interface ReplaceOptions {
  /** Retry while the destination is busy. Default: on Windows only. */
  retryWhenBusy?: boolean;
  /** Waits between attempts, in milliseconds. */
  delaysMs?: readonly number[];
  rename?: (from: string, to: string) => Promise<void>;
}

/** Atomically replaces `to` with `from`, retrying briefly on Windows while another program holds `to` open. */
export async function replaceFile(from: string, to: string, options: ReplaceOptions = {}): Promise<void> {
  const rename = options.rename ?? fsRename;
  const delays = (options.retryWhenBusy ?? IS_WINDOWS) ? (options.delaysMs ?? [25, 50, 100, 200, 400, 800]) : [];
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (!BUSY_CODES.has(code) || !delays.length) throw error;
      const delay = delays[attempt];
      if (delay === undefined) {
        throw new FileAccessError('FILE_BUSY', 'Another program (an editor, antivirus or sync tool) has the file open, so it could not be replaced. Close it and try again; the file was not changed.');
      }
      await sleep(delay);
    }
  }
}

// link() errors that mean "this drive or share has no hard links" (FAT32, exFAT, some
// network shares). Windows reports FAT's ERROR_INVALID_FUNCTION as EISDIR.
const NO_HARD_LINK_CODES = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EMLINK', 'EISDIR', 'EINVAL']);

export interface PublishOptions {
  link?: (existing: string, created: string) => Promise<void>;
}

/**
 * Publishes a fully written temp file at `target` without ever overwriting: a hard link
 * when the drive supports it (complete content appears at once), otherwise an exclusive
 * create (O_EXCL) written in place. Returns which method was used.
 */
export async function publishNewFile(temp: string, target: string, bytes: Uint8Array, options: PublishOptions = {}): Promise<'link' | 'exclusive-write'> {
  const link = options.link ?? fsLink;
  try {
    await link(temp, target);
    return 'link';
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? '';
    if (code === 'EEXIST') throw alreadyExists();
    if (!NO_HARD_LINK_CODES.has(code)) throw error;
  }
  let handle;
  try {
    handle = await open(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw alreadyExists();
    throw error;
  }
  let written = false;
  try {
    await handle.writeFile(bytes);
    await handle.sync();
    written = true;
  } finally {
    await handle.close();
    // This call created the file, so a failed write must not leave a partial file behind.
    if (!written) await unlink(target).catch(() => undefined);
  }
  return 'exclusive-write';
}

function alreadyExists(): FileAccessError {
  return new FileAccessError('ALREADY_EXISTS', 'The path already exists. Read it and use edit_text_file to change its content.');
}
