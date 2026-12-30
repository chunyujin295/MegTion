"""Visible Windows smoke test. Uses temporary fixtures and desktop-owned test pixels.

For the IME-only test, enable Chinese input before running, for example:
python tests/native-desktop.py path/to/MagTion.exe --ime QingjianCandidateWindow
"""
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
visible = api(user, "IsWindowVisible", W.BOOL, W.HWND)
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
get_system_metrics = api(user, "GetSystemMetrics", C.c_int, C.c_int)
set_pos = api(user, "SetWindowPos", W.BOOL, W.HWND, W.HWND, C.c_int, C.c_int, C.c_int, C.c_int, W.UINT)
get_style = api(user, "GetWindowLongPtrW", C.c_ssize_t, W.HWND, C.c_int)
send_message = api(user, "SendMessageW", C.c_ssize_t, W.HWND, W.UINT, W.WPARAM, W.LPARAM)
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


def click(x, y):
    move_cursor(x, y)
    mouse(2, 0, 0, 0, 0)
    mouse(4, 0, 0, 0, 0)


def drag(x, y, step_x, step_y):
    move_cursor(x, y)
    time.sleep(.09)
    mouse(2, 0, 0, 0, 0)
    try:
        for step in range(1, 7):
            move_cursor(x + step * step_x, y + step * step_y)
            time.sleep(.04)
    finally:
        mouse(4, 0, 0, 0, 0)


def verify_drag_stays_visible(card):
    left, top, _, _ = rect(card)
    scale = get_dpi(card) / 96
    x, y = left + round(17 * scale), top + round(22 * scale)
    move_cursor(x, y)
    time.sleep(.09)
    mouse(2, 0, 0, 0, 0)
    try:
        time.sleep(.35)  # Let the desktop stack update after the card receives focus.
        for offset in (24, 48, 24, 0):
            move_cursor(x + offset, y)
            wait("the held note moves with the pointer", lambda: rect(card)[0] == left + offset, duration=1)
            assert hit(left + offset + 35, top + 76) == card, "Note dropped behind the desktop during the drag"
    finally:
        mouse(4, 0, 0, 0, 0)
    time.sleep(.15)


def rect(hwnd):
    value = W.RECT()
    assert get_rect(hwnd, C.byref(value))
    return value.left, value.top, value.right, value.bottom


def client_rect(hwnd):
    bounds, origin = W.RECT(), W.POINT()
    assert get_client(hwnd, C.byref(bounds)) and client_to_screen(hwnd, C.byref(origin))
    return origin.x, origin.y, origin.x + bounds.right, origin.y + bounds.bottom


def verify_offscreen_recovery(card, backing):
    left, top, right, bottom = rect(card)
    # Simulate the card and its backing being stranded outside the active desktop.
    offscreen_left = get_system_metrics(76) - (right - left) - 32  # SM_XVIRTUALSCREEN
    for hwnd in (backing, card):
        assert set_pos(hwnd, None, offscreen_left, top, 0, 0, 0x15)  # NOSIZE | NOZORDER | NOACTIVATE
    expected = (left, top, right, bottom)
    wait("off-screen note returns to its saved position", lambda: rect(card) == expected)
    wait("frost returns with the recovered note", lambda: client_rect(backing) == client_rect(card))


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
        "preferences": {"theme": "light"},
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


