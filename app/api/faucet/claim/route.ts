// POST /api/faucet/claim
// { collection: 'chonk', address: '0x…', number: '47' }
// Dispenses one chonk from the faucet wallet on Base. The two-digit number
// is the in-world presence proof: it is only ever shown on the machine's
// display inside OgarVerse, rotating every 90 s (see app/lib/faucet.ts).

import { NextRequest, NextResponse } from 'next/server';
import { claimChonk, ipAllowed, resolveRecipient, verifyFaucetNumber } from '../../../lib/faucet';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type',
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

export async function POST(req: NextRequest) {
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'local';
  if (!ipAllowed(ip))
    return NextResponse.json({ ok: false, error: 'Too many pulls — give the machine a breather' }, { status: 429, headers: CORS });

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object')
    return NextResponse.json({ ok: false, error: 'Bad request' }, { status: 400, headers: CORS });

  const { collection, address, number } = body as { collection?: unknown; address?: unknown; number?: unknown };
  if (collection !== 'chonk')
    return NextResponse.json({ ok: false, error: 'Unknown machine' }, { status: 400, headers: CORS });
  if (typeof address !== 'string' || !address.trim())
    return NextResponse.json({ ok: false, error: 'Paste a 0x… address or name.eth' }, { status: 400, headers: CORS });
  const recipient = await resolveRecipient(address);
  if (!recipient)
    return NextResponse.json({ ok: false, error: 'Cannot resolve that address — use 0x… or an ENS name' }, { status: 400, headers: CORS });
  if (verifyFaucetNumber(number, 'chonk') !== 'chonk')
    return NextResponse.json({ ok: false, error: 'That is not the number on the machine' }, { status: 403, headers: CORS });

  const result = await claimChonk(recipient);
  if ('error' in result)
    return NextResponse.json({ ok: false, error: result.error }, { status: 409, headers: CORS });
  return NextResponse.json({ ...result, to: recipient }, { headers: CORS });
}
