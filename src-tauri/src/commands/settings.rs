//! # Settings Commands
//!
//! Persisted UI preferences (calendar visibility, projects root, etc.).

use crate::commands::setup::{read_app_state, write_app_state};
use crate::errors::CommandError;
use crate::utils::{invalidate_projects_root_cache, projects_root};
use std::path::Path;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::DialogExt;

const DEFAULT_APP_ICON: &str = "brand";
const APP_ICON_IDS: &[&str] = &["brand", "dark", "light"];

fn normalized_app_icon(value: Option<&str>) -> &'static str {
    match value {
        Some(icon) if APP_ICON_IDS.contains(&icon) => match icon {
            "dark" => "dark",
            "light" => "light",
            _ => DEFAULT_APP_ICON,
        },
        _ => DEFAULT_APP_ICON,
    }
}

fn validate_app_icon(icon: &str) -> Result<(), CommandError> {
    if APP_ICON_IDS.contains(&icon) {
        Ok(())
    } else {
        Err(CommandError::Validation {
            field: "icon".to_string(),
            reason: "Choose one of brand, dark, or light".to_string(),
        })
    }
}

/// Get the persisted app icon choice.
#[tauri::command]
#[tracing::instrument]
pub fn get_app_icon() -> Result<String, CommandError> {
    Ok(normalized_app_icon(read_app_state().app_icon.as_deref()).to_string())
}

/// Apply a saved icon during startup or after a settings change.
pub fn apply_app_icon(app: &AppHandle, icon: &str) -> Result<(), CommandError> {
    validate_app_icon(icon)?;

    #[cfg(target_os = "macos")]
    {
        let bytes = app_icon_bytes(icon);
        app.run_on_main_thread(move || {
            if let Err(error) = set_macos_dock_icon(bytes) {
                tracing::error!(%error, "Failed to update the macOS Dock icon");
            }
        })
        .map_err(|error| format!("Failed to schedule the Dock icon update: {error}"))?;
    }

    #[cfg(not(target_os = "macos"))]
    let _ = (app, icon);

    Ok(())
}

#[cfg(target_os = "macos")]
fn app_icon_bytes(icon: &str) -> &'static [u8] {
    match icon {
        // Drawn by scripts/build-icons.mjs. "brand" and the legacy "dark" are the
        // same Graphite key; "light" is the putty one.
        "light" => include_bytes!("../../../public/app-icon-light.png"),
        _ => include_bytes!("../../../public/app-icon-dark.png"),
    }
}

#[cfg(target_os = "macos")]
fn set_macos_dock_icon(bytes: &[u8]) -> Result<(), &'static str> {
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    use objc2_foundation::NSData;

    let data = NSData::with_bytes(bytes);
    let allocated_image: *mut AnyObject = unsafe { msg_send![class!(NSImage), alloc] };
    let image: *mut AnyObject = unsafe { msg_send![allocated_image, initWithData: &*data] };
    if image.is_null() {
        return Err("AppKit could not decode the selected PNG");
    }

    let application: *mut AnyObject =
        unsafe { msg_send![class!(NSApplication), sharedApplication] };
    if application.is_null() {
        return Err("AppKit did not return the shared application");
    }

    unsafe {
        let _: () = msg_send![application, setApplicationIconImage: image];
        let _: () = msg_send![image, release];
    }
    Ok(())
}

const DEFAULT_APP_THEME: &str = "system";
const APP_THEME_IDS: &[&str] = &["system", "light", "dark"];

fn normalized_app_theme(value: Option<&str>) -> &'static str {
    match value {
        Some("light") => "light",
        Some("dark") => "dark",
        _ => DEFAULT_APP_THEME,
    }
}

fn validate_app_theme(theme: &str) -> Result<(), CommandError> {
    if APP_THEME_IDS.contains(&theme) {
        Ok(())
    } else {
        Err(CommandError::Validation {
            field: "theme".to_string(),
            reason: "Choose one of system, light, or dark".to_string(),
        })
    }
}

