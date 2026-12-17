/// POST /api/tools/send-fax
/// ERC-8257 agent tool endpoint (prototype for assessment).
///
/// Body: { to, text?, wallet, from?, image? }
///   to     — recipient fax handle: canonical `prefix.tokenId@fax`
///            (e.g. chonk.1234, dfz.7837, normie.42, atom.1999)
///   text   — message body, rendered onto the transmission sheet (≤ 2000);
///            optional when `image` carries the document
///   image  — optional PNG (base64, ≤ 512 KB) faxed instead of the text sheet;
///            when neither is supplied, the qualifying NFT's own metadata
///            image becomes the document
///   wallet — caller's 0x address; must hold ≥1 token in a gated collection
///            (Chonks, Deadfellaz, Normies, POW NFT)
///   from   — optional: a `prefix.tokenId` handle the wallet owns becomes the
///            sender (chonk.1234@fax); anything else is a label sent as
///            `agent-<from>@nftmail.box`
///
/// Returns { ok, transmissionId, trayUrl } or { ok: false, error }.
/// Prototype auth is a plain wallet claim + balanceOf — the predicate/x402
/// handshake and signature proofs are the refinement path, not this pass.

import { NextRequest, NextResponse } from 'next/server';
import { createPublicClient, http, parseAbi } from 'viem';
import { base, mainnet } from 'viem/chains';
import { parseFaxHandle, resolveFaxHandleOwner } from '@/app/lib/fax-ownership';
import { resolveFaxAlias } from '@/app/lib/fax-alias';
import { ipAllowed } from '@/app/lib/faucet';
import { renderFaxSheet } from '@/app/lib/fax-text';

const WORKER_URL = process.env.NEXT_PUBLIC_WORKER_URL || 'https://worker.nftmail.box';
const WORKER_SECRET = process.env.WORKER_SECRET || '';
const WEBHOOK_SECRET = process.env.NFTMAIL_WEBHOOK_SECRET || process.env.WEBHOOK_SECRET || '';

const BALANCE_ABI = parseAbi(['function balanceOf(address) view returns (uint256)']);
const NFT_ABI = parseAbi([
  'function tokenOfOwnerByIndex(address,uint256) view returns (uint256)',
  'function tokenURI(uint256) view returns (string)',
]);
const baseClient = createPublicClient({ chain: base, transport: http('https://mainnet.base.org') });
const mainnetClient = createPublicClient({ chain: mainnet, transport: http('https://ethereum-rpc.publicnode.com') });

// The composite gate: hold any token in one of these to use the tool.
// (kind 0xbdf8c428 — IERC721Holding — in the manifest's access block.)
export const GATED_COLLECTIONS = [
  { id: 'chonk', name: 'Chonks', contract: '0x07152bfde079b5319e5308c43fb1dbc9c76cb4f9' as const, client: baseClient },
  { id: 'deadfellaz', name: 'Deadfellaz', contract: '0x2acab3dea77832c09420663b0e1cb386031ba17b' as const, client: mainnetClient },
  { id: 'normie', name: 'Normies', contract: '0x9eb6e2025b64f340691e424b7fe7022ffde12438' as const, client: mainnetClient },
  { id: 'pow', name: 'POW NFT', contract: '0x9abb7bddc43fa67c76a62d8c016513827f59be1b' as const, client: mainnetClient },
];

async function holderOf(wallet: `0x${string}`): Promise<typeof GATED_COLLECTIONS[number] | null> {
  const checks = await Promise.allSettled(GATED_COLLECTIONS.map(c =>
    c.client.readContract({ address: c.contract, abi: BALANCE_ABI, functionName: 'balanceOf', args: [wallet] })
  ));
  for (let i = 0; i < checks.length; i++) {
    const r = checks[i];
    if (r.status === 'fulfilled' && r.value > BigInt(0)) return GATED_COLLECTIONS[i];
  }
  return null;
}

const IPFS_GATEWAYS = ['https://ipfs.io/ipfs/', 'https://cloudflare-ipfs.com/ipfs/'];

function uriToHttp(uri: string, gateway = 0): string | null {
  if (uri.startsWith('ipfs://')) return IPFS_GATEWAYS[gateway] + uri.slice(7);
  if (uri.startsWith('https://') || uri.startsWith('http://')) return uri;
  return null;
}

// Fetches a token's metadata image, returned as a PNG/JPEG document.
async function nftImage(c: typeof GATED_COLLECTIONS[number], tokenId: string): Promise<{ b64: string; format: 'png' | 'jpeg' } | null> {
  let uri = '';
  try {
    uri = await c.client.readContract({ address: c.contract, abi: NFT_ABI, functionName: 'tokenURI', args: [BigInt(tokenId)] }) as string;
  } catch { return null; }
  let meta: { image?: string; image_url?: string } | null = null;
  try {
    if (uri.startsWith('data:')) {
      meta = JSON.parse(Buffer.from(uri.slice(uri.indexOf(',') + 1), 'base64').toString('utf8'));
    } else {
      const u = uriToHttp(uri);
      if (!u) return null;
      const r = await fetch(u, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) return null;
      meta = await r.json() as typeof meta;
    }
  } catch { return null; }
  const img = meta && (meta.image || meta.image_url);
  if (typeof img !== 'string' || !img) return null;
  if (img.startsWith('data:image/png')) return { b64: img.split(',')[1], format: 'png' };
  if (img.startsWith('data:image/jpeg') || img.startsWith('data:image/jpg')) return { b64: img.split(',')[1], format: 'jpeg' };
  for (let g = 0; g < IPFS_GATEWAYS.length; g++) {
    const u = uriToHttp(img, g);
    if (!u) break;
    try {
      const r = await fetch(u, { signal: AbortSignal.timeout(10000) });
      if (!r.ok) continue;
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length < 8 || buf.length > 600000) continue;
      if (buf[0] === 0x89 && buf[1] === 0x50) return { b64: buf.toString('base64'), format: 'png' };
      if (buf[0] === 0xff && buf[1] === 0xd8) return { b64: buf.toString('base64'), format: 'jpeg' };
      return null; // unsupported art format (svg, gif, webp…)
    } catch { /* try next gateway */ }
  }
  return null;
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type',
  'x-access-tier': 'nft-gated',
};
const fail = (error: string, status = 400) => NextResponse.json({ ok: false, error }, { status, headers: CORS });

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

