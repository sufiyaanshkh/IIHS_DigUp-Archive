Scope: backend/app/faces/**, People and person-search UI
- Never return or log embeddings or similarity scores to non-admins.
- Unmatched faces: discard embeddings unless the admin retention policy says otherwise.
- No age, gender or emotion inference. No reverse face search from an uploaded photo.
- Auto-accept stays off until calibration has enough reviewed data.
- Do not change matching, thresholds, consent, retention, purge or encryption code unless the task names it.
- Test with synthetic or stock faces only. Never use real employee photos.
