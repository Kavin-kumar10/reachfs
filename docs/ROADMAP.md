# ReachFS roadmap

ReachFS is in beta. This page lists what comes next, then the research behind the plan.

## Next up

### 1. Make it secure enough for real work

- **Access tokens** on the share link, so only your own agent or backend can use it
- **Read-only mode** (`--read-only`), for when the AI should look but not touch
- **Expiring links** that stop sharing by themselves after a set time
- **An audit log** of every file the AI read or changed, kept on your computer
- **OAuth sign-in**, which web AI clients use for remote MCP servers
- **Private networking** options, so a server can be reached without a public URL

### 2. Run inside deployed environments

Run ReachFS on a dev or staging server (for example an EC2 instance), pointed at one project or logs folder, so an agent can:

- read live logs and find errors without anyone signing in to the server
- check configuration files
- fix code on a dev server, with hot reload showing the change straight away
- stay **read-only on production**: look and explain, never change

### 3. More file tools

File info, folder tree, search, create folders, move, copy and delete (to the trash, off by default), plus creating and updating Word and Excel files. The details are below.

---

# Research notes: full file capabilities

*Research date: 5 December 2026. Package versions and licenses were checked on the npm registry on that date.*

> **Status (5 Dec 2026):** reading is implemented. `read_document` reads PDF, DOCX, PPTX, XLSX/XLSM, ODT/ODP/ODS, RTF, CSV and TSV as line-numbered text through **officeparser 8.9.0** (chosen after the Phase 0 trial: one MIT library, no audit findings, offline with `allowRemoteAssets: false`). Both read tools page by line, and limits rose to 200 MiB read / 50 MiB write (configurable). Not yet done: images, OCR, content search, document writing, and the rest of Phases 1, 3 and 4.

## 1. Decision: extend this codebase, borrow from open source

**Recommendation: keep building on this repository.** Reuse the *design* (and, where it fits, MIT-licensed code, with attribution) of the official MCP filesystem server for the general file tools. Add document support with permissive-license npm libraries. **Do not fork** the official server or wrap a Python document server.

### What is available

