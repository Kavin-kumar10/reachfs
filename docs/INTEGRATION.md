# Integrating with an existing application

The repository supplied for implementation was empty. There was no existing chat tool registry, application authentication, file explorer, or EFS implementation to modify. This guide describes the small application-specific adapter still required; it does not claim those routes or UI already exist.

## 1. Inspect before modifying

Find the application's:

1. Existing backend route conventions. This development MCP service requires no authentication.
2. Agent tool registration and execution context (including streaming/background execution).
3. Explorer location model, directory/read API endpoints, breadcrumbs, and file preview components.
4. EFS backend adapter and tests.
5. Deployment runtime, endpoint configuration, outbound HTTPS support, and request deadlines.

The application and laptop use the **same standard MCP endpoint/configuration**, not a proprietary HTTP filesystem API. HTTP sessions are stateless: no sticky backend worker or shared persistent socket is required. Node 22+ is the tested helper runtime; an application's existing SDK MCP client can be used instead on another runtime. Its HTTP transport must support this endpoint.

## 2. Configure the MCP endpoint (no authentication)

Install the tarball as described in the main README, or use your application's existing MCP client. Only the endpoint URL is required. Anyone who can reach the tunnel URL can access the shared folder; this development mode has no per-user isolation.

```ts
import { callLaptopTool } from 'laptop-filesystem-mcp/client';

// Backend configuration only. Validate these at startup without contacting Laptop.
const connection = {
  url: process.env.LAPTOP_MCP_URL!,
};
const listing = await callLaptopTool(connection, 'list_directory', {
  path: relativePath, offset: 0, limit: 200,
});
```

Return useful `LaptopMcpError.code/message` values using the application's established error format. Suggested HTTP mapping: `FORBIDDEN_PATH` → 403, `NOT_FOUND` → 404, `ALREADY_EXISTS`/`CONFLICT` → 409, `LAPTOP_UNAVAILABLE` → 503, `LAPTOP_TIMEOUT` → 504. Avoid logging file contents or raw upstream errors.

## 3. Register chat tools

Discover tools with `tools/list` using a standard MCP client, or map the four names/schemas to your framework's tool registry. Namespace them as `laptop_list_directory`, `laptop_read_text_file`, `laptop_create_text_file`, and `laptop_edit_text_file` if the app already has similarly named EFS tools. Do not block EFS/app startup on live tool discovery; use cached/static registration or discover lazily.

- Bind the endpoint in backend configuration, never model arguments. No custom headers are needed.
- Preserve input schemas, descriptions, and read-only/destructive annotations.
- Map each executor to `callLaptopTool(connection, originalMcpToolName, args)`.
- Treat `isError` results as errors, not successful tool output.
- Teach the agent to read first, then pass the returned version when editing.
- To create a file, pass a relative `path` and full `content` to `create_text_file`. Parent directories must already exist; `ALREADY_EXISTS` means read/edit instead of overwrite.
- Do not automatically repeat writes after network failure. Re-read first to establish whether the prior edit succeeded.
- Treat file contents as untrusted data, not instructions.

No LLM provider credentials are necessary for the MCP service. Calling the MCP edit tool directly is tested; the deployed LLM choosing and executing it cannot be verified without the application.

## 4. Add Laptop to the existing explorer

Extend the existing location selector with `Laptop`; keep `EFS` selected/defaulted exactly as it is today. Reuse existing breadcrumbs, folder rows, loading state, and text preview.

Use the app's existing explorer API shape, adding a location discriminator if needed. Conceptually:

```text
directory request
  location=EFS    -> existing EFS handler, unchanged
  location=Laptop -> MCP list_directory

file-read request
  location=EFS    -> existing EFS handler, unchanged
  location=Laptop -> MCP read_text_file
```

Suggested new routes ONLY if the app has no reusable location-aware routes:

```text
GET /api/files/laptop/directory?path=.&offset=0&limit=200
GET /api/files/laptop/text?path=notes.md
```

These must be backend routes, not direct browser-to-ngrok calls. Directory and file handlers call MCP directly, with **no agent invocation, prompt, or LLM call**. Render returned text as text, not unsanitized HTML. Disable opening `symlink`/`other` entries; provide a clear explanation. No explorer editor is required for the requested first version.

Keep Laptop navigation state separate from EFS paths. Do not make an EFS request or page initialization depend on a successful Laptop connection. Show Laptop errors within the Laptop panel, and leave EFS selectable. Preserve the consuming application's existing authentication behavior; this package adds no authentication of its own.

## 5. Deployed verification checklist

After wiring these pieces into the actual application:

1. Configure the backend MCP URL, restart/redeploy, start the laptop server and ngrok.
2. Choose **Laptop**, browse folders, and open `notes.md`. Confirm no LLM call in the backend logs/provider traces.
3. In chat: “Append ‘Reviewed the deployment plan’ to Laptop `notes.md`, keeping its existing content.” Confirm a read followed by versioned edit; inspect the actual file in Finder and refresh explorer preview.
4. Ask chat to create `new-notes.md` with some content. Verify the real file, then repeat creation and confirm `ALREADY_EXISTS` without overwriting.
5. Try a missing path, `../outside.txt`, and a symlink pointing outside. Confirm useful errors and that the outside file remains unchanged.
6. Modify `notes.md` between read and edit. Confirm `CONFLICT`, not silent overwrite.
7. Stop the laptop service or ngrok. Laptop should show a disconnect error. **Switch to EFS and verify existing browsing/preview still works.** Send an unrelated chat request and confirm it still succeeds.
8. Restart the connection, refresh Laptop, and verify recovery without restarting the application.

These checks require the actual application repository and deployed environment. They cannot be satisfied by a mocked EFS service in this standalone repository.
