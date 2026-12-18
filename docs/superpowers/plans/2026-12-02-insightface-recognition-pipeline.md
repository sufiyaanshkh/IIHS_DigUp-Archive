# InsightFace Recognition Pipeline Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Upgrade the IIHS Media Archive facial recognition pipeline to InsightFace `buffalo_l` (SCRFD-10G + ArcFace R50 512-dim via ONNX Runtime) with GPU/CoreML acceleration, vectorized centroid+reference matching, flat-or-folder enrollment, best-frame video tracking, and production Windows/macOS deployment configuration.

**Architecture:** All biometric code remains strictly isolated inside `backend/app/faces/`. We reuse the existing `ArcFaceAdapter` (ONNX Runtime running `det_10g.onnx` + `w600k_r50.onnx` only — never `genderage.onnx`), add a verified `buffalo_l.zip` downloader, upgrade `det_size` to `1024` with `CUDAExecutionProvider → CoreMLExecutionProvider → CPUExecutionProvider` selection, replace the Python matching loop with a vectorized NumPy reference+centroid matrix matcher, support both folder-per-person and flat named enrollment photos, and track the highest-confidence frame per person in long videos.

**Tech Stack:** Python 3, FastAPI, SQLite, ONNX Runtime (`onnxruntime` / `onnxruntime-gpu` on Windows RTX 5080), OpenCV, NumPy, Pillow, Next.js 16 + React 19 (unchanged UI contracts).

**Spec:** Brainstormed design in this conversation + reference `sufiyaanshkh/iihs_photo_archive` (`FaceAnalysis(name="buffalo_l")`, `det_size=(1024, 1024)`, `THRESHOLD=0.40`, `MIN_FACE_DET_SCORE=0.40`, `CUDA → CoreML → CPU`).

## Global Constraints

- Never modify `backend/engine/DigUp`, DigUp model files, `llama.cpp`, or the DigUp index schema (`git diff --stat -- backend/engine` must remain empty).
- Never add age, gender, or emotion inference: `genderage.onnx`, `1k3d68.onnx`, and `2d106det.onnx` from `buffalo_l.zip` must NEVER be extracted or loaded.
- Never return or log embeddings; never store embeddings of unmatched faces (Option A: discard `< same_person_min_similarity`).
- Feature must remain cleanly removable via `IIHS_FACES_ENABLED=false` with zero effect on DigUp search.
- No new Python dependencies (`onnxruntime`, `numpy`, `cv2`, `Pillow` are already installed); `onnxruntime-gpu` is an optional runtime swap on the Windows RTX 5080 host documented in `docs/HOSTING_WINDOWS.md`.
- Every existing test in `backend/tests/` (`unittest discover -s tests`) must remain green without weakening or deleting any assertion (including `face_migrations == [1, 2, 3, 4, 5]`, `GET /api/faces/status` keys, and `IIHS_FACES_ALLOW_NONCOMMERCIAL_MODELS` opt-in gate).
- Never open, print, search, or copy `IIHS_FACES_DIR`, `faces.sqlite`, `auth.sqlite`, model folders, `.env`, or `~/FaceTest`.

## Review Focus

1. **Corrupt or tampered `buffalo_l.zip` / unexpected zip entries (`genderage.onnx`, zip-slip `../`):** `download_models(..., profile="arcface_l")` must reject hash/size mismatch, ignore all entries other than `det_10g.onnx` and `w600k_r50.onnx`, and never write outside `model_dir`.
2. **Broken GPU/CoreML provider at runtime:** If `CUDAExecutionProvider` or `CoreMLExecutionProvider` fails to initialize in `ArcFaceAdapter`, fall back cleanly to `["CPUExecutionProvider"]` rather than crashing the worker.
3. **Zero-norm or mismatched-dimension embeddings in vectorized matching:** Vectorized `_match_person()` must handle empty references, zero-norm vectors, and dimension mismatches without `NaN` or `ValueError` (returning `None, -1.0, -1.0`).
4. **Mixed flat files (`Priya Nair.jpg`) and person folders (`Priya Nair/1.jpg`) in the same enrollment root:** `prepare_enrollment()` must handle both cleanly without colliding or duplicating person entries, while rejecting symlinks and respecting `_MAX_PEOPLE`.
5. **Long videos where a person first appears blurry/sideways at 0:15 and clearly facing camera at 12:40:** Video scanning must retain the highest-scoring detection per person (updating `frame_ms`, `bbox`, `match_score`) rather than stopping on the first weak frame.

---

### Task 1: Verified InsightFace `buffalo_l` Selective Downloader

