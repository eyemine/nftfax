# Draft — Gnosis Forum Post

**Suggested category:** Ecosystem / Project Updates (or reply thread on the existing Pipes GIP)
**Working title:** "Claimed-identity spoofing in NFT-gated apps: what we found and fixed in our Gnosis-integrated stack"

---

Hi Gnosis forum — posting a short technical write-up of an authentication
vulnerability class we found and fixed across our own apps, because we suspect
it exists in other NFT-gated and Safe-adjacent tooling, and the fix pattern is
reusable.

**Context.** We run nftmail.box and nftfax.app — an NFT-gated chain-letter
game where `@fax` identities are NFTs (POW NFTs on Gnosis Chain, plus
Chonks/Deadfellaz/Normies on Base and Ethereum), built as a public
proof-of-concept for Pipes, our operator-blind coordination layer for Safe
signers. Identity is entirely on-chain: your wallet holding a specific NFT is
your account.

**The bug.** Several API routes accepted a client-supplied wallet address
(`?wallet=0x…`) and gated on whether *that address* owned the relevant NFT.
The check verified the NFT's owner — not the caller. Since NFT ownership is
public, anyone could pass a victim's address and read their in-tray, send
faxes in their name, or spend their credits. Classic confused-deputy: the
server verified a true fact about the wrong subject.

We verified the hole was live, then closed it across thirteen routes in one
patch.

**The fix.**

1. **Session-bound wallet auth.** Sign-in is a `personal_sign` challenge
   verified server-side; the recovered address — not any client field — is
   the identity. It mints a 30-day HMAC session token bound to that wallet.
2. **Safe-aware signature verification.** Plain ECDSA recovery is not enough
   for Gnosis users: Safes sign via ERC-1271, and counterfactual/undeployed
   Safes via ERC-6492. We verify 1271 on **Ethereum, Base, and Gnosis Chain**,
   because player Safes live on all three. A Safe signature that fails to
   verify on one chain can be valid on another — skipping Gnosis meant real
   users couldn't sign in at all.
3. **No claimed fields.** Every gated route now resolves identity from the
   session token; `?wallet=` is ignored for authorization. Internal
   service-to-service hops forward the caller's credential rather than
   trusting a body field.
4. **Mobile reality.** Wallet app-switching on Android can kill the tab
   between signature and response, so the session token also rides as an
   `Authorization: Bearer` header — not only a cookie that the wallet's
   in-app browser may drop.
5. **Caller-auth at trust boundaries.** Routes proxied to our relay now
   require a verifiable caller proof (Privy access token or Farcaster Quick
   Auth JWT) instead of implicit trust between our own servers.

**Why post it here.**

- Two of our identity sources are Gnosis-native (POW NFTs on Gnosis Chain;
  players' Gnosis Safes), and Pipes is aimed at Safe signer coordination —
  the GIP thread for that is still open if delegates want to see the actual
  attack surface we're hardening.
- `?wallet=` / claimed-address gating is a copy-paste pattern we'd bet exists
  in other NFT-gated frontends. If your auth check answers "does *someone*
  own this NFT" rather than "does *the caller* own it", it's bypassable.
- Honest scope note: this is self-review plus live verification, not an
  external audit. We'd welcome eyes on the approach — the Pipes reference
  implementation is public, and nftfax.app is live if anyone wants to test
  the boundary.

Happy to answer questions. The short version: verify the signature, bind the
session to the recovered wallet, check ERC-1271 on every chain your users'
Safes live on, and never let a request parameter name its own identity.

— eyemine.eth / GhostAgent (nftfax.app · nftmail.box · Pipes)