/// The native window appearance for a theme preference. `None` follows the
/// system, which is what makes `prefers-color-scheme` track macOS live.
fn native_theme_for(theme: &str) -> Option<tauri::Theme> {
    match theme {
        "light" => Some(tauri::Theme::Light),
        "dark" => Some(tauri::Theme::Dark),
        _ => None,
    }
}

/// The saved preference as a native window appearance, for window builders.
pub fn saved_native_theme() -> Option<tauri::Theme> {
    native_theme_for(normalized_app_theme(read_app_state().app_theme.as_deref()))
}

const LIGHT_WINDOW_BACKGROUND: tauri::utils::config::Color =
    tauri::utils::config::Color(244, 242, 238, 255);
/// `--surface-app` in each theme (#f4f2ee / #151413), so the native fill under
/// the webview is the colour the app paints over it.
const DARK_WINDOW_BACKGROUND: tauri::utils::config::Color =
    tauri::utils::config::Color(21, 20, 19, 255);

/// Whether macOS's global `AppleInterfaceStyle` value means dark. The key is
/// absent in light mode and `"Dark"` in dark mode (Auto updates it as it flips).
fn interface_style_is_dark(style: Option<&str>) -> bool {
    style.is_some_and(|value| value.eq_ignore_ascii_case("dark"))
}

/// Which theme a window will actually be drawn in: the explicit preference, or
/// for `system` (`None`) whatever the OS reports. `None` from the OS means it
/// couldn't say, which keeps the historical dark default.
fn effective_theme(preference: Option<tauri::Theme>, system: Option<tauri::Theme>) -> tauri::Theme {
    preference.or(system).unwrap_or(tauri::Theme::Dark)
}

fn window_background_for(theme: tauri::Theme) -> tauri::utils::config::Color {
    match theme {
        tauri::Theme::Light => LIGHT_WINDOW_BACKGROUND,
        _ => DARK_WINDOW_BACKGROUND,
    }
}

/// The OS appearance right now. On macOS this reads the global
/// `AppleInterfaceStyle` default (what `defaults read -g AppleInterfaceStyle`
/// prints) through `NSUserDefaults`: in-process, thread-safe, no subprocess.
#[cfg(target_os = "macos")]
fn system_theme() -> Option<tauri::Theme> {
    use objc2::rc::Id;
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send, msg_send_id};
    use objc2_foundation::NSString;

    let key = NSString::from_str("AppleInterfaceStyle");
    let defaults: *mut AnyObject =
        unsafe { msg_send![class!(NSUserDefaults), standardUserDefaults] };
    if defaults.is_null() {
        return None;
    }
    let style: Option<Id<NSString>> = unsafe { msg_send_id![&*defaults, stringForKey: &*key] };
    let style = style.map(|value| value.to_string());
    Some(if interface_style_is_dark(style.as_deref()) {
        tauri::Theme::Dark
    } else {
        tauri::Theme::Light
    })
}

#[cfg(not(target_os = "macos"))]
fn system_theme() -> Option<tauri::Theme> {
    None
}

/// The window background painted before the webview's first frame, matched to
/// the theme the window will actually use, so a light window doesn't open on
/// a dark flash. For `system` the OS appearance is resolved here.
pub fn saved_window_background() -> tauri::utils::config::Color {
    let preference = saved_native_theme();
    let system = if preference.is_none() {
        system_theme()
    } else {
        None
    };
    window_background_for(effective_theme(preference, system))
}

/// Apply a theme preference to every open window's native appearance and
/// background (what shows during a resize before the webview repaints). For
/// `system` the background is resolved once here; a later macOS appearance
/// flip changes the webview but not this fill until the next window opens.
pub fn apply_app_theme(app: &AppHandle, theme: &str) {
    let native = native_theme_for(theme);
    let system = if native.is_none() {
        system_theme()
    } else {
        None
    };
    let background = window_background_for(effective_theme(native, system));
    for window in app.webview_windows().values() {
        if let Err(error) = window.set_theme(native) {
            tracing::warn!(%error, label = window.label(), "Failed to set window theme");
        }
        if let Err(error) = window.set_background_color(Some(background)) {
            tracing::warn!(%error, label = window.label(), "Failed to set window background");
        }
    }
}

