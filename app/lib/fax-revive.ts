/// Fax Chain revive ("defib") — pay a tip to the dying fax's sender to un-jam
/// the link. Reviving writes `fax-revived:{trayId}` = timestamp, which resets
/// the decay clock for a fresh 72-hour window and re-enables forwarding; the
/// forwarded hop then carries a full 72h timer regardless of depth (the decay
/// table's work is already done — the chain flatlined once).
///
/// The decay mechanics still do their job (urgency, anti-sprawl): revive is a
/// patron mechanic, not a free pass — every window costs 0.002 ETH, paid to
/// the wallet that SENT the dying fax ("the nominated wallet"), falling back
/// to the treasury when the sender handle can't resolve (agent labels, lost
/// data). Repeat revives are allowed; each is a fresh paid window.

import { createPublicClient, http } from 'viem';
import { base } from 'viem/chains';
import { parseFaxHandle, resolveFaxHandleOwner } from './fax-ownership';
import { findSubmittedTx } from './tx-recovery';

export const REVIVE_PRICE_WEI = BigInt('2000000000000000'); // 0.002 ETH — same as the mint fee
export const REVIVE_WINDOW_MS = 72 * 60 * 60 * 1000;

const TREASURY = '0xf251Ca37a80200f7AfefF398DA0338f4C1f01249' as const; // ghostagent.eth
const WORKER_URL = process.env.NEXT_PUBLIC_WORKER_URL || 'https://worker.nftmail.box';
const WORKER_SECRET = process.env.WORKER_SECRET || '';
const WEBHOOK_SECRET = process.env.NFTMAIL_WEBHOOK_SECRET || process.env.WEBHOOK_SECRET || '';

const baseClient = createPublicClient({ chain: base, transport: http('https://mainnet.base.org') });

async function kvGet(key: string): Promise<string | null> {
  try {
    const res = await fetch(WORKER_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(WORKER_SECRET ? { 'X-Worker-Secret': WORKER_SECRET } : {}),
      },
      body: JSON.stringify({ action: 'kvGet', key }),
    });
    if (!res.ok) return null;
    const data = await res.json() as { value: string | null };
    return data.value;
  } catch {
    return null;
  }
}

async function kvPut(key: string, value: string, ownerAddress: string) {
  await fetch(WORKER_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(WORKER_SECRET ? { 'X-Worker-Secret': WORKER_SECRET } : {}),
    },
    body: JSON.stringify({
      action: 'kvPut',
      key,
      value,
      ownerAddress: ownerAddress.toLowerCase(),
      webhookSecret: WEBHOOK_SECRET,
    }),
  });
}

export async function getRevived(trayId: string): Promise<number | null> {
  const raw = await kvGet(`fax-revived:${trayId.toLowerCase()}`);
  if (!raw) return null;
  const n = parseInt(raw, 10);
  return isNaN(n) ? null : n;
}

export async function markRevived(trayId: string, payer: string): Promise<number> {
  const at = Date.now();
  await kvPut(`fax-revived:${trayId.toLowerCase()}`, String(at), payer);
  return at;
}

export async function reviveTxUsed(txHash: string): Promise<boolean> {
  return (await kvGet(`fax-revive-tx:${txHash.toLowerCase()}`)) !== null;
}

export async function markReviveTx(txHash: string, trayId: string, payer: string) {
  await kvPut(`fax-revive-tx:${txHash.toLowerCase()}`, trayId.toLowerCase(), payer);
}

/// The nominated payee: whoever SENT the dying fax. @fax senders resolve
/// on-chain to their token's current owner; anything else (agent labels,
/// unresolvable handles) pays the treasury instead.
export async function revivePayee(fromHandle: string): Promise<`0x${string}`> {
  const local = (fromHandle || '').split('@')[0].toLowerCase();
  if (parseFaxHandle(local)) {
    const owner = await resolveFaxHandleOwner(local).catch(() => null);
    if (owner?.owner) return owner.owner as `0x${string}`;
  }
  return TREASURY;
}

/// Verifies the reviver's on-chain payment on Base: a successful transfer of
/// ≥ REVIVE_PRICE_WEI from `payer` to `payee`. Waits briefly for the receipt
/// (the UI posts the hash straight after broadcast).
export async function verifyReviveTx(
  txHash: `0x${string}`,
  payer: string,
  payee: `0x${string}`,
): Promise<{ ok: true } | { error: string }> {
  if (await reviveTxUsed(txHash)) return { error: 'That transaction has already been used for a revive.' };
  let receipt;
  try {
    receipt = await baseClient.waitForTransactionReceipt({ hash: txHash, timeout: 45_000 });
  } catch {
    return { error: 'Transaction not found yet on Base — try again in a few seconds.' };
  }
  if (receipt.status !== 'success') return { error: 'The payment transaction reverted on Base.' };
  const tx = await baseClient.getTransaction({ hash: txHash }).catch(() => null);
  if (!tx) return { error: 'Could not read the transaction on Base.' };
  if (tx.from.toLowerCase() !== payer.toLowerCase())
    return { error: 'The payment did not come from your wallet.' };
  if (!tx.to || tx.to.toLowerCase() !== payee.toLowerCase())
    return { error: `The payment did not go to the nominated wallet (${payee.slice(0, 8)}…).` };
  if (tx.value < REVIVE_PRICE_WEI)
    return { error: 'The payment is below the 0.002 ETH revive tip.' };
  return { ok: true };
}

/// Hash-lost recovery. Mobile wallets deep-link out of the browser to confirm
/// the tip, and Chrome can kill the tab meanwhile — the payment lands on Base
/// but the hash never reaches the page. Finds the newest unused payer→payee
/// transfer at/above the tip in the payer's recent transactions, then
/// verifyReviveTx re-checks it on-chain.
export async function findRevivePayment(
  payer: string,
  payee: `0x${string}`,
): Promise<{ txHash: `0x${string}` } | { error: string }> {
  return findSubmittedTx({ payer, to: payee, chainId: 8453, minValueWei: REVIVE_PRICE_WEI, used: reviveTxUsed });
}
