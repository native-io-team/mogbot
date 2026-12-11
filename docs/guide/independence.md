---
title: Independence
order: 4
---

**Independence** is how much your agents do without asking you. It's one slider with four stops,
from "Asks a lot" to "Just does it".

| Stop | What it does on its own |
| --- | --- |
| **Careful** | Reads and looks around; asks before bigger changes. |
| **Steady** | Reads and edits; asks before running changes or anything leaving your computer. |
| **Bold** (where a new install starts) | Does local work on your computer; asks before anything leaves it. |
| **Unleashed** | Does anything you ask; stops only before spending money. |

## What you ask for covers its steps

At Steady, Bold and Unleashed, when an agent is working on what you typed in its chat, the local
steps that needs run without a card, each with a line in "What it did" that says what it was in plain words ("Allowed — part of
your ask · Built it", or "Built it, and 1 more step" when one command line ran several). Where the command alone can't say, the
agent's own description of it is shown, marked "(agent's words)". The exact command is one click away, behind that line's arrow. Spending money, your keys and logins, deleting for good, pushing, deploying, publishing and
sending still ask, on a card that names the task in your words. When outside text came in with your
message (or the conversation read a web page), your ask still covers local work, but anything
written off your computer and any package new to the project asks too. A turn started only by a
routine, another agent or outside text doesn't count as your ask. At Careful everything still asks.

## Setting it

- For the whole team: **Settings → Independence**, or on the phone in Settings.
- For one agent: the same slider in that agent's editor. "Same as team" puts it back. An agent set
  differently from the team shows a small label in the sidebar.
- From chat: "Make Finance careful" or "Put Social Posts on Unleashed". Raising a level asks you on
  a card first. Lowering it applies straight away, with a line in the chat.

If you sound tired of being asked, or unhappy that something went ahead, the Chief may offer a
change once, in one line. You can ignore it.

## Turning on Unleashed

Moving to Unleashed (on the slider, on the phone, or by asking the Chief) first shows a warning:
Unleashed sends and posts as you, deletes, uses your keys and logins, and pushes, even to `main`,
without a card; it stops only before spending money. You confirm with **Turn on Unleashed**, or keep
the level as it was. Lowering a level never asks.

At Bold and Unleashed, opening something in your browser (a LinkedIn post, a Slack message, a GitHub
issue, a tab) never asks, even when its name has a word like "Post" or "Merge" in it. Only the
button that does the send asks, and only at Bold.

## What never runs

At every independence level, an agent can’t stop programs by name. `pkill`, `killall`, and a
`kill` fed by `pgrep` or `ps … | grep` are refused without an Allow card because they can stop other
agents’ work. An agent may stop only a process it started, using its verified process ID or a port
reserved for that work.

## What always asks

At every stop, agents ask before spending money. That includes paid tools that charge a prepaid
balance per call, such as treg's `call` and `call_media`; looking things up in its catalog or checking
the balance doesn't ask.

Below Unleashed they also ask before using your passwords or other credentials, deleting something
for good, pushing to production or a protected branch (like `main`), publishing a release or package,
changing settings that affect what others see (domains, DNS, repository visibility), and anything that
would keep running on your computer by itself (like a launch agent or a change to your shell profile).

At Unleashed none of those ask, and neither do these, which ask below it: having read a web page or
an email earlier in the conversation, a plan of sends and pushes (it goes ahead with a line listing
them), and installs when the disk is nearly full (a line says so instead).

