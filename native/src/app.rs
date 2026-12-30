use crate::{data_location::{lock_directory, DataLocation}, frost::{CompositorContext, FrostBackdrop}, platform, store::{Bounds, Note, Store, ThemeMode}};
use anyhow::{Context, Result};
use include_dir::{Dir, include_dir};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    borrow::Cow,
    collections::{HashMap, HashSet},
    fs,
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use tao::{
    dpi::{LogicalSize, PhysicalPosition, PhysicalSize},
    event_loop::{EventLoopProxy, EventLoopWindowTarget},
    platform::windows::{IconExtWindows, WindowBuilderExtWindows, WindowExtWindows},
    window::{Icon as WindowIcon, Window, WindowBuilder, WindowId},
};
use tray_icon::{
    Icon, TrayIcon, TrayIconBuilder,
    menu::{Menu, MenuItem, PredefinedMenuItem},
};
use uuid::Uuid;
use windows_sys::Win32::Foundation::{HWND, POINT, RECT};
use wry::{NewWindowResponse, WebContext, WebView, WebViewBuilder, http::Response};

static ASSETS: Dir<'_> = include_dir!("$CARGO_MANIFEST_DIR/../dist");
const BRIDGE: &str = include_str!("../bridge.js");
const ORIGIN: &str = "http://magtion.localhost/";
const PAGE: &str = "magtion://localhost/index.html";
const APP_ICON_RESOURCE: u16 = 1;

#[derive(Debug, Deserialize)]
pub(crate) struct Message {
    id: Option<u64>,
    action: String,
    #[serde(default)]
    values: Value,
}

pub(crate) enum Event {
    Web(WindowId, Message),
    Menu(String),
    Tray,
    Desktop,
    New,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Role {
    Note(Uuid),
    Appearance { id: Uuid, confirm_delete: bool },
    Panel,
}

struct View {
    web: WebView,
    frost: Option<FrostBackdrop>,
    window: Window,
    role: Role,
    ready: bool,
}

impl View {
    fn send(&self, value: &Value) {
        let code = format!("window.__magtionDeliver({value})");
        if let Err(error) = self.web.evaluate_script(&code) {
            eprintln!("WebView message: {error}");
        }
    }

    fn update(&self, value: Value) {
        self.send(&json!({ "update": value }));
    }
}

struct Drag {
    window: WindowId,
    note: Uuid,
    edge: String,
    point: POINT,
    last: POINT,
    original: RECT,
    screen: RECT,
    min_width: i32,
    min_height: i32,
}

struct DataSwitch {
    id: Uuid,
    directory: PathBuf,
    use_default: bool,
    waiting: HashSet<WindowId>,
    deadline: Instant,
}

pub(crate) struct App {
    // The WebView controllers are dropped before their windows and shared profile.
    views: HashMap<WindowId, View>,
    order: Vec<Uuid>,
    panel: Option<WindowId>,
    inspector: Option<WindowId>,
    view: &'static str,
    store: Store,
    data_location: DataLocation,
    default_data_location: bool,
    data_switch: Option<DataSwitch>,
    _lock: fs::File,
    _tray: TrayIcon,
    window_icon: WindowIcon,
    taskbar_icon: WindowIcon,
    toggle_item: MenuItem,
    hotkey: bool,
    startup: bool,
    hidden: bool,
    save_by: Option<Instant>,
    restack_by: Instant,
    displays: Vec<platform::Display>,
    pending_focus: Option<Uuid>,
    drag: Option<Drag>,
    dragging_at: Instant,
    proxy: EventLoopProxy<Event>,
    context: WebContext,
    compositor: Option<CompositorContext>,
}

impl App {
    pub fn new(
        base: &Path,
        directory: PathBuf,
        data_location: DataLocation,
        proxy: EventLoopProxy<Event>,
        hotkey: bool,
        default_data_location: bool,
    ) -> Result<Self> {
        let lock = lock_directory(&directory)?;
        let context = WebContext::new(Some(directory.join("runtime-v3")));
        let mut store = Store::open(directory.clone())?;
        if store.first_run && store.notes.is_empty() && default_data_location {
            let parent = base.parent().unwrap_or(base);
            for name in [
                "MagTion-0.7.0-win-x64",
                "MagTion-0.6.0-win-x64", "MagTion-0.5.0-win-x64", "MagTion-0.4.0-win-x64",
                "MagTion-0.3.0-win-x64", "MagTion-0.2.0-win-x64", "MagTion-0.1.0-win-x64",
            ] {
                let source = parent.join(name).join("data");
                if source.join("state.json").exists() && store.import_library(&source).is_ok() { break; }
            }
        }
        if store.notes.is_empty() && store.first_run {
            store.add("随手记".into(),
                "## 写点什么\n\n点击正文就能输入 **Markdown**。右键可以查看源码，右键点击表格可以调整行列数。".into(),
                default_bounds(0));
        }
        store.flush()?;

        let icon = Icon::from_resource(APP_ICON_RESOURCE, None)?;
        let window_icon = WindowIcon::from_resource(APP_ICON_RESOURCE, Some(PhysicalSize::new(24, 24)))?;
        let taskbar_icon = WindowIcon::from_resource(APP_ICON_RESOURCE, Some(PhysicalSize::new(48, 48)))?;
        let menu = Menu::new();
        let add = MenuItem::with_id("new", "新建便签", true, None);
        let list = MenuItem::with_id("library", "所有便签", true, None);
        let import = MenuItem::with_id("import", "导入 Markdown…", true, None);
        let toggle_item = MenuItem::with_id("toggle", "暂时隐藏全部", true, None);
        let settings = MenuItem::with_id("settings", "设置", true, None);
        let quit = MenuItem::with_id("quit", "退出 MagTion", true, None);
        menu.append_items(&[&add, &list, &import, &toggle_item, &PredefinedMenuItem::separator(), &settings, &quit])?;
        let tray = TrayIconBuilder::new()
            .with_tooltip("MagTion 桌面便签").with_icon(icon).with_menu(Box::new(menu))
            .with_menu_on_left_click(false).build()?;
        let now = Instant::now();
        Ok(Self {
            views: HashMap::new(), order: vec![], panel: None, inspector: None, view: "library",
            store, data_location, default_data_location, data_switch: None, _lock: lock, _tray: tray, window_icon, taskbar_icon, toggle_item, hotkey, startup: startup_enabled(),
            hidden: false, save_by: None, restack_by: now, displays: platform::displays().unwrap_or_default(),
            pending_focus: None, drag: None,
            dragging_at: now, proxy, context, compositor: None,
        })
    }

