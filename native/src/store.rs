use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashSet,
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::mpsc::{self, Sender},
    thread::JoinHandle,
};
use uuid::Uuid;

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Serialize)]
pub(crate) struct Bounds {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl Bounds {
    fn from_legacy(source: &Value) -> Option<Self> {
        if let Ok(value) = serde_json::from_value::<Self>(source.clone()) {
            return (value.width > 0 && value.height > 0).then_some(value);
        }
        let number = |key| i32::try_from(source.get(key)?.as_i64()?).ok();
        let (x, y) = (number("left")?, number("top")?);
        let (width, height) = (number("right")? - x, number("bottom")? - y);
        (width > 0 && height > 0).then_some(Self { x, y, width, height })
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct Appearance {
    pub color: String,
    pub opacity: i32,
    pub text_scale: i32,
    pub frosted: bool,
}

impl Default for Appearance {
    fn default() -> Self {
        Self { color: "#FFEDBB".into(), opacity: 100, text_scale: 100, frosted: false }
    }
}

impl Appearance {
    pub fn apply(&mut self, patch: &Value) {
        if let Some(color) = patch.get("color").and_then(Value::as_str) {
            if color.len() == 7 && color.starts_with('#') && color[1..].bytes().all(|c| c.is_ascii_hexdigit()) {
                self.color = color.to_ascii_uppercase();
            }
        }
        if let Some(opacity) = patch.get("opacity").and_then(Value::as_i64) { self.opacity = opacity.clamp(0, 100) as i32; }
        if let Some(scale) = patch.get("textScale").and_then(Value::as_i64) { self.text_scale = scale.clamp(80, 160) as i32; }
        if let Some(frost) = patch.get("frosted").and_then(Value::as_bool) { self.frosted = frost; }
    }

    pub fn glass(&self) -> bool {
        self.frosted && self.opacity < 100
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Note {
    pub id: Uuid,
    pub title: String,
    pub bounds: Option<Bounds>,
    pub appearance: Appearance,
    pub folded: bool,
    pub hidden: bool,
    pub archived: bool,
    pub body: String,
}

impl Note {
    pub fn is_blank(&self) -> bool {
        self.title.trim().is_empty() && self.body.trim().is_empty()
    }

    pub fn label(&self) -> &str {
        let title = self.title.trim();
        if title.is_empty() { "未命名便签" } else { title }
    }

    pub fn visible(&self) -> bool {
        !self.hidden && !self.archived
    }
}

#[derive(Clone, Copy, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ThemeMode {
    #[default]
    System,
    Light,
    Dark,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Preferences {
    pub appearance: Appearance,
    pub note_font: String,
    pub theme: ThemeMode,
    pub snap: bool,
}

impl Default for Preferences {
    fn default() -> Self {
        Self { appearance: Appearance::default(), note_font: String::new(), theme: ThemeMode::System, snap: true }
    }
}

struct Batch {
    metadata: Vec<u8>,
    bodies: Vec<(Uuid, String)>,
    removed: HashSet<Uuid>,
    acknowledgement: Option<Sender<Result<(), String>>>,
}

pub(crate) struct Store {
    pub directory: PathBuf,
    pub notes: Vec<Note>,
    pub preferences: Preferences,
    pub first_run: bool,
    pub previous_source: String,
    pub dirty: bool,
    bodies: HashSet<Uuid>,
    removed: HashSet<Uuid>,
    writer: Option<Sender<Batch>>,
    worker: Option<JoinHandle<()>>,
}

impl Store {
    pub fn open(directory: PathBuf) -> Result<Self> {
        fs::create_dir_all(directory.join("notes"))?;
        let (sender, receiver) = mpsc::channel::<Batch>();
        let target = directory.clone();
        let worker = std::thread::Builder::new().name("note-storage".into()).spawn(move || {
            let mut removed = HashSet::new();
            for batch in receiver {
                removed.extend(batch.removed.iter().copied());
                let mut result = write_batch(&target, &batch, &removed);
                if let Err(error) = &result {
                    let _ = fs::write(target.join("save-error.log"), format!("{error:#}"));
                    // Retry the same version before the next batch, for transient sharing violations.
                    std::thread::sleep(std::time::Duration::from_millis(200));
                    result = write_batch(&target, &batch, &removed);
                    if result.is_ok() { let _ = fs::remove_file(target.join("save-error.log")); }
                }
                if result.is_ok() { removed.clear(); }
                if let Some(acknowledgement) = batch.acknowledgement {
                    let _ = acknowledgement.send(result.map_err(|error| format!("{error:#}")));
                }
            }
        })?;
        let mut store = Self {
            first_run: !directory.join("state.json").exists() && !directory.join("state.json.bak").exists(),
            directory, notes: vec![], preferences: Preferences::default(), previous_source: String::new(),
            dirty: false, bodies: HashSet::new(), removed: HashSet::new(), writer: Some(sender), worker: Some(worker),
        };
        if let Some(value) = read_state(&store.directory) {
            store.preferences = preferences(&value);
            store.previous_source = value["previousSource"].as_str().unwrap_or_default().to_owned();
            store.notes = load_notes(&store.directory, &value)?;
        }
        store.recover_bodies()?;
        Ok(store)
    }

    pub fn import_library(&mut self, directory: &Path) -> Result<usize> {
        let source = directory.canonicalize()?;
        if self.directory.canonicalize()? == source { return Ok(0); }
        let Some(value) = read_state(&source) else { bail!("所选目录内没有可读取的 MagTion 状态文件。"); };
        if self.first_run && self.previous_source.is_empty() { self.preferences = preferences(&value); }
        let known: HashSet<_> = self.notes.iter().map(|note| note.id).collect();
        let mut count = 0;
        for note in load_notes(&source, &value)? {
            if known.contains(&note.id) { continue; }
            self.mark(Some(note.id));
            self.notes.push(note);
            count += 1;
        }
        self.previous_source = directory.to_string_lossy().into_owned();
        self.mark(None);
        Ok(count)
    }

    pub fn add(&mut self, title: String, body: String, bounds: Bounds) -> Uuid {
        let id = Uuid::new_v4();
        self.notes.push(Note {
            id, title: title.chars().take(120).collect(), body, bounds: Some(bounds),
            appearance: self.preferences.appearance.clone(), hidden: false, folded: false, archived: false,
        });
        self.mark(Some(id));
        id
    }

    pub fn get(&self, id: Uuid) -> Option<&Note> { self.notes.iter().find(|note| note.id == id) }
    pub fn get_mut(&mut self, id: Uuid) -> Option<&mut Note> { self.notes.iter_mut().find(|note| note.id == id) }

    pub fn trash(&mut self, id: Uuid) {
        let Some(index) = self.notes.iter().position(|note| note.id == id) else { return; };
        if self.notes[index].is_blank() {
            self.notes.remove(index);
            self.bodies.remove(&id);
            self.removed.insert(id);
        } else {
            self.notes[index].archived = true;
        }
        self.dirty = true;
    }

    pub fn mark(&mut self, body: Option<Uuid>) {
        self.dirty = true;
        if let Some(id) = body { self.bodies.insert(id); }
    }

    pub fn flush(&mut self) -> Result<()> {
        if !self.dirty { return Ok(()); }
        self.queue_snapshot(false)
    }

    pub fn sync(&mut self) -> Result<()> {
        self.queue_snapshot(true)
    }

    fn queue_snapshot(&mut self, sync: bool) -> Result<()> {
        let notes = self.notes.iter().map(|note| {
            serde_json::json!({
                "id": note.id.to_string(), "title": note.title, "bounds": note.bounds, "appearance": note.appearance,
                "folded": note.folded, "hidden": note.hidden, "archived": note.archived,
            })
        }).collect::<Vec<_>>();
        let metadata = serde_json::to_vec_pretty(&serde_json::json!({
            "version": 3, "notes": notes, "preferences": self.preferences, "previousSource": self.previous_source,
        }))?;
        let bodies = self.notes.iter().filter(|note| sync || self.bodies.contains(&note.id))
            .map(|note| (note.id, note.body.clone())).collect();
        let (acknowledgement, completion) = if sync {
            let (sender, receiver) = mpsc::channel();
            (Some(sender), Some(receiver))
        } else { (None, None) };
        let batch = Batch { metadata, bodies, removed: self.removed.clone(), acknowledgement };
        self.writer.as_ref().context("存储已经关闭")?.send(batch).map_err(|_| anyhow::anyhow!("存储线程已关闭"))?;
        if let Some(completion) = completion {
            completion.recv().context("存储线程已关闭")?.map_err(anyhow::Error::msg).context("无法保存当前目录的便签。")?;
        }
        self.bodies.clear();
        self.removed.clear();
        self.dirty = false;
        Ok(())
    }

    pub fn has_library(directory: &Path) -> Result<bool> {
        if directory.join("state.json").try_exists()? || directory.join("state.json.bak").try_exists()? {
            let state = read_state(directory).context("目标目录的便签数据无法读取。")?;
            if !state["notes"].is_array() { bail!("目标目录没有可识别的便签状态文件。"); }
            return Ok(true);
        }
        let notes = directory.join("notes");
        if !notes.try_exists()? { return Ok(false); }
        for entry in fs::read_dir(notes)? {
            let path = entry?.path();
            if path.extension().is_some_and(|extension| extension == "md") &&
                path.file_stem().and_then(|name| name.to_str()).is_some_and(|name| Uuid::parse_str(name).is_ok()) {
                return Ok(true);
            }
        }
        Ok(false)
    }

    pub fn copy_to(&self, destination: &Path) -> Result<()> {
        fs::create_dir_all(destination.join("notes"))?;
        let mut files = Vec::new();
        for note in &self.notes {
            let path = PathBuf::from("notes").join(format!("{}.md", note.id.simple()));
            files.push(path.with_extension("md.bak"));
            files.push(path);
        }
        files.push(PathBuf::from("state.json.bak"));
        files.push(PathBuf::from("state.json"));
        let mut created = Vec::new();
        let result = (|| -> Result<()> {
            for file in files {
                let source = self.directory.join(&file);
                let mut input = match fs::File::open(&source) {
                    Ok(input) => input,
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound && file.extension().is_some_and(|ext| ext == "bak") => continue,
                    Err(error) => return Err(error).with_context(|| format!("无法读取 {}", source.display())),
                };
                let target = destination.join(file);
                let mut output = fs::OpenOptions::new().write(true).create_new(true).open(&target)
                    .with_context(|| format!("无法创建 {}", target.display()))?;
                created.push(target);
                std::io::copy(&mut input, &mut output)?;
                output.sync_all()?;
            }
            Ok(())
        })();
        if result.is_err() { for file in created { let _ = fs::remove_file(file); } }
        result.context("便签迁移失败。")
    }

    pub fn finish(&mut self) {
        let _ = self.flush();
        self.writer.take();
        if let Some(worker) = self.worker.take() { let _ = worker.join(); }
    }

    fn recover_bodies(&mut self) -> Result<()> {
        for entry in fs::read_dir(self.directory.join("notes"))? {
            let path = entry?.path();
            if path.extension().is_none_or(|extension| extension != "md") { continue; }
            let Some(id) = path.file_stem().and_then(|file| file.to_str()).and_then(|file| Uuid::parse_str(file).ok()) else { continue; };
            if self.get(id).is_some() { continue; }
            self.notes.push(Note {
                id, title: "恢复的便签".into(), bounds: None, appearance: self.preferences.appearance.clone(),
                folded: false, hidden: true, archived: false, body: fs::read_to_string(path)?,
            });
        }
        Ok(())
    }
}

impl Drop for Store {
    fn drop(&mut self) {
        self.finish();
    }
}

fn read_state(directory: &Path) -> Option<Value> {
    ["state.json", "state.json.bak"].iter().find_map(|file| {
        let contents = fs::read(directory.join(file)).ok()?;
        serde_json::from_slice(&contents).ok()
    })
}

fn preferences(source: &Value) -> Preferences {
    let mut preferences = Preferences::default();
    preferences.appearance.apply(source["preferences"].get("appearance").unwrap_or(&source["defaults"]));
    preferences.note_font = source["preferences"]["noteFont"].as_str().unwrap_or_default().trim().to_owned();
    preferences.theme = serde_json::from_value(source["preferences"]["theme"].clone()).unwrap_or_default();
    preferences.snap = source["preferences"].get("snap").or_else(|| source.get("snap"))
        .and_then(Value::as_bool).unwrap_or(true);
    preferences
}

fn load_notes(directory: &Path, source: &Value) -> Result<Vec<Note>> {
    let mut seen = HashSet::new();
    let Some(values) = source["notes"].as_array() else { return Ok(vec![]); };
    let mut notes = vec![];
    for value in values {
        let Some(id) = value["id"].as_str().and_then(|id| Uuid::parse_str(id).ok()) else { continue; };
        if !seen.insert(id) { continue; }
        let mut appearance = Appearance::default();
        appearance.apply(&value["appearance"]);
        let file = directory.join("notes").join(format!("{}.md", id.simple()));
        let body = if file.exists() { fs::read_to_string(&file)? } else {
            fs::read_to_string(file.with_extension("md.bak")).unwrap_or_default()
        };
        notes.push(Note {
            id, title: value["title"].as_str().unwrap_or_default().chars().take(120).collect(),
            bounds: Bounds::from_legacy(&value["bounds"]), appearance, body,
            folded: value["folded"].as_bool().unwrap_or(false), hidden: value["hidden"].as_bool().unwrap_or(false),
            archived: value["archived"].as_bool().unwrap_or(false),
        });
    }
    Ok(notes)
}

fn write_batch(directory: &Path, batch: &Batch, removed: &HashSet<Uuid>) -> Result<()> {
    for id in removed {
        let path = directory.join("notes").join(format!("{}.md", id.simple()));
        for file in [path.with_extension("md.bak"), path] {
            match fs::remove_file(&file) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(error).with_context(|| format!("无法删除空便签文件 {}", file.display())),
            }
        }
    }
    for (id, body) in &batch.bodies {
        let path = directory.join("notes").join(format!("{}.md", id.simple()));
        if let Ok(previous) = fs::read(&path) {
            if previous == body.as_bytes() { continue; }
            atomic(&path.with_extension("md.bak"), &previous)?;
        }
        atomic(&path, body.as_bytes())?;
    }
    if let Some(mut previous) = read_state(directory) {
        if let Some(notes) = previous.get_mut("notes").and_then(Value::as_array_mut) {
            notes.retain(|note| !note["id"].as_str().and_then(|id| Uuid::parse_str(id).ok())
                .is_some_and(|id| removed.contains(&id)));
        }
        atomic(&directory.join("state.json.bak"), &serde_json::to_vec_pretty(&previous)?)?;
    }
    atomic(&directory.join("state.json"), &batch.metadata)
}

pub(crate) fn atomic(file: &Path, contents: &[u8]) -> Result<()> {
    let name = file.file_name().context("无效的文件名")?.to_string_lossy();
    let temporary = file.with_file_name(format!("{name}.{}.tmp", std::process::id()));
    {
        let mut handle = fs::File::create(&temporary)?;
        handle.write_all(contents)?;
        handle.sync_all()?;
    }
    fs::rename(temporary, file)?;
    Ok(())
}
