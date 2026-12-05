# Laptop filesystem MCP

A reusable MCP server for one explicitly shared laptop folder. It uses the official MCP TypeScript SDK's **native Streamable HTTP transport**, binds to **127.0.0.1**, and can be forwarded through ngrok. No stdio bridge, LLM, cloud filesystem copy, or EFS dependency is involved.

**Development mode: no authentication.** Anyone who knows the ngrok URL can list, read, create, and edit files inside the shared folder, including sensitive files such as `.env`. Share only files you intend to expose.

**Status:** standalone server, CLI, backend client, and automated tests implemented. The existing deployed application's repository was not present in this workspace. Its chat registration, API routes, Laptop explorer UI, and EFS regression checks are therefore **not implemented or verified here**. The discussed cloud MCP gateway is not implemented. See [application integration](docs/INTEGRATION.md).

```mermaid
flowchart LR
    Chat[Website chat] --> Agent[Backend agent tools]
    Explorer[Existing explorer: Laptop / EFS] --> API[Backend API]
    Agent --> Client[Server-side MCP client]
    API -->|Laptop: no LLM| Client
    API -->|EFS| EFS[Existing filesystem integration]
    Client -->|HTTPS: no authentication| Tunnel[ngrok endpoint]
    Tunnel -->|Loopback HTTP| MCP[Laptop MCP server]
    MCP --> Root[One shared folder]
```

## macOS quick start

Requires Node.js **22 or newer**, npm, and an ngrok account. Node 22.14.0 and ngrok 3.36.1 were available in the development environment. If needed, install with Homebrew:

```bash
brew install node
brew install ngrok/ngrok/ngrok
```

## One command: `laptop-mcp`

After installing dependencies, start the local server **and** ngrok together:

```bash
cd /Users/kavinkumarm/Documents/Personal_Projects/filesystem-mcp
npm ci
# Each subsequent run is just this command (builds automatically):
npm run share -- "/absolute/path/to/shared/folder"
```

`npm run share` accepts the folder as a positional argument, or uses `LAPTOP_SHARED_ROOT` from the project's `.env` if omitted. The supplied path takes precedence; relative paths resolve from your current working directory. Quote paths containing spaces. If port 3333 is busy, stop the old standalone MCP process or choose `--port 3334`:

```bash
npm run share -- "$HOME/Projects" --port 3334
```

The launcher prints both local and public MCP URLs, streams ngrok stdout/stderr into the same terminal, and stops both processes on **Ctrl+C**. It uses the bundled traffic policy automatically, even when invoked outside this repository. If ngrok fails or exits, it shuts down the local server and returns a failing exit code. It never kills another process to take an occupied port.

Example output:

```text
[mcp] Shared folder: /Users/you/Projects
[mcp] Local MCP: http://127.0.0.1:3333/mcp
[ngrok] info: started tunnel
[mcp] Public MCP: https://YOUR-NGROK-HOST/mcp
[mcp] Keep this terminal open. Press Ctrl+C to stop both.
```

**One-time ngrok setup is still required.** This is the ngrok account credential, not MCP authentication:

```bash
ngrok config add-authtoken YOUR_NGROK_AUTHTOKEN
```

To make `laptop-mcp` available as a command from any folder, link the built local package once:

```bash
npm run build
npm link
laptop-mcp "$HOME/Projects"
```

Alternatively, use npx with the local package path (build it first):

```bash
npx --yes --package=/Users/kavinkumarm/Documents/Personal_Projects/filesystem-mcp laptop-mcp "$HOME/Projects"
```

The npm package name is `laptop-filesystem-mcp`; the new binary is named `laptop-mcp`. It has **not** been published to npm, so bare `npx laptop-mcp` is not supported by this repository and could install an unrelated package. No global install or publishing is performed automatically. The installed binary takes the root from its argument/exported environment; it does not load `.env` from an arbitrary working/shared directory.

`npm start` and the existing `laptop-filesystem-mcp` binary remain **local-server-only** for manual tunnel setups below. Do not run `npm start` and `npm run share` on the same port simultaneously.

## Manual two-terminal setup (optional)

### 1. Install and build

