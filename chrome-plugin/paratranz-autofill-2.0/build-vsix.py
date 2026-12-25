"""Build the ParaTranz-autofill-2.0 VS Code companion as a VSIX (plain zip)."""

import argparse
import json
import sys
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / "vscode-bridge"
DIST = ROOT / "dist"


def validate_configs():
    pkg = json.loads((SOURCE / "package.json").read_text(encoding="utf-8"))
    shared = json.loads((ROOT / "shared" / "config.json").read_text(encoding="utf-8"))

    pkg_version = pkg.get("version")
    shared_version = shared.get("version")
    if pkg_version != shared_version:
        raise SystemExit(
            f"Version mismatch: vscode-bridge/package.json ({pkg_version!r}) "
            f"!= shared/config.json ({shared_version!r})"
        )

    vscode_token = (shared.get("vscodeBridge") or {}).get("token", "")
    dsh_token = (shared.get("dshGateway") or {}).get("token", "")
    if vscode_token != "" or dsh_token != "":
        raise SystemExit(
            "Refusing to build VSIX: shared/config.json must not contain non-empty tokens "
            "(vscodeBridge.token and dshGateway.token must be empty strings)."
        )

    return pkg_version


def build(out_path=None):
    version = validate_configs()
    target = Path(out_path).resolve() if out_path else DIST / f"paratranz-autofill-bridge-{version}.vsix"
    target.parent.mkdir(parents=True, exist_ok=True)
    manifest = f"""<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="zh-CN" Id="paratranz-autofill-bridge" Version="{version}" Publisher="local-tools" />
    <DisplayName>ParaTranz自动装弹机 2.0 桥接</DisplayName>
    <Description xml:space="preserve">ParaTranz-autofill-2.0 的 VS Code 本地桥接：按网页文件路径查找译文、打开文件并读取实时缓冲区，不修改本地文件。</Description>
    <Tags>vscode-extension,localisation,paratranz</Tags>
    <Categories>Other</Categories>
    <GalleryFlags>Public</GalleryFlags>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="^1.80.0" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionPack" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="ui" />
      <Property Id="Microsoft.VisualStudio.Code.PreRelease" Value="false" />
    </Properties>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code" />
  </Installation>
  <Dependencies />
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true" />
  </Assets>
</PackageManifest>
"""
    content_types = """<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension=".json" ContentType="application/json" />
  <Default Extension=".js" ContentType="application/javascript" />
  <Default Extension=".md" ContentType="text/markdown" />
  <Default Extension=".vsixmanifest" ContentType="text/xml" />
</Types>
"""
    files = [
        (SOURCE / "package.json", "extension/package.json"),
        (SOURCE / "extension.js", "extension/extension.js"),
        *[(file, "extension/src/" + file.name) for file in sorted((SOURCE / "src").glob("*.js"))],
        (ROOT / "shared" / "config.json", "extension/shared/config.json"),
        (SOURCE / "README.md", "extension/README.md"),
    ]
    with ZipFile(target, "w", ZIP_DEFLATED) as archive:
        archive.writestr("[Content_Types].xml", content_types.encode("utf-8"))
        archive.writestr("extension.vsixmanifest", manifest.encode("utf-8"))
        for source, member in files:
            archive.write(source, member)
    print(f"Built {target} ({target.stat().st_size} bytes)")
    return target


def main(argv=None):
    parser = argparse.ArgumentParser(description="Build ParaTranz VS Code bridge VSIX")
    parser.add_argument("--out", help="Output VSIX file path (defaults to dist/paratranz-autofill-bridge-<version>.vsix)")
    args = parser.parse_args(argv)
    build(args.out)


if __name__ == "__main__":
    main(sys.argv[1:])
