# Unified Music — Provider Licenses & Rights Policy

Unified Music treats music rights and licensing as first-class structured metadata (`TrackRightsMetadata` in `src/services/music/core/RightsMetadata.ts`). We **never fabricate licenses** or assume that free-to-listen content is free to download or redistribute.

---

## 1. Normalized License Categories

| Category | Meaning | Redistribution |
| :--- | :--- | :--- |
| `public-domain` | Dedicated to the Public Domain (CC0 1.0 / Public Domain Mark). | Allowed |
| `creative-commons` | Explicitly licensed under Creative Commons (BY, BY-SA, BY-NC, BY-ND, etc.). | Allowed per CC clauses (attribution required; NC prohibits commercial reuse) |
| `provider-restricted` | Free to stream through the provider's official API or official player, but governed by provider Terms of Service. | **Prohibited** |
| `unknown` | License metadata was missing, incomplete, or could not be parsed reliably. | **Unknown — verify at source before reuse** |

Every `TrackRightsMetadata` record also explicitly tracks:
- `verificationStatus`: `'verified'` (structured API license field), `'unverified'` (uploader-declared string), or `'unknown'`
- `licenseId` (e.g. `CC-BY-4.0`, `CC0-1.0`, `PDM-1.0`)
- `licenseUrl` (validated `http(s)` license link)
- `attributionRequired` & `attributionText`
- `commercialUse`, `derivativesAllowed`, `shareAlikeRequired`
- `playbackPermission`: `'direct-stream-allowed' | 'official-embed-only' | 'external-link-only' | 'requires-auth' | 'unavailable'`
- `redistributionPermission`: `'allowed' | 'allowed-with-attribution' | 'non-commercial-only' | 'prohibited' | 'unknown'`

---

## 2. Per-Provider Licensing & Attribution Rules

### Internet Archive (`archive`)
- Queries are scoped strictly to open Creative Commons, Public Domain, `netlabels`, and Live Music Archive (`etree`) audio collections.
- Because uploader metadata on Internet Archive is self-declared, parsed CC/PD records carry `verificationStatus: 'unverified'` with a notice to verify at `archive.org` before redistribution. Items without a recognizable CC/PD URL are marked `unknown`.

### Audius (`audius`)
- Independent artists publish free-to-listen tracks via the official Audius REST API (`app_name=UnifiedMusic`).
- Stream-gated tracks (`is_stream_gated: true` or non-empty `stream_conditions`) are marked `availability: 'requires-auth'` and `playbackPermission: 'requires-auth'` — Unified Music never attempts to bypass artist gating.
- Unless an explicit Creative Commons license string is declared, Audius tracks are classified as `provider-restricted` (streaming allowed via official API; redistribution prohibited).

### Openverse Audio (`openverse`)
- Every Openverse result includes structured Creative Commons or CC0 fields (`license`, `license_version`, `license_url`, `attribution`).
- Unified Music preserves and displays Openverse attribution strings and license links directly.

### Wikimedia Commons (`wikimedia`)
- Parses `extmetadata` (`LicenseShortName`, `LicenseUrl`, `Artist`, `UsageTerms`) and strips HTML safely into plain text.
- Unrecognized or custom Wikimedia templates fall back honestly to `category: 'unknown'` rather than guessing Public Domain.

### Jamendo (`jamendo`)
- Parses per-track `license_ccurl` into normalized Creative Commons rights. Non-commercial streaming is authorized via registered `JAMENDO_CLIENT_ID`; commercial usage requires separate Jamendo Licensing.

### YouTube (`youtube`) & SoundCloud (`soundcloud`)
- Strictly classified as `provider-restricted` with `playbackPermission: 'official-embed-only'`.
- Audio extraction, unauthorized downloading, or stream scraping are strictly prohibited.
