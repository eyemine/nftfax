// Faucet core for the OgarVerse slot-machine demo (WIP meetup 2026-12-17).
//
// Presence gate: each world machine displays a two-digit number that rotates
// every 90 s. That number is
//   (first two bytes of HMAC-SHA256(secret, "floor(now/90s):collection")) mod 100
// where the secret is shared with the module host via FAUCET_CODE_SECRET.
// This route re-derives it for the current and previous window (grace for a
// visitor who read the number just as it turned over), so a correct pick
// proves the claimer was in-world — no sync calls to the world host.
//
// One claim per address is kept in a JSON ledger (best-effort persistence;
// the durable truth is on-chain ownership: a dispensed token simply leaves
// the faucet wallet). Per-IP and global caps are belt-and-braces for the
// demo evening.

import { createHmac } from 'crypto';
import { existsSync, readFileSync, mkdirSync, openSync, writeFileSync, fsyncSync, closeSync, renameSync } from 'fs';
import { dirname } from 'path';
import { createPublicClient, createWalletClient, http, parseAbi, type Address, type Hex } from 'viem';
import { normalize } from 'viem/ens';
import { privateKeyToAccount } from 'viem/accounts';
import { base, mainnet } from 'viem/chains';
import { BASE_CHAIN } from './contracts';
import { CHONKS_MAIN_CONTRACT } from './chonks';

const PERIOD_MS = 90_000;
const FAUCET_ABI = parseAbi([
  'function ownerOf(uint256) view returns (address)',
  'function safeTransferFrom(address from, address to, uint256 tokenId)',
]);

const publicClient = createPublicClient({
  chain: base,
  transport: http(process.env.FAUCET_BASE_RPC || BASE_CHAIN.rpcUrl),
  batch: { multicall: true },
});

// ---- rotating number ------------------------------------------------------

function displayNumberAt(secret: string, windowIndex: number, collection: string): string {
  const digest = createHmac('sha256', secret).update(`${windowIndex}:${collection}`).digest();
  return String(((digest[0] * 256 + digest[1]) % 100)).padStart(2, '0');
}

// Each machine shows its own number: HMAC over "window:collection". Returns
// the collection the pick belongs to ('chonk' | 'pownft'), or null. Pass
// `collection` to check one machine only.
export function verifyFaucetNumber(pick: unknown, collection?: string, now = Date.now()): string | null {
  const secret = process.env.FAUCET_CODE_SECRET;
  if (!secret) return null;
  if (typeof pick !== 'string' || !/^[0-9]{2}$/.test(pick)) return null;
  const w = Math.floor(now / PERIOD_MS);
  for (const id of collection ? [collection] : ['chonk', 'pownft'])
    if (pick === displayNumberAt(secret, w, id) || pick === displayNumberAt(secret, w - 1, id)) return id;
  return null;
}

// ---- inventory ------------------------------------------------------------

export function faucetTokenIds(): bigint[] {
  return (process.env.FAUCET_TOKEN_IDS || '')
    .split(',').map(s => s.trim()).filter(s => /^\d{1,10}$/.test(s))
    .map(s => BigInt(s));
}

function faucetAddress(): Address | null {
  const pk = process.env.FAUCET_RELAYER_PRIVATE_KEY;
  if (!pk) return null;
  return privateKeyToAccount(pk.startsWith('0x') ? pk as Hex : `0x${pk}` as Hex).address;
}

// TokenIds from FAUCET_TOKEN_IDS still owned by the faucet wallet — the
// live, on-chain source of truth for remaining stock.
export async function faucetRemaining(): Promise<{ remaining: number; available: bigint[] }> {
  const owner = faucetAddress();
  const ids = faucetTokenIds();
  if (!owner || ids.length === 0) return { remaining: 0, available: [] };
  const owners = await publicClient.multicall({
    allowFailure: true,
    contracts: ids.map((id) => ({
      address: CHONKS_MAIN_CONTRACT as Address,
      abi: FAUCET_ABI,
      functionName: 'ownerOf' as const,
      args: [id],
    })),
  });
  const available = ids.filter((_, i) =>
    owners[i].status === 'success' &&
    (owners[i].result as string).toLowerCase() === owner.toLowerCase());
  return { remaining: available.length, available };
}

// ---- claim ledger ----------------------------------------------------------

const LEDGER_FILE = process.env.FAUCET_STATE_FILE || `${process.cwd()}/.faucet-claims.json`;
const ledger = new Set<string>(); // lowercased addresses that already claimed

