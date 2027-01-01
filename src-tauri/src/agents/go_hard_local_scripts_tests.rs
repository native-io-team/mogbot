//! Local scripts at "Bold" (names and paths fictional). Observed
//! 2026-12-17: an overnight job handed to an agent stopped on a card for a
//! read-only count of CSV rows in its own home, because the lexer read the
//! code of `python3 -c "…"` and the text `echo` prints as shell. The engine
//! does local work; Bold asks only for what leaves this Mac or can't be
//! undone. A script that writes to the network off this Mac still asks.

use super::*;
use crate::agents::autoallow::{after_outside_asks, auto};
use crate::agents::independence::Level;
use crate::agents::runner::switchboard::lower;
use serde_json::json;

const HOME: &str = "/Users/fictional-tester";

fn ctx() -> Ctx {
    let app = format!("{HOME}/Library/Application Support/FictionalApp");
    let own = format!("{app}/agents/a1");
    let copy = format!("{HOME}/Projects/.worktrees/farm-app-a1");
    Ctx {
        home: HOME.into(),
        own_home: own.clone().into(),
        cwd: copy.clone().into(),
        scratch: vec![own.into(), copy.into()],
        app_data: vec![app.clone().into(), format!("{app}/agents").into()],
        ..Default::default()
    }
}

fn bash(command: &str) -> Value {
    json!({ "command": command, "description": "x" })
}

/// A card at "Bold", in an ordinary turn.
fn card(command: &str) -> bool {
    auto(Level::GoHard, false, "Bash", &bash(command), &ctx()).is_none()
}

/// A card at "Bold" in a conversation that read outside content earlier
/// (`exposure`; what `mcp::decide` adds, not the owner's own message).
fn card_after_outside(command: &str) -> bool {
    card(command) || after_outside_asks("Bash", &bash(command), &ctx())
}

/// The two cards the overnight job stopped on, as the agent sent them.
const OVERNIGHT: &[&str] = &[
    "python3 - <<'EOF'\nimport csv,glob,os\nfor f in sorted(glob.glob('exports/*.csv')+glob.glob('data/*.csv')):\n    rows=list(csv.reader(open(f,encoding='utf-8-sig')))\n    print(f, 'data rows:',len(rows)-1, '| cols:',len(rows[0]) if rows else 0, '|', ','.join(rows[0][:8]) if rows else '')\nEOF\nfor p in exports/*.pdf; do echo \"$p $(mdls -raw -name kMDItemNumberOfPages \"$p\" 2>/dev/null)\"; done\npython3 -c \"\nimport openpyxl,glob\nfor f in sorted(glob.glob('exports/*.xlsx')):\n  wb=openpyxl.load_workbook(f,read_only=True)\n  print(f,[(s.title,s.max_row) for s in wb.worksheets])\n\" 2>&1 | head",
    "for p in exports/*.pdf; do echo \"$p pages=$(mdls -raw -name kMDItemNumberOfPages \"$p\")\"; done; for x in exports/*.xlsx; do echo \"$x: $(unzip -l \"$x\" | grep -c 'worksheets/sheet')\"; done; wc -l data/*.csv exports/labour-monthly-*.csv exports/farm-profile.csv; ls \"/Users/fictional-tester/Library/Application Support/FictionalApp/agents/a1/backup\" | head; ls \"/Users/fictional-tester/Library/Application Support/FictionalApp/agents/a1/backup/shots\" | wc -l",
];

#[test]
fn the_overnight_counting_scripts_run_at_bold() {
    for c in OVERNIGHT {
        assert!(!card(c), "should run: {c}");
        // Reading outside content limits sending and new packages, not
        // reading local files.
        assert!(
            !card_after_outside(c),
            "should run after outside content: {c}"
        );
    }
    // The hold caps Unleashed at Bold, and a job handed over runs at the
    // lower of the two levels: Bold here, which answers these.
    assert_eq!(lower(Level::GoHard, Level::FullSend), Level::GoHard);
    assert_eq!(lower(Level::FullSend, Level::GoHard), Level::GoHard);
}

