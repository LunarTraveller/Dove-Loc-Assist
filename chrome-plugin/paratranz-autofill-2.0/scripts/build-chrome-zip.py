"""Package the unpacked Chrome extension directory as a zip for handoff."""

import argparse
import json
import re
import sys
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "chrome-extension"
SHARED_CONFIG = ROOT / "shared" / "config.json"
DEFAULT_TARGET = ROOT / "dist" / "paratranz-autofill-2.0-chrome.zip"
EXCLUDED_PARTS = {"test", "__pycache__"}
EXCLUDED_FILES = {"config.local.js", ".DS_Store"}


def _extract_js_string(source: str, pattern: str, label: str) -> str:
    match = re.search(pattern, source)
    if not match:
        raise SystemExit(f"ERROR: Could not find {label} in chrome-extension/src/config.js")
    return match.group(1)


def validate_sources() -> None:
    manifest = json.loads((SOURCE / "manifest.json").read_text(encoding="utf-8"))
    shared = json.loads(SHARED_CONFIG.read_text(encoding="utf-8"))
    config_js = (SOURCE / "src" / "config.js").read_text(encoding="utf-8")

    manifest_version = manifest.get("version")
    shared_version = shared.get("version")
    config_version = _extract_js_string(config_js, r"version:\s*['\"]([^'\"]*)['\"]", "version")

    if not (manifest_version == shared_version == config_version):
        raise SystemExit(
            f"ERROR: Version mismatch: manifest.json={manifest_version!r}, "
            f"src/config.js={config_version!r}, shared/config.json={shared_version!r}"
        )

    vscode_token = _extract_js_string(
        config_js, r"vscode:\s*\{[^}]*token:\s*['\"]([^'\"]*)['\"]", "vscode.token"
    )
    dsh_token = _extract_js_string(
        config_js, r"dsh:\s*\{[^}]*token:\s*['\"]([^'\"]*)['\"]", "dsh.token"
    )
    if vscode_token or dsh_token:
        raise SystemExit(
            "ERROR: chrome-extension/src/config.js contains a non-empty token; "
            "tokens must be empty in distributable builds."
        )

    shared_vscode_token = shared.get("vscodeBridge", {}).get("token", "")
    shared_dsh_token = shared.get("dshGateway", {}).get("token", "")
    if shared_vscode_token or shared_dsh_token:
        raise SystemExit(
            "ERROR: shared/config.json contains a non-empty token; "
            "tokens must be empty in distributable builds."
        )


def should_include(rel: Path) -> bool:
    if any(part in EXCLUDED_PARTS for part in rel.parts):
        return False
    if rel.name in EXCLUDED_FILES:
        return False
    return True


def main() -> None:
    parser = argparse.ArgumentParser(description="Build the ParaTranz-autofill Chrome extension zip.")
    parser.add_argument("--out", type=Path, default=DEFAULT_TARGET, help="Output zip path")
    args = parser.parse_args()

    validate_sources()

    target = args.out.resolve()
    target.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(target, "w", ZIP_DEFLATED) as archive:
        for file in sorted(SOURCE.rglob("*")):
            if not file.is_file():
                continue
            rel = file.relative_to(SOURCE)
            if should_include(rel):
                archive.write(file, rel.as_posix())
    print(f"Built {target} ({target.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
