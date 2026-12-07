<p align="center">
  <img src="assets/reachfs-logo.svg" width="140" alt="ReachFS logo">
</p>

<h1 align="center">
ReachFS
</h1>
<h2 align="center">Give any AI safe access to one folder on your computer, from anywhere</h2>

<div align="center">

![Status](https://img.shields.io/badge/status-beta-FACC15?style=flat)
![Version](https://img.shields.io/badge/version-0.2.0--beta.1-111111?style=flat)
![Node](https://img.shields.io/badge/node-%3E%3D22-111111?style=flat&logo=node.js&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-Streamable%20HTTP-111111?style=flat)
![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Linux%20%7C%20Windows%20(beta)-111111?style=flat)
![License](https://img.shields.io/badge/license-MIT-111111?style=flat)

</div>

> [!WARNING]
> **ReachFS is in beta (0.2.0-beta.1).** Commands, settings and tool behavior may still change between releases, and Windows support has not yet been tested on a Windows machine. Try it with a test folder first, and don't rely on it for important work yet.

> [!CAUTION]
> **No authentication yet.** Anyone who has your public URL can list, read, create and edit files in the shared folder.
>
> - **Never show your ngrok URL in public.** Don't post it in issues, chats, screenshots, screen shares or recordings. Treat it like a password: paste it only into your own AI client or backend.
> - Share only a folder you are happy to expose, such as a demo folder.
> - Stop the server (**Ctrl+C**) when you are done. Your ngrok URL usually stays the same between runs (free accounts get one fixed domain), so a URL that leaked once keeps working whenever you share again.

&nbsp;

ReachFS is an [MCP](https://modelcontextprotocol.io) server that shares **one folder** on your laptop with an AI that runs somewhere else: a web chat, a deployed backend, or an agent you reach from your phone. You run one command, and you get a public HTTPS URL. The AI lists, reads and edits the files in place. Nothing is uploaded or copied to the cloud, and nothing outside that folder can be reached.

ReachFS reads plain text **and documents**: PDF, Word, PowerPoint, Excel, CSV and OpenDocument files come back as clean text lines, page by page or sheet by sheet.

Use ReachFS to:

- Let a web or cloud AI work with files on your laptop without uploading them.
- Reach your laptop's files from your phone while you are away from your desk.
- Give a deployed app or agent a safe, scoped, versioned way to read and edit a local folder.

&nbsp;

```mermaid
flowchart LR
    AI[Any AI or backend<br/>web, cloud, phone] -->|HTTPS| Tunnel[ngrok URL]
    Tunnel -->|Loopback only| Server[ReachFS server<br/>on your laptop]
    Server --> Root[One shared folder]
    Server -. blocked .-> Rest[Everything else on the laptop]
```

&nbsp;

## Quick start

Four steps, about five minutes. You need a terminal and a free ngrok account.

### Prerequisites

| You need | How to get it | Check it |
|---|---|---|
| **Node.js 22 or newer** | [nodejs.org](https://nodejs.org) (LTS), or `brew install node` on a Mac, or `winget install OpenJS.NodeJS.LTS` on Windows | `node --version` |
| **ngrok** | [ngrok.com/download](https://ngrok.com/download), or `brew install ngrok/ngrok/ngrok` on a Mac, or `winget install ngrok.ngrok` on Windows | `ngrok version` |
| **A free ngrok account** | Sign up at [dashboard.ngrok.com](https://dashboard.ngrok.com/signup) and copy your **authtoken** | |
| **A folder to share** | Start with an empty test folder, not your home folder | |

### 1. Connect ngrok to your account (once)

```bash
ngrok config add-authtoken YOUR_NGROK_AUTHTOKEN
```

### 2. Download ReachFS and install it

```bash
git clone https://github.com/Kavin-kumar10/reachfs.git
cd reachfs
npm ci
```

### 3. Share a folder

```bash
npm run share -- "/path/to/your/folder"
```

On Windows, use a path such as `"C:\Users\you\Documents\Shared"`. Keep the terminal open. You will see:

```text
[mcp] Shared folder: /path/to/your/folder
[mcp] Local MCP: http://127.0.0.1:3333/mcp
[ngrok] info: started tunnel

========================================================================
  ReachFS is live. Add this URL to your AI client as a remote MCP server:

  Public MCP: https://YOUR-NGROK-HOST/mcp

  Health check: https://YOUR-NGROK-HOST/health
  Keep this URL private: anyone who has it can read and edit your files.
  Keep this terminal open. Press Ctrl+C to stop both.
========================================================================
```

The **Public MCP** line is the one to copy. In a terminal it is shown in bold green inside a yellow frame, so it stands out from ngrok's own log lines.

### 4. Connect your AI

Add the **Public MCP** URL to your AI client or backend as a remote MCP server:

| Setting | Value |
|---|---|
| Transport | Streamable HTTP |
| URL | `https://YOUR-NGROK-HOST/mcp` |
| Authentication | None |

To check that it is reachable, open `https://YOUR-NGROK-HOST/health` in a browser. It should show `"status":"ok"`.

Done. Ask your AI to *"list the files in my shared folder"*. Press **Ctrl+C** to stop sharing.

&nbsp;

## What the AI can do

| Tool | What it does |
|---|---|
| `list_directory` | Lists a folder, in pages |
| `read_text_file` | Reads a text file, whole or line by line, and returns its version |
| `read_document` | Reads PDF, Word, PowerPoint, Excel, CSV and OpenDocument files as text lines |
| `create_text_file` | Creates a **new** text file; never overwrites |
| `edit_text_file` | Appends to or replaces exact text in a file it has read; refuses if the file changed since |

There is no delete, no shell commands and no access outside the shared folder.

## Why ReachFS?

- **One folder only.** Every path is checked against the shared folder. `..`, absolute paths, symlinks and hard links are refused.
- **Safe edits.** Each read returns a SHA-256 version. An edit must include it, so the AI can't overwrite changes it hasn't seen. Writes are atomic: a file is never left half written.
- **Documents, not just text.** PDF pages, slides and spreadsheet rows come back as clean text with section markers, parsed offline in an isolated worker with time and memory limits.
- **Large files in pages.** Files up to 200 MiB are read in pages of lines, so a 20,000-line log or a long PDF works.
- **No cloud copy.** Files stay on your laptop. The server only listens on `127.0.0.1`; ngrok carries the traffic.
- **Works with any MCP client.** Standard Streamable HTTP, no SDK lock-in.

## ReachFS vs. other ways to reach your files

| | Desktop AI apps (local MCP) | Uploading files to a chat | **ReachFS** |
|---|---|---|---|
| **AI runs on** | Your laptop only | The cloud | Anywhere: web, cloud, phone, your own backend |
| **Files leave your laptop** | No | Yes, copied | No, read in place |
| **Edits land in the real file** | Yes | No | Yes, versioned and atomic |
| **Scope** | Whatever you configure | The files you upload | One folder, enforced |
| **Works for your own app's backend** | No | No | Yes |

&nbsp;

## Documentation

<details>
<summary><b>Platforms and beta status</b></summary>

**Version 0.2.0-beta.1.** Interfaces may still change, and there is no authentication yet.

| Platform | Status |
| --- | --- |
| macOS | Supported. Developed and tested on Node 22.14, 22.23 and 24. |
| Linux | Expected to work (same POSIX file APIs as macOS); not yet tested on Linux itself. |
| Windows | **Beta.** Windows-specific handling is implemented and unit-tested, but the suite has not yet been run on a Windows machine. |

What is different on Windows:

- An edit can be refused for a moment when another program (editor, antivirus, OneDrive, search indexer) has the file open. The server retries for about 1.5 seconds, then returns `FILE_BUSY`; the file is left unchanged.
- On drives without hard links (FAT32/exFAT USB drives, some network shares), new files are created with an exclusive create instead. It still never overwrites, but another program could briefly see a partly written new file.
- Names Windows treats specially are refused with `FORBIDDEN_PATH`: `name:stream` (NTFS alternate data streams), device names such as `CON` or `nul.txt`, names ending in a dot or space, and `< > " | ? *`.
- Opening without following links (`O_NOFOLLOW`) is not available on Windows. Symlinks and junctions are still refused by the path check before every open, but the window for a local process to swap one in is wider. Don't share a folder that untrusted local users can write to.
- Unix permission bits don't exist; only the read-only flag is kept on edit.
- Tests that need symlinks (admin rights or Developer Mode) or Unix permissions skip themselves, and the launcher tests (which use a Unix fake ngrok) skip on Windows.

</details>

<details>
<summary><b>Share options: port, size limit, <code>.env</code>, global command</b></summary>

`npm run share` takes the folder as an argument, or uses `REACHFS_ROOT` from the project's `.env` if you leave it out. Relative paths resolve from your current folder. Quote paths that contain spaces.

If port 3333 is busy, pick another:

```bash
npm run share -- "$HOME/Projects" --port 3334
```

To read files larger than 200 MiB:

```bash
npm run share -- "$HOME/Projects" --max-file-mb 500
```

The launcher prints the local and public URLs, streams ngrok's output into the same terminal, and stops both on **Ctrl+C**. It uses the bundled `ngrok.yml` traffic policy automatically. If ngrok fails, it shuts down the local server and exits with an error. It never kills another process to take a busy port.

To run it as a command from any folder, link the built package once:

```bash
npm run build
npm link
reachfs "$HOME/Projects"
```

The package is not yet published to npm. It installs two commands: `reachfs` (server plus ngrok) and `reachfs-server` (local server only, for a manual tunnel). Until it is published, run them from this folder or after `npm link`.

</details>

<details>
<summary><b>Manual setup with two terminals</b></summary>

**1. Install, build and test**

```bash
npm ci
npm run build
npm test
```

**2. Choose the shared folder.** Create `.env` only if it doesn't exist yet:

```bash
test -e .env || cp .env.example .env
chmod 600 .env
```

Set the absolute folder path in `.env`:

```dotenv
REACHFS_ROOT=/absolute/path/to/shared/folder
REACHFS_PORT=3333
```

Only that folder is exposed. A symlink used as the root is resolved once at startup; symlinks beneath it cannot be opened. Settings from before the rename (`LAPTOP_SHARED_ROOT`, `LAPTOP_MCP_PORT`, `LAPTOP_MCP_TOKEN` and so on) are no longer read: use the `REACHFS_*` names.

**3. Start the server**

```bash
npm start
```

It prints `ReachFS ready at http://127.0.0.1:3333/mcp`. Exported environment variables take precedence over `.env`, and CLI flags are also accepted: `npm start -- --root "$HOME/Projects" --port 3333`. Don't run `npm start` and `npm run share` on the same port at once.

**4. Check it locally, with no LLM**

```bash
npm run smoke -- notes.md
npm run smoke -- notes.md --append $'Reviewed the deployment plan\n'
npm run smoke -- new-notes.md --create $'# New notes\nCreated through MCP.\n'
```

The second command **edits the real file**: it reads its version, appends once and reads it back.

**5. Start ngrok** in another terminal, from this repository:

```bash
ngrok http http://127.0.0.1:3333 --traffic-policy-file ./ngrok.yml --inspect=false
```

The traffic policy rewrites the upstream Host to `127.0.0.1`, which the server requires. `--inspect=false` turns off ngrok's local request inspector. Add `/mcp` to the forwarding address and check it:

```bash
REACHFS_URL="https://YOUR-NGROK-HOST/mcp" npm run smoke -- notes.md
```

For a stable address, use a domain from your ngrok account with `--url https://YOUR-NGROK-HOST`.

</details>

<details>
<summary><b>Connect your own backend</b></summary>

In the backend's environment:

```dotenv
REACHFS_URL=https://YOUR-NGROK-HOST/mcp
```

No authentication headers are needed. Requests that carry a browser `Origin` are refused on purpose: your backend makes the MCP calls, not the browser. Loopback binding, Host/Origin checks and folder containment stay on; they are not user authentication.

A TypeScript helper is in `src/client.ts`. To use it in another Node (ESM) app without publishing:

```bash
npm pack
# In the backend repository:
npm install /absolute/path/reachfs-0.2.0-beta.1.tgz
```

```ts
import { callReachFsTool } from 'reachfs/client';
```

The helper connects only when called, has a 10-second overall deadline, and never retries a failed or uncertain write. See the [integration guide](docs/INTEGRATION.md).

</details>

<details>
<summary><b>Tool reference</b></summary>

| Tool | Arguments | Result |
| --- | --- | --- |
| `list_directory` | `path="."`, `offset=0`, `limit=200` (max 500) | Entries with relative paths and types; `nextOffset` or `null` |
| `read_text_file` | `path`, optional `startLine`, `endLine`, `maxChars` | `text`, `bytes`, `version` (`sha256:…`), `totalLines`, `startLine`, `endLine`, `nextStartLine` (or `null`), `truncated` |
| `read_document` | `path`, optional `startLine`, `endLine`, `maxChars` | Document text as lines, the same paging fields, `sections`, `metadata`, `format`, `version` |
| `create_text_file` | `path`, `content` | `written: true`, `version`, `bytes`; rejects existing paths |
| `edit_text_file` | `path`, `expectedVersion`, `operation` | `written: true`, new `version`, `bytes` |

Append:

```json
{"type":"append","text":"Reviewed the deployment plan\n"}
```

Replace one unique exact match:

```json
{"type":"replace","oldText":"status: pending","newText":"status: reviewed"}
```

**Reading line by line.** Both read tools count lines from 1. Pass `startLine`/`endLine` for a range, then continue from `nextStartLine` until it is `null`. One call returns at most `maxChars` characters (default 100,000; at most 1,000,000). Without a range, `read_text_file` returns the exact text whenever it fits in 1,000,000 characters. The `version` always covers the whole file, so a ranged read can be followed by an edit.

**Editing.** Read the file first and pass the returned version as `expectedVersion`. `create_text_file` needs a relative `path` and the full `content`; the parent folder must exist, and it never overwrites. Newlines are explicit: append exactly the text you want. Every tool returns MCP text content and `structuredContent`; errors set `isError: true` with a `code` and `message`.

</details>

<details>
<summary><b>Documents: PDF, Word, PowerPoint, Excel, CSV</b></summary>

`read_document` reads `.pdf`, `.docx`, `.pptx`, `.xlsx`, `.xlsm`, `.odt`, `.odp`, `.ods`, `.rtf`, `.csv` and `.tsv` as plain-text lines. It is read-only.

```text
=== Page 1 ===                     PDF pages
=== Slide 2 ===                    PowerPoint / OpenDocument slides (speaker notes follow as "Notes: …")
=== Sheet: Budget ===              Excel / ODS / CSV sheets
[row 5] North | 120 | on track     one spreadsheet row per line ("|" in a cell is "\|", a line break "\n")
```

`sections` lists where each page, slide, sheet or (for Word/ODT) heading starts, so a client can jump straight to it. Old binary `.doc`, `.xls` and `.ppt` files are refused with `UNSUPPORTED_FORMAT`; save them in the newer format. Scanned PDFs without a text layer return little or no text (no OCR).

Documents are parsed by [officeparser](https://www.npmjs.com/package/officeparser) in a separate worker thread with its own memory limit and a deadline (60 s plus 2 s per MiB, at most 10 minutes), so a corrupt or hostile file fails with an error instead of stopping the server. Parsing is fully offline. Parsed text is cached per file version, so paging through a large document parses it once. The first read of a large document can take longer than the backend helper's default 10-second deadline; pass a larger `timeoutMs` for those.

</details>

<details>
<summary><b>Limits and behavior</b></summary>

- One process and one shared folder, with no authentication or per-user access control.
- **File size:** files up to **200 MiB** can be read and create/edit can produce files up to **50 MiB**. Raise the read limit with `--max-file-mb 500` or `REACHFS_MAX_FILE_MB=500` (writes stay at most 50 MiB). Large files are returned in pages of lines.
- Text tools handle UTF-8 text only; binary files are refused (use `read_document` for documents). One HTTP request can be at most **4 MiB**, which also bounds how much text one create or edit call can send.
- Relative paths only. Absolute paths, `..`, symlinks beneath the root, hard-linked files and special files are refused. Symlinks appear in listings but cannot be opened.
- Directory pages use filesystem order. Restart paging if the folder changes while browsing.
- Edits keep other content, an existing UTF-8 BOM, line endings and ordinary Unix permission bits. The new content is flushed to disk before an atomic rename; success is returned only after the rename succeeds.
- New files are fully written before they appear (through an exclusive hard link), never overwrite an existing path, and get mode `0600`. Parent folders are not created automatically.
- Edits through this server are serialized per path. Versions and inode checks catch most outside changes just before commit, but **a narrow race remains between the final check and the rename** if another program edits the file at that moment.
- Atomic replacement creates a new inode, so extended attributes, ACLs, resource forks, original ownership and file history are not kept.
- This is **not an OS sandbox against a malicious local process** swapping path components while the server runs. Don't let untrusted local users change the shared folder while it is shared.
- No shell commands, no search outside the folder, no deleting files, no creating folders.
- **The laptop, the server and ngrok must all keep running.** If the laptop sleeps, the AI loses access.

</details>

<details>
<summary><b>Error codes</b></summary>

| Code | Meaning and what to do |
| --- | --- |
| `REACHFS_UNAVAILABLE` | Check the laptop's power and network, the server, ngrok and the URL. |
| `REACHFS_TIMEOUT` | No answer before the deadline. **Read before retrying an edit:** it may already have succeeded. |
| `CONNECTION_REJECTED` | Check the tunnel's Host/Origin setup and any upstream access rules. |
| `ALREADY_EXISTS` | Creation refused to overwrite. Read the file and use `edit_text_file`. |
| `NOT_FOUND` | The file or folder does not exist. |
| `FORBIDDEN_PATH` | `..`, a symlink, a hard link, or a path outside the shared folder. |
| `CONFLICT` | The file changed. Read it again and reconsider the edit. |
| `FILE_BUSY` | Windows: another program has the file open. Close it and retry; nothing was changed. |
| `EDIT_MISMATCH` | The text to replace must match exactly once. |
| `FILE_TOO_LARGE` | Over the size limit (default 200 MiB to read, 50 MiB to write). Raise the read limit with `--max-file-mb`. |
| `NOT_TEXT` | Not UTF-8 text. For PDF, Office and CSV files use `read_document`. |
| `UNSUPPORTED_FORMAT` | `read_document` doesn't read this type (or it is legacy `.doc`/`.xls`/`.ppt`). |
| `TYPE_MISMATCH` | The content doesn't match the extension (for example a renamed file). |
| `PARSE_FAILED` / `ENCRYPTED_DOCUMENT` | The document is corrupt or password-protected. |
| `TOO_COMPLEX` | The document hit the reader's time or memory limit. |
| `INVALID_ARGUMENT` | A bad line range: `startLine` past the end, or `endLine` before `startLine`. |
| `PERMISSION_DENIED` | Check the file's permissions (on macOS, also the Files and Folders privacy setting for your terminal). |

</details>

&nbsp;

## Development

```bash
npm run check
npm run build
npm test
npm audit --omit=dev
```

The tests use throwaway folders and real HTTP MCP clients, with no LLM calls. More detail:

- [Integration guide](docs/INTEGRATION.md): connecting ReachFS to your own agent or backend
- [Testing](docs/TESTING.md): what the 58 tests cover, and where they have been run
- [Roadmap](docs/ROADMAP.md): security, deployed environments and more file tools
- [Architecture](docs/architecture.html): a one-page diagram (download it and open it in a browser)

## Roadmap

- [x] Read, create and edit text files with versioned, atomic writes
- [x] Read PDF, Word, PowerPoint, Excel, CSV and OpenDocument files
- [x] Line-by-line paging for large files
- [x] Windows support (beta)
- [ ] Access tokens, read-only mode, expiring links and an audit log
- [ ] Run inside deployed dev and staging servers (read-only on production)
- [ ] More file tools: search, folders, move, copy, delete to trash
- [ ] Create and edit Word and Excel files
- [ ] Publish to npm as a single `npx` command

Details are in the [roadmap](docs/ROADMAP.md).

## License

[MIT](LICENSE)
