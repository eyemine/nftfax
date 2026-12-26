/// POST /api/tray/[id]/mint   { local, ownerWallet, baseTx?, baseTokenId?, ipfsCid? }
///
/// "Mint to Base" — the collectible verb of the chain-letter game. Records that
/// a received fax was minted to Base as a tradeable 1-bit artifact and persists
/// it (drops the decay TTL).
///
/// PROPAGATION GATE (fail-CLOSED): a fax can only be minted AFTER its recipient
/// has forwarded it onward (tray-fwd:{id} must be set). This enforces the chain
/// letter — you must pass the chain on before you can claim the collectible.

import { NextRequest, NextResponse } from 'next/server';
import { transferMintCredit } from '@/app/lib/fax-credits';
import { verifyMintTx } from '@/app/lib/mint-verify';
import { requireSessionWallet, sessionForwardHeaders } from '@/app/lib/wallet-session';
import { findSubmittedTx } from '@/app/lib/tx-recovery';
import { MINT_CONFIG } from '@/app/lib/contracts';

const WORKER_URL = process.env.NEXT_PUBLIC_WORKER_URL || 'https://worker.nftmail.box';
const WORKER_SECRET = process.env.WORKER_SECRET || '';
const WEBHOOK_SECRET = process.env.NFTMAIL_WEBHOOK_SECRET || process.env.WEBHOOK_SECRET || '';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

function workerHeaders(): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  if (WORKER_SECRET) h['X-Worker-Secret'] = WORKER_SECRET;
  return h;
}

interface InboxFax {
  id: string;
  forwarded?: boolean;
  forwardedTrayId?: string;
  encrypted?: boolean;
  channel?: string;
  mintedBase?: { mintedAt: number; baseTx: string | null; baseTokenId: string | number | null } | null;
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await req.json().catch(() => ({})) as {
    local?: string;
    ownerWallet?: string;
    baseTx?: string;
    baseTokenId?: string | number;
    ipfsCid?: string;
    arweaveUri?: string;
    recover?: boolean;
  };
  const local = (body.local || '').toLowerCase().trim().replace(/@nftmail\.box$/, '');
  const wallet = (body.ownerWallet || '').trim();

