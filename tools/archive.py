"""为 Harmony 建立开发记录、封存已提交的版本，并独立验证本机备份。"""

import argparse
import hashlib
import re
import subprocess
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def git(*args, cwd=ROOT):
    return subprocess.run(
        ["rtk", "proxy", "git", *args], cwd=cwd, check=True,
        stdout=subprocess.PIPE, text=True,
    ).stdout.strip()


def digest(path):
    value = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            value.update(chunk)
    return value.hexdigest()


def inventory(folder, bundle, version, commit):
    lines = [f"# Harmony {version} 本机清单", "", f"Git 提交 `{commit}`", "",
             "## SHA-256", "", "```text", f"{digest(bundle)}  {bundle.name}"]
    for path in sorted((folder / "素材").rglob("*")):
        if path.is_symlink():
            raise SystemExit("素材请使用本机文件，移除符号链接后再试。")
        if path.is_file() and path.name != ".DS_Store":
            lines.append(f"{digest(path)}  {path.relative_to(folder)}")
    return "\n".join([*lines, "```", ""])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("start", "seal", "verify"))
    parser.add_argument("version", help="例如 v0.1 或 v0.1.1")
    parser.add_argument("title", nargs="?", help="仅在 start 时填写")
    args = parser.parse_args()
    version = args.version
    if not re.fullmatch(r"v[0-9]+\.[0-9]+(?:\.[0-9]+)?", version):
        parser.error("版本应写成 v0.1 或 v0.1.1")
    if (args.action == "start") != (args.title is not None):
        parser.error("仅 start 需要提供标题")
    if args.title is not None and (not args.title.strip() or re.search(r"[\[\]\r\n]", args.title)):
        parser.error("标题请用一行非空文本，避免方括号")

    record = ROOT / "versions" / f"{version}.md"
    index = ROOT / "README.md"
    folder = ROOT / "留存" / version
    bundle = folder / f"Harmony-{version}.bundle"
    manifest = folder / "清单.md"
    ref = f"refs/tags/{version}"
    tagged = git("tag", "--list", version)
    if any(path.is_symlink() for path in (folder.parent, folder, folder / "素材")):
        raise SystemExit("请使用本机归档目录，禁止通过符号链接读写。")

    if args.action == "start":
        if record.exists() or folder.exists() or tagged:
            raise SystemExit("版本已存在，请继续原记录或换新版本号。")
        date = datetime.now(timezone(timedelta(hours=8))).date()
        template = record.with_name("模板.md").read_text(encoding="utf-8")
        (folder / "素材").mkdir(parents=True)
        with record.open("x", encoding="utf-8") as file:
            file.write(template.format(version=version, title=args.title, date=date))
        with index.open("a", encoding="utf-8") as file:
            file.write(f"- [{version} · {args.title}](versions/{version}.md) · {date}\n")
        print(f"已建立 {record} 和 {folder / '素材'}")
        return

    if args.action == "seal":
        if bundle.exists() or manifest.exists():
            raise SystemExit("已有本机归档，请用 verify 检查。禁止覆盖。")
        if not record.is_file():
            raise SystemExit("请先用 start 建立本版记录。")
        if git("status", "--porcelain", "--untracked-files=normal"):
            raise SystemExit("工作区有未提交内容。请核对版本范围后先提交。")
        note = git("show", f"HEAD:versions/{version}.md")
        if not note.startswith(f"# {version} · ") or "待填" in note:
            raise SystemExit("请检查版本标题，补齐记录中的待填项并提交。")
        if f"](versions/{version}.md)" not in index.read_text(encoding="utf-8"):
            raise SystemExit("请将版本记录加入 README.md 时间线。")
        (folder / "素材").mkdir(parents=True, exist_ok=True)
        head = git("rev-parse", "HEAD")
        if not tagged:
            git("tag", "-a", version, head, "-m", note.splitlines()[0][2:])
        if git("rev-parse", f"{ref}^{{commit}}") != head:
            raise SystemExit("标签已指向其他提交，禁止移动。")
    elif not (tagged and bundle.is_file() and manifest.is_file()):
        raise SystemExit("标签、备份或清单缺失。请检查原归档。")

    expected = git("rev-parse", f"{ref}^{{commit}}", ref)
    commit = expected.splitlines()[0]
    with tempfile.TemporaryDirectory(dir=folder) as tmp:
        source = bundle
        if args.action == "seal":
            source = Path(tmp) / bundle.name
            git("bundle", "create", str(source), "HEAD", ref)
        clone = Path(tmp) / "restore"
        git("clone", "-q", "--no-checkout", str(source), str(clone))
        git("fsck", "--full", cwd=clone)
        if git("rev-parse", "HEAD", ref, cwd=clone) != expected:
            raise SystemExit("独立恢复的提交或标签不一致。")
        report = inventory(folder, source, version, commit)
        if args.action == "seal":
            bundle.hardlink_to(source)
            with manifest.open("x", encoding="utf-8") as file:
                file.write(report)
        elif manifest.read_text(encoding="utf-8") != report:
            raise SystemExit("备份或素材与原清单不一致，请核对文件和授权变动。")
    print(f"{version} · {commit[:12]} · 已验证归档 {folder}")


if __name__ == "__main__":
    main()
