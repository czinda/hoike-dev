---
title: Capacity
description: Measured on this project's CI-class container — 4 vCPU Intel Xeon @
  2.30 GHz, 16 GB RAM, release build, software P-256 key, dual CertID (both
  SHA-256…
slug: 0.3/operate/runbook/capacity
---

Measured on this project's CI-class container — 4 vCPU Intel Xeon @ 2.30 GHz,
16 GB RAM, release build, software P-256 key, dual CertID (both SHA-256 and
SHA-1), single-response entries. **These are sizing anchors, not a
qualification benchmark**: no sustained, multi-host or HSM-backed performance
testing has been done.

| Quantity | Measurement |
|---|---|
| Bundle size | 50 000 certificates → **24.75 MB**, i.e. **≈495 bytes per certificate** under `certid_compat = "dual"` (two index entries each; ≈248 bytes per entry). Halve it with `certid_compat = "sha256"` once no client sends SHA-1 CertIDs. |
| Signing time | 50 000 certificates in **3.0 s** wall clock with a software key. An HSM adds one signature's latency per response and will dominate; measure yours. |
| Startup / load | 24.75 MB, 100 000 entries: **≈120 ms** from `loading bundle` to listening, seal verification included. |
| Reload cost | Each edge poll re-reads and re-verifies the whole bundle: **≈100 ms** at this size, every 15 s by default. Raise `HOIKE_RELOAD_INTERVAL_SECS` for large bundles. |
| Memory | **≈62 MB RSS** at rest serving the 100 000-entry bundle (≈2.5× bundle size, since the current serving path loads bundles into memory rather than mmap'ing them). Under load it grew to ≈193 MB after 71 000 requests at 8 concurrent connections — allocator arenas and the transient second copy during reload, not characterised further. **Size for ~3× bundle size plus headroom.** |
| Throughput | **≈7 100 requests/s** sustained over 10 s, 8 keep-alive connections, 4 vCPU, p50 **0.99 ms**, p99 **3.24 ms**, against the 100 000-entry bundle. |
| Disk | Roughly 2× bundle size per host: one copy in `bundle_dir`, one committed snapshot in `state/generations/`. |

Scaling notes:

* The edge is CPU-light and stateless apart from its own anti-rollback store.
  Scale horizontally behind a load balancer; nothing needs to be shared.
* `MmapBundle` (zero-copy reads) exists in the `ahu` crate but is **not** the
  deployed serving path. Memory scales with bundle size today.
* `archive_cutoff_secs` bounds bundle growth by dropping entries for
  certificates that expired long ago, but it needs per-certificate `notAfter`,
  which only the 389 DS source supplies. It is a no-op for CRL sources.

***
