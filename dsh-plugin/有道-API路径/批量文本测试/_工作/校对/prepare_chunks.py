#!/usr/bin/env python3
"""把当前中文 YML 与英文原文组成校对工作包，并按英文篇幅切成 8 个连续分块。"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

WORK_PARENT = Path(__file__).resolve().parents[1]
if str(WORK_PARENT) not in sys.path:
    sys.path.insert(0, str(WORK_PARENT))
from work_paths import FINAL_FILE as CURRENT, PROOF_WORK as WORK, SOURCE_FILE as SOURCE  # noqa: E402

ENTRY = re.compile(r'^ ([^\s:#][^:]*):(\d+) "(.*)"$')

sys.stdout.reconfigure(encoding="utf-8")


def parse(path: Path) -> dict[str, str]:
    result: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8-sig").splitlines():
        match = ENTRY.fullmatch(line)
        if not match:
            continue
        key, _version, value = match.groups()
        result[key] = value.replace('\\"', '"')
    return result


def main() -> None:
    english = parse(SOURCE)
    current = parse(CURRENT)
    if list(english) != list(current):
        raise SystemExit("键顺序不一致")
    rows = [
        {
            "id": index,
            "key": key,
            "source": english[key],
            "current": current[key],
        }
        for index, key in enumerate(english, 1)
    ]
    WORK.mkdir(parents=True, exist_ok=True)
    with (WORK / "entries.jsonl").open("w", encoding="utf-8", newline="\n") as handle:
        for row in rows:
            handle.write(json.dumps(row, ensure_ascii=False) + "\n")

    # 按英文长度做连续分块，目标 8 块；切点尽量落在累计篇幅的等分处。
    total = sum(len(row["source"]) for row in rows)
    target = total / 8
    chunks: list[list[dict]] = []
    current_chunk: list[dict] = []
    cumulative = 0
    for index, row in enumerate(rows):
        cumulative += len(row["source"])
        current_chunk.append(row)
        remaining_rows = len(rows) - index - 1
        if len(chunks) < 7 and cumulative >= target * (len(chunks) + 1) and remaining_rows >= 8 - len(chunks) - 1:
            chunks.append(current_chunk)
            current_chunk = []
    if current_chunk:
        chunks.append(current_chunk)

    folder = WORK / "chunks"
    folder.mkdir(exist_ok=True)
    index_rows = []
    for number, chunk in enumerate(chunks, 1):
        stem = f"chunk{number:02d}"
        with (folder / f"{stem}.jsonl").open("w", encoding="utf-8", newline="\n") as handle:
            for row in chunk:
                handle.write(json.dumps(row, ensure_ascii=False) + "\n")
        blocks = []
        for row in chunk:
            blocks.append(
                f"@@ ID {row['id']} | {row['key']}\n[原文]\n{row['source']}\n[现译]\n{row['current']}\n"
            )
        (folder / f"{stem}.txt").write_text("\n".join(blocks), encoding="utf-8", newline="\n")
        info = {
            "chunk": number,
            "firstId": chunk[0]["id"],
            "lastId": chunk[-1]["id"],
            "count": len(chunk),
            "englishChars": sum(len(row["source"]) for row in chunk),
            "sourceFile": str(folder / f"{stem}.txt"),
            "resultFile": str(folder / f"{stem}_result.jsonl"),
        }
        index_rows.append(info)
        print(json.dumps(info, ensure_ascii=False))
    (folder / "index.json").write_text(json.dumps(index_rows, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("total rows", len(rows), "total chars", total)
if __name__ == "__main__":
    main()
