use tauri::{AppHandle, Manager};

#[tauri::command]
pub fn post_message_to_webview(
    app: AppHandle,
    webview: tauri::Webview,
    label: String,
    message: serde_json::Value,
) -> Result<(), String> {
    if let Some(target_webview) = app.get_webview(&label) {
        let sender_label = webview.label().to_string();
        let js = format!(
            "if (window.__tauri_ipc_dispatch_message_event) {{ window.__tauri_ipc_dispatch_message_event({}, '{}'); }}",
            message,
            sender_label
        );
        target_webview.eval(&js).map_err(|e| {
            log::error!("post_message_to_webview eval error on {}: {}", label, e);
            e.to_string()
        })?;
    } else {
        log::warn!(
            "post_message_to_webview: target webview '{}' not found",
            label
        );
    }
    Ok(())
}
