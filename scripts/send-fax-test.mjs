// scripts/send-fax-test.mjs — exercise the send-fax x402 flow.
//   PRIVATE_KEY=0x… node scripts/send-fax-test.mjs <to@fax> [text] [from]
// Signs a zero-value EIP-3009 transferWithAuthorization for the challenge
// nonce, so the endpoint recovers the signer as the gated wallet.
import { privateKeyToAccount } from 'viem/accounts';

const [to, text = 'test via x402', from] = process.argv.slice(2);
const key = process.env.PRIVATE_KEY;
const url = process.env.SEND_FAX_URL || 'https://nftfax.app/api/tools/send-fax';
if (!key || !to) { console.error('PRIVATE_KEY=0x… node scripts/send-fax-test.mjs <to@fax> [text] [from]'); process.exit(1); }
const account = privateKeyToAccount(key);
console.log('signer:', account.address);

const body = { to, ...(text ? { text } : {}), ...(from ? { from } : {}) };
const post = (headers = {}) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }).then(r => r.json().then(j => ({ status: r.status, j })));

let r = await post();
if (r.status !== 402) { console.log('no challenge?', r.status, r.j); process.exit(1); }
const acc = r.j.accepts[0];
console.log('402 challenge nonce:', acc.extra.nonce.slice(0, 18) + '…');

const authorization = {
  from: account.address, to: acc.payTo, value: 0n,
  validAfter: 0n, validBefore: BigInt(acc.extra.validBefore), nonce: acc.extra.nonce,
};
const signature = await account.signTypedData({
  domain: { name: acc.extra.name, version: acc.extra.version, chainId: 8453, verifyingContract: acc.asset },
  types: { TransferWithAuthorization: [
    { name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' },
    { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' },
  ] },
  primaryType: 'TransferWithAuthorization',
  message: authorization,
});

const xPayment = Buffer.from(JSON.stringify({
  x402Version: 1, scheme: acc.scheme, network: acc.network,
  payload: {
    signature,
    authorization: { ...authorization, value: '0', validAfter: '0', validBefore: String(authorization.validBefore) },
  },
})).toString('base64');

r = await post({ 'x-payment': xPayment });
console.log(r.status, JSON.stringify(r.j, null, 2));
