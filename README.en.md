[简体中文](README.md) | **English**

# AI-Driven Stylized Color Grading from Reference Images

## What this project does

After a shoot, photos usually still need to be graded one by one in Photoshop or Lightroom before they look right — a slow, repetitive job.

Yet a large share of those photos repeat the same scenes and the same grading ideas: cosplay sets from conventions, travel landscapes from different trips, and so on.

This project provides an AI-based approach: it extracts a reusable grading style from your previous body of work and applies it to new photos automatically, removing most of the repetitive grading work.

Technically, it extracts an auditable grading prior from a set of **already-graded reference photos**, then drives a **new photo** through several rounds of real Lightroom rendering feedback until it converges on that photo's own best Develop settings.

It fits the case where you have a body of work you like and want to carry that handling habit onto new photos; it also fits engineering settings where grading decisions must leave an evidence trail.

---

## Examples

Before and after on the same photo (looping GIFs):

<p align="center">
  <img src="docs/assets/before-after-01.gif" width="360" alt="City night scene before and after grading">
  &nbsp;&nbsp;
  <img src="docs/assets/before-after-02.gif" width="360" alt="Seaside night scene before and after grading">
</p>

<p align="center"><sub>Left: city night · Right: seaside night</sub></p>

---

## Why use a language / multimodal model for a pure vision task

There is no shortage of automated grading projects built on CV models and deep learning on GitHub and in journals. This project takes another path, based on the author's view:

The skill of photo grading is passed down through mentorship and learned by watching and discussing — its carrier is verbal and visual knowledge, not large-scale parameter statistics or mathematical fitting. Grading is itself a benchmark based on subjective aesthetics, with no consistent standard. The author therefore argues that this kind of verbally grounded skill acquisition is better served by a large model's language ability and memory of knowledge than by CV algorithms.

A second advantage of building on multimodal large models: the model interface can be swapped for any model API (ChatGPT, DeepSeek, and others). As model capability improves, the results of this pipeline may improve with it. Traditional CV architectures are hard to upgrade and can only be fine-tuned, whereas here the core capability module can be replaced outright.

---

## Quick start

There are two ways to use it: the **local workbench** (see results, click buttons) and the **CLI / MCP** path (batch runs, automation).

### A. Local workbench (recommended first stop)

```bash
python -m pip install -r requirements.txt
python -m pip install -r colorui/requirements.txt
python -m colorui
```

Python 3.10 or newer is required. Open `http://127.0.0.1:8765/` (the port shifts if occupied).
On Windows you can double-click `colorui/start.bat`.