    fn window_builder(&self, title: impl Into<String>) -> WindowBuilder {
        WindowBuilder::new().with_title(title).with_decorations(false).with_visible(false)
            .with_window_icon(Some(self.window_icon.clone()))
            .with_taskbar_icon(Some(self.taskbar_icon.clone()))
    }

    pub fn open_notes(&mut self, target: &EventLoopWindowTarget<Event>) -> Result<()> {
        if self.hidden { return Ok(()); }
        let visible = self.store.notes.iter().filter(|note| note.visible()).map(|note| note.id).collect::<Vec<_>>();
        for id in visible {
            if self.note_window(id).is_some() { continue; }
            let note = self.store.get(id).unwrap();
            let bounds = note.bounds.unwrap_or_else(|| default_bounds(self.order.len()));
            let bounds = fit(bounds).unwrap_or(bounds);
            let folded = note.folded;
            let scale = note.appearance.text_scale;
            let window = self.window_builder(note.label()).with_resizable(false)
                .with_undecorated_shadow(false)
                .with_transparent(true).with_no_redirection_bitmap(true).with_focused(false).with_skip_taskbar(true)
                .with_window_classname("MagTionDesktopCard")
                .with_inner_size(PhysicalSize::new(bounds.width, bounds.height))
                .with_position(PhysicalPosition::new(bounds.x, bounds.y)).build(target)?;
            let hwnd = platform::hwnd(&window);
            platform::configure_note(hwnd);
            platform::position(hwnd, note_frame(bounds, folded, scale));
            self.add_view(window, Role::Note(id), true)?;
            self.store.get_mut(id).unwrap().bounds = Some(bounds);
            self.order.push(id);
        }
        Ok(())
    }

    fn add_view(&mut self, window: Window, role: Role, transparent: bool) -> Result<WindowId> {
        let id = window.id();
        let proxy = self.proxy.clone();
        let web = WebViewBuilder::new_with_web_context(&mut self.context)
            .with_transparent(transparent)
            .with_focused(false)
            .with_initialization_script(BRIDGE)
            .with_custom_protocol("magtion".into(), |_, request| {
                let path = request.uri().path().trim_start_matches('/');
                if let Some(file) = ASSETS.get_file(path) {
                    let mime = match path.rsplit('.').next() {
                        Some("html") => "text/html; charset=utf-8",
                        Some("js") => "application/javascript; charset=utf-8",
                        Some("css") => "text/css; charset=utf-8",
                        Some("svg") => "image/svg+xml",
                        Some("ico") => "image/x-icon",
                        _ => "application/octet-stream",
                    };
                    Response::builder().header("Content-Type", mime).body(Cow::Borrowed(file.contents())).unwrap()
                } else {
                    Response::builder().status(404).body(Cow::Borrowed(&[][..])).unwrap()
                }
            })
            .with_navigation_handler(|url| url == PAGE || url == format!("{ORIGIN}index.html"))
            .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
            .with_ipc_handler(move |request| {
                if !matches!(request.uri().host(), Some("magtion.localhost" | "localhost")) { return; }
                if let Ok(message) = serde_json::from_str(request.body()) {
                    let _ = proxy.send_event(Event::Web(id, message));
                }
            })
            .with_url(PAGE).build(&window)?;
        platform::defer_webview_focus(platform::hwnd(&window));
        self.views.insert(id, View { web, frost: None, window, role, ready: false });
        Ok(id)
    }

    pub fn open_panel(&mut self, target: &EventLoopWindowTarget<Event>, tab: &'static str) -> Result<()> {
        self.close_inspector();
        self.view = tab;
        if let Some(id) = self.panel {
            if let Some(view) = self.views.get(&id) {
                view.update(json!({ "view": tab, "library": self.library(), "preferences": self.store.preferences }));
                if view.ready { view.window.set_visible(true); view.window.set_focus(); }
                return Ok(());
            }
        }
        let window = self.window_builder("MagTion").with_window_classname("MagTionLibrary")
            .with_inner_size(LogicalSize::new(620, 550)).with_min_inner_size(LogicalSize::new(395, 415)).build(target)?;
        self.panel = Some(self.add_view(window, Role::Panel, false)?);
        Ok(())
    }

    fn open_inspector(&mut self, target: &EventLoopWindowTarget<Event>, id: Uuid, confirm_delete: bool) -> Result<()> {
        if !confirm_delete && self.inspector.and_then(|key| self.views.get(&key))
            .is_some_and(|view| matches!(view.role, Role::Appearance { id: owner, .. } if owner == id))
        {
            self.close_inspector();
            return Ok(());
        }
        self.close_inspector();
        let Some(card) = self.note_window(id).and_then(|key| self.views.get(&key)) else { return Ok(()); };
        let hwnd = platform::hwnd(&card.window);
        let bounds = platform::rect(hwnd);
        let screen = platform::window_work_area(hwnd);
        let dpi = platform::dpi(hwnd);
        let w = (266.0 * dpi) as i32;
        let h = ((388.0 * dpi) as i32).min(screen.bottom - screen.top);
        let x = (bounds.right - w).clamp(screen.left, (screen.right - w).max(screen.left));
        let y = (bounds.top + (48.0 * dpi) as i32).clamp(screen.top, screen.bottom - h);
        let window = self.window_builder("便签外观")
            .with_skip_taskbar(true).with_resizable(false).with_owner_window(card.window.hwnd())
            .with_position(PhysicalPosition::new(x, y)).with_inner_size(PhysicalSize::new(w, h)).build(target)?;
        platform::constrain_desktop_layer(platform::hwnd(&window));
        self.inspector = Some(self.add_view(window, Role::Appearance { id, confirm_delete }, false)?);
        Ok(())
    }