At Bold and Unleashed, a tool the app doesn't know how to read asks rather than running unchecked;
the engines' own planning tools (to-do lists, tasks, skills) don't. A command whose program name is
built from a variable joined to other text (`curl${IFS}…`) asks, since the app can't tell what it
runs, also inside `bash -c '…'`. So does code a shell or an interpreter reads from somewhere the
line doesn't show: a pipe (`… | bash`), `<(…)`, a here-document that builds it with `$(…)`, or a
script the same line wrote from another program's output and then ran. Text handed to `bash -c` or `eval` that runs another command's output (`$(…)` or backticks) asks too, unless it only prints where, who or when (`$(pwd)`, `$(date)`), is a one-line installer download (`bash -c "$(curl …)"`, which asks only after outside text), or is a shell setup line like `eval "$(brew shellenv)"`. A here-string or a pipe fed to a shell or to `source` (`source /dev/stdin <<< "$(…)"`, `… | source /dev/stdin`) asks the same way. A download saved into a shell profile, a launch agent, git's or ssh's settings, or a repository's hooks (`curl -o`, `-O`, curl's header, cookie and trace files, `wget -O`, `wget -P`, or wget's log) asks, and so does any `wget -e` / `--execute` or wgetrc (`WGETRC=`, `--config`), and a recursive `wget` whose files land in your home or `~/Library`. Setting a git option that runs a program later (`core.hooksPath`, `core.fsmonitor`, a pager, editor, filter, diff tool, external diff, config hook (`hook.<name>.command`), credential helper, `include.path`, or an alias starting with `!`) asks in any scope, and so does handing git such a setting for one command (`git -c core.pager=… log`, `--config-env`, or `GIT_CONFIG_KEY_0=…`, `GIT_CONFIG_PARAMETERS`, `GIT_SSH_COMMAND` and `GIT_EXTERNAL_DIFF` before `git`) or another config file (`GIT_CONFIG_GLOBAL`); `git config user.name`, `git -c color.ui=always` and other settings run. `xargs` and `parallel`
handing a delete, move, copy or upload the paths they read ask too. On Windows, at Bold, a
PowerShell command asks unless it only reads (`Get-ChildItem`, `Get-Content`, `Test-Path` and the
like): `Remove-Item`, `Invoke-WebRequest`, `Set-Content` and their short names ask, however they're
spelled (backticks inside a name, or a name worked out as it runs with `& (…)`), and so do Windows'
own download and install tools (`certutil -urlcache`, `bitsadmin`, `mshta`, `msiexec`, `schtasks
/create`, `reg add`).

