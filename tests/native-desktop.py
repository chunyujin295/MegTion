"""Visible Windows smoke test. Uses temporary fixtures and desktop-owned test pixels."""
import ctypes as C
from ctypes import wintypes as W
import json
from pathlib import Path
import subprocess
import struct
import sys
import tempfile
import time
import tkinter as tk
import uuid

from PIL import ImageGrab


user = C.WinDLL("user32", use_last_error=True)


def api(library, name, result, *arguments):
    function = getattr(library, name)
    function.argtypes = arguments
    function.restype = result
    return function


foreground = api(user, "GetForegroundWindow", W.HWND)
shell = api(user, "GetShellWindow", W.HWND)
window_at = api(user, "WindowFromPoint", W.HWND, W.POINT)
root_of = api(user, "GetAncestor", W.HWND, W.HWND, W.UINT)
find_after = api(user, "FindWindowExW", W.HWND, W.HWND, W.HWND, W.LPCWSTR, W.LPCWSTR)
set_focus = api(user, "SetForegroundWindow", W.BOOL, W.HWND)
show = api(user, "ShowWindow", W.BOOL, W.HWND, C.c_int)
get_rect = api(user, "GetWindowRect", W.BOOL, W.HWND, C.POINTER(W.RECT))
get_client = api(user, "GetClientRect", W.BOOL, W.HWND, C.POINTER(W.RECT))
client_to_screen = api(user, "ClientToScreen", W.BOOL, W.HWND, C.POINTER(W.POINT))
get_dpi = api(user, "GetDpiForWindow", W.UINT, W.HWND)
set_pos = api(user, "SetWindowPos", W.BOOL, W.HWND, W.HWND, C.c_int, C.c_int, C.c_int, C.c_int, W.UINT)
get_style = api(user, "GetWindowLongPtrW", C.c_ssize_t, W.HWND, C.c_int)
get_cursor = api(user, "GetCursorPos", W.BOOL, C.POINTER(W.POINT))
move_cursor = api(user, "SetCursorPos", W.BOOL, C.c_int, C.c_int)
mouse = api(user, "mouse_event", None, W.DWORD, W.DWORD, W.DWORD, W.DWORD, C.c_size_t)
keyboard = api(user, "keybd_event", None, W.BYTE, W.BYTE, W.DWORD, C.c_size_t)
send_input = api(user, "SendInput", W.UINT, W.UINT, C.c_void_p, C.c_int)
class_name = api(user, "GetClassNameW", C.c_int, W.HWND, W.LPWSTR, C.c_int)
proc_id = api(user, "GetWindowThreadProcessId", W.DWORD, W.HWND, C.POINTER(W.DWORD))
set_dpi = api(user, "SetProcessDpiAwarenessContext", W.BOOL, C.c_void_p)
set_dpi(-4)


def class_of(hwnd):
    result = C.create_unicode_buffer(128)
    class_name(hwnd, result, len(result))
    return result.value


def desktop():
    for key, flags in ((0x5B, 0), (0x44, 0), (0x44, 2), (0x5B, 2)):
        keyboard(key, 0, flags, 0)

def type_character(character):
    inputs = bytearray(80)
    for index, flags in enumerate((4, 6)):
        struct.pack_into("<I", inputs, index * 40, 1)
        struct.pack_into("<HI", inputs, index * 40 + 10, ord(character), flags)
    buffer = (C.c_char * len(inputs)).from_buffer(inputs)
    assert send_input(2, buffer, 40) == 2


def hit(x, y):
    return root_of(window_at(W.POINT(x, y)), 2)


def rect(hwnd):
    value = W.RECT()
    assert get_rect(hwnd, C.byref(value))
    return value.left, value.top, value.right, value.bottom


def wait(description, condition, duration=8):
    deadline = time.monotonic() + duration
    while time.monotonic() < deadline:
        result = condition()
        if result:
            return result
        time.sleep(.06)
    raise AssertionError(f"Timeout: {description}. Foreground is {class_of(foreground())!r}")


