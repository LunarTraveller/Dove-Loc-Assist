#!/usr/bin/env python3
"""将用户确认的最终 YML 写入本地翻译记忆，并把已解决术语移出待确认表。"""

from __future__ import annotations

import json
import os
import re
import sys
from collections import OrderedDict
from pathlib import Path

ROOT = Path(r"E:\群星汉化")
MEMORY = ROOT / "翻译记忆"
SOURCE = ROOT / "插件" / "有道-API路径" / "批量文本测试" / "adastra_l_english.yml"
FINAL = ROOT / "插件" / "有道-API路径" / "批量文本测试" / "结果" / "adastra_l_simp_chinese.yml"
PROJECT = "Ad Astra – Origins"
DATE = "2026-12-20"
ENTRY = re.compile(r'^ ([^\s:#][^:]*):(\d+) "(.*)"$')

sys.stdout.reconfigure(encoding="utf-8")


def parse(path: Path) -> list[tuple[str, str]]:
    rows: list[tuple[str, str]] = []
    for line in path.read_text(encoding="utf-8-sig").splitlines():
        match = ENTRY.fullmatch(line)
        if match:
            rows.append((match.group(1), match.group(3).replace('\\"', '"')))
    return rows


def write_jsonl(path: Path, records: list[dict]) -> None:
    data = "".join(json.dumps(record, ensure_ascii=False, separators=(",", ":")) + "\n" for record in records)
    temp = path.with_name(path.name + ".tmp")
    temp.write_text(data, encoding="utf-8", newline="\n")
    os.replace(temp, path)


def term_records() -> list[dict]:
    # (英文术语, 最终确认译法, 变体, 语境, 备注)
    definitions = [
        ("Ad Astra", "Ad Astra", ["Ad Astra – Origins"], "模组名/起源名/焦点名", "保留拉丁文专名，不音译。"),
        ("Ascent", "飞升", ["the Ascent"], "模组核心进程；发现超空间引擎后完成", "原待确认事项已解决。"),
        ("Legacy of the Ascent", "飞升遗产", [], "完成飞升后获得的永久遗产", "与 Ascent 的定名一致；原待确认事项已解决。"),
        ("Trial of the Ascent", "飞升试炼", [], "遗产/试炼名称", ""),
        ("Long Ascent", "漫长飞升", [], "遗产名称前缀", ""),
        ("Prepared Ascent", "蓄势飞升", [], "遗产名称前缀", ""),
        ("Beyond the Stars", "星之彼岸", [], "模组局势名", ""),
        ("Hyperspace Drive", "超空间引擎", ["Hyperdrive", "hyperdrive"], "科技/舰船部件", "统一使用《群星》通用译名。"),
        ("period technology", "时代科技", ["period technologies"], "模组时代研究机制", ""),
        ("founding technology", "奠基科技", ["founding technologies"], "超空间引擎前置科技", ""),
        ("emergence", "破茧而出", ["Emergence"], "文明突破束缚、进入银河的核心进程", ""),
        ("Machine Age", "机械时代", [], "模组时代名", ""),
        ("Space Exploration Program", "太空探索计划", ["Space Exploration Programme"], "轨道/太空计划", ""),
        ("Orbital Construction Program", "轨道建设计划", ["Orbital Construction Programme"], "轨道/太空计划", ""),
        ("Colonization Program", "殖民计划", ["Colonization Programme", "Colonisation Programme"], "殖民计划", ""),
        ("Hyperspace Program", "超空间计划", ["Hyperspace Programme"], "超空间里程碑计划", ""),
        ("Starbase Program", "恒星基地计划", ["Starbase Programme"], "恒星基地建设计划", ""),
        ("Orbital Fleet Program", "轨道舰队计划", ["Orbital Fleet Programme", "Military Fleet Programme"], "轨道舰队计划", ""),
        ("National Programme", "国家计划", ["National Program"], "民用发展方向计划", ""),
        ("First Outpost", "首座前哨站", [], "轨道里程碑", ""),
        ("Orbital Infrastructure", "轨道基础设施", [], "轨道里程碑", ""),
        ("Hyperspace Equations", "超空间方程", [], "焦点名称", ""),
        ("Deep Probe", "深空探测", [], "早期太空时代里程碑", ""),
        ("First Satellite", "首颗卫星", [], "早期太空时代里程碑", ""),
        ("First Satellites", "首批人造卫星", [], "早期太空时代修正", ""),
        ("Crewed Flight", "载人飞行", [], "早期太空时代里程碑/修正", ""),
        ("First Crewed Flight", "首次载人飞行", [], "早期太空时代决议名", ""),
        ("Stellar Dawn", "群星黎明", [], "临时修正名", ""),
        ("Careful Continuity", "审慎延续", [], "飞升对策", ""),
        ("Forced March", "强行军", [], "飞升对策", ""),
        ("Eyes on the Sky", "仰望星空", [], "飞升对策", ""),
        ("Great Survey", "大勘测", [], "焦点名称", ""),
        ("Great Harvests", "大丰收", [], "时代动员决议", ""),
        ("Great Mining Levy", "采矿大征调", [], "时代动员决议", ""),
        ("Forced Cadences", "赶工节拍", [], "时代动员决议", ""),
        ("Scientific Legacy", "科学遗产", [], "飞升遗产选项", ""),
        ("Industrial Legacy", "工业遗产", [], "飞升遗产选项", ""),
        ("Civic Legacy", "制度遗产", [], "飞升遗产选项", ""),
        ("Pioneer Legacy", "先驱遗产", [], "飞升遗产选项", ""),
        ("Orbital Legacy", "轨道遗产", [], "飞升遗产选项", ""),
        ("Slumbering Galaxy", "沉睡的银河", [], "飞升遗产修正", ""),
        ("Dormant Empire", "蛰伏帝国", [], "帝国类型", ""),
        ("Artifact Reverse-Engineering", "文物逆向工程", [], "飞升遗产修正", ""),
        ("Ablative Shield", "烧蚀护盾", [], "早期太空计划科技", ""),
        ("Information Theory", "信息论", [], "早期太空计划科技", ""),
        ("Electronics", "电子学", [], "早期太空计划科技", ""),
        ("Astronomical Observatory", "天文观测台", [], "观测建筑", ""),
        ("Radio Array", "射电阵列", [], "天文观测台升级", ""),
        ("Orbital Array", "轨道阵列", [], "天文观测台升级", ""),
        ("Sky-Facing Civilization", "仰望天空的文明", [], "文明性格", ""),
        ("Inward-Turned Civilization", "内向自守的文明", [], "文明性格", ""),
        ("Confined Civilization", "困守母星的文明", [], "文明性格", ""),
        ("United Society", "社会团结", [], "飞升进程状态", ""),
        ("Flourishing Research", "研究繁荣", [], "飞升进程状态", ""),
    ]
    records = []
    refs = [
        "插件/有道-API路径/批量文本测试/结果/adastra_l_simp_chinese.yml",
        "插件/有道-API路径/批量文本测试/adastra_l_english.yml",
    ]
    for index, (term, translation, variants, context, note) in enumerate(definitions, 1):
        records.append(
            {
                "id": f"term-{index:06d}",
                "status": "confirmed",
                "project": PROJECT,
                "term": term,
                "translation": translation,
                "variants": variants,
                "caseSensitive": False,
                "note": note,
                "context": context,
                "refs": refs,
                "confirmedAt": DATE,
            }
        )
    return records