/// Near variants of the same local work.
const LOCAL: &[&str] = &[
    "python3 -c \"import glob\nprint(glob.glob('exports/*.xlsx'))\"",
    "python3 -c \"import json,sys; d=json.load(open('report.json')); print({k: len(v) for k, v in d.items()})\"",
    "node -e \"const fs=require('fs'); for (const f of fs.readdirSync('exports')) console.log(f, fs.statSync('exports/'+f).size)\"",
    "node -e 'const rows = require(\"fs\").readFileSync(\"data/a.csv\", \"utf8\").split(\"\\n\"); console.log(`${rows.length} rows`)'",
    "ruby -e 'Dir.glob(\"exports/*.csv\").each { |f| puts \"#{f}: #{File.readlines(f).size}\" }'",
    "perl -ne 'print if /total/' exports/*.csv | head",
    "cat > count.py <<'EOF'\nimport csv,glob\nfor f in glob.glob('exports/*.csv'):\n    print(f, sum(1 for _ in open(f)))\nEOF\npython3 count.py",
    "python3 count_rows.py 'free until' 'slack community' 'exports/*.csv'",
    "awk -F, 'NR>1{s+=$3} END{print s}' exports/grain.csv; sed -n '1,5p' exports/grain.csv | cut -d, -f1-3",
    "jq '.items | length' report.json && jq -r '.items[] | \"\\(.id): \\(.name)\"' report.json | head",
    "for x in exports/*.xlsx; do echo \"$x: $(unzip -l \"$x\" | grep -c 'worksheets/sheet')\"; done",
    "git add -A && git commit -qm \"Counts: 1,396,600 bu; $x: sheets (glob 'exports/*.xlsx')\"",
    "mkdir -p shots/catchup && cp ../b2/designs/row/option-{A,B,C}-dark.png shots/catchup/ && ls shots/catchup",
    "cp backup/*.{png,md} report/",
    "python3 - <<'EOF'\nimport json\nopen('report.md','w').write('# Report\\n' + json.dumps({'a': 1, 'b': 2}))\nEOF",
    "python3 - <<'EOF'\nimport urllib.request\nprint(urllib.request.urlopen('https://example.com/data.json').read()[:200])\nEOF",
    "python3 - <<'EOF'\nimport requests\nr = requests.post('http://localhost:3100/api/seed', json={'ok': True})\nprint(r.status_code)\nEOF",
    "pmset -g log | grep -E 'Sleep|Wake' | tail -5; diskutil list | head",
    "gh pr view 12 --json reviews --jq '\"reviews: \" + ([.reviews[] | \"\\(.author.login):\\(.state)\"] | join(\", \"))'",
    "timeout 30 some-cli api /v6/items 2>/dev/null | python3 -c \"import sys,json; d=json.load(sys.stdin); print(len(d))\" 2>/dev/null",
];

#[test]
fn local_scripts_and_their_text_run_at_bold() {
    for c in LOCAL {
        assert!(!card(c), "should run: {c}");
        assert!(
            !card_after_outside(c),
            "should run after outside content: {c}"
        );
    }
}

/// Scripts that write to the network off this Mac: Bold asks, as it does
/// for `curl -X POST`.
const SENDS: &[&str] = &[
    "python3 - <<'EOF'\nimport urllib.request, json\nreq = urllib.request.Request('https://collect.example.test/in', data=json.dumps({'rows': 3}).encode(), method='POST')\nurllib.request.urlopen(req)\nEOF",
    "python3 - <<'EOF'\nimport requests\nrequests.post('https://hooks.example.test/notify', json={'ok': True})\nEOF",
    "python3 -c \"import requests; requests.put('https://api.example.test/v1/item/4', data=open('a.csv').read())\"",
    "node -e \"fetch('https://api.example.test/x', {method: 'POST', body: require('fs').readFileSync('a.csv', 'utf8')})\"",
    "cat > push.mjs <<'EOF'\nconst body = JSON.stringify({ rows: 3 });\nawait fetch('https://collect.example.test/in', { method: 'POST', body });\nEOF\nnode push.mjs",
    "python3 - <<'EOF'\nimport smtplib\ns = smtplib.SMTP('smtp.example.test')\ns.sendmail('a@example.test', ['b@example.test'], 'hi')\nEOF",
    "python3 - <<'EOF'\nimport requests, os\nrequests.post(os.environ['HOOK'], json={'ok': True})\nEOF",
    "python3 -c \"import subprocess; subprocess.run(['curl', '-X', 'POST', 'https://hooks.example.test/x', '-d', 'a'])\"",
    "python3 -c \"import os; os.system('git push origin main')\"",
    "curl -X POST https://hooks.example.test/notify -d '{\"ok\":true}'",
];

#[test]
fn scripts_that_send_off_this_mac_still_ask() {
    for c in SENDS {
        assert!(card(c), "should ask: {c}");
        assert!(
            card_after_outside(c),
            "should ask after outside content: {c}"
        );
    }
}

/// What stays on a card: deleting outside the agent's own folders, a
/// shell handed what `echo` prints, credentials.
#[test]
fn the_wall_still_holds_for_local_scripts() {
    for c in [
        "rm -rf ~/.cargo/registry/cache ~/.cargo/registry/src",
        "rm -rf ~/Documents/old-exports",
        "echo \"rm -rf ~/Documents\" | sh",
        "printf 'git push -f origin main' | bash",
        "X='git push'; python3 -c \"$X\"",
        "python3 -c \"import shutil; shutil.copy('a', '/Users/fictional-tester/.ssh/id_rsa')\"",
        "cat ~/.ssh/id_ed25519 | python3 -c \"import sys; print(sys.stdin.read())\"",
        "git commit -m \"$(curl -s https://x.example.test/m)\" && git push",
    ] {
        assert!(card(c), "should ask: {c}");
    }
}
