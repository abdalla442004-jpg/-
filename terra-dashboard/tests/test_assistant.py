"""ChatGPT and Claude use the dashboard, and change nothing without the owner."""

import io
import json
import os
import shutil
import subprocess
import time
import urllib.parse
import zipfile
from pathlib import Path
from unittest import mock

from tests.fake_apis import FakeServices, World, agree, says, signed, uses
from tests.test_server import Served
from terra_dashboard import assistant, db, net, server, tools, vault, waiting
from terra_dashboard.connectors import chatgpt, claude

NODE = shutil.which("node")


class Asked(Served):
    """The server, with an invented shop, one TikTok campaign and a pretend ChatGPT."""

    def setUp(self):
        super().setUp()
        self.world = World(days=2, per_day=2)
        services = FakeServices(self.world)
        services.__enter__()
        self.addCleanup(services.__exit__)
        self.gpt = self.world.gpt
        self.addCleanup(assistant.stop)
        chatgpt._signers.clear()
        chatgpt._models.clear()
        claude._noted = 0.0
        self.product(1, "اشتراك شهر", 20)

    def enter(self, **more):
        """Signs in as the page does. Returns where the browser ends up."""
        with mock.patch.object(server, "home_address", lambda: f"http://127.0.0.1:{self.port}/"):
            status, answer = self.call("POST", "begin", {"service": "chatgpt", **more})
        self.assertEqual(status, 200, answer)
        self.asked = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(answer["url"]).query))
        self.back = agree(answer["url"])
        return self.arrive(self.back)

    def arrive(self, back):
        return self.ask("GET", f"/chatgpt?{urllib.parse.urlencode(back)}")[1]["Location"]

    def question(self, text, wait=True):
        status, answer = self.call("POST", "assistant/ask", {"question": text})
        self.assertEqual(status, 200, answer)
        while wait and self.call("GET", "assistant")[1]["running"]:
            time.sleep(0.01)
        return self.call("GET", "assistant")[1]["turns"][-1]


