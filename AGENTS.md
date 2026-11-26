# Repository agent rules

This repository is the IIHS DigUp Web wrapper around the pinned DigUp engine.
Read [the feature parity tracker](docs/DIGUP_FEATURE_PARITY.md) before changing
user-facing behavior. Keep the engine unmodified and use only its existing
service protocols and read-only index access.

9. FACES: Biometric code lives only in `backend/app/faces` and the People UI.
Never return or log embeddings. Never store embeddings of unmatched faces
unless the admin retention policy says so. Never add age, gender or emotion
inference. Every faces endpoint needs an admin or reviewer role check, CSRF on
writes, and an audit row. The feature must be removable by setting
`IIHS_FACES_ENABLED=false` with no effect on DigUp search. Do not change
`backend/engine/DigUp`.
