// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // DLLs loaded by name from here on come from System32 and folders the
    // app adds, never the install folder or the working folder (DLL search
    // order hijacking). The app's own imports are set at link time
    // (`build.rs`, `/DEPENDENTLOADFLAG`).
    #[cfg(windows)]
    // SAFETY: called once at start, before any thread or library load; it
    // only changes where later loads search.
    unsafe {
        use windows_sys::Win32::System::LibraryLoader::{
            SetDefaultDllDirectories, LOAD_LIBRARY_SEARCH_SYSTEM32, LOAD_LIBRARY_SEARCH_USER_DIRS,
        };
        SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32 | LOAD_LIBRARY_SEARCH_USER_DIRS);
    }
    // Started by Chrome as the extension's native messaging host (its first
    // argument is the extension's origin): relay, never open the app.
    if let Some(code) = app_lib::user_chrome::host::from_argv() {
        std::process::exit(code);
    }
    app_lib::run()
}