def window(class_name, pid):
    candidate = None
    while candidate := find_after(None, candidate, class_name, None):
        found = W.DWORD()
        proc_id(candidate, C.byref(found))
        if found.value == pid:
            return candidate
    return None


def named_window(class_name, title, pid):
    candidate = None
    while candidate := find_after(None, candidate, class_name, title):
        found = W.DWORD()
        proc_id(candidate, C.byref(found))
        if found.value == pid:
            return candidate
    return None


def write_fixture(directory):
    (directory / "notes").mkdir()
    note_id = uuid.uuid4()
    sample = "## 周三交付\n\n- [x] 整理会议纪要\n- [ ] 核对发布清单\n- [ ] 发送最终预览\n\n> 先交付，再整理细节。"
    (directory / "notes" / f"{note_id.hex}.md").write_text(sample, encoding="utf-8")
    (directory / "state.json").write_text(json.dumps({
        "version": 3,
        "notes": [{
            "id": str(uuid.uuid4()),
            "title": "Smoke backdrop",
            "bounds": {"x": 376, "y": 327, "width": 400, "height": 200},
            "appearance": {"color": "#1938F7", "opacity": 100}
        }, {
            "id": str(note_id),
            "title": "今日清单",
            "bounds": {"x": 158, "y": 111, "width": 448, "height": 399},
            "appearance": {"color": "#FFEDBB", "opacity": 65, "frosted": True, "paper": True}
        }]
    }, ensure_ascii=False), encoding="utf-8")