def verify_ime(pid, candidate_class):
    def popup():
        hwnd = None
        while hwnd := find_after(None, hwnd, candidate_class, None):
            if visible(hwnd):
                return rect(hwnd)

    def press(card, key):
        assert foreground() == card, "Test note lost focus"
        keyboard(key, 0, 0, 0)
        keyboard(key, 0, 2, 0)

    cards = [wait(title, lambda: named_window("MagTionDesktopCard", title, pid))
             for title in ("今日清单", "Smoke backdrop")]
    for card in cards:
        wait("WebView ready", lambda: visible(card))
    for i in range(20):
        card = cards[i % 2]
        left, top, _, _ = rect(card)
        scale = get_dpi(card) / 96
        x, y = left + round(56 * scale), top + round(68 * scale)
        # Briefly expose only the fixture, without activating it before the click.
        wait("exposed test note", lambda: set_pos(card, -1, 0, 0, 0, 0, 0x413) and hit(x, y) == card)
        click(x, y)
        wait("focused test note", lambda: foreground() == card)
        time.sleep(.12)
        press(card, ord("N"))
        try:
            pos = wait("IME candidate window", popup, duration=2)
            assert abs(pos[0] - x) < 90 * scale and abs(pos[1] - y) < 80 * scale, (
                f"Visit {i + 1}: candidate at {pos}, expected near {(x, y)}")
        finally:
            press(card, 0x1B)
        wait("composition dismissed", lambda: not popup())
    print("PASS: IME candidates followed 20 alternating note clicks", flush=True)


