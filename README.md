<p align="center">
  <img src="./doc/img/logo.png" alt="MagTion 图标" width="200">
</p>

# MagTion

MagTion 是一款支持 Markdown 的桌面便签，适用于 Windows 11 和 Linux x64。便签正文保存在本地 Markdown 文件中，方便备份和在其他编辑器中打开。

便签位于桌面图标上方、普通窗口下方。打开其他应用时，窗口只会盖住与便签重叠的部分，露出的区域仍可点击、编辑、拖动或调整大小。

## 快速开始

### Linux x64

**Debian 13 安装版**可直接双击 `magtion_0.7.1-1_amd64.deb`，在软件中心点击「安装」。也可以在安装包所在目录执行以下命令。

~~~sh
sudo apt install ./magtion_0.7.1-1_amd64.deb
~~~

安装后在应用菜单搜索 **MagTion**，或在终端运行 `magtion`。升级时先退出正在运行的版本，再安装新版 `.deb`。卸载可使用软件中心或 `sudo apt remove magtion`。卸载会保留当前用户的便签、回收站和偏好设置。

**便携版**可解压后直接运行。两种版本都使用 X11 或 XWayland 来定位便签和控制窗口层级，无需另装 Node.js 或 Rust。

~~~sh
tar -xzf MagTion-0.7.1-linux-x64.tar.gz
./MagTion-0.7.1-linux-x64/MagTion
~~~

手动启动时会打开「所有便签」。关闭管理窗口后，便签继续留在桌面。通过**系统托盘**可以新建便签、导入 Markdown、隐藏或恢复全部便签、进入设置和退出程序。GNOME 需要启用 AppIndicator 扩展才能显示托盘图标。没有托盘图标时，从便签的 **⋯ → 所有便签** 或再次运行启动脚本也能打开管理窗口。

在 **设置 → 通用 → 开机自启动** 或托盘菜单中开启自启动。下次登录桌面时，MagTion 会在后台恢复便签，不弹出管理窗口。开关默认关闭，仅影响当前用户。开启时写入 `~/.config/autostart/magtion.desktop`（遵循 `XDG_CONFIG_HOME`），关闭时移除该文件。移动程序目录后，请从新位置启动并重新开关一次自启动以更新路径。

新建或主动打开的便签会暂时显示在前面，失去焦点后回到普通窗口下方。置底效果取决于窗口管理器对 `_NET_WM_STATE_BELOW` 的支持。

### Windows x64

退出正在运行的旧版，解压 Windows x64 便携包，运行 **MagTion.exe**。右键系统托盘图标可以新建、导入 Markdown、打开「所有便签」或进入设置。界面使用系统的 Microsoft Edge WebView2 Runtime。

## 日常使用

- 点击正文直接输入 Markdown，右键可切换到 Markdown 源码。行首输入 `- [ ] ` 或 `- [x] ` 会生成待办。输入 `| | |` 后回车可以新建两列表格，也可以输入带表头和分隔行的 Markdown 表格。
- 右键点击表格会打开尺寸网格。可以直接点选行列数或输入数值，也可选中、删除整张表格，或增删当前行列。表格内按 **Ctrl + Enter** 可在下方插入一行。
- 展开或折叠时都可以单击标题选中、双击编辑。拖动选中的标题或左侧手柄可以移动便签。展开时可拖四边或四角调整大小，也可在标题栏的「表情」中按分类或关键词查找表情。
- 在便签的 **⋯** 菜单选择「新增便签」，或在便签中按 **Ctrl + N**，新便签会与当前便签错开并叠在上方。从托盘新建时，便签位于鼠标所在屏幕的可用区域左上角。
- 在便签的 **⋯** 菜单调节颜色、背景不透明度、字号和磨砂。Windows 使用系统合成器实时绘制磨砂。Linux 使用 GNOME 的本地壁纸模拟模糊效果，无法读取壁纸时保留半透明背景。设置里的默认外观用于新便签。
- 便签的 **⋯** 菜单也可导出 Markdown（**Ctrl + Shift + E**）、从桌面隐藏（**Ctrl + Shift + H**）或删除便签（**Ctrl + Shift + Delete**）。删除前会提示确认，标题和正文都为空的便签会直接删除，有内容的便签会移入回收站。
- 在「设置 → 通用 → 便签字体」中可以选择已安装的字体。标题和正文会立即使用所选字体。
- 在「设置 → 通用 → 主题」中，可以选择浅色、深色或跟随系统。切换会立即应用到便签和各个窗口。
- 「所有便签」支持全文搜索、批量导入 Markdown 和导出原文。搜索结果会高亮命中片段，可用方向键选择、按回车在桌面打开。「回收站」可以恢复和导出已移入的便签。标题和正文都为空的便签会直接删除。

