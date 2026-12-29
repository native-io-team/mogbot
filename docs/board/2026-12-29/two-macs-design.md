# Stacking two Macs (design note, Dec 23, not built)

Question: can MogBot pool several Macs the way it pools AI accounts (usage wallets)?

What exists today (origin/main, docs/agents.md "Usage wallets"):
- Each engine has an ordered account list on this Mac (wallet.json). A turn uses the first account with room; out of room, it moves to the next.
- Accounts are the user's own logins, kept in this Mac's Keychain and config folders. Nothing crosses machines.
- The phone pairs to one Mac over Tailscale. No Mac-to-Mac link exists.

Options, in order of cost:
1. A second Mac as a wallet account (small/medium): the M1 exposes its engine as an extra account the M5 can route turns to through a Tailscale-only endpoint. Needs a new relay path; turns run on the M1 with its own sign-in.
2. One-way memory copy (small): agent CLAUDE.md memory and chat logs copied from the home Mac to the other. Read-only on the receiver. Avoids write clashes.
3. Two-way sync (large, not recommended): both Macs write the same agent files. Clashes, duplicate routines, and Keychain/engine logins never move.

Constraints: secrets stay in each Mac's Keychain; each agent has one home Mac; routines fire on one Mac only (otherwise they run twice).

Recommendation: option 2 first (memory only), then option 1 if the M1 should add capacity.