/// Get the persisted colour theme preference (`system`, `light`, or `dark`).
#[tauri::command]
#[tracing::instrument]
pub fn get_app_theme() -> Result<String, CommandError> {
    Ok(normalized_app_theme(read_app_state().app_theme.as_deref()).to_string())
}

/// Persist the colour theme preference and apply it to every window. Each
/// webview repaints itself (src/lib/theme.ts); this only sets the native
/// appearance so system-drawn pieces (menus, the titlebar) agree.
#[tauri::command]
#[tracing::instrument(skip(app))]
pub fn set_app_theme(app: AppHandle, theme: String) -> Result<(), CommandError> {
    validate_app_theme(&theme)?;
    apply_app_theme(&app, &theme);
    let mut state = read_app_state();
    state.app_theme = Some(theme);
    write_app_state(&state).map_err(CommandError::from)?;
    Ok(())
}

const CHAT_WIDTH_IDS: &[&str] = &["narrow", "medium", "wide"];

fn normalized_chat_width(value: Option<&str>) -> &'static str {
    match value {
        Some("medium") => "medium",
        Some("wide") => "wide",
        _ => "narrow",
    }
}

/// Get the conversation column width (`narrow`, `medium`, or `wide`).
#[tauri::command]
#[tracing::instrument]
pub fn get_chat_width() -> Result<String, CommandError> {
    Ok(normalized_chat_width(read_app_state().chat_width.as_deref()).to_string())
}

/// Persist the conversation column width. Each window applies it itself
/// (src/lib/chatWidth.ts).
#[tauri::command]
#[tracing::instrument]
pub fn set_chat_width(width: String) -> Result<(), CommandError> {
    if !CHAT_WIDTH_IDS.contains(&width.as_str()) {
        return Err(CommandError::Validation {
            field: "width".to_string(),
            reason: "Choose one of narrow, medium, or wide".to_string(),
        });
    }
    let mut state = read_app_state();
    state.chat_width = Some(width);
    write_app_state(&state).map_err(CommandError::from)?;
    Ok(())
}

/// Whether composer suggestions are on. Off unless the user turned them on.
pub fn composer_suggestions_on() -> bool {
    read_app_state().composer_suggestions.unwrap_or(false)
}

/// Get whether the composer suggests what to say next (off by default).
#[tauri::command]
#[tracing::instrument]
pub fn get_composer_suggestions() -> Result<bool, CommandError> {
    Ok(composer_suggestions_on())
}

/// Turn composer suggestions on or off.
#[tauri::command]
#[tracing::instrument]
pub fn set_composer_suggestions(enabled: bool) -> Result<(), CommandError> {
    let mut state = read_app_state();
    state.composer_suggestions = Some(enabled);
    write_app_state(&state).map_err(CommandError::from)?;
    Ok(())
}

/// Get whether the macOS Spotify widget is enabled.
///
/// Opt-in: defaults to `false` so no existing install starts talking to
/// Spotify (or triggers a macOS Automation prompt) without being asked.
#[tauri::command]
#[tracing::instrument]
pub fn get_spotify_widget_enabled() -> Result<bool, CommandError> {
    let state = read_app_state();
    Ok(state.spotify_widget_enabled.unwrap_or(false))
}

/// Set whether the macOS Spotify widget is enabled (persisted to app state).
#[tauri::command]
#[tracing::instrument]
pub fn set_spotify_widget_enabled(enabled: bool) -> Result<(), CommandError> {
    let mut state = read_app_state();
    state.spotify_widget_enabled = Some(enabled);
    write_app_state(&state).map_err(CommandError::from)
}

/// Get whether dev servers stay alive when their project or Preview is in the
/// background. Defaults to `true` for installs that have not chosen a value,
/// which is how dev servers behaved before the setting existed.
#[tauri::command]
#[tracing::instrument]
pub fn get_keep_dev_servers_running() -> Result<bool, CommandError> {
    Ok(read_app_state().keep_dev_servers_running.unwrap_or(true))
}

