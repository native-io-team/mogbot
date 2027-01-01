//! Controls that change what a person may do somewhere: a role, a
//! permission, a membership. The gate asks for these below "Unleashed",
//! whatever kind of control makes the change (`browser_gate`).
use super::browser_gate::{name_in, words, NOT_ACTIONS};

const ACCESS: &[&str] = &[
    "role",
    "roles",
    "permission",
    "permissions",
    "access",
    "admin",
    "admins",
    "administrator",
    "owner",
    "superadmin",
    "collaborator",
    "collaborators",
    "membership",
    "privileges",
];

/// Names of roles that are ordinary words elsewhere: they count on a page
/// about people, or right after a control that names access.
const LEVELS: &[&str] = &[
    "editor",
    "viewer",
    "commenter",
    "member",
    "guest",
    "maintainer",
    "contributor",
    "moderator",
    "manager",
    "author",
];

const PAGES: &[&str] = &[
    "member",
    "members",
    "user",
    "users",
    "role",
    "roles",
    "permission",
    "permissions",
    "access",
    "collaborators",
    "people",
    "team",
    "teams",
    "sharing",
    "admins",
    "invites",
    "invitations",
    "seats",
];

/// First words of a button or link that makes the change.
const CHANGES: &[&str] = &[
    "change", "update", "make", "grant", "give", "revoke", "set", "assign", "transfer", "promote",
    "demote", "add",
];

const SAVES: &[&str] = &["save", "update", "apply", "add"];

fn any(ws: &[String], list: &[&str]) -> bool {
    ws.iter().any(|w| list.contains(&w.as_str()))
}

/// Whether acting on `label` changes a role, access or a membership.
/// `before`: the control used just before it. `opens`: a click, which only
/// opens a dropdown. Pure.
pub fn changes(label: &str, url: Option<&str>, before: Option<&str>, opens: bool) -> bool {
    let role = label
        .split([' ', '"'])
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    let named = label.contains('"');
    let ws = if named {
        words(&name_in(label))
    } else {
        Vec::new()
    };
    let first = ws.first().map(String::as_str).unwrap_or("");
    let page = url.and_then(|u| url::Url::parse(u).ok()).is_some_and(|u| {
        any(
            &words(&format!("{} {}", u.path(), u.fragment().unwrap_or(""))),
            PAGES,
        )
    });
    let strong = any(&ws, ACCESS);
    let level = ws.len() <= 4
        && any(&ws, LEVELS)
        && (page || before.is_some_and(|b| any(&words(&name_in(b)), ACCESS)));
    match role.as_str() {
        "combobox" | "listbox" | "slider" => !opens && (strong || level || (page && ws.is_empty())),
        "option" | "radio" | "checkbox" | "switch" | "menuitemradio" | "menuitemcheckbox" => {
            strong || level || (page && ws.is_empty())
        }
        "menuitem" | "treeitem" => {
            level || (strong && ws.len() <= 4 && first != "manage" && !NOT_ACTIONS.contains(&first))
        }
        "button" => {
            (CHANGES.contains(&first) && (strong || level)) || (page && SAVES.contains(&first))
        }
        "link" => ws.len() <= 4 && CHANGES.contains(&first) && (strong || level),
        _ => false,
    }
}
