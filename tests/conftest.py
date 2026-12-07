import socket
import threading
import time

import pytest


def _free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


@pytest.fixture(autouse=True)
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("SOCIAL_PUBLISHER_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("SOCIAL_PUBLISHER_MEDIA", str(tmp_path / "media"))
    from social_publisher import crypto, db, platforms, worker

    crypto._fernet_for.cache_clear()
    monkeypatch.setattr(worker, "LOCK_PORT", _free_port())
    platforms._REGISTRY.clear()
    db.init()
    yield tmp_path
    platforms._REGISTRY.clear()


@pytest.fixture
def media_files(home):
    from PIL import Image

    m = home / "media"
    m.mkdir(exist_ok=True)
    Image.new("RGB", (64, 64), "red").save(m / "pic1.jpg")
    Image.new("RGB", (64, 64), "blue").save(m / "pic2.jpg")
    (m / "clip.mp4").write_bytes(b"\x00\x00\x00\x18ftypmp42fake")
    return m


@pytest.fixture
def inline_worker(monkeypatch):
    """Replace the background process with a thread in this test process."""
    from social_publisher import db, engine, worker

    stop = threading.Event()

    def loop():
        while not stop.is_set():
            for job in db.claim_due_jobs():
                threading.Thread(target=engine.run_job, args=(job,), daemon=True).start()
            time.sleep(0.2)

    t = threading.Thread(target=loop, daemon=True)
    started = {"v": False}

    def ensure_running(wait=0):
        if not started["v"]:
            started["v"] = True
            t.start()
        return True

    monkeypatch.setattr(worker, "ensure_running", ensure_running)
    monkeypatch.setattr(worker, "is_running", lambda: started["v"])
    yield
    stop.set()
