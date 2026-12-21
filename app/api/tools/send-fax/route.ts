/// POST /api/tools/send-fax
/// ERC-8257 agent tool endpoint (prototype for assessment).
///
/// Body: { to, text?, from?, image? }  Auth: X-Payment header (x402, 0-value)
///   to     — recipient fax handle: canonical `prefix.tokenId@fax`
///            (e.g. chonk.1234, dfz.7837, normie.42, atom.1999)
///   text   — message body, rendered onto the transmission sheet (≤ 2000)
///   image  — optional PNG (base64, ≤ 512 KB) faxed instead of the text sheet
///   from   — optional: a `prefix.tokenId` handle the wallet owns becomes the
///            sender (chonk.1234@fax) and its artwork the default document;
///            anything else is a label, sent as `agent-<from>@nftmail.box`
///
/// Auth: callers POST without X-Payment first and get a 402 challenge
/// (nonce + validity window). They sign a zero-value EIP-3009
/// transferWithAuthorization over USDC on Base and retry with
/// X-Payment: base64({x402Version, scheme, network, payload:{signature,
/// authorization}}). The recovered `authorization.from` is the wallet —
/// no claim possible. The signer must hold ≥1 token in a gated
/// collection (Chonks, Deadfellaz, Normies, POW NFT).
///
/// Returns { ok, transmissionId, trayUrl, from, via } or { ok:false, error }.

import { NextRequest, NextResponse } from 'next/server';
import { createPublicClient, http, parseAbi, verifyTypedData } from 'viem';
import { base, mainnet } from 'viem/chains';
import { parseFaxHandle, resolveFaxHandleOwner } from '@/app/lib/fax-ownership';
import { resolveFaxAlias } from '@/app/lib/fax-alias';
import { ipAllowed } from '@/app/lib/faucet';
import { renderFaxSheet } from '@/app/lib/fax-text';
import { Resvg } from '@resvg/resvg-js';
import { combineRasters, decodeRaster, glitchRaster } from '@/app/lib/xor-art';
import { agentName } from '@/app/lib/agent-names';

const WORKER_URL = process.env.NEXT_PUBLIC_WORKER_URL || 'https://worker.nftmail.box';
const WORKER_SECRET = process.env.WORKER_SECRET || '';
const WEBHOOK_SECRET = process.env.NFTMAIL_WEBHOOK_SECRET || process.env.WEBHOOK_SECRET || '';

const BALANCE_ABI = parseAbi(['function balanceOf(address) view returns (uint256)']);
const NFT_ABI = parseAbi(['function tokenURI(uint256) view returns (string)']);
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

// Rasterizes SVG artwork to a PNG document — most on-chain art (Chonks,
// Normies, …) ships as data: SVG, which the fax renderer can't embed directly.
function rasterizeSvg(svg: string | Buffer): { b64: string; format: 'png' } | null {
  try {
    const png = Buffer.from(new Resvg(svg, { fitTo: { mode: 'width', value: 1024 } }).render().asPng());
    if (png.length > 600000) return null;
    return { b64: png.toString('base64'), format: 'png' };
  } catch { return null; }
}

// Fetches a token's metadata image, returned as a PNG/JPEG document.
async function nftImage(c: typeof GATED_COLLECTIONS[number], tokenId: string): Promise<{ b64: string; format: 'png' | 'jpeg' } | null> {
  let uri = '';
  try {
    uri = await c.client.readContract({ address: c.contract, abi: NFT_ABI, functionName: 'tokenURI', args: [BigInt(tokenId)] }) as string;
  } catch { return null; }
  let meta: { image?: string; image_url?: string; poster?: string } | null = null;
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
  // `poster` first: POW NFT puts its mp4 under `image` and the print-optimised
  // still under `poster`.
  const img = meta && (meta.poster || meta.image || meta.image_url);
  if (typeof img !== 'string' || !img) return null;
  if (img.startsWith('data:image/png')) return { b64: img.split(',')[1], format: 'png' };
  if (img.startsWith('data:image/jpeg') || img.startsWith('data:image/jpg')) return { b64: img.split(',')[1], format: 'jpeg' };
  if (img.startsWith('data:image/svg')) {
    const comma = img.indexOf(',');
    if (comma === -1) return null;
    const svg = img.slice(0, comma).includes('base64')
      ? Buffer.from(img.slice(comma + 1), 'base64')
      : Buffer.from(decodeURIComponent(img.slice(comma + 1)), 'utf8');
    return rasterizeSvg(svg);
  }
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
      const head = buf.subarray(0, 500).toString('utf8');
      if ((r.headers.get('content-type') || '').includes('svg') || head.includes('<svg')) return rasterizeSvg(buf);
      return null; // unsupported art format (gif, webp…)
    } catch { /* try next gateway */ }
  }
  return null;
}