/// Persist the background dev-server preference and notify every open window.
#[tauri::command]
#[tracing::instrument(skip(app))]
pub fn set_keep_dev_servers_running(app: AppHandle, enabled: bool) -> Result<(), CommandError> {
    let mut state = read_app_state();
    state.keep_dev_servers_running = Some(enabled);
    write_app_state(&state)?;
    let _ = app.emit("keep-dev-servers-running-changed", enabled);
    Ok(())
}

/// Whether a preview that stops by itself wakes the agent that owns it
/// (`agents::preview_fix`). On unless the user turned it off.
#[tauri::command]
#[tracing::instrument]
pub fn get_agents_fix_previews() -> Result<bool, CommandError> {
    Ok(read_app_state().agents_fix_previews.unwrap_or(true))
}

#[tauri::command]
#[tracing::instrument]
pub fn set_agents_fix_previews(enabled: bool) -> Result<(), CommandError> {
    let mut state = read_app_state();
    state.agents_fix_previews = Some(enabled);
    write_app_state(&state)?;
    Ok(())
}

/// "Slow down on battery": whether the app's background polls stretch on
/// battery (`power`). On unless the user turned it off.
#[tauri::command]
#[tracing::instrument]
pub fn get_low_power_on_battery() -> Result<bool, CommandError> {
    Ok(crate::power::low_power_enabled())
}

#[tauri::command]
#[tracing::instrument]
pub fn set_low_power_on_battery(enabled: bool) -> Result<(), CommandError> {
    crate::power::set_low_power(enabled)
}

/// Get whether the Slack community CTA is hidden on the dashboard.
#[tauri::command]
#[tracing::instrument]
pub fn get_slack_cta_hidden() -> Result<bool, CommandError> {
    let state = read_app_state();
    Ok(state.slack_cta_hidden.unwrap_or(false))
}

/// Set whether the Slack community CTA is hidden (persisted to app state).
#[tauri::command]
#[tracing::instrument]
pub fn set_slack_cta_hidden(hidden: bool) -> Result<(), CommandError> {
    let mut state = read_app_state();
    state.slack_cta_hidden = Some(hidden);
    write_app_state(&state).map_err(CommandError::from)
}

/// Get whether the terminal uses WebGL (GPU-accelerated) rendering. Defaults to true.
#[tauri::command]
#[tracing::instrument]
pub fn get_terminal_gpu_enabled() -> Result<bool, CommandError> {
    let state = read_app_state();
    Ok(state.terminal_gpu_enabled.unwrap_or(true))
}

/// Set whether the terminal uses WebGL rendering (persisted to app state).
#[tauri::command]
#[tracing::instrument]
pub fn set_terminal_gpu_enabled(enabled: bool) -> Result<(), CommandError> {
    let mut state = read_app_state();
    state.terminal_gpu_enabled = Some(enabled);
    write_app_state(&state).map_err(CommandError::from)
}

/// Get whether workspace actions are consolidated into the window titlebar.
#[tauri::command]
#[tracing::instrument]
pub fn get_compact_workspace_toolbar_enabled() -> Result<bool, CommandError> {
    let state = read_app_state();
    Ok(state.compact_workspace_toolbar_enabled.unwrap_or(false))
}

/// Set whether workspace actions are consolidated into the window titlebar.
#[tauri::command]
#[tracing::instrument]
pub fn set_compact_workspace_toolbar_enabled(enabled: bool) -> Result<(), CommandError> {
    let mut state = read_app_state();
    state.compact_workspace_toolbar_enabled = Some(enabled);
    write_app_state(&state).map_err(CommandError::from)
}

/// Get whether the selected element's DOM breadcrumb is shown in the preview.
#[tauri::command]
#[tracing::instrument]
pub fn get_element_breadcrumb_enabled() -> Result<bool, CommandError> {
    let state = read_app_state();
    Ok(state.element_breadcrumb_enabled.unwrap_or(true))
}

