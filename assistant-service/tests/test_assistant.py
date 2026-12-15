import http.client
import json
import tempfile
import threading
import unittest
import unittest.mock
from pathlib import Path

from mira_assistant.config import Config, ConfigError, load_config
from mira_assistant.llm import Llm, describe
from mira_assistant.logic import Assistant, RequestError, parse_turn
from mira_assistant.safety import REST_REPLY, fatigue, red_flag, safe_reply
from mira_assistant.server import AssistantServer

COMMANDS = [{"id": "done-five", "does": "finished 5 repetitions"}, {"id": "end-session", "does": "end the session"}]


def turn(text, **kw):
    return parse_turn({"text": text, "screen": "exercise", "commands": COMMANDS, "exercise": "Squat",
                       "set": 1, "sets": 2, "reps": 5, "target": 10, **kw})


class FakeLlm:
    def __init__(self, result=("none", "Hello!")):
        self.result = result
        self.calls = []
        self.last_error = None

    def ask(self, text, context, rest=False):
        self.calls.append((text, rest))
        return self.result


class Safety(unittest.TestCase):
    def test_red_flags(self):
        cases = {"my knee hurts": "pain", "I have chest pain": "chest", "I feel dizzy": "dizzy",
                 "I can't breathe properly": "breathing", "I feel sick": "nausea", "I fell down": "fall",
                 "my arm is numb": "numbness", "there's a sharp pain in my back": "pain",
                 "I feel lightheaded": "dizzy"}
        for text, category in cases.items():
            self.assertEqual(red_flag(text), category, text)
        for text in ("I'm ready", "next exercise", "that was hard work", "how many are left"):
            self.assertIsNone(red_flag(text), text)

    def test_fatigue(self):
        for text in ("I'm so tired", "can I take a break", "I need some water", "this is too hard", "I'm exhausted"):
            self.assertTrue(fatigue(text), text)
        self.assertFalse(fatigue("start the session"))

    def test_replies_are_checked(self):
        self.assertIsNone(safe_reply("Take some ibuprofen and rest."))
        self.assertIsNone(safe_reply("Put ice on it."))
        self.assertIsNone(safe_reply("   "))
        self.assertEqual(safe_reply(" Well done!  Keep going. "), "Well done! Keep going.")
        long = "You are doing great. " * 30
        self.assertLessEqual(len(safe_reply(long)), 220)
        self.assertTrue(safe_reply(long).endswith("."))


class Turns(unittest.TestCase):
    def test_red_flag_never_reaches_the_llm(self):
        llm = FakeLlm()
        out = Assistant(llm).turn(turn("my knee really hurts"))
        self.assertEqual((out["kind"], out["pause"], out["report"]), ("safety", True, "pain"))
        self.assertIn("physiotherapist", out["reply"])
        self.assertEqual(llm.calls, [])

    def test_replies_never_claim_something_was_noted(self):
        for text in ("my knee really hurts", "my chest feels tight", "I feel dizzy", "I'm really tired"):
            reply = Assistant(FakeLlm()).turn(turn(text))["reply"]
            self.assertNotIn("noted", reply.lower(), text)

    def test_nothing_is_written_to_disk(self):
        with tempfile.TemporaryDirectory() as tmp, unittest.mock.patch("builtins.open") as opened:
            Assistant(FakeLlm()).turn(turn("my knee really hurts"))
            Assistant(FakeLlm()).turn(turn("I'm thirsty"))
            opened.assert_not_called()
            self.assertEqual(list(Path(tmp).iterdir()), [])

    def test_chest_pain_is_urgent(self):
        out = Assistant(FakeLlm()).turn(turn("my chest feels tight"))
        self.assertIn("call for help", out["reply"])

    def test_tired_rests_at_once_with_the_fixed_reply(self):
        llm = FakeLlm(("none", "Take a painkiller."))
        for text in ("I'm really tired", "I'm thirsty"):
            out = Assistant(llm).turn(turn(text))
            self.assertEqual((out["kind"], out["pause"], out["report"], out["reply"]), ("rest", True, "fatigue", REST_REPLY))
        self.assertEqual(llm.calls, [])

    def test_command_or_reply_from_the_llm(self):
        out = Assistant(FakeLlm(("add-one", ""))).turn(turn("add one please"))
        self.assertEqual((out["kind"], out["command"], out["pause"]), ("command", "add-one", False))
        out = Assistant(FakeLlm(("none", "You have 5 left in this set."))).turn(turn("is this one hard"))
        self.assertEqual((out["kind"], out["reply"]), ("reply", "You have 5 left in this set."))
        out = Assistant(FakeLlm(None)).turn(turn("blah"))
        self.assertEqual(out["kind"], "none")

    def test_requests_are_validated(self):
        for bad in ({}, {"text": ""}, {"text": 5}, {"text": "x", "commands": [{"id": "Bad Id"}]},
                    {"text": "x", "lastScore": 80}, {"text": "x", "reps": -1}, {"text": "x", "set": True}):
            with self.assertRaises(RequestError):
                parse_turn(bad)
        self.assertEqual(len(parse_turn({"text": "x" * 500})["text"]), 200)


