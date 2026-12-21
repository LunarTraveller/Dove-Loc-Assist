#!/usr/bin/env python3
"""合并首轮与修复轮译文，还原受保护的游戏标记，输出可直接校对的 XLSX。"""

from __future__ import annotations

import json
import re
import sys
from collections import Counter
from pathlib import Path

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

from prepare import WORK, PROTECTED, write_json
from work_paths import RESULTS_DIR as RESULTS, SOURCE_FILE as SOURCE

sys.stdout.reconfigure(encoding="utf-8")

FIRST_RAW = WORK / "task-full-01" / "adastra_l_english.zh-CHS.xlsx"
REPAIR_RAW = WORK / "repair-01" / "task-01" / "adastra_repair.zh-CHS.xlsx"

LETTERS_TOKEN = re.compile(r"\s*Z\s*X\s*P\s*H\s*(\d{4})\s*X\s*Z\s*", re.IGNORECASE)
HASH_TOKEN = re.compile(r"\s*#\s*P\s*H\s*(\d{4})\s*#\s*", re.IGNORECASE)


def select_translations(mapping: dict, repair: dict, first_ws, repair_ws) -> list[dict]:
    problem_ids = set(repair["problemIds"])
    repair_rows = {
        row["originalId"]: row
        for row in repair["rows"]
        if row["style"] == "hash_spaced"
    }
    selected: list[dict] = []
    for entry in mapping["entries"]:
        original_id = entry["id"]
        if original_id in problem_ids:
            candidate = repair_rows[original_id]
            raw = repair_ws.cell(candidate["id"] + 1, 2).value
            tokens = candidate["tokens"]
            source = "repair-01/hash_spaced"
            pattern = HASH_TOKEN
        else:
            raw = first_ws.cell(original_id + 1, 2).value
            tokens = entry["tokens"]
            source = "task-full-01/letters_spaced"
            pattern = LETTERS_TOKEN
        if not isinstance(raw, str):
            raise ValueError(f"词条 {original_id} 的译文不是字符串")
        selected.append(
            {
                "id": original_id,
                "key": entry["key"],
                "source": entry["source"],
                "raw": raw,
                "tokens": tokens,
                "tokenSource": source,
                "pattern": pattern,
            }
        )
    return selected


def restore_one(row: dict) -> str:
    literal_by_id: dict[str, str] = {}
    for token in row["tokens"]:
        match = re.search(r"(\d{4})", token["token"])
        if not match:
            raise ValueError(f"无效占位符 {token['token']}")
        literal_by_id[match.group(1)] = token["literal"]
    seen: list[str] = []

    def replace(match: re.Match[str]) -> str:
        number = match.group(1)
        if number not in literal_by_id:
            raise ValueError(f"词条 {row['id']} 出现非预期占位符 {match.group(0)!r}")
        seen.append(number)
        return literal_by_id[number]

    restored = row["pattern"].sub(replace, row["raw"])
    expected_ids = list(literal_by_id)
    if seen != expected_ids:
        raise ValueError(f"词条 {row['id']} 占位符缺失、重复或乱序：预期 {len(expected_ids)}，得到 {len(seen)}")
    if LETTERS_TOKEN.search(restored) or HASH_TOKEN.search(restored):
        raise ValueError(f"词条 {row['id']} 还原后仍残留占位符")
    expected = Counter(token["literal"] for token in row["tokens"])
    actual = Counter(PROTECTED.findall(restored))
    if actual != expected:
        raise ValueError(
            f"词条 {row['id']} 还原后的标记计数不一致：预期 {expected.most_common()}；实际 {actual.most_common()}"
        )
    return restored


def notes_for(entry: dict, restored: str) -> str:
    notes: list[str] = []
    legacy_icons = sorted(
        {
            token["literal"]
            for token in entry["tokens"]
            if re.fullmatch(r"£[A-Za-z][A-Za-z0-9_.]*", token["literal"])
        }
    )
    if legacy_icons:
        notes.append("旧式单个£图标：" + "、".join(legacy_icons) + "；按规范校对为成对£XXX£")
    if not re.search(r"[\u4e00-\u9fff]", restored):
        notes.append("仅变量/标记，无需翻译")
    if restored == entry["source"] and re.search(r"[A-Za-z]{3}", restored) and not notes:
        notes.append("译文与原文相同，请核对")
    return "；".join(notes)


def style_raw_restored(workbook, rows: list[dict]) -> None:
    ws = workbook.active
    for index, row in enumerate(rows, 2):
        ws.cell(index, 2).value = row["restored"]
    # 返回文件原有的字体、填充、边框、列宽、筛选、冻结与自动换行全部保留，只改 B 列文本。
    ws.sheet_view.zoomScale = 100