    fn close_inspector(&mut self) {
        if let Some(id) = self.inspector.take() { self.views.remove(&id); }
    }

    pub fn close(&mut self, id: WindowId) {
        if self.data_switch.is_some() { return; }
        let Some(view) = self.views.get(&id) else { return; };
        match view.role {
            Role::Panel => view.window.set_visible(false),
            Role::Appearance { .. } => self.close_inspector(),
            Role::Note(note) => self.hide_note(note, false),
        }
    }

    pub fn event(&mut self, target: &EventLoopWindowTarget<Event>, event: Event) -> Result<bool> {
        if self.data_switch.is_some() && !matches!(&event, Event::Desktop | Event::Web(..)) { return Ok(false); }
        match event {
            Event::Desktop => self.restack(),
            Event::Tray => self.open_panel(target, "library")?,
            Event::New => {
                let active = platform::foreground_window();
                let anchor = self.views.values().find_map(|view| match view.role {
                    Role::Note(id) | Role::Appearance { id, .. } if platform::hwnd(&view.window) == active => Some(id),
                    _ => None,
                });
                self.new_note(target, anchor)?;
            }
            Event::Menu(menu) => match menu.as_str() {
                "new" => self.new_note(target, None)?,
                "library" => self.open_panel(target, "library")?,
                "settings" => self.open_panel(target, "settings")?,
                "import" => { self.import_markdown(target)?; }
                "quit" => return Ok(true),
                "toggle" => {
                    self.hidden = !self.hidden;
                    self.toggle_item.set_text(if self.hidden { "恢复显示便签" } else { "暂时隐藏全部" });
                    if self.hidden {
                        self.close_inspector();
                        for view in self.views.values() {
                            if matches!(view.role, Role::Note(_)) {
                                view.window.set_visible(false);
                                if let Some(back) = &view.frost { back.window.set_visible(false); }
                            }
                        }
                    } else { self.open_notes(target)?; self.restack(); }
                }
                _ => {}
            },
            Event::Web(id, message) => {
                let Some(role) = self.views.get(&id).map(|view| view.role) else { return Ok(false); };
                let answer = self.command(target, id, role, &message.action, message.values);
                if let Some(request) = message.id {
                    if let Some(view) = self.views.get(&id) {
                        view.send(&match answer {
                            Ok(value) => json!({ "id": request, "result": value }),
                            Err(error) => json!({ "id": request, "error": error.to_string() }),
                        });
                    }
                } else if let Err(error) = answer { eprintln!("{error:#}"); }
            }
        }
        Ok(false)
    }

