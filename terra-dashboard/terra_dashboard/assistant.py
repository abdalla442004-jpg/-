"""The conversation with ChatGPT, which uses the dashboard to answer.

One question at a time runs on its own thread: the model asks for tools, the
dashboard runs them and sends back what they say, until the answer is written.
The page reads how far it got. The conversation is kept on this computer.
"""

from __future__ import annotations

import json
import logging
import threading
import time

from . import db, tools, util, waiting
from .connectors import chatgpt
from .net import ApiError

log = logging.getLogger("terra.assistant")
KEY = "assistant_chat"
WHO = "chatgpt"
ROUNDS = 14  # how many times one question may go back to the tools
WHOLE = 2  # the last answers go back to the model with all they were made from, older ones only as words
TOLD, KEPT = 20, 60  # how many questions back the model is told, and how many the page keeps
LONGEST = 4000
CLOSED = "اللوحة اتقفلت قبل ما الرد يخلص. اسأل تاني."
HERE = """

The owner reads you on the dashboard's own page, and the cards of the changes you prepare appear under your answer. \
Write simple Markdown: short paragraphs, **bold** for the main number, short lists, and a small table (four columns at most) \
only when several things are compared. No headings, no HTML and no pictures."""
_lock = threading.RLock()
_live: dict | None = None  # the question that is being answered


# ------------------------------------------------------------ keeping it


def _load() -> list[dict]:
    turns = db.setting(KEY) or []
    for turn in turns:
        if turn["state"] == "running" and (_live is None or _live["turn"]["id"] != turn["id"]):
            turn.update(state="failed", error={"code": "closed", "message": CLOSED})
    return turns


def _save(turns: list[dict]) -> None:
    turns = turns[-KEPT:]
    db.set_setting(KEY, [turn if index >= len(turns) - WHOLE else {**turn, "items": []} for index, turn in enumerate(turns)])


def _keep(turn: dict) -> None:
    turns = _load()
    _save([turn if item["id"] == turn["id"] else item for item in turns])


def page() -> dict:
    """What the page shows. While an answer is being written, its words so far."""
    with _lock:
        turns, live = _load(), _live
    cards = {item["id"]: item for item in waiting.everything()}
    shown = []
    for turn in turns:
        running = live is not None and live["turn"]["id"] == turn["id"]
        now = live["turn"] if running else turn
        shown.append({
            **{key: now[key] for key in ("id", "at", "question", "steps", "state", "error")}, "model": now["model"]["name"],
            "answer": live["text"].strip() if running else now["answer"],
            "changes": [cards[key] for key in now["changes"] if key in cards],
        })
    return {"chatgpt": chatgpt.about(), "turns": shown, "running": live is not None,
            "welcomed": bool(db.setting("assistant_welcomed"))}


def models() -> dict:
    """The models to choose from. One that is gone gives way to the first of them."""
    found, chosen = chatgpt.models(), db.setting("assistant_model")
    return {"models": found, "chosen": chosen if any(item["id"] == chosen for item in found) else found[0]["id"]}


def choose(model: str) -> None:
    if not any(item["id"] == model for item in chatgpt.models()):
        raise ApiError("اختار موديل من القايمة.", code="bad_request")
    db.set_setting("assistant_model", model)


# ------------------------------------------------------------ one question


def ask(question: str) -> None:
    global _live
    question = question.strip()[:LONGEST]
    if not question:
        raise ApiError("اكتب سؤالك.", code="bad_request")
    options = models()
    model = next(item for item in options["models"] if item["id"] == options["chosen"])
    with _lock:
        if _live is not None:
            raise ApiError("استنى الرد اللي قبله يخلص، أو وقّفه.", code="running")
        turns = _load()
        turn = {
            "id": max((item["id"] for item in turns), default=0) + 1, "at": util.now_iso(), "model": model, "client": chatgpt.active(),
            "question": question, "answer": "", "steps": [], "changes": [], "state": "running", "error": None, "items": [],
        }
        history = _history(turns, turn)
        _save([*turns, turn])
        _live = {"turn": turn, "text": "", "stop": False}
        threading.Thread(target=_work, args=(_live, history), name="assistant", daemon=True).start()


def stop() -> None:
    """Ends the answer at once. What is still on its way is dropped when it comes."""
    global _live
    with _lock:
        live, _live = _live, None
        if live is not None:
            live["stop"] = True
            live["turn"].update(state="stopped", answer=live["text"].strip())
            _keep(live["turn"])


def clear() -> None:
    with _lock:
        stop()
        db.set_setting(KEY, None)