The workbench listens on loopback only. Browsing sessions and packages is read-only; grading and profiling are explicit write actions — see [Section 4](#4-local-workbench-colorui).

### B. Command line

```bash
# Verify the bundled sample package
python -m online_decode verify-package --package examples/sample_package

# Run the tests (no Lightroom needed)
python -m unittest discover -s online_decode/tests -t .

# Grade a new photo (requires the Lightroom plugin, see Section 5)
python -m online_decode run \
  --photo "D:/photos/IMG_0001.jpg" \
  --package examples/sample_package \
  --workspace "D:/decode_sessions" \
  --max-rounds 3 \
  --intent "keep sky separation"
```

### C. MCP host

```bash
python -m pip install -r requirements-mcp.txt
```

Register `offline_profile/mcp_server.py` and `online_decode/mcp_server.py` in your MCP client, trust them, and start a new session. The workbench's "Processing mode → WorkBuddy Agent" is the graphical entry point for this path.

---

## Layout

```text
.
├── offline_preprocess/     # preprocessing: color management, resizing, features, pHash, verification
├── offline_profile/        # offline profiling: analysis protocol, bucketing, statistics, narratives, packages
├── online_decode/          # online decoding: state machine, parameter guards, XMP, LR feedback, MCP tools
├── colorui/                # local workbench: grading / profiling / read-only browsing
├── docs/assets/            # example GIFs and UI screenshots used by the README
├── examples/
│   ├── make_sample_package.py   # generate the synthetic sample package
│   └── sample_package/          # generated sample package (fully synthetic data)
├── requirements.txt
├── requirements-mcp.txt
└── LICENSE
```

Each algorithm module has its own `README.md` with detailed notes.

---

## 1. Four parts

```text
reference photos ──► offline_preprocess ──► previews + objective features + manifest
                                                    │
                                                    ▼
                                        offline_profile (encode)
                            per-image analysis → scene buckets → robust statistics
                                                    │
                                                    ▼
                                    fingerprint package (draft, hash-verifiable)
                                                    │
new photo ──────────────────────────────────────────┤
                                                    ▼
                                        online_decode (decode)
                   scene → brief → n rounds of plan/evaluate
                          → pick best round → restore → export
                                                    │
                                                    ▼
                                        colorui (local workbench)
                     browse / start grading / profile & package / inspect evidence
```

| Stage | Package | Input | Output |
|---|---|---|---|
| Preprocessing | `offline_preprocess` | Folder of finished photos | sRGB previews, objective feature JSON, manifest/errors |
| Encoding (offline profiling) | `offline_profile` | Preprocess output + per-image analysis responses | Global signature, scene bucket parameters, bucket narratives, fingerprint package |
| Decoding (online grading) | `online_decode` | New photo + fingerprint package + Lightroom feedback port | Per-round XMP, evaluations, best-round snapshot, final image and full report |
| Workbench | `colorui` | The artifacts above + local Lightroom | Visual inspection of sessions/packages, explicitly triggered grading and profiling |

## 2. Encoding: where the priors come from

1. An agent looks at each reference photo and produces structured scene observation, visual observation and edit hypotheses; responses are normalized before being stored.
2. Photos are bucketed by scene (`natural_landscape` / `urban_architecture` / `street` / `indoor` / `still_life`): core samples enter a bucket, marginal ones are only associated.
3. Within a bucket, robust statistics are computed: median, interquartile range, support, sign agreement. Items stable across buckets are promoted to the global signature; bucket-specific items become conditional deltas; items that disperse too widely are marked `prior_only` and never become hard constraints.
4. A bucket narrative is induced from that bucket's description set, so decoding can understand "the language of this bucket" instead of applying parameters mechanically.
5. Export the fingerprint package: per-file SHA-256 plus `package_hash`; any modified file fails verification.

Package layout:

```text
sample_package/
├── package_manifest.json      # per-file hashes + package_hash
├── fingerprint.json           # the only file the decoder needs at runtime
├── global_signature.json      # global signature
├── profile.json               # build metadata
├── README.md
└── buckets/<bucket_id>/
    ├── profile.json           # bucket parameters (published / wide_dispersion / withheld)
    ├── delta.json             # delta against the global signature
    ├── stats.json             # quantiles and dispersion
    └── narrative.json         # bucket narrative
```

### Small samples: a single pilot bucket

When there is not enough evidence to form scene buckets (≤ 20 submitted images and normal composition yields no bucket), `offline_profile` falls back to a **single `small_sample` bucket**:

- every submitted image goes into one bucket, with no scene split;
- it produces a **pilot global baseline** with `application_ready=false` and `cross_scene_invariant=false`;
- at decode time no scene matches a bucket in the package, so it falls back to global by design;
- it is one uniform tendency, not scene-specific, and must not be treated as a stable style.

## 3. Decoding: how the loop runs

1. `scene`: the original image only, to classify the scene bucket; bucket parameters stay hidden in this round so the prior cannot contaminate classification.
2. `brief`: the bucket anchors, wide-dispersion priors and narrative are provided; the model returns `preserve / goals / avoid / initial_xmp`.
3. `plan`: from round 2 on, a full XMP; the controller enforces the field whitelist, value ranges, reference band and type checks, and records every rejection in the ledger.
4. `evaluate`: each round is rendered by real Lightroom; the model gives a verdict and improvement score against verifiable metrics.
5. Select the best round (not the last one), restore its snapshot and export at full size; a round only counts when the hash chain is closed.

### The user fixes the round count

`max_rounds` is only a ceiling; the model can end early with `stop_and_select`, `no_progress` or `regression`.
To force "run exactly N rounds", set **`min_rounds` equal to `max_rounds`**:

- before round N only `abort` is accepted; every other stop reason is ignored;
- after round N the best round is selected;
- the workbench's "rounds" control (1–5) passes exactly this, so the model cannot decide on its own.

The CLI / MCP path can still pass only `max_rounds` and keep the original early-stop behavior.

## 4. Local workbench `colorui`

`colorui` is a local web workbench bound to `127.0.0.1` (Starlette + vanilla JS, no build step). It turns the three algorithm stages into clickable pages and adds read-only evidence browsing.

### 4.1 Pages and write boundaries

| Page | What it does | Writes? |
| --- | --- | --- |
| Overview | Counts, recent sessions, plugin heartbeat | No |
| Grading | Pick photo, package, intent, rounds, strength; start one session | Session directory, drives Lightroom |
| Sessions | List, filter, detail, A-B compare, ledger, evaluations, metrics, download final/report | No |
| Packages | Package metadata, bucket distribution, source image count; edit "package roots" | Local config only |
| Profiling | Preprocess → build & finalize → package | Preprocess / build / package directories |
| Settings | Data sources, LR bridge, processing mode and API, environment checks | Local config |

Browsing and downloading never modify sessions or packages; grading and profiling only run when you press the button.

### 4.2 Two processing modes

"Processing mode" in Settings has two options:

| | External API | WorkBuddy Agent (MCP host) |
| --- | --- | --- |
| Who looks / decides | Your OpenAI-compatible vision model | The agent in a host session |
| API key required | Yes | No |
| Grading button | Start grading (UI runs it) | Copy grading instruction |
| Profiling button | Start build & analyze (auto-finalize) | Start build & copy / copy analysis-finalize instruction |
| Progress source | Server-side task + UI polling | State persisted by sessions/builds |

Agent mode never calls a model: the UI prepares parameters and copies an instruction (`decode_start → decode_next → decode_submit` or `profile_tasks → profile_submit → profile_finalize`); you refresh the page when it finishes. The backend refuses to run directly in Agent mode, so it cannot silently no-op.

### 4.3 Profiling is now one flow

The old "start build", "auto analyze" and "finalize" buttons are merged into **"Build & analyze/finalize"**:

- External API: create tasks → analyze one by one → finalize automatically once everything is submitted;
- Agent: create tasks first, then copy one instruction that includes finalization;
- Finalizing also writes `profile.json` / `global_signature.json`; if a build is already finalized but lacks them, the UI offers "Generate profile (compose)";
- Small samples (≤ 20 images) fall back to the single pilot bucket described in Section 2.

### 4.4 Running and configuration

```bash
python -m pip install -r colorui/requirements.txt
python -m colorui            # 8765 by default, shifts if occupied
python -m colorui --port 9000 --no-open
```

- Windows: `colorui/start.bat`, with `COLORUI_PYTHON` to pick an interpreter;
- Settings live in `colorui/config.json` (gitignored); **the repo ships no API endpoint or key**;
- Saved settings take effect immediately, no restart;
- This is a local tool; do not bind it to a public address.

### 4.5 Screens

<p align="center"><img src="docs/assets/ui-decode.png" width="900" alt="Grading page"></p>
<p align="center"><sub>Grading: photo, package, intent, fixed rounds and strength (WorkBuddy Agent mode shown)</sub></p>

<p align="center"><img src="docs/assets/ui-build.png" width="900" alt="Profiling page"></p>
<p align="center"><sub>Profiling: preprocess → build & finalize → package</sub></p>

<p align="center"><img src="docs/assets/ui-packages.png" width="900" alt="Packages page"></p>
<p align="center"><sub>Packages: metadata, bucket distribution and package roots</sub></p>

---

## 5. Lightroom feedback dependency

The `evaluate` stage of online decoding needs real exports and readings from Lightroom, provided by a companion plugin:

- Repository: [AI-generated-xmp-file-interface-plugin-for-lightroom-cc](https://github.com/haidanorz/AI-generated-xmp-file-interface-plugin-for-lightroom-cc)
- Components: Lightroom Classic plugin (apply Develop settings / render previews / restore snapshots / export) plus a local MCP interface
- Without the plugin you can still run every unit test and Golden replay (fake port), but no real image can be produced

The workbench needs both the "LR queue directory" and the "LR bridge directory". Before grading it probes Lightroom once (up to 20 seconds); if Lightroom is closed or the listener is not running, it fails fast instead of creating a dead session.

## 6. Tests

```bash
python -m unittest discover -s offline_preprocess/tests -t .
python -m unittest discover -s offline_profile/tests -t .
python -m unittest discover -s online_decode/tests -t .
```

**249 tests**, no Lightroom required. They cover preprocessing, schema and normalization, bucketing and splits, robust statistics, the small-sample bucket, parameter guards, the hash chain, fixed rounds and early stopping, resume and Golden replay, and the MCP toolchain.

The workbench is a local integration layer and has no automated UI tests; its behavior (button gating, copied instructions, full-size downloads) is verified manually.

## 7. Scope and honest claims

- Fingerprint packages default to `status=draft`, `application_ready=false`; online decoding should treat them as a **pilot prior** and makes no claim of reproducing a photographer's stable style.
- A fixed round count is not a promise of a better result: it only means the best of N rounds is selected, not that it beats your existing edit.
- The `small_sample` bucket carries one uniform tendency with no scene differentiation; once enough images exist, build scene buckets again.
- Decoding is not guaranteed to be reproducible: two runs on the same photo may take different rounds. That is expected behavior of a feedback loop, not a defect.
- Parameter writes are gated: fields outside the whitelist, type mismatches, values beyond the reference band, and fields the interface cannot write are all rejected, with the reason recorded item by item.
- Tone curves and local masks are outside the model's control; use snapshot restore when needed.
- All image processing only reads inputs and writes to output directories; previews strip EXIF/GPS by default.
- The workbench ships no model or key and never launches a host automatically; Agent mode always requires pasting the instruction by hand.

## 8. License

MIT, see [LICENSE](LICENSE).
