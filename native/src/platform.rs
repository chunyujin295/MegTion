use std::{
    cell::{Cell, RefCell},
    mem::size_of,
    ptr::{null, null_mut},
};
use tao::{platform::windows::WindowExtWindows, window::Window};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM},
    Graphics::{Dwm::*, Gdi::*},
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

pub(crate) fn work_area(point: POINT) -> RECT {
    let monitor = unsafe { MonitorFromPoint(point, MONITOR_DEFAULTTONEAREST) };
    monitor_work(monitor)
}

pub(crate) fn window_work_area(window: HWND) -> RECT {
    let monitor = unsafe { MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST) };
    monitor_work(monitor)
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

fn class_of(window: HWND) -> String {
    let mut name = [0u16; 96];
    let size = unsafe { GetClassNameW(window, name.as_mut_ptr(), name.len() as i32) }.max(0);
    String::from_utf16_lossy(&name[..size as usize])
}

fn root(window: HWND) -> HWND {
    let parent = unsafe { GetAncestor(window, GA_ROOT) };
    if parent.is_null() { window } else { parent }
}

pub(crate) fn foreground() -> HWND {
    unsafe { GetForegroundWindow() }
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

fn anchor() -> HWND {
    let active = root(foreground());
    if is_desktop(active) { active } else { shell() }
}

thread_local! {
    static MOVING_LAYER: Cell<bool> = const { Cell::new(false) };
    static EVENT_CALLBACK: RefCell<Option<Box<dyn Fn()>>> = const { RefCell::new(None) };
}

unsafe extern "system" fn constrain_z_order(
    window: HWND, message: u32, wp: WPARAM, lp: LPARAM, _: usize, _: usize,
) -> LRESULT {
    if message == WM_WINDOWPOSCHANGING && lp != 0 && !MOVING_LAYER.with(Cell::get) {
        // Activation of an exposed note must not raise it past a normal application.
        let position = unsafe { &mut *(lp as *mut WINDOWPOS) };
        position.flags |= SWP_NOZORDER;
    }
    unsafe { DefSubclassProc(window, message, wp, lp) }
}

pub(crate) fn configure_note(window: HWND) {
    unsafe {
        let style = GetWindowLongPtrW(window, GWL_EXSTYLE);
        SetWindowLongPtrW(window, GWL_EXSTYLE, (style | WS_EX_TOOLWINDOW as isize) & !(WS_EX_APPWINDOW as isize));
        SetWindowSubclass(window, Some(constrain_z_order), 62, 0);
        let square: u32 = 1;
        DwmSetWindowAttribute(window, DWMWA_WINDOW_CORNER_PREFERENCE as u32, (&raw const square).cast(), 4);
        let none: u32 = 0xffff_fffe;
        DwmSetWindowAttribute(window, DWMWA_BORDER_COLOR as u32, (&raw const none).cast(), 4);
    }
}

pub(crate) fn position(window: HWND, frame: RECT) {
    unsafe {
        SetWindowPos(window, null_mut(), frame.left, frame.top, frame.right - frame.left,
            frame.bottom - frame.top, SWP_NOACTIVATE | SWP_NOZORDER);
    }
}

fn follows(window: HWND, after: HWND) -> bool {
    if after.is_null() {
        unsafe { GetWindow(window, GW_HWNDPREV).is_null() }
    } else {
        unsafe { GetWindow(after, GW_HWNDNEXT) == window }
    }
}

pub(crate) fn stack_desktop(windows: &[HWND]) {
    if windows.is_empty() {
        return;
    }
    let desktop = anchor();
    if desktop.is_null() {
        return;
    }
    let mut after = unsafe { GetWindow(desktop, GW_HWNDPREV) };
    while windows.contains(&after) {
        after = unsafe { GetWindow(after, GW_HWNDPREV) };
    }
    // Win+D can leave a displayed HWND below the raised Explorer surface. A
    // desktop-only band reset gives it a normal z slot again.
    let raised = is_desktop(root(foreground()));
    MOVING_LAYER.with(|guard| {
        guard.set(true);
        for &window in windows {
            let hidden = unsafe { IsWindowVisible(window) == 0 || IsIconic(window) != 0 };
            if hidden {
                unsafe { ShowWindow(window, SW_SHOWNOACTIVATE) };
            }
            if raised {
                let bounds = rect(window);
                let point = POINT { x: bounds.left + 28, y: bounds.top + 34 };
                let hit = root(unsafe { WindowFromPoint(point) });
                if hit != window && is_desktop(hit) {
                    unsafe {
                        SetWindowPos(window, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE);
                        SetWindowPos(window, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE);
                    }
                }
            }
            if hidden || !follows(window, after) {
                unsafe {
                    SetWindowPos(window, after, 0, 0, 0, 0, SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE);
                }
            }
            after = window;
        }
        guard.set(false);
    });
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
