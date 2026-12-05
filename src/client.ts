import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';

export class LaptopMcpError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = 'LaptopMcpError';
  }
}

export interface LaptopConnection {
  url: string;
  timeoutMs?: number;
}

export type LaptopToolName = 'list_directory' | 'read_text_file' | 'read_document' | 'create_text_file' | 'edit_text_file';

/** Server-side MCP client. No authentication or custom headers are required. */
export async function callLaptopTool(
  connection: LaptopConnection,
  name: LaptopToolName,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const url = new URL(connection.url);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname))) {
    throw new LaptopMcpError('CONFIGURATION_ERROR', 'Use HTTPS for a remote laptop endpoint, or HTTP on loopback.');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new LaptopMcpError('CONFIGURATION_ERROR', 'Use an endpoint URL without credentials, query parameters, or fragments.');
  }
  const timeout = connection.timeoutMs ?? 10_000;
  if (!Number.isSafeInteger(timeout) || timeout < 1) {
    throw new LaptopMcpError('CONFIGURATION_ERROR', 'timeoutMs must be a positive integer.');
  }
  const deadline = AbortSignal.timeout(timeout);
  const client = new Client({ name: 'laptop-backend-client', version: '0.1.0' });
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: {
      redirect: 'error',
    },
    fetch: async (input, init) => {
      const response = await fetch(input, {
        ...init,
        signal: init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline,
      });
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel();
        throw new LaptopMcpError('CONNECTION_REJECTED', 'The MCP endpoint rejected the connection. Check the tunnel Host/Origin configuration and any upstream access restrictions.');
      }
      if ([502, 503, 504].includes(response.status)) {
        await response.body?.cancel();
        throw new LaptopMcpError('LAPTOP_UNAVAILABLE', 'The laptop is disconnected. Keep the laptop, MCP server, and ngrok running.');
      }
      return response;
    },
  });
  try {
    await client.connect(transport, { timeout, signal: deadline });
    const result = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }, undefined, { timeout, signal: deadline }));
    const data = result.structuredContent;
    if (!data) throw new LaptopMcpError('INVALID_RESPONSE', 'The laptop returned an unsupported tool response.');
    if (result.isError) {
      throw new LaptopMcpError(typeof data.code === 'string' ? data.code : 'TOOL_ERROR',
        typeof data.message === 'string' ? data.message : 'The laptop could not complete the operation.');
    }
    return data;
  } catch (error) {
    if (error instanceof LaptopMcpError) throw error;
    if (deadline.aborted) {
      throw new LaptopMcpError('LAPTOP_TIMEOUT', 'The laptop did not respond in time. If editing, read the file before retrying: the write may already have succeeded.');
    }
    throw new LaptopMcpError('LAPTOP_UNAVAILABLE', 'Cannot reach the laptop MCP endpoint. Check the URL, laptop server, and ngrok. If editing, read the file before retrying.');
  } finally {
    await client.close().catch(() => undefined);
  }
}
