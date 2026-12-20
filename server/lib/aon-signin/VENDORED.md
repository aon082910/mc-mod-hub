# aon-signin (vendored)

Copy of the Node module from the private repo `aon082910/aon-signin`, AoN Sign-In Spec 2.0.1
(tag `v2.0.1`, commit `9910205`). Files: `node/*.js`, `node/package.json` and
`conformance/cases.json` (as `testdata/cases.json`).

The only change from the tag is the two-line header comment at the top of each `.js` file.
Do not edit the code here. Fix it in aon-signin, then copy the module and `cases.json` in again
together (the tests fail on a `cases.json` from another version).

`package.json` stays: its `"type": "module"` makes these files ESM inside the CommonJS server.
The server loads it with `require()` (Node 22.12 or newer). The dependencies (`@node-rs/argon2`,
`bcryptjs`) are in the root `package.json`.

`npm test` runs `signin.test.js` here, which includes the shared conformance cases.