**Files:**
- Modify: `backend/app/faces/models.py:67-120`
- Test: `backend/tests/test_faces_auto_pipeline.py`

**Interfaces:**
- Consumes: `load_manifest(path=MANIFEST_PATH, profile="arcface_l")` in `backend/app/faces/models.py` (reads `archive.url`, `archive.sha256`, `archive.size`, `detector.{filename,sha256,size}`, `recognizer.{filename,sha256,size}` from `backend/app/faces/models.json`).
- Produces: `download_models(model_dir: Path, *, manifest: dict | None = None, profile: str = "yunet_sface", opener: Callable = urlopen) -> tuple[Path, Path]` and CLI `python -m app.faces.models download [--profile yunet_sface|arcface_l] [--directory PATH]`.

- [ ] **Step 1: Write the failing test**

Add to `backend/tests/test_faces_auto_pipeline.py`:
```python
def test_download_models_arcface_l_extracts_only_detector_and_recognizer(self) -> None:
    import hashlib, io, zipfile
    from app.faces.models import download_models

    det_bytes = b"det10g-onnx-payload"
    rec_bytes = b"w600k-r50-onnx-payload"
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("buffalo_l/det_10g.onnx", det_bytes)
        zf.writestr("buffalo_l/w600k_r50.onnx", rec_bytes)
        zf.writestr("buffalo_l/genderage.onnx", b"must-not-be-extracted")
        zf.writestr("../escape.onnx", b"must-not-escape")
    zip_bytes = buf.getvalue()

    manifest = {
        "model_id": "insightface-buffalo-l-scrfd10g-w600k-r50",
        "archive": {
            "url": "https://github.com/deepinsight/insightface/releases/download/v0.7/buffalo_l.zip",
            "sha256": hashlib.sha256(zip_bytes).hexdigest(),
            "size": len(zip_bytes),
        },
        "detector": {
            "filename": "det_10g.onnx",
            "sha256": hashlib.sha256(det_bytes).hexdigest(),
            "size": len(det_bytes),
        },
        "recognizer": {
            "filename": "w600k_r50.onnx",
            "sha256": hashlib.sha256(rec_bytes).hexdigest(),
            "size": len(rec_bytes),
        },
    }

    class _FakeResp(io.BytesIO):
        def __enter__(self): return self
        def __exit__(self, *args): self.close()

    model_dir = self.tmp / "arcface_models"
    det_path, rec_path = download_models(
        model_dir,
        manifest=manifest,
        profile="arcface_l",
        opener=lambda _url, timeout=60: _FakeResp(zip_bytes),
    )
    self.assertEqual(det_path.read_bytes(), det_bytes)
    self.assertEqual(rec_path.read_bytes(), rec_bytes)
    self.assertFalse((model_dir / "genderage.onnx").exists())
    self.assertFalse((self.tmp / "escape.onnx").exists())
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd backend && .venv/bin/python -m unittest tests.test_faces_auto_pipeline.FacesAutoPipelineTests.test_download_models_arcface_l_extracts_only_detector_and_recognizer`
Expected: FAIL with `TypeError: download_models() got an unexpected keyword argument 'profile'`.

- [ ] **Step 3: Implement `profile` archive download in `backend/app/faces/models.py`**

Update `download_models(model_dir: Path, *, manifest: dict | None = None, profile: str = "yunet_sface", opener: Callable = urlopen) -> tuple[Path, Path]`:
- When `loaded` contains `"archive"` (i.e. `profile == "arcface_l"`): validate `archive.url` is `https` on `github.com` or `objects.githubusercontent.com`, stream `buffalo_l.zip` to a `0o600` temp file while enforcing `archive.size` and verifying `archive.sha256`, open with `zipfile.ZipFile`, locate entries whose basename matches `detector["filename"]` or `recognizer["filename"]` (ignoring all other entries including `genderage.onnx` and rejecting `..` / absolute paths), stream-extract each to a `0o600` temp file in `model_dir`, verify individual `size` and `sha256`, atomically `os.replace`, and unconditionally unlink the temp zip in `finally`.
- Update `main()` CLI to accept `--profile` (`choices=("yunet_sface", "arcface_l")`, default `"yunet_sface"`).

- [ ] **Step 4: Run test to verify it passes**

