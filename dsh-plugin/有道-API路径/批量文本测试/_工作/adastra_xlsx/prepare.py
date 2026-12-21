#!/usr/bin/env python3
"""把 Ad Astra 本地化 YML 做成带保护占位符的有道文档翻译工作簿。"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections import OrderedDict
from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

sys.stdout.reconfigure(encoding="utf-8")

WORK_PARENT = Path(__file__).resolve().parents[1]
if str(WORK_PARENT) not in sys.path:
    sys.path.insert(0, str(WORK_PARENT))
from work_paths import REPO_ROOT as ROOT, SOURCE_FILE as SOURCE, XLSX_WORK as WORK  # noqa: E402

ENTRY = re.compile(r'^ ([^\s:#][^:]*):(\d+) "(.*)"\s*$')
PROTECTED = re.compile(
    r"£[^£\s]+£|£[A-Za-z][A-Za-z0-9_.]*|\$[^$\r\n]*\$|\[[^\]\r\n]*\]|§[^\r\n]|\\[\s\S]"
)


def parse_source(path: Path) -> list[dict]:
    raw = path.read_bytes()
    if not raw.startswith(b"\xef\xbb\xbf"):
        raise ValueError("源文件缺少预期的 UTF-8 BOM")
    lines = raw.decode("utf-8-sig").splitlines()
    entries: list[dict] = []
    seen: set[str] = set()
    for line_no, line in enumerate(lines, 1):
        if not line.strip() or line.lstrip().startswith("#") or line == "l_english:":
            continue
        match = ENTRY.match(line)
        if not match:
            raise ValueError(f"不支持的 YML 行 {line_no}: {line[:120]}")
        key, version, inner = match.groups()
        if key in seen:
            raise ValueError(f"重复键 {key}（行 {line_no}）")
        seen.add(key)
        # 星海本地化按游戏语法保留反斜线转义；这里只还原 YML 外层引号里的转义双引号。
        text = inner.replace('\\"', '"')
        if '\\"' in text:
            raise ValueError(f"还有未还原的转义引号：{key}")
        entries.append(
            {
                "id": len(entries) + 1,
                "key": key,
                "version": version,
                "line": line_no,
                "source": text,
            }
        )
    return entries


def make_token(style: str, number: int) -> str:
    if style.endswith("_spaced"):
        return " " + make_token(style.removesuffix("_spaced"), number) + " "
    code = f"{number:04d}"
    return {
        "braces": "{{PH" + code + "}}",
        "letters": "ZXPH" + code + "XZ",
        "underscores": "__PH" + code + "__",
        "angle": "⟦PH" + code + "⟧",
        "cjk_brackets": "【PH" + code + "】",
        "square": "[[PH" + code + "]]",
        "hash": "#PH" + code + "#",
    }[style]


def mask_text(text: str, style: str | None, next_number: int) -> tuple[str, list[dict], int]:
    if style is None:
        return text, [], next_number
    tokens: list[dict] = []

    def replace(match: re.Match[str]) -> str:
        nonlocal next_number
        token = make_token(style, next_number)
        tokens.append({"token": token, "literal": match.group(0)})
        next_number += 1
        return token

    return PROTECTED.sub(replace, text), tokens, next_number


def style_workbook(ws, text_width: int) -> None:
    navy = "1F4E78"
    white = "FFFFFFFF"
    header_fill = PatternFill("solid", fgColor=navy)
    thin = Side(style="thin", color="D9E2F3")
    border = Border(left=thin, right=thin, top=thin, bottom=thin)
    ws.freeze_panes = "B2"
    ws.auto_filter.ref = f"A1:B{ws.max_row}"
    ws.sheet_view.showGridLines = False
    ws.column_dimensions["A"].width = 9
    ws.column_dimensions["B"].width = text_width
    for cell in ws[1]:
        cell.fill = header_fill
        cell.font = Font(name="Microsoft YaHei", bold=True, color=white)
        cell.alignment = Alignment(horizontal="center", vertical="center")
        cell.border = border
    ws.row_dimensions[1].height = 24
    for row in ws.iter_rows(min_row=2):
        for cell in row:
            cell.font = Font(name="Microsoft YaHei", size=11)
            cell.border = border
            cell.alignment = Alignment(vertical="top", wrap_text=True)
        row[0].alignment = Alignment(horizontal="center", vertical="top")


def build_workbook(rows: list[dict], output: Path) -> None:
    wb = Workbook()
    ws = wb.active
    ws.title = "Translation"
    ws.append(["ID", "Text"])
    for row in rows:
        ws.append([row["id"], row["masked"]])
    style_workbook(ws, 110)
    wb.properties.title = "Ad Astra Origins translation"
    wb.properties.creator = "Localization workflow"
    wb.save(output)


def write_json(path: Path, value: object) -> None:
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def build_pilot(entries: list[dict]) -> None:
    by_key = {entry["key"]: entry for entry in entries}
    tooltip = by_key["decision_adastra_navy_tooltip"]["source"]
    longest = by_key["origin_adastra_effects"]["source"]
    quote = by_key["NAME_Adastra_Colonizer"]["source"]
    definitions = [
        ("plain", None, "Orbital Fleet Program", "plain"),
        ("braces", "braces", tooltip, "decision_adastra_navy_tooltip"),
        ("letters", "letters", tooltip, "decision_adastra_navy_tooltip"),
        ("underscores", "underscores", tooltip, "decision_adastra_navy_tooltip"),
        ("angle", "angle", tooltip, "decision_adastra_navy_tooltip"),
        ("unmasked", None, tooltip, "decision_adastra_navy_tooltip"),
        ("escaped-quote", None, quote, "NAME_Adastra_Colonizer"),
        ("long-braces", "braces", longest, "origin_adastra_effects"),
    ]
    rows: list[dict] = []
    next_number = 1
    for row_id, (name, style, source, key) in enumerate(definitions, 1):
        masked, tokens, next_number = mask_text(source, style, next_number)
        rows.append(
            {
                "id": row_id,
                "name": name,
                "key": key,
                "style": style,
                "source": source,
                "masked": masked,
                "tokens": tokens,
            }
        )
    output_dir = WORK / "pilot"
    output_dir.mkdir(parents=True, exist_ok=True)
    output = output_dir / "adastra_pilot.xlsx"
    build_workbook(rows, output)
    write_json(output_dir / "pilot_map.json", {"rows": rows})
    print(f"试传工作簿：{output}；行数={len(rows)}；占位符数={next_number - 1}")


def build_full(entries: list[dict], style: str, output: Path) -> None:
    rows: list[dict] = []
    next_number = 1
    for entry in entries:
        masked, tokens, next_number = mask_text(entry["source"], style, next_number)
        row = dict(entry)
        row.update({"masked": masked, "tokens": tokens})
        rows.append(row)
    output.parent.mkdir(parents=True, exist_ok=True)
    build_workbook(rows, output)
    write_json(
        WORK / "translation_map.json",
        {
            "source": str(SOURCE),
            "style": style,
            "entries": rows,
            "tokenCount": next_number - 1,
        },
    )
    print(f"完整工作簿：{output}；词条={len(rows)}；占位符={next_number - 1}；样式={style}")

def build_pilot2(entries: list[dict]) -> None:
    by_key = {entry["key"]: entry for entry in entries}
    hint = by_key["adastra_focus_145.hint"]["source"]
    tooltip = by_key["decision_adastra_navy_tooltip"]["source"]
    definitions = [
        ("braces-spaced", "braces_spaced", hint, "adastra_focus_145.hint"),
        ("letters-spaced", "letters_spaced", hint, "adastra_focus_145.hint"),
        ("underscores-spaced", "underscores_spaced", hint, "adastra_focus_145.hint"),
        ("cjk-spaced", "cjk_brackets_spaced", hint, "adastra_focus_145.hint"),
        ("square-spaced", "square_spaced", hint, "adastra_focus_145.hint"),
        ("hash-spaced", "hash_spaced", hint, "adastra_focus_145.hint"),
        ("braces-spaced-tooltip", "braces_spaced", tooltip, "decision_adastra_navy_tooltip"),
        ("letters-spaced-tooltip", "letters_spaced", tooltip, "decision_adastra_navy_tooltip"),
        ("plain", None, "Orbital Fleet Program", "plain"),
    ]
    rows: list[dict] = []
    next_number = 1
    for row_id, (name, style, source, key) in enumerate(definitions, 1):
        masked, tokens, next_number = mask_text(source, style, next_number)
        rows.append(
            {
                "id": row_id,
                "name": name,
                "key": key,
                "style": style,
                "source": source,
                "masked": masked,
                "tokens": tokens,
            }
        )
    output_dir = WORK / "pilot2"
    output_dir.mkdir(parents=True, exist_ok=True)
    output = output_dir / "adastra_pilot2.xlsx"
    build_workbook(rows, output)
    write_json(output_dir / "pilot2_map.json", {"rows": rows})
    print(f"第二轮试传工作簿：{output}；行数={len(rows)}；占位符数={next_number - 1}")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=["pilot", "pilot2", "full"])
    parser.add_argument("--style", default="braces")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    entries = parse_source(SOURCE)
    if args.mode == "pilot":
        build_pilot(entries)
    elif args.mode == "pilot2":
        build_pilot2(entries)
    else:
        if args.style not in {
            "braces", "letters", "underscores", "angle", "cjk_brackets", "square", "hash",
            "braces_spaced", "letters_spaced", "underscores_spaced", "cjk_brackets_spaced",
            "square_spaced", "hash_spaced",
        }:
            raise SystemExit("未知样式")
        output = args.output or (WORK / "adastra_upload.xlsx")
        build_full(entries, args.style, output)


if __name__ == "__main__":
    main()