```bash
cd /Users/kavinkumarm/Documents/Personal_Projects/filesystem-mcp
npm ci
npm run build
npm test
```

### 2. Explicitly choose the shared root

For a disposable demo, create a folder and sample file. This command does not touch an existing `notes.md` in your projects:

```bash
DEMO_ROOT="$(mktemp -d "${TMPDIR%/}/laptop-mcp-demo.XXXXXX")"
printf '# Deployment plan\nKeep this line.\n' > "$DEMO_ROOT/notes.md"
printf 'Demo folder: %s\n' "$DEMO_ROOT"
```

Create `.env` **only if it does not already exist**; never overwrite an existing configuration accidentally:

```bash
test -e .env || cp .env.example .env
chmod 600 .env
open -e .env
```

Set these values in `.env`, using the absolute demo folder path:

```dotenv
LAPTOP_SHARED_ROOT=/absolute/demo/folder/from/above
LAPTOP_MCP_PORT=3333
```

To share your actual projects later, stop the server, set `LAPTOP_SHARED_ROOT=/Users/YOUR_NAME/Projects`, and restart. Only that configured folder is exposed. A symlink used as the configured root is resolved once at startup; symlinks beneath it cannot be opened.

An old `LAPTOP_MCP_TOKEN` value in an existing `.env` is unused and can be removed. No token or owner ID is required.

### 3. Start the laptop server

```bash
npm start
```

It prints `Laptop MCP ready at http://127.0.0.1:3333/mcp`. Keep this terminal running. `npm start` loads `.env`; exported environment variables take precedence. CLI overrides are also available:

```bash
npm start -- --root "$HOME/Projects" --port 3333
```

### 4. Verify locally, with no LLM

In another terminal in this repository:

```bash
npm run smoke -- notes.md
npm run smoke -- notes.md --append $'Reviewed the deployment plan\n'
# Create a NEW file with content (refuses to overwrite an existing path):
npm run smoke -- new-notes.md --create $'# New notes\nCreated through MCP.\n'
```

The second command **edits the real shared file**: it reads its version, appends once, and reads it back through MCP. Re-running the command intentionally appends again. Open the printed demo folder in Finder to check `notes.md`:

```bash
open /absolute/demo/folder/from/above
```

### 5. Start ngrok

Authenticate ngrok once, replacing the placeholder with the authtoken from your ngrok dashboard:

```bash
ngrok config add-authtoken YOUR_NGROK_AUTHTOKEN
```

From this repository, start the tunnel in a separate terminal:

```bash
ngrok http http://127.0.0.1:3333 --traffic-policy-file ./ngrok.yml --inspect=false
```

The included traffic policy rewrites the upstream Host to `127.0.0.1`, as required by this server. `--inspect=false` disables ngrok's local request inspection UI. There is no MCP authentication: anyone with the public URL can access the shared folder. The ngrok authtoken above authenticates the tunnel agent to your ngrok account; it is not an MCP request credential.

Copy the public HTTPS forwarding address and append `/mcp`. Verify the tunnel with the same no-LLM smoke client (replace the hostname):

```bash
LAPTOP_MCP_URL="https://YOUR-NGROK-HOST/mcp" npm run smoke -- notes.md
```

For a domain allocated to your account, you can request a stable URL with `--url https://YOUR-NGROK-HOST`. If ngrok changes the public address, update the backend URL. Do not use obsolete `--host-header` flags; the documented command uses the traffic-policy interface supported by ngrok 3.36.1.

### 6. Configure an application's backend

In the **deployed backend's** environment configuration:

```dotenv
LAPTOP_MCP_URL=https://YOUR-NGROK-HOST/mcp
```

No authentication headers are required. Requests from browser Origins are still deliberately rejected: your backend must make the MCP calls. Loopback binding, Host/Origin checks, and shared-folder containment remain enabled; these are not user authentication.

For a generic server-side MCP host, configure the connection using its own HTTP syntax with:

- Transport: **Streamable HTTP**
- URL: `https://YOUR-NGROK-HOST/mcp`
- Authentication: **None**
- Custom headers: **None** (the SDK supplies standard MCP/HTTP protocol headers)

