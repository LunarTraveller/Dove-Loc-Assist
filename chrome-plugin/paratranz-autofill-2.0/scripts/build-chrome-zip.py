"""Package the unpacked Chrome extension directory as a zip for handoff."""

from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "chrome-extension"
TARGET = ROOT / "dist" / "paratranz-autofill-2.0-chrome.zip"


def main():
    TARGET.parent.mkdir(exist_ok=True)
    with ZipFile(TARGET, "w", ZIP_DEFLATED) as archive:
        for file in sorted(SOURCE.rglob("*")):
            # Tests live beside the extension source for development only.
            if file.is_file() and "test" not in file.relative_to(SOURCE).parts:
                archive.write(file, file.relative_to(SOURCE).as_posix())
    print(f"Built {TARGET} ({TARGET.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
