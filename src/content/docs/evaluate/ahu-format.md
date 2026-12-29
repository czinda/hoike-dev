---
title: "ahu Bundle Format"
description: "An ahu bundle is a self-describing container that packages pre-signed OCSP responses for efficient, zero-copy serving. The name follows Hawaiian…"
---

An **ahu** bundle is a self-describing container that packages pre-signed
OCSP responses for efficient, zero-copy serving. The name follows Hawaiian
convention -- *ahu* means "a heap, a pile, a collection."

The normative specification is
[ahu-format-spec.md](https://github.com/czinda/hoike/blob/main/ahu-format-spec.md)
in the hoike repository. This page summarizes it; where the two disagree,
the spec wins. The 0.1 wire profile is frozen as implemented, with
independently generated golden vectors under `testdata/wire-profile-0.1/`
in the repository: a minimal full bundle, a dual-algorithm bundle, three
bundles sealed with RSA and ML-DSA keys, and, since 0.4.0, three delta
vectors (`delta-base.ahu`, `delta-target.ahu`, `delta.ahu`).

The delta vectors are a generation at epoch 1, the generation after it at
epoch 2, and the delta that names its target between them. Of the base's
three records one is kept, one replaced and one removed, and the target adds
one. Applying the delta to the base gives the target, byte for byte. They
are assembled independently of the reference writer and hold the
implementation both ways: its reader must rebuild the target from the base
and the delta, and its writer, given the base and the target, must produce
the delta's manifest (bundle id apart), index and data. Vectors still to be
supplied: multi-CA with divergent epochs, a delta chain without a named
target, a rollback attempt, a fork attempt and a truncated data section.

## Container layout

Every ahu bundle follows a fixed layout with five regions:

```
+================================+
|  Header (64 bytes, fixed)      |  Magic AHU1, format version, region offsets
+--------------------------------+
|  Manifest (deterministic CBOR) |  Structured metadata about the bundle
+--------------------------------+
|  Seal (detached CMS)           |  SignedData over the manifest octets
+--------------------------------+
|  Index (sorted 48-byte recs)   |  entry_key -> (offset, length) into data region
+--------------------------------+
|  Data (DER responses)          |  Raw OCSP response bytes, directly servable
+================================+
```

```mermaid
block-beta
    columns 1
    header["Header: 64 B fixed -- magic AHU1, format 0.1, region offsets"]
    manifest["Manifest: deterministic CBOR metadata"]
    seal["Seal: detached CMS SignedData over the manifest"]
    index["Index: sorted (entry_key, discriminator) records"]
    data["Data: raw DER OCSP response bytes"]
```

Sections are contiguous and in this order. The header carries the offset
and length of each subsequent section, so a reader performs one small read
before it knows the whole layout.

### File header

The first 64 bytes are fixed. All multi-byte integers are big-endian:

| Offset | Length | Contents |
|--------|--------|----------|
| 0 | 4 | Magic `AHU1` (0x41 0x48 0x55 0x31) |
| 4 | 2 | `format_major` = 0 |
| 6 | 2 | `format_minor` = 1 |
| 8 | 8 | `manifest_offset` |
| 16 | 4 | `manifest_length` |
| 20 | 8 | `seal_offset` |
| 28 | 4 | `seal_length` |
| 32 | 8 | `index_offset` |
| 40 | 8 | `index_length` |
| 48 | 8 | `data_offset` |
| 56 | 8 | `data_length` |

A reader rejects a file whose magic does not match and a `format_major` it
does not implement; an unknown `format_minor` is tolerated (minor versions
are additive only). Header fields are not directly covered by the seal --
they are validated indirectly, because the manifest carries digests of the
index and data sections, so a tampered offset either fails a digest check
or points outside the file.

### Version layers

Three independent version identifiers are in play, and none may be
inferred from another:

| Layer | Where | Value in this profile | Advances when |
|-------|-------|-----------------------|---------------|
| File format | header `format_major`.`format_minor` | 0.1 | Container layout changes |
| Manifest schema | manifest `format_version` | 1 | CBOR manifest schema changes |
| Implementation | software package version | 0.2 | Software releases |

A bundle emitted by implementation 0.2 carries header 0.1 and manifest
`format_version` 1. An incompatible change requires a new explicit version,
never a silent reinterpretation of existing bytes.

### Manifest (CBOR)

The manifest is deterministic CBOR per RFC 8949 §4.2 (definite lengths,
canonical map ordering, shortest-form integers), so the manifest bytes can
be re-derived and digested reproducibly. Top-level fields:

| Field | CBOR type | Description |
|-------|-----------|-------------|
| `format_version` | unsigned int | Manifest schema version (1 in this profile) |
| `bundle_id` | byte string (16) | Bundle identity. Since hoike 0.3.0: a fresh UUIDv7 per signed generation, and a UUIDv8 derived from the chain-head digest for `ahu apply` output. Earlier releases wrote all zeros. |
| `producer_id` | text string | Stable producer identifier. hoike writes `hoike-cli` from `hoike sign` and `hoike-combined` from the signer loop; anti-rollback marks are kept per producer and issuer key, so it must not change casually. |
| `created_at` | unsigned int | Creation time (epoch seconds, UTC) |
| `bundle_type` | unsigned int | 0 = full, 1 = delta |
| `ca_scopes` | array | One entry per issuing CA covered (see below) |
| `window` | map | `produced_at`, `this_update_min`, `next_update_min`, `next_update_max` (epoch seconds) |
| `integrity` | map | `index_digest` and `data_digest` -- SHA-256 over the index and data sections |
| `continuity` | map | `prev_manifest_digest`, `base_manifest_digest` (deltas), `chain_length` |
| `shard` | map (optional) | Shard index, count, and sharding function |
| `compression` | map (optional) | Algorithm (0 = none, 1 = zstd) and optional dictionary digest |
| producer extensions | map (optional) | Text keys to values, advisory only (see [Manifest extensions](#manifest-extensions)) |

Each `ca_scopes` entry carries the CertID hash algorithm,
`issuerNameHash`, `issuerKeyHash`, the per-CA `epoch` (monotonic for
producer and CA), the responder ID, an optional responder certificate
chain, the response signature algorithm, and the `completeness` value
(0 = partial, 1 = authoritative-complete). `completeness` is the field
that determines behavior on a lookup miss: an authoritative-complete scope
asserts that every unexpired, non-revoked certificate issued by the CA is
represented, while a partial scope describes coverage only.

`window.next_update_min` lets a serving node decide at load time whether a
bundle is already worthless, without walking every entry.

#### Manifest extensions

The manifest's producer extensions are a map from text keys to values.
Every extension is advisory. hoike 0.4.0 writes three:

| Extension | Value | Written |
|---|---|---|
| `ahu.source.newest-revocation` | unsigned int, Unix seconds | The latest revocation time among the bundle's entries, as the source reported it. Omitted for a bundle with no revoked entry. |
| `ahu.delta.target-manifest` | byte string | In a delta that names its target: the target's manifest, exactly as it appears in the target bundle. |
| `ahu.delta.target-seal` | byte string | In a delta that names its target: the target's seal, exactly as it appears in the target bundle. |

A reader may use `ahu.source.newest-revocation` to measure how long a
revocation took to arrive, and must not accept, refuse or order a bundle by
it. hoike nodes export it as
[`hoike_revocation_propagation_seconds`](/operate/monitoring/#how-long-a-revocation-takes-to-arrive).
A bundle signed by 0.3.2 or earlier carries no such time.

**Extensions are written in canonical order.** The extension keys are map
keys like any other, so deterministic CBOR orders them: of the two delta
keys, `ahu.delta.target-seal`, the shorter, is encoded first. Before 0.4.0 a
manifest with two or more extensions was encoded in the order the producer
added them. Only deltas that name their target carry two, and no release
before 0.4.0 wrote one, so no released bundle is affected.

### Seal (CMS)

The seal is a **detached CMS `SignedData`** (RFC 5652) over the manifest
octets exactly as they appear in the file. The frozen 0.1 profile:

- `encapContentInfo.eContentType` is `id-data`; the content is detached
  and the reader supplies the manifest octets out of band
- Exactly one `SignerInfo`. In 0.3.1 and earlier its digest algorithm is
  SHA-256. Since 0.3.2 the digest is bound to the signature
  algorithm: SHA-256 for ECDSA P-256, the named SHA-2 digest for RSA, SHA-512
  for ML-DSA (see
  [CMS Seals](/evaluate/cms-seals/#supported-seal-algorithms))
- Exactly one `content-type` signed attribute (`id-data`) and exactly one
  `message-digest` signed attribute (that digest over the manifest octets);
  the signature is computed over the DER encoding of the signed
  attributes per RFC 5652 §5.4
- The seal certificate is carried in `certificates`

No ahu-specific content OID is allocated: an earlier draft of this format
used an `id-ct-ahuManifest` OID, which was never allocated, and the 0.1
profile drops it -- the manifest is authenticated as ordinary CMS data.
The manifest's `integrity` digests cover the index and data sections, so
the seal binds the whole bundle transitively. The set of seal algorithms
grows without a format version change: a reader that does not know a seal's
algorithm refuses the bundle. The seal key must be
distinct from any OCSP response signing key. See
[Seal Trust Policy](/deploy/seal-trust/) for the full admission
rules.

For verification, `ahu verify` (see [ahu CLI](/reference/ahu-cli/))
requires an explicit mode: `--config` authenticates the seal against the
configured seal trust, or `--structure-only` checks structure and digests
without authenticity. A chain carried inside the bundle is never
sufficient on its own.

### Index

The index is a packed array of fixed-width 48-byte records, one per OCSP
response entry. All integers are big-endian:

| Field | Size | Description |
|-------|------|-------------|
| `entry_key` | 32 bytes | SHA-256 of the DER-encoded CertID |
| `data_offset` | 8 bytes | Byte offset into the data region |
| `data_length` | 4 bytes | Length of the response in the data region |
| `flags` | 2 bytes | Bit flags: `MULTI=0x01`, `ALIAS=0x02`, `TOMBSTONE=0x04`; bits 3-15 reserved |
| `discriminator` | 2 bytes | Algorithm variant, at bytes 46-47 (see below) |

**Total record size: 48 bytes.**

Records are sorted ascending by the pair `(entry_key, discriminator)` --
byte comparison on the key, numeric on the discriminator -- enabling
**O(log n) binary search** with no deserialization and no allocation on
the hot path. For a bundle with 10 million entries, a lookup requires at
most 24 comparisons (ceil(log2(10^7))). A duplicate
`(entry_key, discriminator)` pair must not appear: a reader that
encounters one rejects the bundle, as it must for any non-ascending pair
order.

The entry key is taken over the `CertID` bytes exactly as the producer
signed them, so it depends on how the digest `AlgorithmIdentifier` is
encoded: with a NULL parameter (what hoike producers write) or with the
parameter absent. Both encodings name the same certificate, and clients send
either. When the key of a request's own bytes is not found, hoike readers
since 0.4.0 look up the key of the other encoding before reporting a miss,
for SHA-1 and the SHA-2 family only, and never for a parameter that is
neither absent nor NULL. Readers up to 0.3.2 match the exact bytes only.
This is a lookup behaviour, not a format change: a producer writes one key
per `CertID`, and the stored response is served unmodified.

#### Algorithm discriminators

The `discriminator` field distinguishes signature-algorithm variants of
the same certificate. Single-algorithm bundles use 0 for every record:

| Value | Meaning |
|-------|---------|
| 0 | Classical variant (e.g., ECDSA) |
| 2 | ML-DSA-44 variant |
| 3 | ML-DSA-65 variant |
| 4 | ML-DSA-87 variant |
| 1 | Unassigned in this profile |

Equal `entry_key` with ascending discriminators is the dual-algorithm
encoding: the same certificate addressed by two signature algorithms, one
payload each. `binary_search_preferred` resolves the best match for the
client's algorithm preference list (RFC 6960 §4.4.7.1).

Dual-CertID responses and dual-algorithm records are independent
dimensions. A dual-CertID pair shares one payload under two entry keys
(both records set `ALIAS`) and carries the same discriminator on both; a
dual-algorithm pair shares one entry key with different discriminators and
different payloads.

### Data region

The data region contains raw DER-encoded OCSP responses packed
contiguously. Each response is a complete `OCSPResponse` (RFC 6960) that
can be written directly to the HTTP response body with no transformation.

This is the key to hoike's serving performance: a serving node loads the
bundle, binary-searches the index for the entry key, and writes the data
region slice directly to the socket. No deserialization, no re-encoding,
no allocation.

If `compression.algorithm` is `zstd`, each payload is independently
compressed so a single entry can be decompressed without touching its
neighbors, and `data_length` is the stored length. The serving profile
below restricts what a responder will actually admit.

## Delta bundles

A delta bundle contains only the entries that were added, replaced, or
removed since its base. `bundle_type` is 1 and the manifest's continuity
section carries `base_manifest_digest`, naming the manifest of the full
bundle the delta applies against.

> **Status.** Since 0.4.0 hoike writes one kind of delta: a delta that
> [names its target](#deltas-that-name-their-target), each from the
> generation immediately before it. A signer writes one beside the full
> bundle on an urgent pass with `urgent_revocation = "delta"`,
> `hoike sign --config --delta-out` writes one for a pass, and
> `ahu delta BASE TARGET -o OUT` builds one from any two generations without
> a key. hoike writes no delta chains. 0.3.2 and earlier read, diff and
> apply deltas (`ahu diff`, `ahu apply`, the admin apply route) and generate
> none; a node on 0.3.2 applies no delta and needs the full bundle.

### Delta structure

```mermaid
graph LR
    Full["Full bundle (epoch N)"] -->|base| Delta["Delta (epoch N+1)"]
    Delta -->|apply| Full2["Full bundle (epoch N+1)"]
```

A delta bundle uses the same container format but with two differences:

1. The manifest includes `base_manifest_digest` pointing to the base
   bundle's manifest
2. The index contains only changed entries (additions, updates, removals)

Removal entries set the `TOMBSTONE` flag with a `data_length` of `0` to
indicate that the entry should be deleted when applying the delta.
`chain_length` counts generations since the last full bundle.

### Deltas that name their target

A producer that holds both the base and the full bundle a delta leads to,
the *target*, may put the target's identity in the delta, in the two
`ahu.delta.*` [manifest extensions](#manifest-extensions). Such a delta has
`chain_length = 1`, and `base_manifest_digest` and `prev_manifest_digest`
both name the base. Its `ca_scopes`, epoch and window are the target's.

A reader holding the base **materializes** the target:

1. Refuse unless the SHA-256 of the base's manifest equals
   `base_manifest_digest`.
2. Apply the delta's records to the base's (add, replace, remove), keeping
   each record's flags.
3. Build a full bundle from the result under the carried manifest, by the
   container's layout rules: records in index order, payloads in that order,
   a payload shared by `ALIAS` records written once.
4. Refuse unless the manifest so built is byte-identical to the carried one.
   This compares the index and data digests, the entry count and every other
   field at once.
5. Attach the carried seal. The output is the target bundle, byte for byte.

The output is then admitted exactly as if it had arrived whole. The
extensions are not trusted: a delta that names a manifest its records do not
produce fails step 4, and one that names a manifest the reader's trust
policy does not accept fails admission. The delta's own seal is not what the
reader relies on, and a reader may ignore it. A producer that holds no seal
key, one building the delta from two bundles it was handed, may leave it
empty (`seal_length = 0`); such a delta is of use only to a reader that
materializes the target.

Because the target is one bundle with one manifest digest whichever way it
reached a node, a fleet fed partly by deltas and partly by full bundles
holds identical generations, and predecessor continuity works unchanged. A
reader that does not hold the base does nothing with the delta and obtains a
full bundle.

A delta between two whole generations signed at different times is larger
than the bundle, because they share no response. The saving needs
`incremental_signing` or an urgent delta pass. How deltas reach a node is in
[Gossip](/deploy/gossip/) and [Air-Gap](/deploy/air-gap/).

### Serving profile

The format can represent deltas, compression, sharding, and tombstones --
what a given responder will *serve* is a narrower profile, and the two
must not be conflated. The reference responder (`hoike`) serves only
**full, uncompressed bundles**: `bundle_type = 0`, no compression, no
`TOMBSTONE` records, no base reference, `chain_length = 0`. Admission
rejects every other profile before any durable state changes, and a valid
CMS seal does not widen the profile.

Delta bundles are never served. Since 0.4.0 a delta that
[names its target](#deltas-that-name-their-target) is turned back into the
full bundle it stands for, and that bundle is admitted under these rules;
in 0.3.2 and earlier an authenticated delta is inspectable but not
installable. Any other delta is consumed offline: materialize it into a
full, uncompressed bundle with `ahu apply` and install that. Materialization
is not a history reset -- the output carries `prev_manifest_digest` naming
its last input, so a resealed full output must still satisfy predecessor
continuity against the actual destination.

### Loading rules

When a serving node receives a new generation:

1. If the bundle is a full bundle, replace the current working set
2. If the bundle is a delta, verify that `base_manifest_digest` matches a
   bundle already loaded, then merge:
   - Add new entries
   - Replace updated entries
   - Remove entries marked with `TOMBSTONE`
3. Reject any bundle with an epoch not greater than the recorded
   high-water mark (anti-rollback)

## Anti-rollback epoch chain

A generation's manifest can contain a `prev_manifest_digest` -- the
SHA-256 of the previous generation's manifest bytes. A hoike signer writes
it on full generations when `signer.chain_generations = true` (0.4.0, off by
default); a delta and `ahu apply` output always carry it. This creates a
hash chain:

```mermaid
graph LR
    E1["Epoch 1<br/>prev: null"] --> E2["Epoch 2<br/>prev: SHA-256(M1)"]
    E2 --> E3["Epoch 3<br/>prev: SHA-256(M2)"]
    E3 --> E4["Epoch 4<br/>prev: SHA-256(M3)"]
```

A serving node that has verified epoch N can verify that epoch N+1 is a
legitimate successor by checking:

1. `epoch(N+1) > epoch(N)` -- monotonic advance. An epoch *equal* to the
   high-water mark has one legitimate meaning -- reloading the identical
   generation after a restart -- and is accepted only if the manifest
   digest matches the digest recorded for that generation. An equal epoch
   with a different manifest digest is a fork or rollback attempt and is
   rejected.
2. `prev_manifest_digest(N+1) == SHA-256(manifest(N))` -- chain
   continuity, when the field is present. A mismatch is a fork: the node
   refuses the bundle and raises an alarm rather than choosing a branch.
3. The seal on epoch N+1 is valid

**A chained full bundle may skip generations, but not fork.** A full bundle
whose epoch is more than one above the node's high-water mark names a
predecessor the node never held, so the link cannot be checked and the
bundle is admitted on its epoch and seal. A full bundle at exactly
high-water + 1, and every delta, is held to the link. hoike readers through
0.3.2 refuse the skipped case too, so a producer that chains its full
generations requires 0.4.0 readers: see
[Anti-Rollback Protection](/operate/anti-rollback/#chained-generations).

This prevents an attacker from substituting an older bundle (rollback) or
a bundle from a different signer lineage (fork). High-water marks must be
persisted across restarts -- a node that forgets them has no rollback
protection at all, which is why state initialization is explicit
(`hoike init-state`) and never silently reset.

## Memory mapping and zero-copy access

The ahu format is designed for `mmap(2)`:

```
                   Process virtual memory
                   +======================+
                   |      ahu file         |
    mmap'd region  |  +-----------------+  |
                   |  | magic + header  |  |  (parsed once at load)
                   |  +-----------------+  |
                   |  | manifest (CBOR) |  |  (parsed once at load)
                   |  +-----------------+  |
                   |  | seal            |  |  (verified once at load)
                   |  +-----------------+  |
                   |  | index           |  |  <-- binary search target
                   |  +-----------------+  |
                   |  | data            |  |  <-- response bytes served directly
                   |  +-----------------+  |
                   +======================+
```

Fixed-width sorted records mean a reader can binary-search a mapped region
with no deserialization and no allocation, and the `ahu` crate exposes
this through `MmapBundle`. The reference serving path currently loads
bundles into memory and binary-searches the loaded index; the layout keeps
the mmap option available to serving nodes without a format change.

## File sizes

Bundle size scales linearly with entry count and response size (48 bytes
of index per entry):

| Entries | Avg response size | Index size | Data size | Total |
|---------|-------------------|------------|-----------|-------|
| 1,000 | 500 B | 47 KB | 488 KB | ~550 KB |
| 100,000 | 500 B | 4.6 MB | 47.7 MB | ~53 MB |
| 1,000,000 | 500 B | 46 MB | 477 MB | ~530 MB |
| 10,000,000 | 500 B | 458 MB | 4.7 GB | ~5.2 GB |

For post-quantum signatures (ML-DSA-87), response sizes are roughly 10x
larger. See the [Post-Quantum Readiness](/evaluate/post-quantum/) page for
detailed sizing.