  if (!id) return NextResponse.json({ error: 'Missing tray id' }, { status: 400, headers: NO_STORE });
  if (!local) return NextResponse.json({ error: 'Missing local' }, { status: 400, headers: NO_STORE });
  if (!wallet || !/^0x[a-fA-F0-9]{40}$/.test(wallet)) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401, headers: NO_STORE });
  }

  const session = requireSessionWallet(req, wallet);
  if ('error' in session) {
    return NextResponse.json({ error: session.error }, { status: session.status, headers: NO_STORE });
  }

  // Next.js standalone can misreport nextUrl.origin as https:// against its own
  // plain-HTTP internal listener (behind an nginx TLS-terminating proxy), which
  // breaks this same-origin self-fetch with an SSL handshake error. Force http
  // for the internal hop; only used for our own ownership-check route.
  const internalOrigin = `http://${req.nextUrl.hostname}:${req.nextUrl.port || process.env.PORT || 3000}`;

  try {
    const listRes = await fetch(
      `${internalOrigin}/api/tray/inbox?local=${encodeURIComponent(local)}&wallet=${encodeURIComponent(wallet)}`,
      { cache: 'no-store', headers: sessionForwardHeaders(req) },
    );
    if (!listRes.ok) {
      const err = await listRes.json().catch(() => ({})) as { error?: string };
      return NextResponse.json({ error: err.error || 'Ownership check failed' }, { status: listRes.status, headers: NO_STORE });
    }
    const { faxes = [] } = await listRes.json() as { faxes?: InboxFax[] };
    const fax = faxes.find((f) => f.id === id);
    if (!fax) {
      return NextResponse.json({ error: 'Fax not found in your fax-tray (it may have decayed).' }, { status: 404, headers: NO_STORE });
    }
    if (fax.encrypted || fax.channel === 'private') {
      return NextResponse.json({ error: 'Private (encrypted) faxes cannot be minted to the public chain.' }, { status: 400, headers: NO_STORE });
    }
    if (!fax.forwarded && !body.baseTx && !body.recover) {
      return NextResponse.json({
        error: 'Forward this fax before minting. The chain letter must be passed on to unlock the Base mint.',
        code: 'FORWARD_REQUIRED',
      }, { status: 403, headers: NO_STORE });
    }
    if (fax.mintedBase) {
      return NextResponse.json({
        error: 'This fax has already been minted to Base.',
        code: 'ALREADY_MINTED',
      }, { status: 409, headers: NO_STORE });
    }
    /// `recover: true` — the wallet deep-link killed the page before the mint
    /// hash returned. The mint calldata embeds the trayId, so scanning the
    /// payer's recent transactions to the mint contract finds exactly it.
    if (!body.baseTx && body.recover) {
      const candidates = [fax.forwardedTrayId, id].filter((t): t is string => !!t);
      const found = await findSubmittedTx({ payer: wallet, to: MINT_CONFIG.contract, chainId: MINT_CONFIG.chain.id, inputContains: candidates });
      if ('error' in found) {
        return NextResponse.json({ error: found.error, code: 'TX_NOT_FOUND' }, { status: 404, headers: NO_STORE });
      }
      body.baseTx = found.txHash;
    }

    // Only record what Base confirms: the receipt must be a successful
    // FaxMinted for this fax (the forwarded hop is what gets minted). 425 tells
    // the client to retry while the transaction is still unconfirmed.
    if (!body.baseTx) {
      return NextResponse.json({ error: 'Missing Base mint transaction', code: 'TX_REQUIRED' }, { status: 400, headers: NO_STORE });
    }
    const verdict = await verifyMintTx(body.baseTx, [fax.forwardedTrayId, id].filter((t): t is string => !!t));
    if (verdict.status === 'pending') {
      return NextResponse.json({ error: 'Mint transaction not confirmed yet', code: 'TX_PENDING' }, { status: 425, headers: NO_STORE });
    }
    if (verdict.status === 'invalid') {
      return NextResponse.json({ error: verdict.reason, code: 'TX_INVALID' }, { status: 400, headers: NO_STORE });
    }
    body.baseTokenId = verdict.mint.tokenId;

    // v2 credit economy: minting spends one credit from the minter and credits
    // the next recipient (the player who received the forwarded hop) +1.
    if (fax.forwardedTrayId) {
      try {
        const fwdRes = await fetch(WORKER_URL, {
          method: 'POST',
          headers: workerHeaders(),
          body: JSON.stringify({ action: 'getTrayDocument', id: fax.forwardedTrayId, secret: WEBHOOK_SECRET }),
          cache: 'no-store',
        });
        const fwdDoc = await fwdRes.json().catch(() => ({})) as Record<string, unknown>;
        const nextRecipient = (fwdDoc.to as string | undefined)?.split('@')[0].toLowerCase();
        if (nextRecipient) {
          await transferMintCredit(local, nextRecipient, wallet);
        }
      } catch (cause: unknown) {
        const message = cause instanceof Error ? cause.message : 'Mint credit transfer failed';
        return NextResponse.json({ error: message }, { status: 402, headers: NO_STORE });
      }
    }

    const res = await fetch(WORKER_URL, {
      method: 'POST',
      headers: workerHeaders(),
      body: JSON.stringify({
        action: 'markTrayMinted',
        secret: WEBHOOK_SECRET,
        trayId: id,
        forwardedTrayId: fax.forwardedTrayId || undefined,
        local,
        baseTx: body.baseTx || null,
        baseTokenId: body.baseTokenId ?? null,
        ipfsCid: body.ipfsCid || null,
        // Recorded so a token can be repointed at its Arweave backup via
        // setTokenURI if IPFS becomes unavailable. Previously the pin route
        // returned this and it was dropped, leaving backups unreachable.
        arweaveUri: body.arweaveUri || null,
      }),
    });
    const data = await res.json();
    // The received doc can decay before its mint is recorded (8-day KV TTL,
    // mint-record POST lost to a killed tab, or a long-delayed mint). The NFT
    // is still real — persist the minted hop + record via the path that
    // doesn't need the received doc.
    if (res.status === 404) {
      const mintedTrayId = fax.forwardedTrayId || id;
      try {
        await fetch(WORKER_URL, {
          method: 'POST',
          headers: workerHeaders(),
          body: JSON.stringify({
            action: 'ensureMintedDoc',
            secret: WEBHOOK_SECRET,
            trayId: mintedTrayId,
            local,
            tokenId: body.baseTokenId ?? verdict.mint.tokenId,
            txHash: body.baseTx || null,
          }),
        });
      } catch { /* best-effort */ }
      return NextResponse.json({ status: 'ok', trayId: mintedTrayId, degraded: true }, { headers: NO_STORE });
    }
    return NextResponse.json(data, { status: res.status, headers: NO_STORE });
  } catch {
    return NextResponse.json({ error: 'Mint failed' }, { status: 502, headers: NO_STORE });
  }
}