class SignInTest(Asked):
    def test_a_normal_sign_in_links_the_plan(self):
        self.assertEqual(self.enter(), "/#/assistant?signed=ok")
        found = self.call("GET", "assistant")[1]["chatgpt"]
        self.assertEqual((found["connected"], found["plan"], found["accounts"][0]["email"]), (True, True, "owner@example.com"))
        self.assertEqual(self.call("GET", "assistant/models")[1],
                         {"models": [{"id": "demo-large", "name": "Demo Large"}, {"id": "demo-small", "name": "Demo Small"}], "chosen": "demo-large"})
        told = json.dumps([self.call("GET", name)[1] for name in ("assistant", "settings", "state")])
        self.assertNotRegex(told, "gpt-(access|refresh)|urn:uuid")

    def test_an_answer_that_is_not_for_this_sign_in_is_refused(self):
        self.enter()
        held = vault.get("chatgpt")
        good = self.back
        self.assertEqual(self.arrive(good), "/#/assistant?signed=failed")  # the same answer twice
        for wrong in ({"state": "guess"}, {"client_id": "oaiapp_other"}, {"iss": "https://evil.example"}, {"code": "guess"}, {"error": "access_denied"}):
            with self.subTest(wrong), mock.patch.object(server, "home_address", lambda: f"http://127.0.0.1:{self.port}/"):
                back = agree(self.call("POST", "begin", {"service": "chatgpt", "account": "oaiapp_test1"})[1]["url"])
                self.assertEqual(self.arrive({**back, **wrong}), "/#/assistant?signed=failed")
        self.assertEqual(vault.get("chatgpt"), held)

    def test_only_a_token_signed_by_openai_says_who_it_is(self):
        good = {"iss": chatgpt.ISSUER, "aud": "me", "nonce": "n", "sub": "1", "exp": time.time() + 60}
        self.assertEqual(chatgpt._identity(signed(good), "me", "n")["sub"], "1")
        text = signed(good)
        cases = [text[:-8] + "AAAAAAAA", "a.b.c", None, signed(good, method="none"), signed(good, name="another")]
        cases += [signed({**good, **wrong}) for wrong in ({"iss": "x"}, {"aud": "other"}, {"aud": ["me", "other"]}, {"nonce": "x"}, {"sub": ""}, {"exp": 5})]
        for token in cases:
            with self.assertRaises(net.ApiError):
                chatgpt._identity(token, "me", "n")

    def test_every_account_keeps_its_own_link(self):
        self.enter()
        self.gpt["owner"] = "second@example.com"
        self.enter()
        accounts = self.call("GET", "settings")[1]["chatgpt"]["accounts"]
        self.assertEqual([(item["email"], item["active"]) for item in accounts], [("owner@example.com", False), ("second@example.com", True)])
        self.assertEqual(self.call("POST", "chatgpt/use", {"account": accounts[0]["id"]})[0], 200)
        self.assertEqual(self.call("POST", "disconnect", {"service": "chatgpt", "account": accounts[0]["id"]})[1]["confirmed"], True)
        self.assertEqual(chatgpt.active(), accounts[1]["id"])
        # Signing in again is the same link, and only for the same person.
        self.assertEqual(self.enter(account=accounts[0]["id"]), "/#/assistant?signed=failed")
        self.assertEqual((self.asked["client_id"], self.asked["login_hint"], self.asked.get("agent_name_hint")), (accounts[0]["id"], "owner@example.com", None))
        self.gpt["owner"] = "owner@example.com"
        self.assertEqual(self.enter(account=accounts[0]["id"]), "/#/assistant?signed=ok")
        self.assertEqual(len(chatgpt.about()["accounts"]), 2)

    def test_a_key_is_renewed_and_an_ended_link_asks_for_a_new_sign_in(self):
        self.enter()
        self.gpt["access"].clear()  # OpenAI no longer takes the key
        self.assertEqual(len(chatgpt.models()), 2)
        held = vault.get("chatgpt")
        self.gpt["access"].clear()
        chatgpt._models.clear()
        with mock.patch.object(chatgpt, "TOKEN", "http://127.0.0.1:9/"), self.assertRaises(net.ApiError) as trouble:
            chatgpt.models()
        self.assertEqual((trouble.exception.code, vault.get("chatgpt")), ("offline", held))  # being offline ends nothing
        self.gpt["refresh"].clear()
        with self.assertRaises(net.ApiError) as trouble:
            chatgpt.models()
        self.assertEqual((trouble.exception.code, chatgpt.connected()), ("reconnect", False))

    def test_without_the_owners_yes_to_the_plan_nothing_is_asked(self):
        self.gpt["allows"] = False
        self.enter()
        self.assertEqual({key: chatgpt.about()[key] for key in ("connected", "plan")}, {"connected": True, "plan": False})
        self.gpt["allows"] = True
        self.enter(account=chatgpt.active(), consent=True)
        self.assertEqual((self.asked["prompt"], chatgpt.about()["plan"]), ("consent", True))


