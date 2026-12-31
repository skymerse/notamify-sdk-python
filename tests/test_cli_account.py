import json
import os
import unittest
from unittest import mock

from notamify_sdk.cli.app import ROUTE_FLAGS

from tests._fake_account import FakeAccountServer, ToolFailure, approve_in_background
from tests._fake_api import paged_notams, sample_notam
from tests.test_cli import FLIGHT, JOB, CLITestCase

BILLING = {"credits_used": 1, "pricing_mode": "promotion"}


def summarized(notam: dict) -> dict:
    """search_* tools return summarised interpretations, like the hosted server."""
    interp = notam["interpretation"]
    return {**notam, "interpretation": {k: interp.get(k) for k in ("category", "excerpt", "affected_elements", "schedule_description", "schedules")}}


class AccountCLITestCase(CLITestCase):
    def setUp(self):
        super().setUp()
        self.account = FakeAccountServer().start()
        self.account_env = mock.patch.dict(os.environ, {"NOTAMIFY_MCP_URL": self.account.mcp_url, "NOTAMIFY_TOKEN": ""})
        self.account_env.start()
        self.browser.stop()
        self.browser = mock.patch("webbrowser.open", side_effect=lambda url: approve_in_background(url) or True)
        self.browser.start()

    def tearDown(self):
        self.account_env.stop()
        self.account.stop()
        super().tearDown()

    def sign_in(self):
        code, data, err = self.run_json("auth", "login", "--login-timeout", "10")
        self.assertEqual(code, 0, err)
        return data


class AccountLoginTests(AccountCLITestCase):
    def test_login_verifies_with_a_free_call(self):
        self.account.tool("search_active_notams", {})
        data = self.sign_in()
        self.assertTrue(data["verified"])
        self.assertEqual(data["tools_available"], 1)
        self.assertEqual(data["scopes"], ["notams:read", "briefings:write"])
        self.assertEqual(self.account.tool_calls, [])  # tools/list only, nothing billed

    def test_status_and_logout(self):
        self.sign_in()
        code, data, _ = self.run_json("auth", "status")
        self.assertEqual(code, 0)
        self.assertEqual(data["notams_and_briefings"], "account")
        self.assertIsNone(data["watcher"])
        code, data, _ = self.run_json("auth", "logout", "--account")
        self.assertTrue(data["account_signed_out"])
        self.assertTrue(self.account.revoked_grants)
        code, _, _ = self.run_json("auth", "status")
        self.assertEqual(code, 3)

    def test_denied(self):
        self.account.deny = True
        code, _, err = self.run_json("auth", "login", "--login-timeout", "10")
        self.assertEqual(code, 1)
        self.assertEqual(err["error"]["code"], "login_denied")


