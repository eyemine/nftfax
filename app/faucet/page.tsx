import { Suspense } from 'react';
import FaucetClient from './FaucetClient';

export const metadata = { title: 'NFT FAUCET — nftfax.app' };

export default async function FaucetPage({ searchParams }: { searchParams: Promise<{ n?: string }> }) {
  const { n } = await searchParams;
  return (
    <Suspense>
      <FaucetClient initialNumber={n || ''} />
    </Suspense>
  );
}
