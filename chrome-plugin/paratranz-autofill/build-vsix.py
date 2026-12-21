"""Build the small companion VS Code extension as a VSIX (a plain zip)."""

from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
import json

ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / "vscode-bridge"
DIST = ROOT / "dist"
VERSION = json.loads((SOURCE / "package.json").read_text(encoding="utf-8"))["version"]
TARGET = DIST / f"paratranz-autofill-bridge-{VERSION}.vsix"


def build():
    DIST.mkdir(exist_ok=True)
    manifest = f"""<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="zh-CN" Id="paratranz-autofill-bridge" Version="{VERSION}" Publisher="local-tools" />
    <DisplayName>ParaTranz 自动填入桥接</DisplayName>
    <Description xml:space="preserve">只读本地桥接：从 VS Code 当前编辑的文件中按需查找本地化键，不修改或保存任何文档。</Description>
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
        (SOURCE / "src/config.js", "extension/src/config.js"),
        (SOURCE / "src/bridge-server.js", "extension/src/bridge-server.js"),
        (SOURCE / "src/loc-parser.js", "extension/src/loc-parser.js"),
        (SOURCE / "README.md", "extension/README.md"),
    ]
    with ZipFile(TARGET, "w", ZIP_DEFLATED) as archive:
        archive.writestr("[Content_Types].xml", content_types.encode("utf-8"))
        archive.writestr("extension.vsixmanifest", manifest.encode("utf-8"))
        for source, member in files:
            archive.write(source, member)
    print(f"Built {TARGET} ({TARGET.stat().st_size} bytes)")


if __name__ == "__main__":
    build()
