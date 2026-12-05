# What each file in this project does

**Project:** `laptop-filesystem-mcp`, a small Node.js/TypeScript server that shares **one folder on your Mac** with a remote backend through MCP (Model Context Protocol) over HTTP. The server listens only on `127.0.0.1`, and ngrok makes it reachable from the internet.

```
Website chat / explorer → backend → src/client.ts → HTTPS ngrok → 127.0.0.1:3333/mcp (src/server.ts) → src/filesystem.ts → shared folder
                                                                                          └→ src/documents.ts → worker thread (src/document-worker.ts) → officeparser
```

---

## Project root

| File | Role |
|---|---|
| `package.json` | Project manifest. Sets the name (`laptop-filesystem-mcp`), requires Node ≥ 22 and ESM, and defines the two command-line programs: `laptop-filesystem-mcp` (server only) and `laptop-mcp` (server plus ngrok). Exports `./client` so other apps can import the helper. Lists the npm scripts (`build`, `start`, `dev`, `share`, `test`, `check`, `smoke`) and the dependencies (`@modelcontextprotocol/sdk`, `zod`, and `officeparser` for reading documents). |
| `package-lock.json` | Records the exact version of every installed package, including indirect ones (for example `cross-spawn` 7.1.2), so `npm ci` installs the same versions every time. Not edited by hand. |
| `tsconfig.json` | TypeScript compiler settings: strict mode, `noUncheckedIndexedAccess`, NodeNext modules, ES2023 output into `dist/`, and `.d.ts` type files for the client. Covers `src/`, `scripts/` and `test/`. |
| `.env` | **Your private local settings** (ignored by git and never published). Sets `LAPTOP_SHARED_ROOT` (the folder to share) and `LAPTOP_MCP_PORT`; can also set `LAPTOP_MCP_MAX_FILE_MB` (largest readable file). Also still contains `LAPTOP_MCP_TOKEN`, a leftover that nothing reads anymore and that can be deleted. |
| `.env.example` | Template for `.env` with placeholder values. Also shows `LAPTOP_MCP_URL`, the setting a backend uses to find the server. |
| `.gitignore` | Keeps `node_modules/`, `dist/`, `.env*` (except `.env.example`), logs and `.DS_Store` out of version control. |
| `ngrok.yml` | ngrok traffic policy. Rewrites the incoming `Host` header to `127.0.0.1`, because the server accepts only local Host headers (protection against DNS rebinding). `laptop-mcp` uses this file automatically. |
| `README.md` | Main documentation: quick start, the one-command `npm run share` setup, the manual two-terminal setup, the tool reference, limits, error codes and how to verify. |
| `temp.md` | This file. |

---

## `src/` — application code (compiled into `dist/src/`)

### `src/server.ts` — HTTP server and MCP tools (the core)
- `startServer({ root, port, maxReadBytes?, maxWriteBytes? })` opens the shared folder, creates one shared `DocumentReader` (so parsed documents are cached across requests), and starts an HTTP server on `127.0.0.1` only. It returns `{ url, close }`.
- **Checks on every request, before any MCP handling:**
  - A request with an `Origin` header gets **403 `FORBIDDEN_ORIGIN`**, so a browser can't call the server directly; only backends can.
  - The `Host` header must be `127.0.0.1` or `localhost`, otherwise **403 `FORBIDDEN_HOST`**.
  - Routing uses the path only, so `/health?x=1` still matches.
  - `GET /health` checks that the shared folder can be listed and returns `{status:"ok"}` with the size limits and supported document formats.
  - `/mcp` accepts **POST** only (otherwise 405) with `Content-Type: application/json` (otherwise 415).
  - The request body may be at most **4 MiB**, counted as it arrives so chunked uploads are capped too (otherwise 413). Invalid JSON returns 400.
