---
title: Your phone
order: 7
---

The phone app is a full way in to your agents when you're away from your desk: chats, approvals,
result cards, routines, starting new agents, voice messages and more. Your agents still run on your
computer (your Mac or PC), so it needs to be awake with the app open.

## Get the app

The iPhone app is free on the [App Store](https://apps.apple.com/app/mogbot/id6833062484). The desktop
app links it too, and shows a code you can scan with your iPhone's camera.

There's no Android app to download yet.

## How your phone reaches your computer

There are two ways. You can use either, or both.

- **Our phone relay (when your computer is signed in).** Sign in to a free Mogbot account on the computer
  (see [Accounts and usage](accounts-and-usage.md)) and your phone reaches your computer from anywhere,
  with nothing else to set up. Everything between them is end to end encrypted with your computer's
  key; the relay can't read it or pretend to be your computer.
- **Your own Tailscale.** Free, and no Mogbot account needed. Install Tailscale on the computer and on
  the phone, and **sign in to both with the same Tailscale account** before you pair. That's the one
  thing that makes pairing fail without a clear reason.

If both are set up, the phone tries the relay first and falls back to Tailscale. When one is slow to
answer (Tailscale waking up on the phone, say), the phone tries the other at the same time after a
few seconds and keeps whichever answers first.

A picture that can't be fetched says "Image not available"; tap it to try again. Opened full
screen, a picture starts from the thumbnail you tapped, shows a spinner while the full one comes,
and if it doesn't load says so and keeps trying while it's on screen. The pictures either side are fetched
once the one you're looking at is here, never the whole chat's at once.

## Pair your phone

1. **On your computer:** click the **gear** at the foot of the sidebar and choose **Pair your phone** (or open
   **Settings → Phone**). The app walks you through each step, including turning on phone access
   and, if you're not signed in, Tailscale on both devices. Then it shows a code.
2. **On your phone:** open the app and tap **Scan the code**. It asks "Pair with *your computer's name*?"
   first; tap **Pair**.
3. **On your computer:** click **Allow**. Both sides say **Paired**.

Your phone checks that it's really talking to your computer before it sends anything. If you scan a code
from a different computer than the one you paired with, it says it isn't
yours and stops.

A short drop is silent: the phone reconnects in the background, keeps showing what it had, and holds what you send until your computer answers. Through the relay the conversation itself carries on across the drop: when the connection comes back it picks up the same session, so nothing you or your agent sent is lost or repeated, and you aren't asked to sign in again. Only after about three minutes without a connection does it say so. Then it shows a short checklist of what to look at: the computer awake
with the app open, Tailscale on with the same account (when you use Tailscale), and the phone
paired. When a Mac told the phone it was going to sleep, it says that instead: **Your Mac went to sleep**.

Agents work on your computer, not on the phone: closing the app never stops them.

While an agent works, the chat stays as it was: your message, and then its answer when it's done.
What it's doing in the meantime is one row above the message box ("Running npm test · 8 steps ·
3m 1s"). Tap it to see recent steps, what the agent said along the way and which teammates
are helping. Tap a group of repeated steps to expand it. Long lists open on the latest entries.
When earlier steps are available, tap **Show** to read them. A count without a button means
your computer no longer has those details. The current step has its own timer at the bottom.
If you tap **Show output** on a finished
step, it stays open as new steps arrive, for as long as that step is still in the list. Under the
agent's name it says what that turn is running on, as your computer recorded it (the engine, your
account and the model), when your computer says. Stop is at the top, and swiping down
closes it. It never opens by itself. If the agent is waiting for your OK, the last line says so
and Review takes you to the card. After it answers, "Worked 6 min · 14 steps" under the reply
opens the same view for that turn. Tables too wide for the screen read row by row, each column named beside its
value.