def main() -> None:
    english = parse(SOURCE)
    chinese = parse(FINAL)
    if len(english) != 720 or len(chinese) != 720 or [key for key, _ in english] != [key for key, _ in chinese]:
        raise SystemExit("最终 YML 与英文源文件的键或数量不一致")

    # 记忆按 source 去重；同一 source 的多个键在 notes 中保留。
    grouped: OrderedDict[str, dict] = OrderedDict()
    for (key, source), (same_key, target) in zip(english, chinese, strict=True):
        if key != same_key:
            raise SystemExit(f"键错位：{key} / {same_key}")
        if source not in grouped:
            grouped[source] = {"target": target, "keys": [key]}
        elif grouped[source]["target"] != target:
            raise SystemExit(f"同一 source 出现不同译文，需按语境拆分：{key}")
        else:
            grouped[source]["keys"].append(key)
    tm_records = []
    for index, (source, value) in enumerate(grouped.items(), 1):
        tm_records.append(
            {
                "id": f"tm-{index:06d}",
                "status": "confirmed",
                "project": PROJECT,
                "source": source,
                "target": value["target"],
                "context": "Ad Astra – Origins / 最终本地化文本",
                "sourceRef": "插件/有道-API路径/批量文本测试/结果/adastra_l_simp_chinese.yml",
                "notes": "本地化键：" + "、".join(value["keys"]),
                "confirmedAt": DATE,
            }
        )

    terms = term_records()
    source_corpus = "\n".join(source for _, source in english).casefold()
    target_corpus = "\n".join(target for _, target in chinese)
    for record in terms:
        if record["term"].casefold() not in source_corpus:
            raise SystemExit(f"术语英文未在源文出现：{record['term']}")
        if record["translation"] not in target_corpus:
            raise SystemExit(f"术语译法未在成品出现：{record['term']} => {record['translation']}")

    for name in ("翻译记忆.jsonl", "已确认译法.jsonl"):
        path = MEMORY / name
        if path.stat().st_size != 0:
            raise SystemExit(f"{path} 已非空；本脚本已停止，避免覆盖其他记忆。")

    write_jsonl(MEMORY / "翻译记忆.jsonl", tm_records)
    write_jsonl(MEMORY / "已确认译法.jsonl", terms)

    pending_path = MEMORY / "待确认译法.jsonl"
    pending = [json.loads(line) for line in pending_path.read_text(encoding="utf-8").splitlines() if line.strip()]
    resolved_terms = {"Ascent", "Legacy of the Ascent"}
    remaining = [
        record for record in pending
        if not (record.get("project") == PROJECT and record.get("term") in resolved_terms)
    ]
    write_jsonl(pending_path, remaining)
    print(json.dumps({
        "translationMemoryRecords": len(tm_records),
        "coveredKeys": len(english),
        "sharedSourceStrings": sum(1 for value in grouped.values() if len(value["keys"]) > 1),
        "confirmedTermRecords": len(terms),
        "removedPendingRecords": len(pending) - len(remaining),
        "remainingPendingRecords": len(remaining),
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
