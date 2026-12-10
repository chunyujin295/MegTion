<p align="center">
  <img src="./doc/img/logo.png" alt="MagTion 图标" width="200">
</p>

# MagTion

MagTion 是一款支持 Markdown 的 Windows 11 桌面便签，适合随手记事、跟进待办，或把常看的清单和表格留在桌面。便签正文保存在本地 Markdown 文件中，方便备份和在其他编辑器中打开。

便签位于桌面图标上方、普通窗口下方。打开其他应用时，窗口只会盖住与便签重叠的部分，露出的区域仍可点击、编辑、拖动或调整大小。

## 快速开始

退出正在运行的旧版，解压 Windows x64 便携包，运行 **MagTion.exe**。右键系统托盘图标可以新建、导入 Markdown、打开「所有便签」或进入设置。界面使用系统的 Microsoft Edge WebView2 Runtime。

## 日常使用

- 点击正文直接输入 Markdown，右键可切换到 Markdown 源码。行首输入 `- [ ] ` 或 `- [x] ` 会生成待办。输入 `| | |` 后回车可以新建两列表格，也可以输入带表头和分隔行的 Markdown 表格。
- 右键点击表格会打开尺寸网格。可以直接点选行列数或输入数值，也可选中、删除整张表格，或增删当前行列。表格内按 **Ctrl + Enter** 可在下方插入一行。
- 拖标题左边的手柄移动，拖四边或四角调整尺寸。展开时可点标题栏的「表情」插入表情，点击折叠按钮收起正文。
- 在便签的 **⋯** 菜单选择「新增便签」，或在便签中按 **Ctrl + N**，新便签会与当前便签错开并叠在上方。从托盘新建时，便签位于鼠标所在屏幕的可用区域左上角。
- 在便签的 **⋯** 菜单调节颜色、背景不透明度、字号和磨砂。半透明便签的磨砂由 Windows 合成器实时绘制，效果会随便签下方的桌面内容更新。设置里的默认外观用于新便签。
- 在「设置 → 通用 → 便签字体」中可以选择已安装的字体。标题和正文会立即使用所选字体。
- 「所有便签」支持全文搜索、批量导入 Markdown 和导出原文。搜索结果会高亮命中片段，可用方向键选择、按回车在桌面打开。「回收站」可以恢复和导出已移入的便签。标题和正文都为空的便签会直接删除。

## 数据和升级

程序旁的 **data/** 保存 Markdown 正文、便签状态和 WebView2 的本地配置。升级前可以复制这个目录作为备份。若新版与 **MagTion-0.3.0-win-x64**、**MagTion-0.2.0-win-x64** 或 **MagTion-0.1.0-win-x64** 同级，首次启动会尝试复制旧版便签。也可以在新版的「设置 → 本地数据 → 导入旧版数据」里选择旧程序的 **data/**。导入按便签 ID 去重。

## 开发

当前应用入口为 **native/src/main.rs**。Rust 处理托盘、桌面层级、窗口尺寸和存储，WebView2 渲染便签布局，Markdown 继续使用 Tiptap / ProseMirror。磨砂使用 Windows Composition 的 HostBackdropBrush。便签样式位于 **desktop/ui/styles.css**。

~~~powershell
npm ci --ignore-scripts
npm start
npm run package
~~~

开发需要 Rust 和 Visual Studio 的 C++ 桌面生成工具。打包入口面向 Windows x64，归档和可执行目录会生成到 **artifacts/**。桌面验收脚本 **tests/native-desktop.py** 使用临时数据目录，会实际切换前台窗口、拖动鼠标，并采样测试区域中的磨砂像素。
