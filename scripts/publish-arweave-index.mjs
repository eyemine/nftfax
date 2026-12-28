// Publishes a snapshot of the FAX CHAIN index (token -> tray, art and chain
// history) to Arweave. Uploads are permanent; each run is a new file.
//
//   node --env-file=.env.local scripts/publish-arweave-index.mjs index.json
import { readFileSync } from 'node:fs';
import { Uploader } from '@irys/upload';
import { BaseEth } from '@irys/upload-ethereum';

const data = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const body = JSON.stringify({ name: 'FAX CHAIN index', generatedAt: new Date().toISOString(), ...data });
// Stay inside Irys's free tier rather than silently spending from the wallet.
if (Buffer.byteLength(body) > 100_000) throw new Error('index is over 100KB: fund the upload explicitly');

const irys = await Uploader(BaseEth).withWallet(process.env.IRYS_PRIVATE_KEY);
const { id } = await irys.upload(body, {
  tags: [
    { name: 'Content-Type', value: 'application/json' },
    { name: 'App-Name', value: 'NFTFax' },
    { name: 'Fax-Asset', value: 'index' },
  ],
});
console.log(`ar://${id}  https://gateway.irys.xyz/${id}`);
