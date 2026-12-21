#!/usr/bin/env python3
"""从脚本自身位置解析批处理路径，避免绑定盘符、用户名或仓库目录名。"""

from __future__ import annotations

from pathlib import Path


WORK_ROOT = Path(__file__).resolve().parent
BATCH_DIR = WORK_ROOT.parent


def _find_repo_root() -> Path:
    for candidate in (WORK_ROOT, *WORK_ROOT.parents):
        if (candidate / "翻译记忆").is_dir() and (candidate / "术语本.json").is_file():
            return candidate
    raise RuntimeError(f"找不到包含翻译记忆/和术语本.json的仓库根目录：{WORK_ROOT}")


REPO_ROOT = _find_repo_root()
SOURCE_FILE = BATCH_DIR / "adastra_l_english.yml"
RESULTS_DIR = BATCH_DIR / "结果"
FINAL_FILE = RESULTS_DIR / "adastra_l_simp_chinese.yml"
PROOF_WORK = WORK_ROOT / "校对"
XLSX_WORK = WORK_ROOT / "adastra_xlsx"


def repo_relative(path: Path) -> str:
    """返回仓库内的正斜线相对路径，供记忆条目的 refs/sourceRef 使用。"""
    return path.resolve().relative_to(REPO_ROOT).as_posix()
