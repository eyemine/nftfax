// Irys / Arweave storage — secondary permanent backup to Pinata/IPFS.
// Non-fatal: returns null on any failure or missing key.
//
// Requires: IRYS_PRIVATE_KEY env var (private key of a wallet holding
// a small amount of ETH on Base — ~$0.01–0.05 covers many uploads).
//
// Put ETH on Base into that wallet; ensureFunded() below deposits into the
// Irys node as needed. Note the SDK does NOT do this for you: uploads above
// Irys's ~100KB free threshold fail with "402 Not enough balance" until the
// node balance is funded explicitly.
//
// npm install @irys/upload @irys/upload-ethereum

import { Uploader } from "@irys/upload";
import { BaseEth } from "@irys/upload-ethereum";

const IRYS_PRIVATE_KEY = process.env.IRYS_PRIVATE_KEY;

// ---------------------------------------------------------------------------
// Lazy singleton — init once, reuse across requests
// ---------------------------------------------------------------------------

interface IrysReceipt {
  id: string;
}

interface IrysUploader {
  upload: (data: Buffer | string, opts?: { tags?: { name: string; value: string }[] }) => Promise<IrysReceipt>;
  getPrice: (bytes: number) => Promise<bigint | { toString: () => string }>;
  getBalance: () => Promise<bigint | { toString: () => string }>;
  fund: (amount: bigint | string) => Promise<unknown>;
  funder: { submitFundTransaction: (txId: string) => Promise<unknown> };
}

/// Upper bound on a single automatic top-up, in wei. A ~900KB fax costs a tiny
/// fraction of this; the cap exists so a pricing spike or a bug can never drain
/// the Irys wallet.
const MAX_AUTO_FUND_WEI = BigInt('500000000000000'); // 0.0005 ETH

let _uploader: IrysUploader | null = null;
let _initError: string | null = null;

async function getUploader(): Promise<IrysUploader | null> {
  if (_uploader) return _uploader;
  if (_initError) return null;

  if (!IRYS_PRIVATE_KEY) {
    _initError = "IRYS_PRIVATE_KEY not set";
    console.warn("[irys] IRYS_PRIVATE_KEY not configured — Arweave uploads disabled");
    return null;
  }

  try {
    _uploader = await Uploader(BaseEth).withWallet(IRYS_PRIVATE_KEY) as unknown as IrysUploader;
    console.log("[irys] Uploader initialised on Base");
    return _uploader;
  } catch (err) {
    _initError = String(err);
    console.error("[irys] Failed to initialise uploader:", err);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Core upload — Buffer | string → { id, url } | null
// ---------------------------------------------------------------------------

/// Ensures the Irys node balance covers an upload of `bytes`, funding from the
/// wallet if it does not.
///
/// This is NOT automatic in @irys/upload: `upload()` throws
/// "402 error: Not enough balance for transaction" if the node balance is
/// short. Uploads under Irys's ~100KB free threshold never hit this, which is
/// why small metadata JSON always succeeded while ~900KB fax images silently
/// failed every time — leaving the Arweave mirror without its image.
///
/// Best-effort: on any failure we return and let the upload attempt proceed,
/// so a funding hiccup degrades to the previous behaviour rather than throwing.
async function ensureFunded(irys: IrysUploader, bytes: number): Promise<void> {
  try {
    const price = BigInt((await irys.getPrice(bytes)).toString());
    const balance = BigInt((await irys.getBalance()).toString());
    if (balance >= price) return;

    // Add ~50% headroom so consecutive uploads don't each trigger a top-up.
    const target = price + price / BigInt(2) - balance;
    if (target > MAX_AUTO_FUND_WEI) {
      console.error(
        `[irys] upload of ${bytes} bytes needs ${target} wei, above the ` +
        `${MAX_AUTO_FUND_WEI} wei auto-fund cap — not funding. Top up ` +
        `manually or raise MAX_AUTO_FUND_WEI.`,
      );
      return;
    }
    console.log(`[irys] balance ${balance} < price ${price}, funding ${target} wei`);
    await fundManually(irys, target);
  } catch (err) {
    console.error('[irys] ensureFunded failed (continuing anyway):', err);
  }
}

// The SDK's fund() is broken on Base: it builds the funding transfer with
// gasLimit 20994, just under the 21,000 intrinsic-gas minimum, so the tx is
// rejected at broadcast ("intrinsic gas too low"). The funding mechanism is
// a plain ETH transfer to the node's deposit address — replicated here with
// correct gas via viem — but the balance only credits once the network is
// told to evaluate the tx, via funder.submitFundTransaction(txid).
// Verified end-to-end 2026-12-03 funding the Cryptographics archive upload.

// Fallback if the node info endpoint is unreachable; matches /info base-eth.
const IRYS_DEPOSIT_FALLBACK = "0x32Ed3Dc90CD5AE7b875A0ee7A86CA6D2fc72c635" as const;
let _depositAddress: `0x${string}` | null = null;

async function getDepositAddress(): Promise<`0x${string}`> {
  if (_depositAddress) return _depositAddress;
  try {
    const res = await fetch("https://uploader.irys.xyz/info", { signal: AbortSignal.timeout(8000) });
    const info = await res.json() as { addresses?: Record<string, string> };
    const addr = info?.addresses?.["base-eth"];
    _depositAddress = (addr ?? IRYS_DEPOSIT_FALLBACK) as `0x${string}`;
  } catch {
    _depositAddress = IRYS_DEPOSIT_FALLBACK;
  }
  return _depositAddress;
}

async function fundManually(irys: IrysUploader, amountWei: bigint): Promise<void> {
  const { createWalletClient, createPublicClient, http } = await import("viem");
  const { privateKeyToAccount } = await import("viem/accounts");
  const { base } = await import("viem/chains");

  const pk = IRYS_PRIVATE_KEY!.startsWith("0x") ? IRYS_PRIVATE_KEY! : `0x${IRYS_PRIVATE_KEY}`;
  const account = privateKeyToAccount(pk as `0x${string}`);
  const wallet = createWalletClient({ account, chain: base, transport: http("https://mainnet.base.org") });
  const publicClient = createPublicClient({ chain: base, transport: http("https://mainnet.base.org") });

  const to = await getDepositAddress();
  const hash = await wallet.sendTransaction({ to, value: amountWei, gas: BigInt(21000) });
  console.log(`[irys] funding tx sent: ${hash}`);
  await publicClient.waitForTransactionReceipt({ hash });

  // Credit is not automatic: the network must be told to evaluate the tx.
  // Retry once — the node may not have indexed the tx the instant it confirms.
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await irys.funder.submitFundTransaction(hash);
      console.log(`[irys] funding credited (tx submitted for evaluation)`);
      return;
    } catch (err) {
      console.error(`[irys] submitFundTransaction attempt ${attempt} failed:`, err);
      if (attempt === 1) await new Promise((r) => setTimeout(r, 8000));
    }
  }
}

