/// Hash-lost recovery, shared by every flow that pays on-chain then posts the
/// hash. Mobile wallets deep-link out of the browser to confirm, and Chrome
/// can kill the tab meanwhile — the transaction lands but the hash never
/// reaches the page. Etherscan's multichain API lists the payer's recent
/// transactions; filters narrow it to the one this flow was waiting for.
///
/// `inputContains` matches against calldata — mint and save calls encode the
/// trayId as a trailing string param, so the hex substring pins the match to
/// exactly the fax being recorded, no false positives.

const ETHERSCAN_API_KEY = process.env.ETHERSCAN_API_KEY || '';
const WINDOW_MS = 24 * 60 * 60 * 1000;

export interface TxLookup {
  payer: string;
  /// Contract or wallet the transaction was sent to.
  to: string;
  /// Etherscan multichain chain id (8453 Base, 100 Gnosis).
  chainId: number;
  /// Hex substring(s) that must appear in the calldata (e.g. a trayId) —
  /// any one match qualifies.
  inputContains?: string | string[];
  /// Minimum native value in wei.
  minValueWei?: bigint;
  /// Reject a hash already consumed by an earlier stamp.
  used?: (txHash: string) => Promise<boolean>;
}

export async function findSubmittedTx(
  q: TxLookup,
): Promise<{ txHash: `0x${string}` } | { error: string }> {
  if (!ETHERSCAN_API_KEY)
    return { error: 'Payment lookup is not configured — paste the transaction hash from your wallet.' };
  const url = `https://api.etherscan.io/v2/api?chainid=${q.chainId}&module=account&action=txlist`
    + `&address=${q.payer}&startblock=0&endblock=99999999&page=1&offset=25&sort=desc&apikey=${ETHERSCAN_API_KEY}`;
  const json = await fetch(url, { cache: 'no-store' })
    .then((r) => r.json())
    .catch(() => null) as {
      status?: string;
      result?: Array<{ hash: string; to: string; value: string; input?: string; isError: string; timeStamp: string }> | string;
    } | null;
  if (!json || !Array.isArray(json.result))
    return { error: 'Could not look up recent transactions — paste the transaction hash from your wallet.' };
  const cutoff = Math.floor((Date.now() - WINDOW_MS) / 1000);
  const wants = [q.inputContains ?? []].flat().map((s) => s.toLowerCase()).filter(Boolean);
  for (const tx of json.result) {
    if (tx.isError !== '0') continue;
    if ((tx.to || '').toLowerCase() !== q.to.toLowerCase()) continue;
    if (Number(tx.timeStamp) < cutoff) continue;
    if (wants.length && !wants.some((w) => (tx.input || '').toLowerCase().includes(w))) continue;
    if (q.minValueWei !== undefined) {
      try { if (BigInt(tx.value) < q.minValueWei) continue; } catch { continue; }
    }
    if (q.used && (await q.used(tx.hash))) continue;
    return { txHash: tx.hash as `0x${string}` };
  }
  return { error: 'No matching transaction found in your recent history — paste the transaction hash.' };
}
