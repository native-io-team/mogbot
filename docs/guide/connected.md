---
title: What's connected
order: 10
---

Settings → **Connected** is the one place that shows what your agents can reach, and where to set
up what they can't. Each row is read from your Mac as you look at it:

- **Mogbot for Chrome** — the only way agents use the sites you're signed in to.
- **Your AI** — the engines that are installed and signed in.
- **Apps** — the logins agents have been given.
- **Your phone** — paired phones.
- **Other assistants** — assistants connected over Remote Access.

A row says **Connected** or **Not set up**, and its button goes to the page that fixes it. If a
check can't run, the row says so instead of guessing.

## Mogbot for Chrome

Agents reach your Chrome only through Mogbot for Chrome, the app's own extension. There is no
other browser to fall back on: not a built-in one, not Claude in Chrome, not a Claude connector.
It works the same on any Claude account, so switching accounts never needs a browser sign-in.

When it isn't installed or isn't connected and an agent reaches for Chrome, a card in the chat says so, with one button:
**Install Mogbot for Chrome** (or **Finish setting it up** once it's on). It opens Settings →
Chrome, where each step ticks Done by itself. **Not now** puts the card away until you next open
the app. It shows only after an agent's turn tried to use your Chrome, never after a plain reply or draft.

It stays connected when you close Chrome's last window, as long as Chrome itself is still
running; quitting Chrome (⌘Q) ends the link until you open it again.

An agent that needs Chrome while it isn't connected tells you so in one line and carries on with
whatever else it can do. If Mogbot for Chrome stays disconnected for five minutes while it's on,
the Chief of Staff says so once (and you get one notification), with a button to Settings →
Chrome. Not once per agent.

An agent can also read what one of its own tabs wrote to its console (errors, warnings, logs) and
which requests it made, with their status. That is reading, so it never asks. It covers only the
time since the agent first read or used that tab, and needs Mogbot for Chrome 0.1.3 or later; with
an older one the agent says which version to update to.

Agents can fill in forms there too: choose from dropdowns, add tags, and upload a file from their
own folder or a project (never one holding secrets). An upload asks you first, as below Bold any
upload does; choosing and typing don't. These need Mogbot for Chrome 0.1.4 or later; with an older
one the agent says which version to update to.

### In project tabs and your own Terminal

Project tabs you open here (Claude Code or Codex) get the same Chrome tools while Mogbot for Chrome
is on. Each tab's pages open in a tab group named after the project.

Those tabs are told to browse in your Chrome first. If a project sets up its own Playwright (in its
`.mcp.json`, say), the tab is told to use it only when your Chrome isn't answering or for automated
tests, and then headless, so it doesn't open a blank Google Chrome window that looks like your
profile went missing.

A `claude` you run in your own Terminal can have them too, on any Claude account. Register it once:

```
claude mcp add --scope user user_chrome -- /Applications/Mogbot.app/Contents/MacOS/mogbot mcp user-chrome
```

If you keep a separate Claude setup per account (a different `CLAUDE_CONFIG_DIR`), run it once in
each. Its pages open in a tab group called Terminal. It works while Mogbot is open; when it's
closed, the tools say so.

From a project tab or your Terminal, anything that sends, posts, pays, deletes or shares asks you
first on a card in the Chief of Staff's chat (and on your phone). These follow your team's
Independence, but never past Bold: even on Unleashed, a send from a tab or the Terminal asks.

### The browser your agents used to share

Agents work in your own Chrome. Earlier versions gave them one Chrome of their own, shared by all of
them, and its sign-ins are still on your computer. **Settings → Chrome → Shared agents' browser**
lists the sites it may be signed in to. **Delete it and its sign-ins…** shows the list once more and
deletes it for good, with everything in it (there may be sites it couldn't list); your own Chrome
isn't touched. If a delete stops partway, the section says so and **Finish deleting it…** ends it; if agents have had a new shared browser since, deleting that one
takes what was left too. Deleting an agent doesn't sign that browser out,
and says so. The section isn't there once the browser is gone, or if you never had one.

### When a site asks you to sign in

If an agent working in your Chrome reaches a site's sign-in page, it stops and shows one small
card: **Sign in to example.com in your Chrome**, with what it needs it for. **Open it** brings that
tab to the front in Chrome on your Mac; you sign in there yourself (two-step codes included). The
card closes by itself once the page shows you're in, and the agent carries on; **I'm signed in**
says so by hand. On your phone the card has two buttons: **Go to your Mac and sign in**, which keeps
it waiting for you there, and **Tell me how to get in**, which asks the agent for the steps. It never asks for a password, or for an API key for a site you can sign in to.
Before asking at all, an agent checks what it already has, including a key already saved in its
project's `.env.local` or `.env`. When the key is in a teammate's project instead, the step goes to
that teammate rather than to you.
