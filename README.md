# Manners

Independent tools that work well together, and with the tools you already use.

Arnav, 18 Dec 2026: Manners uses one source repository. Each product remains
useful on its own. A shared repository does not require a shared installation,
runtime or release version.

| Product | Purpose | Status in this repository, 18 Dec 2026 |
|---|---|---|
| [Licit](licit/README.md) | Agent access to tools and permissions | Public implementation imported; Node CLI and Python server |
| [Guarded](guarded/README.md) | Credentials and secrets | Placeholder; extraction from Licit has not happened |
| [Deft](deft/README.md) | Computer use | Placeholder |
| [Discreet](discreet/README.md) | Memory | Placeholder |
| [Tidy](tidy/README.md) | Development machines | Placeholder |
| [Diligent](diligent/README.md) | Software development factory | Placeholder |
| [Candid](candid/README.md) | Production studio | Placeholder |
| [Punctual](punctual/README.md) | Agent-hours and metrics | Placeholder |
| [Steady](steady/README.md) | Software delivery into customer infrastructure | Placeholder; private planning remains separate |
| [Prudent](prudent/README.md) | Backup and selective recovery | Placeholder |
| [Studious](studious/README.md) | Private model training and qualification | Placeholder |
| [Exacting](exacting/README.md) | Test and rehearsal environments | Placeholder |
| [Faithful](faithful/README.md) | Data imports and migration | Placeholder |

The status column describes this repository, not implementations elsewhere.

## Packages and releases

The root is a private npm workspace used for development. It is not an npm
product and cannot be published. Licit's CLI is currently the only npm package.
Other products will use the packaging their runtime needs.

Each product can have its own versions, release artifacts and installation.
An optional family installer can be considered later. No such installer exists.
See [packaging](docs/PACKAGING.md).

## Work on Licit

From this repository's root, pack the CLI independently:

```sh
npm pack --workspace licit
```

To try the Python server or run its tests, enter the product directory first.
The CLI supports Node 20 or newer; the full test suite's synthetic client needs
Node 26 or newer.

```sh
cd licit
uv run --no-project --with cryptography==51.0.1 python -m licit.dev up
uv run --no-project --with cryptography==51.0.1 python -m unittest discover -s . -p 'test_*.py' -t .
```

The imported Licit documentation still describes the existing standalone
distribution. The [migration note](docs/MIGRATION.md) explains the transition.

## Contributing

Keep product changes inside their folder. Integrate through documented public
interfaces, rather than importing another product's private implementation.
Each product must be installable and testable without requiring the whole family.
Exercise compatible released versions as well as current source when interfaces
change. One commit does not make deployed installations upgrade together.

See [decisions](docs/DECISIONS.md) and [source provenance](docs/MIGRATION.md).
No licence has been selected for the imported Licit code; its existing
`UNLICENSED` package metadata is retained. No npm package is published by this
consolidation.
