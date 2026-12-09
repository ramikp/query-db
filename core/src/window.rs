//! Window chrome. The window itself always opens maximized (tauri.conf.json).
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