## 数据和升级

### Linux

安装版和便携版共用 `~/.local/share/magtion/`。如果已设置 `XDG_DATA_HOME`，则使用 `$XDG_DATA_HOME/magtion/`。从便携版改用安装版时，请退出便携版后再启动安装版。若之前已开启自启动，请在安装版中关闭后重新开启，以更新启动路径。可在「设置 → 本地数据 → 导入旧版数据」中选择 Windows 版的 **data/** 目录，按便签 ID 去重导入。Linux 版暂不提供界面内更改数据目录的选项。

### Windows

默认把便签正文、状态和回收站保存在可执行文件旁的 **data/**。移动便携版时，可以把程序和 **data/** 一起移动。

在「设置 → 本地数据 → 更改数据目录」中，选择空目录会复制当前便签和回收站，原目录可用作备份。选择已有 MagTion 数据的目录会打开那套便签。自定义目录保存在当前 Windows 用户的本地设置中，挪动程序后仍会使用该目录。「使用默认目录」可以切回程序旁的 **data/**。

若新版与 **MagTion-0.7.0-win-x64**、**MagTion-0.6.0-win-x64**、**MagTion-0.5.0-win-x64**、**MagTion-0.4.0-win-x64**、**MagTion-0.3.0-win-x64**、**MagTion-0.2.0-win-x64** 或 **MagTion-0.1.0-win-x64** 同级，首次启动会尝试复制旧版便签。也可以在「设置 → 本地数据 → 导入旧版数据」中选择旧程序的 **data/**，按便签 ID 去重后合并到当前目录。

## 开发

两端共用 **desktop/ui/** 下的 Tiptap / ProseMirror 编辑器。建议使用 Node.js 24 和 npm，在目标系统执行下列命令。归档和可执行目录生成到 **artifacts/**。

~~~sh
npm ci --ignore-scripts
npm test
npm start
npm run package
~~~

在 Debian 13 amd64 上，`npm run package` 同时生成 `.deb` 安装包和 `.tar.gz` 便携包。使用 `npm run package:deb` 可单独生成安装包，需要 `dpkg-deb`。运行 `python3 tests/linux-deb.py` 可在临时目录中验证安装、启动、覆盖安装和卸载，需要图形会话、`desktop-file-utils` 和 `libgtk-3-bin`。

Linux 入口为 **desktop/main.cjs**，**desktop/linux.cjs** 通过 libX11 设置窗口层级，通过 `fc-list` 枚举字体，通过 `gsettings` 读取 GNOME 壁纸。首次启动或打包时会下载 Electron。可在图形会话中运行 `npm start -- --smoke`，用临时目录验证编辑、移动、缩放、折叠、置底、保存和自启动开关。测试需要 `xprop`（Debian 的 `x11-utils`）。

Windows 入口为 **native/src/main.rs**，开发需要 Rust 和 Visual Studio 的 C++ 桌面生成工具。Rust 处理托盘、桌面层级、窗口尺寸和存储，WebView2 渲染便签布局。桌面验收脚本 **tests/native-desktop.py** 使用临时数据目录，会实际切换前台窗口、拖动鼠标，并采样测试区域中的磨砂像素。
