"""Reduce an isolated Edge startup trace. No page text, paths, browser IDs or screenshots in output."""

from collections import Counter, defaultdict
import json
import sys


def reduce_trace(filename):
    # Chromium's JSON trace exporter emits one event per line.
    processes, threads, targets, profiles = {}, {}, {}, {}
    spans, trees, counts = [], defaultdict(dict), defaultdict(Counter)
    observed = {"Layout", "UpdateLayoutTree", "Paint", "ParseHTML", "FunctionCall", "TimerFire",
                "EvaluateScript", "MinorGC", "MajorGC", "EventDispatch", "v8.compile", "RunMicrotasks"}
    decoder = json.JSONDecoder()
    with open(filename, encoding="utf8") as stream:
        next(stream)
        for line in stream:
            if not line.startswith('{"args":'):
                continue
            if '"cat":"toplevel' in line and 'RunTask' not in line:
                continue
            e, _ = decoder.raw_decode(line)
            name, pid, tid = e["name"], e["pid"], e["tid"]
            args = e["args"]
            if name == "process_name":
                processes[pid] = args["name"]
            elif name == "thread_name":
                threads[pid, tid] = args["name"]
            elif name == "Profile":
                profiles[pid, e["id"]] = tid
            elif name == "ProfileChunk":
                key = pid, e["id"]
                cp = args["data"]["cpuProfile"]
                for node in cp.get("nodes", []):
                    frame = node["callFrame"]
                    trees[key][node["id"]] = (node.get("parent"), frame.get("url", ""),
                                               frame.get("functionName") or "(anonymous)")
                counts[key].update(cp.get("samples", []))
            elif e["ph"] == "X" and (name in observed or name == "ThreadControllerImpl::RunTask"):
                url = args.get("data", {}).get("url", "")
                if url.startswith("http://127.0.0.1:"):
                    targets[pid] = "clone" if "/cloneInstance" in url else "list"
                if url.startswith("chrome-extension://") and url.endswith("/panel.js"):
                    targets[pid] = "panel"
                    extension = url.rsplit("/", 1)[0] + "/"
                spans.append((pid, tid, name, e["ts"], e["dur"], e.get("tdur")))
    assert {"clone", "panel", "list"} <= set(targets.values())
    for key, tree in trees.items():
        if any(url.startswith(extension) and url.endswith("/worker.js") for _, url, _ in tree.values()):
            targets.setdefault(key[0], "worker")

    def role(pid, tid):
        tag = targets.get(pid, processes.get(pid, "other"))
        if tag == "panel" and threads.get((pid, tid)) == "ServiceWorker thread":
            return "worker"
        return tag

    own, inclusive, samples = Counter(), Counter(), Counter()
    for key, tree in trees.items():
        tag = role(key[0], profiles.get(key))
        if tag not in {"clone", "list", "panel", "worker"}:
            continue
        for frame, n in counts[key].items():
            stack = []
            while frame in tree:
                frame, url, fn = tree[frame]
                if url.startswith(extension):
                    stack.append(url[len(extension):] + "/" + fn)
            samples[tag] += n
            if stack:
                own[stack[0]] += n
                for label in set(stack):
                    inclusive[label] += n
    totals = defaultdict(lambda: [0, 0, 0, 0])
    records = []
    start = min(ts for _, _, _, ts, _, _ in spans)
    for pid, tid, name, ts, dur, cpu in spans:
        tag = role(pid, tid)
        if name == "ThreadControllerImpl::RunTask":
            tag = tag if tag in {"clone", "list", "panel", "worker", "Browser", "GPU Process"} else "other"
            name = "task"
        elif tag not in {"clone", "list", "panel", "worker"}:
            continue
        bucket = totals[tag + "/" + name]
        bucket[0] += 1
        bucket[1] += dur
        bucket[2] += cpu or 0
        bucket[3] += int(cpu is not None)
        if name != "task":
            records.append([tag, name, ts - start, dur, cpu])
    return dict(events=records, totals=totals, samples=samples, own=own, inclusive=inclusive)


if __name__ == "__main__":
    print(json.dumps(reduce_trace(sys.argv[1]), sort_keys=True, separators=(",", ":")))
