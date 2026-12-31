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
3m 1s").

Every chat has two pages, **Chat** and **Activity**, on the switch under its name. Activity is the
same panel as on your computer, in the same order, and each part shows only when it has something:

- **Needs you**: everything that agent is waiting on you for: a request, a login, a key, a
  question. The first is open as its card, and you answer it right there with the same buttons as
  in the chat. The rest are one line each (tap a line to open it), with **Show more** past two.
  Activity shows a small count on the switch while any wait.
- **Now**: the steps of the turn that's running, oldest first, with how many and what it's running
  on (the engine, your account and the model, as your computer recorded them). The current step has
  its own timer. **Stop** is on that line. Tap a group of repeated steps to expand it, and **Show
  output** on a step to read what it printed; it stays open as new steps arrive.
- **Done**: what it finished today, newest first, each with how long it took and when. Tap one to
  see its steps.

For your Chief of Staff, Activity is the whole team: everyone's requests under their names, a row
for each agent that's working (tap one to see its steps, the arrow goes back), and what the team
finished today. It lists what your phone has heard from your computer; an agent whose chat it
hasn't read yet shows up once it has.

Tapping the row above the message box, or "Worked 6 min · 14 steps" under a reply, turns to
Activity on that turn. The message box stays on both pages. When an agent starts working in the
chat you're looking at, the chat turns to Activity once so you can watch. Go back to Chat while it's
still working and it stops doing that, until you pick Activity yourself again. It never turns the
page while you have words in the message box.

### On a foldable or a tablet

Unfolded (800 points wide or more), Agents is three columns: a narrow rail with each agent's key
(a blue dot while it works, an amber one when it needs you) and your rooms, the chat, and Activity
on the right, always open. The chat ends on the middle of the screen, where a foldable folds, so
nothing sits across the hinge. The button at the top of the rail opens the whole list over the left
half: **Needs you** with its count first, then your agents, your rooms, and **New agent** at the
bottom. Pick one and the list closes. Fold the phone and you stay in the chat you were in.

Tables too wide for the screen read row by row, each column named beside its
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
