# Consolidation into Manners

18 Dec 2026 · Codex.

This change assembles the public product snapshots under their own directories.
It does not rewrite or import Git history. Each original snapshot is identified
below. Licit's package repository metadata is updated and two existing whitespace
issues are removed. Its runtime logic is unchanged. One inherited socket test now
checks the documented Linux versus macOS/BSD setting while retaining its port
isolation checks. CI uses Node 26 for the existing restricted synthetic client.

Steady contributes a new product placeholder only. Its private source and
planning notes remain in its existing repository. No files were copied from the
private company monorepo.

The individual GitHub repositories and Conductor workspaces remain intact during
review. After merging, development can move to workspaces of this repository.
Existing releases and installations continue using their current distribution.
Updating that distribution and retiring old workspaces are separate cutover
steps. There are no automated npm publications or deployments in this change.

## Source snapshots

The following table identifies the exact local clone revisions used for import.

| Product | Source revision |
|---|---|
| licit | [b832cdeda913](https://github.com/terraformworks/licit/tree/b832cdeda913a7f8fee29655dbddf413f1e17f04) |
| deft | [330d979cd336](https://github.com/terraformworks/deft/tree/330d979cd336ca29c34a1c4420234a737679c0c5) |
| discreet | [92b8deb2dcbf](https://github.com/terraformworks/discreet/tree/92b8deb2dcbffff39b9fcf0e213885b81eb2b2ac) |
| tidy | [808bfeefc463](https://github.com/terraformworks/tidy/tree/808bfeefc463ee5b552866a26007692016ca02cb) |
| diligent | [aba4ec7a0a46](https://github.com/terraformworks/diligent/tree/aba4ec7a0a46164f38f3fe99133e314f0e47c9e3) |
| candid | [0559844545bd](https://github.com/terraformworks/candid/tree/0559844545bd01b47eaec11a9c8ec3f064aa67b6) |
| punctual | [a2a2de01da48](https://github.com/terraformworks/punctual/tree/a2a2de01da48647e7a6df69b9c6c8fb1e5a9222a) |
| guarded | [09a082d7243b](https://github.com/terraformworks/guarded/tree/09a082d7243bd6c872c6d0471089cf84407a59b1) |
| prudent | [916836da2a34](https://github.com/terraformworks/prudent/tree/916836da2a34e20232eb389916cfebfaa600ce8c) |
| studious | [55350449a536](https://github.com/terraformworks/studious/tree/55350449a5365fc2dae23247042beb2515a37b07) |
| exacting | [80ed1331353c](https://github.com/terraformworks/exacting/tree/80ed1331353c07beb63660df8b8add82ebfbf4cb) |
| faithful | [434e707dbb85](https://github.com/terraformworks/faithful/tree/434e707dbb85aa22cbe330306a2979dc916ceb0d) |