    fn command(
        &mut self, target: &EventLoopWindowTarget<Event>, key: WindowId, role: Role,
        action: &str, values: Value,
    ) -> Result<Value> {
        if action == "init" {
            return Ok(match role {
                Role::Note(id) => json!({ "kind": "note", "note": self.store.get(id), "noteFont": self.store.preferences.note_font, "theme": self.store.preferences.theme }),
                Role::Appearance { id, confirm_delete } => json!({
                    "kind": "appearance", "note": self.store.get(id), "confirmDelete": confirm_delete, "theme": self.store.preferences.theme,
                }),
                Role::Panel => json!({
                    "kind": "panel", "view": self.view, "library": self.library(), "preferences": self.store.preferences,
                    "startup": self.startup, "startupAvailable": true, "dataDir": self.store.directory,
                    "canChangeDataDir": true, "defaultDataDir": self.default_data_location,
                    "dataSwitching": self.data_switch.is_some(),
                    "activeHotkey": self.hotkey, "fontFamilies": platform::font_families(),
                }),
            });
        }
        if action == "ready" {
            self.views.get_mut(&key).unwrap().ready = true;
            self.views[&key].update(json!({ "theme": self.store.preferences.theme }));
            if let Role::Note(id) = role {
                if let Some(change) = &mut self.data_switch {
                    change.waiting.insert(key);
                    self.views[&key].update(json!({ "prepareDataSwitch": change.id }));
                }
                self.views[&key].update(json!({ "noteFont": self.store.preferences.note_font }));
                if let Err(error) = self.sync_frost(target, id) { eprintln!("实时磨砂：{error:#}"); }
                self.restack();
            } else if matches!(role, Role::Appearance { .. }) {
                self.restack();
                platform::focus_if_exposed(platform::hwnd(&self.views[&key].window));
            } else {
                let view = self.views.get(&key).unwrap();
                view.window.set_visible(true);
                view.window.set_focus();
            }
            return Ok(Value::Null);
        }
        if action == "data-switch-ready" {
            if let Some(change) = &mut self.data_switch {
                if values.as_str().and_then(|id| Uuid::parse_str(id).ok()) == Some(change.id) &&
                    change.waiting.remove(&key) && change.waiting.is_empty() {
                    self.finish_data_switch(target);
                }
            }
            return Ok(Value::Null);
        }
        if self.data_switch.is_some() && !matches!(action, "title" | "body") { return Ok(Value::Null); }
        if action == "close" { self.close(key); return Ok(Value::Null); }
        if action == "open-link" {
            if let Some(link) = values.as_str() { platform::open_link(link); }
            return Ok(Value::Null);
        }

        match role {
            Role::Note(id) => match action {
                "title" => {
                    let note = self.store.get_mut(id).unwrap();
                    if let Some(title) = values.as_str() {
                        note.title = title.chars().take(120).collect();
                        self.views[&key].window.set_title(note.label());
                        self.changed(None);
                        self.refresh_panel();
                    }
                }
                "body" => if let Some(body) = values.as_str() {
                    self.store.get_mut(id).unwrap().body = body.to_owned();
                    self.changed(Some(id));
                    self.refresh_panel();
                },
                "fold" => self.toggle_fold(id)?,
                "hide" => self.hide_note(id, false),
                "export" => self.export_markdown(id)?,
                "trash" => self.finish_trash_note(id, values.as_bool()),
                "appearance" => self.open_inspector(target, id, values["confirmDelete"] == true)?,
                "new" => self.new_note(target, Some(id))?,
                "paste" => return Ok(json!(platform::clipboard_text(platform::hwnd(&self.views[&key].window)))),
                "drag" => self.drag_call(key, id, &values),
                _ => {}
            },
            Role::Appearance { id, .. } => match action {
                "style" => {
                    self.store.get_mut(id).unwrap().appearance.apply(&values);
                    self.changed(None);
                    if let Some(window) = self.note_window(id) {
                        let note = self.store.get(id).unwrap();
                        self.views[&window].update(json!({ "appearance": note.appearance }));
                        if note.folded { self.size_note(id); }
                    }
                    self.sync_frost(target, id)?;
                    self.restack();
                    self.refresh_panel();
                }
                "hide" => self.hide_note(id, false),
                "trash-status" => return Ok(json!(self.store.get(id).map(Note::is_blank))),
                "trash-confirm" => if let Some(blank) = values.as_bool() {
                    self.trash_note(id, Some(blank));
                    return Ok(json!(true));
                },
                "export" => self.export_markdown(id)?,
                "new" => self.new_note(target, Some(id))?,
                _ => {}
            },
            Role::Panel => {
                let selected = values["id"].as_str().and_then(|id| Uuid::parse_str(id).ok());
                match action {
                    "new" => self.new_note(target, None)?,
                    "import" => { self.import_markdown(target)?; }
                    "export" => if let Some(id) = selected { self.export_markdown(id)?; },
                    "locate" => if let Some(id) = selected { self.locate(target, id)?; },
                    "trash" => if let Some(id) = selected { self.trash_note(id, None); },
                    "restore" => if let Some(note) = selected.and_then(|id| self.store.get_mut(id)) {
                        note.archived = false;
                        self.open_notes(target)?;
                        self.changed(None);
                        self.refresh_panel();
                    },
                    "preferences" => {
                        self.store.preferences.appearance.apply(&values["appearance"]);
                        if let Some(snap) = values["snap"].as_bool() { self.store.preferences.snap = snap; }
                        if let Some(font) = values["noteFont"].as_str().map(str::trim).filter(|font| *font != self.store.preferences.note_font) {
                            self.store.preferences.note_font = font.to_owned();
                            self.update_note_font();
                        }
                        if let Ok(theme) = serde_json::from_value::<ThemeMode>(values["theme"].clone()) {
                            if self.store.preferences.theme != theme {
                                self.store.preferences.theme = theme;
                                self.update_theme();
                            }
                        }
                        self.changed(None);
                    }
                    "startup" => if let Some(startup) = values.as_bool() {
                        set_startup(startup)?;
                        self.startup = startup;
                    },
                    "open-data" => platform::shell_open(&self.store.directory.to_string_lossy()),
                    "change-data-dir" => if let Some(path) = rfd::FileDialog::new()
                        .set_title("选择便签数据目录").set_directory(&self.store.directory).pick_folder() {
                        self.begin_data_switch(target, path, false);
                    },
                    "reset-data-dir" => self.begin_data_switch(target, self.data_location.default.clone(), true),
                    "import-old" => if let Some(path) = rfd::FileDialog::new().set_title("选择旧版程序的 data 目录").pick_folder() {
                        let count = self.store.import_library(&path)?;
                        self.open_notes(target)?;
                        self.update_note_font();
                        self.update_theme();
                        self.changed(None);
                        self.refresh_panel();
                        return Ok(json!({ "message": format!("已导入 {count} 张便签") }));
                    },
                    _ => {}
                }
            }
        }
        Ok(Value::Null)
    }

    fn new_note(&mut self, target: &EventLoopWindowTarget<Event>, anchor: Option<Uuid>) -> Result<()> {
        let anchor = anchor.and_then(|id| self.note_window(id))
            .map(|key| platform::rect(platform::hwnd(&self.views[&key].window)));
        self.close_inspector();
        let id = self.store.add(String::new(), String::new(), new_note_bounds(anchor));
        self.pending_focus = Some(id);
        self.locate(target, id)?;
        self.refresh_panel();
        Ok(())
    }

    fn locate(&mut self, target: &EventLoopWindowTarget<Event>, id: Uuid) -> Result<()> {
        let Some(note) = self.store.get_mut(id) else { return Ok(()); };
        if note.archived { return Ok(()); }
        note.hidden = false;
        self.hidden = false;
        self.toggle_item.set_text("暂时隐藏全部");
        if let Some(panel) = self.panel.and_then(|key| self.views.get(&key)) { panel.window.set_visible(false); }
        self.open_notes(target)?;
        self.restack();
        self.changed(None);
        Ok(())
    }

    fn trash_note(&mut self, id: Uuid, expected_blank: Option<bool>) {
        let view = self.note_window(id).and_then(|key| self.views.get(&key)).filter(|view| view.ready);
        if let Some(view) = view { view.update(json!({ "trashRequested": true, "expectedBlank": expected_blank })); }
        else { self.finish_trash_note(id, expected_blank); }
    }