export async function POST(req: NextRequest) {
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'local';
  if (!ipAllowed(ip)) return fail('Rate limited', 429);

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') return fail('Expected a JSON object');
  const { to, text, wallet, from, image } = body as { to?: unknown; text?: unknown; wallet?: unknown; from?: unknown; image?: unknown };

  if (typeof wallet !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(wallet))
    return fail('wallet: a 0x… address holding a gated token is required');
  if (typeof to !== 'string' || !to.trim()) return fail('to: a fax handle is required');
  const note = typeof text === 'string' ? text.trim() : '';
  if (note.length > 2000) return fail('text: 2000 characters at most');

  // An image document: raw base64 or a data: URI, must actually be a PNG.
  let imageB64: string | null = null;
  if (typeof image === 'string' && image.trim()) {
    imageB64 = image.trim().replace(/^data:image\/[a-z]+;base64,/i, '');
    if (imageB64.length > 700000) return fail('image: 512 KB at most');
    const head = Buffer.from(imageB64.slice(0, 32), 'base64');
    if (head.length < 4 || head[0] !== 0x89 || head[1] !== 0x50) return fail('image: PNG only');
  }

  // Recipient: alias rewrites to canonical, then the handle must parse.
  let handle = to.trim().toLowerCase();
  const at = handle.indexOf('@');
  if (at > 0) {
    const alias = resolveFaxAlias(handle.slice(0, at));
    if (alias) handle = `${alias.handle}@fax`;
  }
  const identity = parseFaxHandle(handle);
  if (!identity) return fail('to: use a canonical handle (e.g. chonk.1234, dfz.7837, normie.42, atom.1999)');
  const owner = await resolveFaxHandleOwner(handle).catch(() => null);
  if (!owner) return fail(`to: ${handle} does not resolve to a token`, 404);

  // Sender: `from` may name a fax handle the wallet actually owns — that token
  // becomes the identity (chonk.1234@fax). Owning the named token also passes
  // the gate on its own. Otherwise fall back to a label.
  let sender: string;
  let held: typeof GATED_COLLECTIONS[number] | null = null;
  const fromHandle = typeof from === 'string' ? from.trim().toLowerCase().replace(/@.*$/, '') : '';
  const fromId = fromHandle ? parseFaxHandle(fromHandle) : null;
  if (fromId) {
    const mine = await resolveFaxHandleOwner(fromHandle).catch(() => null);
    if (!mine || mine.owner !== (wallet as string).toLowerCase())
      return fail('from: that handle is not owned by wallet', 403);
    sender = `${fromHandle}@fax`;
    held = GATED_COLLECTIONS.find(c => c.id === fromId.collection) || null;
  } else {
    const label = (typeof from === 'string' && from.trim() ? from.trim() : (wallet as string).slice(2, 8))
      .toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 40) || 'agent';
    sender = `agent-${label}@nftmail.box`;
  }

  // Gate: the caller must hold a token in one of the gated collections.
  if (!held) held = await holderOf(wallet as `0x${string}`).catch(() => null);
  if (!held)
    return fail('Access requires holding a Chonks, Deadfellaz, Normies or POW NFT token', 403);

  // Document: caller-supplied image > qualifying NFT artwork > text sheet.
  // The NFT is the one ownership was just proven against — `from` names it
  // explicitly, otherwise tokenOfOwnerByIndex finds the first held token.
  let docB64 = imageB64;
  let docFormat: 'png' | 'jpeg' = 'png';
  if (!docB64) {
    let tokenId = fromId ? fromId.tokenId : null;
    if (!tokenId) {
      tokenId = await held.client.readContract({ address: held.contract, abi: NFT_ABI, functionName: 'tokenOfOwnerByIndex', args: [wallet as `0x${string}`, BigInt(0)] })
        .then((t) => String(t)).catch(() => null);
    }
    if (tokenId) {
      const art = await nftImage(held, tokenId).catch(() => null);
      if (art) { docB64 = art.b64; docFormat = art.format; }
    }
  }
  if (!docB64) {
    if (!note) return fail('No document: send text, an image, or a qualifying NFT with fetchable art', 422);
    docB64 = renderFaxSheet(sender, handle, note).toString('base64');
  }

  const res = await fetch(WORKER_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Worker-Secret': WORKER_SECRET },
    body: JSON.stringify({
      action: 'setTrayDocument',
      secret: WEBHOOK_SECRET,
      from: sender,
      to: handle,
      format: docFormat,
      colorMode: 'greyscale',
      channel: 'public',
      dataBase64: docB64,
      coverNote: (note || `fax from ${sender}`).slice(0, 140),
      ownerWallet: wallet,
      source: 'agent-tool',
    }),
  });
  const data = await res.json().catch(() => ({})) as { id?: string; trayUrl?: string; error?: string };
  if (!res.ok) return fail(data.error || `relay returned ${res.status}`, 502);

  return NextResponse.json(
    { ok: true, transmissionId: data.id, trayUrl: data.trayUrl, to: handle, from: sender, via: held.id },
    { headers: CORS },
  );
}
