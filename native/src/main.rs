#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod app;
mod data_location;
mod frost;
mod platform;
mod store;

use app::{App, Event};
use data_location::DataLocation;
use global_hotkey::{GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState, hotkey::{Code, HotKey, Modifiers}};
use std::path::PathBuf;
use tao::{event::{Event as TaoEvent, WindowEvent}, event_loop::{ControlFlow, EventLoopBuilder}};
use tray_icon::{MouseButton, MouseButtonState, TrayIconEvent, menu::MenuEvent};

fn main() {
    if let Err(error) = start() {
        rfd::MessageDialog::new().set_title("MagTion 启动失败").set_description(format!("{error:#}")).show();
    }
}

fn start() -> anyhow::Result<()> {
    let executable = std::env::current_exe()?;
    let base = executable.parent().unwrap();
    let custom = std::env::args_os().skip(1).collect::<Vec<_>>();
    let override_dir = custom.windows(2).find(|args| args[0] == "--data-dir").map(|args| PathBuf::from(&args[1]));
    let default = custom.windows(2).find(|args| args[0] == "--default-data-dir").map(|args| PathBuf::from(&args[1]))
        .unwrap_or_else(|| base.join("data"));
    let location = DataLocation::new(default)?;
    let saved = if override_dir.is_none() { location.selected() } else { Ok(None) };
    let default_data_location = override_dir.is_none() && matches!(&saved, Ok(None));
    let (directory, warning) = match (override_dir, saved) {
        (Some(directory), _) => (directory, None),
        (None, Ok(Some(directory))) if directory.is_dir() => (directory, None),
        (None, Ok(Some(directory))) => (location.default.clone(), Some(format!("便签目录无法访问：{}。已打开默认目录，可以在设置中重新选择。", directory.display()))),
        (None, Err(error)) => (location.default.clone(), Some(format!("{error} 已打开默认目录，可以在设置中重新选择。"))),
        (None, Ok(None)) => (location.default.clone(), None),
    };
    let event_loop = EventLoopBuilder::<Event>::with_user_event().build();
    let proxy = event_loop.create_proxy();
    let tray_proxy = proxy.clone();
    TrayIconEvent::set_event_handler(Some(move |event| {
        if matches!(event, TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. }) {
            let _ = tray_proxy.send_event(Event::Tray);
        }
    }));
    let menu_proxy = proxy.clone();
    MenuEvent::set_event_handler(Some(move |event: MenuEvent| {
        let _ = menu_proxy.send_event(Event::Menu(event.id().as_ref().to_owned()));
    }));
    let hotkey_proxy = proxy.clone();
    GlobalHotKeyEvent::set_event_handler(Some(move |event: GlobalHotKeyEvent| {
        if event.state == HotKeyState::Pressed { let _ = hotkey_proxy.send_event(Event::New); }
    }));
    let hotkey = GlobalHotKeyManager::new().ok();
    let registered = hotkey.as_ref().is_some_and(|manager| manager.register(HotKey::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyN)).is_ok());
    let desktop_proxy = proxy.clone();
    let watcher = platform::Watcher::start(move || { let _ = desktop_proxy.send_event(Event::Desktop); });
    let mut app = App::new(base, directory.clone(), location, proxy.clone(), registered, default_data_location)?;
    let _ = proxy.send_event(Event::Desktop);
    for arg in &custom {
        if arg == "--open-library" { let _ = proxy.send_event(Event::Tray); }
    }
    if let Some(message) = warning {
        rfd::MessageDialog::new().set_title("MagTion 便签目录").set_description(&message).show();
    }
    let mut initialized = false;
    event_loop.run(move |event, target, flow| {
        let _resources = (&hotkey, &watcher);
        match event {
            TaoEvent::MainEventsCleared if !initialized => {
                initialized = true;
                if let Err(error) = app.open_notes(target) {
                    let _ = std::fs::write(directory.join("startup-error.log"), format!("{error:#}"));
                    rfd::MessageDialog::new().set_title("无法打开便签").set_description(format!("{error:#}")).show();
                }
            }
            TaoEvent::UserEvent(event) => match app.event(target, event) {
                Ok(true) => { app.finish(); *flow = ControlFlow::Exit; return; },
                Ok(false) => {}
                Err(error) => { rfd::MessageDialog::new().set_title("MagTion").set_description(error.to_string()).show(); }
            },
            TaoEvent::WindowEvent { window_id, event: WindowEvent::CloseRequested, .. } => app.close(window_id),
            TaoEvent::LoopDestroyed => { app.finish(); return; }
            _ => {}
        }
        *flow = ControlFlow::WaitUntil(app.tick());
    });
}