    fn finish_trash_note(&mut self, id: Uuid, expected_blank: Option<bool>) {
        let Some(note) = self.store.get(id) else { return; };
        let blank = note.is_blank();
        if expected_blank.is_some_and(|expected| expected != blank) {
            if let Some(view) = self.inspector.and_then(|key| self.views.get(&key))
                .filter(|view| matches!(view.role, Role::Appearance { id: owner, .. } if owner == id))
            {
                view.update(json!({ "trashStatus": blank }));
            }
            return;
        }
        self.hide_note(id, true);
    }

    fn hide_note(&mut self, id: Uuid, archived: bool) {
        if archived { self.store.trash(id); }
        else if let Some(note) = self.store.get_mut(id) { note.hidden = true; }
        self.close_inspector();
        if let Some(window) = self.note_window(id) { self.views.remove(&window); }
        self.order.retain(|&item| item != id);
        if self.pending_focus == Some(id) { self.pending_focus = None; }
        self.changed(None);
        self.refresh_panel();
    }

    fn note_window(&self, id: Uuid) -> Option<WindowId> {
        self.views.iter().find_map(|(window, view)| (view.role == Role::Note(id)).then_some(*window))
    }

    fn toggle_fold(&mut self, id: Uuid) -> Result<()> {
        self.close_inspector();
        let note = self.store.get_mut(id).context("便签已关闭")?;
        note.folded = !note.folded;
        if let Some(window) = self.note_window(id) {
            self.views[&window].update(json!({ "note": self.store.get(id) }));
        }
        self.size_note(id);
        self.changed(None);
        self.refresh_panel();
        Ok(())
    }

    fn size_note(&self, id: Uuid) {
        if let Some(window) = self.note_window(id) {
            let note = self.store.get(id).unwrap();
            let view = &self.views[&window];
            let hwnd = platform::hwnd(&view.window);
            platform::position(hwnd, note_frame(note.bounds.unwrap(), note.folded, note.appearance.text_scale));
            self.align_frost(window);
        }
    }

    fn sync_frost(&mut self, target: &EventLoopWindowTarget<Event>, id: Uuid) -> Result<()> {
        let Some(key) = self.note_window(id) else { return Ok(()); };
        let glass = self.store.get(id).unwrap().appearance.glass();
        let view = self.views.get_mut(&key).unwrap();
        if glass && view.frost.is_none() {
            let window = WindowBuilder::new().with_title("MagTion")
                .with_visible(false).with_focused(false).with_focusable(false)
                .with_skip_taskbar(true).with_no_redirection_bitmap(true).with_decorations(false)
                .with_undecorated_shadow(false)
                .with_window_classname("MagTionFrostBacking").build(target)?;
            let hwnd = platform::hwnd(&window);
            platform::configure_note(hwnd);
            if self.compositor.is_none() { self.compositor = Some(CompositorContext::new()?); }
            view.frost = Some(self.compositor.as_ref().unwrap().attach(window)?);
        } else if !glass {
            view.frost = None;
        }
        self.align_frost(key);
        Ok(())
    }

    fn align_frost(&self, id: WindowId) {
        let view = &self.views[&id];
        let Some(back) = &view.frost else { return; };
        let rect = platform::client_rect(platform::hwnd(&view.window));
        platform::position(platform::hwnd(&back.window), rect);
        back.resize(rect.right - rect.left, rect.bottom - rect.top);
    }

    fn recover_offscreen_notes(&mut self) {
        let Some(displays) = platform::displays() else { return; };
        let Some(primary) = displays.iter().find(|display| display.primary) else { return; };
        let mut bounds_changed = false;
        for (&key, view) in &self.views {
            let Role::Note(id) = view.role else { continue; };
            let note = self.store.get_mut(id).unwrap();
            let saved = note.bounds.unwrap();
            let hwnd = platform::hwnd(&view.window);

            let disconnected = self.displays.iter().find(|display| display.contains(saved.x, saved.y))
                .filter(|source| !displays.iter().any(|display| display.device == source.device));
            let dragging = self.drag.as_ref().is_some_and(|drag| drag.window == key);
            let bounds = if let Some(source) = disconnected {
                if dragging { self.drag = None; }
                relocate_note(saved, source, primary)
            } else {
                if dragging { continue; }
                let on_display = platform::window_on_display(hwnd);
                if on_display && platform::point_on_display(saved.x, saved.y) { continue; }

                let mut preferred = saved;
                if on_display {
                    let frame = platform::rect(hwnd);
                    if platform::point_on_display(frame.left, frame.top) {
                        preferred.x = frame.left;
                        preferred.y = frame.top;
                    }
                }
                let Some(bounds) = fit(preferred) else { continue; };
                bounds
            };
            note.bounds = Some(bounds);
            platform::restore_window(hwnd);
            if let Some(back) = &view.frost { platform::restore_window(platform::hwnd(&back.window)); }
            self.size_note(id);
            bounds_changed |= saved != bounds;
        }
        self.displays = displays;
        if bounds_changed { self.changed(None); }
    }

    pub fn restack(&mut self) {
        self.restack_by = Instant::now() + Duration::from_millis(290);
        if self.hidden { return; }
        self.recover_offscreen_notes();
        let mut stack: Vec<HWND> = vec![];
        if let Some(id) = self.inspector {
            if let Some(view) = self.views.get(&id).filter(|view| view.ready) { stack.push(platform::hwnd(&view.window)); }
        }
        for id in self.order.iter().rev() {
            let Some(view) = self.note_window(*id).and_then(|key| self.views.get(&key)).filter(|view| view.ready) else { continue; };
            stack.push(platform::hwnd(&view.window));
            if let Some(back) = &view.frost { stack.push(platform::hwnd(&back.window)); }
        }
        platform::stack_desktop(&stack);
        if let Some(id) = self.pending_focus {
            if let Some(view) = self.note_window(id).and_then(|key| self.views.get(&key)).filter(|view| view.ready) {
                if platform::exposed(platform::hwnd(&view.window)) {
                    view.window.set_focus();
                    view.update(json!({ "focusTitle": true }));
                    self.pending_focus = None;
                }
            }
        }
    }

