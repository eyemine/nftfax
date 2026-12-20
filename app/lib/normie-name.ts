/// Resolves a Normie's trait-derived agent name ("Seus", "Zori", …) via the
/// Normies API — the same deterministic persona engine that names awakened
/// agents, exposed for every tokenId whether or not it's been awakened.
///
/// Names can change when a Normie zombifies (Type changes → a different slot
/// in the name bijection), so cache on a modest TTL. Never throws — a failed
/// lookup just means the canonical handle is used instead.

const API = 'https://api.normies.art/agents/identity';
const TTL_MS = 60 * 60 * 1000;
const cache = new Map<number, { name: string | null; at: number }>();

export async function normieName(tokenId: string | number): Promise<string | null> {
  const id = Number(tokenId);
  if (!Number.isInteger(id) || id < 0) return null;
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.name;
  try {
    const r = await fetch(`${API}/${id}`, { signal: AbortSignal.timeout(6000) });
    const name = r.ok ? (await r.json() as { name?: string }).name ?? null : null;
    cache.set(id, { name, at: Date.now() });
    return name;
  } catch {
    return null;
  }
}