class LlmClient(unittest.TestCase):
    def test_prompt_schema_and_answer(self):
        seen = {}

        def post(url, payload, timeout):
            seen.update(payload=payload, timeout=timeout)
            return {"choices": [{"message": {"content": json.dumps({"command": "end-session", "reply": ""})}}]}

        llm = Llm("http://127.0.0.1:8769/v1/chat/completions", 9.0, post=post)
        self.assertEqual(llm.ask("I want to stop now", turn("I want to stop now"))[:2], ("end-session", ""))
        schema = seen["payload"]["response_format"]["json_schema"]["schema"]
        self.assertEqual(schema["properties"]["command"]["enum"], ["none", "done-five", "end-session"])
        self.assertIn("Patient said: \"I want to stop now\"", seen["payload"]["messages"][-1]["content"])
        self.assertEqual(seen["timeout"], 9.0)

    def test_rest_offers_no_commands(self):
        seen = {}

        def post(url, payload, timeout):
            seen["payload"] = payload
            return {"choices": [{"message": {"content": json.dumps({"command": "done-five", "reply": "Rest."})}}]}

        self.assertEqual(Llm("u", 9.0, post=post).ask("tired", turn("tired"), rest=True)[:2], ("none", "Rest."))
        self.assertEqual(seen["payload"]["response_format"]["json_schema"]["schema"]["properties"]["command"]["enum"],
                         ["none"])

    def test_failures_and_unknown_commands(self):
        def broken(*a):
            raise OSError("connection refused")

        llm = Llm("u", 9.0, post=broken)
        with self.assertLogs("mira.assistant.llm", "WARNING"):
            self.assertIsNone(llm.ask("x", turn("x")))
        self.assertEqual(llm.last_error, "connection refused")
        bad = Llm("u", 9.0, post=lambda *a: {"choices": [{"message": {"content": "not json"}}]})
        with self.assertLogs("mira.assistant.llm", "WARNING"):
            self.assertIsNone(bad.ask("x", turn("x")))
        odd = Llm("u", 9.0, post=lambda *a: {"choices": [{"message": {"content": '{"command": "launch", "reply": "Hi"}'}}]})
        self.assertEqual(odd.ask("x", turn("x"))[:2], ("none", "Hi"))

    def test_context_text(self):
        text = describe(turn("x", lastScore=37.5))
        for part in ("Screen: exercise", "Exercise: Squat", "Set 1 of 2", "Repetitions in this set: 5 of 10",
                     "Last AI movement score: 37.5 out of 50", "- done-five: finished 5 repetitions"):
            self.assertIn(part, text)