function loadLedger() {
  try {
    if (existsSync(LEDGER_FILE)) {
      const parsed = JSON.parse(readFileSync(LEDGER_FILE, 'utf8'));
      if (Array.isArray(parsed.claimed)) for (const a of parsed.claimed)
        if (typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a)) ledger.add(a.toLowerCase());
    }
  } catch { /* empty or unreadable ledger starts clean */ }
}
let ledgerLoaded = false;
function ensureLedger() { if (!ledgerLoaded) { ledgerLoaded = true; loadLedger(); } }
function persistLedger() {
  try {
    mkdirSync(dirname(LEDGER_FILE), { recursive: true, mode: 0o700 });
    const tmp = LEDGER_FILE + '.tmp';
    const fd = openSync(tmp, 'w', 0o600);
    try { writeFileSync(fd, JSON.stringify({ claimed: Array.from(ledger) })); fsyncSync(fd); }
    finally { closeSync(fd); }
    renameSync(tmp, LEDGER_FILE);
  } catch { /* ledger loss only risks one wallet claiming twice per restart window */ }
}

// ---- per-IP pacing ---------------------------------------------------------

const ipHits = new Map<string, { n: number; at: number }>();
const IP_CAP = 8, IP_WINDOW_MS = 60_000;

export function ipAllowed(ip: string): boolean {
  const now = Date.now();
  const rec = ipHits.get(ip);
  if (!rec || now - rec.at > IP_WINDOW_MS) { ipHits.set(ip, { n: 1, at: now }); return true; }
  if (rec.n >= IP_CAP) return false;
  rec.n++;
  return true;
}

// ---- the claim -------------------------------------------------------------

export async function claimChonk(address: Address): Promise<{ ok: true; tokenId: string; tx: Hex } | { error: string }> {
  ensureLedger();
  const pk = process.env.FAUCET_RELAYER_PRIVATE_KEY;
  if (!pk) return { error: 'Faucet is not configured' };
  const who = address.toLowerCase();
  if (ledger.has(who)) return { error: 'This address already claimed a chonk' };
  if (pending.has(who)) return { error: 'Your claim is already on its way' };

  const { available } = await faucetRemaining();
  if (available.length === 0) return { error: 'The machine is empty' };

  const tokenId = available[0];
  pending.add(who); // in-flight guard — dropped on any outcome so a failed
                    // tx never locks the visitor out of a retry
  try {
    const account = privateKeyToAccount(pk.startsWith('0x') ? pk as Hex : `0x${pk}` as Hex);
    const client = createWalletClient({ account, chain: base, transport: http(process.env.FAUCET_BASE_RPC || BASE_CHAIN.rpcUrl) });
    const tx = await client.writeContract({
      address: CHONKS_MAIN_CONTRACT as Address,
      abi: FAUCET_ABI,
      functionName: 'safeTransferFrom',
      args: [account.address, address, tokenId],
    });
    ledger.add(who);
    persistLedger();
    return { ok: true, tokenId: tokenId.toString(), tx };
  } catch (e) {
    return { error: e instanceof Error ? e.message.slice(0, 200) : 'Transfer failed' };
  } finally {
    pending.delete(who);
  }
}
const pending = new Set<string>();

// ---- recipient resolution ---------------------------------------------------
// The in-world panel and /faucet page take either a raw 0x address or an ENS
// name — the visitor has no wallet connected, so name.eth is the friendlier
// thing to type. Resolution is on mainnet (ENS lives there regardless of the
// recipient chain).
export async function resolveRecipient(input: string): Promise<Address | null> {
  const clean = input.trim().toLowerCase();
  if (/^0x[0-9a-f]{40}$/.test(clean)) return clean as Address;
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(clean)) return null;
  try {
    return await mainnetClient.getEnsAddress({ name: normalize(clean) });
  } catch {
    return null;
  }
}

// ---- POWNFT (Ethereum mainnet) — claimer pays their own gas -----------------

const POWNFT_ABI = parseAbi([
  'function inventorySize() view returns (uint256)',
  'function open() view returns (bool)',
]);

const mainnetClient = createPublicClient({
  chain: mainnet,
  transport: http(process.env.ETH_RPC_URL || 'https://ethereum-rpc.publicnode.com'),
});

export function pownftFaucetAddress(): Address | null {
  const a = process.env.POWNFT_FAUCET_ADDRESS;
  return a && /^0x[0-9a-fA-F]{40}$/.test(a) ? a as Address : null;
}

// Remaining inventory + open flag straight from SlotFaucet — the page needs
// the contract address too, so the status route returns it alongside.
export async function pownftStatus(): Promise<{ remaining: number | null; open: boolean | null; contract: string | null }> {
  const contract = pownftFaucetAddress();
  if (!contract) return { remaining: null, open: null, contract: null };
  try {
    const [remaining, open] = await Promise.all([
      mainnetClient.readContract({ address: contract, abi: POWNFT_ABI, functionName: 'inventorySize' }),
      mainnetClient.readContract({ address: contract, abi: POWNFT_ABI, functionName: 'open' }),
    ]);
    return { remaining: Number(remaining), open, contract };
  } catch {
    return { remaining: null, open: null, contract };
  }
}