def _history(turns: list[dict], new: dict) -> list[dict]:
    """The conversation so far, as the model is told it. An answer goes back whole
    only to the account and the model that wrote it: no other can read all of it."""
    sent, turns = [], turns[-TOLD:]
    for index, turn in enumerate(turns):
        sent.append({"role": "user", "content": turn["question"]})
        same = (turn["client"], turn["model"]["id"]) == (new["client"], new["model"]["id"])
        if turn["state"] == "done" and turn["items"] and same and index >= len(turns) - WHOLE:
            sent += turn["items"]
        elif turn["answer"]:
            sent.append({"role": "assistant", "content": turn["answer"]})
    mine = {key for turn in turns for key in turn["changes"]}
    cards = [f"{item['id']} ({item['title']} {item['subject']}): {item['state']}. {item['message']}"
             for item in waiting.everything() if item["id"] in mine]
    if cards:
        sent.append({"role": "developer", "content": "The changes you prepared, as they are now:\n" + "\n".join(cards)})
    return [*sent, {"role": "user", "content": new["question"]}]


def _work(live: dict, history: list[dict]) -> None:
    global _live
    turn, done = live["turn"], {}
    try:
        done = {"state": "done", "answer": _answer(live, history)}
    except ApiError as error:
        done = {"state": "failed", "answer": live["text"].strip(), "error": {"code": error.code, "message": error.message}}
    except Exception:
        log.exception("the question could not be answered")
        done = {"state": "failed", "answer": live["text"].strip(),
                "error": {"code": "unexpected", "message": "حصلت مشكلة غير متوقعة. اسأل تاني."}}
    finally:
        with _lock:
            if _live is live:  # nobody stopped it
                turn.update(done)
                _keep(turn)
                _live = None
        db.close()


def _answer(live: dict, history: list[dict]) -> str:
    """Goes back and forth with the model until it has no more to ask of the tools."""
    turn = live["turn"]
    for number in range(ROUNDS + 1):
        live["text"] = ""
        output = _round(live, history + turn["items"], number == ROUNDS)
        calls = [item for item in output if item.get("type") == "function_call"]
        if live["stop"] or not calls:
            turn["items"] += output
            return _words(output) or live["text"].strip()
        turn["items"] += output + [_run(live, call) for call in calls]
    return ""


def _round(live: dict, history: list[dict], last: bool) -> list[dict]:
    """One answer of the model. When ChatGPT is only busy, it is asked again twice."""
    def write(text: str) -> None:
        live["text"] += text

    for pause in (3, 10, None):
        try:
            return chatgpt.ask(live["turn"]["model"]["id"], tools.guide() + HERE, history, _offered(), on_text=write,
                               stopped=lambda: live["stop"], last=last)
        except ApiError as error:
            if error.code != "busy" or pause is None or live["text"].strip() or live["stop"]:
                raise
        time.sleep(pause)
    return []


def _offered() -> list[dict]:
    """The tools as OpenAI takes them on a ChatGPT plan: together, under one name."""
    return [{
        "type": "namespace", "name": "terra", "description": "The store's dashboard: its numbers, and changes that wait for the owner.",
        "tools": [{"type": "function", "name": item["name"], "description": item["description"], "parameters": item["inputSchema"],
                   "strict": False} for item in tools.listed()],
    }]


def _run(live: dict, call: dict) -> dict:
    """Does what the model asked of the dashboard, and says what came of it."""
    turn, name = live["turn"], str(call.get("name", ""))
    step = {"name": name, "title": tools.title(name), "state": "running"}
    turn["steps"].append(step)
    try:
        arguments = json.loads(call.get("arguments") or "{}")
    except ValueError:
        arguments = None
    if live["stop"]:
        ok, text = False, "The owner stopped this."
    elif arguments is None:
        ok, text = False, "The arguments are not valid JSON."
    else:
        ok, text = tools.run(name, arguments, WHO)
    step["state"] = "done" if ok else "failed"
    if ok and tools.prepares(name):
        change = json.loads(text)["change_id"]
        turn["changes"] = [*(key for key in turn["changes"] if key != change), change]
    return {"type": "function_call_output", "call_id": call.get("call_id"), "output": text}


def _words(output: list[dict]) -> str:
    """The text of an answer, without what the model said on the way to it."""
    said = [(item.get("phase"), "".join(part.get("text") or part.get("refusal") or "" for part in item.get("content") or []))
            for item in output if item.get("type") == "message"]
    final = [text for phase, text in said if phase != "commentary"] or [text for _, text in said]
    return "\n\n".join(text.strip() for text in final if text.strip())
