/// Alias layer for @fax handles — lets an NFT answer to a name.
///
/// Canonical handles are mechanical (`dfz.7837@fax` IS Deadfellaz #7837).
/// An alias is a community-flavoured pointer at the same mailbox:
/// `deadjimmy@fax` resolves to `dfz.7837@fax` and delivers to the same tray.
///
/// The alias binds to the TOKEN, not the wallet — consistent with "a handle
/// IS an NFT". Whoever currently holds the token can set/rename its alias
/// (the claim route re-verifies ownerOf), so a traded NFT's name follows it
/// until the new owner claims a different one.
///
/// Namespaces are per-collection: a Deadfellaz alias must read `dead<name>`.
/// That makes provenance self-describing and keeps other collections' naming
/// schemes open for their own rules later.
///
/// Storage is a local JSON file (same pattern as the faucet ledger in
/// faucet.ts) — the registry is small and only read on send/resolve.

import { existsSync, readFileSync, mkdirSync, openSync, writeFileSync, fsyncSync, closeSync, renameSync } from 'fs';
import { dirname } from 'path';
import { parseFaxHandle } from './fax-ownership';
import type { CollectionKey } from './theme';

const ALIAS_FILE = process.env.FAX_ALIAS_FILE || `${process.cwd()}/data/fax-aliases.json`;

/// Per-collection namespace rules. A collection absent from this map does not
/// support aliases yet. `dead<name>` for Deadfellaz: 3–24 chars after the
/// `dead` prefix, lowercase alphanumeric only (no dots — a dot would collide
/// with the canonical `<prefix>.<tokenId>` grammar).
const ALIAS_RULES: Partial<Record<CollectionKey, RegExp>> = {
  deadfellaz: /^dead[a-z0-9]{3,24}$/,
};

const RESERVED = new Set([
  'deadfax', 'deadfellaz', 'deaddfz', 'deadadmin', 'deadmod', 'deadhelp',
  'deadpostmaster', 'deadsupport', 'deadroot', 'deadwww', 'deadnft',
]);

export interface AliasEntry {
  alias: string;
  /// Canonical local handle, e.g. `dfz.7837`.
  handle: string;
  collection: CollectionKey;
  tokenId: string;
  /// Wallet that set it (the owner at claim time). Informational.
  setBy: string;
  at: number;
}

interface AliasStore {
  aliases: Record<string, AliasEntry>;
}

function load(): AliasStore {
  try {
    if (existsSync(ALIAS_FILE)) {
      const parsed = JSON.parse(readFileSync(ALIAS_FILE, 'utf8')) as AliasStore;
      if (parsed && typeof parsed === 'object' && parsed.aliases) return parsed;
    }
  } catch { /* fall through to empty */ }
  return { aliases: {} };
}

function save(store: AliasStore): void {
  mkdirSync(dirname(ALIAS_FILE), { recursive: true, mode: 0o700 });
  const tmp = `${ALIAS_FILE}.${process.pid}.tmp`;
  const fd = openSync(tmp, 'w', 0o600);
  try { writeFileSync(fd, JSON.stringify(store)); fsyncSync(fd); }
  finally { closeSync(fd); }
  renameSync(tmp, ALIAS_FILE);
}

/// Validates a candidate alias for a collection. Returns an error string or
/// null when valid.
export function validateAlias(collection: CollectionKey, alias: string): string | null {
  const rule = ALIAS_RULES[collection];
  if (!rule) return 'This collection does not support aliases yet.';
  if (!rule.test(alias)) {
    if (collection === 'deadfellaz') {
      return 'A dead alias must be dead<name>: 3–24 lowercase letters/digits after "dead" (e.g. deadjimmy).';
    }
    return 'Invalid alias.';
  }
  if (RESERVED.has(alias)) return 'That name is reserved.';
  // Belt and braces: an alias must never parse as a canonical handle.
  if (parseFaxHandle(alias)) return 'That name collides with a canonical handle.';
  return null;
}

/// Resolves an alias to its canonical handle (`dfz.7837`), or null.
export function resolveFaxAlias(alias: string): AliasEntry | null {
  const clean = alias.trim().toLowerCase().replace(/@fax$/, '').replace(/@nftmail\.box$/, '');
  const entry = load().aliases[clean];
  return entry ?? null;
}

/// The alias currently bound to a token, or null.
export function aliasForToken(collection: CollectionKey, tokenId: string): string | null {
  const store = load();
  for (const entry of Object.values(store.aliases)) {
    if (entry.collection === collection && entry.tokenId === tokenId) return entry.alias;
  }
  return null;
}

/// tokenId -> alias map for a whole collection (rolofax badges).
export function aliasesForCollection(collection: CollectionKey): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of Object.values(load().aliases)) {
    if (entry.collection === collection) out[entry.tokenId] = entry.alias;
  }
  return out;
}

/// Claims an alias for a canonical handle (`dfz.7837`). Caller has already
/// verified the wallet owns the token on-chain. Renaming frees the previous
/// alias immediately; taking an alias held by ANOTHER token is refused — the
/// name's owner must release or rename it first.
export function claimAlias(handle: string, alias: string, wallet: string):
  { ok: true; entry: AliasEntry } | { ok: false; error: string; status: number } {
  const identity = parseFaxHandle(handle);
  if (!identity) return { ok: false, error: 'Not a recognised @fax handle.', status: 400 };
  const clean = alias.trim().toLowerCase();
  const invalid = validateAlias(identity.collection, clean);
  if (invalid) return { ok: false, error: invalid, status: 400 };

  const canonical = handle.trim().toLowerCase().replace(/@fax$/, '').replace(/@nftmail\.box$/, '');
  const store = load();
  const existing = store.aliases[clean];
  if (existing && !(existing.collection === identity.collection && existing.tokenId === identity.tokenId)) {
    return { ok: false, error: `${clean}@fax is already taken.`, status: 409 };
  }

  // Renaming: drop any previous alias bound to this token.
  for (const [name, entry] of Object.entries(store.aliases)) {
    if (name !== clean && entry.collection === identity.collection && entry.tokenId === identity.tokenId) {
      delete store.aliases[name];
    }
  }

  const entry: AliasEntry = {
    alias: clean,
    handle: canonical,
    collection: identity.collection,
    tokenId: identity.tokenId,
    setBy: wallet.toLowerCase(),
    at: Date.now(),
  };
  store.aliases[clean] = entry;
  save(store);
  return { ok: true, entry };
}

/// Releases whatever alias the token behind `handle` currently holds.
export function clearAlias(handle: string): boolean {
  const identity = parseFaxHandle(handle);
  if (!identity) return false;
  const store = load();
  let removed = false;
  for (const [name, entry] of Object.entries(store.aliases)) {
    if (entry.collection === identity.collection && entry.tokenId === identity.tokenId) {
      delete store.aliases[name];
      removed = true;
    }
  }
  if (removed) save(store);
  return removed;
}
