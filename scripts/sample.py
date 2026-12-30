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

    def run(name, side, script, *args, trace=False, mail=None):
        prefix = out / name
        info = prefix.with_suffix(".info")
        record = dict(name=name, side=side, script=script, args=args, trace=trace, mail=mail,
                      dist=bundles[side], tools=tools, start=time.time())

        # Only the reference build may report the specific terminal source freeze.
        # Preserve its nonzero exit status. The candidate must still reach READY.
        def paused(code):
            return (code == 2 and side == "before" and group in ("soak", "idle") and
                    len(args) > 1 and args[1] in ("--lifecycle", "--idle"))

        if info.exists():
            old = json.loads(info.read_bytes())
            inputs = ("side", "script", "args", "trace", "dist", "tools", "mail")
            same = all(old[k] == record[k] for k in inputs if k != "args") and old["args"] == list(args)
            if (old.get("code") == 0 or paused(old.get("code"))) and same and all(
                prefix.with_suffix(ext).stat().st_size for ext in (".jsonl", ".memory")
            ):
                print(name, "already recorded, exit", old["code"], flush=True)
                return
            raise SystemExit(f"Use a fresh output directory or archive the entire failed pair: {name}")
        with info.open("x", encoding="utf8") as f:
            json.dump(record, f)
        settings = env.copy()
        if mail:
            settings.update(WATCH_MAIL=mail)
        if trace:
            settings.update(WATCH_TRACE=str(prefix.with_suffix(".trace")), WATCH_TRACE_SECONDS="18")
        command = [sys.executable, __file__, str(prefix), script, str(sides[side]), *map(str, args)]
        print(name, flush=True)
        with prefix.with_suffix(".log").open("wb") as f:
            code = subprocess.call(command, stderr=f, env=settings)
        record.update(finish=time.time(), code=code)
        info.write_text(json.dumps(record), encoding="utf8")
        if paused(code):
            print(name, "baseline paused (exit 2). Kept all observations.", flush=True)
        elif code:
            raise SystemExit(f"{name} failed. Keep the sample and see {prefix}.log")
        if {p.name: digest(p) for p in sides[side].iterdir() if p.is_file()} != bundles[side]:
            raise SystemExit(f"{name} build changed")
        if any(digest(Path(p)) != stamp for p, stamp in tools.items()):
            raise SystemExit(f"{name} test harness changed")

    def pair(label, index, script, *args, trace=False):
        for side in (sides if index % 2 else reversed(sides)):
            run(f"{label}-{index}-{side}", side, script, *args, trace=trace)

    if group == "review":
        # Run each pair both ways, including one burst of stock after an empty round.
        for i in (1, 2):
            pair("normal", i, "measure", "10,250,1000", 4, "normal")
            pair("watch", i, "measure", "250", 5, "watch")
            pair("simulate", i, "measure", "250", 5, "simulate")
            pair("source", i, "edge-order", "--source")
            for mode in (["simulateWait", "normal"] if i == 1 else ["normal", "simulateWait"]):
                run(f"mirror-{i}-{mode}", "after", "measure", "250", 8, mode)
            pair("cards", i, "edge-ui", "--timing")
            pair("panel", i, "measure", "250,1000", 8, "panel")
            pair("hidden", i, "measure", "250,1000", 20, "hidden")
            pair("open", i, "measure", "1", 12, "reopen")
        for i, mode in enumerate(["off", "ok", "timeout", "error"], 1):
            for side in (sides if i % 2 else reversed(sides)):
                run(f"email-{side}-{mode}", side, "measure", "250", 3, "normal", mail=mode)
        for interval in ("0.1", "0.5", "1"):
            run("stock-" + interval.replace(".", "_"), "after", "edge-check", 8, "--inventory", 10, interval)
    elif group == "mail":
        # Same conditions on both versions, rotation within blocks and balanced AB/BA pairs.
        for task, script, args, blocks in [
            ("paid", "measure", ("250", 5, "normal"), 4),
            ("watch", "edge-check", (4, "--watch", 250), 2)
        ]:
            for i, order in enumerate(("0132", "1203", "2310", "3021")[:blocks], 1):
                for index in order:
                    mode = ("off", "ok", "timeout", "error")[int(index)]
                    for side in (sides if (i + int(index)) % 2 else reversed(sides)):
                        run(f"{task}-{i}-{side}-{mode}", side, script, *args, mail=mode)
    elif group == "ui":
        for i in (1, 2, 3, 4):
            pair("cards", i, "edge-ui", "--timing")
            pair("panel", i, "measure", "250,1000", 12, "panel")
            pair("hidden", i, "measure", "250,1000", 30, "hidden")
            pair("open", i, "measure", "1", 15, "reopen")
    elif group == "release":
        # A short paired run of the exact release. No sleeping the PC or altering browser throttling.
        for i in (1, 2):
            pair("normal", i, "measure", "10,100,250,1000", 4, "normal")
            pair("sync", i, "measure", "250", 3, "sync")
            pair("billsync", i, "measure", "250", 3, "sync", "--bill")
            pair("dense", i, "measure", "250,1000", 2, "dense")
            pair("probe", i, "measure", "250,1000", 2, "probe")
        for mode, args in (("latefee", ["latefee"]), ("latehour", ["latehour"]),
                           ("latebill", ["latehour", "--bill"])):
            pair(mode, 1, "measure", "10", 1, *args)
        run("race", "after", "edge-check", 3, "--watch", 250, "--race")
        run("stale", "after", "edge-check", 14, "--watch", 250, "--stale")
    elif group == "latency":
        # label, repetitions per size, independent profiles per version, row counts
        cases = [
            ("sync", 10, 10, "10,250"), ("normal", 9, 12, "10,100,250"),
            ("watch", 4, 6, "10,250,1000"), ("simulate", 4, 6, "10,250,1000"),
            ("large", 4, 6, "1000,2000"), ("slow", 5, 6, "10,250"),
            ("noisy", 5, 6, "10,250"), ("burst", 5, 6, "10,250"),
            ("dense", 5, 6, "250,1000"), ("invalid", 5, 6, "250,1000"),
            ("tail", 5, 6, "250,1000"), ("storm", 3, 4, "250,1000"),
            ("panel", 5, 6, "10,250,1000,2000"), ("hidden", 50, 6, "50,250,1000,2000"),
            ("probe", 4, 6, "250,1000,2000"), ("reopen", 25, 4, "1")
        ]
        for i in range(1, max(g[2] for g in cases) + 1):
            for label, count, batches, sizes in cases:
                if i <= batches:
                    pair(label, i, "measure", sizes, count, "normal" if label == "large" else label)
                    # Preserve the original hour-only fixture, and independently vary the entire bill.
                    if label in ("sync", "dense", "invalid", "tail", "storm"):
                        pair("bill" + label, i, "measure", sizes, count, label, "--bill")
    elif group == "soak":
        pair("extended", 2, "edge-check", 500, "--lifecycle", 250, "--discard-frozen")
        pair("extended", 1, "edge-check", 500, "--lifecycle", 250)
        run("page-1", "before", "edge-check", 160, "--page", 50)
        for i in [1, 2]:
            pair("soak", i, "edge-check", 160, "--order", 50)
        run("page-2", "after", "edge-check", 160, "--page", 50)

    elif group == "idle":
        # More than two hours per browser with the default worker suspension policy.
        for i in [2, 1]:
            pair("idle", i, "edge-check", 152, "--idle", 250)
    elif group == "trace":
        for i in [1, 2]:
            for enabled in ([False, True] if i == 1 else [True, False]):
                label = "trace" if enabled else "plain"
                pair(label, i, "edge-check", 10, "--watch", 250, trace=enabled)
    elif group == "recovery":
        pair("recovery", 1, "edge-check", "--recovery")
        for case in ["race", "stale", "tail"]:
            run(case, "after", "edge-check", 14 if case == "stale" else 3,
                "--order" if case == "tail" else "--watch", 250, "--" + case)
    else:
        raise SystemExit("compare OUTPUT_DIR BEFORE_DIST AFTER_DIST review|mail|ui|release|latency|soak|idle|trace|recovery")


if __name__ == "__main__":
    if len(sys.argv) == 6 and sys.argv[1] == "compare":
        suite(*sys.argv[2:])
    else:
        sys.exit(main(sys.argv[1:]))
