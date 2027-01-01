# Your Chrome: our own browser layer (and computer use next)

**Status:** first version, built and checked end to end in a real Google
Chrome 156 on a scratch profile (below). Off by default. Not yet on the Web
Store; added unpacked until it is.

## Why

Agents reach the user's real, signed-in Chrome today only through Claude in
Chrome (`claude --chrome`, `mcp__claude-in-chrome__*`). That ties the
browser to a claude.ai account signed in to both Claude Code and the
extension, and Codex agents never get it. The owner's direction: a middle
layer every engine and every account reaches through our own MCP, then our
own browser and computer-use layers on it.

"Your Chrome" is that layer for the browser: the app's own Chrome extension,
connected to the running app, exposed on the existing agent bridge to every
turn, Claude Code and Codex alike.

## Shape

```text
 agent turn (Claude Code / Codex, any account)
   │ MCP over HTTP, bearer = the turn's secret (agents/reach.rs)
   ▼
 agent bridge  /mcp/user-chrome          (loopback; 404 unless switched on)
   │ user_chrome::tools: the gate (browser_gate), refs, page logic (PageCdp)
   ▼
 link: Unix socket in the app's folder (user_chrome::link), 0600 in 0700
       (Windows: a named pipe, this user's SID only, no remote clients)
   ▲ handshake: HMAC proofs both ways over a per-launch token
   │
 native host = the app's own binary, started by Chrome (user_chrome::host)
   ▲ Chrome native messaging (stdio, 4-byte length + JSON)
   │
 extension (chrome-extension/extension, MV3)
   │ chrome.tabs / tabGroups: the agent's own tabs in its own group
   │ chrome.debugger: 15 allow-listed CDP commands, the app's own expressions
   ▼
 the user's Chrome, signed in as them
```

### Rust (`src-tauri/src/user_chrome/`)

