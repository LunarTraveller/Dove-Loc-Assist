#!/usr/bin/env python3
"""把校对稿工作簿导出为简体中文 Stellaris 本地化 YML。

优先使用“校对译文”，为空时使用当前工作簿里可能已被直接修改的“机器译文”。
源 YML 只读，用作键、版本、注释、空行和顺序的模板。
"""

from __future__ import annotations

import json
import re
import sys
from collections import Counter
from pathlib import Path

from openpyxl import load_workbook

from prepare import PROTECTED, ROOT, WORK
from finalize import LETTERS_TOKEN, HASH_TOKEN

sys.stdout.reconfigure(encoding="utf-8")

SOURCE = ROOT / "批量" / "adastra_l_english.yml"
WORKBOOK = ROOT / "批量" / "结果" / "adastra_l_english_校对稿.xlsx"
OUTPUT = ROOT / "批量" / "结果" / "adastra_l_simp_chinese.yml"
AUDIT_BASELINE = WORK / "audit_report.json"
ENTRY = re.compile(r'^ ([^\s:#][^:]*):(\d+) "(.*)"$')


def encode_value(text: str) -> str:
    if not isinstance(text, str):
        raise ValueError(f"译文不是字符串：{type(text).__name__}")
    # 游戏标记里的反斜线转义（尤其 \n）必须保留两个字面字符，不能重复转义。
    if any(ord(char) < 32 for char in text):
        raise ValueError(f"译文含实际控制字符：{text[:80]!r}")
    return text.replace('"', '\\"')


def main() -> None:
    workbook = load_workbook(WORKBOOK, data_only=True)
    if len(workbook.sheetnames) != 1:
        raise ValueError("校对稿应只有一个工作表")
    ws = workbook.active
    headers = [ws.cell(1, col).value for col in range(1, 7)]
    if headers != ["ID", "键名", "原文（英文）", "机器译文（待校对）", "校对译文", "提示"]:
        raise ValueError("校对稿表头与预期不符")

    baseline = {
        row["id"]: row
        for row in json.loads(AUDIT_BASELINE.read_text(encoding="utf-8"))["rows"]
    }
    translations: dict[str, str] = {}
    edited_machine: list[int] = []
    filled_proofread: list[int] = []
    for row_index in range(2, ws.max_row + 1):
        row_id = ws.cell(row_index, 1).value
        key = ws.cell(row_index, 2).value
        source = ws.cell(row_index, 3).value
        machine = ws.cell(row_index, 4).value
        proofread = ws.cell(row_index, 5).value
        if row_id != row_index - 1 or not isinstance(key, str) or not isinstance(machine, str):
            raise ValueError(f"校对稿第 {row_index} 行结构无效")
        if key in translations:
            raise ValueError(f"校对稿键重复：{key}")
        current = proofread if isinstance(proofread, str) and proofread.strip() else machine
        translations[key] = current
        if isinstance(proofread, str) and proofread.strip():
            filled_proofread.append(row_id)
        if machine != baseline[row_id]["restored"]:
            edited_machine.append(row_id)
        audit = baseline[row_id]
        if key != audit["key"] or source != audit["source"] or current != current.strip():
            raise ValueError(f"校对稿第 {row_index} 行的键/原文/空白不符合预期")
        if Counter(PROTECTED.findall(current)) != Counter(PROTECTED.findall(source)):
            raise ValueError(f"校对稿第 {row_index} 行 {key} 的游戏标记与原文不一致")
        if LETTERS_TOKEN.search(current) or HASH_TOKEN.search(current):
            raise ValueError(f"校对稿第 {row_index} 行仍含占位符")

    raw = SOURCE.read_bytes()
    if not raw.startswith(b"\xef\xbb\xbf"):
        raise ValueError("源 YML 缺少预期 UTF-8 BOM")
    source_text = raw.decode("utf-8-sig")
    lines = source_text.split("\n")
    output_lines: list[str] = []
    seen: list[str] = []
    non_entry_lines_before = []
    for line in lines:
        if line == "l_english:":
            output_lines.append("l_simp_chinese:")
            continue
        match = ENTRY.fullmatch(line)
        if not match:
            output_lines.append(line)
            non_entry_lines_before.append(line)
            continue
        key, version, _english = match.groups()
        if key not in translations:
            raise ValueError(f"源 YML 键不在校对稿中：{key}")
        seen.append(key)
        output_lines.append(f' {key}:{version} "{encode_value(translations[key])}"')
    if seen != list(translations):
        raise ValueError("源 YML 与校对稿的键顺序或键集不一致")
    if len(seen) != 720 or len(translations) != 720:
        raise ValueError("导出词条数不是 720")

    output_bytes = b"\xef\xbb\xbf" + "\n".join(output_lines).encode("utf-8")
    OUTPUT.write_bytes(output_bytes)

    # 重新解析刚写出的 YML，做键、版本、顺序、标记及文本的往返验证。
    reparsed = OUTPUT.read_bytes().decode("utf-8-sig").split("\n")
    verified: list[tuple[str, str, str]] = []
    non_entry_lines_after = []
    for line in reparsed:
        if line == "l_simp_chinese:":
            continue
        match = ENTRY.fullmatch(line)
        if not match:
            non_entry_lines_after.append(line)
            continue
        key, version, escaped = match.groups()
        decoded = escaped.replace('\\"', '"')
        if decoded != translations[key]:
            raise ValueError(f"写回后的译文不一致：{key}")
        verified.append((key, version, decoded))
    if [key for key, _, _ in verified] != list(translations):
        raise ValueError("写回后的键顺序不一致")
    if non_entry_lines_after != non_entry_lines_before:
        raise ValueError("注释、空行或根行结构在导出后发生变化")
    source_entries = [ENTRY.fullmatch(line).groups() for line in lines if ENTRY.fullmatch(line)]
    if [(key, version) for key, version, _ in verified] != [(key, version) for key, version, _ in source_entries]:
        raise ValueError("写回后的键或版本与原 YML 不一致")

    report = {
        "output": str(OUTPUT),
        "bytes": len(output_bytes),
        "entries": len(verified),
        "root": "l_simp_chinese:",
        "encoding": "UTF-8 with BOM",
        "sourceLineEndings": "LF",
        "proofreadColumnFilled": len(filled_proofread),
        "machineColumnEditedRows": edited_machine,
        "usedColumn": "校对译文（非空项）；其余使用机器译文列的当前值",
        "markersEqualOriginal": True,
        "commentsAndBlankLinesPreserved": True,
    }
    (WORK / "yml_export_report.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
