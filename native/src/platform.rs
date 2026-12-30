use std::{
    cell::RefCell,
    collections::BTreeSet,
    mem::size_of,
    ptr::{null, null_mut},
};
use tao::{platform::windows::WindowExtWindows, window::Window};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM},
    Graphics::{Dwm::*, Gdi::*},
    System::{DataExchange::{CloseClipboard, GetClipboardData, OpenClipboard}, Memory::{GlobalLock, GlobalSize, GlobalUnlock}},
    UI::{Accessibility::*, HiDpi::*, Input::KeyboardAndMouse::*,
        Shell::{DefSubclassProc, SetWindowSubclass, ShellExecuteW}, WindowsAndMessaging::*},
};

pub(crate) fn hwnd(window: &Window) -> HWND {
    window.hwnd() as HWND
}

pub(crate) fn cursor() -> POINT {
    let mut point = POINT { x: 0, y: 0 };
    unsafe { GetCursorPos(&mut point) };
    point
}

pub(crate) fn clipboard_text(window: HWND) -> Option<String> {
    const CF_UNICODETEXT: u32 = 13;
    unsafe {
        if OpenClipboard(window) == 0 { return None; }
        let text = (|| {
            let handle = GetClipboardData(CF_UNICODETEXT);
            if handle.is_null() { return None; }
            let data = GlobalLock(handle).cast::<u16>();
            if data.is_null() { return None; }
            let buffer = std::slice::from_raw_parts(data, GlobalSize(handle) / size_of::<u16>());
            let end = buffer.iter().position(|&unit| unit == 0).unwrap_or(buffer.len());
            let text = String::from_utf16_lossy(&buffer[..end]);
            GlobalUnlock(handle);
            Some(text)
        })();
        CloseClipboard();
        text
    }
}

pub(crate) fn font_families() -> Vec<String> {
    unsafe extern "system" fn collect(font: *const LOGFONTW, _: *const TEXTMETRICW, _: u32, data: LPARAM) -> i32 {
        let face = unsafe { &(*font).lfFaceName };
        let end = face.iter().position(|&unit| unit == 0).unwrap_or(face.len());
        let name = String::from_utf16_lossy(&face[..end]);
        let name = name.trim();
        if !name.is_empty() && !name.starts_with('@') {
            unsafe { &mut *(data as *mut BTreeSet<String>) }.insert(name.to_owned());
        }
        1
    }

    let mut families = BTreeSet::<String>::new();
    let query = LOGFONTW { lfCharSet: DEFAULT_CHARSET, ..Default::default() };
    unsafe {
        let dc = GetDC(null_mut());
        if !dc.is_null() {
            EnumFontFamiliesExW(dc, &query, Some(collect), (&raw mut families) as LPARAM, 0);
            ReleaseDC(null_mut(), dc);
        }
    }
    families.into_iter().collect()
}

pub(crate) fn work_area(point: POINT) -> RECT {
    let monitor = unsafe { MonitorFromPoint(point, MONITOR_DEFAULTTONEAREST) };
    monitor_work(monitor)
}

pub(crate) fn window_work_area(window: HWND) -> RECT {
    let monitor = unsafe { MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST) };
    monitor_work(monitor)
}

pub(crate) fn point_on_display(x: i32, y: i32) -> bool {
    !unsafe { MonitorFromPoint(POINT { x, y }, MONITOR_DEFAULTTONULL) }.is_null()
}

pub(crate) fn window_on_display(window: HWND) -> bool {
    !unsafe { MonitorFromWindow(window, MONITOR_DEFAULTTONULL) }.is_null()
}

pub(crate) struct Display {
    pub device: [u16; 32],
    pub frame: RECT,
    pub work: RECT,
    pub primary: bool,
    pub scale: f64,
}

impl Display {
    pub fn contains(&self, x: i32, y: i32) -> bool {
        (self.frame.left..self.frame.right).contains(&x) &&
            (self.frame.top..self.frame.bottom).contains(&y)
    }
}