| Module | Owns |
|---|---|
| `protocol` | Typed, versioned messages (`PROTOCOL = 1`). Handshake; `FromExtension` (hello, res, event); `ToExtension` (welcome, req, bye, unavailable); `Op` (ping, tabs_list, tabs_open, tab_get, tab_close, tab_focus, release, cdp); `ErrorCode` with `#[serde(other)]` for codes from a newer extension. |
| `frame` | Chrome's native-messaging framing on both legs; Chrome's limits (1 MiB to Chrome, 64 MiB from it). |
| `auth` | The extension ids allowed (dev id fixed by the manifest key; Web Store id from `brand.json`), the token file, nonces and proofs. |
| `link` | The socket (stale one replaced, live one never stolen, peer uid checked), the handshake, one `Conn` per Chrome profile (a reconnecting profile replaces its old link), blocking `call` with timeouts, events to the tools. |
| `host` | The native host: refuses any other origin, tells the extension `app_not_running` when the app is away, then relays frames unchanged. `main.rs` runs it before anything else when argv[1] is `chrome-extension://…`, so there is no extra binary to ship or sign. |
| `install` | The host manifest (`<Chrome user data>/NativeMessagingHosts/<identifier>.chrome_link.json`; on Windows in the app's folder, named by `HKCU` keys; see "Linux and Windows"), staging the extension into the app's data folder for Load unpacked, the External Extensions file once listed. |
| `tools` | The `user_chrome` MCP server: the agents' browser's 13 tools with identical names and schemas (a test holds them equal), plus `hover`, `browsers`, `use_browser`. Per-agent tab ownership, refs, the gate, cards. |
| `settings` | `user-chrome.json`, **off** by default. |
| `win` | Windows only: the pipe's DACL and peer checks, and the registry reads and writes. |
| `managed` | Whether Chrome's policy (this computer's, or a work profile's) keeps the extension out; the profiles, which are managed, and opening a personal one. |

`agent_browser/page.rs` (new) is the page logic both browsers share:
`PageCdp` has one required method, `cdp(method, params)`; navigate, settle,
text, focused field, ref centre, password check, click, hover, keys, wheel,
viewport and screenshot are written once. The agents' browser's `Service`
delegates to it; the extension answers the same calls. `METHODS` and
`EXPRESSIONS` list everything it sends, and the extension refuses anything
else (tests hold `cdp.js` to both lists).

### Extension (`chrome-extension/extension/`, MV3, no build step)

| File | Owns |
|---|---|
| `protocol.js` | The JS half of the protocol; Rust tests check its version, ops and codes. |
| `link.js` | One native port; hello; states (`connecting`, `connected`, `app_not_running`, `no_host`, `update_needed`, `refused`, `stopped`); backoff 1/2/5/10/30 s while awake, then a one-minute alarm. An open native port keeps an MV3 service worker alive; the alarm restarts one Chrome stopped. Stale ports (replaced) are ignored. |
| `tabs.js` | Which tab is whose (`storage.session`, so a restarted worker still knows), the agents' window (unfocused, normal), a tab group per agent with its name, waiting for the first load before anything attaches, events (`tab_closed`, `tab_updated`). |
| `cdp.js` | `chrome.debugger` with the allow-list; `Runtime.evaluate` narrowed to the app's expressions and `returnByValue`; `Page.navigate` to http(s) only; protected pages refused; the user's Cancel on Chrome's debugging bar pauses all driving for five minutes. On attach the extension itself enables `Page`, `DOM`, `Accessibility`, `Runtime` and `Network`, and turns on focus emulation (`Emulation.setFocusEmulationEnabled`, 0.1.4): the agents' window opens unfocused, and a page without focus refuses the clipboard ("Document is not focused", a site's own Copy and Paste buttons) and closes menus that watch window focus; the user's typing is unaffected. The app can send none of those commands. |
| `logs.js` | A tab's console and requests for `tab_logs` (`read_console`, `read_network`), from `chrome.debugger.onEvent`: `Runtime.consoleAPICalled` and `Runtime.exceptionThrown` (as errors); `Network.requestWillBeSent` merged by request with `responseReceived` (status) and `loadingFailed` (the error), a redirect closing the hop before it. Recorded from when the extension first drives the tab (a tab only opened is attached on the first read, which says so), at most 200 of each per tab, text cut at 1,000 characters and addresses at 2,000, in the service worker's memory only: dropped when the tab closes or its agent is let go, and empty after Chrome restarts the worker. No bodies, headers or cookies. The app scrubs both before the agent sees them (`egress::scrub_text`, `scrub_address`): a request address keeps scheme, host, path and query names, with every query value and the fragment shown as `…` and the password dropped; console text has its addresses scrubbed the same way and known secrets, credential-shaped tokens, `Bearer …` and values under a credential's name shown as `[hidden]`. |
| `ops.js`, `service_worker.js` | Op dispatch; top-level listeners; the badge. |
| `popup.*` | One line of state, the profile's name (shown to agents by `browsers`), Try again. |

Permissions: `nativeMessaging debugger tabs tabGroups storage alarms background`.
No host permissions, no content scripts. `background` is what keeps the link up
with no windows open: on macOS Chrome keeps running after its last window
closes but unloads the profile, which stops the service worker and its native
port, and an unloaded profile fires no alarm and no `onStartup`, so nothing
came back until a window opened. With `background` the profile stays loaded
(Chrome's background mode: `background_mode.enabled`, on by default, with no
toggle in macOS settings; with it off, `background` alone does not keep the
profile loaded). Checked in Chrome for Testing 159 with a throwaway profile.
Adding it shows users no new permission warning.

## Trust

- **Only our extension starts the host**: the host manifest's
  `allowed_origins` names only our ids, and the host checks Chrome's origin
  argument again.
- **The app proves itself first**: HMAC-SHA256 over both nonces with a
  per-direction label, token from a 0600 file in a 0700 folder, rewritten
  each time the link starts, and only after the socket is bound: a copy
  that finds another copy's live socket leaves that copy's token alone. A
  process squatting on the socket can't pass;
  a host without the token learns nothing. The extension never holds the
  token.
- **Never on the network**: a Unix socket (a named pipe on Windows), not a port. No web page can reach
  it (no DNS rebinding, no `fetch` to localhost). Debug builds may move it
  with `MOGBOT_CHROME_LINK_DIR`; release builds ignore that variable, so
  nothing in Chrome's environment can point a real host elsewhere.
- **A development copy never takes the installed app's link.** `pnpm tauri
  dev` shares the installed app's data folder, so a debug build keeps its
  own link (`chrome-link-dev`, or `MOGBOT_CHROME_LINK_DIR`), its own host
  manifest name (`<identifier>.chrome_link_dev`; the installed app's
  `<identifier>.chrome_link` keeps naming `/Applications/…`), its own host
  copy (`chrome-host-dev`) and its own staged extension
  (`chrome-extension-dev`). The extension connects only to the release
  name, so a dev copy gets Chrome only through a scratch profile (the
  end-to-end check) or an extension whose `HOST_NAME` is changed for it.
- **A link that didn't start tries again** every 30 seconds while the
  switch is on (`user_chrome::RETRY_EVERY`), so the app takes the link back
  as soon as whatever held it goes. Settings → Chrome says why meanwhile
  ("another copy of <app> holds the Chrome link") and that it's retrying.
- **A link that's listening heals itself** (release builds, `user_chrome::heal`).
  Every 60 seconds while the switch is on it checks that the host manifest
  still names this app's binary, that the token file still holds the token
  its link checks, and that the socket file is still the one it bound (by
  device and inode). Whatever another copy changed is put back and logged:
  the manifest rewritten, the token written back (the same token, so hosts
  already proving it carry on), the socket bound again in place of a
  removed or replaced one (only the accept loop changes; each linked Chrome
  keeps its connection). Debug builds never run it.
- **Per turn**: the bridge's route takes the turn's bearer secret as every
  other agent route does (`agents/reach.rs`), and answers 404 while the
  switch is off.
- **Same-user code is out of scope**, as for the rest of the app (Keychain
  items, the bridge token): a process running as the user can read the token
  file. Said plainly rather than implied away.
- **Second wall in the extension**: an agent's request reaches only tabs that
  agent opened there, only allow-listed CDP methods, only the app's own
  expressions. A compromised app link still can't run arbitrary script or
  read the user's other tabs.

## Approvals: browser_gate, unchanged

`mcp__user_chrome__*` is judged exactly as a Claude in Chrome call is: each
tool maps to its Claude in Chrome equivalent (`agents_equivalent`, extended
with `hover`, `browsers`, `use_browser`) and `decide` rules it, so looking is
free at "Steady" and "Bold", a click whose accessible name is
a send word asks, Enter outside a search box asks, checkout/payment pages
ask, password fields are refused, "Careful" asks for every
interaction, and an unknown tool asks. The exact-text rule (`outward`), plan
grants (`plan_grant`), Unleashed's summary, the "Enter into a box nobody
named" redirect and the phone sign-in pause all apply (`is_own_browser`,
`own_page_key`). Turns answering outside text get no server and the gate
refuses anyway. A card is the agents'-browser card with Claude in Chrome's
words ("in your Chrome"). The extension adds what Chrome itself shows: the
"started debugging this browser" bar, whose Cancel stops agents.

**Who gets it** (`user_chrome::for_turn`): the switch on, a Chrome connected
right now, the agent's own browser grant (`reach.browser_off`) and its
settings' browser rule, and never outside text. Either engine. When a turn
gets it, the same turn runs `--no-chrome` (one way into one Chrome per turn),
and its prompt says to use `mcp__user_chrome__*` wherever it's told to use
Claude in Chrome, so every existing prompt and access-chain step carries over.
`browser::for_turn` is now "has the user's Chrome by any route";
`claude_in_chrome_for_turn` is the old meaning.

## Project tabs and Terminal sessions (`user_chrome/sessions.rs`, `launcher.rs`)

The same `user_chrome` server, for callers that aren't agents, so nothing
the user runs needs Claude in Chrome (which pairs only with the claude.ai
account signed in to Chrome):

- **A project tab** the app spawns (Claude Code or Codex, while the switch
  is on): its own 64-hex secret per pty id (`sessions::for_project_tab`),
  in a 0600 `--mcp-config` file (`agent-bridge/mcp-*.json`, swept at launch)
  for Claude Code, or `bearer_token_env_var` = `USER_CHROME_MCP_TOKEN` for
  Codex; never argv. Its tabs belong to `session-<hash of the pty id>`, in a
  tab group named for the project folder. Take-overs are agents' and get
  nothing here.
- **Terminal**: `<binary> mcp user-chrome`, a stdio launcher (`launcher.rs`),
  registered once at user scope:
  `claude mcp add --scope user user_chrome -- <binary> mcp user-chrome`
  (once per `CLAUDE_CONFIG_DIR`). It reads `user-chrome-mcp.json` (0600,
  the bridge's port and the Terminal secret, one per app run; a debug build
  writes `user-chrome-mcp-dev.json` instead) before every message, so it
  survives app restarts. With the app closed it answers `initialize` and
  `tools/list` itself and every call says the app isn't open; with the
  switch off, every call says to turn it on. Inside a project tab it uses
  that tab's secret (`USER_CHROME_MCP_TOKEN`), so a tab never shows as two
  callers. The file is removed when the app quits.
- **Approvals**: the caller is the user at a keyboard, never outside text.
  `browser_gate::gate_session` applies the agents' rules at the team's
  level held to "Bold" (`session_level`), so a send, post, payment, delete
  or share always asks. The card goes to the Chief of Staff's chat
  (`agents::mcp::decide_for_session`), titled "Terminal: …" or
  "<project>: …", with the phone and notification an agent's card gets.
- **Same boundary as the link's token**: another process running as the
  user can read the endpoint file, as it can read the link's token.

**One alarm** (`user_chrome/alarm.rs`): while the switch is on and no Chrome
has been linked for five minutes (or the link isn't running), one line in
the Chief's chat with "Check Your Chrome", and one notification; not again
until it has come back and gone down again.

## Which way agents use, and why (`agents/chrome_route.rs`)

Observed (the owner): "I keep having to log in and out with the Claude in
Chrome extension once we switch accounts." Claude in Chrome reaches the
browser as the claude.ai account its token belongs to, so a turn moved to
another Claude account finds no browser until the extension is signed in to
that account (`account_reach` works around it for added accounts by running
the server as this Mac's sign-in, which still depends on the extension's own
sign-in). Your Chrome belongs to no account and no engine. So one pure
function, `chrome_route::decide`, picks per turn:

1. **Your Chrome whenever it's connected**, on every engine and every
   account. The turn gets `mcp__user_chrome__*`, runs `--no-chrome`, and on
   Claude Code `mcp__claude-in-chrome` is added to `--disallowedTools` too.
   Its prompt says never to send the user to sign in to or out of the Claude
   extension.
2. **None**, with the reason (outside text, taken away from this agent, its
   settings, Your Chrome on but not connected, nothing set up). Claude in
   Chrome was the fallback here until 1.0.23; `decide` no longer returns it.

`connections::for_turn` takes the route from it and lays it in through one
pure function, `connections::lay_in_chrome`, so the turn and the words
can't disagree; `chrome_route_turn_tests.rs` runs the runner's own pieces in
its order (`wallet::choose` moving a turn from this Mac's account to an
added one, `crossover::as_on`, `lay_in_chrome`,
`account_reach::chrome_as_this_mac`, `Driver::args`) and holds that every
such turn, on Claude Code, Codex (app-server and exec) and OpenCode, gets
`mcp__user_chrome__*`, `--no-chrome` and Claude in Chrome's tools blocked,
never the per-account stand-in; a test holds `decide` equal to `user_chrome::allowed` and
`browser::allowed` over all 256 combinations of its inputs. The same
`browser_gate` decides every call on either path. Settings → Chrome shows
"Agents use now" with the team's route and why (`chrome_route::team`), and
each agent's "What it can reach" names its own ("Chrome, through Your
Chrome", and why), Codex agents included once Your Chrome is on.

## First setup, step by step (`user_chrome/setup.rs`, `install.rs`)

Settings → Chrome, once the switch is on, is a numbered list; each step
ticks Done from a real check, never from a click, and only the step to do
now has buttons:

1. **Chrome can reach this app**: the host manifest names a binary that's
   there (`install::host_state_for_app`). Button: Set it up again.
2. **Developer mode**: `extensions.ui.developer_mode` in a profile's
   `Secure Preferences` (or `Preferences`). Button: Open Chrome's extensions.
3. **Add the app's extension**: `extensions.settings.<our id>` in a profile,
   on unless `disable_reasons` is non-empty (a list on Chrome 157; a number,
   or `state: 0`, on older builds). Buttons: Show the folder in Finder (the
   folder selected, to drag onto the extensions page), Copy folder path (for
   ⇧⌘G in Load unpacked's picker; the folder is under ~/Library, which the
   picker hides), Open Chrome's extensions. Turned off in Chrome says so.
4. **Extension connected**: a profile on the link. Then the steps fold into
   one ticked row per profile, "Connected".

Checked on Chrome 157 with a scratch `--user-data-dir` (CDP
`Extensions.loadUnpacked`, `developerPrivate.updateProfileConfiguration`,
`management.setEnabled(false)`): both keys are in `Secure Preferences`, and
Chrome writes them about ten seconds after the change while it runs (not
there at 5 s, there by 12 s), so a tick can lag. A later step done counts for
an earlier one Chrome hasn't written yet. Not checked: dragging the folder
onto the page (Chromium loads a dropped folder as unpacked in Developer
mode; taken from its source, not tried).

What would have broken a first run, and what does now:

- **A development build's host never answers.** Chrome starting a binary
  under `~/Desktop` (or Documents, Downloads, iCloud Drive) waits on macOS's
  folder prompt with nobody to see it, so the extension sat on "connecting".
  The owner runs `pnpm tauri dev` from `~/Desktop/Projects`. The manifest
  now names a copy in the app's data folder (`chrome-host/`, an APFS clone,
  refreshed when the binary's size or time changes). A signed `.app`'s own
  binary is never copied out of its bundle (its seal and quarantine stay
  with the bundle); one run from ~/Downloads would still hit the prompt, so
  the app belongs in /Applications.
- **A changed extension never reached Chrome.** Staging compared versions
  only; it compares the files now (`extension_fingerprint`).
- **An app restart left the link 30 s or more behind.** `bye quit` and
  "app not running" jumped to the slow end of the backoff. They climb the
  ladder from the start now (1, 2, 5, 10 s, all inside an MV3 worker's ~30 s
  without a port), then the one-minute alarm.

## Work-managed Chrome profiles (`user_chrome/managed.rs`)

Observed (the owner): his work Chrome profile is managed by Google Admin,
which turned off Developer mode, so Load unpacked wasn't there and the
extension couldn't be added. Chrome takes policy from two places, and the app
reads both, writing nothing:

| Where | What the app reads | What it can tell |
|---|---|---|
| This Mac (MDM): `/Library/Managed Preferences/com.google.Chrome.plist` and `/Library/Managed Preferences/<user>/…` | The plist through `plutil`; `managed::blocks` reads `ExtensionDeveloperModeSettings` (1), `DeveloperToolsAvailability` (2), `ExtensionInstallBlocklist`/`Allowlist`, `ExtensionSettings` (`installation_mode`), `ExtensionAllowedTypes`, `NativeMessagingUserLevelHosts` (false), `NativeMessagingBlocklist`/`Allowlist` | Exactly which of Developer mode, installing, or the native host is blocked, for every profile |
| A profile (a Workspace account, policy set in Google Admin) | `Local State` → `profile.info_cache` (name, `hosted_domain`, `user_accepted_account_management`), `profile.last_used`, and whether `<profile>/Policy/User Policy` exists | That the profile is managed. Not which policies: that file is a signed protobuf the app doesn't parse |

Settings → Chrome, while nothing is connected:

- **This Mac's policy blocks it**: one line saying what's off in every
  profile and to ask whoever manages the Mac; no profile buttons (a new
  profile gets the same policy).
- **The profile Chrome opened last is managed**: "This Chrome profile
  ("Work", example.com) is managed by your work, so it can't add the app's
  extension. Use a personal Chrome profile for your agents' browsing.", the
  steps, and **Open "<personal profile>"** (one that isn't managed, if there
  is one) and **Open a new Chrome profile** (`agents_user_chrome_open_profile`:
  `open -na "Google Chrome" --args --profile-directory=Agents`; Chrome makes
  the profile when the folder doesn't exist, and a managed "Agents" is never
  reused). The host manifest is per user data folder, so it already serves
  every profile; only Load unpacked is left to do there.
- **Nothing detected**: a quiet "Developer mode greyed out in Chrome?" opens
  the same advice, since a Workspace profile's policy can't be read and the
  app can't see the switch itself.

Checked on a scratch `--user-data-dir` (Chrome 156): `open -na "Google
Chrome" --args --profile-directory=Agents` makes the `Agents` folder, and
`Local State` then lists it in `profile.info_cache` (`name`, `user_name`,
`gaia_id`, no `hosted_domain` while signed out) with `profile.last_used` set
to it. Not checked: the keys on a real Workspace-managed profile
(`hosted_domain`, `user_accepted_account_management`, `Policy/User Policy`
are from Chromium's source, and the owner's profiles were never read).

The "can't" in the profile sentence is inferred from management, not read
from the policy: a managed profile whose admin left Developer mode on would
still work. Profile folder names are checked (`managed::valid_dir`) before
they reach `--profile-directory`, and a managed one is refused.

## Ways to install it without the Web Store

Checked against Chrome's documented behaviour; none of these was tried on a
managed profile here.

| Route | Needs | Works for the owner's work profile? |
|---|---|---|
| Load unpacked (now) | Developer mode on in that profile | No: policy turns Developer mode off. Yes in a personal profile |
| `--load-extension` | Nothing, before Chrome 137 | No: branded Chrome 137+ ignores it |
| Drag a `.crx` onto chrome://extensions | Developer mode; off-store `.crx` are disabled on macOS anyway | No |
| `External Extensions/<id>.json` | A **Web Store** id (`external_update_url` to the store); macOS ignores a local `external_crx` | Only once listed, and only if policy allows installing it |
| `ExtensionInstallForcelist` (policy) | An admin: Google Admin for the Workspace profile, or MDM for the Mac. Off-store (self-hosted `update_url`) only on managed machines | Yes, if his Workspace admin adds it. The host manifest still has to be at the user level (or `/Library/Google/Chrome/NativeMessagingHosts` with `NativeMessagingUserLevelHosts` off) |
| Chrome Web Store | A listing (below) | Probably: a profile that blocks Developer mode can still allow store installs (if Claude in Chrome was added to it from the store, it does), unless policy blocks installs (`ExtensionInstallBlocklist` `*` without an allowlist entry) |
| A separate browser (Chrome Beta/Canary/Chromium/Chrome for Testing) | Its own profile, signed in to the sites again | Other Chrome channels may share the managed policy (not checked); Chromium and Chrome for Testing read their own policy domain and accept `--load-extension`. Not built: it is a second browser to sign in to, which is what the agents' own browser already is |

**Today's answer**: a personal Chrome profile (Settings → Chrome → Open a new
Chrome profile), signed in there to the sites agents need.

## Chrome Web Store: what listing it would take (owner's decision)

Not done, and not to be done without the owner: publishing puts the app's
name in a public store.

- **Account**: a Chrome Web Store developer account ($5 once), ideally a
  group publisher under the company, with 2-step verification; a verified
  publisher domain is optional.
- **Package**: `pnpm package:extension` (removes the dev `key`). The store
  assigns a new id, which goes in `brand.json` → `chromeExtension.webStoreId`;
  the host then allows both ids, and Settings offers "Add to Chrome…"
  (External Extensions + the listing page).
- **Listing**: `chrome-extension/store/listing.md` and `privacy.md` have the
  text, single purpose, permission justifications and data-use answers. Still
  missing: a 1280×800 screenshot, a 440×280 promo tile, a hosted privacy
  policy URL (required because of `debugger` and page content).
- **Visibility**: **Unlisted** is enough: installable by link, not searchable.
  It goes through the same review as public. **Private** (only a Google
  group or one Workspace domain) would limit it to his own domain's users.
- **Review**: `debugger` and `nativeMessaging` get manual review; expect
  days to a few weeks, and possibly questions about the single purpose. Each
  update is reviewed again, so the extension's protocol must stay compatible
  with older app builds for the review window.
- **Then**: in his work profile, "Add to Chrome" from the listing (if Google
  Admin allows store installs), or his admin force-installs it by id. Either
  way, no Developer mode.

## Why not CDP on the user's Chrome

Chrome 136+ refuses `--remote-debugging-port`/`-pipe` on the default user
data directory (to stop cookie theft by infostealers): a debugging port only
works with a non-default `--user-data-dir`, which is a different, signed-out
profile. A debugging port is also reachable by any local process. And Chrome
137+ (branded) ignores `--load-extension`. An extension the user installs,
using `chrome.debugger` on tabs it opened, is the supported way to drive the
signed-in profile, which is what Claude in Chrome does too.

## Distribution

1. **Now (dev, and until the listing exists)**: Settings → Agents → Your
   Chrome → on. The app writes the host manifest into the user's Chrome,
   stages the extension in its data folder, and the row offers "Open
   Chrome's extensions" and "Show the folder": Developer mode → Load
   unpacked → that folder. The id is fixed by the manifest's `key`
   (`acpipahophpoekcmokoejnkooedofagk`), so the host manifest matches it.
2. **Web Store**: `pnpm package:extension` builds the zip without `key`;
   `chrome-extension/store/` has the listing text, the single purpose, the
   permission justifications and the data-use answers. Once listed, put its
   id in `brand.json` → `chromeExtension.webStoreId`: the host then allows
   both ids, and the row's button writes `External Extensions/<id>.json`
   (Chrome offers "Enable" on its next start; macOS Chrome honours this only
   for Web Store ids) and opens the listing.
3. **Managed Macs**: `ExtensionInstallForcelist` with the Web Store id, and
   the host manifest under `/Library/Google/Chrome/NativeMessagingHosts`.
   Not built; noted for teams.

## Matching Claude in Chrome

| Claude in Chrome | Here |
|---|---|
| tabs_context / tabs_create / navigate | `tabs`, `open`, `navigate` (back/forward) |
| read_page / find / get_page_text | `read_page`, `find`, `get_text` (same refs as the agents' browser) |
| computer: click, type, key, scroll, screenshot, hover, wait | `click`, `type`, `press`, `scroll`, `screenshot`, `hover`, `wait_for` |
| form_input | `type` by ref; `select` for a native dropdown (by option text or value: the element's own setter, then `input` and `change`, so React hears it). A click on a dropdown's ref isn't sent (Chrome's own menu would open outside the page, and nothing reaches it): a click on one of its options chooses it, a click on the dropdown answers its options. Extension 0.1.4 |
| computer: key after typing (a tag, a list item) | `type` with `enter: true` (needs a ref): Enter is pressed only where the page says it can't send (`ENTER_SAFE_JS`: a one-line input, not an editor or textarea, not in a form Enter would submit) and the gate judges it as typing only in a named box whose label names no send and no message (`browser_gate::adds_value`); elsewhere it's Enter, judged as before. Extension 0.1.4 |
| file_upload | `upload` (any file, 30 MB, from the agent's home or a project, never a secret file: `agents::files::shareable`, the `share_result` rules). Sent as bytes in 512 KB pieces and set on the file input nearest the ref (`UPLOAD_FILE_FN`: the node, its label's control, then each ancestor up 12, hidden inputs included; else the page's only one that takes the type), else dropped on the ref. Not `DOM.setFileInputFiles`: through `chrome.debugger` that needs the user to switch on "Allow access to file URLs" for the extension. Judged as an upload (`file_upload`), as `attach_image` is. Extension 0.1.4 |
| list/select/switch_browser | `browsers`, `use_browser` (one connection per profile, named in the popup) |
| tab groups | yes, one per agent, in an agents' window |
| upload_image | `attach_image` (pictures; as a file on the page's input, else pasted) |
| javascript_tool, gif_creator, shortcuts | deliberately not offered (arbitrary script is the widest way out; the gate would ask for every one anyway) |
| read_console_messages / read_network_requests | `read_console` (`level`), `read_network` (`failed_only`): reads, free at every level; recorded by the extension (`logs.js`) since it first drove the tab. Extension 0.1.3 or later; an older one is named with the version to update to |

## Computer use, next, on the same bridge

Same pattern, different reach: a `computer` MCP server on the bridge,
answered by the app itself (no extension), for any engine.

- **See**: ScreenCaptureKit (`SCScreenshotManager`) per display or per
  window, behind Screen Recording permission (the agents' browser already
  walks the user through it, `agent_browser/macos.rs`).
- **Act**: `CGEvent` mouse and keyboard, behind Accessibility permission;
  the accessibility tree (`AXUIElement`) for refs, so the gate can name the
  control as it does in the browser.
- **Approvals**: every action through a card, below Unleashed; app-level
  allow-lists (`computer_apps`), the same send-word rules on AX names, and a
  hard floor (Terminal, System Settings, password fields, Keychain Access).
  The app shows a persistent "an agent is using your Mac" bar with Stop.
- Not started.

## Linux and Windows

The same link, host and handshake; only where things live changes.

| | Linux | Windows |
|---|---|---|
| Link | Unix socket, as on macOS (`peer_cred` uid check) | Named pipe `\\.\pipe\<slug>-chrome-link-<hash of the link folder>`: protected DACL with only this user's SID, `reject_remote_clients`, `first_pipe_instance` (a second copy or a squatter makes start fail, never shares). The app checks each client's process runs as this user; the host opens with `SECURITY_IDENTIFICATION` (the app can't impersonate it) and checks the server runs as this user. The token proofs run on top, both ways |
| Token | 0600 in a 0700 folder | In `%LOCALAPPDATA%`, whose inherited ACL admits only the user, SYSTEM and Administrators |
| Chrome's user data | `~/.config/google-chrome` | `%LOCALAPPDATA%\Google\Chrome\User Data` |
| Host manifest | `NativeMessagingHosts/` under Chrome's, and Chromium's (`~/.config/chromium`) and Brave's (`~/.config/BraveSoftware/Brave-Browser`) when installed | In the app's folder (`chrome-host/NativeMessagingHosts/`), named by the default value of `HKCU\Software\{Google\Chrome, Microsoft\Edge, Chromium}\NativeMessagingHosts\<name>`. Only HKCU is written |
| Policy read | JSON in `/etc/opt/chrome/policies/{managed,recommended}` | `HKLM` and `HKCU` `Software\Policies\Google\Chrome` (read only) |
| Web Store offer | None per user (system folders only): the store page alone | `HKCU\Software\Google\Chrome\Extensions\<id>` `update_url` |
| Opening Chrome's pages and profiles | Chrome's binary with `chrome://extensions/` or `--profile-directory=` | Same |

No binary copy is made off macOS (folder-access prompts are macOS's), and
the binary is named by its plain path (no `\\?\` prefix, which Chrome's
`cmd.exe` launch can't take).

**Verified**: compiles for Windows (`cargo xwin check`/`clippy`, with a stub
resource compiler), unit tests on macOS. **Not verified**: anything run on
Linux or Windows; Chrome actually starting the host there; the pipe's DACL
and peer checks against a real second user; whether Chrome opens
`chrome://extensions/` from a launch argument on those systems.

## Verified vs assumed

**Verified on this Mac (Chrome 156.0.8078.80, macOS 26)** by
`src-tauri/examples/user_chrome_e2e.rs`, headful, on a scratch
`--user-data-dir`, scratch `HOME` and scratch link folder, the extension
loaded with `Extensions.loadUnpacked` over a debugging pipe (the only way
branded Chrome 137+ loads one from the command line):

- Chrome looks for native hosts in `<user-data-dir>/NativeMessagingHosts`
  (so the check never touches the real Chrome's folder).
- The extension loads with the fixed dev id; it starts the host, the host
  passes the handshake, the extension is connected 0.4 s after load.
- Through the same MCP dispatch the bridge uses, as a **Codex** agent:
  `tabs`, `open` a local page (tab group, agents' window), `get_text`,
  `read_page` refs, `find`, `type` by ref, `click` a plain button (trusted
  input changed the page), `click` "Send" asks (refused with no one to ask),
  typing into a password field refused, `screenshot`, `scroll`, a `file://`
  open asks, no script tool, another agent can't read the tab, `close_tab`.
- The app quitting (`bye quit`) and coming back with a new token: the
  extension reconnects on its own (27 s: the slow end of the backoff).
  The app closing a link also ends its socket, so the host exits and
  Chrome's port closes (a first version left the port open; the check
  caught it).
- Chrome closing: the link drops the connection.

**Unit tests**: framing, proofs, handshake refusals (wrong token, wrong
origin, old/new protocol, malformed nonce), replacement, timeouts, stale vs
live socket, relay both ways, tool shapes and gate decisions, the drift
checks between Rust and the extension (`cargo test --lib user_chrome`);
the extension's modules against a stand-in `chrome` (`pnpm test:extension`).

**Not verified**:

- Inside the built `.app` (host mode of the real binary started by Chrome
  from `/Applications`; the resource copy of the extension folder). The
  e2e used the `user_chrome_host` example, which runs the same function.
- On the owner's real Chrome profile (deliberately never touched), with
  real signed-in sites, multiple real profiles, or the Web Store build.
- A real Claude Code or Codex turn using the tools end to end (the dispatch
  is the bridge's; the turn wiring is unit-tested, not run).
- A card shown and allowed in the app (the e2e has no app to ask).
- The wheel `scroll` with a ref in a window Chrome considers hidden: it can
  wait for a paint that never comes; page scrolling avoids the wheel for
  that reason.
- MV3 worker eviction over long idle periods with the port open.

**Dev environment notes**: a native host binary under `~/Desktop` (or
Documents) waits silently on macOS's folder-access prompt with Chrome as the
responsible app; the e2e copies the host to scratch. A scratch `HOME` needs
`--use-mock-keychain` or Chrome stalls every request waiting for its Safe
Storage key.

## Effort to production

About 1-2 weeks: a bundle build and a run of the real `.app` as host;
the Web Store listing and review (permissions `debugger` + `nativeMessaging`
get scrutiny: days to weeks); first-run onboarding row and "What it can
reach" wording per agent; console/network reads if wanted; a live card test
in the app with both engines; docs/agents.md "Your browser" folded in once
it's the default over Claude in Chrome. Computer use is a separate 2-3 week
piece on the same bridge.

## Forms: what failed in a CMS, and why (17 Dec 2026)

An agent filling a Sanity Studio form in the owner's Chrome set text fields
and nothing else. Each cause, and what 0.1.4 does:

- **Dropdowns.** A native `<select>` reads as `combobox` with `option`
  children; its options have no box while it's closed, and a click on it
  opens Chrome's own menu, outside the page, where no CDP click lands.
  `select` sets it through the element's setter with bubbling events; a click
  on an option's ref is a `select`, and a click on the dropdown is answered
  with its options instead of being sent.
- **Tags.** `press Enter` after `type {ref}` was judged as Enter in a box
  clicked by position (refused once, then a card): the gate's memory of the
  last box was never written by the app's own browsers. It is now, for both.
  Enter into a tag box still asks (it could submit a form); `type` with
  `enter` is the free way, checked on the page first.
- **Uploads.** There was no tool for a file that isn't a picture, and
  `attach_image` put a picture on the first image input of the whole page,
  not the field the ref was in. `upload` takes any file and finds the input
  nearest the ref.
- **Menus.** A menu in a portal opens and its items click by ref in a real
  Chrome (`chrome-extension/tests/page-functions.test.mjs`); Chrome sends the
  held button on a press without being told. What differs in the user's
  Chrome is focus: the agents' window never has it, which breaks the
  clipboard (Copy and Paste field) and menus that close on window blur.
  Focus emulation addresses that; **not verified against a real Studio**.
  Pasting from the clipboard can still raise Chrome's own permission prompt,
  which the user answers.

`chrome-extension/tests/page-functions.test.mjs` runs the page functions,
through the extension's own `vet`, in a headless Chrome against
`tests/fixtures/forms.html` (a native and a React-style controlled select, a
tag input, two image fields behind drop zones and a PDF drop zone, a comment
form, a portal menu). It skips where there's no Chrome.
