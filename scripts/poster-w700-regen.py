"""Regenerate _w700 card thumbnails from cached originals with ffmpeg.

Runs with a small worker pool. Quality q=6 (slightly smaller than the original
q=4 variants) so the total thumbnail footprint drops while cards keep working.
Idempotent: skips files that already exist.
"""
import os
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed

ROOT = r"E:\projects\My Streaming Services\server\cache\posters"
FFMPEG = r"C:\Users\Vicky\AppData\Local\Microsoft\WinGet\Packages\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\ffmpeg-8.1.2-full_build\bin\ffmpeg.exe"
WORKERS = 8


def targets():
    for name in os.listdir(ROOT):
        if name.startswith("mb_") and name.endswith(".jpg") and "_w700" not in name:
            yield name


def work(name):
    src = os.path.join(ROOT, name)
    out = os.path.join(ROOT, name[:-4] + "_w700.jpg")
    if os.path.exists(out) and os.path.getsize(out) > 1024:
        return "skip"
    try:
        subprocess.run(
            [FFMPEG, "-y", "-loglevel", "error", "-i", src,
             "-vf", "scale=700:-2:flags=lanczos", "-q:v", "6", out],
            check=False, timeout=60,
        )
        return "ok" if os.path.exists(out) and os.path.getsize(out) > 1024 else "fail"
    except Exception:
        return "fail"


def main():
    todo = list(targets())
    print(f"originals={len(todo)}", flush=True)
    ok = fail = skip = 0
    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        futures = [pool.submit(work, name) for name in todo]
        for i, fut in enumerate(as_completed(futures), 1):
            try:
                status = fut.result()
            except Exception:
                status = "fail"
            if status == "ok":
                ok += 1
            elif status == "skip":
                skip += 1
            else:
                fail += 1
            if i % 500 == 0:
                print(f"progress={i}/{len(todo)} ok={ok} skip={skip} fail={fail}", flush=True)
    print(f"done ok={ok} skip={skip} fail={fail}", flush=True)


if __name__ == "__main__":
    sys.exit(main())
