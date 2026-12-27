"""Drive the installed field APK on a fresh Android emulator via UI Automator."""

import json
import os
import re
import secrets
import subprocess
import sys
from time import monotonic, sleep
from xml.etree import ElementTree

import httpx

PACKAGE = "org.floodway.field"
API = "http://127.0.0.1:8000"
tokens = {role: secrets.token_hex(24) for role in ("driver", "coordinator")}


def adb(*args):
    # Never surface credentials or UI contents in runner output.
    try:
        result = subprocess.run(
            ["adb", *map(str, args)],
            check=False,
            capture_output=True,
            text=True,
            timeout=30,
        )
    except subprocess.TimeoutExpired:
        raise RuntimeError("Android device command timed out") from None
    if result.returncode:
        raise RuntimeError("Android device command failed")
    return result.stdout


def find(label, timeout=40, *, editable=False, focused=False):
    deadline = monotonic() + timeout
    swipes = 0
    while monotonic() < deadline:
        path = "/sdcard/window_dump.xml"
        result = adb("shell", "uiautomator", "dump", path)
        if "dumped" not in result.lower():
            sleep(0.6)
            continue
        raw = adb("exec-out", "cat", path)
        adb("shell", "rm", "-f", path)
        start = raw.find("<?xml")
        end = raw.find("</hierarchy>")
        if start >= 0 and end > start:
            tree = ElementTree.fromstring(raw[start : end + len("</hierarchy>")])
            for node in tree.iter("node"):
                attrs = node.attrib
                if editable and attrs.get("class") != "android.widget.EditText":
                    continue
                if focused and (
                    attrs.get("focused") != "true" or attrs.get("package") != PACKAGE
                ):
                    continue
                if attrs.get("enabled") != "true":
                    continue
                text = " ".join(
                    attrs.get(k, "") for k in ("text", "content-desc", "resource-id")
                )
                if label.casefold() in text.casefold():
                    x, y, right, bottom = map(int, re.findall(r"\d+", attrs["bounds"]))
                    if right > x and bottom > y:
                        return (x + right) // 2, (y + bottom) // 2
            # Operate inside the scrollable region, below the persistent header.
            # A second pass scans upward for controls preceding the current view.
            if not focused and swipes < 10:
                region = next(
                    (
                        node
                        for node in tree.iter("node")
                        if node.get("scrollable") == "true"
                        and node.get("package") == PACKAGE
                    ),
                    None,
                )
                if region is not None:
                    x, y, right, bottom = map(
                        int, re.findall(r"\d+", region.get("bounds", ""))
                    )
                    center = (x + right) // 2
                    inset = (bottom - y) // 4
                    a, b = bottom - inset, y + inset
                    if swipes >= 5:
                        a, b = b, a
                    adb("shell", "input", "swipe", center, a, center, b, 400)
                    swipes += 1
        sleep(0.6)
    raise TimeoutError(f"Missing Android control: {label}")


def tap(label):
    adb("shell", "input", "tap", *find(label))


def fill(label, value):
    adb("shell", "input", "tap", *find(label, editable=True))
    find(label, editable=True, focused=True)
    adb("shell", "input", "text", value)
    if "mInputShown=true" in adb("shell", "dumpsys", "input_method"):
        adb("shell", "input", "keyevent", "BACK")


def login():
    adb("shell", "am", "start", "-W", "-n", PACKAGE + "/.MainActivity")
    fill("Driver token", tokens["driver"])
    tap("Open assignments")


def office(path="district", actor="coordinator", body=None):
    response = httpx.request(
        "POST" if body else "GET",
        API + "/v1/" + path,
        headers={"Authorization": "Bearer " + tokens[actor]},
        json=body,
        trust_env=False,
    )
    response.raise_for_status()
    return response.json()


def exercise():
    for action, role, extra in [
        ("plan", "coordinator", {"truck_id": "truck-1"}),
        ("approve", "coordinator", {}),
    ]:
        office(
            "actions",
            role,
            {
                "request_id": "request-1",
                "action": action,
                "key": secrets.token_hex(16),
                "version": office()["version"],
                **extra,
            },
        )
    adb("reverse", "tcp:8000", "tcp:8000")
    login()
    find("Assignments up to date")
    find("Confirm departure online")
    print("Native authenticated fetch verified on tall display")
    adb("shell", "am", "force-stop", PACKAGE)
    adb("shell", "wm", "size", "1080x2400")
    adb("shell", "wm", "density", "480")
    login()
    find("Assignments up to date")
    tap("Confirm departure online")
    for checkpoint in ("Canal fork", "East ramp", "East hall"):
        tap("Confirm position at " + checkpoint)
    find("Record receipt")
    assert office()["deliveries"]["request-1"]["location"] == "shelter-1"
    print("Driver checkpoints confirmed at 360 x 800 dp")
    tap("Report")
    fill("Segment", "service")
    find("service road")
    fill("Incident", "Exercise")
    tap("Check GPS consent")
    tap("permission_deny_button")
    find("GPS unavailable")
    tap("Queue warning")
    find("Report queued")
    tap("Sync now")
    find("Assignments up to date")
    assert len([e for e in office("audit") if e["reason"] == "report"]) == 1
    print("Android GPS denial and manual incident verified")
    find("Report acknowledged")
    tap("Trips")
    adb("reverse", "--remove", "tcp:8000")
    tap("Sync now")
    find("Connection unavailable")
    tap("Record receipt")
    tap("Queue receipt")
    find("Receipt queued")
    tap("Sync now")
    find("Connection unavailable")
    find("pending · receipt")
    adb("shell", "input", "keyevent", "HOME")
    sleep(2)
    adb("shell", "am", "start", "-W", "-n", PACKAGE + "/.MainActivity")
    find("pending · receipt")
    adb("shell", "am", "force-stop", PACKAGE)
    login()
    find("Connection unavailable")
    find("pending · receipt")
    assert not any(e["reason"] == "receipt" for e in office("audit"))
    adb("reverse", "tcp:8000", "tcp:8000")
    tap("Sync now")
    find("Assignments up to date")
    find("Outbox · 0")
    find("Receipt acknowledged")
    tap("Sync now")
    find("Assignments up to date")
    snapshot = office()
    assert snapshot["inventory"]["water_kits"] == 40
    assert snapshot["deliveries"]["request-1"]["state"] == "received"
    assert len([e for e in office("audit") if e["reason"] == "receipt"]) == 1
    print(
        "Android background, cold restart, SQLite persistence and receipt reconciliation verified"
    )


if __name__ == "__main__":
    server = subprocess.Popen(
        [
            sys.executable,
            "-m",
            "uvicorn",
            "apps.api.main:app",
            "--no-access-log",
            "--timeout-keep-alive",
            "0",
        ],
        env={**os.environ, "FLOODWAY_TOKENS": json.dumps(tokens)},
    )
    try:
        for _ in range(60):
            if server.poll() is not None:
                raise RuntimeError("API startup failed")
            try:
                if httpx.get(API + "/healthz", trust_env=False).is_success:
                    break
            except httpx.ConnectError:
                pass
            sleep(0.5)
        else:
            raise TimeoutError("API health check failed")
        exercise()
    finally:
        server.terminate()
        server.wait(timeout=15)
