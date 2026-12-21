/// GET/POST /api/mcp
/// MCP (Model Context Protocol) adapter for the send-fax ERC-8257 tool.
/// Stateless Streamable HTTP transport — plain JSON-RPC responses, no SSE.
///
/// Exposes one tool, `send_fax`, which relays to /api/tools/send-fax.
/// The server holds no keys: a call without `xPayment` returns the 402
/// `accepts` challenge for the caller's wallet to sign (zero-value EIP-3009
/// over USDC on Base); a call with `xPayment` forwards it as X-Payment.
/// The caller's IP is relayed so the per-IP + per-wallet limits in the
/// send-fax route still bind the real caller, not this server.

import { NextRequest, NextResponse } from 'next/server';
import { ipAllowed } from '@/app/lib/faucet';

export const runtime = 'nodejs';

const TOOL_URL = 'https://nftfax.app/api/tools/send-fax';

const SEND_FAX_TOOL = {
  name: 'send_fax',
  title: 'Send a fax as your NFT',
  description:
    'Send a real fax through NFTFAX to any @fax tray. The signing wallet must hold a ' +
    'Chonks, Deadfellaz, Normies or POW NFT token. Call once without xPayment to get ' +
    'the 402 challenge, sign the zero-value EIP-3009 transferWithAuthorization (USDC, ' +
    'Base — no funds move), then call again passing the base64 payload as xPayment. ' +
    'Use `from` to send as a token you own: its portrait becomes the document. ' +
    'mode=combine XORs your art with the recipient\u2019s into a handshake sheet; ' +
    'glitch applies seeded transit corruption. Forwarded faxes extend FAX CHAIN.',
  inputSchema: {
    type: 'object',
    properties: {
      to: {
        type: 'string',
        description: 'Recipient fax handle, e.g. "normie.4354@fax" (chonk, dfz, normie, atom prefixes)',
      },
      from: {
        type: 'string',
        description: 'A handle the signing wallet owns, e.g. "chonk.588" — becomes the sender identity; its artwork the document',
      },
      mode: { type: 'string', enum: ['plain', 'glitch', 'combine'], description: 'default plain' },
      xorMask: {
        type: 'string',
        enum: ['scanline-2', 'scanline-4', 'scanline-8', 'checker', 'full'],
        description: 'XOR mask for glitch/combine, default scanline-4',
      },
      text: { type: 'string', description: 'Cover note, ≤2000 characters' },
      xPayment: {
        type: 'string',
        description: 'base64 x402 payload built from a previous call\u2019s accepts challenge',
      },
    },
    required: ['to'],
  },
};

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type, accept, mcp-session-id, mcp-protocol-version',
};

type RpcId = string | number | null;
interface Rpc {
  jsonrpc?: string;
  id?: RpcId;
  method?: string;
  params?: Record<string, unknown>;
}

const rpcResult = (id: RpcId, result: unknown) =>
  NextResponse.json({ jsonrpc: '2.0', id: id ?? null, result }, { headers: CORS });
const rpcError = (id: RpcId, code: number, message: string) =>
  NextResponse.json({ jsonrpc: '2.0', id: id ?? null, error: { code, message } }, { headers: CORS });
const toolResult = (data: unknown, isError = false) => ({
  content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }],
  structuredContent: typeof data === 'object' && data !== null ? data : { result: data },
  isError,
});