    fn drag_call(&mut self, key: WindowId, id: Uuid, payload: &Value) {
        match payload["phase"].as_str().unwrap_or_default() {
            "start" => {
                if self.drag.is_some() { return; }
                let edge = payload["edge"].as_str().unwrap_or_default();
                if !matches!(edge, "move" | "n" | "s" | "e" | "w" | "nw" | "ne" | "sw" | "se") { return; }
                if edge != "move" && self.store.get(id).unwrap().folded { return; }
                self.close_inspector();
                let hwnd = platform::hwnd(&self.views[&key].window);
                let point = platform::cursor();
                let dpi = platform::dpi(hwnd);
                self.drag = Some(Drag { window: key, note: id, edge: edge.to_owned(), last: point, point,
                    original: platform::rect(hwnd), screen: platform::window_work_area(hwnd),
                    min_width: (184.0 * dpi) as i32, min_height: (104.0 * dpi) as i32 });
                self.dragging_at = Instant::now() + Duration::from_millis(12);
            }
            "end" => if self.drag.as_ref().is_some_and(|drag| drag.window == key) {
                self.move_drag();
                self.finish_drag();
            },
            _ => {}
        }
    }

    fn move_drag(&mut self) {
        let Some(drag) = self.drag.as_mut() else { return; };
        self.dragging_at = Instant::now() + Duration::from_millis(12);
        let cursor = platform::cursor();
        if cursor.x == drag.last.x && cursor.y == drag.last.y { return; }
        drag.last = cursor;
        let key = drag.window;
        let Some(view) = self.views.get(&key) else { return; };
        let hwnd = platform::hwnd(&view.window);
        let (dx, dy) = (cursor.x - drag.point.x, cursor.y - drag.point.y);
        let mut frame = drag.original;
        if drag.edge == "move" {
            let current = platform::rect(hwnd);
            let width = current.right - current.left;
            let height = current.bottom - current.top;
            let work = platform::work_area(cursor);
            let left = (frame.left + dx).clamp(work.left, (work.right - width).max(work.left));
            let top = (frame.top + dy).clamp(work.top, (work.bottom - height).max(work.top));
            platform::move_window(hwnd, left, top);
        } else {
            if drag.edge.contains('w') { frame.left = (frame.left + dx).max(drag.screen.left).min(frame.right - drag.min_width); }
            if drag.edge.contains('e') { frame.right = (frame.right + dx).min(drag.screen.right).max(frame.left + drag.min_width); }
            if drag.edge.contains('n') { frame.top = (frame.top + dy).max(drag.screen.top).min(frame.bottom - drag.min_height); }
            if drag.edge.contains('s') { frame.bottom = (frame.bottom + dy).min(drag.screen.bottom).max(frame.top + drag.min_height); }
            platform::position(hwnd, frame);
        }
        self.align_frost(key);
    }

    fn finish_drag(&mut self) {
        let Some(drag) = self.drag.take() else { return; };
        let Some(view) = self.views.get(&drag.window) else { return; };
        let hwnd = platform::hwnd(&view.window);
        let mut rect = platform::rect(hwnd);
        if drag.edge == "move" && self.store.preferences.snap {
            let work = platform::window_work_area(hwnd);
            let width = rect.right - rect.left;
            let height = rect.bottom - rect.top;
            rect.left = ((rect.left as f64 / 8.0).round() as i32 * 8).clamp(work.left, (work.right - width).max(work.left));
            rect.top = ((rect.top as f64 / 8.0).round() as i32 * 8).clamp(work.top, (work.bottom - height).max(work.top));
            platform::move_window(hwnd, rect.left, rect.top);
            rect = platform::rect(hwnd);
            self.align_frost(drag.window);
        }
        if let Some(note) = self.store.get_mut(drag.note) {
            let mut bounds = from_rect(rect);
            if note.folded { bounds.height = note.bounds.unwrap().height; }
            note.bounds = Some(bounds);
            self.changed(None);
        }
    }

    fn library(&self) -> Value {
        let rows = self.store.notes.iter().rev().map(|note| json!({
            "id": note.id, "title": note.label(), "preview": note.body, "hidden": note.hidden, "folded": note.folded,
            "archived": note.archived, "color": note.appearance.color,
        })).collect::<Vec<_>>();
        json!(rows)
    }

    fn refresh_panel(&self) {
        if let Some(view) = self.panel.and_then(|id| self.views.get(&id)) {
            if view.ready && view.window.is_visible() {
                view.update(json!({ "library": self.library(), "preferences": self.store.preferences }));
            }
        }
    }

    fn report_data_switch(&self, message: String) {
        if let Some(view) = self.panel.and_then(|key| self.views.get(&key)) {
            view.update(json!({ "library": self.library(), "preferences": self.store.preferences,
                "dataDir": self.store.directory, "defaultDataDir": self.default_data_location,
                "dataSwitching": self.data_switch.is_some(), "dataMessage": message
            }));
        }
    }

