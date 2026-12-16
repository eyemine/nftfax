/// /api/fax-alias — deadfellaz "dead" alias claims + lookups.
///
/// GET  ?alias=deadjimmy          -> { ok, handle: 'dfz.7837', address: 'dfz.7837@fax' }
/// GET  ?handle=dfz.7837          -> { ok, alias: 'deadjimmy' | null }
/// GET  ?collection=deadfellaz    -> { ok, aliases: { '7837': 'deadjimmy' } }
/// POST { handle, alias }         -> claim/rename (wallet session required);
///                                   alias: '' releases the token's alias.
///
/// Ownership is verified on-chain every claim — a traded NFT's name belongs
/// to whoever holds it now, and only they can rename it.

import { NextRequest, NextResponse } from 'next/server';
import { parseFaxHandle, verifyFaxHandleOwner } from '@/app/lib/fax-ownership';
import { requireSessionWallet } from '@/app/lib/wallet-session';
import {
  aliasForToken,
  aliasesForCollection,
  claimAlias,
  clearAlias,
  resolveFaxAlias,
  validateAlias,
} from '@/app/lib/fax-alias';
import type { CollectionKey } from '@/app/lib/theme';

export async function GET(req: NextRequest) {
  const alias = req.nextUrl.searchParams.get('alias');
  if (alias) {
    const entry = resolveFaxAlias(alias);
    if (!entry) return NextResponse.json({ ok: false, error: 'No such alias' }, { status: 404 });
    return NextResponse.json({ ok: true, alias: entry.alias, handle: entry.handle, address: `${entry.handle}@fax` });
  }

  const handle = req.nextUrl.searchParams.get('handle');
  if (handle) {
    const identity = parseFaxHandle(handle);
    if (!identity) return NextResponse.json({ ok: false, error: 'Not a recognised @fax handle' }, { status: 400 });
    return NextResponse.json({ ok: true, alias: aliasForToken(identity.collection, identity.tokenId) });
  }

  const collection = req.nextUrl.searchParams.get('collection') as CollectionKey | null;
  if (collection) {
    return NextResponse.json({ ok: true, aliases: aliasesForCollection(collection) });
  }

  return NextResponse.json({ ok: false, error: 'Pass ?alias=, ?handle= or ?collection=' }, { status: 400 });
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null) as { handle?: string; alias?: string } | null;
  const handle = (body?.handle || '').trim().toLowerCase();
  if (!handle || !parseFaxHandle(handle)) {
    return NextResponse.json({ ok: false, error: 'Pass the canonical handle (e.g. dfz.7837).' }, { status: 400 });
  }

  const session = requireSessionWallet(req);
  if ('error' in session) {
    return NextResponse.json({ ok: false, error: session.error }, { status: session.status });
  }

  const ownership = await verifyFaxHandleOwner(handle, session.wallet);
  if (!ownership.authorized) {
    return NextResponse.json(
      { ok: false, error: ownership.reason || 'This wallet does not own that NFT.' },
      { status: ownership.status || 403 },
    );
  }

  const alias = (body?.alias || '').trim().toLowerCase();
  if (!alias) {
    const removed = clearAlias(handle);
    return NextResponse.json({ ok: true, removed });
  }

  const identity = parseFaxHandle(handle)!;
  const invalid = validateAlias(identity.collection, alias);
  if (invalid) return NextResponse.json({ ok: false, error: invalid }, { status: 400 });

  const result = claimAlias(handle, alias, session.wallet);
  if (!result.ok) return NextResponse.json({ ok: false, error: result.error }, { status: result.status });
  return NextResponse.json({ ok: true, alias: result.entry.alias, handle: result.entry.handle, address: `${result.entry.handle}@fax` });
}
