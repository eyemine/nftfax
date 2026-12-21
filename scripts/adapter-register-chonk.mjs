// Registers a Chonk as an ERC-8004 agent bound to its token via the ERC-8217
// adapter on Base — the registration that gets a Chonk listed on agentnfts.io.
//
//   node scripts/adapter-register-chonk.mjs [tokenId] [agentURI]   (dry run)
//   node scripts/adapter-register-chonk.mjs 697 --calldata         (wallet-UI signing)
//   node scripts/adapter-register-chonk.mjs 697 --send             (hot-key signing)
//
// What it does: adapter.register(ERC721, chonk, tokenId, agentURI) mints a NEW
// Base-side ERC-8004 identity for the token (the adapter keeps custody of the
// identity NFT; the Chonk holder controls it). Your Gnosis identity (#3574 for
// chonk-697) is untouched — the two coexist on separate chains.
import { createPublicClient, createWalletClient, http, parseAbi, encodeFunctionData } from 'viem';
import { base } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import readline from 'node:readline';

const ADAPTER = '0x270d25D2c59A8bcA1B0f40ad95fF7806c0025c27'; // ERC-8217 adapter proxy, Base
const CHONK = '0x07152bfde079b5319e5308c43fb1dbc9c76cb4f9';
const OWNER = '0xf251ca37a80200f7afeff398da0338f4c1f01249'; // ghostagent.eth
const ERC721 = 0; // IERC8217.Standard.ERC721
const ABI = parseAbi([
  'function register(uint8 standard, address boundAddress, uint256 tokenId, string agentURI) returns (uint256 agentId)',
  'function setAgentURI(uint256 agentId, string newURI)',
  'function bindingOf(uint256 agentId) view returns (uint8 standard, address boundAddress, uint256 tokenId)',
  'function isController(uint256 agentId, address account) view returns (bool)',
  'function ownerOf(uint256 tokenId) view returns (address)',
]);
const RPC_URL = process.env.RPC_URL || 'https://mainnet.base.org';
const publicClient = createPublicClient({ chain: base, transport: http(RPC_URL) });

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const tokenId = BigInt(args.find((a) => /^\d+$/.test(a)) || '697');
const agentURI = args.find((a) => a.startsWith('https://'))
  || `https://nftfax.app/agents/chonk-${tokenId}.json`; // rich HotChonks persona

async function promptForKey() {
  if (process.env.PRIVATE_KEY) return process.env.PRIVATE_KEY;
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  process.stderr.write('PRIVATE_KEY (hidden, ends with Enter): ');
  rl._writeToOutput = () => {};
  return new Promise((resolve) => rl.question('', (k) => { rl.close(); process.stderr.write('\n'); resolve(k.trim()); }));
}

const calldata = encodeFunctionData({ abi: ABI, functionName: 'register', args: [ERC721, CHONK, tokenId, agentURI] });

if (flag('--calldata')) {
  console.log(`to:   ${ADAPTER}\ndata: ${calldata}\nchain: Base (8453)`);
  process.exit(0);
}

if (flag('--set-uri')) {
  // Upgrade an existing registration's persona (e.g. 697's initial thin card).
  const agentId = BigInt(args[args.indexOf('--set-uri') + 1]);
  const key = await promptForKey();
  const account = privateKeyToAccount(key.startsWith('0x') ? key : `0x${key}`);
  if (account.address.toLowerCase() !== OWNER) {
    console.error(`✗ key derives to ${account.address}, not ghostagent.eth — refusing to sign.`);
    process.exit(1);
  }
  const wallet = createWalletClient({ account, chain: base, transport: http(RPC_URL) });
  const hash = await wallet.writeContract({ address: ADAPTER, abi: ABI, functionName: 'setAgentURI', args: [agentId, agentURI] });
  console.log(`sent: ${hash}`);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  console.log(`agentURI updated for agentId #${agentId} in block ${receipt.blockNumber}`);
  process.exit(0);
}

// Dry run: simulate as the token owner. Confirms the owner check passes and
// shows the agentId the registration would mint.
console.log(`ERC-8217 adapter registration — Chonk #${tokenId}`);
console.log(`  adapter:  ${ADAPTER}`);
console.log(`  agentURI: ${agentURI}`);
const owner = await publicClient.readContract({ address: CHONK, abi: ABI, functionName: 'ownerOf', args: [tokenId] });
console.log(`  token owner on Base: ${owner}`);
if (owner.toLowerCase() !== OWNER) {
  console.error(`  ✗ ghostagent.eth (${OWNER}) does not hold this Chonk on Base — registration would revert.`);
  process.exit(1);
}
const { result: agentId } = await publicClient.simulateContract({
  address: ADAPTER, abi: ABI, functionName: 'register', args: [ERC721, CHONK, tokenId, agentURI], account: OWNER,
});
console.log(`  simulation OK — would mint Base agentId #${agentId}`);
console.log(`  binding: ERC721 ${CHONK} #${tokenId} (immutable; control follows the Chonk)`);
console.log(`  Gnosis identity untouched. agentnfts.io would list Chonks with this agent.`);

if (!flag('--send')) {
  console.log('\nDry run only. Re-run with --calldata (wallet UI) or --send (hot key).');
  process.exit(0);
}

const key = await promptForKey();
const account = privateKeyToAccount(key.startsWith('0x') ? key : `0x${key}`);
if (account.address.toLowerCase() !== OWNER) {
  console.error(`✗ key derives to ${account.address}, not ghostagent.eth — refusing to sign.`);
  process.exit(1);
}
const wallet = createWalletClient({ account, chain: base, transport: http(RPC_URL) });
const hash = await wallet.writeContract({ address: ADAPTER, abi: ABI, functionName: 'register', args: [ERC721, CHONK, tokenId, agentURI] });
console.log(`sent: ${hash}`);
const receipt = await publicClient.waitForTransactionReceipt({ hash });
console.log(`confirmed in block ${receipt.blockNumber}`);
const binding = await publicClient.readContract({ address: ADAPTER, abi: ABI, functionName: 'bindingOf', args: [agentId] });
console.log(`on-chain binding for agentId #${agentId}:`, binding);
