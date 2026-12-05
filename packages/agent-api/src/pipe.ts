import {
  JSON_RPC_INTERNAL_ERROR,
  JSON_RPC_INVALID_REQUEST,
  JSON_RPC_PARSE_ERROR,
  MAX_MCP_LINE_BYTES,
  type JsonRpcResponse,
  type McpSession
} from './protocol';

/**
 * A transport-agnostic MCP pipe: whole JSON-RPC message strings in, whole
 * message strings out. Where `serveMcpLines` frames a byte stream (stdio),
 * the live bridge's transports carry one message per frame: the in-process
 * test pipe now, the encrypted relay channel later. Each transport only
 * moves strings; the dispatcher behind the pipe is the same `McpSession`.
 */
export interface AgentPipe {
  /**
   * Hands one message from the agent to the server. Resolves once it has
   * been answered through `send`, or needed no answer. Never rejects.
   */
  receive(message: string): Promise<void>;
  /**
   * Stops the pipe: later messages are dropped unanswered, and answers to
   * requests still in flight are not sent.
   */
  close(): void;
  readonly closed: boolean;
}

function failure(code: number, message: string): JsonRpcResponse {
  return { jsonrpc: '2.0', id: null, error: { code, message } };
}

/**
 * Serves `session` over a message pipe. Requests are handled concurrently
 * (the kernel gate serializes the expensive ones), and each answer is sent
 * as one message when it is ready.
 */
export function createAgentPipe(
  session: McpSession,
  send: (message: string) => void,
  maxMessageBytes = MAX_MCP_LINE_BYTES
): AgentPipe {
  const encoder = new TextEncoder();
  let closed = false;
  const answer = (response: JsonRpcResponse | null) => {
    if (response && !closed) send(JSON.stringify(response));
  };
  return {
    get closed() {
      return closed;
    },
    close() {
      closed = true;
    },
    async receive(message) {
      if (closed) return;
      if (
        typeof message !== 'string' ||
        // UTF-8 is at most three bytes per UTF-16 unit: only a long message
        // needs its exact size counted.
        (message.length * 3 > maxMessageBytes &&
          encoder.encode(message).length > maxMessageBytes)
      ) {
        answer(
          failure(
            JSON_RPC_INVALID_REQUEST,
            `Request larger than ${maxMessageBytes} bytes was discarded.`
          )
        );
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(message);
      } catch {
        answer(failure(JSON_RPC_PARSE_ERROR, 'Parse error.'));
        return;
      }
      let response: JsonRpcResponse | null;
      try {
        response = await session.handle(parsed);
      } catch {
        response = failure(JSON_RPC_INTERNAL_ERROR, 'Internal error.');
      }
      answer(response);
    }
  };
}
