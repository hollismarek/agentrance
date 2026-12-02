fn browser_url(value: &str) -> Result<tauri::Url, String> {
    let url = tauri::Url::parse(value).map_err(|_| "Invalid web address.")?;
    if !matches!(url.scheme(), "https" | "http")
        || !url.has_host()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("Choose an HTTP or HTTPS web address without embedded credentials.".into());
    }
    Ok(url)
}

#[tauri::command]
pub async fn open_web_link(url: String) -> Result<(), String> {
    let url = browser_url(&url)?;
    tauri::async_runtime::spawn_blocking(move || {
        open::that_detached(url.as_str())
            .map_err(|error| format!("Could not open the system browser: {error}"))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_web_documentation_links_only() {
        let url = "https://example.com/docs?topic=auth#setup";
        assert_eq!(browser_url(url).unwrap().as_str(), url);
        for url in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "custom:thing",
            "https://user:secret@example.com",
            "/src/main.ts:42",
        ] {
            assert!(browser_url(url).is_err());
        }
    }
}