// ── x402 / EIP-3009 caller proof ──────────────────────────────────────────
// Zero-value transferWithAuthorization over USDC on Base. The signature's
// recovered `from` is the caller's wallet — the nonce we issued binds it to
// this endpoint, so a signature can't be replayed or forged.
export const runtime = 'nodejs';

const USDC_BASE = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' as const;
const PAY_TO = '0xf251Ca37a80200f7AfefF398DA0338f4C1f01249' as const; // ghostagent.eth
const CHALLENGE_TTL_MS = 120_000;

const EIP712_DOMAIN = {
  name: 'USD Coin',
  version: '2',
  chainId: 8453,
  verifyingContract: USDC_BASE,
} as const;
const EIP712_TYPES = {
  TransferWithAuthorization: [
    { name: 'from', type: 'address' },
    { name: 'to', type: 'address' },
    { name: 'value', type: 'uint256' },
    { name: 'validAfter', type: 'uint256' },
    { name: 'validBefore', type: 'uint256' },
    { name: 'nonce', type: 'bytes32' },
  ],
} as const;

// Issued nonces. Single-process store — fine behind one container; swap for
// the worker KV if this ever scales horizontally.
const issued = new Map<string, number>();
function pruneIssued() {
  const now = Date.now();
  if (issued.size > 10000) { issued.clear(); return; }
  issued.forEach((exp, k) => { if (exp < now) issued.delete(k); });
}

function challenge402() {
  pruneIssued();
  const nonce = ('0x' + crypto.getRandomValues(new Uint8Array(32)).reduce((h, b) => h + b.toString(16).padStart(2, '0'), '')) as `0x${string}`;
  const exp = Date.now() + CHALLENGE_TTL_MS;
  issued.set(nonce, exp);
  return NextResponse.json({
    ok: false,
    error: 'payment required',
    x402Version: 1,
    accepts: [{
      scheme: 'exact',
      network: 'eip155:8453',
      maxAmountRequired: '0',
      asset: USDC_BASE,
      payTo: PAY_TO,
      resource: 'https://nftfax.app/api/tools/send-fax',
      description: 'send-fax: NFT-gated fax transmission. Zero-value signature proves wallet control.',
      mimeType: 'application/json',
      maxTimeoutSeconds: 120,
      extra: { name: EIP712_DOMAIN.name, version: EIP712_DOMAIN.version, nonce, validBefore: Math.floor(exp / 1000) },
    }],
  }, { status: 402, headers: CORS });
}

interface XPayment {
  x402Version: number;
  scheme: string;
  network: string;
  payload: {
    signature: `0x${string}`;
    authorization: {
      from: `0x${string}`; to: `0x${string}`; value: string;
      validAfter: string; validBefore: string; nonce: `0x${string}`;
    };
  };
}

async function verifyXPayment(header: string): Promise<{ wallet: `0x${string}` } | { error: string }> {
  let xp: XPayment;
  try { xp = JSON.parse(Buffer.from(header, 'base64').toString('utf8')); }
  catch { return { error: 'X-Payment: not base64 JSON' }; }
  if (xp.x402Version !== 1 || xp.scheme !== 'exact' || xp.network !== 'eip155:8453')
    return { error: 'X-Payment: unsupported scheme/network/version' };
  const a = xp.payload && xp.payload.authorization;
  const sig = xp.payload && xp.payload.signature;
  if (!a || !sig) return { error: 'X-Payment: missing authorization or signature' };
  if (a.to.toLowerCase() !== PAY_TO.toLowerCase()) return { error: 'X-Payment: wrong recipient' };
  if (a.value !== '0' && a.value !== '0x0') return { error: 'X-Payment: send-fax is free — value must be 0' };
  if (Number(a.validBefore) <= Math.floor(Date.now() / 1000)) return { error: 'X-Payment: expired' };
  const exp = issued.get(a.nonce);
  if (!exp || exp < Date.now()) return { error: 'X-Payment: unknown or expired nonce' };
  issued.delete(a.nonce); // single use
  let ok = false;
  try {
    ok = await verifyTypedData({
      address: a.from,
      domain: EIP712_DOMAIN,
      types: EIP712_TYPES,
      primaryType: 'TransferWithAuthorization',
      message: {
        from: a.from, to: a.to, value: BigInt(a.value),
        validAfter: BigInt(a.validAfter), validBefore: BigInt(a.validBefore), nonce: a.nonce,
      },
      signature: sig,
    });
  } catch { return { error: 'X-Payment: malformed signature' }; }
  if (!ok) return { error: 'X-Payment: signature does not recover to authorization.from' };
  return { wallet: a.from.toLowerCase() as `0x${string}` };
}