    fn begin_data_switch(&mut self, target: &EventLoopWindowTarget<Event>, directory: PathBuf, use_default: bool) {
        if same_directory(&directory, &self.store.directory) {
            let result = self.data_location.save((!use_default).then_some(directory.as_path()));
            if result.is_ok() { self.default_data_location = use_default; }
            self.report_data_switch(match result {
                Ok(()) => "已使用此便签目录。".into(),
                Err(error) => format!("{error:#}"),
            });
            return;
        }
        let id = Uuid::new_v4();
        let waiting: HashSet<_> = self.views.iter().filter_map(|(&key, view)|
            (view.ready && matches!(view.role, Role::Note(_))).then_some(key)).collect();
        let empty = waiting.is_empty();
        for &key in &waiting { self.views[&key].update(json!({ "prepareDataSwitch": id })); }
        self.data_switch = Some(DataSwitch { id, directory, use_default, waiting, deadline: Instant::now() + Duration::from_secs(8) });
        if empty { self.finish_data_switch(target); }
        else { self.report_data_switch("正在保存便签…".into()); }
    }

    fn finish_data_switch(&mut self, target: &EventLoopWindowTarget<Event>) {
        let Some(change) = self.data_switch.take() else { return; };
        let result = self.switch_store(target, change.directory, change.use_default);
        if result.is_err() { self.resume_editing(); }
        self.report_data_switch(match result {
            Ok(true) => "已切换到已有便签目录。".into(),
            Ok(false) => "便签与回收站已迁移到新目录。".into(),
            Err(error) => format!("{error:#}"),
        });
    }

    fn switch_store(&mut self, target: &EventLoopWindowTarget<Event>, directory: PathBuf, use_default: bool) -> Result<bool> {
        let lock = lock_directory(&directory)?;
        let existing = Store::has_library(&directory)?;
        self.finish_drag();
        self.store.sync()?;
        if !existing { self.store.copy_to(&directory)?; }
        let store = Store::open(directory.clone()).context("无法打开选定的便签目录。")?;
        self.data_location.save((!use_default).then_some(directory.as_path()))?;

        self.close_inspector();
        self.views.retain(|_, view| view.role == Role::Panel);
        self.order.clear();
        self.pending_focus = None;
        self.save_by = None;
        self.store = store;
        self._lock = lock;
        self.default_data_location = use_default;
        self.open_notes(target).context("已切换目录，但部分桌面便签无法打开。")?;
        self.restack();
        Ok(existing)
    }

    fn resume_editing(&self) {
        for view in self.views.values().filter(|view| matches!(view.role, Role::Note(_))) {
            view.update(json!({ "resumeAfterDataSwitch": true }));
        }
    }

    fn update_note_font(&self) {
        let update = json!({ "noteFont": self.store.preferences.note_font });
        for view in self.views.values().filter(|view| view.ready && matches!(view.role, Role::Note(_))) {
            view.update(update.clone());
        }
    }

    fn update_theme(&self) {
        let update = json!({ "theme": self.store.preferences.theme });
        for view in self.views.values().filter(|view| view.ready) {
            view.update(update.clone());
        }
    }

    fn import_markdown(&mut self, target: &EventLoopWindowTarget<Event>) -> Result<()> {
        let Some(files) = rfd::FileDialog::new().set_title("导入 Markdown")
            .add_filter("Markdown", &["md", "markdown", "mdown"]).pick_files() else { return Ok(()); };
        let mut errors = Vec::new();
        for file in files {
            match read_markdown(&file) {
                Ok(body) => {
                    let title = file.file_stem().unwrap_or_default().to_string_lossy().into_owned();
                    self.store.add(title, body, default_bounds(self.store.notes.len()));
                }
                Err(error) => errors.push(format!("{}：{}", file.display(), error)),
            }
        }
        self.open_notes(target)?;
        self.changed(None);
        self.refresh_panel();
        if !errors.is_empty() { anyhow::bail!(errors.join("\n")); }
        Ok(())
    }

    fn export_markdown(&self, id: Uuid) -> Result<()> {
        let Some(note) = self.store.get(id) else { return Ok(()); };
        let mut name = note.label().chars().map(|c| if "<>:\"/\\|?*".contains(c) || c.is_control() { '_' } else { c }).collect::<String>();
        name.push_str(".md");
        let Some(mut path) = rfd::FileDialog::new().set_title("导出 Markdown").set_file_name(name)
            .add_filter("Markdown", &["md"]).save_file() else { return Ok(()); };
        if path.extension().is_none() { path.set_extension("md"); }
        let parent = path.parent().context("请选择一个目录")?.canonicalize()?;
        if parent.starts_with(self.store.directory.canonicalize()?) { anyhow::bail!("请选择 MagTion 数据目录之外的位置。"); }
        fs::write(path, &note.body)?;
        Ok(())
    }

    fn changed(&mut self, note: Option<Uuid>) {
        self.store.mark(note);
        self.save_by = Some(Instant::now() + Duration::from_millis(410));
    }

    pub fn tick(&mut self) -> Instant {
        let now = Instant::now();
        if self.data_switch.as_ref().is_some_and(|change| change.deadline <= now) {
            self.data_switch = None;
            self.resume_editing();
            self.report_data_switch("有便签尚未完成保存，请重试切换目录。".into());
        }
        if self.save_by.is_some_and(|when| when <= now) {
            if let Err(error) = self.store.flush() { eprintln!("{error:#}"); }
            self.save_by = None;
        }
        if self.restack_by <= now { self.restack(); }
        if self.drag.is_some() && self.dragging_at <= now {
            self.move_drag();
            if !platform::primary_held() { self.finish_drag(); }
        }
        [Some(self.restack_by), self.save_by, self.drag.as_ref().map(|_| self.dragging_at), self.data_switch.as_ref().map(|change| change.deadline)]
            .into_iter().flatten().min().unwrap_or(now + Duration::from_secs(1))
    }