pub(crate) fn displays() -> Option<Vec<Display>> {
    unsafe extern "system" fn collect(monitor: HMONITOR, _: HDC, _: *mut RECT, data: LPARAM) -> i32 {
        let mut info = MONITORINFOEXW::default();
        info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
        if unsafe { GetMonitorInfoW(monitor, (&raw mut info).cast()) } == 0 { return 0; }
        let bounds = info.monitorInfo;
        if bounds.rcWork.right <= bounds.rcWork.left || bounds.rcWork.bottom <= bounds.rcWork.top { return 1; }
        unsafe { &mut *(data as *mut Vec<Display>) }.push(Display {
            device: info.szDevice, frame: bounds.rcMonitor, work: bounds.rcWork,
            primary: bounds.dwFlags & MONITORINFOF_PRIMARY != 0, scale: display_scale(monitor),
        });
        1
    }

    let mut displays = Vec::new();
    let result = unsafe { EnumDisplayMonitors(null_mut(), null(), Some(collect), (&raw mut displays) as LPARAM) };
    (result != 0 && !displays.is_empty()).then_some(displays)
}

fn monitor_work(monitor: HMONITOR) -> RECT {
    let mut info = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    unsafe { GetMonitorInfoW(monitor, &mut info) };
    info.rcWork
}

pub(crate) fn rect(window: HWND) -> RECT {
    let mut result = RECT::default();
    unsafe { GetWindowRect(window, &mut result) };
    result
}

pub(crate) fn client_rect(window: HWND) -> RECT {
    let mut client = RECT::default();
    let mut origin = POINT { x: 0, y: 0 };
    unsafe {
        if GetClientRect(window, &mut client) == 0 || ClientToScreen(window, &mut origin) == 0 {
            return rect(window);
        }
    }
    RECT { left: origin.x, top: origin.y, right: origin.x + client.right, bottom: origin.y + client.bottom }
}

pub(crate) fn dpi(window: HWND) -> f64 {
    f64::from(unsafe { GetDpiForWindow(window) }.max(96)) / 96.0
}

pub(crate) fn monitor_scale(point: POINT) -> f64 {
    let monitor = unsafe { MonitorFromPoint(point, MONITOR_DEFAULTTONEAREST) };
    display_scale(monitor)
}

fn display_scale(monitor: HMONITOR) -> f64 {
    let mut x = 96;
    let mut y = 96;
    unsafe { GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &mut x, &mut y) };
    f64::from(x.max(96)) / 96.0
}

pub(crate) fn primary_held() -> bool {
    let key = if unsafe { GetSystemMetrics(SM_SWAPBUTTON) } != 0 { VK_RBUTTON } else { VK_LBUTTON };
    unsafe { GetAsyncKeyState(i32::from(key)) < 0 }
}

pub(crate) fn exposed(window: HWND) -> bool {
    let frame = rect(window);
    root(unsafe { WindowFromPoint(POINT { x: frame.left + 35, y: frame.top + 36 }) }) == window
}

pub(crate) fn focus_if_exposed(window: HWND) {
    if exposed(window) { unsafe { SetForegroundWindow(window) }; }
}

// Install after Wry so its synchronous MoveFocus runs outside the activation
// sequence. Otherwise switching between views can detach the IME from the
// caret (MicrosoftEdge/WebView2Feedback#5799, tauri-apps/wry#1924).
pub(crate) fn defer_webview_focus(window: HWND) {
    const WM_FORWARD_FOCUS: u32 = WM_APP + 1;

    unsafe extern "system" fn focus_proc(
        window: HWND, message: u32, wp: WPARAM, lp: LPARAM, _: usize, _: usize,
    ) -> LRESULT {
        unsafe {
            match message {
                WM_SETFOCUS if PostMessageW(window, WM_FORWARD_FOCUS, wp, lp) != 0 => 0,
                WM_FORWARD_FOCUS => {
                    // A click may already have focused a child or another note.
                    if GetFocus() != window { return 0; }
                    DefSubclassProc(window, WM_SETFOCUS, wp, lp)
                }
                _ => DefSubclassProc(window, message, wp, lp),
            }
        }
    }

    if unsafe { SetWindowSubclass(window, Some(focus_proc), 63, 0) } == 0 {
        eprintln!("无法延后 WebView 焦点切换，保留默认输入行为");
    }
}

fn class_of(window: HWND) -> String {
    let mut name = [0u16; 96];
    let size = unsafe { GetClassNameW(window, name.as_mut_ptr(), name.len() as i32) }.max(0);
    String::from_utf16_lossy(&name[..size as usize])
}

fn root(window: HWND) -> HWND {
    let parent = unsafe { GetAncestor(window, GA_ROOT) };
    if parent.is_null() { window } else { parent }
}