/// Whether pushing from Ship Studio asks an agent to write the commit message.
#[tauri::command]
#[tracing::instrument]
pub fn get_team_sharing_enabled() -> Result<bool, CommandError> {
    Ok(crate::commands::team::sharing_enabled())
}

/// Turn the written commit message on or off.
///
/// Off falls back to Ship Studio's plain default message, so a push still
/// works and still commits — it simply arrives with a subject and no reason.
/// Comments are unaffected: they are written when somebody leaves one, which
/// is already an explicit act.
#[tauri::command]
#[tracing::instrument]
pub fn set_team_sharing_enabled(enabled: bool) -> Result<(), CommandError> {
    let mut state = read_app_state();
    state.team_sharing_enabled = Some(enabled);
    write_app_state(&state).map_err(CommandError::from)
}

/// Whether commits Ship Studio makes carry the `Made-With` attribution trailer.
#[tauri::command]
#[tracing::instrument]
pub fn get_commit_attribution_enabled() -> Result<bool, CommandError> {
    Ok(crate::commands::team::attribution_enabled())
}

/// Turn the `Made-With` commit trailer on or off.
///
/// One switch for the whole thing, per the design: attribution is either in the
/// history or it is not. It does not touch the commit body, which is the
/// change's explanation rather than advertising for the tool that wrote it.
#[tauri::command]
#[tracing::instrument]
pub fn set_commit_attribution_enabled(enabled: bool) -> Result<(), CommandError> {
    let mut state = read_app_state();
    state.commit_attribution_enabled = Some(enabled);
    write_app_state(&state).map_err(CommandError::from)
}

/// Persist whether the selected element's DOM breadcrumb is shown in the preview.
#[tauri::command]
#[tracing::instrument]
pub fn set_element_breadcrumb_enabled(enabled: bool) -> Result<(), CommandError> {
    let mut state = read_app_state();
    state.element_breadcrumb_enabled = Some(enabled);
    write_app_state(&state).map_err(CommandError::from)
}

/// Get the project-thumbnail auto-capture consent.
///
/// `None` = the user has never been asked (the frontend shows an in-app
/// explainer before the first auto-capture), `Some(true)` = allowed,
/// `Some(false)` = opted out or a capture failed because macOS Screen
/// Recording permission was denied.
#[tauri::command]
#[tracing::instrument]
pub fn get_thumbnails_enabled() -> Result<Option<bool>, CommandError> {
    Ok(read_app_state().thumbnails_enabled)
}

/// Set the project-thumbnail auto-capture consent (persisted to app state).
#[tauri::command]
#[tracing::instrument]
pub fn set_thumbnails_enabled(enabled: bool) -> Result<(), CommandError> {
    let mut state = read_app_state();
    state.thumbnails_enabled = Some(enabled);
    write_app_state(&state).map_err(CommandError::from)
}

/// Get the projects root directory (absolute path). Falls back to the default
/// `~/ShipStudio` when no custom root is configured.
#[tauri::command]
#[tracing::instrument]
pub fn get_projects_root() -> Result<String, CommandError> {
    Ok(projects_root()?.to_string_lossy().to_string())
}

/// Whether the *active* workspace has a custom (non-default) projects folder set.
#[tauri::command]
#[tracing::instrument]
pub fn is_custom_projects_root() -> Result<bool, CommandError> {
    use crate::commands::accounts::DEFAULT_ACCOUNT_ID;
    let state = read_app_state();
    let active_id = state
        .active_account_id
        .as_deref()
        .unwrap_or(DEFAULT_ACCOUNT_ID);

    let on_account = state
        .accounts
        .iter()
        .find(|a| a.id == active_id)
        .and_then(|a| a.projects_root.as_deref())
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);

    // The Default workspace also honors the legacy top-level setting.
    let on_legacy_global = active_id == DEFAULT_ACCOUNT_ID
        && state
            .projects_root
            .as_deref()
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false);

    Ok(on_account || on_legacy_global)
}

