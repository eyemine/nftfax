# Draft — Cryptographics Preservation Funding Post

**Suggested venues:** Mirror/Paragraph essay + Gitcoin/Giveth rounds, cross-post to Gnosis forum,
Farcaster / channels, NFT-preservation and generative-art Discords.
**Working title:** "Keeping a 2018 generative art protocol executable: the Cryptographics rescue, and what it still needs"

---

## Summary ask

Funding and in-kind support to permanently preserve Cryptographics — a 2018
on-chain generative collage protocol that predates Autoglyphs and Art
Blocks — and to complete its second life as a live generative layer inside
nftfax.app, a physical-exhibition chain-letter artwork.

## What Cryptographics is

Deployed to Ethereum mainnet by DeCenter in October 2018, Cryptographics let
artists upload "asset packs"; anyone could roll a seed and watch an on-chain
algorithm compose the elements into a unique print-ready A4 @ 300 DPI
collage. What the contract stored was not an image but a *recipe* — a
finalSeed and asset pool sufficient to recompute the exact composition
forever. It shipped before ERC-721 was finalised; only 496 were minted.

It is genuinely early generative art infrastructure, and it was decaying the
way legacy projects always do: not a single failure, but rotting pins,
a dead backend, and tokenURIs the contract never served in the first place.

## What the rescue already did (funded by us, completed)

- Read all 140 packs / 3,048 assets from on-chain records.
- Byte-verified every recovered file against its on-chain CID.
- **~3,900 objects recovered, 99.8%**: 2,811 asset files, 134 pack metadata
  docs, all 496 canonical minted renders — pinned on two independent
  self-operated Kubo archive nodes (continuously synced).
- **Permanent Arweave mirror (2026-12-03)**: the complete archive as a single
  CAR export, paid once, stored permanently —
  `ar://8rmGQZdvHkrSYdm7hS8ZxMG8wVy4ubeZQqPtnv4fVGTB`
  (https://gateway.irys.xyz/8rmGQZdvHkrSYdm7hS8ZxMG8wVy4ubeZQqPtnv4fVGTB).
  Byte-verified after upload: SHA-256 of the retrieved bytes matches the
  source export exactly. Anyone can re-import this CAR into any IPFS node
  and re-serve the entire archive — survival of the bytes no longer depends
  on any operator, company, or subscription.
- Reconstructed 496 standards-compliant metadata JSONs from on-chain
  recipes — honestly labelled reconstruction, not forgery.
- Documented the honest losses: 5 asset PNGs + 1 pack cover; 20 mints
  reference missing ingredients (renders survive; recipes can't fully
  re-execute).

Because pinning is hosting rather than access control, this restores
availability for everyone — including cryptographics.app itself and any
other archivist.

## What it already powers

The recipe executes again — inside nftfax.app, where incoming fax IDs seed
the original 2018 composition algorithm line-for-line, output on the A4
canvas it was designed for, dithered for a real thermal printer in a
physical gallery exhibition. A provenance sidecar (seed, packs, picks)
travels with every render — verification is checkable, not claimed. My own
68 packs (of the 140) form the default allowlist; third-party packs are
opt-in per artist.

## What funding unlocks

| Item | Why |
|---|---|
| ~~Second pinning provider + redundancy~~ | **Done (self-operated, 2026-12-03):** the full 714-pin archive is replicated on a second independent Kubo node (separate host, daily sync). Still open: a pin with an independent third-party provider (Filebase conversation in progress) so availability survives even the operator — the whole point of the rescue is that this never depends on one party again |
| Retry waves for the 6 unreachable files | Providers rejoin; recovery isn't finished while anything is missing |
| Third-party artist outreach + opt-in onboarding | The artists hold moral rights to their packs; expanding the allowlist is a people problem, not a code problem |
| Physical exhibition costs | Thermal printer, paper, gallery running costs — the payoff that makes preservation visible |
| Time | Sustained solo maintenance of archive infra, verification tooling, and the integration |

## What supporters get

- Named credit on the archive and in the exhibition materials.
- Early access to the collector-facing Cryptographic→fax flow (legacy
  Cryptographics holders get new utility for free).
- A documented, repeatable preservation methodology — the same tooling has
  already been applied to rescuing in-flight NFT metadata elsewhere.

## How to support

- Grant/patronage: [wallet/address TBD — eyemine.eth]
- In-kind: pinning capacity, gateway sponsorship, archival review.
- Signal: if you hold a Cryptographic, an asset pack, or wrote about the
  project in 2018–2019 — a public acknowledgement that this work matters is
  worth as much as the money.

The chain isn't broken. It was just waiting for paper.

— eyemine.eth / GhostAgent
