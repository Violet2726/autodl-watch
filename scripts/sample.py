"""Optional Windows sampling for the isolated Edge process tree. Requires psutil."""

import json
import subprocess
import sys
import threading
import time

import psutil


def sample(root, stop, output):
    cpu = {}
    start = time.monotonic()
    while not stop.is_set():
        private = 0
        try:
            procs = [root, *root.children(recursive=True)]
        except psutil.Error:
            break
        for proc in procs:
            try:
                if proc.name().lower() != "msedge.exe":
                    continue
                stats = proc.cpu_times()
                cpu[proc.pid, proc.create_time()] = stats.user + stats.system
                private += proc.memory_info().private
            except psutil.Error:
                # A renderer may have exited between enumeration and sampling.
                continue
        if private:
            row = [round(time.monotonic() - start, 3), round(sum(cpu.values()), 4),
                   round(private / 1048576, 2)]
            print(json.dumps(row), file=output, flush=True)
        stop.wait(0.5)


def main(args):
    if len(args) < 3 or args[1] not in ("measure", "edge-check"):
        raise SystemExit("python scripts/sample.py OUTPUT_PREFIX measure|edge-check dist [args...]")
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


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