| Option | What it offers | Why not use it as the base |
|---|---|---|
| **Official `@modelcontextprotocol/server-filesystem`** (v2.4.1, MIT) | 14 tools: read text/media/multiple, write, append, edit (diff, dry run), create directory, list (with sizes), tree, glob search, move, copy, file info. Now has a Streamable HTTP mode too. | • **No document parsing:** PDF/Word/Excel only come back as base64 bytes, which an AI can't read.<br>• **Weaker write safety than ours:** `write_file` overwrites in place and "is not crash-atomic"; edits have no version check, so they can overwrite someone else's change; access checks are by path, and its own README warns that writing a hard-linked file changes it at every name.<br>• **No delete-file tool.**<br>• Built for a local or stdio first setup (multiple allowed folders, Roots). Built on the new SDK v2 packages with Node 24, a different stack from ours.<br>• Forking means owning a large outside codebase and merging its upstream changes forever. |
| **MarkItDown MCP servers** (Microsoft's MarkItDown, Python) | Converts PDF, Word, Excel, PowerPoint, HTML and more to Markdown. | **Read-only.** Needs a **Python runtime** next to Node, which breaks our "one `npm run share` command" install. No safety layer. Fine as an *optional* add-on later, not as the base. |
| **Community Node document MCP servers** (e.g. `mcp-office-parser`, `pdf-ppt-mcp`, ParseFlow) | Various combinations of PDF, DOCX, XLSX and PPTX reading. | Small projects; some ship "use at your own risk" notes, and maintenance is unclear. Our server would still need its own safety layer. Good for ideas, not for building on. |
| **This repository** | Safety rules enforced on every path (no symlinks, hard links or special files), version-checked atomic edits, create without overwrite, hardened remote HTTP endpoint, backend client, 58 tests. | Missing the formats and tools listed below. **These are additions to the code, not a redesign.** |

**Why extending wins:** what we sell is *safe access for remote AI*. The official server is weaker on exactly that (overwrite in place, no version checks) and has none of the document formats. Its tool list is still useful: it shows which tools users expect, so we should match its tool names and behaviour where reasonable, so AI models already know how to use them.

## 2. Target tool set

`✅` = exists today · `🆕` = new · `🔁` = existing tool gets more options

### Browse and find
| Tool | Purpose | Notes |
|---|---|---|
| ✅🔁 `list_directory` | List a folder | Add `size`, `modified` and a detected `kind` (text/pdf/docx/xlsx/pptx/image/other) for each entry. |
| 🆕 `directory_tree` | Recursive tree | `depth` and `excludePatterns`, with a hard limit on entries (official server: 100,000). |
| 🆕 `search_files` | Find files by name (glob) | Same rules as the official server: case-sensitive glob, skips `node_modules` etc. |
| 🆕 `search_content` | Search *inside* files | Text files first, then extracted document text. Results are paged. |
| 🆕 `get_file_info` | Size, times, type, permissions, current `version` | Never returns absolute paths. |

### Read
| Tool | Purpose | Notes |
|---|---|---|
| ✅🔁 `read_text_file` | UTF-8 text | Add `startLine`/`endLine` and keep returning `version`. |
| 🆕 `read_document` | **PDF, DOCX, PPTX, ODT/ODP, RTF, EPUB, HTML → Markdown** | Options: `pages` (PDF), `slides` (PPTX), `maxChars` with continuation. Returns `markdown`, `metadata` (pages, title, author), `version`. |
| 🆕 `read_spreadsheet` | **XLSX, XLS, ODS, CSV → structured data** | `sheet`, `range` (e.g. `A1:F200`), `maxRows`. Returns sheet names, headers and a row grid, or Markdown tables. |
| 🆕 `read_image` | PNG/JPEG/GIF/WebP → MCP image block, so a vision model can see it | Separate size limit. OCR is a later optional step. |
| 🆕 `read_multiple_files` | Several reads in one call | A failure on one file doesn't stop the others (as in the official server). |

### Create and change
| Tool | Purpose | Notes |
|---|---|---|
| ✅ `create_text_file` | New text file, never overwrites | Unchanged. |
| ✅🔁 `edit_text_file` | Version-checked append/replace | Add **several edits in one call** and **`dryRun` with a diff**, ideas taken from the official `edit_file`. |
| 🆕 `write_text_file` | Replace the whole content | **Requires `expectedVersion`**, so it is never a blind overwrite. Atomic replace, like today's edit. |
| 🆕 `create_directory` | New folder | `recursive` option. Creating a folder that already exists does nothing. |
| 🆕 `move_file` / `copy_file` | Rename, move, copy | Never overwrite the destination. Both ends checked with `checkedPath`. A moved file must match `expectedVersion`. |
| 🆕 `delete_file` | Delete a file | **Requires `expectedVersion`.** Default: move into a `.reachfs-trash/` folder inside the shared root so it can be undone. Permanent delete only behind a server flag. Folders: empty only, or `recursive` behind a flag. |
| 🆕 `create_document` | New **DOCX** (from Markdown), **XLSX** (from rows/sheets), **PDF** (from Markdown/text) | Never overwrites. |
| 🆕 `update_spreadsheet` | Set cells / append rows in XLSX or CSV | Requires `expectedVersion`. Atomic replace. Warn that complex features (macros, pivots, charts) may not be preserved, and refuse `.xlsm`. |
| 🆕 `edit_document` *(later)* | Find/replace text in DOCX | Changes text inside the existing file instead of rebuilding it from Markdown, to keep formatting. Requires `expectedVersion`. Phase 4. |

**Deliberately out of scope:** running programs, macros or scripts; converting between formats by launching LibreOffice; editing existing PDFs in place (PDF isn't designed for editing; create a new PDF instead).

## 3. Library choices

All permissive licenses (MIT/BSD/Apache-2.0), so commercial sale is fine. Details from the npm registry on 5 Dec 2026.

| Need | Primary choice | Fallback / notes |
|---|---|---|
| Detect real file type | **`file-type`** 22.3.0 (MIT): reads the first bytes of the file | Plus the extension. Refuse when the two disagree, e.g. an `.exe` renamed to `.pdf`. |
| Read many office formats in one library | **`officeparser`** 8.9.0 (MIT), updated Nov 2026. Reads docx, pptx, xlsx, odt, odp, ods, pdf, rtf, csv, html, epub. Uses `pdfjs-dist`; `tesseract.js` is an optional dependency for OCR. | Our audit showed **no known vulnerabilities**. A short trial (Phase 0) checks output quality. |
| PDF page-by-page text | **`unpdf`** 2.2.3 (MIT, Nov 2026), built on pdf.js | For `pages` ranges and metadata, if officeparser's PDF output is weak. |
| DOCX → good Markdown (headings, lists, tables) | **`mammoth`** 1.13.0 (BSD-2) → HTML → **`turndown`** 7.2.5 (MIT) → Markdown | Use for DOCX if officeparser loses structure. |
| Create DOCX | **`docx`** 9.16.2 (MIT, Nov 2026) | Markdown → docx through a small converter we write. |
| Spreadsheets read/write | **SheetJS Community Edition, installed from SheetJS's own CDN** (the npm `xlsx` package is stuck at 0.18.5) | ⚠️ **Do not install `xlsx` from npm**: our audit found a high-severity prototype-pollution issue and a ReDoS issue there, with "no fix available". Check the CDN version's install method and advisories in Phase 0. **Alternative:** `exceljs` 4.4.0 (MIT), but it has had no release since Dec 2024 and its dependencies carry moderate advisories (`glob`, `uuid`). |
| CSV | **`papaparse`** 5.7.1 (MIT) | |
| Create PDF | **`pdf-lib`** 1.17.1 (MIT) | ⚠️ No release since 2022. Fine for simple text PDFs; check for a maintained fork during Phase 0. Lowest priority. |
| OCR for scanned PDFs and images | **`tesseract.js`** 7.0.0 (Apache-2.0) | Large and slow. Optional, off by default. Phase 4. |

## 4. Architecture changes

```
src/
  server.ts            tool registration (split into tools/*.ts as it grows)
  filesystem.ts        safety rules (unchanged): checkedPath, snapshot, atomic replace
  formats/
    detect.ts          extension + file signature → kind
    text.ts            existing UTF-8 logic
    pdf.ts  docx.ts  pptx.ts  spreadsheet.ts  image.ts  odf.ts
    registry.ts        kind → { read(bytes, opts), create?(input), update?(bytes, op) }
  workers/
    parse-worker.ts    runs the parsers in an isolated worker thread
  tools/
    browse.ts read.ts write.ts documents.ts
```

Key rules:
1. **All bytes still pass through `SharedFilesystem`.** Parsers receive a buffer that has already been read safely and never open paths themselves. Every write goes through the existing temp file → flush → re-check → rename path, and every change requires `expectedVersion`.
2. **Separate size limits:** text stays at 1 MiB. Documents and images get a new limit, e.g. **25 MiB on disk**. **Output is limited by characters** (e.g. 100k per call), and callers fetch the rest with `pages`/`range`/`cursor`.
3. **Run parsers in a `worker_thread`** with a **timeout (e.g. 20 s)** and **memory limit** (`resourceLimits`). A hostile file (zip bomb, oversized or malicious PDF) can then kill only the worker, never the server. Also cap total unzipped size for DOCX/XLSX/PPTX, which are zip files inside.
4. **Treat extracted text as untrusted data**, as the server instructions already say. Documents are a common carrier for prompt injection.
5. **Version = SHA-256 of the raw file bytes** for every format, so the same read → `expectedVersion` → write flow works for Word and Excel too.
6. **Cache parse results** by version (an in-memory LRU), so paging through a 300-page PDF doesn't re-parse it on every call.
7. **Server flags:** `--read-only`, `--allow-delete`, `--permanent-delete`, `--enable-ocr`. Mutating tools are only registered when allowed (the official server's `--read-only` registers only read-only tools; copy that).
8. **Update `client.ts`:** widen the `name` type to cover the new tools, or accept any string plus a generated union type.

## 5. Phased delivery

| Phase | Scope | Done when |
|---|---|---|
| **0. Groundwork** (prerequisite) | **Authentication** (see §6). Short trials: officeparser vs mammoth/unpdf output on 10 real sample files; SheetJS CDN install + audit; pdf-lib fork check. Collect a **test-files folder** (normal, large, corrupt, encrypted PDF, zip bomb, `.xlsm`, file with misleading extension). | Library choice written into this file with sample output. Auth works with Claude/ChatGPT web connectors. |
| **1. Everyday file tools** | `get_file_info`, `directory_tree`, `search_files`, `create_directory`, `move_file`, `copy_file`, `delete_file` (to trash), `write_text_file`, several edits plus `dryRun` in `edit_text_file`, read with line ranges, `--read-only`. | Every new tool has tests for traversal, symlinks, hard links, conflicts and overwrite refusal, like today's tests. |
| **2. Read documents** | `detect.ts`, worker sandbox, `read_document` (PDF/DOCX/PPTX/ODF/RTF/EPUB/HTML), `read_spreadsheet` (XLSX/ODS/CSV), `read_image`, `read_multiple_files`, `list_directory` gains `kind`. | Samples read correctly. Large files page. Hostile files fail cleanly with `PARSE_FAILED` / `TOO_COMPLEX` and the server stays up. |
| **3. Create and update documents** | `create_document` (DOCX/XLSX/PDF), `update_spreadsheet` (cells/rows, CSV + XLSX) with version checks. | Files open correctly in Word, Excel, Numbers and Preview (checked by hand). Rejects `.xlsm`. Concurrent updates → `CONFLICT`. |
| **4. Advanced** | `search_content` across documents, DOCX find/replace (`edit_document`), optional OCR, move to MCP SDK v2 / Node 24 if the official ecosystem has moved by then. | |

Rough effort for one developer: Phase 0 ~3–4 days · Phase 1 ~1 week · Phase 2 ~1.5–2 weeks · Phase 3 ~1.5 weeks · Phase 4 open-ended.

## 6. Must fix before adding power

More capability makes the **no-authentication** issue worse: with `delete_file` and document reading, anyone holding the ngrok URL could read your PDFs and delete files. Phase 0 must add authentication. Use OAuth, which ChatGPT/Claude web connectors use for remote MCP, or at least a bearer token or ngrok's OAuth/IP restriction for backend-only use. Also:
- Turn `delete_file`, `move_file` and the write tools **off by default** for new installs. The owner turns them on.
- Log every changing call (tool, path, old/new version, time) to a local audit file. This is useful in the sales pitch ("audit-friendly AI edits").

## 7. Error codes to add
`UNSUPPORTED_FORMAT`, `PARSE_FAILED`, `ENCRYPTED_DOCUMENT`, `TOO_COMPLEX` (worker timeout/memory/zip-bomb limit), `TYPE_MISMATCH` (extension vs content), `MACRO_FILE_REFUSED`, `DELETE_DISABLED`, `OUTPUT_TRUNCATED` (with a continuation cursor).

## Sources
- Official filesystem server README v2.4.1: https://unpkg.com/@modelcontextprotocol/server-filesystem/README.md (repo: https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem)
- MarkItDown MCP: https://www.mintlify.com/microsoft/markitdown/integrations/mcp/overview · https://github.com/trsdn/markitdown-mcp
- Node document MCP servers: https://glama.ai/mcp/servers/as7722314/mcp-office-parser · https://www.pkgstats.com/pkg:pdf-ppt-mcp · https://github.com/Libres-coder/ParseFlow
- SheetJS npm advisories: https://github.com/advisories/GHSA-4r6h-8v6p-xvw6 · https://github.com/advisories/GHSA-5pgg-2g8v-p4x9
- Versions/licenses: `npm view <package>` on 5 Dec 2026; advisories from `npm audit` on a throwaway lockfile.