// Per-wallet daily cap — the signature gate proves holdings, but a holder on
// rotating IPs could still flood trays and the physical machine. In-memory,
// same single-process caveat as `issued` above.
const walletFaxes = new Map<string, { n: number; day: number }>();
const WALLET_CAP = 25;
function walletAllowed(wallet: string): boolean {
  const day = Math.floor(Date.now() / 86_400_000);
  const rec = walletFaxes.get(wallet);
  if (!rec || rec.day !== day) { walletFaxes.set(wallet, { n: 1, day }); return true; }
  if (rec.n >= WALLET_CAP) return false;
  rec.n++;
  return true;
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type, x-payment',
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
  // Caller proof: X-Payment carries a signed zero-value EIP-3009
  // authorization; the recovered signer is the wallet.
  const xp = req.headers.get('x-payment');
  if (!xp) return challenge402();
  const proof = await verifyXPayment(xp);
  if ('error' in proof) return fail(proof.error, 402);
  const wallet = proof.wallet;

  const { to, text, from, image } = body as { to?: unknown; text?: unknown; from?: unknown; image?: unknown };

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
    if (!mine || mine.owner !== wallet.toLowerCase())
      return fail('from: that handle is not owned by wallet', 403);
    sender = `${fromHandle}@fax`;
    held = GATED_COLLECTIONS.find(c => c.id === fromId.collection) || null;
  } else {
    const label = (typeof from === 'string' && from.trim() ? from.trim() : wallet.slice(2, 8))
      .toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 40) || 'agent';
    sender = `agent-${label}@nftmail.box`;
  }

  // Persona names for senders/recipients — trait-derived for Normies,
  // ERC-8217 registered names (HotChonks roster, holder-named agents) for
  // chonk/dfz/pow. Decorative: a miss just shows the canonical handle.
  const [fromName, toName] = await Promise.all([
    fromId ? agentName(fromId.collection, fromId.tokenId) : null,
    agentName(identity.collection, identity.tokenId),
  ]);
  const senderLabel = fromName ? `${fromName} (${sender})` : sender;
  const toLabel = toName ? `${toName} (${handle})` : handle;

  // Gate: the caller must hold a token in one of the gated collections.
  if (!held) held = await holderOf(wallet).catch(() => null);
  if (!held)
    return fail('Access requires holding a Chonks, Deadfellaz, Normies or POW NFT token', 403);
  if (!walletAllowed(wallet))
    return fail(`Rate limited: ${WALLET_CAP} faxes per wallet per day`, 429);

  // Document: caller-supplied image > (mode-composited artwork) > sender NFT
  // artwork > text sheet. NFT artwork needs a tokenId, which only `from`
  // supplies — none of the gated collections implement ERC721Enumerable, and
  // public RPCs block getLogs scans, so an unnamed held token can't be
  // located from here.
  const mode = body.mode === 'combine' || body.mode === 'glitch' ? body.mode : 'plain';
  const xorMask = typeof body.xorMask === 'string' ? body.xorMask : 'scanline-4';
  let art: { b64: string; format: 'png' | 'jpeg' } | null = imageB64 ? { b64: imageB64, format: 'png' } : null;
  if (!art && fromId) art = await nftImage(held, fromId.tokenId).catch(() => null);
  let docB64 = art?.b64 ?? null;
  let docFormat: 'png' | 'jpeg' = art?.format ?? 'png';
  let appliedMode: 'plain' | 'glitch' | 'combine' = 'plain';
  if (mode !== 'plain' && art) {
    const src = decodeRaster(art.b64, art.format);
    if (src) {
      const recipCol = GATED_COLLECTIONS.find(c => c.id === identity.collection);
      const recip = mode === 'combine' && recipCol
        ? await nftImage(recipCol, identity.tokenId).catch(() => null)
        : null;
      const rsrc = recip ? decodeRaster(recip.b64, recip.format) : null;
      if (mode === 'combine' && rsrc) {
        docB64 = combineRasters(src, rsrc, xorMask).toString('base64');
        appliedMode = 'combine';
      } else {
        // glitch requested, or combine but the recipient has no fetchable
        // raster — seeded transit corruption instead of failing the fax.
        docB64 = glitchRaster(src, `${sender}->${handle}`, xorMask).toString('base64');
        appliedMode = 'glitch';
      }
      docFormat = 'png';
    }
  }
  if (!docB64) {
    if (!note) return fail('No document: send text, an image, or a qualifying NFT with fetchable art', 422);
    docB64 = renderFaxSheet(senderLabel, toLabel, note).toString('base64');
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
      coverNote: (note || `fax from ${senderLabel}`).slice(0, 140),
      ownerWallet: wallet,
      source: 'agent-tool',
    }),
  });
  const data = await res.json().catch(() => ({})) as { id?: string; trayUrl?: string; error?: string };
  if (!res.ok) return fail(data.error || `relay returned ${res.status}`, 502);

  return NextResponse.json(
    { ok: true, transmissionId: data.id, trayUrl: data.trayUrl, to: handle, from: sender, via: held.id, mode: appliedMode, fromName, toName },
    { headers: CORS },
  );
}