def main():
    original = foreground()
    original_cursor = W.POINT()
    get_cursor(C.byref(original_cursor))
    ime = sys.argv[3] if sys.argv[2:3] == ["--ime"] else None
    restore_desktop = not ime and class_of(original) not in {"WorkerW", "Progman"}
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
        if ime:
            verify_ime(process.pid, ime)
            return
        card = wait("Rust/WebView2 card constructed", lambda: named_window("MagTionDesktopCard", "今日清单", process.pid))
        backing = wait("native acrylic backing constructed", lambda: window("MagTionFrostBacking", process.pid))
        left, top, right, bottom = rect(card)
        assert client_rect(card) == rect(card), "Native card has an invisible window border"
        wait("frost reaches all four card edges", lambda: client_rect(backing) == rect(card))
        wait("the actual mouse can reach the visible card", lambda: hit(left + 31, top + 42) == card)
        assert not get_style(card, -20) & 8
        assert send_message(card, 0x007F, 0, 0) and send_message(card, 0x007F, 1, 0), "Native card icons are missing"
        time.sleep(.6)
        ImageGrab.grab(bbox=rect(card), all_screens=True).save(directory / "desktop-card.png")
        print("PASS: WebView2 note and acrylic HWND visible and non-topmost", flush=True)
        verify_drag_stays_visible(card)
        left, top, right, bottom = rect(card)
        print("PASS: a focused note stays visible while dragged over the desktop", flush=True)

        ordinary = tk.Tk()
        ordinary.geometry(f"190x390+{left + 160}+{top + 55}")
        ordinary.configure(background="#306dc6")
        background = tk.Toplevel(ordinary)
        background.geometry(f"170x130+{left + 245}+{top + 100}")
        background.configure(background="#416951")
        ordinary.update()
        background_window = root_of(background.winfo_id(), 2)
        ordinary.focus_force()
        ordinary.update()
        normal_window = root_of(ordinary.winfo_id(), 2)
        set_focus(normal_window)
        wait("overlapping ordinary window foreground", lambda: foreground() == normal_window)
        wait("covered point belongs to ordinary window", lambda: hit(left + 205, top + 90) == normal_window)
        wait("an inactive application window covers the overlapping note", lambda: hit(left + 380, top + 151) == background_window)
        assert hit(left + 35, top + 76) == card, "An exposed part of the note was hidden"
        click(left + 36, top + 75)
        time.sleep(.45)
        assert hit(left + 205, top + 90) == normal_window, "Clicking an exposed note raised it over the other app"
        assert hit(left + 380, top + 151) == background_window, "Note activation raised it over the inactive window"
        assert hit(left + 35, top + 76) == card
        ImageGrab.grab(bbox=rect(card), all_screens=True).save(directory / "partial-coverage.png")
        print("PASS: normal foreground covers only the overlapping section, even after clicking the exposed note", flush=True)
        click(left + 74, top + 125)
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
        show(background_window, 4)
        show(normal_window, 9)
        set_focus(normal_window)
        ordinary.update()
        click(left + 210, top + 425)
        wait("switching back restores both ordinary windows above the note",
             lambda: desktop_hit(normal_window) and hit(left + 380, top + 151) == background_window)
        assert hit(left + 35, top + 76) == card
        print("PASS: Win+D reveals the card and switching back restores foreground and background occlusion", flush=True)
        ordinary.destroy()
        ordinary = None

        # Move a known, vivid note in the lower desktop z slot underneath
        # acrylic. The front card stays still while its background changes.
        underlay = wait("opaque note behind the frost",
                        lambda: named_window("MagTionDesktopCard", "Smoke backdrop", process.pid))
        lower = rect(underlay)
        assert hit(650, 460) == underlay, "Opaque test source is not present outside the frosted note"
        # The exposed edge should retain the note color under its faint shadow.
        edge = ImageGrab.grab(bbox=(lower[2] - 4, lower[3] - 20, lower[2] - 3, lower[3] - 19), all_screens=True)
        tint = (25, 56, 247)
        edge_color = edge.getpixel((0, 0))[:3]
        edge_difference = max(abs(actual - expected) for actual, expected in zip(edge_color, tint))
        assert edge_difference <= 32, "Opaque card has a transparent margin"
        assert edge_color[2] < tint[2], "Right-edge shadow is missing"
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
        _, _, client_right, client_bottom = client_rect(card)
        scale = get_dpi(card) / 96
        resize_x = client_right - round(5 * scale)
        resize_y = client_bottom - round(5 * scale)
        wait("resize corner is clickable", lambda: hit(resize_x, resize_y) == card)
        drag(resize_x, resize_y, 8, 6)
        wait("physical resize changes the native window", lambda: rect(card)[2] >= before[2] + 35)
        resized = rect(card)
        assert resized[0] == before[0] and resized[1] == before[1] and resized[3] > before[3]
        wait("frost follows the resized card", lambda: client_rect(backing) == resized)
        print("PASS: mouse resize follows the edge and resizes the live frost with the card", flush=True)

        def saved_note():
            notes = json.loads((directory / "state.json").read_text(encoding="utf-8"))["notes"]
            return next(note for note in notes if note["title"] == "今日清单")

        wait("resizing finishes before the next mouse action",
             lambda: saved_note()["bounds"]["width"] == resized[2] - resized[0])
        assert "paper" not in saved_note()["appearance"], "Obsolete appearance flag was saved"

        def check_title():
            left, top, right, bottom = rect(card)
            x, y = (left + right) // 2, top + round(22 * scale)
            click(x, y)
            wait("clicking the title focuses the note", lambda: foreground() == card)
            type_character("验")
            time.sleep(.15)
            assert named_window("MagTionDesktopCard", "今日清单", process.pid) == card
            time.sleep(.5)
            click(x, y)
            click(x, y)
            type_character("验")
            wait("double-clicking the title enables editing",
                 lambda: named_window("MagTionDesktopCard", "验", process.pid) == card)
            keyboard(0x1B, 0, 0, 0)
            keyboard(0x1B, 0, 2, 0)
            wait("Escape restores the title",
                 lambda: named_window("MagTionDesktopCard", "今日清单", process.pid) == card)
            drag(x, y, 7, 5)
            wait("dragging the selected title moves the note and saves its position",
                 lambda: saved_note()["bounds"]["x"] >= left + 25)
            moved = rect(card)
            assert moved[1] >= top + 20 and moved[3] - moved[1] == bottom - top
            type_character("验")
            time.sleep(.15)
            assert named_window("MagTionDesktopCard", "今日清单", process.pid) == card
            return moved

        expanded = check_title()
        click(expanded[2] - round(52 * scale), expanded[1] + round(22 * scale))
        wait("fold button collapses the card", lambda: rect(card)[3] - rect(card)[1] < 80 * scale)
        moved = check_title()
        verify_offscreen_recovery(card, backing)
        print("PASS: an off-screen folded note and its frost return to the desktop", flush=True)

        click(moved[2] - round(52 * scale), moved[1] + round(22 * scale))
        wait("expand button restores the card from its new position",
             lambda: rect(card)[3] - rect(card)[1] == resized[3] - resized[1])
        assert rect(card)[:2] == moved[:2]
        print("PASS: title selection, editing and dragging work in both expanded and folded notes", flush=True)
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
