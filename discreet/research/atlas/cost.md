# Time and resource limits

[Survey and evidence key](README.md) · [Research report](../REPORT.md)

Codex research, 12 Dec 2026. Each row links the tool to its published mechanism and the evidence to a specific finding. Dates refer to the cited source or release. “Undated” means the publisher supplied no date. Sources checked 12 Dec 2026. Vendor figures are self-reported.

## Agentic Context Engineering

Persists a playbook of scored lessons and supplies it as context for later tasks.

In a 19 January offline FiNER report, the playbook exceeded 100,000 tokens before 300 examples and model calls began failing with rate limits. The reporter did not establish the provider-side cause.

[Tool](https://github.com/ace-agent/ace/blob/82709de050e1db6e6ef2f07bcb0393560b94992a/README.md) · [Reported](https://github.com/ace-agent/ace/issues/11) · 2026-01-19

## CASS Session Search

Persists normalized coding transcripts and exposes lexical and semantic recall with source-linked evidence packs.

On Linux, the first reindex after upgrading from 0.11.0 to 0.12.0 repeatedly scanned process file descriptors for stale incomplete transcripts and delayed refresh. The 12 Dec source still performs that per-source scan.

[Tool](https://github.com/Dicklesworthstone/coding_agent_session_search/blob/530b39801e215cd47000443082ad14fe7eda77c6/README.md) · [Reported](https://github.com/Dicklesworthstone/coding_agent_session_search/issues/600) · 2026-12-09

## Goose Memory extension

Goose stores categorized project and global memories on disk and can place global entries in startup instructions.

Fresh Goose processes can render unchanged global memories in different orders. A September 25 report reproduced instruction-prefix cache misses on restart. The unordered rendering remains in 1.63.0.

[Tool](https://github.com/aaif-goose/goose/blob/b87aff279222ebf269f228651120043023c749bf/documentation/docs/mcp/memory-mcp.md#L5) · [Reported](https://github.com/aaif-goose/goose/issues/12507) · 2026-09-25

## openclaw-mem

Persists local observations and provenance and assembles bounded, cited context for later agent use.

With the native working set enabled, self-reported comparisons found more context truncation and no observed reply-quality gain. The project closed the April review with the feature off by default.

[Tool](https://github.com/phenomenoner/openclaw-mem/blob/f41c5d26fb7493ff3b2027864b0bb67e36f38df7/README.md#L19-L36) · [Reported](https://github.com/phenomenoner/openclaw-mem/issues/67) · 2026-04-26
