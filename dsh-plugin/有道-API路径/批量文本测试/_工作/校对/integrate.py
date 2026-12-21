#!/usr/bin/env python3
"""合并八个校对分块，校验后写回最终中文 YML。"""

from __future__ import annotations

import json
import re
import shutil
import sys
from collections import Counter
from pathlib import Path

WORK_PARENT = Path(__file__).resolve().parents[1]
if str(WORK_PARENT) not in sys.path:
    sys.path.insert(0, str(WORK_PARENT))
from work_paths import FINAL_FILE as OUTPUT, PROOF_WORK as WORK, SOURCE_FILE as SOURCE  # noqa: E402

CHUNKS = WORK / "chunks"
BACKUP = WORK / "before_proofreading.yml"
ENTRY = re.compile(r'^ ([^\s:#][^:]*):(\d+) "(.*)"$')
PROTECTED = re.compile(r"£[^£\s]+£|£[A-Za-z][A-Za-z0-9_.]*|\$[^$\r\n]*\$|\[[^\]\r\n]*\]|§[^\r\n]|\\[\s\S]")
PLACEHOLDER = re.compile(r"(?i)zxph\d{4}xz|#\s*ph\d{4}\s*#")

sys.stdout.reconfigure(encoding="utf-8")


def encode_value(text: str) -> str:
    if not isinstance(text, str) or not text or text != text.strip():
        raise ValueError("译文为空或首尾有空白")
    if any(ord(char) < 32 for char in text):
        raise ValueError("译文含实际控制字符")
    return text.replace('"', '\\"')


def main() -> None:
    entries = [json.loads(line) for line in (WORK / "entries.jsonl").read_text(encoding="utf-8").splitlines() if line]
    by_id = {entry["id"]: entry for entry in entries}
    final: dict[int, str] = {}
    for number in range(1, 9):
        path = CHUNKS / f"chunk{number:02d}_result.jsonl"
        if not path.exists():
            raise SystemExit(f"缺少结果：{path}")
        rows = [json.loads(line) for line in path.read_text(encoding="utf-8-sig").splitlines() if line.strip()]
        for row in rows:
            row_id = row.get("id")
            if row_id in final:
                raise ValueError(f"ID 重复：{row_id}")
            if set(row) - {"id", "translation"}:
                raise ValueError(f"ID {row_id} 有多余字段")
            final[row_id] = row.get("translation")
    if list(final) != list(range(1, len(entries) + 1)):
        missing = sorted(set(range(1, len(entries) + 1)) - set(final))
        extra = sorted(set(final) - set(range(1, len(entries) + 1)))
        raise ValueError(f"ID 不完整：缺 {missing[:20]}，多 {extra[:20]}")

    # 用户直接改过的十条“时代锁”保持其用词；仅将第 44 条的时代名统一为“机械时代”。
    for row_id in range(37, 47):
        final[row_id] = by_id[row_id]["current"]
    final[44] = final[44].replace("机器时代", "机械时代")

    errors: list[str] = []
    for entry in entries:
        translation = final[entry["id"]]
        try:
            encode_value(translation)
        except ValueError as error:
            errors.append(f"ID {entry['id']} {entry['key']}: {error}")
            continue
        if PLACEHOLDER.search(translation):
            errors.append(f"ID {entry['id']} {entry['key']}: 残留占位符")
        expected = Counter(PROTECTED.findall(entry["source"]))
        actual = Counter(PROTECTED.findall(translation))
        if expected != actual:
            errors.append(
                f"ID {entry['id']} {entry['key']}: 标记不一致，缺 {dict(expected - actual)}，多 {dict(actual - expected)}"
            )
    if errors:
        for error in errors:
            print("ERROR", error)
        raise SystemExit(1)

    if not BACKUP.exists():
        shutil.copyfile(OUTPUT, BACKUP)
    source_text = SOURCE.read_bytes().decode("utf-8-sig")
    output_lines: list[str] = []
    seen: list[str] = []
    for line in source_text.split("\n"):
        if line == "l_english:":
            output_lines.append("l_simp_chinese:")
            continue
        match = ENTRY.fullmatch(line)
        if not match:
            output_lines.append(line)
            continue
        key, version, _english = match.groups()
        row_id = len(seen) + 1
        if entries[row_id - 1]["key"] != key:
            raise ValueError(f"源键顺序不一致：{key}")
        seen.append(key)
        output_lines.append(f' {key}:{version} "{encode_value(final[row_id])}"')
    if len(seen) != len(entries):
        raise ValueError("输出词条数不正确")

    text = "\n".join(output_lines)
    OUTPUT.write_bytes(b"\xef\xbb\xbf" + text.encode("utf-8"))

    # 重新解析成品，核对键、文本与全部标记。
    reparsed = OUTPUT.read_bytes().decode("utf-8-sig").split("\n")
    verified = 0
    for line in reparsed:
        match = ENTRY.fullmatch(line)
        if not match:
            continue
        key, version, escaped = match.groups()
        decoded = escaped.replace('\\"', '"')
        expected_id = verified + 1
        if decoded != final[expected_id] or key != entries[expected_id - 1]["key"]:
            raise ValueError(f"写回校验失败：{key}")
        verified += 1
    if verified != len(entries):
        raise ValueError("写回条数不匹配")

    changed = [entry["id"] for entry in entries if final[entry["id"]] != entry["current"]]
    report = {
        "output": str(OUTPUT),
        "entries": len(entries),
        "changedFromMachineDraft": len(changed),
        "unchangedFromMachineDraft": len(entries) - len(changed),
        "userEditedRowsPreserved": list(range(37, 47)),
        "protectedTokens": sum(len(PROTECTED.findall(entry["source"])) for entry in entries),
        "allTokenCountsMatch": True,
        "bytes": OUTPUT.stat().st_size,
    }
    (WORK / "proofread_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    print("\nChanged ID ranges:")
    run = []
    for row_id in changed:
        if not run or row_id == run[-1] + 1:
            run.append(row_id)
        else:
            print(f"  {run[0]}–{run[-1]} ({len(run)})")
            run = [row_id]
    if run:
        print(f"  {run[0]}–{run[-1]} ({len(run)})")


if __name__ == "__main__":
    main()