def main():
    original = foreground()
    original_cursor = W.POINT()
    get_cursor(C.byref(original_cursor))
    restore_desktop = class_of(original) not in {"WorkerW", "Progman"}
    ordinary = None
    process = None
    directory = Path(tempfile.mkdtemp(prefix="magtion-native-smoke-"))
    print(directory, flush=True)
    write_fixture(directory)
    try:
        if restore_desktop:
            desktop()
            wait("Windows desktop before start", lambda: class_of(foreground()) in {"WorkerW", "Progman"})
        process = subprocess.Popen([sys.argv[1], "--data-dir", str(directory)], creationflags=subprocess.CREATE_NO_WINDOW)
        card = wait("Rust/WebView2 card constructed", lambda: named_window("MagTionDesktopCard", "今日清单", process.pid))
        backing = wait("native acrylic backing constructed", lambda: window("MagTionFrostBacking", process.pid))
        left, top, right, bottom = rect(card)
        assert rect(backing)[0] > left and rect(backing)[1] > top
        wait("the actual mouse can reach the visible card", lambda: hit(left + 31, top + 42) == card)
        assert not get_style(card, -20) & 8
        time.sleep(.6)
        ImageGrab.grab(bbox=rect(card), all_screens=True).save(directory / "desktop-card.png")
        print("PASS: WebView2 note and acrylic HWND visible and non-topmost", flush=True)

        ordinary = tk.Tk()
        ordinary.geometry(f"190x130+{left + 160}+{top + 55}")
        ordinary.configure(background="#306dc6")
        ordinary.update()
        ordinary.focus_force()
        ordinary.update()
        normal_window = root_of(ordinary.winfo_id(), 2)
        set_focus(normal_window)
        wait("overlapping ordinary window foreground", lambda: foreground() == normal_window)
        wait("covered point belongs to ordinary window", lambda: hit(left + 205, top + 90) == normal_window)
        assert hit(left + 35, top + 76) == card, "An exposed part of the note was hidden"
        move_cursor(left + 36, top + 75)
        mouse(2, 0, 0, 0, 0)
        mouse(4, 0, 0, 0, 0)
        time.sleep(.45)
        assert hit(left + 205, top + 90) == normal_window, "Clicking an exposed note raised it over the other app"
        assert hit(left + 35, top + 76) == card
        ImageGrab.grab(bbox=rect(card), all_screens=True).save(directory / "partial-coverage.png")
        print("PASS: normal foreground covers only the overlapping section, even after clicking the exposed note", flush=True)
        move_cursor(left + 74, top + 125)
        mouse(2, 0, 0, 0, 0)
        mouse(4, 0, 0, 0, 0)
        time.sleep(.15)
        type_character("Z")
        wait("editing the visible WebView updates its Markdown file",
             lambda: any("z" in file.read_text(encoding="utf-8").lower() for file in (directory / "notes").glob("*.md")))
        print("PASS: typing in the exposed WebView saves Markdown", flush=True)
        set_focus(normal_window)
        wait("ordinary window before Win+D", lambda: foreground() == normal_window)
        desktop()
        def desktop_hit(hwnd):
            ordinary.update()
            return hit(left + 205, top + 90) == hwnd

        wait("Win+D exposes the area previously covered by the ordinary window",
             lambda: desktop_hit(card))
        show(normal_window, 9)
        set_focus(normal_window)
        wait("switching back restores the normal layer", lambda: desktop_hit(normal_window))
        assert hit(left + 35, top + 76) == card
        print("PASS: Win+D reveals the card and switching back preserves partial occlusion", flush=True)
        ordinary.destroy()
        ordinary = None

        # Move a known, vivid note in the lower desktop z slot underneath
        # acrylic. The front card stays still while its background changes.
        underlay = wait("opaque note behind the frost",
                        lambda: named_window("MagTionDesktopCard", "Smoke backdrop", process.pid))
        lower = rect(underlay)
        assert hit(650, 460) == underlay, "Opaque test source is not present outside the frosted note"
        mid = left + 220
        sample_y = bottom - 50
        initial = ImageGrab.grab(bbox=(mid - 35, sample_y - 2, mid + 36, sample_y + 3), all_screens=True)
        set_pos(underlay, None, lower[0] - 180, lower[1], 0, 0, 0x15)
        time.sleep(.5)
        swapped = ImageGrab.grab(bbox=(mid - 35, sample_y - 2, mid + 36, sample_y + 3), all_screens=True)
        initial.save(directory / "frost-before.png")
        swapped.save(directory / "frost-after.png")
        left_initial = initial.getpixel((9, 2))
        left_swapped = swapped.getpixel((9, 2))
        center = initial.getpixel((35, 2))
        right_initial = initial.getpixel((63, 2))
        delta = max(abs(a - b) for a, b in zip(left_initial, left_swapped))
        print(f"Live frost sample: {left_initial} / {center} / {right_initial}; moved {left_swapped}", flush=True)
        assert delta > 8, "Frost pixels did not follow the changing desktop behind the note"
        assert max(abs(a - b) for a, b in zip(center, left_initial)) > 3
        assert max(abs(a - b) for a, b in zip(center, right_initial)) > 3
        print("PASS: DWM frost tracks changing backdrop pixels while the note stays still", flush=True)

        before = rect(card)
        client, origin = W.RECT(), W.POINT()
        assert get_client(card, C.byref(client)) and client_to_screen(card, C.byref(origin))
        scale = get_dpi(card) / 96
        resize_x = origin.x + client.right - round(11.5 * scale)
        resize_y = origin.y + client.bottom - round(13.5 * scale)
        wait("resize corner is clickable", lambda: hit(resize_x, resize_y) == card)
        move_cursor(resize_x, resize_y)
        time.sleep(.09)
        mouse(2, 0, 0, 0, 0)
        try:
            for step in range(1, 8):
                move_cursor(resize_x + step * 7, resize_y + step * 5)
                time.sleep(.04)
        finally:
            mouse(4, 0, 0, 0, 0)
        wait("physical resize changes the native window", lambda: rect(card)[2] >= before[2] + 35)
        resized = rect(card)
        assert resized[0] == before[0] and resized[1] == before[1] and resized[3] > before[3]
        assert rect(backing)[2] > before[2]
        print("PASS: mouse resize follows the edge and resizes the live frost with the card", flush=True)
    finally:
        if ordinary is not None:
            ordinary.destroy()
        if process is not None and process.poll() is None:
            process.terminate()
            process.wait(timeout=8)
        move_cursor(original_cursor.x, original_cursor.y)
        if restore_desktop and class_of(foreground()) in {"WorkerW", "Progman"}:
            desktop()
        if original:
            set_focus(original)


if __name__ == "__main__":
    main()