pub(crate) fn foreground_window() -> HWND {
    root(unsafe { GetForegroundWindow() })
}

fn shell() -> HWND {
    unsafe { GetShellWindow() }
}

fn is_desktop(window: HWND) -> bool {
    if window.is_null() {
        return false;
    }
    let shell = shell();
    if window == shell {
        return true;
    }
    if shell.is_null() || !matches!(class_of(window).as_str(), "WorkerW" | "Progman" | "SHELLDLL_DefView") {
        return false;
    }
    let mut owner = 0;
    let mut shell_process = 0;
    unsafe {
        GetWindowThreadProcessId(window, &mut owner);
        GetWindowThreadProcessId(shell, &mut shell_process);
    }
    owner != 0 && owner == shell_process
}

fn desktop_icons(window: HWND) -> bool {
    unsafe { !FindWindowExW(window, null_mut(), windows_sys::w!("SHELLDLL_DefView"), null()).is_null() }
}

fn desktop_surface() -> HWND {
    let shell = shell();
    if shell.is_null() || desktop_icons(shell) { return shell; }
    let mut worker = null_mut();
    loop {
        worker = unsafe { FindWindowExW(null_mut(), worker, windows_sys::w!("WorkerW"), null()) };
        if worker.is_null() { return shell; }
        if desktop_icons(worker) && unsafe { IsWindowVisible(worker) } != 0 && is_desktop(worker) { return worker; }
    }
}

thread_local! {
    static EVENT_CALLBACK: RefCell<Option<Box<dyn Fn()>>> = const { RefCell::new(None) };
}

unsafe extern "system" fn constrain_z_order(
    window: HWND, message: u32, wp: WPARAM, lp: LPARAM, _: usize, _: usize,
) -> LRESULT {
    if message == WM_WINDOWPOSCHANGING && lp != 0 {
        // Activation of an exposed note must not raise it past a normal application.
        let position = unsafe { &mut *(lp as *mut WINDOWPOS) };
        position.flags |= SWP_NOZORDER;
    }
    unsafe { DefSubclassProc(window, message, wp, lp) }
}

pub(crate) fn constrain_desktop_layer(window: HWND) {
    unsafe { SetWindowSubclass(window, Some(constrain_z_order), 62, 0) };
}

pub(crate) fn configure_note(window: HWND) {
    unsafe {
        let style = GetWindowLongPtrW(window, GWL_EXSTYLE);
        SetWindowLongPtrW(window, GWL_EXSTYLE, (style | WS_EX_TOOLWINDOW as isize) & !(WS_EX_APPWINDOW as isize));
        let square: u32 = 1;
        DwmSetWindowAttribute(window, DWMWA_WINDOW_CORNER_PREFERENCE as u32, (&raw const square).cast(), 4);
        let none: u32 = 0xffff_fffe;
        DwmSetWindowAttribute(window, DWMWA_BORDER_COLOR as u32, (&raw const none).cast(), 4);
    }
    constrain_desktop_layer(window);
}

pub(crate) fn position(window: HWND, frame: RECT) {
    let scale = dpi(window);
    let place = || unsafe {
        SetWindowPos(window, null_mut(), frame.left, frame.top, frame.right - frame.left,
            frame.bottom - frame.top, SWP_NOACTIVATE | SWP_NOZORDER);
    };
    place();
    // Windows can resize the window during WM_DPICHANGED. Reapply our physical bounds at the new scale.
    if dpi(window) != scale { place(); }
}

pub(crate) fn restore_window(window: HWND) {
    unsafe { if IsIconic(window) != 0 { ShowWindow(window, SW_SHOWNOACTIVATE); } }
}

pub(crate) fn move_window(window: HWND, left: i32, top: i32) {
    unsafe { SetWindowPos(window, null_mut(), left, top, 0, 0, SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOSIZE) };
}

fn same_layer(window: HWND, windows: &[HWND]) -> bool {
    windows.contains(&window) || windows.contains(&unsafe { GetAncestor(window, GA_ROOTOWNER) })
}