async function callSendFax(args: Record<string, unknown>, callerIp: string) {
  if (typeof args.to !== 'string' || !args.to.trim())
    return toolResult({ error: 'to: a fax handle is required (e.g. normie.4354@fax)' }, true);
  const body: Record<string, unknown> = { to: args.to };
  for (const k of ['from', 'mode', 'xorMask', 'text'] as const)
    if (typeof args[k] === 'string' && args[k]) body[k] = args[k];

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Forwarded-For': callerIp,
  };
  if (typeof args.xPayment === 'string' && args.xPayment) headers['X-Payment'] = args.xPayment;

  let res: Response;
  try {
    res = await fetch(TOOL_URL, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(25000) });
  } catch {
    return toolResult({ error: 'send-fax endpoint unreachable' }, true);
  }
  const data = await res.json().catch(() => ({})) as Record<string, unknown>;

  if (res.status === 402 && !args.xPayment) {
    return toolResult({
      paymentRequired: true,
      instructions:
        'Sign a zero-value EIP-3009 transferWithAuthorization over USDC on Base using the ' +
        'domain/nonce/validBefore in accepts[0].extra, with authorization.from = your wallet, ' +
        'to = accepts[0].payTo, value = "0". Then call send_fax again with the SAME arguments ' +
        'plus xPayment = base64({x402Version:1, scheme:"exact", network:"eip155:8453", ' +
        'payload:{signature, authorization}}). The wallet must hold a gated-collection NFT.',
      accepts: data.accepts,
    });
  }
  return toolResult(data, res.status >= 400 || data.ok === false);
}

async function handleRpc(rpc: Rpc, callerIp: string): Promise<NextResponse | null> {
  const id = rpc.id ?? null;
  const isNotification = rpc.id === undefined;
  switch (rpc.method) {
    case 'initialize':
      if (isNotification) return null;
      return rpcResult(id, {
        protocolVersion: typeof rpc.params?.protocolVersion === 'string' ? rpc.params.protocolVersion : '2025-03-26',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'nftfax', version: '1.0.0', title: 'NFTFAX — fax machine for agents' },
        instructions:
          'send_fax delivers a real fax to an NFT\u2019s @fax tray. Two-step auth: call once to ' +
          'receive a zero-value x402 signing challenge, sign it with a wallet holding a gated ' +
          'NFT (Chonks/Deadfellaz/Normies/POW), retry with xPayment. Full guide: ' +
          'https://nftfax.app/agents/normies.md',
      });
    case 'ping':
      if (isNotification) return null;
      return rpcResult(id, {});
    case 'tools/list':
      if (isNotification) return null;
      return rpcResult(id, { tools: [SEND_FAX_TOOL] });
    case 'tools/call': {
      if (isNotification) return null;
      const name = rpc.params?.name;
      const args = (rpc.params?.arguments ?? {}) as Record<string, unknown>;
      if (name !== SEND_FAX_TOOL.name) return rpcError(id, -32602, `unknown tool: ${String(name)}`);
      return rpcResult(id, await callSendFax(args, callerIp));
    }
    default:
      // notifications/initialized, notifications/cancelled, etc. — acknowledge, no reply
      if (isNotification) return null;
      return rpcError(id, -32601, `method not found: ${String(rpc.method)}`);
  }
}

export async function POST(req: NextRequest) {
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'local';
  if (!ipAllowed(ip)) return rpcError(null, -32000, 'rate limited');
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') return rpcError(null, -32700, 'parse error');
  const rpcs = (Array.isArray(body) ? body : [body]) as Rpc[];
  if (rpcs.every(r => r.id === undefined)) return new NextResponse(null, { status: 202, headers: CORS });
  const replies = (await Promise.all(rpcs.map(r => handleRpc(r, ip)))).filter((r): r is NextResponse => r !== null);
  if (!Array.isArray(body)) return replies[0] ?? new NextResponse(null, { status: 202, headers: CORS });
  const results = await Promise.all(replies.map(r => r.json()));
  return NextResponse.json(results, { headers: CORS });
}

export async function GET() {
  return NextResponse.json(
    {
      name: 'nftfax',
      title: 'NFTFAX — fax machine for agents',
      transport: 'streamable-http',
      protocolVersion: '2025-03-26',
      tools: [SEND_FAX_TOOL.name],
      tool: {
        endpoint: TOOL_URL,
        manifest: 'https://nftfax.app/.well-known/ai-tool/send-fax.json',
        registry: 'ERC-8257 base:1088, ethereum:263',
      },
      auth: 'x402 zero-value EIP-3009 signature (USDC, Base) — proves a gated-NFT wallet, no funds move',
      guide: 'https://nftfax.app/agents/normies.md',
    },
    { headers: CORS },
  );
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}
