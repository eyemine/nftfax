// POST /api/faucet/verify
// { number: '47' } -> { ok: true }
// Presence-gate check only — used by the external POWNFT claim page, where the
// visitor then does their own claim() transaction. Does not dispense anything.

import { NextRequest, NextResponse } from 'next/server';
import { ipAllowed, verifyFaucetNumber } from '../../../lib/faucet';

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
    return NextResponse.json({ ok: false }, { status: 429, headers: CORS });

  const body = await req.json().catch(() => null);
  const { number, collection } = (body && typeof body === 'object' ? body : {}) as { number?: unknown; collection?: unknown };
  const hit = verifyFaucetNumber(number, typeof collection === 'string' ? collection : undefined);
  return NextResponse.json({ ok: hit !== null, collection: hit }, { headers: CORS });
}
