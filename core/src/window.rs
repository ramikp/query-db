//! Window sizing: home is a small window, the workspace fills the screen.
use crate::R;

/// Colours the native title bar to match the page (`bg` / `fg` are `#rrggbb`). Windows 11 only; older Windows and
/// other platforms ignore it (macOS has no title bar to colour, Linux title bars belong to the desktop).
#[tauri::command]
pub(crate) fn titlebar_color(window: tauri::WebviewWindow, bg: String, fg: String) -> R<()> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Graphics::Dwm::{
            DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_CAPTION_COLOR, DWMWA_TEXT_COLOR,
        };
        // COLORREF is 0x00BBGGRR
        let colorref = |hex: &str| -> R<u32> {
            let h = hex.trim().trim_start_matches('#');
            let n = u32::from_str_radix(h, 16).map_err(|e| e.to_string())?;
            if h.len() != 6 {
                return Err(format!("expected #rrggbb, got {hex}"));
            }
            Ok(((n & 0xff) << 16) | (n & 0xff00) | (n >> 16))
        };
        let hwnd = window.hwnd().map_err(|e| e.to_string())?;
        let (bg, fg) = (colorref(&bg)?, colorref(&fg)?);
        for (attr, value) in [(DWMWA_CAPTION_COLOR, bg), (DWMWA_BORDER_COLOR, bg), (DWMWA_TEXT_COLOR, fg)] {
            // SAFETY: a valid HWND of our own window and a pointer to a live u32; failure (Windows 10) is ignored.
            unsafe {
                DwmSetWindowAttribute(hwnd.0 as _, attr as _, &value as *const u32 as *const _, 4);
            }
        }
    }
    #[cfg(not(windows))]
    let _ = (window, bg, fg);
    Ok(())
}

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

/// Windows / Linux: glide to the new size (Windows only; Linux snaps), then maximize if asked. The maximize / restore
/// steps use the system's own animation; the glide covers the resize in between.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub(crate) async fn fit_window(window: tauri::WebviewWindow, w: f64, h: f64, fill: bool) -> R<()> {
    let e = |e: tauri::Error| e.to_string();
    window.set_minimizable(fill).map_err(e)?;
    window.set_maximizable(fill).map_err(e)?;
    // Hidden at launch: nothing to animate, just place it.
    let visible = window.is_visible().unwrap_or(false);
    if window.is_maximized().unwrap_or(false) && visible {
        window.unmaximize().map_err(e)?;
        // let the system's restore animation finish before resizing from there
        let _ = tauri::async_runtime::spawn_blocking(|| std::thread::sleep(std::time::Duration::from_millis(220))).await;
    } else {
        window.unmaximize().map_err(e)?;
    }
    // The size set here is what "restore down" (double-click on the title bar) returns to, even when filling:
    // keep it inside this monitor, or it spills onto the next one.
    let (mut w, mut h) = (w, h);
    if let Some(m) = window.current_monitor().map_err(e)? {
        let area = m.work_area().size.to_logical::<f64>(m.scale_factor());
        (w, h) = (w.min(area.width * 0.9), h.min(area.height * 0.9));
    }
    #[cfg(windows)]
    if visible {
        glide_to(&window, w, h).await?;
    }
    window.set_size(tauri::LogicalSize::new(w, h)).map_err(e)?;
    window.center().map_err(e)?;
    if fill {
        click_maximize(&window)?;
        // With monitors of different scale, Windows can maximize against the wrong monitor/DPI right after the
        // size + centre above, leaving the window bigger than the screen. Check it landed in the work area; if
        // not, drop out of maximize and redo it now that the window has settled on its monitor.
        for _ in 0..3 {
            let _ = tauri::async_runtime::spawn_blocking(|| std::thread::sleep(std::time::Duration::from_millis(120))).await;
            let (Some(m), Ok(outer)) = (window.current_monitor().map_err(e)?, window.outer_size()) else { break };
            let area = m.work_area().size;
            // the invisible resize border makes a maximized window a few pixels larger than the work area
            if outer.width <= area.width + 24 && outer.height <= area.height + 24 {
                break;
            }
            window.unmaximize().map_err(e)?;
            window.center().map_err(e)?;
            click_maximize(&window)?;
        }
    }
    Ok(())
}

/// Same as clicking the title bar's maximize button: on Windows that posts SC_MAXIMIZE to the window, which sizes
/// it properly for its monitor (Tauri's own maximize() was leaving it oversized). Elsewhere: plain maximize.
#[cfg(not(target_os = "macos"))]
fn click_maximize(window: &tauri::WebviewWindow) -> R<()> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{PostMessageW, SC_MAXIMIZE, WM_SYSCOMMAND};
        let hwnd = window.hwnd().map_err(|e| e.to_string())?;
        // SAFETY: a valid HWND of our own window; PostMessageW only queues the message.
        if unsafe { PostMessageW(hwnd.0 as _, WM_SYSCOMMAND, SC_MAXIMIZE as usize, 0) } != 0 {
            return Ok(());
        }
    }
    window.maximize().map_err(|e| e.to_string())
}

/// Moves and resizes the window to `w` × `h` (logical), centred on its monitor's work area, in a short eased glide
/// instead of a jump. The caller sets the exact size afterwards, which absorbs any rounding.
#[cfg(windows)]
async fn glide_to(window: &tauri::WebviewWindow, w: f64, h: f64) -> R<()> {
    use windows_sys::Win32::{
        Foundation::RECT,
        UI::WindowsAndMessaging::{GetWindowRect, SetWindowPos, SWP_NOACTIVATE, SWP_NOZORDER},
    };
    let e = |e: tauri::Error| e.to_string();
    let Some(m) = window.current_monitor().map_err(e)? else { return Ok(()) };
    let (outer, inner) = (window.outer_size().map_err(e)?, window.inner_size().map_err(e)?);
    let area = m.work_area();
    // the window frame (title bar, borders) is part of the outer size but not of w × h
    let tw = (w * m.scale_factor()).round() as i32 + (outer.width as i32 - inner.width as i32);
    let th = (h * m.scale_factor()).round() as i32 + (outer.height as i32 - inner.height as i32);
    let tx = area.position.x + (area.size.width as i32 - tw) / 2;
    let ty = area.position.y + (area.size.height as i32 - th) / 2;
    let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let hwnd = hwnd as *mut core::ffi::c_void;
        let mut r = RECT { left: 0, top: 0, right: 0, bottom: 0 };
        // SAFETY: a valid HWND of our own window and a live RECT.
        if unsafe { GetWindowRect(hwnd, &mut r) } == 0 {
            return;
        }
        let (x0, y0, w0, h0) = (r.left, r.top, r.right - r.left, r.bottom - r.top);
        const STEPS: i32 = 14;
        for i in 1..=STEPS {
            let t = i as f64 / STEPS as f64;
            let k = 1.0 - (1.0 - t).powi(3); // ease-out
            let at = |a: i32, b: i32| (a as f64 + (b - a) as f64 * k).round() as i32;
            // SAFETY: as above; SetWindowPos only moves / sizes the window.
            unsafe {
                SetWindowPos(hwnd, std::ptr::null_mut(), at(x0, tx), at(y0, ty), at(w0, tw), at(h0, th), SWP_NOZORDER | SWP_NOACTIVATE);
            }
            std::thread::sleep(std::time::Duration::from_millis(15));
        }
    })
    .await;
    Ok(())
}