class ConfigTests(unittest.TestCase):
    def test_load_and_refuse(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "a.ini"
            path.write_text("[assistant]\ntimeout_s = 8\n", encoding="utf-8")
            config = load_config(str(path))
            self.assertEqual((config.timeout_s, config.listen_port), (8.0, 8768))
            path.write_text("[assistant]\nreports_file = /home/jetson/r.jsonl\n", encoding="utf-8")
            with self.assertRaises(ConfigError):  # the reports file is gone
                load_config(str(path))
            path.write_text("[assistant]\nllm_url = http://10.0.0.2:8769/v1/chat/completions\n", encoding="utf-8")
            with self.assertRaises(ConfigError):
                load_config(str(path))
            path.write_text("[assistant]\nmodel = x\n", encoding="utf-8")
            with self.assertRaises(ConfigError):
                load_config(str(path))


class Server(unittest.TestCase):
    def setUp(self):
        self.llm = FakeLlm(("none", "Hello there!"))
        self.server = AssistantServer(Config(), Assistant(self.llm), lambda: {"ok": True}, port=0)
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()

    def request(self, method, path, body=None, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        base = {"X-MIRA-Agent": "1", "Content-Type": "application/json", "Origin": "http://127.0.0.1:8080"}
        data = None if body is None else (body if isinstance(body, bytes) else json.dumps(body).encode())
        conn.request(method, path, body=data, headers={**base, **(headers or {})})
        response = conn.getresponse()
        payload = response.read()
        conn.close()
        return response.status, (json.loads(payload) if payload else None), response

    def test_turn_and_health(self):
        status, body, response = self.request("POST", "/v1/assistant/turn", {"text": "hello", "screen": "plan"})
        self.assertEqual((status, body["kind"], body["reply"]), (200, "reply", "Hello there!"))
        self.assertEqual(response.getheader("Access-Control-Allow-Origin"), "http://127.0.0.1:8080")
        self.assertEqual(self.request("GET", "/v1/health")[1], {"ok": True})

    def test_refused(self):
        self.assertEqual(self.request("POST", "/v1/assistant/turn", {"text": "x"}, {"X-MIRA-Agent": "0"})[0], 403)
        self.assertEqual(self.request("POST", "/v1/assistant/turn", {"text": "x"}, {"Origin": "http://evil.example"})[0], 403)
        self.assertEqual(self.request("POST", "/v1/assistant/turn", {"text": "x"}, {"Content-Type": "text/plain"})[0], 415)
        self.assertEqual(self.request("POST", "/v1/assistant/turn", b"not json")[0], 400)
        self.assertEqual(self.request("POST", "/v1/assistant/turn", {"text": ""})[0], 400)
        self.assertEqual(self.request("POST", "/v1/other", {"text": "x"})[0], 404)
        self.assertEqual(self.request("POST", "/v1/assistant/turn", b"x" * 9000)[0], 413)

    def test_preflight(self):
        status, _, response = self.request("OPTIONS", "/v1/assistant/turn")
        self.assertEqual(status, 204)
        self.assertIn("POST", response.getheader("Access-Control-Allow-Methods"))
        self.assertIn("Content-Type", response.getheader("Access-Control-Allow-Headers"))


class Guards(unittest.TestCase):
    def test_a_reply_that_only_repeats_the_patient_is_replaced(self):
        from mira_assistant.logic import NOT_CAUGHT
        for said, reply in (("Okay. Now...", "Okay. Now..."), ("It doesn't take time to listen. Meow.",
                                                                "It doesn't take time to listen. Meow.")):
            out = Assistant(FakeLlm(("none", reply))).turn(turn(said))
            self.assertEqual(out["reply"], NOT_CAUGHT)
        out = Assistant(FakeLlm(("none", "I'm MIRA, your physiotherapy assistant."))).turn(turn("who are you"))
        self.assertEqual(out["reply"], "I'm MIRA, your physiotherapy assistant.")

    def test_screen_status_reaches_the_prompt_with_examples(self):
        seen = {}

        def post(url, payload, timeout):
            seen["payload"] = payload
            return {"choices": [{"message": {"content": json.dumps({"command": "none", "reply": "Done for today."})}}]}

        t = turn("can we start", status="Today's session is complete.")
        Llm("u", 9.0, post=post).ask("can we start", t)
        messages = seen["payload"]["messages"]
        self.assertEqual([m["role"] for m in messages], ["system", "user", "assistant", "user", "assistant",
                                                         "user", "assistant", "user"])
        self.assertIn("On screen: Today's session is complete.", messages[-1]["content"])
        with self.assertRaises(RequestError):
            parse_turn({"text": "x", "status": 5})


class Promises(unittest.TestCase):
    def test_no_promises_when_nothing_can_be_done(self):
        from mira_assistant.logic import CANNOT
        idle = {"text": "x", "screen": "robot idle screen", "status": "Today's session is complete."}
        for reply in ("Okay, I'll start the session.", "Okay, I'm ready to start.", "Okay, I'll stop now.",
                      "Take your time. Just say start when you are ready."):
            out = Assistant(FakeLlm(("none", reply))).turn(parse_turn({**idle, "text": "can we start"}))
            self.assertEqual(out["reply"], "Today's session is complete.", reply)
        out = Assistant(FakeLlm(("none", "I'll start now."))).turn(parse_turn({"text": "start"}))
        self.assertEqual(out["reply"], CANNOT)
        out = Assistant(FakeLlm(("none", "You're welcome."))).turn(parse_turn({**idle, "text": "thank you"}))
        self.assertEqual(out["reply"], "You're welcome.")
        out = Assistant(FakeLlm(("none", "Okay, I'll start when you say so."))).turn(turn("hmm"))
        self.assertEqual(out["reply"], "Okay, I'll start when you say so.")


class Mira2(unittest.TestCase):
    """MIRA 2.0 additions: memory, Arabic, group privacy, alerts, guards, offline fallback."""

    def test_red_flags_alert_staff_in_both_languages(self):
        for text in ("my knee hurts a lot", "I feel dizzy", "my back feels a bit strange", "عندي دوخة", "ركبتي توجعني",
                     "ما اقدر اتنفس"):
            out = Assistant(FakeLlm()).turn(turn(text))
            self.assertEqual((out["kind"], out["pause"], out["alert"]), ("safety", True, True), text)
        self.assertEqual(Assistant(FakeLlm()).turn(turn("عندي دوخة"))["language"], "ar")
        for text in ("تنفس ببطء", "مرحبا بالعالم", "how are you"):
            self.assertIsNone(red_flag(text), text)

    def test_llm_concern_becomes_a_fixed_safety_reply(self):
        from mira_assistant.llm import LlmAnswer
        out = Assistant(FakeLlm(LlmAnswer("none", "Keep going!", "unwell"))).turn(turn("hmm I don't know"))
        self.assertEqual((out["kind"], out["alert"]), ("safety", True))
        self.assertNotIn("Keep going", out["reply"])

    def test_progress_comes_from_the_dashboard_not_the_model(self):
        llm = FakeLlm(("none", "You have 4 of 10 left."))
        out = Assistant(llm).turn(turn("how many reps do I have left"))
        self.assertEqual(out["reply"], "You have done 5 of 10, so 5 to go. This is set 1 of 2.")
        self.assertEqual(llm.calls, [])
        self.assertIn("30", Assistant(llm).turn(turn("how much is left", restSeconds=30))["reply"])
        self.assertIn("باقي 5", Assistant(llm).turn(turn("كم باقي"))["reply"])

    def test_medical_and_plan_questions_get_fixed_replies(self):
        llm = FakeLlm(("none", "You probably have arthritis."))
        for text in ("do I have arthritis", "should I take ibuprofen", "is it serious"):
            self.assertIn("physiotherapist", Assistant(llm).turn(turn(text))["reply"], text)
        for text in ("should I do more sets", "can we add another exercise", "change my plan"):
            self.assertIn("plan", Assistant(llm).turn(turn(text))["reply"], text)
        self.assertEqual(llm.calls, [])

    def test_explain_uses_the_therapist_description(self):
        out = Assistant(FakeLlm()).turn(turn("how do I do this exercise", exerciseDescription="Stand tall. Bend your knees. Rise."))
        self.assertEqual(out["reply"], "Stand tall. Bend your knees.")

    def test_command_guard_asks_again_without_commands(self):
        class TwoStep(FakeLlm):
            def ask(self, text, context, rest=False):
                self.calls.append(len(context.get("commands") or []))
                return ("add-one", "", "none") if context.get("commands") else ("none", "I'm doing well, thanks!", "none")
        llm = TwoStep()
        out = Assistant(llm).turn(turn("how are you"))
        self.assertEqual((out["kind"], out["reply"], llm.calls), ("reply", "I'm doing well, thanks!", [2, 0]))
        llm = TwoStep()
        out = Assistant(llm).turn(turn("you missed one, add it"))
        self.assertEqual((out["kind"], out["command"], llm.calls), ("command", "add-one", [2]))

    def test_group_mode_hides_names_and_scores(self):
        t = turn("hello", mode="group", patients=3, patientName="Sara", lastScore=40)
        self.assertIsNone(t["patientName"])
        self.assertIsNone(t["lastScore"])
        text = describe(t)
        self.assertIn("group of 3", text)
        self.assertNotIn("Sara", text)
        self.assertNotIn("40", text)

    def test_scores_are_never_invented(self):
        out = Assistant(FakeLlm(("none", "Your score is 45 out of 50."))).turn(turn("hmm", lastScore=38))
        self.assertNotIn("45", out["reply"] or "")
        out = Assistant(FakeLlm(("none", "Your last score was 38 out of 50."))).turn(turn("hmm", lastScore=38))
        self.assertIn("38", out["reply"])

    def test_memory_is_short_and_per_conversation(self):
        from mira_assistant.logic import Memory
        now = [0.0]
        memory = Memory(turns=2, minutes=1, clock=lambda: now[0])
        for i in range(3):
            memory.add("a", f"q{i}", f"r{i}")
        self.assertEqual([q for q, _ in memory.get("a")], ["q1", "q2"])
        self.assertEqual(memory.get("b"), [])
        now[0] = 61.0
        self.assertEqual(memory.get("a"), [])
        memory.add("a", "q", "r")
        memory.forget("a")
        self.assertEqual(memory.get("a"), [])

    def test_offline_fallback_only_for_mira2_dashboards(self):
        self.assertEqual(Assistant(FakeLlm(None)).turn(turn("hello"))["kind"], "none")
        out = Assistant(FakeLlm(None)).turn(turn("hello", conversation="s1:A"))
        self.assertEqual((out["kind"], out["offline"]), ("reply", True))
        out = Assistant(FakeLlm(None)).turn(turn("مرحبا", conversation="s1:A"))
        self.assertEqual(out["language"], "ar")

    def test_diagnoses_and_plan_changes_are_blocked_in_replies(self):
        for reply in ("You might have a muscle strain.", "Let's add two more sets.", "You can skip the rest of the plan."):
            self.assertIsNone(safe_reply(reply), reply)
        self.assertEqual(safe_reply("You have 5 left in this set."), "You have 5 left in this set.")
