# Notamify Python SDK

## Tests

- Do not write new unit tests. A business scenario, meaning what a user of the `notamify` command or of the SDK gets, gets an end-to-end test in `e2e/`. A change to no business scenario needs no new test.
- The only exceptions are coverage of the API spec, and critical logic (sign-in tokens, webhook signatures) that no end-to-end test can reach. Never remove an existing test of either kind.
- `README.md`, "Testing", says how to run both kinds.