def build_review_workbook(rows: list[dict], output: Path) -> None:
    wb = Workbook()
    ws = wb.active
    ws.title = "译文校对"
    headers = ["ID", "键名", "原文（英文）", "机器译文（待校对）", "校对译文", "提示"]
    ws.append(headers)
    navy = "1F4E78"
    white = "FFFFFFFF"
    header_fill = PatternFill("solid", fgColor=navy)
    edit_fill = PatternFill("solid", fgColor="FFF2CC")
    alt_fill = PatternFill("solid", fgColor="F7FAFD")
    thin = Side(style="thin", color="D9E2F3")
    border = Border(left=thin, right=thin, top=thin, bottom=thin)
    for cell in ws[1]:
        cell.fill = header_fill
        cell.font = Font(name="Microsoft YaHei", bold=True, color=white)
        cell.alignment = Alignment(horizontal="center", vertical="center")
        cell.border = border
    ws.row_dimensions[1].height = 26

    for index, row in enumerate(rows, 2):
        ws.cell(index, 1, row["id"])
        ws.cell(index, 2, row["key"])
        ws.cell(index, 3, row["source"])
        ws.cell(index, 4, row["restored"])
        ws.cell(index, 5, "")
        ws.cell(index, 6, row["notes"])
        for col in range(1, 7):
            cell = ws.cell(index, col)
            cell.font = Font(name="Consolas" if col == 2 else "Microsoft YaHei", size=10)
            cell.border = border
            cell.alignment = Alignment(vertical="top", wrap_text=col in (2, 3, 4, 5, 6))
            if index % 2 == 1 and col != 5:
                cell.fill = alt_fill
        ws.cell(index, 1).alignment = Alignment(horizontal="center", vertical="top")
        ws.cell(index, 5).fill = edit_fill

    widths = {"A": 8, "B": 38, "C": 72, "D": 72, "E": 72, "F": 34}
    for col, width in widths.items():
        ws.column_dimensions[col].width = width
    ws.freeze_panes = "D2"
    ws.auto_filter.ref = f"A1:F{ws.max_row}"
    ws.sheet_view.showGridLines = False
    ws.sheet_view.zoomScale = 90
    ws.print_title_rows = "1:1"
    wb.properties.title = "Ad Astra Origins 中文译文校对稿"
    wb.properties.subject = "有道文档翻译（domain=4 游戏领域）机器初稿；待人工校对"
    wb.properties.creator = "Localization workflow"
    wb.save(output)


def main() -> None:
    mapping = json.loads((WORK / "translation_map.json").read_text(encoding="utf-8"))
    repair = json.loads((WORK / "repair-01" / "repair_map.json").read_text(encoding="utf-8"))
    first_wb = load_workbook(FIRST_RAW)
    repair_wb = load_workbook(REPAIR_RAW)
    selected = select_translations(mapping, repair, first_wb.active, repair_wb.active)
    rows: list[dict] = []
    for row, entry in zip(selected, mapping["entries"], strict=True):
        restored = restore_one(row)
        rows.append(
            {
                "id": row["id"],
                "key": row["key"],
                "source": row["source"],
                "restored": restored,
                "tokenSource": row["tokenSource"],
                "tokenCount": len(row["tokens"]),
                "notes": notes_for(entry, restored),
            }
        )

    RESULTS.mkdir(parents=True, exist_ok=True)
    raw_output = RESULTS / "adastra_l_english.zh-CHS.xlsx"
    review_output = RESULTS / "adastra_l_english_校对稿.xlsx"
    style_raw_restored(first_wb, rows)
    first_wb.save(raw_output)
    build_review_workbook(rows, review_output)

    report = {
        "source": str(SOURCE),
        "flowNumber": "E601CABE011240A1B9423846602A56B9",
        "repairFlowNumber": "D5E031E475754449A3509064BB99C377",
        "entries": len(rows),
        "tokensRestored": sum(row["tokenCount"] for row in rows),
        "firstPassEntriesKept": sum(1 for row in rows if row["tokenSource"].startswith("task-full")),
        "repairEntriesUsed": sum(1 for row in rows if row["tokenSource"].startswith("repair")),
        "notesCounts": dict(Counter(note for row in rows for note in row["notes"].split("；") if note)),
        "outputs": [str(raw_output), str(review_output)],
        "rows": rows,
    }
    write_json(WORK / "audit_report.json", report)
    print(json.dumps({key: report[key] for key in report if key != "rows"}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
