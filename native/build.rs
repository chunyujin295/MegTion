fn main() -> std::io::Result<()> {
    let icon = "../src/MagTion/Assets/MagTion.ico";
    println!("cargo:rerun-if-changed={icon}");
    println!("cargo:rerun-if-changed=../dist");

    winresource::WindowsResource::new()
        .set_icon_with_id(icon, "1")
        .set("ProductName", "MagTion")
        .set("FileDescription", "MagTion 桌面便签")
        .set("OriginalFilename", "MagTion.exe")
        .compile()
}
