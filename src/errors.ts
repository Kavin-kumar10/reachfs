export class FileAccessError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = 'FileAccessError';
  }
}

export function asFileAccessError(error: unknown): FileAccessError {
  if (error instanceof FileAccessError) return error;
  const code = (error as NodeJS.ErrnoException)?.code;
  switch (code) {
    case 'ENOENT': return new FileAccessError('NOT_FOUND', 'The file or folder does not exist.');
    case 'ENOTDIR': return new FileAccessError('NOT_DIRECTORY', 'A path component is not a folder.');
    case 'EISDIR': return new FileAccessError('NOT_FILE', 'The requested path is not a regular file.');
    case 'ELOOP': return new FileAccessError('FORBIDDEN_PATH', 'Symlink access is not allowed.');
    case 'EACCES':
    case 'EPERM': return new FileAccessError('PERMISSION_DENIED', 'The operating system denied access to this file or folder. Check its permissions (on macOS, also the Files and Folders privacy setting for your terminal).');
    case 'ENOSPC': return new FileAccessError('WRITE_FAILED', 'The laptop disk is full.');
    case 'EROFS': return new FileAccessError('WRITE_FAILED', 'The shared folder is read-only.');
    default: return new FileAccessError('IO_ERROR', 'The laptop could not complete the filesystem operation.');
  }
}
