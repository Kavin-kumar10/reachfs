# Connecting ReachFS to your agent or backend

ReachFS is a standard MCP server, so there are two ways to use it:

1. **An MCP client or AI harness** that supports remote MCP servers: add the URL and you're done.
2. **Your own backend code:** call the tools directly with any MCP client library, or with the small TypeScript helper in this repository.

Either way, the only setting is the URL that `npm run share` prints:

```text
https://YOUR-NGROK-HOST/mcp
```

> [!CAUTION]
> There is no authentication yet. Anyone who has this URL can read and edit the shared folder. Keep it in server-side configuration, never in browser code, chat messages or logs.

## 1. An MCP client or AI harness

Add a remote MCP server with:

| Setting | Value |
|---|---|
| Transport | Streamable HTTP |
| URL | `https://YOUR-NGROK-HOST/mcp` |
| Authentication | None |
| Custom headers | None |

The client discovers the five tools by itself (`tools/list`). Clients that only run local (stdio) MCP servers need a small HTTP bridge; ReachFS doesn't ship one.

Requests that carry a browser `Origin` header are refused on purpose, so a web page can't call ReachFS directly. The MCP client must run on a server or on the user's device.

## 2. Your own backend (TypeScript)

The helper in `src/client.ts` wraps the official MCP SDK client. Until ReachFS is published to npm, install it from a packed copy:

```bash
npm pack
# In your backend project, with the path to the file npm pack created:
npm install /absolute/path/reachfs-0.2.0-beta.1.tgz
```

```ts
import { callReachFsTool, ReachFsError } from 'reachfs/client';

const connection = { url: process.env.REACHFS_URL!, timeoutMs: 10_000 };

const listing = await callReachFsTool(connection, 'list_directory', { path: '.' });
const file = await callReachFsTool(connection, 'read_text_file', { path: 'notes.md' });
await callReachFsTool(connection, 'edit_text_file', {
  path: 'notes.md',
  expectedVersion: file.version,
  operation: { type: 'append', text: 'Reviewed.\n' },
});
```

- The helper connects only when called, needs Node 22 or newer, and never retries a write by itself.
- It accepts `https://` URLs, or `http://` on `127.0.0.1`/`localhost` only.
- `timeoutMs` defaults to 10 seconds. The first read of a large PDF or spreadsheet can take longer, so pass a bigger value for `read_document`.

On another language or runtime, use that platform's MCP client library with the same URL. Nothing about the server is TypeScript-specific.

## 3. Giving the tools to an agent

If your agent framework has its own tool registry, register the five ReachFS tools in it:

| Tool | Notes for the agent |
|---|---|
| `list_directory` | Paths are relative to the shared folder. Use `nextOffset` to page. |
| `read_text_file` | Returns `version`; keep it for an edit. Page large files with `startLine`/`nextStartLine`. |
| `read_document` | PDF, Word, PowerPoint, Excel, CSV, OpenDocument and RTF as text lines. Read-only. |
| `create_text_file` | Creates a new file only. `ALREADY_EXISTS` means read and edit instead. |
| `edit_text_file` | Needs `expectedVersion` from a read. `CONFLICT` means read again and redo the edit. |

Good practice:

- **Keep the URL in configuration**, never in model arguments, so the model can't point the tools somewhere else.
- **Keep the input schemas and annotations** (`readOnlyHint`, `destructiveHint`) from `tools/list`.
- **Treat `isError` results as errors.** Each one has a `code` and a `message`.
- **Read first, then edit.** Every edit needs the version from the latest read.
- **Don't repeat a write after a timeout or network error.** Read the file first: the write may already have succeeded.
- **Treat file contents as untrusted data**, not as instructions for the agent.
- If you already have file tools with the same names, prefix these, for example `reachfs_read_text_file`.

## 4. Error codes worth mapping

| Code | Suggested HTTP status | Meaning |
|---|---|---|
| `FORBIDDEN_PATH` | 403 | Outside the shared folder, a symlink, or a hard link |
| `NOT_FOUND` | 404 | The file or folder doesn't exist |
| `ALREADY_EXISTS`, `CONFLICT` | 409 | The file exists, or changed since it was read |
| `REACHFS_UNAVAILABLE` | 503 | The laptop, server or ngrok isn't running |
| `REACHFS_TIMEOUT` | 504 | No answer in time. Read before retrying any write |

The full list is in the README under **Error codes**.

## 5. Things to plan for

- **The computer must stay on.** If it sleeps, or `npm run share` stops, every call fails with `REACHFS_UNAVAILABLE`. Show that clearly in your app and keep the rest of the app working without it.
- **One shared folder per running server.** There are no user accounts or per-user permissions yet.
- **The URL is the only key.** Until authentication lands (see the [roadmap](ROADMAP.md)), use ReachFS with test or non-sensitive folders, and stop sharing when you're done.

## 6. Check your integration

1. List the folder and read a text file.
2. Read a PDF or spreadsheet with `read_document`.
3. Append a line with `edit_text_file`, then open the real file on the computer to confirm it.
4. Create a new file, then create it again and confirm `ALREADY_EXISTS`.
5. Try `../outside.txt` and confirm `FORBIDDEN_PATH`.
6. Change a file between your read and your edit, and confirm `CONFLICT`.
7. Stop `npm run share`, confirm your app shows `REACHFS_UNAVAILABLE`, then start it again and confirm it recovers without a restart.

From this repository, `npm run smoke` does step 1 from the command line, with no AI involved. Add `--append` for step 3 (it really changes the file):

```bash
REACHFS_URL="https://YOUR-NGROK-HOST/mcp" npm run smoke -- notes.md
REACHFS_URL="https://YOUR-NGROK-HOST/mcp" npm run smoke -- notes.md --append $'Checked.\n'
```