Run: `cd backend && .venv/bin/python -m unittest tests.test_faces_auto_pipeline tests.test_faces_foundation`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/app/faces/models.py backend/tests/test_faces_auto_pipeline.py
git commit -m "feat(faces): add verified buffalo_l selective downloader for InsightFace"
```

---

### Task 2: Upgrade `ArcFaceAdapter` (`det_size=1024`, Auto CUDA/CoreML/CPU, Config Wiring)

**Files:**
- Modify: `backend/app/faces/adapter.py:133-195,321-331`
- Modify: `backend/app/faces/config.py:22-116`
- Modify: `backend/app/faces/service.py:869-896`
- Test: `backend/tests/test_faces_auto_pipeline.py`

**Interfaces:**
- Consumes: `FacesConfig.model_profile`, `FacesConfig.det_size` (new field, default `1024`, env `IIHS_FACES_DET_SIZE`, range `320..1280`).
- Produces: `_select_ort_providers(available: Sequence[str], override: str | None = None) -> list[str]` in `backend/app/faces/adapter.py` and `ArcFaceAdapter(..., det_size: int = 1024)`.

- [ ] **Step 1: Write the failing test**

Add to `backend/tests/test_faces_auto_pipeline.py`:
```python
def test_select_ort_providers_prefers_cuda_then_coreml_then_cpu(self) -> None:
    from app.faces.adapter import _select_ort_providers

    self.assertEqual(
        _select_ort_providers(["CUDAExecutionProvider", "CPUExecutionProvider"]),
        ["CUDAExecutionProvider", "CPUExecutionProvider"],
    )
    self.assertEqual(
        _select_ort_providers(["CoreMLExecutionProvider", "CPUExecutionProvider"]),
        ["CoreMLExecutionProvider", "CPUExecutionProvider"],
    )
    self.assertEqual(
        _select_ort_providers(["CPUExecutionProvider"]),
        ["CPUExecutionProvider"],
    )
    self.assertEqual(
        _select_ort_providers(["CUDAExecutionProvider", "CPUExecutionProvider"], override="cpu"),
        ["CPUExecutionProvider"],
    )
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd backend && .venv/bin/python -m unittest tests.test_faces_auto_pipeline.FacesAutoPipelineTests.test_select_ort_providers_prefers_cuda_then_coreml_then_cpu`
Expected: FAIL with `ImportError: cannot import name '_select_ort_providers'`.

- [ ] **Step 3: Implement provider selection, `det_size=1024`, and CPU fallback**

- In `backend/app/faces/adapter.py`:
  - Add `_select_ort_providers(available: Sequence[str], override: str | None = None) -> list[str]` (if `override == "cpu"`, return `["CPUExecutionProvider"]`; else prefer `CUDAExecutionProvider` → `CoreMLExecutionProvider` → `CPUExecutionProvider`, always appending `"CPUExecutionProvider"` as fallback).
  - Update `ArcFaceAdapter.__init__` to accept `det_size: int = 1024`, try `ort.InferenceSession(..., providers=selected_providers)`, and on failure retry cleanly with `providers=["CPUExecutionProvider"]` before raising `FaceModelUnavailable`.
  - Update `create_adapter(config)` to pass `det_size=getattr(config, "det_size", 1024)` and `confidence_threshold=max(0.35, config.detector_floor_score)`.
- In `backend/app/faces/config.py` and `backend/app/faces/service.py`:
  - Add `det_size: int = 1024` (`IIHS_FACES_DET_SIZE`, integer `320..1280`) and forward `IIHS_FACES_DET_SIZE` and optional `IIHS_FACES_ORT_PROVIDERS` to the scan worker environment.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd backend && .venv/bin/python -m unittest tests.test_faces_auto_pipeline tests.test_faces_foundation tests.test_faces_scanner`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/app/faces/adapter.py backend/app/faces/config.py backend/app/faces/service.py backend/tests/test_faces_auto_pipeline.py
