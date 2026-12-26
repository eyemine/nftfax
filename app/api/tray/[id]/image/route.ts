/// GET /api/tray/[id]/image — a public fax's bitmap as bytes.
///
/// The tray document carries its image as base64 inside JSON, which is right
/// for the permalink page but wrong for a grid: the exhibit shows a row of
/// recent public transmissions and needs a URL per fax that next/image can
/// resize. This serves the bitmap directly, memoised in-process — a fax's
/// pixels never change after it is sent, even though the document itself
/// decays after eight days.
///
/// Public faxes only. Encrypted/private documents return 404 with no bytes.

import { NextRequest, NextResponse } from 'next/server';

const WORKER_URL = process.env.NEXT_PUBLIC_WORKER_URL || 'https://worker.nftmail.box';
const WORKER_SECRET = process.env.WORKER_SECRET || '';
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || '';
const ENVIO_GRAPHQL_URL = process.env.ENVIO_GRAPHQL_URL || '';

interface CachedImage { body: Buffer; type: string }
const MAX_CACHED = 400;
const cache = new Map<string, CachedImage>();

function remember(id: string, img: CachedImage) {
  if (cache.size >= MAX_CACHED) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(id, img);
}

const HEADERS = (type: string) => ({
  'Content-Type': type,
  // One hour, NOT immutable: bitmaps have needed repair in place (f4085910ec1d),
  // and a day-long immutable cache pinned the wrong image on every display.
  'Cache-Control': 'public, max-age=3600, s-maxage=3600',
});

/// The tray doc decays after eight days, but a minted hop's artwork is pinned
/// at tokenURI forever — resolve the token id from the indexer's FaxMinted
/// record for this tray and serve the same bytes as /api/metadata/[id]/image.
async function findMintTokenId(trayId: string): Promise<number | null> {
  if (!ENVIO_GRAPHQL_URL) return null;
  try {
    const res = await fetch(ENVIO_GRAPHQL_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: `query MintByTray($trayId: String!) {
          NFTFaxCollectibleV2_FaxMinted(where: { trayId: { _eq: $trayId } } limit: 1) { mintedTokenId }
        }`,
        variables: { trayId },
      }),
      cache: 'no-store',
    });
    const json = await res.json() as { data?: { NFTFaxCollectibleV2_FaxMinted?: { mintedTokenId: string | number }[] } };
    const n = Number(json.data?.NFTFaxCollectibleV2_FaxMinted?.[0]?.mintedTokenId);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f]{6,32}$/i.test(id)) return NextResponse.json({ error: 'Invalid id' }, { status: 400 });
  const key = id.toLowerCase();

  const hit = cache.get(key);
  if (hit) return new NextResponse(new Uint8Array(hit.body), { headers: { ...HEADERS(hit.type), 'X-Cache': 'HIT' } });

  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (WORKER_SECRET) headers['X-Worker-Secret'] = WORKER_SECRET;
    const res = await fetch(WORKER_URL, {
      method: 'POST', headers,
      body: JSON.stringify({ action: 'getTrayDocument', id: key, secret: WEBHOOK_SECRET }),
      cache: 'no-store',
    });
    if (res.ok) {
      const doc = await res.json() as { dataBase64?: string; format?: string; encrypted?: boolean };
      if (doc.dataBase64 && !doc.encrypted) {
        const img: CachedImage = { body: Buffer.from(doc.dataBase64, 'base64'), type: doc.format === 'png' ? 'image/png' : 'image/jpeg' };
        remember(key, img);
        return new NextResponse(new Uint8Array(img.body), { headers: { ...HEADERS(img.type), 'X-Cache': 'MISS' } });
      }
    }

    // Decayed (or imageless) doc — fall back to the minted token's pinned
    // artwork. next/image needs same-origin bytes, so proxy the metadata
    // image internally rather than redirecting to IPFS.
    const tokenId = await findMintTokenId(key);
    if (tokenId) {
      const internal = `http://${req.nextUrl.hostname}:${req.nextUrl.port || process.env.PORT || 3000}`;
      const imgRes = await fetch(`${internal}/api/metadata/${tokenId}/image`, { cache: 'no-store' });
      const type = imgRes.headers.get('content-type') || '';
      if (imgRes.ok && type.startsWith('image/')) {
        const img: CachedImage = { body: Buffer.from(await imgRes.arrayBuffer()), type };
        remember(key, img);
        return new NextResponse(new Uint8Array(img.body), { headers: { ...HEADERS(type), 'X-Cache': 'MISS', 'X-Image-Source': 'minted-artwork' } });
      }
    }

    return NextResponse.json({ error: res.ok ? 'No public image' : 'Fax not found' }, { status: res.ok ? 404 : (res.status === 404 ? 404 : 502), headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return NextResponse.json({ error: 'Lookup failed' }, { status: 502, headers: { 'Cache-Control': 'no-store', 'Retry-After': '3' } });
  }
}