    pub fn finish(&mut self) {
        self.finish_drag();
        self.store.finish();
    }
}

fn same_directory(left: &Path, right: &Path) -> bool {
    left == right || left.canonicalize().is_ok_and(|left| right.canonicalize().is_ok_and(|right| left == right))
}

fn collapsed_height_at(dpi_scale: f64, text_scale: i32) -> i32 {
    (44.0_f64.max(24.0 + 20.0 * f64::from(text_scale) / 100.0) * dpi_scale).ceil() as i32
}

fn note_frame(bounds: Bounds, folded: bool, text_scale: i32) -> RECT {
    let height = if folded {
        let scale = platform::monitor_scale(POINT { x: bounds.x, y: bounds.y });
        collapsed_height_at(scale, text_scale)
    } else { bounds.height };
    RECT { left: bounds.x, top: bounds.y, right: bounds.x + bounds.width, bottom: bounds.y + height }
}

fn from_rect(rect: RECT) -> Bounds {
    Bounds { x: rect.left, y: rect.top, width: rect.right - rect.left, height: rect.bottom - rect.top }
}

fn fit(bounds: Bounds) -> Option<Bounds> {
    let area = platform::work_area(POINT { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 });
    (area.right > area.left && area.bottom > area.top).then(|| fit_to_area(bounds, area))
}

fn fit_to_area(mut bounds: Bounds, area: RECT) -> Bounds {
    bounds.width = bounds.width.clamp(184, (area.right - area.left).max(184));
    bounds.height = bounds.height.clamp(104, (area.bottom - area.top).max(104));
    bounds.x = bounds.x.clamp(area.left, (area.right - bounds.width).max(area.left));
    bounds.y = bounds.y.clamp(area.top, (area.bottom - bounds.height).max(area.top));
    bounds
}

fn relocate_note(saved: Bounds, source: &platform::Display, primary: &platform::Display) -> Bounds {
    let from = source.work;
    let to = primary.work;
    let pixels = |distance| (f64::from(distance) * primary.scale / source.scale).round() as i32;
    let width = pixels(saved.width);
    let height = pixels(saved.height);
    let left = saved.x - from.left;
    let right = from.right - (saved.x + saved.width);
    let top = saved.y - from.top;
    let bottom = from.bottom - (saved.y + saved.height);
    let x = if left <= right { to.left + pixels(left) } else { to.right - width - pixels(right) };
    let y = if top <= bottom { to.top + pixels(top) } else { to.bottom - height - pixels(bottom) };
    fit_to_area(Bounds { x, y, width, height }, to)
}

fn default_note_size(dpi: f64) -> (i32, i32) {
    ((298.0 * dpi).round() as i32, (266.0 * dpi).round() as i32)
}

fn new_note_bounds(anchor: Option<RECT>) -> Bounds {
    let point = anchor.map_or_else(platform::cursor, |rect| POINT {
        x: rect.left + (rect.right - rect.left) / 2,
        y: rect.top + (rect.bottom - rect.top) / 2,
    });
    let work = platform::work_area(point);
    let dpi = platform::monitor_scale(point);
    let (width, height) = default_note_size(dpi);
    let offset = (22.0 * dpi).round() as i32;
    let (x, y) = anchor.map_or((work.left, work.top), |rect| {
        let shift = |origin, size, end| if origin + offset + size <= end { origin + offset } else { origin - offset };
        (shift(rect.left, width, work.right), shift(rect.top, height, work.bottom))
    });
    fit_to_area(Bounds { x, y, width, height }, work)
}

fn default_bounds(placed: usize) -> Bounds {
    let point = platform::cursor();
    let work = platform::work_area(point);
    let dpi = platform::monitor_scale(point);
    let (width, height) = default_note_size(dpi);
    let distance = ((placed % 8) as f64 * 22.0 * dpi) as i32;
    fit_to_area(Bounds { x: work.left + (45.0 * dpi) as i32 + distance,
        y: work.top + (47.0 * dpi) as i32 + distance, width, height }, work)
}

fn read_markdown(path: &Path) -> Result<String> {
    let raw = fs::read(path)?;
    if raw.starts_with(&[0xff, 0xfe]) || raw.starts_with(&[0xfe, 0xff]) {
        let le = raw[0] == 0xff;
        if (raw.len() - 2) % 2 != 0 { anyhow::bail!("UTF-16 文件不完整。"); }
        let words: Vec<_> = raw[2..].chunks_exact(2).map(|pair| {
            if le { u16::from_le_bytes([pair[0], pair[1]]) } else { u16::from_be_bytes([pair[0], pair[1]]) }
        }).collect();
        return Ok(String::from_utf16(&words)?);
    }
    Ok(std::str::from_utf8(raw.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&raw))?.to_owned())
}

const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";

fn startup_enabled() -> bool {
    std::process::Command::new("reg.exe").args(["query", RUN_KEY, "/v", "MagTion"])
        .creation_flags(0x0800_0000).output().is_ok_and(|result| result.status.success())
}

fn set_startup(enabled: bool) -> Result<()> {
    let mut command = std::process::Command::new("reg.exe");
    if enabled {
        let exe = std::env::current_exe()?;
        command.args(["add", RUN_KEY, "/v", "MagTion", "/t", "REG_SZ", "/d", &format!("\"{}\"", exe.display()), "/f"]);
    } else {
        if !startup_enabled() { return Ok(()); }
        command.args(["delete", RUN_KEY, "/v", "MagTion", "/f"]);
    }
    if !command.creation_flags(0x0800_0000).status()?.success() { anyhow::bail!("无法修改开机启动设置。"); }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disconnected_display_preserves_upper_right_margins_at_the_new_scale() {
        let display = |work, scale| platform::Display { device: [0; 32], frame: work, work, primary: false, scale };
        let secondary = display(RECT { left: 2608, top: 252, right: 4480, bottom: 1332 }, 1.0);
        let primary = display(RECT { left: 72, top: 0, right: 2560, bottom: 1600 }, 1.5);
        let saved = Bounds { x: 4015, y: 275, width: 448, height: 398 };
        assert_eq!(relocate_note(saved, &secondary, &primary), Bounds { x: 1862, y: 35, width: 672, height: 597 });
    }
}
