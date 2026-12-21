#!/usr/bin/env python3
"""从首轮结果中找出占位符缺失/错序的词条，用多种间隔占位符样式重试。"""

from __future__ import annotations

import json
import re

from openpyxl import load_workbook

from prepare import WORK, build_workbook, mask_text, write_json


def main() -> None:
    root = WORK
    mapping = json.loads((root / "translation_map.json").read_text(encoding="utf-8"))
    returned = root / "task-full-01" / "adastra_l_english.zh-CHS.xlsx"
    sheet = load_workbook(returned).active
    token_pattern = re.compile(r"Z\s*X\s*P\s*H\s*(\d{4})\s*X\s*Z", re.IGNORECASE)
    problem_ids: list[int] = []
    for entry in mapping["entries"]:
        value = sheet.cell(entry["id"] + 1, 2).value or ""
        found = [int(match.group(1)) for match in token_pattern.finditer(value)]
        expected = [int(re.search(r"(\d{4})", token["token"]).group(1)) for token in entry["tokens"]]
        if found != expected:
            problem_ids.append(entry["id"])

    # 三种点号/括号样式加字母复测；每个候选使用独立的四位编号。
    styles = ["letters_spaced", "underscores_spaced", "hash_spaced", "cjk_brackets_spaced"]
    candidate_rows: list[dict] = []
    next_number = 2001
    for original_id in problem_ids:
        entry = mapping["entries"][original_id - 1]
        for style in styles:
            masked, tokens, next_number = mask_text(entry["source"], style, next_number)
            candidate_rows.append(
                {
                    "id": len(candidate_rows) + 1,
                    "originalId": original_id,
                    "key": entry["key"],
                    "style": style,
                    "source": entry["source"],
                    "masked": masked,
                    "tokens": tokens,
                }
            )
    output_dir = root / "repair-01"
    output_dir.mkdir(parents=True, exist_ok=True)
    output = output_dir / "adastra_repair.xlsx"
    build_workbook(candidate_rows, output)
    write_json(
        output_dir / "repair_map.json",
        {"problemIds": problem_ids, "styles": styles, "rows": candidate_rows, "nextNumber": next_number},
    )
    print(f"待重试原词条={len(problem_ids)}；候选行={len(candidate_rows)}；新占位符={next_number - 2001}；文件={output}")


if __name__ == "__main__":
    main()
