"""Detect byte-identical duplicate poster files in server/cache/posters.

Phase 1 (this script): analyse only, write a plan file. Nothing is deleted.
Strategy: group by size, then compare first 16 KB of each candidate, and only
full-hash the survivors - keeps I/O low on a 67k-file / ~17 GB cache.
"""
import hashlib
import json
import os
import sys
import time

ROOT = r"E:\projects\My Streaming Services\server\cache\posters"
PLAN = r"E:\projects\My Streaming Services\scripts\poster-dupes-plan.json"
CHUNK = 16 * 1024


def md5_head(path, n=CHUNK):
    h = hashlib.md5()
    with open(path, "rb") as f:
        h.update(f.read(n))
    return h.hexdigest()


def md5_full(path):
    h = hashlib.md5()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def main():
    t0 = time.time()
    entries = []
    for entry in os.scandir(ROOT):
        if entry.is_file():
            st = entry.stat()
            entries.append((entry.name, st.st_size))
    total_files = len(entries)
    total_bytes = sum(s for _, s in entries)
    print(f"total files={total_files} MB={total_bytes / 1024 / 1024:.1f}", flush=True)

    by_size = {}
    for name, size in entries:
        by_size.setdefault(size, []).append(name)

    groups = {s: names for s, names in by_size.items() if len(names) > 1}
    print(f"size groups with >1 file: {len(groups)} "
          f"(files={sum(len(v) for v in groups.values())})", flush=True)

    # stage 1: 16 KB head hash inside each size group
    head_candidates = {}
    for size, names in groups.items():
        buckets = {}
        for name in names:
            try:
                buckets.setdefault(md5_head(os.path.join(ROOT, name)), []).append(name)
            except OSError as exc:
                print(f"skip {name}: {exc}", flush=True)
        for digest, sub in buckets.items():
            if len(sub) > 1:
                head_candidates[(size, digest)] = sub

    print(f"head-hash candidate groups: {len(head_candidates)}", flush=True)

    # stage 2: full hash verification
    dup_groups = []
    for (size, _head), names in head_candidates.items():
        buckets = {}
        for name in names:
            try:
                buckets.setdefault(md5_full(os.path.join(ROOT, name)), []).append(name)
            except OSError as exc:
                print(f"skip {name}: {exc}", flush=True)
        for digest, sub in buckets.items():
            if len(sub) > 1:
                dup_groups.append({"size": size, "md5": digest, "files": sub})

    dup_groups.sort(key=lambda g: g["size"] * (len(g["files"]) - 1), reverse=True)
    dup_files = sum(len(g["files"]) - 1 for g in dup_groups)
    reclaim = sum(g["size"] * (len(g["files"]) - 1) for g in dup_groups)

    print(f"identical groups={len(dup_groups)} duplicate_files={dup_files} "
          f"reclaimable_MB={reclaim / 1024 / 1024:.1f}", flush=True)
    for g in dup_groups[:12]:
        print(f"  {g['size']:>9} B x{len(g['files'])}: {g['files'][:4]}", flush=True)

    plan = {
        "root": ROOT,
        "total_files": total_files,
        "total_bytes": total_bytes,
        "dup_groups": dup_groups,
        "duplicate_files": dup_files,
        "reclaimable_bytes": reclaim,
    }
    os.makedirs(os.path.dirname(PLAN), exist_ok=True)
    with open(PLAN, "w", encoding="utf-8") as f:
        json.dump(plan, f, indent=1)
    print(f"plan written: {PLAN} ({time.time() - t0:.1f}s)", flush=True)


if __name__ == "__main__":
    sys.exit(main())