/// Set (or clear) the *active workspace's* projects folder.
///
/// An empty string resets that workspace to the default `~/ShipStudio`. A
/// non-empty value must be an existing, writable, absolute directory. The cache
/// is invalidated so the change takes effect immediately.
#[tauri::command]
#[tracing::instrument]
pub fn set_projects_root(path: String) -> Result<(), CommandError> {
    use crate::commands::accounts::DEFAULT_ACCOUNT_ID;
    let trimmed = path.trim();

    // Validate the folder up front (before touching state).
    let value: Option<String> = if trimmed.is_empty() {
        None
    } else {
        let pb = Path::new(trimmed);
        if !pb.is_absolute() {
            return Err("Projects folder must be an absolute path"
                .to_string()
                .into());
        }
        if !pb.is_dir() {
            return Err(format!("Not a folder: {trimmed}").into());
        }
        // Guardrail: never allow the filesystem root as the projects folder.
        if pb.parent().is_none() {
            return Err("Refusing to use the filesystem root as the projects folder"
                .to_string()
                .into());
        }
        // Confirm the folder is writable (creating projects needs write access).
        let probe = pb.join(".shipstudio-write-test");
        std::fs::write(&probe, b"test").map_err(|e| {
            // "Folder isn't writable" for every failure was misleading: on
            // Windows, a folder that vanished between the is_dir() check and
            // this write (removable/network drive, concurrent delete) reports
            // os error 2 NotFound — a permissions message with no path made
            // that undiagnosable (issue #397).
            if e.kind() == std::io::ErrorKind::NotFound {
                format!(
                    "The folder '{trimmed}' is no longer accessible — it may have been \
                     deleted, renamed, or be on a disconnected drive ({e})"
                )
            } else {
                format!("Folder '{trimmed}' isn't writable: {e}")
            }
        })?;
        let _ = std::fs::remove_file(&probe);
        Some(trimmed.to_string())
    };

    let mut state = read_app_state();
    let active_id = state
        .active_account_id
        .clone()
        .unwrap_or_else(|| DEFAULT_ACCOUNT_ID.to_string());

    if let Some(acc) = state.accounts.iter_mut().find(|a| a.id == active_id) {
        acc.projects_root = value;
    } else {
        // No materialized account record yet (e.g. only the implicit Default) —
        // store on the legacy top-level field, which serves as the Default
        // workspace's folder and is read back first by the resolver.
        state.projects_root = value;
    }

    write_app_state(&state).map_err(CommandError::from)?;
    invalidate_projects_root_cache();
    Ok(())
}

/// Open a native folder picker for choosing the projects folder.
/// Returns the selected absolute path, or `None` if the user cancelled.
/// Does not persist anything — the frontend calls `set_projects_root` with the result.
#[tauri::command]
#[tracing::instrument(skip(app))]
pub async fn pick_projects_root(app: AppHandle) -> Result<Option<String>, CommandError> {
    let folder = app
        .dialog()
        .file()
        .set_title("Choose Projects Folder")
        .blocking_pick_folder();

    match folder {
        Some(path) => {
            let pb = path
                .into_path()
                .map_err(|e| format!("Invalid folder path: {e}"))?;
            Ok(Some(pb.to_string_lossy().to_string()))
        }
        None => Ok(None),
    }
}

#[cfg(test)]
mod tests {
    use super::{
        effective_theme, interface_style_is_dark, normalized_app_icon, normalized_app_theme,
        normalized_chat_width, validate_app_icon, validate_app_theme, window_background_for,
        DARK_WINDOW_BACKGROUND, LIGHT_WINDOW_BACKGROUND,
    };
    use tauri::Theme;

    #[test]
    fn reads_the_macos_interface_style() {
        assert!(interface_style_is_dark(Some("Dark")));
        assert!(interface_style_is_dark(Some("dark")));
        assert!(!interface_style_is_dark(None));
        assert!(!interface_style_is_dark(Some("Light")));
        assert!(!interface_style_is_dark(Some("")));
    }