- **Stateless:** each request gets a new `McpServer` and transport, with plain JSON responses and no MCP sessions.
- `createMcpServer()` registers the **5 tools**, checks their inputs with `zod`, and marks each as read-only or not:
  - `list_directory(path=".", offset, limit≤500)`
  - `read_text_file(path, startLine?, endLine?, maxChars?)`: returns `text`, `bytes`, a `sha256:` `version`, and paging fields (`totalLines`, `nextStartLine`). Without a range it returns the exact whole text when it fits in 1,000,000 characters.
  - `read_document(path, startLine?, endLine?, maxChars?)`: PDF, Word, PowerPoint, Excel, OpenDocument, RTF, CSV and TSV files as plain-text lines, with `sections` for each page, slide, sheet or heading.
  - `create_text_file(path, content)`: never overwrites an existing file.
  - `edit_text_file(path, expectedVersion, operation)`: `append`, or a `replace` whose `oldText` must match exactly once.
- `runTool()` / `toolResult()` turn every result or error into MCP text content plus `structuredContent`. Errors set `isError: true` and carry `{code, message}`.

### `src/filesystem.ts` — the safe filesystem layer
- **Limits:** each server has its own `limits`. Defaults: `DEFAULT_MAX_READ_BYTES` = 200 MiB (largest file that can be read) and `DEFAULT_MAX_WRITE_BYTES` = 50 MiB (largest file create/edit may produce). `MAX_DIRECTORY_ENTRIES` = 500.
- `normalizePath()` rejects absolute paths, `..`, `~`, backslashes, Windows drive letters, NUL characters and paths over 4096 characters. It cleans up the rest (for example `./a//b` becomes `a/b`).
- `SharedFilesystem.create(root)` requires an absolute directory path, resolves it once, and remembers its device and inode.
- `checkedPath()`:
  - Confirms the root is still the same folder.
  - Rejects a **symlink at any point in the path**.
  - Confirms the resolved path is still inside the root.
- `listDirectory()` returns entries with their type (`file` / `directory` / `symlink` / `other`) and a `nextOffset` for the next page.
- `snapshot()`, the safe read used by both reading and editing:
  - Opens files with `O_NOFOLLOW | O_NONBLOCK`, so symlinks aren't followed and special files can't block the server.
  - Rejects anything that isn't a regular file, and files with more than one hard link.
  - Reads exactly the size `stat()` reported (up to the read limit); growing or shrinking during the read is a `CONFLICT`.
  - Returns `CONFLICT` if the file changes or is replaced during the read.
  - Accepts only UTF-8 text with no NUL bytes.
- `readTextFile()` returns the text and a SHA-256 version. With `startLine`/`endLine`/`maxChars` it returns just those lines (via `lines.ts`); the version still covers the whole file.
- `readFileBytes()` returns any regular file's raw bytes with the same safety checks. `documents.ts` uses it.
- `createTextFile()`:
  1. Writes the content to a hidden temp file and flushes it to disk.
  2. Publishes it with `link()`, which fails if the target already exists, so it never overwrites, even when two creates race.
  3. Removes the temp name; a failed removal is ignored. New files get mode `0600`. Parent folders must already exist.
- `editTextFile()`:
  - Puts edits to the same path (keyed case-insensitively) in one queue so they run one at a time.
  - Then `performEdit()`:
    1. Checks the file's version against `expectedVersion`.
    2. Builds the new text and writes it to a temp file, keeping the original permission bits.
    3. Flushes the temp file to disk.
    4. Reads the file again to catch changes made outside the server.
    5. Renames the temp file over the original.
  - Line endings and the UTF-8 BOM are preserved.

