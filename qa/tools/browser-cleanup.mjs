// End the headless browser a harness started — and make sure it happens even
// when the harness throws or is stopped.
//
// proc.kill() cannot do it on Windows: the msedge.exe that spawn() returns is
// a launcher that starts the real browser and exits at once (exitCode 0
// within seconds), so kill() targets a process that is already gone and
// taskkill /T cannot see the tree either ("process not found"). The browser
// itself (16+ processes, the page still loaded and its timers still running)
// lives on. Eight finished runs were found that way on 2026-12-02, holding
// 2.4 GB of RAM and paging the live server out to disk.
//
// What identifies a run's browser for certain is the private profile
// directory, which is on every one of its command lines. So that is what
// gets swept.
import { spawnSync } from 'node:child_process';
import path from 'node:path';

// proc     — the value returned by spawn()
// profile  — the run's own --user-data-dir (unique per run)
// exePath  — the browser executable, to narrow the process query
// returns an async function that ends the browser and waits for it to go
export function browserCleanup(proc, profile, exePath) {
  let done = false;
  const sweep = () => {
    if (done) return;
    done = true;
    if (process.platform !== 'win32') {
      try { proc.kill('SIGKILL'); } catch (e) {}
      return;
    }
    const ps = (s) => String(s).replace(/'/g, "''");
    const name = ps(path.basename(String(exePath)));
    // $PID is excluded on purpose: this PowerShell's own command line
    // contains the profile path, and stopping itself would cut the sweep short.
    spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
      `Get-CimInstance Win32_Process -Filter "Name='${name}'" | ` +
      `Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine.Contains('${ps(profile)}') } | ` +
      `ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`],
      { stdio: 'ignore', timeout: 30000 });
  };
  // On an abnormal end (uncaught error, Ctrl+C) nothing else would sweep.
  process.on('exit', sweep);
  return async () => {
    sweep();
    await new Promise(r => setTimeout(r, 600));
  };
}
