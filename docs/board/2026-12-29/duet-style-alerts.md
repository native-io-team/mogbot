# Duet-style phone alerts (feasibility, Dec 23)

Ask: lock-screen alerts with the agent's name and the message text, like Claude Duet.

Today (origin/main): the push is generic by design. The Worker (services/push-relay/src/alert.ts) sets the words: "An agent finished" / "An agent needs you". docs/push-relay.md says no message text, name or project goes in the push, and it rejects Duet-style content on purpose ("Why a generic alert, not an encrypted one").

What it takes to get Duet-style:
1. Mac encrypts the alert text to a key from pairing (agents/notify.rs + companion/push.rs builds the blob).
2. Relay: accept one opaque `blob` field (docs say this is the only relay change); still refuses readable fields.
3. Phone: a Notification Service Extension in the Expo app (second native target, app group, mutable-content), decrypts and shows "<agent>: <text>". Needs a new native build (TestFlight/App Store), and falls back to the generic alert when the extension doesn't run in time.

Not a quick PR: it changes the privacy model the docs were written around, so it needs Eldar's and Julian's decision first. A cheaper middle step within today's rules: change only the generic copy, e.g. the agent's name is not allowed, but "Needs you" vs "Finished" and grouping per agent on the Mac side are fine.
