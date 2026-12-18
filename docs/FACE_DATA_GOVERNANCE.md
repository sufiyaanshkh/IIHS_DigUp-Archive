# Face data governance

**Legal review required before use with real people.** This implementation is an
engineering control set, not a legal determination or approval to process
biometric data.

## Data-protection impact note

- **Purpose:** let authorized archive users find and review archive media in
  which an enrolled person appears. Face matching does not infer age, gender,
  emotion, health, or other sensitive traits.
- **Data:** the service stores consent or legal-basis state, notice version and
  date, an optional legal-basis note, employment status, encrypted reference
  crops and embeddings, and face-detection metadata needed for matching,
  review, and audit. Source media remains in the configured archive and is not
  copied into the face database.
- **Access:** administrators manage enrollment, consent, retention, and audit
  records. Reviewers can see the review queue but not biometric embeddings or
  similarity scores. All face endpoints use the existing authenticated role
  checks; writes also require CSRF validation.
- **Controls:** reference crops and embeddings use authenticated encryption;
  `faces.sqlite` is created with mode `0600` in a `0700` directory on POSIX.
  Opt-out removes that person's reference data, detections, hard negatives, and
  enrollment-source links. A typed kill switch stops face work, purges face
  records, vacuums the database, and leaves the kill-switch marker and audit
  trail so face matching stays disabled after restart.
- **Retention:** administrators can set separate 1–3650 day limits for former
  people and review-band detections. The service runs the configured purge at
  startup and every 24 hours; an administrator can also run it manually.
  Former-person retention starts when the person is marked former. Review
  retention starts at detection creation. Every individual purge and each
  completed purge is audited. No purge runs unless a limit is configured.
- **Risks and limitations:** false matches, inappropriate access, key loss,
  host compromise, and copies outside the application remain risks. Encryption
  of database blobs does not replace host-disk protection or key management.
  No existing Epic 18 encrypted-backup/restore job interface was found, so this
  implementation does not add the face database to a backup job and does not
  verify restore or backup erasure. Coordinate external backups with retention
  and erasure obligations before any real-data use.

## Employee notice template

**Legal review required.** Replace every bracketed field and deliver the
approved notice before collecting or using any face data.

> **Notice about face matching in the IIHS archive**
>
> IIHS proposes to use face matching to help authorized colleagues find
> photographs and videos in the IIHS archive. The system compares approved
> reference photographs with faces detected in indexed archive media. It does
> not identify people outside the enrolled register or infer personal traits.
>
> Data controller: [legal entity and contact]. Purpose: [approved purpose].
> Legal basis and any required special-category condition: [approved basis].
> Reference photographs and face templates will be retained for [period or
> criteria]. Review detections will be retained for [period]. Access is limited
> to [approved roles]. Data is stored in [approved system and location].
>
> Participation or use is [voluntary/required under the approved basis].
> To ask questions, access information, object, withdraw consent, or request
> deletion, contact [privacy contact and process]. The approved notice version
> is [version and effective date].

## Erasure and opt-out runbook

1. Authenticate as an administrator and verify the requester's identity using
   the approved organizational process.
2. Record the approved decision and notice/legal-basis update in the People
   register. Set consent to **Opted out** to immediately exclude the person
   from matching and purge their references, detections, hard negatives, and
   enrollment-source links. For a full record deletion, use the separate
   typed-confirmation delete action.
3. Review the admin audit events for the corresponding update or deletion.
   The audit viewer intentionally omits free-form details, biometric scores,
   embeddings, and media paths.
4. If a global emergency purge is approved, type `PURGE ALL FACE DATA` in the
   kill-switch control. Verify that status reports face matching disabled and
   that the audit viewer records activation. This does not delete source media
   or DigUp index records.
5. Handle external backups, exports, legal holds, and downstream copies under
   the approved records process. The application currently has no integrated
   encrypted face-database backup/restore job; do not treat the application
   purge as deletion from independent backups.
6. Document completion through the organization's approved case-management
   process. Do not put face images, embeddings, scores, or unnecessary personal
   details into tickets or logs.