class AccountCommandTests(AccountCLITestCase):
    def setUp(self):
        super().setUp()
        self.sign_in()

    def test_notams_active_uses_the_search_tool(self):
        page = paged_notams(45)

        def search(args):
            status, body = page(_FakeQuery(args))
            return {**body, "notams": [summarized(n) for n in body["notams"]], "mcp_billing": BILLING, "source": "Notamify"}

        self.account.tool("search_active_notams", search)
        code, data, err = self.run_json("notams", "active", "epwa", "--start", "2026-11-09T10:00:00Z", "--hours", "6", "--effect", "CLOSED:RUNWAY")
        self.assertEqual(code, 0, err)
        name, args = self.account.tool_calls[-1]
        self.assertEqual(name, "search_active_notams")
        self.assertEqual(args["locations"], ["EPWA"])
        self.assertEqual(args["starts_at"], "2026-11-09T10:00:00Z")
        self.assertEqual(args["affected_element"], [{"effect": "CLOSED", "type": "RUNWAY"}])
        self.assertEqual((args["page"], args["per_page"]), (1, 30))
        self.assertEqual(data["auth"], "account")
        self.assertEqual(data["credits_charged"], 1)
        self.assertEqual(data["pricing_mode"], "promotion")
        self.assertFalse(data["complete"])
        self.assertEqual(self.api.requests, [])  # the REST API was not used

    def test_all_pages_quote_the_account_rate(self):
        self.account.tool("search_active_notams", {"notams": [], "total_count": 0, "page": 1, "per_page": 30})
        code, _, err = self.run_json("notams", "active", "EPWA", "--all", "--max-pages", "3")
        self.assertEqual(code, 4)
        self.assertEqual(err["error"]["credits_estimate"], "up to 3 credits (1 per page), account rate")

    def test_flight_briefing_idempotency_keys(self):
        self.account.tool("create_flight_briefing", {"uuid": JOB, "status_url": "/x", "mcp_billing": BILLING})
        argv = ["briefing", "flight", "create", "--origin", "EPWA@2026-11-09T08:00Z/2026-11-09T10:00Z",
                "--destination", "EGLL@2026-11-09T10:30Z/2026-11-09T13:00Z", "--aircraft", "B738"]
        code, _, err = self.run_json(*argv)
        self.assertEqual(code, 4)
        self.assertEqual(err["error"]["credits_estimate"], "1 credit, account rate")
        for extra in ([], [], ["--idempotency-key", "retry-1"]):
            code, data, err = self.run_json(*argv, "--yes", "--no-wait", *extra)
            self.assertEqual((code, data["job"]["uuid"]), (0, JOB), err)
        keys = [args["idempotency_key"] for name, args in self.account.tool_calls if name == "create_flight_briefing"]
        # A new key per run (a failed request's key stays reserved); an explicit key is sent as given.
        self.assertEqual(len(keys), 3)
        self.assertNotEqual(keys[0], keys[1])
        self.assertTrue(keys[0].startswith("cli-"))
        self.assertEqual(keys[2], "retry-1")
        body = self.account.tool_calls[0][1]
        self.assertEqual(body["locations"][0]["starts_at"], "2026-11-09T08:00:00Z")

    def test_waited_briefing_reports_what_was_charged(self):
        self.account.tool("create_flight_briefing", {"uuid": JOB, "status_url": "/x", "mcp_billing": BILLING})
        self.account.tool(
            "get_flight_briefing",
            lambda args: {"uuid": args["briefing_id"], "status": "completed", "created_at": "2026-11-08T10:00:00Z", "updated_at": "2026-11-08T10:01:00Z"},
        )
        code, out, err = self.run_cli("briefing", "flight", "create", *FLIGHT, "--yes")
        self.assertEqual(code, 0, err)
        charge = {"auth": "account", "credits_estimate": 1, "credits_charged": 1, "pricing_mode": "promotion"}
        self.assertEqual(json.loads(err), {"event": "briefing_accepted", "uuid": JOB, **charge, "next": f"notamify briefing flight wait {JOB}"})
        data = json.loads(out)
        self.assertEqual(data["job"]["status"], "completed")
        self.assertEqual({k: data[k] for k in charge}, charge)

    def test_route_the_server_does_not_accept_is_refused_before_confirming(self):
        old_fields = ("locations", "aircraft_type", "idempotency_key", "notam_id")
        # The server refuses other fields, says nothing about them (so it may drop them), or takes no fields at all.
        for accepts, others in ((old_fields, False), (old_fields, None), ((), False)):
            self.account.tool("create_flight_briefing", {"uuid": JOB, "mcp_billing": BILLING}, accepts=accepts, others=others)
            self.account.tool("prioritize_notam_for_flight", {"notams": [], "mcp_billing": BILLING}, accepts=accepts, others=others)
            for command in (["briefing", "flight", "create"], ["prioritize", "N1"]):
                for confirm in ([], ["--yes"]):
                    with self.subTest(command=command[0], confirm=confirm, accepts=accepts, others=others):
                        code, _, err = self.run_json(*command, *FLIGHT, "--route", "SOXER DCT LAM", "--corridor", "20", *confirm)
                        self.assertEqual((code, err["error"]["code"]), (3, "api_key_required"))
                        self.assertEqual(err["error"]["rejected_fields"], ["filed_route", "corridor_nm"])
                        self.assertIn("--auth api-key", err["error"]["remediation"])
        self.assertEqual(self.account.tool_calls, [])

    def test_follow_up_command_keeps_the_sign_in_that_can_see_the_job(self):
        # Signed in both ways; the default sign-in, the account, cannot see a job created with the key.
        self.config.write_text('{"token": "test-api-key"}')

        def missing(args):
            raise ToolFailure("Briefing not found for your connected app.")

        self.account.tool("get_flight_briefing", missing)
        job = {"uuid": JOB, "status": "processing", "created_at": "2026-11-08T10:00:00Z", "updated_at": "2026-11-08T10:01:00Z"}
        self.api.route("POST", "/notams/briefing", (201, {"uuid": JOB, "status": "pending", "status_url": "/x"}))
        self.api.route("GET", f"/notams/briefing/{JOB}", lambda req: (202, job))
        argv = ["briefing", "flight", "create", *FLIGHT, "--auth", "api-key", "--yes"]
        expected = f"notamify briefing flight wait {JOB} --auth api-key"
        code, _, err = self.run_cli(*argv, "--wait-timeout", "0")
        accepted, failed = (json.loads(line) for line in err.splitlines())
        self.assertEqual((code, accepted["next"]), (7, expected))
        self.assertIn(f"`{expected}`", failed["error"]["remediation"])

        code, data, _ = self.run_json(*argv, "--no-wait")
        self.assertEqual((code, data["next"]), (0, expected))
        job["status"] = "completed"
        code, data, err = self.run_json(*data["next"].split()[1:])
        self.assertEqual((code, data["job"]["status"]), (0, "completed"), err)

    def test_route_is_sent_when_the_server_accepts_it(self):
        old_fields = ("locations", "idempotency_key")
        for schema in (
            {"accepts": (*old_fields, *ROUTE_FLAGS)},
            {"accepts": old_fields, "others": True},
            {"accepts": old_fields, "others": {}},  # the same as True
            {},  # lists no fields, so it says nothing about any of them
        ):
            with self.subTest(schema):
                self.account.tool_calls.clear()
                self.account.tool("create_flight_briefing", {"uuid": JOB, "mcp_billing": BILLING}, **schema)
                code, _, err = self.run_json("briefing", "flight", "create", *FLIGHT, "--route", "SOXER DCT LAM", "--yes", "--no-wait")
                self.assertEqual(code, 0, err)
                self.assertEqual([args["filed_route"] for _, args in self.account.tool_calls], ["SOXER DCT LAM"])

    def test_flights_without_a_route_need_no_schema_check(self):
        self.account.tool("create_flight_briefing", {"uuid": JOB, "mcp_billing": BILLING}, accepts=("locations", "idempotency_key"))
        before = self.account.tool_listings
        code, _, err = self.run_json("briefing", "flight", "create", *FLIGHT, "--yes", "--no-wait")
        self.assertEqual(code, 0, err)
        self.assertEqual(self.account.tool_listings, before)

    def test_polling_waits_out_the_rate_limit(self):
        calls = {"n": 0}

        def status(args):
            calls["n"] += 1
            if calls["n"] == 1:
                raise ToolFailure("Notamify usage limit reached. Retry in 1 seconds.")
            return {"uuid": args["briefing_id"], "status": "completed", "created_at": "2026-11-08T10:00:00Z", "updated_at": "2026-11-08T10:01:00Z"}

        self.account.tool("get_flight_briefing", status)
        code, data, err = self.run_json("briefing", "flight", "wait", JOB, "--wait-timeout", "30")
        self.assertEqual(code, 0, err)
        self.assertEqual(data["job"]["status"], "completed")

    def test_rate_limited_pagination_returns_the_pages_already_paid_for(self):
        def search(args):
            if args["page"] == 2:
                raise ToolFailure("Notamify usage limit reached. Retry in 120 seconds.")
            return {"notams": [summarized(sample_notam())] * 30, "total_count": 90, "page": args["page"], "per_page": 30, "mcp_billing": BILLING}

        self.account.tool("search_active_notams", search)
        code, data, err = self.run_json("notams", "active", "EPWA", "--all", "--yes")
        self.assertEqual(code, 0, err)
        self.assertEqual((len(data["notams"]), data["complete"], data["next_page"]), (30, False, 2))
        self.assertEqual(data["stopped"], {"reason": "rate_limited", "retry_after": 120})

    def test_auth_env_accepts_both_spellings(self):
        self.api.route("GET", "/notams", paged_notams(1))
        with mock.patch.dict(os.environ, {"NOTAMIFY_AUTH": "api_key", "NOTAMIFY_TOKEN": ""}):
            self.config.write_text('{"token": "test-api-key"}')
            code, data, err = self.run_json("notams", "active", "EPWA")
            self.assertEqual((code, data["auth"]), (0, "api_key"), err)
            code, data, _ = self.run_json("auth", "status")
            self.assertEqual(data["notams_and_briefings"], "api_key")

    def test_other_server_url_does_not_get_the_session(self):
        other = FakeAccountServer().start()
        try:
            with mock.patch.dict(os.environ, {"NOTAMIFY_MCP_URL": other.mcp_url}):
                code, _, err = self.run_json("notams", "get", "11111111-1111-1111-1111-111111111111")
            self.assertEqual((code, err["error"]["code"]), (3, "not_signed_in"))
            self.assertEqual([r for r in other.api.requests if r.path in ("/mcp", "/oauth/token")], [])
        finally:
            other.stop()

    def test_wait_polls_get_flight_briefing(self):
        states = iter(["processing", "failed"])
        self.account.tool(
            "get_flight_briefing",
            lambda args: {"uuid": args["briefing_id"], "status": next(states), "created_at": "2026-11-08T10:00:00Z", "updated_at": "2026-11-08T10:01:00Z"},
        )
        code, _, err = self.run_json("briefing", "flight", "wait", JOB, "--interval", "0.5")
        self.assertEqual(code, 1)
        self.assertEqual(err["error"]["code"], "briefing_failed")

    def test_job_from_the_other_sign_in_method(self):
        def missing(args):
            raise ToolFailure("Briefing not found for your connected app.")

        self.account.tool("get_flight_briefing", missing)
        code, _, err = self.run_json("briefing", "flight", "status", JOB)
        self.assertEqual(code, 6)
        self.assertIn("sign-in method", err["error"]["remediation"])

    def test_tool_errors_map_to_exit_codes(self):
        cases = [
            ("Insufficient API credits. Review your account at https://notamify.com/account#connections", 5, "insufficient_credits"),
            ("Notamify usage limit reached. Retry in 30 seconds.", 7, "rate_limited"),
            ("Notamify rejected this query. Check its parameters before trying again.", 2, "invalid_request"),
        ]
        for text, exit_code, code_name in cases:
            with self.subTest(code=code_name):
                def fail(args, text=text):
                    raise ToolFailure(text)

                self.account.tool("get_notam", fail)
                code, _, err = self.run_json("notams", "get", "11111111-1111-1111-1111-111111111111")
                self.assertEqual(code, exit_code)
                self.assertEqual(err["error"]["code"], code_name)

    def test_get_notam_strips_server_extras(self):
        notam_id = "11111111-1111-1111-1111-111111111111"
        self.account.tool("get_notam", {**sample_notam(notam_id), "retrieved_at": "x", "source": "Notamify", "mcp_billing": BILLING})
        code, data, _ = self.run_json("notams", "get", notam_id)
        self.assertEqual(code, 0)
        self.assertNotIn("mcp_billing", data["notam"])
        self.assertEqual(data["credits_charged"], 1)

    def test_raw_and_watcher_need_an_api_key(self):
        for argv in (["notams", "raw", "EPWA"], ["watcher", "listeners", "list"]):
            with self.subTest(argv=argv):
                code, _, err = self.run_json(*argv)
                self.assertEqual(code, 3)
                self.assertEqual(err["error"]["code"], "api_key_required")

    def test_auth_flag_and_env_token_choose_the_api_key(self):
        self.api.route("GET", "/notams", paged_notams(1))
        with mock.patch.dict(os.environ, {"NOTAMIFY_TOKEN": "nmf_sk_test"}):
            code, data, _ = self.run_json("notams", "active", "EPWA")
            self.assertEqual((code, data["auth"]), (0, "api_key"))
            self.account.tool("search_active_notams", {"notams": [], "total_count": 0, "page": 1, "per_page": 30, "mcp_billing": BILLING})
            code, data, _ = self.run_json("notams", "active", "EPWA", "--auth", "account")
            self.assertEqual((code, data["auth"]), (0, "account"))

    def test_dry_run_shows_the_tool_call(self):
        code, data, _ = self.run_json("briefing", "airport", "EPWA", "--dry-run")
        self.assertEqual(code, 0)
        self.assertEqual(data["request"]["tool"], "generate_airport_briefing")
        self.assertEqual(data["request"]["arguments"], {"location": "EPWA"})
        self.assertEqual(self.account.tool_calls, [])


class _FakeQuery:
    def __init__(self, args: dict) -> None:
        self.query = {k: [str(v)] for k, v in args.items() if k in ("page", "per_page")}


if __name__ == "__main__":
    unittest.main()
