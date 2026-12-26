//! Keeps the workspace window on the bundled app.
//!
//! The window can call this shell's commands, so it only ever shows the app
//! itself: a page load of any other origin is cancelled before it starts.
//! Links that leave the app do not navigate; they go to the system browser
//! through `external_links`. In-page (fragment and history) navigation and
//! same-origin reloads are unaffected.

use reqwest::Url;
use tauri::{
    plugin::{Builder, TauriPlugin},
    Manager, Wry,
};

/// Whether the main window may load `url`: the bundled app, or, while
/// developing, the dev server Tauri was configured with.
fn navigation_allowed(url: &Url, dev_server: Option<&Url>) -> bool {
    if !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    if bundled_app(url) {
        return true;
    }
    dev_server.is_some_and(|dev| url.origin().is_tuple() && url.origin() == dev.origin())
}

/// The origin Tauri serves the bundled files from (`tauri://localhost`; a
/// custom scheme's origin is opaque, so its parts are compared). WebView2
/// serves the same files over `http(s)://tauri.localhost`.
fn bundled_app(url: &Url) -> bool {
    if url.port().is_some() {
        return false;
    }
    match url.host_str() {
        Some("localhost") => url.scheme() == "tauri",
        Some("tauri.localhost") => cfg!(windows) && matches!(url.scheme(), "http" | "https"),
        _ => false,
    }
}

/// A plugin, because its navigation hook also covers the window that
/// `tauri.conf.json` declares.
pub fn guard() -> TauriPlugin<Wry> {
    Builder::new("navigation-guard")
        .on_navigation(|webview, url| {
            let dev_server = if tauri::is_dev() {
                webview.config().build.dev_url.as_ref()
            } else {
                None
            };
            navigation_allowed(url, dev_server)
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::navigation_allowed;
    use reqwest::Url;

    fn allowed(url: &str, dev_server: Option<&str>) -> bool {
        let dev_server = dev_server.map(|url| Url::parse(url).unwrap());
        navigation_allowed(&Url::parse(url).unwrap(), dev_server.as_ref())
    }

    const DEV_SERVER: Option<&str> = Some("http://127.0.0.1:1420");

    #[test]
    fn loads_the_bundled_app() {
        for url in [
            "tauri://localhost",
            "tauri://localhost/",
            "tauri://localhost/index.html",
            "tauri://localhost/?theme=dark#share=token",
        ] {
            assert!(allowed(url, None), "{url}");
            assert!(allowed(url, DEV_SERVER), "{url}");
        }
    }

    #[test]
    fn loads_the_dev_server_only_while_developing() {
        for url in [
            "http://127.0.0.1:1420/",
            "http://127.0.0.1:1420/index.html#share=token",
        ] {
            assert!(allowed(url, DEV_SERVER), "{url}");
            assert!(!allowed(url, None), "{url}");
        }
        for url in [
            "https://127.0.0.1:1420/",
            "http://127.0.0.1:1421/",
            "http://127.0.0.1/",
            "http://localhost:1420/",
            "http://user@127.0.0.1:1420/",
        ] {
            assert!(!allowed(url, DEV_SERVER), "{url}");
        }
    }

    #[test]
    fn refuses_every_other_page() {
        for url in [
            "https://zcad.app/",
            "https://zcad.app/privacy",
            "https://evil.example/",
            "http://localhost/",
            "tauri://evil.example/",
            "tauri://localhost.evil.example/",
            "tauri://localhost:8080/",
            "tauri://user@localhost/",
            "tauri://user:secret@localhost/",
            "file:///etc/passwd",
            "data:text/html,hello",
            "javascript:alert(1)",
            "about:blank",
            "blob:tauri://localhost/0d9f",
            "ipc://localhost/",
        ] {
            assert!(!allowed(url, None), "{url}");
            assert!(!allowed(url, DEV_SERVER), "{url}");
        }
    }
}
