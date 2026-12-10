use anyhow::{Result, ensure};
use std::mem::size_of;
use tao::window::Window;
use windows::{
    System::{DispatcherQueue, DispatcherQueueController},
    UI::Composition::{Compositor, SpriteVisual, Desktop::DesktopWindowTarget},
    Win32::{Foundation::HWND, System::WinRT::{
        Composition::ICompositorDesktopInterop, CreateDispatcherQueueController,
        DQTAT_COM_STA, DQTYPE_THREAD_CURRENT, DispatcherQueueOptions, RoInitialize, RO_INIT_SINGLETHREADED,
    }},
    core::Interface,
};
use windows_numerics::Vector2;
use windows_sys::Win32::{
    Graphics::Dwm::{DWMWA_USE_HOSTBACKDROPBRUSH, DwmSetWindowAttribute},
    UI::WindowsAndMessaging::{GWL_EXSTYLE, GetWindowLongPtrW, SetWindowLongPtrW, WS_EX_NOACTIVATE, WS_EX_TRANSPARENT},
};

pub(crate) struct CompositorContext {
    compositor: Compositor,
    _queue: Option<DispatcherQueueController>,
}

pub(crate) struct FrostBackdrop {
    visual: SpriteVisual,
    _target: DesktopWindowTarget,
    pub window: Window,
}

impl CompositorContext {
    pub fn new() -> Result<Self> {
        unsafe { RoInitialize(RO_INIT_SINGLETHREADED) }?;
        let queue = if DispatcherQueue::GetForCurrentThread().is_err() {
            let options = DispatcherQueueOptions {
                dwSize: size_of::<DispatcherQueueOptions>() as u32,
                threadType: DQTYPE_THREAD_CURRENT,
                apartmentType: DQTAT_COM_STA,
            };
            Some(unsafe { CreateDispatcherQueueController(options) }?)
        } else {
            None
        };
        Ok(Self { compositor: Compositor::new()?, _queue: queue })
    }

    pub fn attach(&self, window: Window) -> Result<FrostBackdrop> {
        let hwnd = crate::platform::hwnd(&window);
        let enabled = 1i32;
        let result = unsafe {
            let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, style | WS_EX_NOACTIVATE as isize | WS_EX_TRANSPARENT as isize);
            DwmSetWindowAttribute(hwnd, DWMWA_USE_HOSTBACKDROPBRUSH as u32, (&raw const enabled).cast(), 4)
        };
        ensure!(result >= 0, "DWM 无法启用实时背景");
        let desktop = self.compositor.cast::<ICompositorDesktopInterop>()?;
        let target = unsafe { desktop.CreateDesktopWindowTarget(HWND(hwnd), true) }?;
        let visual = self.compositor.CreateSpriteVisual()?;
        visual.SetBrush(&self.compositor.CreateHostBackdropBrush()?)?;
        target.SetRoot(&visual)?;
        Ok(FrostBackdrop { visual, _target: target, window })
    }
}

impl FrostBackdrop {
    pub fn resize(&self, width: i32, height: i32) {
        let _ = self.visual.SetSize(Vector2 { X: width as f32, Y: height as f32 });
    }
}
