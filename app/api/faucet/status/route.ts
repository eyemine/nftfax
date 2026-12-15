// GET /api/faucet/status?collection=chonk
// Public machine state for the world's inventory display: how many loaded
// chonks the faucet wallet still owns on-chain.

import { NextResponse } from 'next/server';
import { faucetRemaining } from '../../../lib/faucet';

const CORS = { 'Access-Control-Allow-Origin': '*' };

export async function GET() {
  try {
    const { remaining } = await faucetRemaining();
    return NextResponse.json({ collection: 'chonk', remaining }, { headers: CORS });
  } catch {
    return NextResponse.json({ collection: 'chonk', remaining: null }, { headers: CORS });
  }
}
