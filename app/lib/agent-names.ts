/// Resolves an agent's display name for fax headers and directory badges.
///
/// normie → trait-derived name via api.normies.art (the same engine that
/// names awakened Normies). chonk / deadfellaz / pow → ERC-8217 adapter
/// registrations: the curated HotChonks artist roster first, then the
/// agentnfts.io index (which reads the adapter on-chain) so names holders
/// set when waking their own NFTs resolve too. The API only returns `name`
/// for actually-registered agents — 404s and misses are negative-cached.
///
/// Never throws — a failed lookup just means the canonical handle is used.

import { normieName } from './normie-name';

/// HotChonks artist roster — curated personas, set before the tokens were
/// adapter-registered. Keyed by tokenId.
const CHONK_ARTISTS: Record<string, string> = {
  '697': 'Red Hammer',
  '9534': 'Kidman',
  '588': 'Pearce Resurgance',
  '599': 'Forked',
  '601': 'Ruff',
  '606': 'Blues Dandy',
  '676': 'Delilah',
  '678': 'Sandy Freeland',
  '681': 'Dolly',
};

const AGENTNFTS: Record<string, { chain: string; contract: string }> = {
  chonk: { chain: 'base', contract: '0x07152bfde079b5319e5308c43fb1dbc9c76cb4f9' },
  deadfellaz: { chain: 'mainnet', contract: '0x2acab3dea77832c09420663b0e1cb386031ba17b' },
  pow: { chain: 'mainnet', contract: '0x9abb7bddc43fa67c76a62d8c016513827f59be1b' },
};

const TTL_MS = 30 * 60 * 1000; // their index refreshes every 15 min
const cache = new Map<string, { name: string | null; at: number }>();

export async function agentName(collection: string, tokenId: string | number): Promise<string | null> {
  if (collection === 'normie') return normieName(tokenId);
  const src = AGENTNFTS[collection];
  if (!src) return null;
  const key = `${collection}:${tokenId}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.name;
  const curated = collection === 'chonk' ? CHONK_ARTISTS[String(tokenId)] : undefined;
  if (curated) { cache.set(key, { name: curated, at: Date.now() }); return curated; }
  let name: string | null = null;
  try {
    const r = await fetch(`https://agentnfts.io/api/agent/${src.chain}/${src.contract}/${tokenId}`,
      { signal: AbortSignal.timeout(6000) });
    if (r.ok) {
      const j = await r.json() as { name?: string };
      name = typeof j.name === 'string' && j.name.trim() ? j.name : null;
    }
  } catch { /* miss = no badge */ }
  cache.set(key, { name, at: Date.now() });
  return name;
}