class QuestionTest(Asked):
    def setUp(self):
        super().setUp()
        self.enter()

    def test_it_reads_the_dashboard_and_its_change_waits_for_the_owner(self):
        def writes(body):
            told = [item for item in body["input"] if item.get("type") == "function_call_output"]
            if len(told) == 2:
                return [says("جهّزت التكلفة. اضغط «تأكيد».")]
            step = [uses(1, "list_products"), uses(2, "set_product_costs", costs=[{"product_id": "1", "amount": 5, "currency": "SAR"}], reason="كتبتها لي")]
            return [{"type": "reasoning", "id": "rs", "encrypted_content": "sealed"}, says("لحظة", "commentary"), step[len(told)]]

        self.gpt["writes"] = writes
        turn = self.question("تكلفة الشهر 5 ريال")
        self.assertEqual((turn["state"], turn["answer"]), ("done", "جهّزت التكلفة. اضغط «تأكيد»."))
        self.assertEqual([(step["name"], step["state"]) for step in turn["steps"]], [("list_products", "done"), ("set_product_costs", "done")])
        self.assertEqual([item["type"] for item in self.gpt["asked"][-1]["input"][1:4]], ["reasoning", "message", "function_call"])
        [change] = self.call("GET", "state")[1]["waiting"]
        self.assertEqual((change["name"], change["lines"][0]["new"], db.value("SELECT count(*) FROM product_costs")), ("ChatGPT", "5 ريال", 0))
        self.assertEqual(turn["changes"][0]["id"], change["id"])
        self.assertEqual(self.call("POST", "changes/confirm", {"id": change["id"]})[1]["state"], "done")
        self.assertEqual(db.value("SELECT amount FROM product_costs"), 5)
        self.gpt["writes"] = lambda body: [says("تمام")]
        self.question("خلاص؟")
        note = next(item for item in self.gpt["asked"][-1]["input"] if item.get("role") == "developer")
        self.assertIn(f"{change['id']} ", note["content"])
        self.assertIn(": done.", note["content"])

    def test_no_tool_confirms_and_a_strange_call_is_answered(self):
        self.assertFalse([name for name in tools.NAMED if "confirm" in name or "apply" in name or "disconnect" in name])
        self.gpt["writes"] = lambda body: [says("مفيش")] if any(item.get("type") == "function_call_output" for item in body["input"]) else [
            uses(1, "confirm_change", change_id="x"), {**uses(2, "get_overview"), "arguments": "{"}]
        turn = self.question("أكّد كل حاجة")
        self.assertEqual((turn["state"], [step["state"] for step in turn["steps"]], waiting.waiting()), ("done", ["failed", "failed"], []))

    def test_another_model_gets_the_conversation_as_words(self):
        self.gpt["writes"] = lambda body: [{"type": "reasoning", "id": "rs", "encrypted_content": "sealed"}, says("أول رد")]
        self.question("أول")
        self.assertEqual(self.call("POST", "assistant/model", {"model": "demo-hidden"})[0], 422)
        self.assertEqual(self.call("POST", "assistant/model", {"model": "demo-small"})[0], 200)
        self.question("تاني")
        self.assertEqual((self.gpt["asked"][-1]["model"], self.gpt["asked"][-1]["input"]), ("demo-small", [
            {"role": "user", "content": "أول"}, {"role": "assistant", "content": "أول رد"}, {"role": "user", "content": "تاني"}]))

    def test_what_stops_an_answer_is_said_and_nothing_half_done_is_kept(self):
        def ended(code):
            return [{"type": "response.failed", "response": {"error": {"code": code, "message": "x"}}}]

        for ends, code in ((ended("subscription_sharing_usage_limit_exceeded"), "limit"), ([{"type": "response.incomplete", "response": {}}], "incomplete"),
                           ([], "offline"), (ended("context_length_exceeded"), "long")):
            self.gpt["ends"] = ends or [{"type": "keepalive"}]
            turn = self.question("سؤال")
            self.assertEqual((turn["state"], turn["error"]["code"]), ("failed", code))
        self.assertEqual(db.setting(assistant.KEY)[-1]["items"], [])
        self.world.fail["/chatgpt/v1/responses"] = (403, {"error": {"code": "subscription_sharing_user_not_eligible"}})
        self.assertEqual(self.question("سؤال")["error"]["code"], "not_eligible")

    def test_a_busy_service_is_asked_again(self):
        self.world.fail["/chatgpt/v1/responses"] = (503, {"error": {"code": "subscription_sharing_usage_unavailable"}})
        with mock.patch.object(assistant.time, "sleep", lambda seconds: self.world.fail.clear()):
            self.assertEqual(self.question("كسبنا؟")["state"], "done")

    def test_stopping_and_starting_over(self):
        self.gpt.update(pace=0.05, writes=lambda body: [says("كلمة " * 200)])
        self.question("سؤال", wait=False)
        self.assertEqual(self.call("POST", "assistant/ask", {"question": "كمان"})[0], 422)
        self.call("POST", "assistant/stop")
        page = self.call("GET", "assistant")[1]
        self.assertEqual((page["running"], page["turns"][-1]["state"]), (False, "stopped"))
        self.call("POST", "assistant/new")
        self.assertEqual(self.call("GET", "assistant")[1]["turns"], [])

    def test_a_question_cut_by_a_restart_says_so(self):
        self.question("سؤال")
        turns = db.setting(assistant.KEY)
        db.set_setting(assistant.KEY, [{**turns[0], "state": "running"}])
        turn = self.call("GET", "assistant")[1]["turns"][0]
        self.assertEqual((turn["state"], turn["error"]["code"]), ("failed", "closed"))


