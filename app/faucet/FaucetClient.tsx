'use client';

// External POWNFT claim page for the OgarVerse faucet demo (WIP 2026-12-17).
// The world client exposes no browser wallet, so the cabinet shows the
// rotating number and points visitors here: type the number (presence proof),
// connect a wallet, claim() on SlotFaucet — visitor pays their own gas.

import { useEffect, useState } from 'react';
import { usePrivy, useWallets } from '@privy-io/react-auth';
import { encodeFunctionData, parseAbi } from 'viem';

const CLAIM_ABI = parseAbi(['function claim()']);
const MAINNET_HEX = '0x1';

type MachineStatus = { remaining: number | null; open: boolean | null; contract: string | null };
type Phase = 'enter' | 'connect' | 'claim' | 'sent' | 'error';

export default function FaucetClient({ initialNumber }: { initialNumber: string }) {
  const [number, setNumber] = useState(initialNumber);
  const [phase, setPhase] = useState<Phase>('enter');
  const [msg, setMsg] = useState('');
  const [machine, setMachine] = useState<MachineStatus>({ remaining: null, open: null, contract: null });
  const [tx, setTx] = useState('');
  const { login, authenticated, ready } = usePrivy();
  const { wallets } = useWallets();
  const wallet = wallets.find(w => (w as { walletClientType?: string }).walletClientType) || wallets[0];

  useEffect(() => {
    fetch('/api/faucet/status?collection=pownft')
      .then(r => r.json())
      .then(setMachine)
      .catch(() => {});
  }, [tx]);

  async function verify() {
    setMsg('');
    const r = await fetch('/api/faucet/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ number }),
    });
    const d = await r.json().catch(() => ({}));
    if (d.ok) setPhase(authenticated ? 'claim' : 'connect');
    else setMsg('That is not the number on the machine.');
  }

  async function claim() {
    if (!wallet || !machine.contract) return;
    setMsg('');
    try {
      const provider = await (wallet as { getEthereumProvider: () => Promise<{ request: (a: { method: string; params?: unknown[] }) => Promise<unknown> }> }).getEthereumProvider();
      await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: MAINNET_HEX }] }).catch(() => {});
      const data = encodeFunctionData({ abi: CLAIM_ABI, functionName: 'claim' });
      const hash = await provider.request({
        method: 'eth_sendTransaction',
        params: [{ from: wallet.address, to: machine.contract, data }],
      }) as string;
      setTx(hash);
      setPhase('sent');
    } catch (e) {
      setMsg(e instanceof Error ? e.message.slice(0, 140) : 'Transaction failed');
      setPhase('error');
    }
  }

  const green = '#5cc84d';
  const box: React.CSSProperties = {
    maxWidth: 420, margin: '12vh auto', padding: '2rem',
    border: `1px solid ${green}`, borderRadius: 8,
    background: '#0a0f0a', color: green,
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  };
  const btn: React.CSSProperties = {
    width: '100%', padding: '0.8rem', marginTop: '1rem', cursor: 'pointer',
    background: green, color: '#0a0f0a', border: 'none', borderRadius: 4,
    fontFamily: 'inherit', fontWeight: 700, fontSize: '1rem',
  };
  const input: React.CSSProperties = {
    width: '100%', padding: '0.8rem', fontSize: '2rem', textAlign: 'center',
    letterSpacing: '0.4em', background: '#000', color: green,
    border: `1px solid ${green}`, borderRadius: 4, fontFamily: 'inherit',
  };

  return (
    <div style={box}>
      <h1 style={{ fontSize: '1.2rem', margin: '0 0 0.5rem' }}>▚ POWNFT FAUCET</h1>
      <p style={{ fontSize: '0.8rem', opacity: 0.8 }}>
        {machine.remaining === null ? 'Machine state unknown' :
         machine.remaining === 0 ? 'Machine is empty' :
         `${machine.remaining} atom${machine.remaining === 1 ? '' : 's'} left` +
         (machine.open === false ? ' — closed' : '')}
      </p>

      {phase === 'enter' && (
        <>
          <p style={{ fontSize: '0.8rem' }}>Enter the number on the machine&rsquo;s display:</p>
          <input style={input} maxLength={2} inputMode="numeric" pattern="[0-9]*"
            value={number} onChange={e => setNumber(e.target.value.replace(/\D/g, '').slice(0, 2))} />
          <button style={btn} onClick={verify} disabled={number.length !== 2}>VERIFY</button>
        </>
      )}

      {phase === 'connect' && (
        <>
          <p style={{ fontSize: '0.85rem' }}>Number accepted. Connect a wallet (Ethereum mainnet, you pay gas):</p>
          <button style={btn} onClick={() => ready && login()}>{ready ? 'CONNECT WALLET' : 'LOADING…'}</button>
          {authenticated && <button style={btn} onClick={() => setPhase('claim')}>CONTINUE →</button>}
        </>
      )}

      {(phase === 'claim' || phase === 'error') && machine.contract && (
        <>
          <p style={{ fontSize: '0.85rem' }}>
            Claim 1 atom to {wallet ? `${wallet.address.slice(0, 6)}…${wallet.address.slice(-4)}` : 'your wallet'}.
            One per address. You pay mainnet gas.
          </p>
          {!wallet
            ? <button style={btn} onClick={() => ready && login()}>{ready ? 'CONNECT WALLET' : 'LOADING…'}</button>
            : <button style={btn} onClick={claim}>CLAIM ATOM</button>}
        </>
      )}
      {(phase === 'claim' || phase === 'error') && !machine.contract && (
        <p style={{ fontSize: '0.85rem' }}>Machine not deployed yet — check back later.</p>
      )}

      {phase === 'sent' && (
        <>
          <p style={{ fontSize: '0.9rem' }}>Claimed.</p>
          <a style={{ color: green, fontSize: '0.8rem', wordBreak: 'break-all' }}
            href={`https://etherscan.io/tx/${tx}`} target="_blank" rel="noreferrer">{tx}</a>
        </>
      )}

      {msg && <p style={{ fontSize: '0.8rem', color: '#f66' }}>{msg}</p>}
    </div>
  );
}
