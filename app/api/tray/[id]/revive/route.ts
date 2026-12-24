/// GET  /api/tray/{id}/revive — revive quote: the nominated payee (the dying
///        fax's sender wallet, treasury fallback) + price + current state.
/// POST /api/tray/{id}/revive { txHash } — verify the Base payment from the
///        caller's wallet, then stamp fax-revived:{id} so the link gets a
///        fresh 72-hour window and becomes forwardable again.
///
/// Any wallet may revive (patron model — a fan can rescue someone else's
/// chain); only the tray owner can forward afterwards, as before.

import { NextRequest, NextResponse } from 'next/server';
import { requireSessionWallet } from '@/app/lib/wallet-session';
import {
  REVIVE_PRICE_WEI,
  findRevivePayment,
  getRevived,
  markRevived,
  markReviveTx,
  revivePayee,
  verifyReviveTx,
} from '@/app/lib/fax-revive';

const WORKER_URL = process.env.NEXT_PUBLIC_WORKER_URL || 'https://worker.nftmail.box';
const WORKER_SECRET = process.env.WORKER_SECRET || '';
const WEBHOOK_SECRET = process.env.NFTMAIL_WEBHOOK_SECRET || process.env.WEBHOOK_SECRET || '';

interface ChainDoc {
  from?: string;
  to?: string;
  createdAt?: number;
  forwarded?: boolean;
  mintedBase?: unknown;
  savedGnosis?: unknown;
  chainDepth?: number;
}

async function getChainDocument(id: string): Promise<ChainDoc | null> {
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (WORKER_SECRET) headers['X-Worker-Secret'] = WORKER_SECRET;
    if (WEBHOOK_SECRET) headers['X-Webhook-Secret'] = WEBHOOK_SECRET;
    const res = await fetch(WORKER_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'getTrayDocument', id, secret: WEBHOOK_SECRET }),
      cache: 'no-store',
    });
    if (!res.ok) return null;
    return await res.json() as ChainDoc;
  } catch {
    return null;
  }
}

/// Revive is a hops 1–5 mechanic. Hop 6+ is the designed dead zone — the
/// credit economy stops rewarding forwards there and the decay table is meant
/// to force a mint or kill the chain, so a paid bypass would break the game.
const unrevivable = (doc: ChainDoc) =>
  doc.forwarded ? 'This fax was already forwarded — the chain moved on.'
    : doc.mintedBase ? 'This fax is already permanent (minted).'
    : doc.savedGnosis ? 'This fax is already permanent (saved).'
    : (doc.chainDepth ?? 1) > 5 ? 'Hop 6+ links cannot be revived — the line is terminal. Mint a live hop or start a new chain.'
    : null;

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const doc = await getChainDocument(id);
  if (!doc) return NextResponse.json({ error: 'Fax not found' }, { status: 404 });
  const blocked = unrevivable(doc);
  const payee = await revivePayee(doc.from || '');
  const revivedAt = await getRevived(id);
  return NextResponse.json({
    payee,
    amountWei: '0x' + REVIVE_PRICE_WEI.toString(16),
    amountEth: '0.002',
    chain: 'base',
    from: doc.from || null,
    revivedAt,
    revivable: !blocked,
    blockedReason: blocked,
  });
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await req.json().catch(() => null) as { txHash?: string; recover?: boolean; ownerWallet?: string } | null;
  const session = requireSessionWallet(req, body?.ownerWallet);
  if ('error' in session) {
    return NextResponse.json({ error: session.error }, { status: session.status });
  }
  const payer = session.wallet;
  let txHash = body?.txHash;
  if (txHash !== undefined && (typeof txHash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(txHash))) {
    return NextResponse.json({ error: 'txHash: a Base transaction hash is required' }, { status: 400 });
  }

  const doc = await getChainDocument(id);
  if (!doc) return NextResponse.json({ error: 'Fax not found' }, { status: 404 });
  const blocked = unrevivable(doc);
  if (blocked) return NextResponse.json({ error: blocked }, { status: 409 });

  const payee = await revivePayee(doc.from || '');

  /// `recover: true` when the caller paid but lost the hash — the wallet
  /// deep-link can destroy the page before eth_sendTransaction resolves.
  if (!txHash) {
    if (!body?.recover) {
      return NextResponse.json({ error: 'txHash: a Base transaction hash is required' }, { status: 400 });
    }
    const found = await findRevivePayment(payer, payee);
    if ('error' in found) return NextResponse.json({ error: found.error }, { status: 404 });
    txHash = found.txHash;
  }

  const verdict = await verifyReviveTx(txHash as `0x${string}`, payer, payee);
  if ('error' in verdict) return NextResponse.json({ error: verdict.error }, { status: 402 });

  const revivedAt = await markRevived(id, payer);
  await markReviveTx(txHash, id, payer);
  return NextResponse.json({ ok: true, revivedAt, payee, txHash, windowMs: 72 * 60 * 60 * 1000 });
}