async function upload(
  data: Buffer | string,
  contentType: string,
  extraTags: { name: string; value: string }[] = [],
): Promise<{ id: string; url: string } | null> {
  const irys = await getUploader();
  if (!irys) return null;

  try {
    const byteLength = typeof data === 'string' ? Buffer.byteLength(data) : data.length;
    await ensureFunded(irys, byteLength);

    const tags = [
      { name: "Content-Type", value: contentType },
      { name: "App-Name", value: "nftfax" },
      ...extraTags,
    ];
    const receipt = await irys.upload(data, { tags });
    const url = `https://gateway.irys.xyz/${receipt.id}`;
    console.log(`[irys] Uploaded ${contentType} → ${receipt.id}`);
    return { id: receipt.id, url };
  } catch (err) {
    console.error("[irys] Upload failed:", err);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Public API — mirrors pinata.ts surface
// ---------------------------------------------------------------------------

/**
 * Upload a raw image buffer to Arweave via Irys.
 *
 * `tags` should carry the fax's identity (e.g. Tray-Id) — without it an upload
 * cannot be mapped back to a token, which is what made earlier Arweave backups
 * unusable for recovery.
 */
export async function uploadImageToArweave(
  imageBuffer: Buffer,
  contentType: "image/png" | "image/jpeg" = "image/png",
  tags: { name: string; value: string }[] = [],
): Promise<{ id: string; url: string } | null> {
  return upload(imageBuffer, contentType, tags);
}

/** Upload JSON metadata to Arweave via Irys. */
export async function uploadJSONToArweave(
  json: Record<string, unknown>,
  tags: { name: string; value: string }[] = [],
): Promise<{ id: string; url: string } | null> {
  return upload(JSON.stringify(json), "application/json", tags);
}

/** Convert an Arweave txId to the ar:// URI scheme (usable as tokenURI). */
export function arweaveTxIdToURI(txId: string): string {
  return `ar://${txId}`;
}

/** Gateway URL for a txId (human-readable / fallback). */
export function arweaveTxIdToGatewayUrl(txId: string): string {
  return `https://gateway.irys.xyz/${txId}`;
}
