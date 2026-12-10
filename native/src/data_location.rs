use crate::store;
use anyhow::{Context, Result};
use std::{env, fs, os::windows::fs::OpenOptionsExt, path::{Path, PathBuf}};

pub(crate) struct DataLocation {
    pub default: PathBuf,
    config: PathBuf,
}

impl DataLocation {
    pub fn new(default: PathBuf) -> Result<Self> {
        let home = env::var_os("LOCALAPPDATA").context("找不到 Windows 本地应用数据目录。")?;
        Ok(Self { default, config: PathBuf::from(home).join("MagTion").join("data-location.json") })
    }

    pub fn selected(&self) -> Result<Option<PathBuf>> {
        let contents = match fs::read(&self.config) {
            Ok(contents) => contents,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error).context("无法读取便签目录设置。"),
        };
        let selected: Option<PathBuf> = serde_json::from_slice(&contents).context("便签目录设置已损坏。")?;
        Ok(selected)
    }

    pub fn save(&self, directory: Option<&Path>) -> Result<()> {
        fs::create_dir_all(self.config.parent().unwrap())?;
        store::atomic(&self.config, &serde_json::to_vec_pretty(&directory)?)
            .context("无法保存便签目录设置。")
    }
}

pub(crate) fn lock_directory(directory: &Path) -> Result<fs::File> {
    fs::create_dir_all(directory).context("无法创建便签数据目录。")?;
    fs::OpenOptions::new().write(true).create(true).truncate(false).share_mode(0)
        .open(directory.join("magtion.lock")).context("此目录中的 MagTion 已在运行，或数据目录不可写。")
}