This works with clients supporting unauthenticated Streamable HTTP. Stdio-only hosts need an adapter; not every MCP host accepts this configuration unchanged.

The optional reusable TypeScript backend helper is in `src/client.ts`. To install it in another Node/ESM application without publishing:

```bash
npm pack
# In the backend repository, use the actual path to the generated archive:
npm install /absolute/path/laptop-filesystem-mcp-0.1.0.tgz
```

```ts
import { callLaptopTool } from 'laptop-filesystem-mcp/client';
```

The helper connects only when called, has a 10-second overall deadline, and never automatically retries a failed/uncertain write. See [the integration guide](docs/INTEGRATION.md).

## Tools

| Tool | Arguments | Result |
| --- | --- | --- |
| `list_directory` | `path="."`, `offset=0`, `limit=200` (max 500) | Entries with relative paths and types; `nextOffset` or `null` |
| `read_text_file` | `path`, optional `startLine`, `endLine`, `maxChars` | `text`, `bytes`, `version` (`sha256:…`), `totalLines`, `startLine`, `endLine`, `nextStartLine` (or `null`), `truncated` |
| `read_document` | `path`, optional `startLine`, `endLine`, `maxChars` | Document text as lines, the same paging fields, `sections`, `metadata`, `format`, `version` |
| `create_text_file` | `path`, `content` | `written: true`, `version`, `bytes`; rejects existing paths |
| `edit_text_file` | `path`, `expectedVersion`, `operation` | `written: true`, new `version`, `bytes` |

Append operation:

```json
{"type":"append","text":"Reviewed the deployment plan\n"}
```

Unique exact replacement:

```json
{"type":"replace","oldText":"status: pending","newText":"status: reviewed"}
```

### Reading line by line

Both read tools count lines from 1. Pass `startLine`/`endLine` for a range, then continue from `nextStartLine` until it is `null`. One call returns at most `maxChars` characters (default 100,000; at most 1,000,000), so a large file is read in pages. Without a range, `read_text_file` returns the exact text whenever it fits in 1,000,000 characters, as before. The `version` always covers the whole file, so a ranged read can still be followed by an edit.

### Documents: PDF, Word, PowerPoint, Excel, CSV

`read_document` reads `.pdf`, `.docx`, `.pptx`, `.xlsx`, `.xlsm`, `.odt`, `.odp`, `.ods`, `.rtf`, `.csv` and `.tsv` as plain-text lines. It is read-only.

```text
=== Page 1 ===                     PDF pages
=== Slide 2 ===                    PowerPoint / OpenDocument slides (speaker notes follow as "Notes: …")
=== Sheet: Budget ===              Excel / ODS / CSV sheets
[row 5] North | 120 | on track     one spreadsheet row per line ("|" in a cell is "\|", a line break "\n")
```

`sections` lists where each page, slide, sheet or (for Word/ODT) heading starts, so a client can jump straight to it. Old binary `.doc`, `.xls` and `.ppt` files are refused with `UNSUPPORTED_FORMAT`; save them in the newer format. Scanned PDFs without a text layer return little or no text (OCR is not enabled).

