"""Single owner per Windows logon session and project. IPC only signals 'new window'."""

import ctypes
import hashlib
import os
from ctypes import wintypes
from threading import Event, Thread


class Instance:
    def __init__(self, root):
        name = hashlib.sha256(os.path.normcase(str(root)).encode("utf-8")).hexdigest()[:32]
        # The Local namespace follows the Windows session. The creator's default
        # DACL is retained. No port, commands, credentials or HWND cross this gate.
        k = self.k = ctypes.WinDLL("kernel32", use_last_error=True)
        k.CreateSemaphoreW.argtypes = [wintypes.LPVOID, wintypes.LONG, wintypes.LONG, wintypes.LPCWSTR]
        k.CreateSemaphoreW.restype = wintypes.HANDLE
        k.ReleaseSemaphore.argtypes = [wintypes.HANDLE, wintypes.LONG, wintypes.LPVOID]
        k.ReleaseSemaphore.restype = wintypes.BOOL
        k.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
        k.WaitForSingleObject.restype = wintypes.DWORD
        k.CloseHandle.argtypes = [wintypes.HANDLE]
        k.CloseHandle.restype = wintypes.BOOL
        ctypes.set_last_error(0)
        self.handle = k.CreateSemaphoreW(None, 0, 16, "Local\\SuperPyTerminal-" + name)
        if not self.handle:
            raise ctypes.WinError(ctypes.get_last_error())
        self.owner = ctypes.get_last_error() != 183
        self.stop = Event()
        self.thread = None

    def signal(self):
        if not self.k.ReleaseSemaphore(self.handle, 1, None):
            raise ctypes.WinError(ctypes.get_last_error())

    def listen(self, on_open):
        def listen():
            while self.k.WaitForSingleObject(self.handle, 0xFFFFFFFF) == 0:
                if self.stop.is_set():
                    return
                on_open()

        self.thread = Thread(target=listen, name="desktop-launcher", daemon=True)
        self.thread.start()

    def __enter__(self):
        return self

    def __exit__(self, *_):
        if self.thread:
            self.stop.set()
            self.k.ReleaseSemaphore(self.handle, 1, None)
            self.thread.join()
        self.k.CloseHandle(self.handle)
