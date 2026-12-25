"""Readiness probe for the Windows launcher. Never create an account or connection."""
from importlib import metadata
from pathlib import Path
import re
import sys


def verify(root: Path, *, full: bool, sdk: bool) -> int:
    if sys.platform != "win32" or sys.maxsize < 2**32 or sys.version_info[:2] != (3, 13):
        return 2
    if not Path(sys.executable).with_name("pythonw.exe").is_file():
        return 2
    if not (root / "terminal" / "products.tsv").is_file():
        return 3
    if not sdk:
        return 0
    requirements = (root / "requirements-sdk.txt").read_text(encoding="ascii")
    pins = {
        re.sub(r"[-_.]+", "-", name).lower(): version
        for name, version in re.findall(r"^([\w.-]+)==(\S+)\s+--hash=", requirements, re.M)
    }
    if not pins.get("kgisuperpy"):
        return 3
    for name, version in pins.items():
        try:
            if metadata.version(name) != version:
                return 4
        except metadata.PackageNotFoundError:
            return 4
    # A previous install can have metadata but be missing module or native files.
    sdk_path = Path(metadata.distribution("kgisuperpy").locate_file("kgisuperpy"))
    if not (sdk_path / "__init__.py").is_file() or not (
        sdk_path / "pushClient/tradecom_windows_bridge64.dll"
    ).is_file():
        return 4
    if full:
        import kgisuperpy

        if not callable(getattr(kgisuperpy, "login", None)):
            return 5
    return 0


if __name__ == "__main__":
    sys.exit(verify(Path(__file__).resolve().parents[1], full="--full" in sys.argv, sdk="--sdk" in sys.argv))
