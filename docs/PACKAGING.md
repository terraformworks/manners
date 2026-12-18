# Packaging

18 Dec 2026 · Codex implementation proposal for the Manners monorepo.

## Repository and product boundaries

One repository contains the family's source. Each product owns its dependencies,
configuration, tests, documented interfaces and release artifacts. Products may
use different languages. A Python service, a native application and a Node CLI
do not need to become one npm package.

The root `package.json` has `private: true`. It exists to locate the Node
workspaces, not to distribute all Manners as one application. Do not publish it.
Do not add placeholder npm packages for products that have no JavaScript code.

## Current package

`licit/package.json` defines the existing `licit` CLI package. Its version and
command are unchanged; repository metadata points to this repository and its
product directory. The Python gateway remains separate from the CLI artifact.

From the repository root:

```sh
npm pack --workspace licit
```

This produces a CLI archive without packaging sibling products. For a local
development installation from this checkout:

```sh
npm install --global ./licit
```

No npm scope, package ownership, licence or registry release is established by
this change. Do not treat a name in package metadata as proof that we own its
registry name. Existing standalone GitHub installation commands remain in the
imported documentation until the distribution is cut over.

## Future products

Choose packages per installable component. Some products may need several;
others may need no npm package. Do not force one package per folder.

Version and release a product independently. If an interface change affects
siblings, state supported version ranges and test both sides before releasing.
Old installed consumers must keep working or receive an explicit upgrade path.

A future `manners` command could discover and install selected products. That
would be an installer, not a requirement to adopt or run the whole family.