### `src/lines.ts` — line-by-line reading
- `splitLines()` splits text on LF, CRLF or CR (a final line break doesn't add an empty line).
- `selectLines()` returns lines `startLine..endLine` (counted from 1), stopping before `maxChars` (default 100,000, at most 1,000,000). Returns `totalLines`, `nextStartLine` (or `null` at the end), `truncated`, and `lineCut` when one line was longer than the whole budget.
- `validateWindow()` rejects bad ranges with `INVALID_ARGUMENT`.

### `src/documents.ts` — document reader (main thread)
- `DOCUMENT_FORMATS` maps each supported extension (`pdf, docx, pptx, xlsx, xlsm, odt, odp, ods, rtf, csv, tsv`) to its parser type.
- `detectFormat()` picks the format from the extension, then checks the file's first bytes really match (zip for Office/ODF, `%PDF-` for PDF, `{\rtf` for RTF, UTF-8 for CSV/TSV). Legacy `.doc/.xls/.ppt` → `UNSUPPORTED_FORMAT`. A renamed file → `TYPE_MISMATCH`.
- `DocumentReader.readDocument()`:
  1. Reads the bytes through `SharedFilesystem.readFileBytes()`, so every path, symlink, hard-link and size rule still applies.
  2. Parses in a **separate worker thread** with a memory limit (4 GB) and a deadline (60 s + 2 s per MiB, at most 10 minutes). On timeout or out-of-memory the worker is killed and the call fails with `TOO_COMPLEX`; the server keeps running.
  3. Caches the parsed lines by file version (up to 8 documents / 100 million characters), so paging doesn't re-parse. A changed file has a new version and is parsed again.
  4. Runs at most 2 parses at once, and merges simultaneous reads of the same file into one parse.
  5. Returns the requested window of lines plus `sections`, `metadata` and parser `warnings`.

### `src/document-worker.ts` — document parser (worker thread)
- Runs `officeparser` **offline** (`allowRemoteAssets: false`), with PDF parsing kept inside the worker so killing the worker leaves nothing running.
- Turns the parsed document into lines:
  - PDF: `=== Page N ===` then the page text (layout kept, so tables line up).
  - PowerPoint/ODP: `=== Slide N ===`, the slide text and tables, then `Notes: …` for speaker notes.
  - Excel/ODS/CSV/TSV: `=== Sheet: Name ===`, then one `[row N] a | b | c` line per non-empty row (`|` in a cell becomes `\|`, line breaks `\n`).
  - Word/ODT/RTF: the document text; headings are matched to line numbers as `sections`.
- Maps parser failures to `ENCRYPTED_DOCUMENT`, `TOO_COMPLEX` or `PARSE_FAILED`.

### `src/errors.ts` — error type and mapping
- `FileAccessError(code, message)` is the single error type the tools return.
- `asFileAccessError()` turns operating-system errors into readable codes:

| OS error | Code |
|---|---|
| `ENOENT` | `NOT_FOUND` |
| `ENOTDIR` | `NOT_DIRECTORY` |
| `EISDIR` | `NOT_FILE` |
| `ELOOP` | `FORBIDDEN_PATH` |
| `EACCES` / `EPERM` | `PERMISSION_DENIED` |
| `ENOSPC` / `EROFS` | `WRITE_FAILED` |
| anything else | `IO_ERROR` |

### `src/client.ts` — helper for the backend
- `callLaptopTool(connection, toolName, args)` connects, calls one tool and disconnects. `LaptopToolName` lists the 5 tools, including `read_document`. Other Node apps import it as `laptop-filesystem-mcp/client`.
- **Accepts:** only HTTPS URLs, or HTTP on loopback. URLs with credentials, a query string or a fragment are rejected, and redirects are refused.
- **Deadline:** one overall limit, 10 seconds by default (`timeoutMs`).
- **Error mapping** (`LaptopMcpError(code, message)`):
  - 401/403 → `CONNECTION_REJECTED`
  - 502/503/504 → `LAPTOP_UNAVAILABLE`
  - timeout → `LAPTOP_TIMEOUT`
  - tool errors keep their original code.
- **Never retries writes,** because a write that timed out may already have happened.

### `src/cli.ts` — `laptop-filesystem-mcp` command (server only)
- Takes the folder from `--root` or `LAPTOP_SHARED_ROOT`, the port from `--port` or `LAPTOP_MCP_PORT` (default 3333), and the read limit from `--max-file-mb` or `LAPTOP_MCP_MAX_FILE_MB` (default 200; writes stay at most 50 MiB).
- Starts the server and prints the local URL plus a "no authentication" warning.
- Ctrl+C / SIGTERM shut it down cleanly, with a forced exit after 5 seconds.
- Startup errors get friendly messages: port in use, missing folder, macOS permission denied.
- Used by `npm start` and `npm run dev`. You run ngrok yourself.

### `src/launch.ts` — `laptop-mcp` command (server plus ngrok in one)
- Takes the folder as a positional argument or from `LAPTOP_SHARED_ROOT`; a relative path is resolved from the current directory. The port comes from `--port` or the environment, and the read limit from `--max-file-mb` or `LAPTOP_MCP_MAX_FILE_MB`.
- Starts the server, then runs **ngrok** with the bundled `ngrok.yml` and JSON logging.
- Parses ngrok's log lines, prefixes them with `[ngrok]`, and prints the **public `/mcp` URL** once the tunnel is up.
- If ngrok is missing, fails or exits, it stops the local server and exits with an error code.
- **Ctrl+C** stops both. If ngrok doesn't stop, it is force-killed after 3 seconds, and the launcher forces its own exit after 5 seconds.
- It never kills another process to free a busy port.
- Used by `npm run share`.

---

## `scripts/`

| File | Role |
|---|---|
| `scripts/smoke.ts` | Manual end-to-end check with no LLM involved (`npm run smoke -- notes.md [--append TEXT \| --create CONTENT]`). Uses `client.ts` to list the root, optionally create a file, read it, optionally append and read it back. Uses `LAPTOP_MCP_URL`, defaulting to the local server. **Changes real files** when `--append` or `--create` is given. |

---

## `test/` — automated tests (`npm test`, 55 tests)

| File | Role |
|---|---|
| `test/helpers.ts` | Shared setup. `fixture()` creates a throwaway temp folder with `shared/notes.md` and an `outside.txt` that must never be touched. `runningServer()` starts the server on a random port. `connectedClient()` also connects a real MCP SDK client. Everything is deleted after each test. |
| `test/filesystem.test.ts` | Tests `SharedFilesystem` directly: line-by-line reads and paging, the 200 MiB / 50 MiB default limits,  paging, append and replace, CRLF/BOM/Unicode, keeping permissions, stale versions, simultaneous edits (including differently-cased paths), path traversal and absolute paths, symlinks, hard links, size and binary limits, a replaced root, failed writes, and every create edge case including racing creates. |
| `test/mcp.test.ts` | Tests the real HTTP + MCP stack: tool discovery, read-then-edit, useful errors, input validation, no-auth access and `/health` (including with a query string), loopback-only listening, Origin/Host rejection, the ngrok Host rewrite, malformed or oversized requests, and `client.ts` behavior (no auth headers, server stopped, timeout with no retry, ngrok 502 reported as laptop unavailable, create). |
| `test/documents.test.ts` | Tests `read_document` on real sample files: PDF pages and paging, PPTX/ODP slides with tables, XLSX/ODS sheets with row numbers, CSV/TSV with multi-line cells and `|`, DOCX/ODT headings; refusal of legacy, renamed and corrupt files; symlink/traversal/size rules; caching by version and re-reading changed files; the parse deadline; and calls through a real MCP client and `client.ts`. |
| `test/fixtures/` | Small sample documents used by the tests: `sample.pdf` (2 pages), `.docx`, `.pptx`, `.xlsx`, `.odt`, `.odp`, `.ods`, `.csv`, `.tsv`. |
| `test/launcher.test.ts` | Tests `launch.ts` with a **fake ngrok program**: help text, folders with spaces, argument vs. environment precedence, ngrok failing or missing, invalid arguments, busy port, and force-stopping a stuck ngrok. |

---

## `docs/`

| File | Role |
|---|---|
| `docs/INTEGRATION.md` | Guide for connecting this server to the real website: registering the 4 tools in the chat agent, adding a "Laptop" location to the file explorer next to EFS, suggested HTTP status codes for each error, and a checklist for testing the deployed site. That integration is **not built** in this repository. |
| `docs/VERIFICATION.md` | Record of what was actually tested and when (automated tests, a real ngrok run, packaging) and what still needs the deployed application. Some sections describe the older version that had token authentication. |
| `docs/CAPABILITIES_PLAN.md` | Research and phased plan for full file capabilities (documents, delete, search…): why to extend this code instead of forking the official server, library choices with license and security checks, and which phases are done. |
| `docs/architecture.html` | Standalone dark-themed page with SVG architecture diagrams: data flow, the 4 tools, implemented vs. planned parts, and a warning that there is no authentication. Open it in a browser. |

---

## Generated folders (not source)

| Folder | Role |
|---|---|
| `node_modules/` | Installed packages (`npm ci`). Ignored by git. |
| `dist/` | Compiled JavaScript and type files from `npm run build` (`tsc`). The `bin` entries point to `dist/src/cli.js` and `dist/src/launch.js`. Ignored by git, rebuilt automatically before `test`, `share` and `pack`. |
