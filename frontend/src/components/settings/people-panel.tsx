"use client";

import { useCallback, useEffect, useState } from "react";
import Image from "next/image";
import { Button } from "@/components/ui/button";
import { FaceApiError, buildEnrollmentEdits, canApplyEnrollment, facesApi, type EnrollmentEdit, type EnrollmentJob, type FaceConsentState, type FacePerson, type FacePersonUpdate, type FacePersonStatus, type FaceScanStatus } from "@/lib/faces-api";
import { ArchiveApiError } from "@/lib/archive-api";
import { settingsApi } from "@/lib/settings-api";
import { FaceCalibrationPanel } from "@/components/settings/face-calibration-panel";

type FolderSelection = { rootId: string; relativePath: string };
type PersonDraft = {
  display_name: string;
  status: FacePersonStatus;
  employee_id: string;
  email: string;
  consent_state: FaceConsentState;
  consent_date: string;
  notice_version: string;
};

const statusLabels: Record<string, string> = {
  ok: "Ready",
  no_face: "No face detected",
  multiple_faces: "More than one face",
  too_small: "Face is too small",
  blurry: "Photo is too blurry",
  profile: "Profile pose",
  low_confidence: "Low detector confidence",
  inconsistent: "Does not resemble the other photos",
  unreadable: "Could not read the photo",
};

const issueLabels: Record<string, string> = {
  name_collision_requires_employee_id: "This name appears more than once. Add a unique employee ID before applying.",
  possible_duplicate_or_mislabel: "This face resembles another enrolled person. Review the folder and label carefully.",
  inconsistent_photos: "One or more photos do not resemble the others in this folder.",
  photo_limit_exceeded: "Only the first ten supported photos are reviewed.",
  no_supported_photos: "No supported photos were found in this folder.",
  not_listed_in_people_csv: "This folder is not listed in people.csv and was not processed.",
  opted_out: "This person is opted out; no photos were processed.",
};

function initialDraft(person: EnrollmentJob["people"][number]): EnrollmentEdit {
  return {
    folder: person.folder,
    skip: person.skipped,
    status: person.status,
    employee_id: person.employee_id,
    email: person.email,
    consent_state: person.status === "opted_out" ? "opted_out" : "unknown",
    exclude_photos: [],
  };
}

function personDraft(person: FacePerson): PersonDraft {
  return {
    display_name: person.display_name,
    status: person.status,
    employee_id: person.employee_id ?? "",
    email: person.email ?? "",
    consent_state: person.consent_state,
    consent_date: person.consent_at?.slice(0, 10) ?? "",
    notice_version: person.notice_version ?? "",
  };
}

