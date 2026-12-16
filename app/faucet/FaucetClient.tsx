'use client';

// External claim page for the OgarVerse faucet demo (WIP 2026-12-17).
// The world client exposes no browser wallet, so both cabinets show the
// rotating number and point visitors here. One verified number unlocks both
// machines:
//   CHONK  — Base, gasless: paste any 0x address, our relayer pays the gas.
//   POWNFT — mainnet: connect a wallet, claim() on SlotFaucet, you pay gas.

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePrivy, useWallets } from '@privy-io/react-auth';
import { encodeFunctionData, parseAbi } from 'viem';

const CLAIM_ABI = parseAbi(['function claim()']);
const MAINNET_HEX = '0x1';

type PowStatus = { remaining: number | null; open: boolean | null; contract: string | null };
type Phase = 'enter' | 'verified';

export default function FaucetClient({ initialNumber }: { initialNumber: string }) {
  const [number, setNumber] = useState(initialNumber);
  const [phase, setPhase] = useState<Phase>('enter');
  const [cabinet, setCabinet] = useState<string | null>(null);
  const [msg, setMsg] = useState('');
  const [chonkRemaining, setChonkRemaining] = useState<number | null>(null);
  const [pow, setPow] = useState<PowStatus>({ remaining: null, open: null, contract: null });
  const [chonkAddress, setChonkAddress] = useState('');
  const [chonkBusy, setChonkBusy] = useState(false);
  const [chonkTx, setChonkTx] = useState<{ tx: string; tokenId: string; to?: string } | null>(null);
  const [powTx, setPowTx] = useState('');
  const { login, authenticated, ready } = usePrivy();
  const { wallets } = useWallets();
  const wallet = wallets.find(w => (w as { walletClientType?: string }).walletClientType) || wallets[0];

  useEffect(() => {
    fetch('/api/faucet/status').then(r => r.json()).then(d => setChonkRemaining(d.remaining ?? null)).catch(() => {});
    fetch('/api/faucet/status?collection=pownft').then(r => r.json()).then(setPow).catch(() => {});
  }, [chonkTx, powTx]);

  async function verify() {
    setMsg('');
    const r = await fetch('/api/faucet/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ number }),
    });
    const d = await r.json().catch(() => ({}));
    if (d.ok) { setCabinet(d.collection); setPhase('verified'); }
    else setMsg('That is not the number on either machine.');
  }

  async function claimChonk() {
    setMsg('');
    setChonkBusy(true);
    try {
      const r = await fetch('/api/faucet/claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ collection: 'chonk', address: chonkAddress, number }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ok) throw new Error(d.error || 'Claim failed');
      setChonkTx({ tx: d.tx, tokenId: d.tokenId, to: d.to });
    } catch (e) {
      setMsg(e instanceof Error ? e.message.slice(0, 140) : 'Claim failed');
    } finally {
      setChonkBusy(false);
    }
  }

  async function claimPow() {
    if (!wallet || !pow.contract) return;
    setMsg('');
    try {
      const provider = await (wallet as { getEthereumProvider: () => Promise<{ request: (a: { method: string; params?: unknown[] }) => Promise<unknown> }> }).getEthereumProvider();
      await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: MAINNET_HEX }] }).catch(() => {});
      const data = encodeFunctionData({ abi: CLAIM_ABI, functionName: 'claim' });
      const hash = await provider.request({
        method: 'eth_sendTransaction',
        params: [{ from: wallet.address, to: pow.contract, data }],
      }) as string;
      setPowTx(hash);
    } catch (e) {
      setMsg(e instanceof Error ? e.message.slice(0, 140) : 'Transaction failed');
    }
  }

  const green = '#5cc84d';
  const box: React.CSSProperties = {
    maxWidth: 460, margin: '8vh auto', padding: '2rem',
    border: `1px solid ${green}`, borderRadius: 8,
    background: '#0a0f0a', color: green,
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  };
  const btn: React.CSSProperties = {
    width: '100%', padding: '0.8rem', marginTop: '1rem', cursor: 'pointer',
    background: green, color: '#0a0f0a', border: 'none', borderRadius: 4,
    fontFamily: 'inherit', fontWeight: 700, fontSize: '1rem',
  };
  const btnDim: React.CSSProperties = { ...btn, background: 'transparent', color: green, border: `1px solid ${green}` };
  const input: React.CSSProperties = {
    width: '100%', padding: '0.8rem', fontSize: '2rem', textAlign: 'center',
    letterSpacing: '0.4em', background: '#000', color: green,
    border: `1px solid ${green}`, borderRadius: 4, fontFamily: 'inherit',
  };
  const addrInput: React.CSSProperties = { ...input, fontSize: '0.85rem', letterSpacing: '0.05em', textAlign: 'left' };
  const panel: React.CSSProperties = { border: `1px solid #2a4a2a`, borderRadius: 6, padding: '1rem', marginTop: '1.2rem' };

  return (
    <div style={box}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <h1 style={{ fontSize: '1.2rem', margin: 0 }}>▚ NFT FAUCET</h1>
        <Link href="/" style={{ color: green, fontSize: '0.75rem', textDecoration: 'none', opacity: 0.8 }}>← OFFICE</Link>
      </div>
      <p style={{ fontSize: '0.8rem', opacity: 0.8, marginTop: '0.4rem' }}>
        The dispenser from the world. Type the number on its display — each machine shows its own.
      </p>

      {phase === 'enter' && (
        <>
          <input style={{ ...input, marginTop: '1rem' }} maxLength={2} inputMode="numeric" pattern="[0-9]*"
            value={number} onChange={e => setNumber(e.target.value.replace(/\D/g, '').slice(0, 2))} />
          <button style={btn} onClick={verify} disabled={number.length !== 2}>VERIFY</button>
        </>
      )}

      {phase === 'verified' && (
        <>
          <p style={{ fontSize: '0.8rem', marginTop: '0.8rem' }}>
            ▸ {cabinet === 'chonk' ? 'CHONK' : 'POW NFT'} machine number accepted — the other machine shows a different number.
          </p>

          {/* CHONK — gasless, any address */}
          {cabinet === 'chonk' && (
          <div style={panel}>
            <p style={{ margin: '0 0 0.4rem', fontWeight: 700, fontSize: '0.9rem' }}>CHONK · BASE · FREE</p>
            <p style={{ fontSize: '0.75rem', opacity: 0.8, margin: '0 0 0.6rem' }}>
              {chonkRemaining === null ? 'Machine state unknown' : `${chonkRemaining} chonk${chonkRemaining === 1 ? '' : 's'} left`} — we pay the gas, any address works.
            </p>
            {chonkTx ? (
              <>
                <p style={{ fontSize: '0.85rem' }}>
                  Chonk #{chonkTx.tokenId} sent{chonkTx.to ? ` to ${chonkTx.to.slice(0, 6)}…${chonkTx.to.slice(-4)}` : ''}.
                </p>
                <a style={{ color: green, fontSize: '0.75rem', wordBreak: 'break-all' }}
                  href={`https://basescan.org/tx/${chonkTx.tx}`} target="_blank" rel="noreferrer">{chonkTx.tx}</a>
              </>
            ) : (
              <>
                <input style={addrInput} placeholder="0x… or name.eth"
                  value={chonkAddress} onChange={e => setChonkAddress(e.target.value.trim())} />
                <button style={btn} onClick={claimChonk}
                  disabled={chonkBusy || !/^0x[0-9a-fA-F]{40}$|^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/i.test(chonkAddress) || chonkRemaining === 0}>
                  {chonkBusy ? 'DISPENSING…' : 'CLAIM CHONK'}
                </button>
              </>
            )}
          </div>
          )}

          {/* POWNFT — wallet + own gas */}
          {cabinet === 'pownft' && (
          <div style={panel}>
            <p style={{ margin: '0 0 0.4rem', fontWeight: 700, fontSize: '0.9rem' }}>POWNFT · MAINNET · YOU PAY GAS</p>
            <p style={{ fontSize: '0.75rem', opacity: 0.8, margin: '0 0 0.6rem' }}>
              {pow.remaining === null ? 'Machine not deployed yet' :
               pow.remaining === 0 ? 'Machine is empty' :
               `${pow.remaining} atom${pow.remaining === 1 ? '' : 's'} left` +
               (pow.open === false ? ' — closed' : '')} — one per address, your wallet signs.
            </p>
            {powTx ? (
              <>
                <p style={{ fontSize: '0.85rem' }}>Claimed.</p>
                <a style={{ color: green, fontSize: '0.75rem', wordBreak: 'break-all' }}
                  href={`https://etherscan.io/tx/${powTx}`} target="_blank" rel="noreferrer">{powTx}</a>
              </>
            ) : !wallet ? (
              <button style={btnDim} onClick={() => ready && login()}>
                {ready ? 'CONNECT WALLET' : 'LOADING…'}
              </button>
            ) : (
              <>
                <p style={{ fontSize: '0.75rem', margin: '0 0 0.4rem' }}>
                  ▸ {wallet.address.slice(0, 6)}…{wallet.address.slice(-4)}{!authenticated ? ' (connecting)' : ''}
                </p>
                <button style={btn} onClick={claimPow} disabled={!pow.contract || pow.remaining === 0 || pow.open === false}>
                  CLAIM ATOM
                </button>
              </>
            )}
          </div>
          )}

          <div style={{ display: 'flex', gap: '0.6rem', marginTop: '1.4rem' }}>
            <Link href="/" style={{ ...btnDim, marginTop: 0, textAlign: 'center', textDecoration: 'none', display: 'block', padding: '0.6rem' }}>OFFICE</Link>
            <Link href="/rolofax" style={{ ...btnDim, marginTop: 0, textAlign: 'center', textDecoration: 'none', display: 'block', padding: '0.6rem' }}>ROLOFAX</Link>
          </div>
        </>
      )}

      {msg && <p style={{ fontSize: '0.8rem', color: '#f66', marginTop: '1rem' }}>{msg}</p>}
    </div>
  );
}