Documents are parsed by [officeparser](https://www.npmjs.com/package/officeparser) in a separate worker thread with its own memory limit and a deadline (60 s plus 2 s per MiB, at most 10 minutes), so a corrupt or hostile file fails with an error instead of stopping the server. Parsing runs fully offline. Parsed text is cached per file version, so paging through a large document parses it once. The first read of a large document can take longer than the backend helper's default 10-second deadline: pass a larger `timeoutMs` for those.

### Editing

For edits, the caller must first read the file and use that returned version as `expectedVersion`. To create a file, call `create_text_file` with a relative `path` and the full `content`; its parent folder must already exist. Creation never overwrites an existing path. Newline insertion is explicit: append exactly the text wanted, including any newline. Every tool returns MCP text content and `structuredContent`. Filesystem errors set `isError: true` and include a `code` and useful `message`.

## Limits and behavior

- One laptop process and one configured root, with no authentication or owner-to-user access control.
- **File size:** files up to **200 MiB** can be read (text or documents) and create/edit can produce files up to **50 MiB**. Raise the read limit with `--max-file-mb 500` or `LAPTOP_MCP_MAX_FILE_MB=500` (writes stay at most 50 MiB). Large files are returned in pages of lines, never all at once. Reads are bounded even if files grow concurrently.
- Text tools handle UTF-8 text only; binary/NUL-containing files are rejected (use `read_document` for documents). Maximum HTTP request size **4 MiB**, including chunked requests, which also bounds how much text one create/edit call can send.
- Relative paths only. Absolute paths, traversal segments, symlinks beneath the root, hard-linked files, and special files are rejected. Symlinks appear in directory listings but cannot be opened.
- Directory pages use filesystem order. Restart pagination if the directory changes while browsing.
- Edits preserve other content, existing UTF-8 BOM/line endings, and ordinary Unix permission bits. A staged file is flushed before atomic replacement; success is returned only after replacement succeeds. Temp files are cleaned up on ordinary failures.
- Creation stages and flushes the complete content before publishing it using an exclusive hard link, then removes the temporary name. Existing paths are never overwritten, even by concurrent creation calls. New files use mode `0600`. Parent folders are not created automatically.
- Edits through this server are serialized per normalized path. Content versions and inode/metadata rechecks detect common external changes immediately before commit. **There is still a narrow race between the final check and rename with noncooperating external editors.** No automatic filesystem compare-and-swap is claimed.
- Atomic replacement creates a new inode. Extended attributes, ACLs, resource forks, original ownership, and file-change history are not preserved. Use ordinary development text files, not documents needing those metadata guarantees.
- This is **not an OS sandbox against a malicious local process concurrently swapping path components**. Containment is checked on the laptop with symlink rejection, canonical path checks, and no-follow file opens. Do not let hostile local users/processes mutate the shared directory tree while serving it. Stronger adversarial guarantees require native descriptor-relative operations or OS isolation.
- No arbitrary shell commands, filesystem-wide discovery, file deletion, automatic folder creation, or OAuth account management.

## Useful errors

| Code | Meaning/action |
| --- | --- |
| `LAPTOP_UNAVAILABLE` | Check laptop power/network, local MCP process, ngrok, and configured URL. |
| `LAPTOP_TIMEOUT` | Laptop did not respond before the deadline. **Read before retrying an edit:** it may already have completed. |
| `CONNECTION_REJECTED` | Check the tunnel Host/Origin configuration and any upstream access restrictions. |
| `ALREADY_EXISTS` | Creation refused to overwrite a path. Read it and use `edit_text_file` instead. |
| `NOT_FOUND` | The relative file/folder does not exist. |
| `FORBIDDEN_PATH` | Traversal, symlink, hard link, or changed/outside root. |
| `CONFLICT` | The file changed. Read again and reconsider the edit. |
| `EDIT_MISMATCH` | Replacement text must match exactly once. |
| `FILE_TOO_LARGE` | Over the server's size limit (default 200 MiB to read, 50 MiB to write). The laptop owner can raise the read limit with `--max-file-mb`. |
| `NOT_TEXT` | Not UTF-8 text. For PDF, Office and CSV files use `read_document`. |
| `UNSUPPORTED_FORMAT` | `read_document` doesn't read this extension (or it is legacy `.doc`/`.xls`/`.ppt`). |
| `TYPE_MISMATCH` | The content doesn't match the extension (for example a renamed file). |
| `PARSE_FAILED` / `ENCRYPTED_DOCUMENT` | The document is corrupt, or password-protected. |
| `TOO_COMPLEX` | The document hit the reader's time or memory limit. |
| `INVALID_ARGUMENT` | A bad line range: `startLine` past the end, or `endLine` before `startLine`. |
| `PERMISSION_DENIED` | Check Unix permissions and macOS Files and Folders privacy permission for your terminal. |

**The laptop, local MCP server, and ngrok agent all need to remain running for remote access.** Sleeping the Mac or stopping either process disconnects Laptop. The application must keep EFS independent, as described in the integration guide.

## Verification

```bash
npm run check
npm run build
npm test
npm audit --omit=dev
```

The tests use disposable roots and real HTTP MCP clients, not LLM calls. See [verification record](docs/VERIFICATION.md) for what was actually run and what requires the deployed application.
