"""Fast directory-size report for cleanup decisions (os.scandir, no shell)."""
import os
import sys

TARGETS = [
    (r"E:\projects\My Streaming Services\web", "web (all)"),
    (r"E:\projects\My Streaming Services\web\node_modules", "  web/node_modules"),
    (r"E:\projects\My Streaming Services\web\dist", "  web/dist (served)"),
    (r"E:\projects\My Streaming Services\web\android\app\build", "  web/android app/build"),
    (r"E:\projects\My Streaming Services\web\android\.gradle", "  web/android .gradle"),
    (r"E:\projects\My Streaming Services\preview", "preview (theme experiments)"),
    (r"E:\projects\My Streaming Services\backups", "backups"),
    (r"E:\projects\My Streaming Services\server\logs", "server/logs"),
    (r"E:\projects\My Streaming Services\server\node_modules", "server/node_modules"),
    (r"E:\projects\My Streaming Services\server\.git", "server/.git"),
    (r"E:\projects\My Streaming Services\server\cache", "server/cache (all)"),
    (r"E:\projects\My Streaming Services\server\cache\posters", "  …/posters"),
    (r"E:\projects\My Streaming Services\.git", "root/.git (if any)"),
    (r"E:\projects\My Streaming Services\Skills", "Skills"),
    (r"E:\projects\My Streaming Services\lg-webos", "lg-webos"),
    (os.path.join(os.environ.get("LOCALAPPDATA", ""), "npm-cache"), "npm cache (%)"),
    (os.path.join(os.environ.get("LOCALAPPDATA", ""), "pnpm"), "pnpm store (%)"),
    (os.path.join(os.environ.get("USERPROFILE", ""), ".gradle", "caches"), "gradle caches (%)"),
    (os.path.join(os.environ.get("USERPROFILE", ""), ".android", "avd"), "emulator AVDs (%)"),
    (os.path.join(os.environ.get("LOCALAPPDATA", ""), "Android", "Sdk", "system-images"), "SDK system-images (%)"),
    (os.path.join(os.environ.get("LOCALAPPDATA", ""), "Temp"), "user temp (%)"),
]


def du(path):
    total = 0
    count = 0
    stack = [path]
    while stack:
        cur = stack.pop()
        try:
            with os.scandir(cur) as it:
                for entry in it:
                    try:
                        if entry.is_dir(follow_symlinks=False):
                            stack.append(entry.path)
                        elif entry.is_file(follow_symlinks=False):
                            total += entry.stat().st_size
                            count += 1
                    except OSError:
                        pass
        except OSError:
            pass
    return total, count


def main():
    for path, label in TARGETS:
        if not os.path.isdir(path):
            print(f"{label:<32} MISSING", flush=True)
            continue
        size, count = du(path)
        print(f"{label:<32} {size / 1024 / 1024:>9.1f} MB  ({count} files)", flush=True)


if __name__ == "__main__":
    sys.exit(main())
