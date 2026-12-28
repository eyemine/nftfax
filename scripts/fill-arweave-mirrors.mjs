// Uploads Arweave copies (artwork + metadata) for minted tokens that lack one and
// records them with the worker. Uploads are permanent. Safe to re-run.
//
//   node --env-file=.env.local scripts/fill-arweave-mirrors.mjs <dir>
//
// <dir> holds <tokenId>.json, todo.json ([{tokenId, trayId, arweaveImageUri?}])
// and <tokenId>.img for entries whose artwork is not on Arweave yet.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { Uploader } from '@irys/upload';
import { BaseEth } from '@irys/upload-ethereum';
import { createPublicClient, createWalletClient, formatEther, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { base } from 'viem/chains';

const MAX_FUND_WEI = 100_000_000_000_000n; // 0.0001 ETH
const dir = process.argv[2];
const todo = JSON.parse(readFileSync(`${dir}/todo.json`, 'utf8'));
const done = existsSync(`${dir}/done.json`) ? JSON.parse(readFileSync(`${dir}/done.json`, 'utf8')) : {};
const key = process.env.IRYS_PRIVATE_KEY;
const irys = await Uploader(BaseEth).withWallet(key);

const images = todo.filter((t) => !done[t.tokenId] && !t.arweaveImageUri).map((t) => readFileSync(`${dir}/${t.tokenId}.img`));
const price = BigInt((await irys.getPrice(images.reduce((sum, b) => sum + b.length, 0))).toString());
const balance = BigInt((await irys.getBalance()).toString());
console.log(`${images.length} to upload, price ${formatEther(price)} ETH, Irys balance ${formatEther(balance)} ETH`);
if (images.length && balance < price) {
  // The SDK's fund() underestimates gas on Base (see app/lib/irys.ts), so send
  // the deposit ourselves and tell the node about it.
  const value = (price * 3n) / 2n - balance;
  if (value > MAX_FUND_WEI) throw new Error(`funding ${formatEther(value)} ETH is above the cap`);
  const info = await (await fetch('https://uploader.irys.xyz/info')).json();
  const account = privateKeyToAccount(key.startsWith('0x') ? key : `0x${key}`);
  const transport = http('https://mainnet.base.org');
  const hash = await createWalletClient({ account, chain: base, transport }).sendTransaction({ to: info.addresses['base-eth'], value });
  await createPublicClient({ chain: base, transport }).waitForTransactionReceipt({ hash, confirmations: 3 });
  await irys.funder.submitFundTransaction(hash);
  console.log(`funded ${formatEther(value)} ETH  https://basescan.org/tx/${hash}`);
}

async function upload(data, contentType, asset, trayId) {
  const { id } = await irys.upload(data, {
    tags: [
      { name: 'Content-Type', value: contentType },
      { name: 'App-Name', value: 'NFTFax' },
      { name: 'Fax-Tray-Id', value: trayId },
      { name: 'Fax-Asset', value: asset },
    ],
  });
  return `ar://${id}`;
}

for (const { tokenId, trayId, arweaveImageUri: existing } of todo) {
  if (done[tokenId]) continue;
  let arweaveImageUri = existing;
  if (!arweaveImageUri) {
    const image = readFileSync(`${dir}/${tokenId}.img`);
    arweaveImageUri = await upload(image, image[0] === 0x89 ? 'image/png' : 'image/jpeg', 'image', trayId);
  }
  const metadata = { ...JSON.parse(readFileSync(`${dir}/${tokenId}.json`, 'utf8')), image: arweaveImageUri };
  const arweaveUri = await upload(JSON.stringify(metadata), 'application/json', 'metadata', trayId);
  const res = await fetch(process.env.NEXT_PUBLIC_WORKER_URL || 'https://worker.nftmail.box', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Worker-Secret': process.env.WORKER_SECRET },
    body: JSON.stringify({ action: 'setTrayArweave', secret: process.env.WEBHOOK_SECRET, trayId, arweaveUri, arweaveImageUri }),
  });
  done[tokenId] = { arweaveUri, arweaveImageUri, recorded: res.ok };
  writeFileSync(`${dir}/done.json`, JSON.stringify(done, null, 1));
  console.log(`#${tokenId} ${arweaveUri} image ${arweaveImageUri} ${res.ok ? 'recorded' : `NOT recorded (${res.status})`}`);
}
