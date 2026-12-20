// register-send-fax.mjs — register the send-fax agent tool on the ERC-8257
// ToolRegistry (Base) and wire the ERC-721 access predicate to Chonks.
//
//   node scripts/register-send-fax.mjs                  # dry run: hash, calldata, plan
//   node scripts/register-send-fax.mjs --calldata       # raw calldata only (hardware/Safe signing)
//   PRIVATE_KEY=0x… node scripts/register-send-fax.mjs --send
//   PRIVATE_KEY=0x… node scripts/register-send-fax.mjs --set-collections <toolId>
//   node scripts/register-send-fax.mjs --status <toolId>
//   PRIVATE_KEY=0x… node scripts/register-send-fax.mjs --update <toolId>   (after a manifest edit)
//
// The signer MUST be the manifest's creatorAddress (ghostagent.eth,
// 0xf251Ca37a80200f7AfefF398DA0338f4C1f01249) — the registry records
// msg.sender as creator. PRIVATE_KEY is read from the env only, never stored.

import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import {
  createPublicClient,
  createWalletClient,
  http,
  parseAbi,
  encodeFunctionData,
  keccak256,
  toBytes,
  getAddress,
  isAddress,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { base, mainnet } from 'viem/chains';
import canonicalize from 'canonicalize';

const REGISTRY = '0x265BB2DBFC0A8165C9A1941Eb1372F349baD2cf1';
const PREDICATE = '0xc8721c9A776958FfFfEb602DA1b708bf1D318379'; // ERC721OwnerPredicate v0.2
const COLLECTIONS = {
  base: ['0x07152bfde079b5319e5308C43fB1Dbc9C76cb4F9'],          // Chonk
  mainnet: [                                                   // mainnet legs (same registry+predicate addresses)
    '0x2acab3dea77832c09420663b0e1cb386031ba17b',              // Deadfellaz
    '0x9eb6e2025b64f340691e424b7fe7022ffde12438',              // Normies
    '0x9abb7bddc43fa67c76a62d8c016513827f59be1b',              // POW NFT
  ],
};
const CREATOR = '0xf251ca37a80200f7afeff398da0338f4c1f01249';
const args0 = process.argv.slice(2);
const CHAIN_NAME = args0.includes('--chain') ? args0[args0.indexOf('--chain') + 1] : 'base';
const CHAIN = CHAIN_NAME === 'mainnet' ? mainnet : base;
const RPC_URL = process.env.RPC_URL || (CHAIN_NAME === 'mainnet' ? 'https://ethereum-rpc.publicnode.com' : 'https://mainnet.base.org');
// Each chain registers a manifest scoped to its own collections — keeps one
// tile per collection page. --uri overrides the filename (rarely needed).
const MANIFEST_FILE = args0.includes('--uri') ? args0[args0.indexOf('--uri') + 1] : args0.includes('--supersede') ? 'send-fax-superseded.json' : (CHAIN_NAME === 'mainnet' ? 'send-fax-mainnet.json' : 'send-fax.json');
const METADATA_URI = `https://nftfax.app/.well-known/ai-tool/${MANIFEST_FILE}`;
const LOCAL_MANIFEST = new URL(`../public/.well-known/ai-tool/${MANIFEST_FILE}`, import.meta.url);

const REGISTRY_ABI = [
  ...parseAbi([
    'function registerTool(string metadataURI, bytes32 manifestHash, address accessPredicate) returns (uint256 toolId)',
    'function updateToolMetadata(uint256 toolId, string newURI, bytes32 newHash)',
    'function hasAccess(uint256 toolId, address account, bytes data) view returns (bool)',
    'function toolCount() view returns (uint256)',
    'event ToolRegistered(uint256 indexed toolId, address indexed creator, address accessPredicate, string metadataURI, bytes32 manifestHash)',
  ]),
  {
    name: 'getToolConfig',
    type: 'function',
    stateMutability: 'view',
    inputs: [{ name: 'toolId', type: 'uint256' }],
    outputs: [
      {
        name: '',
        type: 'tuple',
        components: [
          { name: 'creator', type: 'address' },
          { name: 'metadataURI', type: 'string' },
          { name: 'manifestHash', type: 'bytes32' },
          { name: 'accessPredicate', type: 'address' },
        ],
      },
    ],
  },
];
const PREDICATE_ABI = parseAbi([
  'function setCollections(uint256 toolId, address[] collections)',
  'function getCollections(uint256 toolId) view returns (address[])',
]);

const args = args0;
const flag = (name) => args.includes(name);
const argAfter = (name) => args[args.indexOf(name) + 1];

const publicClient = createPublicClient({ chain: CHAIN, transport: http(RPC_URL) });

async function loadManifest() {
  if (flag('--local')) return JSON.parse(readFileSync(LOCAL_MANIFEST, 'utf8'));
  const response = await fetch(METADATA_URI, { cache: 'no-store' });
  if (!response.ok) throw new Error(`${METADATA_URI}: HTTP ${response.status}`);
  return response.json();
}

function manifestHashOf(manifest) {
  const canonical = canonicalize(manifest);
  if (!canonical) throw new Error('JCS canonicalization failed');
  return { canonical, hash: keccak256(toBytes(canonical)) };
}

// Hidden prompt — the key never lands in shell history, env or scrollback.
async function promptForKey() {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  rl._writeToOutput = () => {}; // mute the echoed characters
  process.stdout.write('PRIVATE_KEY (hidden, ends with Enter): ');
  return new Promise((resolve) => rl.question('', (answer) => {
    rl.close();
    process.stdout.write('\n');
    resolve(answer.trim());
  }));
}

async function signerAccount() {
  let key = process.env.PRIVATE_KEY;
  if (!key) key = await promptForKey();
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) key = `0x${key}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) {
    console.error('That does not look like a 64-hex private key.');
    process.exit(1);
  }
  const account = privateKeyToAccount(key);
  if (account.address.toLowerCase() !== CREATOR.toLowerCase()) {
    console.error(`Signer ${account.address} is not the manifest creator ${CREATOR}.`);
    console.error('The registry records msg.sender as creator — sign with the ghostagent.eth key.');
    process.exit(1);
  }
  return account;
}

async function sendContract({ address, abi, functionName, args: callArgs, account }) {
  const wallet = createWalletClient({ account, chain: CHAIN, transport: http(RPC_URL) });
  const hash = await wallet.writeContract({ address, abi, functionName, args: callArgs, chain: CHAIN });
  console.log(`  sent ${functionName}: ${hash}`);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  console.log(`  confirmed in block ${receipt.blockNumber} (gas ${receipt.gasUsed})`);
  return receipt;
}

async function main() {
  const manifest = await loadManifest();
  const { hash } = manifestHashOf(manifest);
  const registerData = encodeFunctionData({
    abi: REGISTRY_ABI,
    functionName: 'registerTool',
    args: [METADATA_URI, hash, PREDICATE],
  });

  if (flag('--update')) {
    const toolId = BigInt(argAfter('--update'));
    const account = await signerAccount();
    await sendContract({ address: REGISTRY, abi: REGISTRY_ABI, functionName: 'updateToolMetadata', args: [toolId, METADATA_URI, hash], account });
    console.log(`On-chain manifestHash updated for toolId ${toolId}.`);
    return;
  }

  if (flag('--supersede')) {
    // Tombstone a duplicate registration: re-point its manifest to the
    // superseded stub and clear its predicate collections, so it stops
    // matching collection pages. Registry entries can't be deleted.
    const toolId = BigInt(argAfter('--supersede'));
    const account = await signerAccount();
    await sendContract({ address: REGISTRY, abi: REGISTRY_ABI, functionName: 'updateToolMetadata', args: [toolId, METADATA_URI, hash], account });
    await sendContract({ address: PREDICATE, abi: PREDICATE_ABI, functionName: 'setCollections', args: [toolId, []], account });
    console.log(`toolId ${toolId} superseded — manifest re-pointed, collections cleared.`);
    return;
  }

  if (flag('--status')) {
    const toolId = BigInt(argAfter('--status'));
    const config = await publicClient.readContract({ address: REGISTRY, abi: REGISTRY_ABI, functionName: 'getToolConfig', args: [toolId] });
    console.log(JSON.stringify(config, null, 2));
    const collections = await publicClient.readContract({ address: PREDICATE, abi: PREDICATE_ABI, functionName: 'getCollections', args: [toolId] }).catch(() => null);
    if (collections) console.log('collections:', collections.join(', '));
    return;
  }

  if (flag('--set-collections')) {
    const toolId = BigInt(argAfter('--set-collections'));
    const account = await signerAccount();
    await sendContract({ address: PREDICATE, abi: PREDICATE_ABI, functionName: 'setCollections', args: [toolId, COLLECTIONS[CHAIN_NAME]], account });
    console.log(`Collection gating set for toolId ${toolId} on ${CHAIN_NAME}.`);
    return;
  }

  console.log('send-fax — ERC-8257 registration');
  console.log(`  metadataURI:    ${METADATA_URI}`);
  console.log(`  manifestHash:   ${hash}`);
  console.log(`  registry:       ${REGISTRY} (${CHAIN_NAME})`);
  console.log(`  accessPredicate:${PREDICATE} (ERC721OwnerPredicate v0.2)`);
  console.log(`  gated set:      ${COLLECTIONS[CHAIN_NAME].join(', ')} (${CHAIN_NAME} legs)`);

  if (flag('--calldata')) {
    console.log('\nregisterTool calldata:');
    console.log(registerData);
    console.log('\n(setCollections needs your toolId — register first, then run --set-collections or generate:)');
    return;
  }

  if (flag('--send')) {
    const account = await signerAccount();
    console.log(`  signer:         ${account.address}`);
    const receipt = await sendContract({ address: REGISTRY, abi: REGISTRY_ABI, functionName: 'registerTool', args: [METADATA_URI, hash, PREDICATE], account });
    const registered = receipt.logs
      .filter((l) => l.address.toLowerCase() === REGISTRY.toLowerCase())
      .map((l) => {
        try {
          return { toolId: BigInt(l.topics[1]), creator: getAddress(`0x${l.topics[2].slice(26)}`) };
        } catch {
          return null;
        }
      })
      .find(Boolean);
    if (!registered) throw new Error('ToolRegistered event not found in receipt');
    console.log(`\n  toolId: ${registered.toolId}`);
    await sendContract({ address: PREDICATE, abi: PREDICATE_ABI, functionName: 'setCollections', args: [registered.toolId, COLLECTIONS[CHAIN_NAME]], account });
    console.log(`\nRegistered and gated on ${CHAIN_NAME}. Verify:`);
    console.log(`  node scripts/register-send-fax.mjs --status ${registered.toolId}`);
    console.log(`  npx @opensea/tool-sdk inspect --tool-id ${registered.toolId} --network base`);
    return;
  }

  console.log('\nDry run — nothing sent. To register:');
  console.log('  PRIVATE_KEY=0x… node scripts/register-send-fax.mjs --send');
  console.log('or sign the calldata from --calldata with the ghostagent.eth wallet,');
  console.log('then: PRIVATE_KEY=0x… node scripts/register-send-fax.mjs --set-collections <toolId>');
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
