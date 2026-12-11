# DSH Memory Host

Four-layer fusion adds workspace diaries and transcripts (L1), period digests (L2), a tiered Obsidian index (L3), and confirmed standing rules (L4). Enable it in Memory settings. Use memory_lookup to follow dated evidence and memory_register_topic to register a source as P1.


The `memory` service stores reusable project conventions and explicit preferences through DSH storage-domain. Enable it in **Settings → Memory**. The service ranks records for the current workspace and question before an agent step.

## Four layers

L0 points back to native session events. L1 holds scoped facts, revision information, event dates and recording dates. L2 groups records into domain-specific scenes at read time. L3 contributes short pointers to scenes that a user has confirmed.

## Extraction and recall

The default batch covers five completed human turns. An explicit request can trigger review sooner. A short conversation with at least two completed turns can be reviewed after three idle minutes. Manual extraction uses a loaded conversation. The selected conversation model reviews the evidence. The default threshold is four out of five, with up to three proposals accepted per batch.

Recall uses workspace and shared records, up to five L1 facts and two L2 scenes by default. L3 has a 500-character allowance inside the overall 6,000-character budget. Mem0 can add local vector matches when its embedding model and index are ready. Lexical recall remains available during index preparation.

## Dreaming

Preview evidence checks, corrections, promotions, archival, merges and links before applying a batch. The latest batch can be undone while its affected state is still current. An optional 03:00 schedule prepares a preview for the selected workspace in the configured timezone.

[Architecture](https://github.com/003jia/dsh-four-layer-memory/blob/main/docs/architecture.md) · [Downloads](https://github.com/003jia/dsh-four-layer-memory/releases)