fn visible_normal_window(window: HWND) -> bool {
    unsafe {
        let style = GetWindowLongPtrW(window, GWL_EXSTYLE);
        let click_through_tool = (WS_EX_TOOLWINDOW | WS_EX_TRANSPARENT) as isize;
        if IsWindowVisible(window) == 0 || IsIconic(window) != 0 ||
            style & WS_EX_TOPMOST as isize != 0 || style & click_through_tool == click_through_tool || is_desktop(window) {
            return false;
        }
        let bounds = rect(window);
        if bounds.left >= bounds.right || bounds.top >= bounds.bottom ||
            MonitorFromRect(&bounds, MONITOR_DEFAULTTONULL).is_null() {
            return false;
        }
        let mut cloaked = 0u32;
        DwmGetWindowAttribute(window, DWMWA_CLOAKED as u32, (&raw mut cloaked).cast(), size_of::<u32>() as u32);
        cloaked == 0
    }
}

pub(crate) fn stack_desktop(windows: &[HWND]) {
    if windows.is_empty() { return; }
    let desktop = desktop_surface();
    if desktop.is_null() { return; }

    unsafe {
        let mut after = GetWindow(desktop, GW_HWNDPREV);
        // IME and other owned windows move with the note, so they cannot anchor it.
        while !after.is_null() && same_layer(after, windows) { after = GetWindow(after, GW_HWNDPREV); }
        if !after.is_null() && GetWindowLongPtrW(after, GWL_EXSTYLE) & WS_EX_TOPMOST as isize != 0 {
            after = HWND_TOP;
        }
        // Explorer can stay raised in the window list after an application is
        // shown. Use the visible windows, regardless of which one has focus.
        let mut window = GetWindow(desktop, GW_HWNDNEXT);
        while !window.is_null() {
            if !same_layer(window, windows) && visible_normal_window(window) { after = window; }
            window = GetWindow(window, GW_HWNDNEXT);
        }

        let flags = SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_NOOWNERZORDER | SWP_NOSENDCHANGING;
        for &window in windows {
            restore_window(window);
            if GetWindowLongPtrW(window, GWL_EXSTYLE) & WS_EX_TOPMOST as isize != 0 {
                SetWindowPos(window, HWND_NOTOPMOST, 0, 0, 0, 0, flags);
            }
            let hidden = IsWindowVisible(window) == 0;
            let mut previous = GetWindow(window, GW_HWNDPREV);
            while GetWindow(previous, GW_OWNER) == window { previous = GetWindow(previous, GW_HWNDPREV); }
            let at_top = after.is_null() && (previous.is_null() || GetWindowLongPtrW(previous, GWL_EXSTYLE) & WS_EX_TOPMOST as isize != 0);
            if hidden || (previous != after && !at_top) {
                if SetWindowPos(window, after, 0, 0, 0, 0, flags | SWP_SHOWWINDOW) == 0 {
                    SetWindowPos(window, HWND_BOTTOM, 0, 0, 0, 0, flags | SWP_SHOWWINDOW);
                    continue;
                }
            }
            after = window;
        }
    }
}

unsafe extern "system" fn window_event(
    _: HWINEVENTHOOK, _: u32, _: HWND, _: i32, _: i32, _: u32, _: u32,
) {
    EVENT_CALLBACK.with(|callback| {
        if let Some(send) = callback.borrow().as_ref() { send(); }
    });
}

pub(crate) struct Watcher(Vec<HWINEVENTHOOK>);

impl Watcher {
    pub(crate) fn start(notify: impl Fn() + 'static) -> Self {
        EVENT_CALLBACK.with(|callback| *callback.borrow_mut() = Some(Box::new(notify)));
        let hooks = [EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_MINIMIZEEND, EVENT_SYSTEM_DESKTOPSWITCH]
            .map(|event| unsafe { SetWinEventHook(event, event, null_mut(), Some(window_event), 0, 0, WINEVENT_OUTOFCONTEXT) });
        Self(hooks.into_iter().filter(|handle| !handle.is_null()).collect())
    }
}

impl Drop for Watcher {
    fn drop(&mut self) {
        for &hook in &self.0 {
            unsafe { UnhookWinEvent(hook) };
        }
        EVENT_CALLBACK.with(|callback| *callback.borrow_mut() = None);
    }
}

pub(crate) fn open_link(url: &str) {
    if !["https://", "http://", "mailto:"].iter().any(|prefix| url.starts_with(prefix)) { return; }
    shell_open(url);
}

pub(crate) fn shell_open(value: &str) {
    let wide: Vec<u16> = value.encode_utf16().chain([0]).collect();
    unsafe { ShellExecuteW(null_mut(), windows_sys::w!("open"), wide.as_ptr(), null(), null(), SW_SHOWNORMAL); }
}
