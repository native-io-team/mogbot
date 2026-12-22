---
title: Asking each other
order: 10
---

Each agent keeps its own to-do list and uses its own helpers, the way Claude Code and Codex do on
their own. The app doesn't keep a separate task list
for it any more.

## When one agent asks another

An agent can ask a teammate for something ("Ben, what's the build status?"). The teammate works on it
as itself, with its own memory, logins and project, and the agent that asked **waits for the
answer** and tells you in the same reply.

If the teammate needs longer than about four minutes, the agent that asked tells you who is still on
it and stops. When the answer lands, that agent picks it up on its own and tells you what it means in
the conversation where you asked, even if you asked the same teammate something else in another chat.
You can watch the teammate work in its own chat meanwhile.

If the teammate needs your OK for something (a push, a send), you are asked once, in the chat where
you asked: a "Do these under your name?" card listing every step left, each with the agent that
prepared it. Allow, and each agent does its step and reports back.

A step in a browser is the exception: it depends on what the page shows right now, so its card waits
in the teammate's own chat, and a line where you asked points to it. The card says what is clicked and
where ("Click “Save” on example.com"), the control by its words and the page it is on (site and
path), with the reason if there is one.

Some asks are refused straight away, and the agent tells you why:

- **The teammate is paused.** Resume it from its chat, then ask again.
- **They'd be waiting on each other.** If Ben is already waiting on Ana, Ana can't wait on Ben.
- **The chain is too long.** At most three agents can wait on each other in one chain.

If you write to an agent while it is waiting on a teammate, it stops waiting and reads your message;
the teammate carries on and its answer still comes back.

## A teammate's job is done carefully when you asked carefully

A job one agent hands another runs at the **lower** of the two agents' independence levels. If a
Careful agent asks an Unleashed one to do something, that work asks you first, as it would have for
the Careful agent.

## Where to see it

In the sidebar, an agent working on a teammate's job says so under its name: "Working on Check the
build for Ana". **What's in flight** and the phone's agent sheet list the jobs each agent holds for
its teammates.

## To-dos from before this update

Agents that had lines on the old app-kept list show them once, as one bar above the message box in
their chat ("3 to-dos from before this update"). **Show them** lists the lines. **Keep in memory**
puts one line in the agent's memory naming them, so it knows; **Clear** puts the bar away. Either way nothing on
that list starts again on its own, and the old list is kept on your computer.

## Agents ask instead of guessing

Before work that needs something only you have (a figure, which client, a login, a choice), an agent
checks what it already knows, then asks you one specific question. It doesn't fill the gap with
something plausible, and it says so when it goes ahead on an assumption.
