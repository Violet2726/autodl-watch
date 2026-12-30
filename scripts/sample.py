"""Windows sampling of this run's isolated Edge tree. Requires psutil only for profiling."""

from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import sys
import threading
import time

import psutil


def role(args):
    kind = next((a[7:] for a in args if a.startswith("--type=")), "browser")
    return kind if kind in ("browser", "gpu-process", "renderer") else "other"


def sample(root, stop, output):
    cpu, roles, model = {}, {}, set()
    start = time.monotonic()
    psutil.cpu_percent()
    while not stop.is_set():
        memory = {}
        try:
            procs = root.children(recursive=True)
        except psutil.Error:
            break
        for proc in procs:
            try:
                if proc.name().lower() != "msedge.exe":
                    continue
                key = proc.pid, proc.create_time()
                if key not in roles:
                    args = proc.cmdline()
                    roles[key] = role(args)
                    if "--utility-sub-type=on_device_model.mojom.OnDeviceModelService" in args:
                        model.add(key)
                stats = proc.cpu_times()
                cpu[key] = stats.user + stats.system
                memory[key] = proc.memory_info().private
            except psutil.Error:
                continue  # Child exited during enumeration.
        if memory:
            # Keep exited renderers' last CPU observation, never sum memory across time.
            def totals(kind=None):
                seconds = sum(v for k, v in cpu.items() if not kind or roles[k] == kind)
                size = sum(v for k, v in memory.items() if not kind or roles[k] == kind)
                return [round(seconds, 4), round(size / 1048576, 2)]

            elapsed, wall = time.monotonic() - start, time.time()
            row = [round(elapsed, 3), *totals(),
                   *[totals(t) for t in ("browser", "renderer", "gpu-process", "other")],
                   psutil.cpu_percent(), round(psutil.virtual_memory().available / 1048576),
                   len(memory), int(wall * 1000), round(time.process_time(), 4),
                   # This service is already included in "other". Never add it to totals again.
                   [round(sum(cpu.get(k, 0) for k in model), 4),
                    round(sum(memory.get(k, 0) for k in model) / 1048576, 2)]]
            print(json.dumps(row, separators=(",", ":")), file=output, flush=True)
        stop.wait(0.5)


def main(args):
    if len(args) < 3 or args[1] not in ("measure", "edge-check", "edge-ui", "edge-order"):
        raise SystemExit("python scripts/sample.py OUTPUT_PREFIX measure|edge-check|edge-ui|edge-order dist [args...]")
    prefix, script, *params = args
    command = ["node", "--import", "tsx", "scripts/" + script + ".mjs", *params]
    with open(prefix + ".jsonl", "w", encoding="utf-8") as out, open(prefix + ".memory", "w") as mem:
        proc = subprocess.Popen(command, stdout=out, creationflags=subprocess.CREATE_NO_WINDOW)
        stop = threading.Event()
        sampler = threading.Thread(target=sample, args=(psutil.Process(proc.pid), stop, mem))
        sampler.start()
        try:
            return proc.wait()
        finally:
            stop.set()
            sampler.join()


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def suite(folder, before, after, group):
    # One fresh profile at a time. Reverse the order in every second pair.
    out = Path(folder)
    out.mkdir(parents=True, exist_ok=True)
    sides = {"before": Path(before), "after": Path(after)}
    bundles = {side: {p.name: digest(p) for p in d.iterdir() if p.is_file()}
               for side, d in sides.items()}
    tools = {name: digest(Path(name)) for name in (
        "scripts/sample.py", "scripts/trace.py", "scripts/measure.mjs",
        "scripts/edge-check.mjs", "scripts/edge-lab.mjs", "scripts/edge-ui.mjs", "scripts/edge-order.mjs", "tests/fixture.ts", "src/authorization.ts")}
    env = {k: v for k, v in os.environ.items() if not k.startswith("WATCH_")}

    plan = json.loads(subprocess.check_output(["node", "scripts/report.mjs", "--plan"]))
    if group not in {"all", "latency", "steady"}:
        raise SystemExit("compare OUTPUT_DIR BEFORE_DIST AFTER_DIST all|latency|steady")
    for entry in plan:
        if group != "all" and entry["group"] != group:
            continue
        name, side = entry["name"], entry["side"]
        prefix = out / name
        info = prefix.with_suffix(".info")
        record = dict(entry, dist=bundles[side], tools=tools)
        if info.exists():
            old = json.loads(info.read_bytes())
            if (all(old[k] == v for k, v in record.items()) and old.get("code") == 0 and all(
                    prefix.with_suffix(ext).stat().st_size for ext in (".jsonl", ".memory"))):
                print(name, "already recorded", flush=True)
                continue
            raise SystemExit(f"Use a fresh output directory or archive the entire failed pair: {name}")
        record["start"] = time.time()
        info.write_text(json.dumps(record), encoding="utf8")
        settings = env.copy()
        if entry.get("light"):
            settings["WATCH_LIGHT"] = "1"
        if entry.get("mail"):
            settings["WATCH_MAIL"] = entry["mail"]
        args = [str(a) for a in entry["args"]]
        if args[-1] == "paired":
            args.append(str(sides["before"]))
        command = [sys.executable, __file__, str(prefix), entry["script"], str(sides[side]), *args]
        print(time.strftime("%H:%M:%S"), name, flush=True)
        with prefix.with_suffix(".log").open("wb") as f:
            code = subprocess.call(command, stderr=f, env=settings)
        record.update(finish=time.time(), code=code)
        info.write_text(json.dumps(record), encoding="utf8")
        if code:
            raise SystemExit(f"{name} failed. Keep the sample and see {prefix}.log")
        for key, folder in sides.items():
            if {p.name: digest(p) for p in folder.iterdir() if p.is_file()} != bundles[key]:
                raise SystemExit(f"{name} build changed")
        if any(digest(Path(p)) != stamp for p, stamp in tools.items()):
            raise SystemExit(f"{name} test harness changed")


if __name__ == "__main__":
    if len(sys.argv) == 6 and sys.argv[1] == "compare":
        suite(*sys.argv[2:])
    else:
        sys.exit(main(sys.argv[1:]))
