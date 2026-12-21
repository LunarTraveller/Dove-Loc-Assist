#!/usr/bin/env python3
"""检查一个翻译分块结果的结构、覆盖和游戏标记完整性。"""

from __future__ import annotations

import json
import re
import sys
from collections import Counter
from pathlib import Path

BASE = Path(__file__).resolve().parent
PROTECTED = re.compile(r"£[^£\s]+£|£[A-Za-z][A-Za-z0-9_.]*|\$[^$\r\n]*\$|\[[^\]\r\n]*\]|§[^\r\n]|\\[\s\S]")
LEFT_TOKEN = re.compile(r"(?i)zxph\d{4}xz|#\s*ph\d{4}\s*#")


def main() -> None:
    if len(sys.argv) != 2 or not re.fullmatch(r"chunk\d{2}", sys.argv[1]):
        raise SystemExit("用法：python check_chunk_result.py chunkXX")
    name = sys.argv[1]
    inputs = [json.loads(line) for line in (BASE / "chunks" / f"{name}.jsonl").read_text(encoding="utf-8").splitlines() if line]
    path = BASE / "chunks" / f"{name}_result.jsonl"
    if not path.exists():
        raise SystemExit(f"结果文件尚未生成：{path}")
    errors: list[str] = []
    try:
        rows = [json.loads(line) for line in path.read_text(encoding="utf-8-sig").splitlines() if line.strip()]
    except Exception as error:
        raise SystemExit(f"JSONL 解析失败：{error}")
    if len(rows) != len(inputs):
        errors.append(f"行数 {len(rows)}，应为 {len(inputs)}")
    expected_ids = [row["id"] for row in inputs]
    actual_ids = [row.get("id") for row in rows]
    if actual_ids != expected_ids:
        errors.append(f"ID 顺序/覆盖不符：首差异 {next(((a,b) for a,b in zip(actual_ids, expected_ids) if a!=b), None)}")
    by_id = {row.get("id"): row for row in rows}
    punctuation_warns = []
    for source in inputs:
        row = by_id.get(source["id"])
        if not row:
            continue
        translation = row.get("translation")
        if not isinstance(translation, str) or not translation.strip():
            errors.append(f"ID {source['id']} 译文为空或不是字符串")
            continue
        extra_keys = set(row) - {"id", "translation"}
        if extra_keys:
            errors.append(f"ID {source['id']} 多余字段 {sorted(extra_keys)}")
        if translation != translation.strip():
            errors.append(f"ID {source['id']} 首尾有空格")
        if any(ord(c) < 32 for c in translation):
            errors.append(f"ID {source['id']} 含真实控制字符/换行")
        if LEFT_TOKEN.search(translation):
            errors.append(f"ID {source['id']} 残留占位符")
        expected = Counter(PROTECTED.findall(source["source"]))
        actual = Counter(PROTECTED.findall(translation))
        if expected != actual:
            errors.append(f"ID {source['id']} 标记不一致：缺 {dict(expected-actual)}；多 {dict(actual-expected)}")
        # 只作提示，不阻断：中文里残留半角标点或 ASCII 直引号。
        if re.search(r'["]|[,;:!?](?![A-Za-z0-9_])', re.sub(r"£[^£]+£|\$[^$]+\$|\[[^\]]+\]|§.|\\.", "", translation)):
            punctuation_warns.append(source["id"])
    print(f"{name}: 输入 {len(inputs)}，结果 {len(rows)}，错误 {len(errors)}，标点提示 {len(punctuation_warns)}")
    for error in errors[:60]:
        print("ERROR", error)
    if punctuation_warns:
        print("标点提示 IDs:", punctuation_warns[:80])
    if errors:
        raise SystemExit(1)
    print("结构与标记自检通过（标点提示仅提醒，不影响退出码）")


if __name__ == "__main__":
    main()