    #[test]
    fn an_explicit_preference_beats_the_system() {
        assert_eq!(
            effective_theme(Some(Theme::Light), Some(Theme::Dark)),
            Theme::Light
        );
        assert_eq!(
            effective_theme(Some(Theme::Dark), Some(Theme::Light)),
            Theme::Dark
        );
    }

    #[test]
    fn system_follows_the_os_and_falls_back_to_dark() {
        assert_eq!(effective_theme(None, Some(Theme::Light)), Theme::Light);
        assert_eq!(effective_theme(None, Some(Theme::Dark)), Theme::Dark);
        assert_eq!(effective_theme(None, None), Theme::Dark);
    }

    #[test]
    fn window_background_matches_the_theme() {
        assert_eq!(window_background_for(Theme::Light), LIGHT_WINDOW_BACKGROUND);
        assert_eq!(window_background_for(Theme::Dark), DARK_WINDOW_BACKGROUND);
    }

    #[test]
    fn window_backgrounds_are_the_surface_app_colours() {
        // --surface-app is --color-gray-950 (dark) and --color-paper-100 (light).
        let core = include_str!("../../../src/styles/global/tokens-core.css");
        let hex = |c: tauri::utils::config::Color| format!("#{:02x}{:02x}{:02x}", c.0, c.1, c.2);
        assert!(core.contains(&format!(
            "--color-gray-950: {};",
            hex(DARK_WINDOW_BACKGROUND)
        )));
        assert!(core.contains(&format!(
            "--color-paper-100: {};",
            hex(LIGHT_WINDOW_BACKGROUND)
        )));
    }

    #[test]
    fn accepts_the_three_theme_preferences() {
        for theme in ["system", "light", "dark"] {
            assert!(validate_app_theme(theme).is_ok());
        }
        assert!(validate_app_theme("sepia").is_err());
    }

    #[test]
    fn invalid_saved_themes_follow_the_system() {
        assert_eq!(normalized_app_theme(Some("sepia")), "system");
        assert_eq!(normalized_app_theme(None), "system");
        assert_eq!(normalized_app_theme(Some("light")), "light");
    }

    #[test]
    fn unknown_saved_chat_widths_are_narrow() {
        assert_eq!(normalized_chat_width(None), "narrow");
        assert_eq!(normalized_chat_width(Some("huge")), "narrow");
        assert_eq!(normalized_chat_width(Some("medium")), "medium");
        assert_eq!(normalized_chat_width(Some("wide")), "wide");
    }

    #[test]
    fn composer_suggestions_survive_a_restart_and_start_off() {
        use crate::types::AppState;
        // A saved file from before the setting existed: off.
        let old: AppState = serde_json::from_str("{}").unwrap();
        assert_eq!(old.composer_suggestions, None);
        assert!(!old.composer_suggestions.unwrap_or(false));
        // Turned on, written, read back by the next launch: still on.
        let mut on = AppState::default();
        on.composer_suggestions = Some(true);
        let text = serde_json::to_string(&on).unwrap();
        let back: AppState = serde_json::from_str(&text).unwrap();
        assert_eq!(back.composer_suggestions, Some(true));
        // Turned back off: stays off, rather than falling to a default.
        let mut off = AppState::default();
        off.composer_suggestions = Some(false);
        let back: AppState = serde_json::from_str(&serde_json::to_string(&off).unwrap()).unwrap();
        assert_eq!(back.composer_suggestions, Some(false));
    }

    #[test]
    fn accepts_the_three_supported_icons() {
        for icon in ["brand", "dark", "light"] {
            assert!(validate_app_icon(icon).is_ok());
        }
    }

    #[test]
    fn rejects_unknown_icons() {
        assert!(validate_app_icon("system").is_err());
    }

    #[test]
    fn invalid_saved_values_use_the_brand_icon() {
        assert_eq!(normalized_app_icon(Some("system")), "brand");
        assert_eq!(normalized_app_icon(None), "brand");
    }
}
