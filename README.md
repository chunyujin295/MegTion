# MagTion

MagTion 是 Windows 11 桌面便签。便签留在桌面层，普通窗口只遮住与便签重叠的部分。露出来的部分可以直接点击、移动、拉伸或编辑。

## 运行

退出正在运行的旧版，解压 Windows x64 便携包，运行 **MagTion.exe**。右键系统托盘图标可以新建、导入 Markdown、打开「所有便签」或进入设置。界面使用系统的 Microsoft Edge WebView2 Runtime。

- 点击正文直接写，编辑时的工具栏可以插入待办、代码块和表格。工具栏右侧的源码按钮用于切换 Markdown 原文。
- 拖标题左边的手柄移动，拖四边或四角调整尺寸，点击标题栏的折叠按钮收起正文。
- 在便签的 **⋯** 菜单调节颜色、背景不透明度、字号、磨砂和拟物风格。半透明便签的磨砂由 Windows 合成器实时绘制，效果会随便签下方的桌面内容更新。设置里的默认外观用于新便签。
- 「所有便签」支持全文搜索、批量导入 Markdown 和导出原文。「回收站」可以恢复和导出已移入的便签。

## 数据和升级

程序旁的 **data/** 保存 Markdown 正文、便签状态和 WebView2 的本地配置。升级前可以复制这个目录作为备份。若新版与 **MagTion-0.2.0-win-x64** 或 **MagTion-0.1.0-win-x64** 同级，首次启动会尝试复制旧版便签。也可以在新版的「设置 → 本地数据 → 导入旧版数据」里选择旧程序的 **data/**。导入按便签 ID 去重。

## 开发

当前应用入口为 **native/src/main.rs**。Rust 处理托盘、桌面层级、窗口尺寸和存储，WebView2 渲染与原型一致的便签布局，Markdown 继续使用 Tiptap / ProseMirror。磨砂使用 Windows Composition 的 HostBackdropBrush。原型的纸张颜色、直角、字号比例和胶条式拟物效果都落在 **desktop/ui/styles.css**。

~~~powershell
npm ci --ignore-scripts
npm start
npm run package
~~~

开发需要 Rust 和 Visual Studio 的 C++ 桌面生成工具。打包入口面向 Windows x64，归档和可执行目录会生成到 **artifacts/**。桌面验收脚本 **tests/native-desktop.py** 使用临时数据目录，会实际切换前台窗口、拖动鼠标，并采样测试区域中的磨砂像素。
