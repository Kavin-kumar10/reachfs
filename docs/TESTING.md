# Testing

```bash
npm run check          # TypeScript type-check
npm test               # builds, then runs the whole suite
npm audit --omit=dev   # known vulnerabilities in runtime dependencies
```

The tests use Node's built-in test runner. Each test gets a throwaway folder, talks to a real ReachFS server over real HTTP with the official MCP client, and checks the actual files on disk. No AI model and no network access are needed.

## What the 58 tests cover

| File | Tests | What it checks |
|---|---|---|
| `test/filesystem.test.ts` | 20 | Listing and paging; reading whole files and line ranges; append and exact-replace edits that keep line endings, BOM, Unicode and permissions; version conflicts and simultaneous edits; creating files without overwriting; size limits; refusing `..`, absolute paths, symlinks, hard links, binary files and a replaced shared folder |
| `test/mcp.test.ts` | 17 | The five tools over HTTP; Host and Origin checks (including ngrok's rewritten Host); `/health`; malformed, oversized and chunked requests; the backend client's handling of a stopped server, an ngrok 502 and a stalled write (a timeout, with no retry) |
| `test/documents.test.ts` | 9 | PDF, Word, PowerPoint, Excel, OpenDocument, CSV and TSV fixtures read as text lines with page, slide and sheet sections; paging; legacy and renamed files refused; caching by version |
| `test/launcher.test.ts` | 9 | `npm run share`: help, folders with spaces, argument and setting precedence, the public URL block, Ctrl+C clean-up, missing or failing ngrok, busy ports. A fake ngrok makes these repeatable; the MCP requests are real |
| `test/platform.test.ts` | 3 | Windows rules (reserved names, NTFS streams, trailing dots), retrying while another program holds a file, and the fallback for drives without hard links |

## Where it has been run

| Platform | Result |
|---|---|
| macOS, Node 22.14, 22.23 and 24 | All 58 pass |
| Linux | Not yet run |
| Windows | Not yet run. Tests that need symlinks, Unix permissions or the Unix fake ngrok skip themselves there |

## Checking by hand

With the server running (`npm run share -- /path/to/folder`), these call the tools directly, with no AI involved:

```bash
npm run smoke -- notes.md
REACHFS_URL="https://YOUR-NGROK-HOST/mcp" npm run smoke -- notes.md
```

The first goes to the local server, the second through ngrok. For end-to-end checks with an AI client, see the checklist in [INTEGRATION.md](INTEGRATION.md#6-check-your-integration).