git commit -m "feat(faces): upgrade ArcFaceAdapter to det_size=1024 with CUDA/CoreML/CPU provider fallback"
```

---

### Task 3: Vectorized NumPy Reference + Centroid Matcher & Best-Frame Video Tracking

**Files:**
- Modify: `backend/app/faces/scanner.py:447-483,612-665`
- Test: `backend/tests/test_faces_auto_pipeline.py`

**Interfaces:**
- Consumes: `references: list[tuple[str, tuple[float, ...]]]` and `negatives: list[tuple[str, tuple[float, ...]]]`.
- Produces: `_ReferenceIndex` (pre-normalized NumPy matrix of individual reference embeddings + per-person L2-normalized centroids) used inside `_match_person(...)` with the exact same return signature `tuple[str | None, float, float]`.

- [ ] **Step 1: Write the failing test**

Add to `backend/tests/test_faces_auto_pipeline.py`:
```python
def test_vectorized_match_person_uses_centroid_and_handles_edge_cases(self) -> None:
    from app.faces.scanner import _match_person

    # Two diverse photos of p1 whose centroid aligns tightly with the query
    refs = [
        ("p1", (0.8, 0.6, 0.0)),
        ("p1", (0.8, -0.6, 0.0)),
        ("p2", (0.0, 0.0, 1.0)),
    ]
    person_id, score, runner_up = _match_person((1.0, 0.0, 0.0), refs, default_minimum=0.40)
    self.assertEqual(person_id, "p1")
    self.assertGreater(score, 0.99)  # centroid (1,0,0) beats individual 0.8
    self.assertAlmostEqual(runner_up, 0.0, places=4)

    # Zero-norm and empty references never crash or return NaN
    self.assertEqual(_match_person((0.0, 0.0, 0.0), refs, default_minimum=0.40)[0], None)
    self.assertEqual(_match_person((1.0, 0.0, 0.0), [], default_minimum=0.40), (None, -1.0, -1.0))
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd backend && .venv/bin/python -m unittest tests.test_faces_auto_pipeline.FacesAutoPipelineTests.test_vectorized_match_person_uses_centroid_and_handles_edge_cases`
Expected: FAIL (`score` is `0.8`, not `> 0.99`, because centroid is not computed yet).

- [ ] **Step 3: Implement vectorized `_ReferenceIndex` and best-frame video tracking in `backend/app/faces/scanner.py`**

- Build `_ReferenceIndex` (using `numpy`) that stacks L2-normalized reference rows AND appends one L2-normalized centroid row per person with `>= 2` reference photos; computes `scores = matrix @ query_unit` in one BLAS call and computes per-person max similarity + runner-up + hard-negative check (`nearest_negative + 0.05`).
- In `_prepare_detections()` for `media.kind == "video"`: instead of skipping `matched_person` after the first frame, keep a `best_video_record: dict[str, dict]` map keyed by `matched_person` and replace the stored record whenever a later frame achieves a higher `match_score` (keeping early-exit only once every target person has reached `>= 0.70` high-confidence match).

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd backend && .venv/bin/python -m unittest tests.test_faces_auto_pipeline tests.test_faces_scanner`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/app/faces/scanner.py backend/tests/test_faces_auto_pipeline.py
git commit -m "perf(faces): vectorized centroid+reference matcher and best-frame video tracking"
```

---

### Task 4: Support Both Folder-Per-Person & Flat Named Files in Enrollment + Dominant Portrait Selection

**Files:**
- Modify: `backend/app/faces/enrollment.py:253-360`
- Test: `backend/tests/test_faces_auto_pipeline.py`

**Interfaces:**
- Consumes: `_IMAGE_EXTENSIONS`, `parse_folder_name`, `_filter_enrollment_detections`.
- Produces: `prepare_enrollment(...)` accepting both subdirectories (`Priya Nair/1.jpg`) AND flat named image files (`Priya Nair.jpg`, stem as display name) inside the enrollment root, and `_filter_enrollment_detections` selecting a single dominant foreground face when its area is `>= 4×` the next largest face.

- [ ] **Step 1: Write the failing test**

Add to `backend/tests/test_faces_auto_pipeline.py`:
```python
def test_enrollment_accepts_flat_named_photos_and_dominant_portrait_face(self) -> None:
    from PIL import Image
    from app.faces.adapter import FakeAdapter
    from app.faces.enrollment import prepare_enrollment

    enroll_dir = self.tmp / "flat_enroll"
    enroll_dir.mkdir()
    img = Image.new("RGB", (400, 400), color=(120, 130, 140))
    img.save(enroll_dir / "Priya Nair.jpg")

    face = DetectedFace(
        bbox=(80.0, 80.0, 220.0, 220.0),
        landmarks=(140.0, 150.0, 220.0, 150.0, 180.0, 190.0, 150.0, 230.0, 210.0, 230.0),
        score=0.95,
    )
    config = FacesConfig(
        data_dir=self.tmp / "faces_flat",
        model_dir=self.tmp / "models_flat",
        encryption_key=b"k" * 32,
        min_sharpness=0.0,
    )
    prepared = prepare_enrollment(
        enroll_dir,
        root_identity="flat-root",
        config=config,
        adapter=FakeAdapter((face,), (1.0, 0.0, 0.0)),
    )
    self.assertEqual([p["display_name"] for p in prepared.people], ["Priya Nair"])
    self.assertEqual(prepared.people[0]["usable_photos"], 1)
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd backend && .venv/bin/python -m unittest tests.test_faces_auto_pipeline.FacesAutoPipelineTests.test_enrollment_accepts_flat_named_photos_and_dominant_portrait_face`
Expected: FAIL (`prepared.people` is `[]` because flat image files in the root are currently ignored).

- [ ] **Step 3: Implement flat named file discovery & dominant foreground face selection in `backend/app/faces/enrollment.py`**

- In `prepare_enrollment()`: when scanning the top-level enrollment directory, in addition to subdirectories (folder-per-person), also collect regular non-symlink image files whose suffix is in `_IMAGE_EXTENSIONS` (skipping hidden dot-files) and treat each file's stem (`parse_folder_name(entry.stem)`) as a person candidate (merging into the matching person folder if one with the same name already exists).
- In `_filter_enrollment_detections()`: if `len(primary) > 1`, sort by area descending; if the largest face has `area >= 4.0 * second_area` (e.g. a studio headshot with a distant bystander/poster), keep only the dominant foreground face; otherwise return `primary` so genuine multi-person photos (including `(_FACE, _FACE)`) still return `"multiple_faces"`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd backend && .venv/bin/python -m unittest tests.test_faces_auto_pipeline tests.test_faces_enrollment`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/app/faces/enrollment.py backend/tests/test_faces_auto_pipeline.py
git commit -m "feat(faces): support flat named enrollment photos and dominant foreground face selection"
```

---

### Task 5: Download `buffalo_l` Models, Update Deployment Config/Docs & Switch Live Backend

**Files:**
- Modify: `deploy/.env.example:24-32`
- Modify: `docs/HOSTING_WINDOWS.md`
- Modify: `docs/DIGUP_FEATURE_PARITY.md` (note InsightFace `buffalo_l` support)

**Interfaces:**
- Consumes: `python -m app.faces.models download --profile arcface_l` (Task 1), `ArcFaceAdapter` with `det_size=1024` (Task 2).
- Produces: Live backend running `IIHS_FACES_MODEL=arcface_l`, `IIHS_FACES_ALLOW_NONCOMMERCIAL_MODELS=true`, verified `det_10g.onnx` + `w600k_r50.onnx` in `var/faces/models`, and updated Windows RTX 5080 setup instructions.

- [ ] **Step 1: Download & verify `buffalo_l` (`det_10g.onnx` + `w600k_r50.onnx`)**

Run: `cd backend && .venv/bin/python -m app.faces.models download --profile arcface_l`
Expected: Prints `Verified det_10g.onnx` and `Verified w600k_r50.onnx` (and `genderage.onnx` is not installed).

- [ ] **Step 2: Update `deploy/.env.example`, `docs/HOSTING_WINDOWS.md`, and `docs/DIGUP_FEATURE_PARITY.md`**

- Set recommended `arcface_l` env defaults in `deploy/.env.example`:
  - `IIHS_FACES_MODEL=arcface_l`
  - `IIHS_FACES_ALLOW_NONCOMMERCIAL_MODELS=true`
  - `IIHS_FACES_DET_SIZE=1024`
  - `IIHS_FACES_SAME_PERSON_MIN_SIMILARITY=0.36`
  - `IIHS_FACES_AUTO_ACCEPT_THRESHOLD=0.45`
  - `IIHS_FACES_AUTO_ACCEPT_MARGIN=0.06`
  - `IIHS_FACES_MIN_DETECTOR_SCORE=0.40`
  - `IIHS_FACES_MIN_FACE_SIZE=32`
  - `IIHS_FACES_MIN_SHARPNESS=10.0`
- Document `python -m app.faces.models download --profile arcface_l` and optional `pip install onnxruntime-gpu` for RTX 5080 CUDA acceleration in `docs/HOSTING_WINDOWS.md`.

- [ ] **Step 3: Run full verification suite**

Run:
- `cd backend && .venv/bin/python -m unittest discover -s tests`
- `cd frontend && npm run lint && npx tsc --noEmit && node --test tests/*.test.mjs`
- `git diff --stat -- backend/engine` (must be empty)

- [ ] **Step 4: Restart live backend with `IIHS_FACES_MODEL=arcface_l` and verify `/api/faces/status` reports `insightface-buffalo-l-scrfd10g-w600k-r50`**

- [ ] **Step 5: Commit**

```bash
git add deploy/.env.example docs/HOSTING_WINDOWS.md docs/DIGUP_FEATURE_PARITY.md
git commit -m "docs(faces): configure InsightFace buffalo_l defaults and Windows RTX 5080 CUDA setup"
```