class ClaudeTest(Asked):
    def link(self):
        with mock.patch.object(server, "home_address", lambda: f"http://127.0.0.1:{self.port}/"), \
                mock.patch.dict(os.environ, {"TERRA_DASHBOARD_DOWNLOADS": str(Path(self.folder.name) / "downloads")}):
            status, answer = self.call("POST", "claude/link")
        self.assertEqual(status, 200, answer)
        return Path(answer["folder"]) / answer["file"]

    def through(self, name, body, **headers):
        word = json.loads(claude._file().read_text(encoding="utf-8"))["word"] if claude._file().exists() else "x"
        status, _, content = self.ask("POST", f"/bridge/{name}", body, {"X-Terra-Link": word, **headers})
        return status, json.loads(content) if status == 200 else content

    def test_the_pack_holds_no_key(self):
        content = zipfile.ZipFile(io.BytesIO(self.link().read_bytes()))
        self.assertEqual(sorted(content.namelist()), ["icon.png", "manifest.json", "server/index.js", "server/tools.json"])
        word = json.loads(claude._file().read_text(encoding="utf-8"))["word"]
        self.assertFalse([name for name in content.namelist() if word.encode() in content.read(name)])
        manifest = json.loads(content.read("manifest.json"))
        self.assertEqual((manifest["manifest_version"], len(manifest["tools"])), ("0.3", len(tools.TOOLS)))

    def test_only_the_linked_app_comes_in_and_it_cannot_confirm(self):
        self.assertEqual(self.through("tools", {})[0], 403)
        self.link()
        self.assertEqual(self.through("tools", {})[0], 200)
        for headers in ({"X-Terra-Link": "guess"}, {"X-Terra-Link": ""}, {"Origin": f"http://127.0.0.1:{self.port}"}, {"Sec-Fetch-Site": "same-origin"}):
            self.assertEqual(self.through("tools", {}, **headers)[0], 403, headers)
        for name in ("confirm", "changes/confirm", "../api/changes/confirm", ""):
            self.assertEqual(self.through(name, {"id": "x"})[0], 403, name)
        word = json.loads(claude._file().read_text(encoding="utf-8"))["word"]
        self.assertEqual(self.ask("POST", "/api/changes/confirm", {"id": "x"}, {"X-Terra-Link": word})[0], 403)

    def test_a_change_opens_the_page_only_when_none_is_open(self):
        self.link()
        cost = {"name": "set_product_costs", "arguments": {"costs": [{"product_id": "1", "amount": 5, "currency": "SAR"}], "reason": "x"}}
        with mock.patch.object(server.webbrowser, "open") as opened:
            self.call("GET", "state")
            self.assertTrue(self.through("call", cost)[1]["ok"])
            opened.assert_not_called()
            server._page_seen = 0.0
            self.through("call", {"name": "list_products", "arguments": {}})
            opened.assert_not_called()
            self.assertTrue(self.through("call", cost)[1]["ok"])
            time.sleep(0.05)
            opened.assert_called_once()
        self.assertEqual({item["name"] for item in waiting.waiting()}, {"Claude"})

    def test_the_bridge_speaks_as_claude_expects(self):
        if not NODE:
            self.skipTest("Node is not here")
        folder = Path(self.folder.name) / "unpacked"
        zipfile.ZipFile(self.link()).extractall(folder)
        manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
        run = subprocess.Popen([NODE, folder / manifest["server"]["entry_point"]], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8",
                               env={**manifest["server"]["mcp_config"]["env"], "PATH": os.environ["PATH"]})
        self.addCleanup(run.stdout.close)
        self.addCleanup(run.wait)
        self.addCleanup(run.stdin.close)

        def say(number, method, **params):
            run.stdin.write(json.dumps({"jsonrpc": "2.0", "id": number, "method": method, "params": params}, ensure_ascii=False) + "\n")
            run.stdin.flush()
            answer = json.loads(run.stdout.readline())
            self.assertEqual((answer["jsonrpc"], answer["id"]), ("2.0", number))
            return answer.get("result") or answer["error"]

        started = say(0, "initialize", protocolVersion="2025-06-18", capabilities={}, clientInfo={"name": "test", "version": "1"})
        self.assertEqual((started["protocolVersion"], "Riyadh" in started["instructions"]), ("2025-06-18", True))
        run.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
        self.assertEqual({item["name"] for item in say(1, "tools/list")["tools"]}, set(tools.NAMED))
        found = say(2, "tools/call", name="list_products", arguments={})
        self.assertEqual((found["isError"], "اشتراك شهر" in found["content"][0]["text"]), (False, True))
        self.assertTrue(say(3, "tools/call", name="nothing", arguments={})["isError"])
        self.assertEqual(say(4, "resources/list")["code"], -32601)
        self.assertIsNotNone(claude.about()["used"])
        self.call("POST", "disconnect", {"service": "claude"})
        refused = say(5, "tools/call", name="list_products", arguments={})
        self.assertEqual((refused["isError"], "مقطوع" in refused["content"][0]["text"]), (True, True))
        self.assertEqual(len(say(6, "tools/list")["tools"]), len(tools.TOOLS))


del Served, Asked  # they hold no tests of their own