At Bold, the first time in a task that an agent sends data to a site (a request with a body, an
upload, `scp` or `rsync` to another computer), it asks you once: "Send data to example.com?". Allow
lets it send there again without asking until the task finishes; the next task asks again. That
Allow covers sending data written in the command to that site, nothing more: anything worked out as it runs (`$(…)`, a `$NAME`) or read from a file (a body, header or query starting `@`, or curl's `--variable`), a
signed-in request (a token or cookie), a delete, or a post to an app's API (Slack, GitHub, Vercel, a
payment service) still asks as it always did. Feeding a file to `ssh`, `nc` or `openssl` counts as sending it. Reading a page never
asks, and neither does sending to this computer (`localhost`). Data put in a web address itself (a
GET request's query) isn't caught by this. Neither is what a script does once it runs: at Bold,
running code (`python -c …`, a script file) is work the agent does, and only the commands the app
can read in it are checked.

With "exact words" on (Settings → Independence), every send still shows you its words first, at
Unleashed too. That one card is the OK for the whole send: allowing it covers every step that gets
those words out in that tab on that site (paste, the date, Schedule, Post), with no second card, for
up to 15 minutes. It ends the moment the agent types again (even the same words, say to a second
person; a date or time doesn't count) or opens or navigates to a page, and clicking the same button a
second time asks again. Only buttons that are steps of getting the words out (Post, Send, Reply,
Publish, Schedule, Confirm, Next, Done, Save, or none at all) ride on it, up to eight different ones;
a Delete or Invite button, or a button in another language, asks. Different words are a new card. One thing it can't tell apart: a site's own
Forward or Share button, clicked on that page before any typing.

At Bold, a picture, video or PDF the agent made in its own folder, or a picture or video in your
projects folder (where agents make and render work), goes onto a page (a post's image or video)
without a card: you already OK'd the post's words. Uploading any of your other files, or a PDF from
a project, still asks.

## Trust per repository

You can trust one GitHub repository differently from the rest: "in the Mogbot repo you can open issues
and merge without asking, in WorkSpan never." Tell the Chief or the agent in chat. **Trusted**: issues
and pull requests in that repo (create, comment, review, merge) stop asking, at every level. **Never**:
changes and pushes in that repo always ask, even at Unleashed. A repo's settings, releases, deleting
and pushes aren't covered by trusting it. Work answering outside text never gets a trusted repo's
shortcut.

## Text from outside

When an agent is working on something that came from outside (a web page, an email, a message from
someone else, a GitHub comment), it never runs above Steady for that work, whatever its own level.
Below Unleashed, after reading outside content, sending data to another site or installing a new
package asks you for the rest of that conversation.

## Approval cards

When an agent needs your OK, a card appears in its chat showing exactly what it wants to do: the
command, the file, the site or the message. The agent's row says "Needs your OK" while it waits,
and opening its chat takes you to the card, in whichever of its conversations it was asked, however
far back it is. **Review** on the "needs your OK" bar does the same.

- **Allow** or **Deny**. Some cards also offer **Always allow** for that kind of thing (for
  example, web searches). When an agent reads one of your apps (searching your Gmail, say), it
  offers **Always allow reading your Gmail**: every read of that app stops asking, while sending,
  changing or deleting anything there still asks each time. On the phone it sits on its own line
  under Allow.
- An app can say which of its own tools only read and which may destroy something. A tool that
  says it only reads runs without asking at Steady and above (never when the agent is answering
  text from outside), and one that says it may destroy asks at Bold, like a delete. These hints
  never loosen the rest: money, passwords and keys, and deleting for good still ask, and so does
  a tool the app is known to charge for. An app that says nothing is judged by its tool's name,
  as before. The app is only read for this when it's one you connected through a login card.
- A card for one of your apps lists what it will send as plain lines (To, Subject, then the
  text), each value exactly as it goes, never as code.
- Answer from the computer, the phone, or by typing "yes" or "approve it" in the chat when there's
  exactly one card open.
- A card can be answered once. If you answer on the phone and the computer at the same moment, only the
  first answer counts and the other says "Already answered". If the phone loses its connection
  just as you tap, it asks your computer again once it's back, and a card your computer already
  took your answer for shows that answer, never an error.
- The app records where each answer came from (this Mac, your phone, your phone's lock screen, another agent
  you made an admin, the app at your independence level, or a rule you made) beside the answer.
- A card that offers **Always allow** says in one line what it would cover ("Every future command starting
  with `git push` from this agent."). A card for something that can never be kept as a rule (spending, deleting for good, force pushes, credentials, administrator commands, system changes) says it can't be always allowed, and refuses it. A plain push can be: "this repo, go ahead" is a rule you can keep.
- **One repo's issues.** When an agent files, edits or comments on an issue, or comments on a pull request, with the repo named on the command (`gh issue comment 4 -R owner/repo`), its card can offer **Always allow** for that agent and that repo only. It keeps working after the agent has read outside content, so an agent that reads a repo and files issues back stops asking. It never covers closing, merging, pushing, deleting, `gh api`, another repo, a command that leaves the repo unnamed or reads its text from a file, and it never runs while the agent is answering text from outside or when the text holds a secret the app knows. Mind that an `@name` in an issue or comment, and the assignees on an edit, notify those people. You can also say it in chat ("you can always file issues in owner/repo"); it is kept for that one agent, never the whole team, and undone like any other rule.
- An answered card folds to one line and says where the answer came from when it wasn't at your desk: "Allowed on your phone", "Allowed from the Lock Screen", "Allowed by the Chief", "Allowed by your rule". A card that can't be always allowed shows the app's one-sentence reason in place of **Always allow**; one that can shows a sentence of what it skips under the answers.
- A card waits for you, even after the agent's turn ends or the app restarts. Allow it later and
  the agent picks that exact step back up on its own, with a line saying so. Pressing Stop withdraws
  an agent's open cards; one left unanswered for three days closes by itself.
- To stop accidental clicks, Allow is inactive for a moment after a card appears, and typing in the
  message box never answers a card.

**One yes for a whole plan.** When an agent has several outward steps ahead (say, a redeploy, an
issue and two comments), it can list them on one card, "Do these under your name?". One Allow
covers exactly those steps for an hour, and a listed deploy covers redeploying that project while
the hour lasts. A listed push or pull request also covers the app's own Push and pull request
steps, so they don't ask again on a card of their own. It never covers money, credentials, deleting
or force pushes.

Every action taken without a card leaves a line in **What it did**, under the agent's reply. At
Unleashed, the turn also ends with one line listing what was sent or pushed without asking.

## Passwords and keys

Agents never ask for a password in the chat. When one needs a key or token, it shows a masked card,
and what you type goes into your Mac's Keychain, not the chat. To connect a service, you get a
sign-in card: connect the app, use your own browser, or paste an API key. A website you sign in to
(Instagram, Facebook, TikTok, any site the agent has open in your Chrome, or any site it says it was
signed out of there) only ever offers your own Chrome, never a key. When an agent needs you to sign in there, the card says to sign in in its
tab in Chrome and then press Done; clicking its notification on your Mac brings that tab to the front.

If an agent prints a key the app knows, the app's own copy of the conversation (kept in the agent's
folder so it can always pick up again) has it written over with `*`. The engine's own record of the
conversation (Claude Code's in `~/.claude`, Codex's in `~/.codex`) belongs to the engine, and the
app doesn't change it.

If an agent prints a key the app knows, the app's own copy of the conversation (kept in the agent's
folder so it can always pick up again) has it written over with `*`. The engine's own record of the
conversation (Claude Code's in `~/.claude`, Codex's in `~/.codex`) belongs to the engine, and the
app doesn't change it.

## Pictures in your Chrome

Through Mogbot for Chrome an agent can attach a picture to a post or message, the way pasting it
would: a PNG, JPEG, GIF or WebP from its own folder or a project. It counts as an upload, so below
Unleashed it asks you first on a card. The picture goes on the clipboard for a moment, and the
text that was there comes back after.
