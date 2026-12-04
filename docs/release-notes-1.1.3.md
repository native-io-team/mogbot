# Mogbot 1.1.3

A security update. Please install it.

## Fixed

- **Sending data asks first** - At Bold, an agent asks before it sends data to a site for the first time in a task ("Send data to api.example.com?"). Allow covers that site until the task finishes; several sites in one step are asked about together.
- **Commands can't slip past a card** - Commands that hide a program inside another one (shell tricks, git settings that run a program, PowerShell) now ask like the program they run. Tested against 384 attempts.
- **Unknown tools ask** - At Bold, a tool the app doesn't know asks instead of running.
- **Nothing secret in logs** - Transcripts and error reports are scrubbed of keys and tokens.
