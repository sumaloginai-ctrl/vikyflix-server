"""Deduplicate identical poster files by hardlinking duplicates to one keeper.

Why hardlinks: the poster route resolves a file by a hash of the remote URL, so
every unique name must stay resolvable. Hardlinks keep all names but only one
physical copy on disk. A plain delete would force a re-download on next request.

Reads the plan produced by poster-dupes-scan.py. Idempotent: groups whose files
are already the same inode are skipped.
"""
import json
import os
import sys

PLAN = r"E:\projects\My Streaming Services\scripts\poster-dupes-plan.json"


def main():
    with open(PLAN, "r", encoding="utf-8") as f:
        plan = json.load(f)
    root = plan["root"]
    groups = plan["dup_groups"]

    linked = 0
    failed = 0
    for group in groups:
        files = group["files"]
        keeper = os.path.join(root, files[0])
        if not os.path.exists(keeper):
            failed += len(files) - 1
            continue
        keeper_stat = os.stat(keeper)
        for name in files[1:]:
            path = os.path.join(root, name)
            try:
                st = os.stat(path)
                if st.st_ino == keeper_stat.st_ino and st.st_dev == keeper_stat.st_dev:
                    continue  # already the same file
                os.remove(path)
                os.link(keeper, path)
                linked += 1
            except OSError as exc:
                failed += 1
                print(f"FAILED {name}: {exc}", flush=True)

    print(f"hardlinked={linked} failed={failed} groups={len(groups)}", flush=True)


if __name__ == "__main__":
    sys.exit(main())
