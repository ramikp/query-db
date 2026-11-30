//! Window sizing: home is a small window, the workspace fills the screen.
use crate::R;

/// Resizes the window with the macOS resize animation: `fill` takes the screen's visible area (menu bar and Dock
/// excluded), otherwise `w` × `h` points, centred. Tauri's own setSize jumps. Returns once the animation is over
/// (AppKit's animated setFrame runs to the end before returning), so the page can fade in at the final size.
#[cfg(target_os = "macos")]
#[tauri::command]
pub(crate) async fn fit_window(window: tauri::WebviewWindow, w: f64, h: f64, fill: bool) -> R<()> {
    use objc2_app_kit::{NSWindow, NSWindowButton};
    use objc2_foundation::{NSPoint, NSRect, NSSize};
    let ptr = window.ns_window().map_err(|e| e.to_string())? as usize;
    // Disables zoom, so double-clicking a drag region can't maximize home either (hiding the button alone doesn't).
    window.set_maximizable(fill).map_err(|e| e.to_string())?;
    let (done, finished) = std::sync::mpsc::channel::<()>();
    window
        .run_on_main_thread(move || {
            let _done = done; // dropped when this returns: wakes the waiting side either way
            // SAFETY: Tauri's NSWindow for this window, alive while the window is; used on the main thread.
            let win = unsafe { &*(ptr as *const NSWindow) };
            let Some(screen) = win.screen() else { return };
            let vis = screen.visibleFrame();
            let frame = if fill {
                vis
            } else {
                let (w, h) = (w.min(vis.size.width), h.min(vis.size.height));
                NSRect::new(
                    NSPoint::new(vis.origin.x + (vis.size.width - w) / 2.0, vis.origin.y + (vis.size.height - h) / 2.0),
                    NSSize::new(w, h),
                )
            };
            // Home (small) shows only the close button; the full-screen pages get minimize and zoom back.
            for b in [NSWindowButton::MiniaturizeButton, NSWindowButton::ZoomButton] {
                if let Some(btn) = win.standardWindowButton(b) {
                    btn.setHidden(!fill);
                }
            }
            win.setFrame_display_animate(frame, true, true);
        })
        .map_err(|e| e.to_string())?;
    let _ = tauri::async_runtime::spawn_blocking(move || finished.recv()).await;
    Ok(())
}

/// Windows / Linux: no animation to borrow; size and centre, then maximize if asked.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub(crate) fn fit_window(window: tauri::WebviewWindow, w: f64, h: f64, fill: bool) -> R<()> {
    let e = |e: tauri::Error| e.to_string();
    window.set_minimizable(fill).map_err(e)?;
    window.set_maximizable(fill).map_err(e)?;
    window.unmaximize().map_err(e)?;
    // The size set here is what "restore down" (double-click on the title bar) returns to, even when filling:
    // keep it inside this monitor, or it spills onto the next one.
    let (mut w, mut h) = (w, h);
    if let Some(m) = window.current_monitor().map_err(e)? {
        let area = m.work_area().size.to_logical::<f64>(m.scale_factor());
        (w, h) = (w.min(area.width * 0.9), h.min(area.height * 0.9));
    }
    window.set_size(tauri::LogicalSize::new(w, h)).map_err(e)?;
    window.center().map_err(e)?;
    if fill {
        window.maximize().map_err(e)?;
    }
    Ok(())
}
