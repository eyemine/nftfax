# FAX CHAIN mint economics — decision note

Numbers are from the deployed contract (`0xcC121BF9…Fac5`, Base) and `app/lib/draw.ts`,
`app/lib/tiers.ts`. Written 2026-11-13.

## The machine

- `mintPrice` = 0.002 ETH; `MAX_SUPPLY` = 2,222 → full pool = **4.444 ETH**.
- Prize draw only unlocks at sellout. `prizePerWinner = pool / 11` = **0.404 ETH**.
  11 tiers, one randomly excluded by the seed → 10 paid winners = 4.04 ETH.
- **Owner remainder ≈ 0.404 ETH** (`withdraw` on /draw once supply reached) — the
  "reward" in the plan.
- **A wallet can win only once** across all tiers (`seenWallets` in
  `selectTieredWinners`). Maximum prize per wallet = 0.404 ETH.
- Winners are *holders at the draw block* — selling or moving a mint voids its ticket.
- Tiers are earned by chain depth, not chosen: you cannot buy a Dead Letter mint;
  a chain must physically reach hop 11, which needs other participants
  (same-wallet forwarding and chain loops are blocked).

## The question

Mint ~50% of supply (1,111 mints × 0.002 = **2.222 ETH cost**). Recover costs
**plus** the 0.404 reward → target **2.626 ETH** → needs **7 prize wins**
(7 × 0.404 = 2.828) if the remainder counts toward the reward, or 6 wins +
remainder = 2.828 either way once the remainder is included.

## What the math actually allows

Expected wins ≈ (10/11) × Σ (your share of each tier).

| Strategy | Per-tier share cap | Expected wins | Expected return | Covers 2.626? |
|---|---|---|---|---|
| Uniform 50% of everything | 50% | 5.0 | 2.02 + 0.404 remainder = 2.42 | In EV, ~coin-flip in practice |
| 60% of the 6 scarcest (DL→H6), 50% rest | 60% | ~5.5 | ~2.22 + 0.404 = 2.62 | Marginal |
| 60% of every tier | 60% | 6.0 | 2.42 + 0.404 = 2.83 | EV yes, still not ensured |
| Own all of the 6 scarcest tiers | 100% | ≥5 guaranteed + partial elsewhere | ~2.4–2.8+ | Yes — but nobody else can win those tiers |

## The honest conclusion

1. **"Ensure" doesn't exist below ~100% tier ownership.** The draw is random;
   the only way to *guarantee* cost recovery is to own entire scarce tiers,
   which removes exactly the incentive you want to preserve for others.
   At any per-tier share ≤60%, the ceiling is ~break-even in expectation.
2. **One win per wallet is the binding rule.** 6–7 wins requires 6–7 wallets —
   fine, since mint-per-NFT rules already force many identities, but each
   wallet's mints must be spread so no wallet duplicates a win.
3. **Deep tiers are supply-constrained, not budget-constrained.** You cannot
   mint more Hop 8+ tokens than chains produce — and chains only reach deep
   hops if *other people* keep forwarding. Your scarcest-tier share is earned
   by initiating chains early and pushing them far, not by outspending.
4. **All of this assumes sellout.** Below 2,222 mints there is no draw, no
   remainder, and mint ETH sits in the contract. At 7/day from ~57 minted,
   sellout is ~10 months of *sustained network-wide* play — which is itself
   the reason to keep other players' incentive intact.
5. **Your real edge is structural, not probabilistic:** the ~0.404 owner
   remainder, 5% secondary royalties, and the artwork itself. Frame the 7/day
   minting as an art practice that *happens* to be EV-neutral, not as an
   investment with a return.

## Operational rule

Treat mint spend as production cost. Concentrate new-chain sends toward deep
hops (the scarce tiers accrue to whoever's chains get there first), spread
holdings across ≥7 wallets, never cross ~60% of any single tier, and hold
everything until the draw block.