Chrome asks for its own Allow, in a window on your computer, the first time an agent uses a site
in your Chrome. The phone can't show or answer that window, so a step in your Chrome that sits for
20 seconds says "Chrome may be waiting for you to click Allow on your Mac", and the agent's row in
the list says "Allow in Chrome?". While your Mac's screen is locked Chrome can't show that window at
all, so the step says your Mac is locked instead and the row says "Unlock your Mac to go on".
The same lines show on the desk. Two ways to stop this happening: add Mogbot for Chrome (Settings →
Agents → Let agents use your Chrome), which never shows that window, or turn on **Keep the screen
on while agents work** (Settings → Agents, off by default), which keeps the screen from sleeping
and locking while an agent is busy and lets it lock as usual once they're idle. It can't stop a
lock you ask for, like closing the lid.

## What the phone can't do

Pushing to git, deleting agents, and a few room settings are done on the computer.

## Notifications

On a Mac, you get macOS notifications and a Dock badge when an agent needs you, finishes something
you asked for, or a routine posts. Agents passing work among themselves don't notify you; what
they say is in their chats, marked unread. Change them in **Settings → Notifications**.
On this Mac, click a message notification or choose **Open** to return to its conversation or room.

Restoring a chat in a background window keeps its unread messages and pending alert until you
bring it forward. A locked Mac leaves phone alerts on, even if it still has the chat open.

While the phone app is connected to your computer, it gets the same alerts: approvals and anything that
needs you right away, plus replies. The badge on the app icon matches the Mac's Dock badge, and an
alert goes away once you've handled it on either device.

If an account gets signed out or runs out of usage while your agents work unattended, you get one
notification saying so (not one per failed run), even during quiet hours.

Approval requests bypass quiet hours. Other alerts are held during quiet hours
and summed up in one when they end.

If the app on your computer is too old to wake the phone, the phone's Settings says **Update your
Mac** (or computer): until you do, notifications arrive only while the phone app is open.

Background alerts use the notification service. After pairing, the phone
asks once whether it may show notifications; if you said Not now, **Settings → Notifications → On this
phone** says **Not asked yet** and tapping it asks. Its **When the app is closed** row says whether your
computer has a registration (**On**) or shows a reason such as **This build can’t register**,
**No token from Apple**, or **Off on your Mac**. Registration alone does not confirm delivery.
While a phone hasn't registered, or has notifications switched off for the app, your computer's **Settings → Phone** names it and says it hears nothing
with its app closed.
To check it without waiting for a real approval, close the app on the phone, then on your computer
open **Settings → Phone** and click **Send a test notification** under **Phone notifications** (or
run it from ⌘K). It sends one "New message from an agent" alert to each paired phone and shows one
line per phone: **not sent** with what's missing (no token from the phone yet, notifications turned
off, a self-built app), **not accepted by the notification service** with the service's own reason,
or **accepted by the notification service**. Accepted means Apple's or Google's service took it,
not that it arrived: your computer can't see delivery, so look at the phone.
Some earlier iPhone builds could skip registration. After updating, open the phone app once
while it can reach your computer. The app tries to refresh its registration using the existing
pairing and retries on reconnection if Apple or Google cannot return a token.
For time-sensitive work, check **Needs you** on your Mac.

While you dictate on the phone, its screen stays on, so it can't lock mid-sentence and lose your
words. It locks as usual once you stop.

## A project's site on the phone

On the Projects tab each project has a **Preview** row. Tap **Show the site** and your computer takes a picture of the site it is running; the picture sits right on the project's card, at Phone or Desktop width, with when it was taken. Tap the circular arrow for a new one, or the picture to open it full size. It needs the site running on your computer; if it isn't, the card says so.

Settings on the phone also lists your **Dictation words**, the names and terms dictation should always get right. They are kept on your computer (Settings → Agents → Dictation there). The phone shows them read-only, with what each was heard as, and lets you remove one; adding stays on the computer.

## Files from your agents

Tap a file an agent sent to open it in the phone's viewer (videos play there). Files of any size open: while a big one downloads, the file shows how much has come ("4.2 MB of 20 MB"). Once a file has opened, it opens again straight away without downloading. Files you send from the phone can still be up to 25 MB each.
