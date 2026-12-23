"""The link with the Claude app on this computer.

Anthropic does not let another program sign in with a Claude account, so this goes
the other way: the owner's own Claude app uses the dashboard. It takes a small
extension for that (.mcpb, https://github.com/modelcontextprotocol/mcpb), which
passes what Claude asks to the dashboard on this computer. There is no key to
make. The extension finds the word that opens the door in a file of this Windows
user, and without the file the link is cut.
"""

from __future__ import annotations

import hmac
import io
import json
import logging
import os
import secrets
import threading
import time
import zipfile
from pathlib import Path

from .. import __version__, db, paths, tools, util, windows

log = logging.getLogger("terra.claude")
FILE = "Terra-Dashboard.mcpb"
PARTS = Path(__file__).resolve().parents[1] / "claude"
ABOUT = ("يخلّي Claude يقرا أرقام لوحة تيرا ستور اللي على جهازك: المبيعات والربح والإعلانات والمنتجات والمصروفات، ويجهّز لك التغييرات. "
         "مفيش تغيير بيتنفّذ غير لما تأكّده بنفسك من اللوحة.")
_lock = threading.Lock()
_noted = 0.0


def _file() -> Path:
    return paths.data_dir() / "claude-link.json"


def _word() -> str:
    try:
        return str(json.loads(_file().read_text(encoding="utf-8"))["word"])
    except (OSError, ValueError, KeyError, TypeError):
        return ""


def allowed(word: str) -> bool:
    """Whether a caller holds the word that this link was made with."""
    kept = _word()
    return bool(kept) and hmac.compare_digest(word.encode("utf-8", "replace"), kept.encode("utf-8"))


def about() -> dict:
    return {"linked": bool(_word()), "used": db.setting("claude_used")}


def used() -> None:
    """Remembers that Claude was here, once a minute at most."""
    global _noted
    if time.time() - _noted > 60:
        _noted = time.time()
        db.set_setting("claude_used", util.now_iso())


def cut() -> None:
    global _noted
    with _lock:
        _file().unlink(missing_ok=True)
        _noted = 0.0
        db.set_setting("claude_used", None)


def link(address: str) -> dict:
    """Makes the extension and opens it. `opened` says whether the Claude app
    took it, its folder was shown, or neither could be done."""
    with _lock:
        if not _word():
            temporary = _file().with_suffix(".tmp")
            with os.fdopen(os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf-8") as handle:
                json.dump({"address": address, "word": secrets.token_urlsafe(32)}, handle)
            os.replace(temporary, _file())
        target = _put(pack())
    return {"file": FILE, "folder": str(target.parent), "opened": windows.open_or_show(target)}


def _put(content: bytes) -> Path:
    for folder in (paths.downloads_dir(), paths.data_dir()):
        try:
            folder.mkdir(parents=True, exist_ok=True)
            (folder / FILE).write_bytes(content)
            return folder / FILE
        except OSError:
            log.warning("the Claude extension could not be written to a folder", exc_info=True)
    raise OSError("the Claude extension could not be written")


def pack() -> bytes:
    """The extension: a description, the bridge, and what it offers while the dashboard is closed."""
    offered = tools.listed()
    manifest = {
        "manifest_version": "0.3", "name": "terra-dashboard", "display_name": windows.NAME, "version": __version__,
        "description": ABOUT, "author": {"name": "Terra Store"}, "icon": "icon.png",
        "server": {"type": "node", "entry_point": "server/index.js", "mcp_config": {
            "command": "node", "args": ["${__dirname}/server/index.js"], "env": {"TERRA_LINK": str(_file())}}},
        "tools": [{"name": item["name"], "description": item["title"]} for item in offered], "tools_generated": True,
        "compatibility": {"platforms": ["win32"], "runtimes": {"node": ">=16.0.0"}},
    }
    parts = {
        "manifest.json": json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8"),
        "server/index.js": (PARTS / "index.js").read_bytes(), "icon.png": (PARTS / "icon.png").read_bytes(),
        "server/tools.json": json.dumps({"version": __version__, "instructions": tools.guide(dated=False), "tools": offered},
                                        ensure_ascii=False).encode("utf-8"),
    }
    whole = io.BytesIO()
    with zipfile.ZipFile(whole, "w", zipfile.ZIP_DEFLATED) as pack_file:
        for name, content in parts.items():
            pack_file.writestr(name, content)
    return whole.getvalue()
