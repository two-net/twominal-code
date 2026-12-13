//! Links to the app (SRS EXT-6): `twominal-code://publisher.name/…`, which
//! an extension handles, such as at the end of a sign-in in the browser.
//!
//! The system hands them to the app, or starts it with one. They wait here
//! until a window takes them: what they open is for the web view to say
//! (src/workbench/links/), which asks the user first.

use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager, Runtime, State, Url, WebviewWindow};

use crate::workspace_windows::{self, WindowRegistry};

const ARRIVED_EVENT: &str = "links-arrived";
/// `asExternalUri` puts the window that a link is for into it.
const WINDOW: &str = "windowId=";
/// More than that at once is no one's wish.
const MOST: usize = 50;

#[derive(Debug, PartialEq)]
struct Link {
    url: String,
    /// None: there was no window, and the next one takes it.
    window: Option<String>,
}

/// Those that no window has taken yet.
#[derive(Default)]
pub struct Links(Mutex<Vec<Link>>);

/// Takes the window's name out of a link. The rest stays as it was written.
fn parse(url: &str) -> Link {
    let (before, fragment) = match url.split_once('#') {
        Some((before, fragment)) => (before, Some(fragment)),
        None => (url, None),
    };
    let Some((address, query)) = before.split_once('?') else {
        return Link {
            url: url.to_owned(),
            window: None,
        };
    };
    let window = query
        .split('&')
        .find_map(|part| part.strip_prefix(WINDOW))
        .map(str::to_owned);
    let rest: Vec<_> = query
        .split('&')
        .filter(|part| !part.starts_with(WINDOW))
        .collect();
    let mut url = address.to_owned();
    if !rest.is_empty() {
        url.push('?');
        url.push_str(&rest.join("&"));
    }
    if let Some(fragment) = fragment {
        url.push('#');
        url.push_str(fragment);
    }
    Link { url, window }
}

/// The system gave these to the app. The window they are for comes to the front.
pub fn arrived<R: Runtime>(app: &AppHandle<R>, urls: &[Url]) {
    for url in urls {
        let mut link = parse(url.as_str());
        let exists = |label: &String| app.get_webview_window(label).is_some();
        link.window = link
            .window
            .filter(exists)
            .or_else(|| app.state::<WindowRegistry>().last_focused())
            .filter(exists)
            // At the start, none has had the focus yet.
            .or_else(|| app.webview_windows().into_keys().next());
        let window = link.window.clone();
        {
            let links = app.state::<Links>();
            let mut waiting = links.0.lock().unwrap_or_else(|e| e.into_inner());
            if waiting.len() >= MOST {
                log::warn!("too many links at once; one is left out");
                continue;
            }
            waiting.push(link);
        }
        let shown = match window.and_then(|label| app.get_webview_window(&label)) {
            Some(window) => {
                let _ = window.emit_to(window.label(), ARRIVED_EVENT, ());
                workspace_windows::bring_to_front(&window)
            }
            None => workspace_windows::open(app, Vec::new()),
        };
        if let Err(err) = shown {
            log::error!("cannot show a window for a link: {err}");
        }
    }
}

/// The links for this window, and those for one that is gone.
#[tauri::command]
pub fn links_take<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    links: State<'_, Links>,
) -> Vec<String> {
    let mut waiting = links.0.lock().unwrap_or_else(|e| e.into_inner());
    let (taken, kept): (Vec<_>, Vec<_>) = waiting.drain(..).partition(|link| {
        link.window
            .as_ref()
            .is_none_or(|label| label == window.label() || app.get_webview_window(label).is_none())
    });
    *waiting = kept;
    taken.into_iter().map(|link| link.url).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_link_may_say_its_window() {
        let link = |url: &str| {
            let Link { url, window } = parse(url);
            (url, window)
        };
        let plain = "twominal-code://a.b/did?code=x%20y&state=1#top";
        assert_eq!(link(plain), (plain.into(), None));
        assert_eq!(
            link("twominal-code://a.b/did?code=x%20y&windowId=w2&state=1#top"),
            (plain.into(), Some("w2".into()))
        );
        assert_eq!(
            link("twominal-code://a.b/did?windowId=w2"),
            ("twominal-code://a.b/did".into(), Some("w2".into()))
        );
        assert_eq!(
            link("twominal-code://a.b"),
            ("twominal-code://a.b".into(), None)
        );
    }
}
