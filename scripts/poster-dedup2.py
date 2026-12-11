"""Scan poster cache for byte-identical files and hardlink duplicates.

Keeper preference per duplicate group:
  1. plain poster    mb_<hash>.jpg
  2. w700 variant    ..._w700.jpg
  3. backdrop copy   mb_bd_*.jpg
  4. anything else

Two-phase: 16 KB head hash inside size groups, then full MD5 for survivors.
Hardlinks duplicates to the keeper so every filename still resolves.
"""
import hashlib
import os
import sys
import time

ROOT = r"E:\projects\My Streaming Services\server\cache\posters"
CHUNK = 16 * 1024


def keeper_rank(name):
    low = name.lower()
    if low.startswith("mb_bd_"):
        return 2
    if "_w" in low:
        return 1
    if low.startswith("mb_"):
        return 0
    return 3


def md5_file_head(path):
    h = hashlib.md5()
    with open(path, "rb") as f:
        h.update(f.read(CHUNK))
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
    with os.scandir(ROOT) as it:
        for e in it:
            if e.is_file():
                entries.append((e.name, e.stat().st_size))
    total_files = len(entries)
    total_bytes = sum(s for _, s in entries)
    print(f"total files={total_files} MB={total_bytes / 1024 / 1024:.1f}", flush=True)

    by_size = {}
    for name, size in entries:
        by_size.setdefault(size, []).append(name)
    groups = {s: names for s, names in by_size.items() if len(names) > 1}
    cand_files = sum(len(v) for v in groups.values())
    print(f"size-groups={len(groups)} candidate_files={cand_files}", flush=True)

    head_buckets = {}
    for size, names in groups.items():
        b = {}
        for name in names:
            try:
                b.setdefault(md5_file_head(os.path.join(ROOT, name)), []).append(name)
            except OSError:
                pass
        for digest, sub in b.items():
            if len(sub) > 1:
                head_buckets[(size, digest)] = sub
    print(f"head-hash groups={len(head_buckets)}", flush=True)

    actions = []  # (keeper, dup) pairs
    seen_groups = 0
    for (size, _digest), names in head_buckets.items():
        b = {}
        for name in names:
            try:
                b.setdefault(md5_full(os.path.join(ROOT, name)), []).append(name)
            except OSError:
                pass
        for _digest, sub in b.items():
            if len(sub) > 1:
                seen_groups += 1
                sub_sorted = sorted(sub, key=keeper_rank)
                keeper = sub_sorted[0]
                for name in sub_sorted[1:]:
                    actions.append((keeper, name))

    reclaim = sum(os.path.getsize(os.path.join(ROOT, d)) for _k, d in actions)
    print(f"identical groups={seen_groups} dup_files={len(actions)} "
          f"reclaimable_MB={reclaim / 1024 / 1024:.1f}", flush=True)

    linked = failed = skipped = 0
    for keeper, dup in actions:
        kp, dp = os.path.join(ROOT, keeper), os.path.join(ROOT, dup)
        try:
            ks = os.stat(kp)
            ds = os.stat(dp)
            if (ds.st_ino, ds.st_dev) == (ks.st_ino, ks.st_dev):
                skipped += 1
                continue
            os.remove(dp)
            os.link(kp, dp)
            linked += 1
        except OSError as exc:
            failed += 1
            print(f"FAILED {dup}: {exc}", flush=True)

    print(f"hardlinked={linked} already_linked={skipped} failed={failed} "
          f"({time.time() - t0:.1f}s)", flush=True)


if __name__ == "__main__":
    sys.exit(main())
