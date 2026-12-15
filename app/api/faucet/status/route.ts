// GET /api/faucet/status?collection=chonk|pownft
// Public machine state for the world's inventory display: how many loaded
// chonks the faucet wallet still owns on Base, or the remaining/open state of
// the SlotFaucet contract on mainnet for pownft.

import { NextRequest, NextResponse } from 'next/server';
import { faucetRemaining, pownftStatus } from '../../../lib/faucet';

const CORS = { 'Access-Control-Allow-Origin': '*' };

export async function GET(req: NextRequest) {
  const collection = req.nextUrl.searchParams.get('collection');
  if (collection === 'pownft') {
    try {
      const { remaining, open, contract } = await pownftStatus();
      return NextResponse.json({ collection: 'pownft', remaining, open, contract }, { headers: CORS });
    } catch {
      return NextResponse.json({ collection: 'pownft', remaining: null, open: null, contract: null }, { headers: CORS });
    }
  }
  try {
    const { remaining } = await faucetRemaining();
    return NextResponse.json({ collection: 'chonk', remaining }, { headers: CORS });
  } catch {
    return NextResponse.json({ collection: 'chonk', remaining: null }, { headers: CORS });
  }
}
