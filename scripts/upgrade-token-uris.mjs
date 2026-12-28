// Points FAX CHAIN tokens at metadata that adds `Communities`, `Exquisite
// Corpse` and `chain`.
// Only the contract owner can send; nothing else about a token changes.
//
//   node scripts/upgrade-token-uris.mjs 69          preview one (no key needed)
//   node scripts/upgrade-token-uris.mjs 69 --send   upgrade one
//   node scripts/upgrade-token-uris.mjs all --send  upgrade the rest
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { isDeepStrictEqual } from 'node:util';
import { createPublicClient, createWalletClient, http, parseAbi } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { base } from 'viem/chains';

const address = '0xcC121BF9E3a13d03EACd55E15495e3E8De61fac5';
const abi = parseAbi([
  'function owner() view returns (address)',
  'function tokenURI(uint256) view returns (string)',
  'function setTokenURI(uint256 tokenId, string uri)',
]);
const transport = http('https://base-rpc.publicnode.com', { retryCount: 5, retryDelay: 1000 });
const client = createPublicClient({ chain: base, transport });
const GATEWAYS = ['https://ipfs.filebase.io/ipfs/', 'https://gateway.pinata.cloud/ipfs/', 'https://ipfs.io/ipfs/', 'https://dweb.link/ipfs/', 'https://w3s.link/ipfs/'];

const [which, flag] = process.argv.slice(2);
const send = flag === '--send';
const manifest = JSON.parse(readFileSync(new URL('./token-uri-upgrade.json', import.meta.url), 'utf8'));
const selected = which === 'all' ? manifest : manifest.filter((m) => String(m.tokenId) === which);
if (!selected.length) throw new Error('usage: upgrade-token-uris.mjs <tokenId|all> [--send]');

async function fetchMetadata(uri) {
  for (let attempt = 0; attempt < 3; attempt++) {
    for (const gateway of GATEWAYS) {
      try {
        const res = await fetch(gateway + uri.replace('ipfs://', ''), { signal: AbortSignal.timeout(30_000) });
        if (res.ok) return await res.json();
      } catch { /* try the next gateway */ }
    }
    await new Promise((r) => setTimeout(r, 5000 * (attempt + 1)));
  }
  throw new Error(`could not fetch ${uri} from any public gateway`);
}

/// Returns what the new file adds, or throws if it changes anything that exists.
function additions(before, after) {
  const { attributes: oldTraits = [], chain: oldChain, ...oldRest } = before;
  const { attributes: newTraits = [], chain, ...newRest } = after;
  const unchanged = isDeepStrictEqual(oldRest, newRest) && isDeepStrictEqual(oldTraits, newTraits.slice(0, oldTraits.length));
  const added = newTraits.slice(oldTraits.length);
  const allowed = ['Communities', 'Exquisite Corpse'];
  if (!unchanged || (oldChain && !isDeepStrictEqual(oldChain, chain)) || added.some((t) => !allowed.includes(t.trait_type))) {
    throw new Error('new metadata changes existing fields');
  }
  return { traits: added.map((t) => `${t.trait_type}: ${t.value}`).join(', '), chain };
}

function ask(question, hidden = false) {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  return new Promise((resolve) => {
    rl.question(question, (answer) => { rl.close(); if (hidden) process.stdout.write('\n'); resolve(answer.trim()); });
    if (hidden) rl._writeToOutput = () => {};
  });
}

const owner = await client.readContract({ address, abi, functionName: 'owner' });
console.log(`contract owner: ${owner}`);

const ready = [];
for (const { tokenId, from, to } of selected) {
  try {
    const current = await client.readContract({ address, abi, functionName: 'tokenURI', args: [BigInt(tokenId)] });
    if (current === to) { console.log(`#${tokenId} already upgraded`); continue; }
    if (current !== from) throw new Error(`on-chain URI is ${current}, expected ${from}`);
    const added = additions(await fetchMetadata(from), await fetchMetadata(to));
    console.log(`#${tokenId} ok  +${added.traits || 'no new trait'}  chain: ${added.chain?.participants.join(' > ') || '(origin)'}`);
    ready.push({ tokenId, to });
  } catch (err) {
    console.log(`#${tokenId} SKIPPED: ${err.shortMessage || err.message}`);
  }
}
console.log(`${ready.length} of ${selected.length} ready to upgrade`);
if (!send || !ready.length) process.exit(0);

const key = await ask('Owner private key (hidden, not stored): ', true);
const account = privateKeyToAccount(key.startsWith('0x') ? key : `0x${key}`);
if (account.address !== owner) throw new Error(`that key is for ${account.address}, not the owner`);
if ((await ask(`Send ${ready.length} transaction(s) on Base? (yes/no) `)) !== 'yes') process.exit(0);

const wallet = createWalletClient({ account, chain: base, transport });
for (const { tokenId, to } of ready) {
  const { request } = await client.simulateContract({ account, address, abi, functionName: 'setTokenURI', args: [BigInt(tokenId), to] });
  const hash = await wallet.writeContract(request);
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error(`#${tokenId} reverted: ${hash}`);
  console.log(`#${tokenId} upgraded  https://basescan.org/tx/${hash}`);
}
