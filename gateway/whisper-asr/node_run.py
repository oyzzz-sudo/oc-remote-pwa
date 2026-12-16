#!/usr/bin/env python3
"""Run a command on a remote node via its opencode serve /api/shell (in-band channel).

Generic helper: drives any host that runs `opencode serve` with basic auth.
Connection is fully env-configured — no hardcoded hosts:

  NODE_SERVE_BASE   base URL of the node's opencode serve (default http://127.0.0.1:4096)
  NODE_SERVE_TOKEN  the serve basic-auth password (same as nodes.json "password")
                    — or a local gitignored .token file next to this script (never commit)

Usage:
  python3 node_run.py "command"            # run, wait for exit, print output
  python3 node_run.py -t 900 "command"     # custom wait timeout (s)
  python3 node_run.py --bg "command"       # fire and forget, print shell id
  python3 node_run.py --out <sh_id>        # print output of a shell id
"""

import argparse
import base64
import json
import os
import sys
import time
import urllib.request
from pathlib import Path

BASE = os.environ.get("NODE_SERVE_BASE", "http://127.0.0.1:4096").rstrip("/")
# token from env NODE_SERVE_TOKEN, or local gitignored .token file (never commit)
TOKEN = os.environ.get("NODE_SERVE_TOKEN") or (Path(__file__).parent / ".token").read_text().strip()
AUTH = f"Basic {base64.b64encode(f'opencode:{TOKEN}'.encode()).decode()}"


def req(method, path, body=None, timeout=30):
    r = urllib.request.Request(
        BASE + path,
        data=json.dumps(body).encode() if body is not None else None,
        method=method,
        headers={"Authorization": AUTH, "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(r, timeout=timeout) as resp:
        return json.loads(resp.read())


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("command", nargs="?")
    ap.add_argument("-t", "--timeout", type=int, default=120, help="wait timeout seconds")
    ap.add_argument("--bg", action="store_true")
    ap.add_argument("--out", help="fetch output of shell id")
    args = ap.parse_args()

    if args.out:
        print(req("GET", f"/api/shell/{args.out}/output", timeout=15)["data"].get("output", ""), end="")
        return

    if not args.command:
        sys.exit("need a command")
    info = req("POST", "/api/shell", {"command": args.command}, timeout=30)["data"]
    sid = info["id"]
    if args.bg:
        print(sid)
        return

    t0 = time.time()
    while time.time() - t0 < args.timeout:
        st = req("GET", f"/api/shell/{sid}", timeout=15)["data"]
        if st["status"] != "running":
            break
        time.sleep(1)
    out = req("GET", f"/api/shell/{sid}/output", timeout=15)["data"].get("output", "")
    print(out, end="")
    print(f"\n[status={st['status']} exit={st.get('exit')} {time.time()-t0:.0f}s]", file=sys.stderr)


if __name__ == "__main__":
    main()
