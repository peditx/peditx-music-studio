// Prevents additional console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // WebKitGTK native <select> popups use GTK's theme, not CSS. Force dark GTK
    // theme before GTK initializes so dropdown menus match the dark studio UI.
    #[cfg(target_os = "linux")]
    if std::env::var("GTK_THEME").is_err() {
        std::env::set_var("GTK_THEME", "Adwaita:dark");
    }
    peditx_music_studio_lib::run()
}
