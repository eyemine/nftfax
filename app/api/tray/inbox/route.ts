/// GET /api/tray/inbox?local=<mailbox>&wallet=<0x...>
///
/// In-Tray gallery listing for the standalone NFTfax app. Returns light
/// metadata (NO bitmap) for every fax received by `local`, enriched with the
/// chain-letter game flags (forwarded / mintedBase / savedGnosis).
///
/// Ownership is enforced fail-CLOSED: the caller's wallet must match the
/// on-chain controller of `local`, otherwise a wallet could enumerate someone
/// else's received-fax metadata.

import { NextRequest, NextResponse } from 'next/server';
import { parseFaxHandle, verifyFaxHandleOwner } from '@/app/lib/fax-ownership';
import { requireSessionWallet } from '@/app/lib/wallet-session';
import { getRevived } from '@/app/lib/fax-revive';


const WORKER_URL = process.env.NEXT_PUBLIC_WORKER_URL || 'https://worker.nftmail.box';
const WORKER_SECRET = process.env.WORKER_SECRET || '';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const local = (searchParams.get('local') || '').toLowerCase().trim().replace(/@nftmail\.box$/, '');
  const wallet = (searchParams.get('wallet') || '').trim();

  if (!local) {
    return NextResponse.json({ error: 'Missing local' }, { status: 400, headers: NO_STORE });
  }
  if (!wallet || !/^0x[a-fA-F0-9]{40}$/.test(wallet)) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401, headers: NO_STORE });
  }

  const session = requireSessionWallet(req, wallet);
  if ('error' in session) {
    return NextResponse.json({ error: session.error }, { status: session.status, headers: NO_STORE });
  }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (WORKER_SECRET) headers['X-Worker-Secret'] = WORKER_SECRET;

  try {
    // An @fax handle IS an NFT, so verify against the chain rather than the
    // worker's KV registry. resolveAddress returns { exists: false } for any
    // unregistered handle, and the old code only verified when exists === true
    // — so most fax-receiving handles were readable by ANY wallet. It also
    // rejected the true owner whenever the registry's recorded owner was stale.
    if (parseFaxHandle(local)) {
      const auth = await verifyFaxHandleOwner(local, wallet);
      if (!auth.authorized) {
        return NextResponse.json({ error: auth.reason }, { status: auth.status ?? 403, headers: NO_STORE });
      }
    } else {
      const resolveRes = await fetch(WORKER_URL, {
        method: 'POST',
        headers,
        body: JSON.stringify({ action: 'resolveAddress', name: local }),
        cache: 'no-store',
      });
      if (!resolveRes.ok) {
        return NextResponse.json({ error: 'Could not verify mailbox ownership. Try again.' }, { status: 503, headers: NO_STORE });
      }
      const resolved = await resolveRes.json() as Record<string, unknown>;
      if (resolved.exists === false) {
        return NextResponse.json({ error: 'Mailbox does not exist.' }, { status: 404, headers: NO_STORE });
      }
      const controller = (resolved.onChainOwner as string | undefined)?.toLowerCase();
      if (!controller) {
        return NextResponse.json({
          error: 'Ownership could not be verified. Connect the wallet that controls this mailbox.',
        }, { status: 403, headers: NO_STORE });
      }
      if (controller !== wallet.toLowerCase()) {
        return NextResponse.json({ error: 'Wallet does not match the registered owner' }, { status: 403, headers: NO_STORE });
      }
    }

    const res = await fetch(WORKER_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'listTrayInbox', local }),
      cache: 'no-store',
    });
    const data = await res.json() as { faxes?: Array<{ id: string; channel?: string; encrypted?: boolean; revivedAt?: number }> };

    // Standalone app is PUBLIC chain-letter only — filter out any private/encrypted faxes.
    if (Array.isArray(data.faxes)) {
      data.faxes = data.faxes.filter((f) => f.channel !== 'private' && !f.encrypted);
      // Merge revive stamps: a paid revive resets the decay clock client-side.
      await Promise.all(data.faxes.map(async (f) => {
        const revivedAt = await getRevived(f.id);
        if (revivedAt) f.revivedAt = revivedAt;
      }));
    }

    return NextResponse.json(data, { status: res.status, headers: NO_STORE });
  } catch {
    return NextResponse.json({ error: 'Inbox lookup failed' }, { status: 502, headers: NO_STORE });
  }
}