export function PeoplePanel({
  onBrowseRoot,
  selection,
  onSelectionHandled,
}: {
  onBrowseRoot: () => void;
  selection: FolderSelection | null;
  onSelectionHandled: () => void;
}) {
  const [job, setJob] = useState<EnrollmentJob | null>(null);
  const [drafts, setDrafts] = useState<Record<string, EnrollmentEdit>>({});
  const [people, setPeople] = useState<FacePerson[]>([]);
  const [scanStatus, setScanStatus] = useState<FaceScanStatus | null>(null);
  const [personDrafts, setPersonDrafts] = useState<Record<string, PersonDraft>>({});
  const [noticeText, setNoticeText] = useState("");
  const [selectedRoot, setSelectedRoot] = useState<FolderSelection | null>(null);
  const [exclusionRef, setExclusionRef] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refreshPeople = useCallback(async () => {
    const [nextPeople, configuredNotice, nextScanStatus] = await Promise.all([
      facesApi.people(), facesApi.notice(), facesApi.scanStatus(),
    ]);
    setPeople(nextPeople);
    setPersonDrafts(Object.fromEntries(nextPeople.map((person) => [person.id, personDraft(person)])));
    setNoticeText(configuredNotice.text);
    setScanStatus(nextScanStatus);
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([facesApi.people(), facesApi.notice(), facesApi.scanStatus()])
      .then(([nextPeople, configuredNotice, nextScanStatus]) => {
        if (!active) return;
        setPeople(nextPeople);
        setPersonDrafts(Object.fromEntries(nextPeople.map((person) => [person.id, personDraft(person)])));
        setNoticeText(configuredNotice.text);
        setScanStatus(nextScanStatus);
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : "People could not be loaded.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!selection) return;
    let active = true;
    facesApi.preview(selection.rootId, selection.relativePath)
      .then((started) => {
        if (!active) return;
        setSelectedRoot(selection);
        setJob(started);
        setDrafts(Object.fromEntries(started.people.map((person) => [person.folder, initialDraft(person)])));
        setExclusionRef(null);
        setError(null);
        setNotice(null);
      })
      .catch((reason: unknown) => {
        if (!active) return;
        setSelectedRoot(selection);
        setError(reason instanceof Error ? reason.message : "The enrollment preview could not start.");
        if (reason instanceof FaceApiError && reason.details?.requires_exclusion === true
            && typeof reason.details.directory_ref === "string") {
          setExclusionRef(reason.details.directory_ref);
        }
      })
      .finally(() => {
        if (active) onSelectionHandled();
      });
    return () => { active = false; };
  }, [selection, onSelectionHandled]);

  const activeJobId = job?.id;
  const activeJobState = job?.state;
  useEffect(() => {
    if (!activeJobId || !["queued", "running"].includes(activeJobState ?? "")) return;
    let active = true;
    const poll = async () => {
      try {
        const updated = await facesApi.job(activeJobId);
        if (active) {
          setJob(updated);
          if (updated.state === "ready") {
            setDrafts((current) => Object.keys(current).length ? current :
              Object.fromEntries(updated.people.map((person) => [person.folder, initialDraft(person)])));
          }
          if (updated.state === "failed" && updated.error) setError(updated.error);
        }
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : "Enrollment progress is unavailable.");
      }
    };
    const timer = window.setInterval(() => { void poll(); }, 500);
    void poll();
    return () => { active = false; window.clearInterval(timer); };
  }, [activeJobId, activeJobState]);

  const scanState = scanStatus?.state;
  useEffect(() => {
    if (!["queued", "scanning", "paused", "stopping"].includes(scanState ?? "")) return;
    let active = true;
    const poll = async () => {
      try {
        const updated = await facesApi.scanStatus();
        if (active) setScanStatus(updated);
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : "Media scan progress is unavailable.");
      }
    };
    const timer = window.setInterval(() => { void poll(); }, 2000);
    return () => { active = false; window.clearInterval(timer); };
  }, [scanState]);

  function updateEnrollmentDraft(folder: string, change: Partial<EnrollmentEdit>) {
    setDrafts((current) => ({
      ...current,
      [folder]: { ...initialDraft(job?.people.find((person) => person.folder === folder) ?? {
        id: "", folder, display_name: folder, employee_id: null, email: null, status: "active",
        photos_found: 0, usable_photos: 0, issues: [], photos: [], skipped: false,
      }), ...current[folder], ...change },
    }));
  }

  async function addExclusionAndContinue() {
    if (!exclusionRef || !selectedRoot) return;
    setBusy(true);
    setError(null);
    try {
      await settingsApi.addExclusion("folders", exclusionRef);
    } catch (reason) {
      if (!(reason instanceof ArchiveApiError && reason.status === 503)) {
        setError(reason instanceof Error ? reason.message : "The exclusion could not be saved.");
        setBusy(false);
        return;
      }
      setNotice("The exclusion was saved. DigUp could not confirm a settings reload; the enrollment preview will recheck the saved source settings.");
    }
    setExclusionRef(null);
    try {
      const started = await facesApi.preview(selectedRoot.rootId, selectedRoot.relativePath);
      setJob(started);
      setDrafts(Object.fromEntries(started.people.map((person) => [person.folder, initialDraft(person)])));
      setError(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The enrollment preview could not start.");
    } finally {
      setBusy(false);
    }
  }

  async function applyEnrollment() {
    if (!job || !canApplyEnrollment(job)) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await facesApi.apply(job.id, buildEnrollmentEdits(job.people, drafts));
      setJob((current) => current ? { ...current, state: "applied", apply_result: result } : current);
      await refreshPeople();
      setNotice(`${result.photos_stored} reference photo${result.photos_stored === 1 ? "" : "s"} stored. Photos without an approved consent or legal-basis record were not saved.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Enrollment could not be applied.");
    } finally {
      setBusy(false);
    }
  }

  async function saveNotice() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const saved = await facesApi.saveNotice(noticeText);
      setNoticeText(saved.text);
      setNotice("Notice text saved.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Notice text could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  async function startMediaScan(options: { person_id?: string; rescan_all?: boolean } = {}) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setScanStatus(await facesApi.scan(options));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Media scanning could not start.");
    } finally {
      setBusy(false);
    }
  }

  async function stopMediaScan() {
    setBusy(true);
    setError(null);
    try {
      setScanStatus(await facesApi.stopScan());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Media scanning could not stop.");
    } finally {
      setBusy(false);
    }
  }

  const scanRunning = ["queued", "scanning", "paused", "stopping"].includes(scanState ?? "");
  const scanProgress = scanStatus?.total
    ? Math.min(100, 100 * (scanStatus.done / scanStatus.total))
    : 0;

  function updatePersonDraft(personId: string, change: Partial<PersonDraft>) {
    setPersonDrafts((current) => ({ ...current, [personId]: { ...current[personId], ...change } }));
  }

  async function savePerson(person: FacePerson) {
    const draft = personDrafts[person.id];
    if (!draft) return;
    const changes: FacePersonUpdate = {
      display_name: draft.display_name,
      status: draft.status,
      employee_id: draft.employee_id || null,
      email: draft.email || null,
      consent_state: draft.consent_state,
      consent_at: draft.consent_date ? `${draft.consent_date}T00:00:00.000Z` : null,
      notice_version: draft.notice_version || null,
    };
    setBusy(true);
    setError(null);
    try {
      await facesApi.updatePerson(person.id, changes);
      await refreshPeople();
      setNotice("Person details saved.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Person details could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  async function deletePerson(person: FacePerson) {
    setBusy(true);
    setError(null);
    try {
      await facesApi.deletePerson(person.id, confirmation);
      setDeleteTarget(null);
      setConfirmation("");
      await refreshPeople();
      setNotice("Person record and associated biometric data were deleted.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Person could not be deleted.");
    } finally {
      setBusy(false);
    }
  }

  const selectedCount = job?.people.filter((person) =>
    !person.skipped && !drafts[person.folder]?.skip).length ?? 0;
  const invalidConsent = job?.people.some((person) => {
    const edit = drafts[person.folder];
    return !person.skipped && !edit?.skip
      && (edit?.consent_state === "consented" || edit?.consent_state === "lawful_basis")
      && (!edit.consent_at || !edit.notice_version?.trim());
  }) ?? false;

  return (
    <div className="space-y-5">
      {error && <p role="alert" className="rounded-md border border-brick/25 bg-[#fff6f3] px-3 py-2 text-sm text-brick">{error}</p>}
      {notice && <p role="status" className="rounded-md border border-emerald-700/20 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">{notice}</p>}

      <FaceCalibrationPanel />

      <section className="overflow-hidden rounded-lg border border-rule-grey/45 bg-white">
        <div className="border-b border-rule-grey/35 px-4 py-3 sm:px-5">
          <h2 className="text-sm font-semibold text-ink">Enroll people</h2>
          <p className="mt-1 text-xs leading-5 text-ink/55">Choose a folder containing one folder per person. Preview is temporary; reference photos are stored only after Apply and only with a recorded consent or legal basis.</p>
        </div>
        <div className="space-y-4 px-4 py-4 sm:px-5">
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" size="small" disabled={busy || loading} onClick={onBrowseRoot}>Choose enrollment folder</Button>
            {job && <span className="text-xs text-ink/55">Selected location: {job.relative_path}</span>}
          </div>

          {exclusionRef && <div className="rounded-md border border-amber-700/25 bg-amber-50 p-3">
            <p className="text-sm font-medium text-amber-950">This folder is inside a DigUp source.</p>
            <p className="mt-1 text-xs leading-5 text-amber-950/75">Exclude it from the existing Folders settings before processing. Existing indexed records are preserved.</p>
            <Button type="button" variant="outline" size="small" disabled={busy} className="mt-3" onClick={() => void addExclusionAndContinue()}>
              Add as exclusion and continue
            </Button>
          </div>}

          {job && <div aria-live="polite">
            <p className="text-sm font-medium text-ink">
              {job.state === "queued" ? "Waiting to preview…" :
                job.state === "running" ? "Reviewing synthetic or selected photos…" :
                  job.state === "failed" ? "Preview stopped" :
                    job.state === "applied" ? "Enrollment applied" : "Preview ready"}
            </p>
            {["queued", "running"].includes(job.state) && <div className="mt-2 h-2 overflow-hidden rounded-full bg-sand-light" role="progressbar"
              aria-label="Enrollment preview progress" aria-valuemin={0} aria-valuemax={job.progress.total || 1}
              aria-valuenow={job.progress.done}>
              <div className="h-full bg-brick transition-[width]" style={{
                width: job.progress.total ? `${Math.min(100, 100 * job.progress.done / job.progress.total)}%` : "10%",
              }} />
            </div>}
            <p className="mt-1 text-xs text-ink/55">{job.progress.done} of {job.progress.total} photos reviewed.</p>
          </div>}

          {job?.state === "ready" && <div className="space-y-4">
            {job.people.length === 0 && <p className="text-sm text-ink/55">No person folders were found.</p>}
            {job.people.map((person) => {
              const edit = drafts[person.folder] ?? initialDraft(person);
              return <article key={person.id} className="rounded-md border border-rule-grey/35 p-3 sm:p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-ink">{person.display_name}</h3>
                    <p className="mt-1 text-xs text-ink/55">{person.photos_found} photos found · {person.usable_photos} usable</p>
                  </div>
                  <label className="inline-flex items-center gap-2 text-xs font-medium text-ink">
                    <input type="checkbox" checked={Boolean(edit.skip)} disabled={person.skipped}
                      onChange={(event) => updateEnrollmentDraft(person.folder, { skip: event.target.checked })} />
                    Skip this person
                  </label>
                </div>
                {person.issues.length > 0 && <ul className="mt-3 space-y-1 text-xs text-amber-900">
                  {person.issues.map((issue) => <li key={issue}>{issueLabels[issue] ?? issue}</li>)}
                </ul>}
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <label className="text-xs font-medium text-ink/70">Display name
                    <input value={edit.rename_to ?? person.display_name} disabled={person.skipped}
                      onChange={(event) => updateEnrollmentDraft(person.folder, { rename_to: event.target.value })}
                      className="mt-1 h-9 w-full rounded-md border border-rule-grey/45 px-2 text-sm text-ink" />
                  </label>
                  <label className="text-xs font-medium text-ink/70">Merge into
                    <select value={edit.merge_into ?? ""} disabled={person.skipped}
                      onChange={(event) => updateEnrollmentDraft(person.folder, { merge_into: event.target.value || undefined })}
                      className="mt-1 h-9 w-full rounded-md border border-rule-grey/45 bg-white px-2 text-sm text-ink">
                      <option value="">Keep separate</option>
                      {job.people.filter((other) => other.id !== person.id && !other.skipped)
                        .map((other) => <option key={other.id} value={other.folder}>{other.display_name} · this preview</option>)}
                      {people.map((other) => <option key={other.id} value={other.id}>{other.display_name} · enrolled</option>)}
                    </select>
                  </label>
                  <label className="text-xs font-medium text-ink/70">Employee ID
                    <input value={edit.employee_id ?? ""} disabled={person.skipped}
                      onChange={(event) => updateEnrollmentDraft(person.folder, { employee_id: event.target.value || null })}
                      className="mt-1 h-9 w-full rounded-md border border-rule-grey/45 px-2 text-sm text-ink" />
                  </label>
                  <label className="text-xs font-medium text-ink/70">Email (optional)
                    <input type="email" value={edit.email ?? ""} disabled={person.skipped}
                      onChange={(event) => updateEnrollmentDraft(person.folder, { email: event.target.value || null })}
                      className="mt-1 h-9 w-full rounded-md border border-rule-grey/45 px-2 text-sm text-ink" />
                  </label>
                  <label className="text-xs font-medium text-ink/70">Employment status
                    <select value={edit.status ?? person.status} disabled={person.skipped}
                      onChange={(event) => updateEnrollmentDraft(person.folder, { status: event.target.value as FacePersonStatus })}
                      className="mt-1 h-9 w-full rounded-md border border-rule-grey/45 bg-white px-2 text-sm text-ink">
                      <option value="active">Active</option><option value="former">Former</option><option value="opted_out">Opted out</option>
                    </select>
                  </label>
                  <label className="text-xs font-medium text-ink/70">Consent or legal basis
                    <select value={edit.consent_state ?? "unknown"} disabled={person.skipped}
                      onChange={(event) => updateEnrollmentDraft(person.folder, { consent_state: event.target.value as FaceConsentState })}
                      className="mt-1 h-9 w-full rounded-md border border-rule-grey/45 bg-white px-2 text-sm text-ink">
                      <option value="unknown">Not recorded · do not store biometrics</option>
                      <option value="pending">Pending · do not store biometrics</option>
                      <option value="consented">Consent recorded</option>
                      <option value="lawful_basis">Legal basis recorded</option>
                      <option value="opted_out">Opted out</option>
                    </select>
                  </label>
                  <label className="text-xs font-medium text-ink/70">Consent / legal-basis date
                    <input type="date" value={edit.consent_at?.slice(0, 10) ?? ""} disabled={person.skipped}
                      onChange={(event) => updateEnrollmentDraft(person.folder, {
                        consent_at: event.target.value ? `${event.target.value}T00:00:00.000Z` : null,
                      })}
                      className="mt-1 h-9 w-full rounded-md border border-rule-grey/45 px-2 text-sm text-ink" />
                  </label>
                  <label className="text-xs font-medium text-ink/70">Notice version
                    <input value={edit.notice_version ?? ""} disabled={person.skipped}
                      onChange={(event) => updateEnrollmentDraft(person.folder, { notice_version: event.target.value || null })}
                      className="mt-1 h-9 w-full rounded-md border border-rule-grey/45 px-2 text-sm text-ink" />
                  </label>
                </div>
                {person.photos.length > 0 && <ul className="mt-4 grid gap-3 sm:grid-cols-2">
                  {person.photos.map((photo) => {
                    const excluded = edit.exclude_photos?.includes(photo.relative_path) ?? false;
                    return <li key={photo.id} className="flex gap-3 rounded-md bg-sand-light/60 p-2">
                      {photo.crop_id && <Image src={facesApi.cropUrl(photo.crop_id)} alt={`Face crop for ${person.display_name}`}
                        width={64} height={64} unoptimized className="size-16 shrink-0 rounded object-cover" />}
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-medium text-ink">{photo.relative_path}</p>
                        <p className="mt-1 text-xs text-ink/65">{statusLabels[photo.status] ?? photo.status}</p>
                        <p className="mt-1 text-[11px] text-ink/50">
                          {photo.face_count} face{photo.face_count === 1 ? "" : "s"}
                          {photo.face_size ? ` · ${photo.face_size}px` : ""}
                          {photo.sharpness !== null ? ` · sharpness ${photo.sharpness}` : ""}
                          {photo.detector_score !== null ? ` · confidence ${photo.detector_score}` : ""}
                        </p>
                      </div>
                      <label className="flex shrink-0 items-start gap-1 text-[11px] text-ink/65">
                        <input type="checkbox" checked={excluded} disabled={person.skipped}
                          onChange={(event) => {
                            const values = new Set(edit.exclude_photos ?? []);
                            if (event.target.checked) values.add(photo.relative_path);
                            else values.delete(photo.relative_path);
                            updateEnrollmentDraft(person.folder, { exclude_photos: [...values] });
                          }} />
                        Exclude
                      </label>
                    </li>;
                  })}
                </ul>}
              </article>;
            })}
            {invalidConsent && <p role="alert" className="text-xs text-brick">A consent or legal-basis state needs both a date and notice version. Nothing will be stored until these are recorded.</p>}
            <Button type="button" disabled={busy || selectedCount === 0 || invalidConsent}
              onClick={() => void applyEnrollment()}>
              {busy ? "Applying…" : "Apply reviewed enrollment"}
            </Button>
          </div>}
          {job?.state === "applied" && job.apply_result && <p className="text-xs text-ink/60">
            {job.apply_result.people_created} new people · {job.apply_result.photos_stored} reference photos stored · {job.apply_result.photos_skipped} photos not stored
          </p>}
        </div>
      </section>

      <section className="overflow-hidden rounded-lg border border-rule-grey/45 bg-white">
        <div className="border-b border-rule-grey/35 px-4 py-3 sm:px-5">
          <h2 className="text-sm font-semibold text-ink">Media scan</h2>
          <p className="mt-1 text-xs leading-5 text-ink/55">Scans only completed image and video files in the read-only DigUp index. The face worker pauses while the web indexing owner is active.</p>
        </div>
        <div className="space-y-3 px-4 py-4 sm:px-5">
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="small" disabled={busy || scanRunning}
              onClick={() => void startMediaScan()}>
              Scan newly indexed media
            </Button>
            <Button type="button" variant="outline" size="small" disabled={busy || scanRunning}
              onClick={() => void startMediaScan({ rescan_all: true })}>
              Rescan all media
            </Button>
            {scanRunning && <Button type="button" variant="outline" size="small" disabled={busy}
              onClick={() => void stopMediaScan()}>
              Stop scan
            </Button>}
          </div>
          {scanStatus && <div aria-live="polite">
            <p className="text-sm font-medium text-ink">
              {scanStatus.state === "queued" ? "Media scan queued" :
                scanStatus.state === "scanning" ? "Scanning indexed media" :
                  scanStatus.state === "stopping" ? "Stopping media scan" :
                  scanStatus.state === "paused" ? "Media scan paused" :
                    scanStatus.state === "completed" ? "Media scan complete" :
                      scanStatus.state === "stopped" ? "Media scan stopped" :
                        scanStatus.state === "failed" ? "Media scan failed" : "Media scan idle"}
            </p>
            {scanRunning && <div className="mt-2 h-2 overflow-hidden rounded-full bg-sand-light" role="progressbar"
              aria-label="Media scan progress" aria-valuemin={0} aria-valuemax={scanStatus.total || 1}
              aria-valuenow={scanStatus.done}>
              <div className="h-full bg-brick transition-[width]" style={{
                width: scanStatus.total ? `${scanProgress}%` : "10%",
              }} />
            </div>}
            <p className="mt-1 text-xs text-ink/55">
              {scanStatus.done} of {scanStatus.total} files · {scanStatus.detections} review matches · {scanStatus.errors} errors
            </p>
            {scanStatus.state === "scanning" && scanStatus.priority_lowered === false
              && <p className="mt-1 text-xs text-amber-900">Running at normal priority</p>}
            {scanStatus.message && <p role="status" className="mt-1 text-xs text-amber-900">{scanStatus.message}</p>}
          </div>}
        </div>
      </section>

      <section className="overflow-hidden rounded-lg border border-rule-grey/45 bg-white">
        <div className="border-b border-rule-grey/35 px-4 py-3 sm:px-5">
          <h2 className="text-sm font-semibold text-ink">People and consent register</h2>
          <p className="mt-1 text-xs leading-5 text-ink/55">Only admins can view or edit this register. Opting out purges reference crops, embeddings and detections.</p>
        </div>
        <div className="space-y-4 px-4 py-4 sm:px-5">
          <label className="block text-xs font-medium text-ink/70">Employee notice text
            <textarea value={noticeText} maxLength={5000} rows={3} disabled={busy}
              onChange={(event) => setNoticeText(event.target.value)}
              className="mt-1 w-full rounded-md border border-rule-grey/45 p-2 text-sm text-ink" />
          </label>
          <Button type="button" variant="outline" size="small" disabled={busy} onClick={() => void saveNotice()}>Save notice text</Button>
          {loading && <p className="text-sm text-ink/55">Loading people…</p>}
          {!loading && people.length === 0 && <p className="text-sm text-ink/55">No people have been enrolled.</p>}
          {people.map((person) => {
            const draft = personDrafts[person.id] ?? personDraft(person);
            return <article key={person.id} className="rounded-md border border-rule-grey/35 p-3 sm:p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-ink">{person.display_name}</h3>
                  <p className="mt-1 text-xs text-ink/55">{person.status} · {person.reference_count} reference photos</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="outline" size="small" disabled={busy || scanRunning}
                    onClick={() => void startMediaScan({ person_id: person.id })}>Rescan appearances</Button>
                  <Button type="button" variant="outline" size="small" disabled={busy}
                    onClick={() => void savePerson(person)}>Save person</Button>
                </div>
              </div>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <label className="text-xs font-medium text-ink/70">Name
                  <input value={draft.display_name} disabled={busy} onChange={(event) => updatePersonDraft(person.id, { display_name: event.target.value })}
                    className="mt-1 h-9 w-full rounded-md border border-rule-grey/45 px-2 text-sm text-ink" />
                </label>
                <label className="text-xs font-medium text-ink/70">Status
                  <select value={draft.status} disabled={busy} onChange={(event) => updatePersonDraft(person.id, { status: event.target.value as FacePersonStatus })}
                    className="mt-1 h-9 w-full rounded-md border border-rule-grey/45 bg-white px-2 text-sm text-ink">
                    <option value="active">Active</option><option value="former">Former</option><option value="opted_out">Opted out</option>
                  </select>
                </label>
                <label className="text-xs font-medium text-ink/70">Employee ID
                  <input value={draft.employee_id} disabled={busy} onChange={(event) => updatePersonDraft(person.id, { employee_id: event.target.value })}
                    className="mt-1 h-9 w-full rounded-md border border-rule-grey/45 px-2 text-sm text-ink" />
                </label>
                <label className="text-xs font-medium text-ink/70">Email
                  <input type="email" value={draft.email} disabled={busy} onChange={(event) => updatePersonDraft(person.id, { email: event.target.value })}
                    className="mt-1 h-9 w-full rounded-md border border-rule-grey/45 px-2 text-sm text-ink" />
                </label>
                <label className="text-xs font-medium text-ink/70">Consent or legal basis
                  <select value={draft.consent_state} disabled={busy} onChange={(event) => updatePersonDraft(person.id, { consent_state: event.target.value as FaceConsentState })}
                    className="mt-1 h-9 w-full rounded-md border border-rule-grey/45 bg-white px-2 text-sm text-ink">
                    <option value="unknown">Unknown</option><option value="pending">Pending</option>
                    <option value="consented">Consent recorded</option><option value="lawful_basis">Legal basis recorded</option>
                    <option value="opted_out">Opted out</option>
                  </select>
                </label>
                <label className="text-xs font-medium text-ink/70">Consent / legal-basis date
                  <input type="date" value={draft.consent_date} disabled={busy}
                    onChange={(event) => updatePersonDraft(person.id, { consent_date: event.target.value })}
                    className="mt-1 h-9 w-full rounded-md border border-rule-grey/45 px-2 text-sm text-ink" />
                </label>
                <label className="text-xs font-medium text-ink/70">Notice version
                  <input value={draft.notice_version} disabled={busy}
                    onChange={(event) => updatePersonDraft(person.id, { notice_version: event.target.value })}
                    className="mt-1 h-9 w-full rounded-md border border-rule-grey/45 px-2 text-sm text-ink" />
                </label>
              </div>
              <div className="mt-4 border-t border-rule-grey/25 pt-3">
                {deleteTarget === person.id ? <>
                  <p className="text-xs text-brick">Type <strong>DELETE {person.display_name}</strong> to remove this person, all reference biometrics, and detections.</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <input value={confirmation} onChange={(event) => setConfirmation(event.target.value)}
                      aria-label={`Type DELETE ${person.display_name}`} className="h-9 min-w-[220px] rounded-md border border-rule-grey/45 px-2 text-sm" />
                    <Button type="button" variant="outline" size="small" disabled={busy || confirmation !== `DELETE ${person.display_name}`}
                      onClick={() => void deletePerson(person)}>Confirm deletion</Button>
                    <Button type="button" variant="ghost" size="small" disabled={busy}
                      onClick={() => { setDeleteTarget(null); setConfirmation(""); }}>Cancel</Button>
                  </div>
                </> : <Button type="button" variant="outline" size="small" disabled={busy}
                  onClick={() => { setDeleteTarget(person.id); setConfirmation(""); }}>Delete person…</Button>}
              </div>
            </article>;
          })}
        </div>
      </section>
    </div>
  );
}
