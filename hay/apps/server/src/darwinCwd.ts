import { execFile } from "node:child_process";

type Watch = { pid: () => number; update: (cwd: string) => void };
type Group = { watches: Set<Watch>; timer: NodeJS.Timeout };
const groups = new Map<number, Group>();
let probing = false;

// On macOS one lsof costs about the same for a list of PIDs as for one.
// Skip a tick if a slow mount is still holding the previous probe.
function probe(watches: Set<Watch>) {
  if (probing) return;
  const targets = new Map<number, Watch>();
  for (const watch of watches) {
    const pid = watch.pid();
    if (Number.isSafeInteger(pid) && pid > 0) targets.set(pid, watch);
  }
  if (!targets.size) return;
  probing = true;
  execFile("lsof", ["-a", "-p", [...targets.keys()].join(","), "-d", "cwd", "-F0pn"], { timeout: 5000 }, (err, stdout) => {
    probing = false;
    // Exit 1 may mean just one PID disappeared. Keep complete records for the rest.
    if (err && (err.code !== 1 || err.killed || err.signal)) return;
    let pid = 0;
    for (const raw of stdout.split("\0")) {
      const field = raw.replace(/^\n/, "");
      if (field.startsWith("p")) pid = Number(field.slice(1));
      if (!field.startsWith("n/")) continue;
      const watch = targets.get(pid);
      // A room may have closed, relaunched or started reporting OSC 7 meanwhile.
      if (watch && watches.has(watch) && watch.pid() === pid) watch.update(field.slice(1));
    }
  });
}

export function watchDarwinCwd(intervalMs: number, watch: Watch) {
  let group = groups.get(intervalMs);
  if (!group) {
    const watches = new Set<Watch>();
    const tick = () => {
      group!.timer = setTimeout(tick, intervalMs).unref();
      probe(watches);
    };
    group = { watches, timer: setTimeout(tick, Math.min(intervalMs, 3000)).unref() };
    groups.set(intervalMs, group);
  }
  const current = group;
  current.watches.add(watch);
  return () => {
    if (current.watches.delete(watch) && !current.watches.size) {
      clearTimeout(current.timer);
      groups.delete(intervalMs);
    }
  };
}
