"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Image from "next/image";
import { Button } from "@/components/ui/button";
import {
  FaceApiError,
  buildEnrollmentEdits,
  canApplyEnrollment,
  facesApi,
  type EnrollmentEdit,
  type EnrollmentJob,
  type FaceAuditEvent,
  type FaceConsentState,
  type FacePerson,
  type FacePersonStatus,
  type FacePersonUpdate,
  type FaceRetentionPolicy,
  type FaceScanStatus,
} from "@/lib/faces-api";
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
  consent_basis_note: string;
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

const personStatusMeta: Record<FacePersonStatus, { label: string; tone: string }> = {
  active: { label: "Active", tone: "border-emerald-800/20 bg-emerald-50/80 text-emerald-900" },
  former: { label: "Former", tone: "border-rule-grey/45 bg-sand-light text-ink/75" },
  opted_out: { label: "Opted out", tone: "border-brick/30 bg-brick/5 text-brick" },
};

const inputClass =
  "mt-1 h-9 w-full rounded-md border border-rule-grey/55 bg-white px-2.5 text-sm text-ink outline-none transition-colors focus:border-brick focus:ring-2 focus:ring-brick/15 disabled:bg-sand-light/60 disabled:text-ink/55";

function initialDraft(person: EnrollmentJob["people"][number]): EnrollmentEdit {
  return {
    folder: person.folder,
    skip: person.skipped,
    status: person.status,
    employee_id: person.employee_id,
    email: person.email,
    consent_state: person.status === "opted_out" ? "opted_out" : "lawful_basis",
    consent_at: person.status === "opted_out" ? null : new Date().toISOString(),
    notice_version: person.status === "opted_out" ? null : "internal-directory",
    consent_basis_note: person.status === "opted_out" ? null : "IIHS employee directory",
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
    consent_basis_note: person.consent_basis_note ?? "",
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
  const [faceEnabled, setFaceEnabled] = useState(false);
  const [retention, setRetention] = useState<FaceRetentionPolicy | null>(null);
  const [retentionFormerDays, setRetentionFormerDays] = useState("");
  const [retentionReviewDays, setRetentionReviewDays] = useState("");
  const [auditEvents, setAuditEvents] = useState<FaceAuditEvent[]>([]);
  const [killConfirmation, setKillConfirmation] = useState("");
  const [selectedRoot, setSelectedRoot] = useState<FolderSelection | null>(null);
  const [exclusionRef, setExclusionRef] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [autoEnrollDirect, setAutoEnrollDirect] = useState(true);
  const [autoAppliedJobId, setAutoAppliedJobId] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const mountedRef = useRef(true);
  const appliedJobIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refreshPeople = useCallback(async () => {
    const [nextPeople, configuredNotice, nextScanStatus] = await Promise.all([
      facesApi.people(),
      facesApi.notice(),
      facesApi.scanStatus(),
    ]);
    setPeople(nextPeople);
    setPersonDrafts(Object.fromEntries(nextPeople.map((person) => [person.id, personDraft(person)])));
    setNoticeText(configuredNotice.text);
    setScanStatus(nextScanStatus);
  }, []);

  const refreshAudit = useCallback(async () => {
    const result = await facesApi.audit();
    setAuditEvents(result.events);
  }, []);

  useEffect(() => {
    let active = true;
    facesApi
      .status()
      .then(async (status) => {
        if (!active) return;
        setFaceEnabled(status.enabled);
        const [auditResult] = await Promise.all([facesApi.audit()]);
        if (!active) return;
        setAuditEvents(auditResult.events);
        if (!status.enabled) return;
        const [nextPeople, configuredNotice, nextScanStatus, nextRetention, activeJob] = await Promise.all([
          facesApi.people(),
          facesApi.notice(),
          facesApi.scanStatus(),
          facesApi.retention(),
          facesApi.activeEnrollment().catch(() => null),
        ]);
        if (!active) return;
        setPeople(nextPeople);
        setPersonDrafts(Object.fromEntries(nextPeople.map((person) => [person.id, personDraft(person)])));
        setNoticeText(configuredNotice.text);
        setScanStatus(nextScanStatus);
        setRetention(nextRetention);
        setRetentionFormerDays(nextRetention.former_employee_days?.toString() ?? "");
        setRetentionReviewDays(nextRetention.review_detection_days?.toString() ?? "");
        if (activeJob) setJob((current) => current ?? activeJob);
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : "People could not be loaded.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!selection) return;
    let active = true;
    facesApi
      .preview(selection.rootId, selection.relativePath)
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
        if (
          reason instanceof FaceApiError &&
          reason.details?.requires_exclusion === true &&
          typeof reason.details.directory_ref === "string"
        ) {
          setExclusionRef(reason.details.directory_ref);
        }
      })
      .finally(() => {
        if (active) onSelectionHandled();
      });
    return () => {
      active = false;
    };
  }, [selection, onSelectionHandled]);

  const activeJobId = job?.id;
  const activeJobState = job?.state;
  useEffect(() => {
    if (!activeJobId || !["queued", "running"].includes(activeJobState ?? "")) return;
    let active = true;
    let timer: number | undefined;
    const poll = async () => {
      let shouldContinue = true;
      try {
        const updated = await facesApi.job(activeJobId);
        if (!active) return;
        setJob(updated);
        if (!["queued", "running"].includes(updated.state)) {
          shouldContinue = false;
        }
        if (updated.state === "ready") {
          const nextDrafts = Object.fromEntries(
            updated.people.map((person) => [person.folder, initialDraft(person)]),
          );
          setDrafts((current) => (Object.keys(current).length ? current : nextDrafts));
          if (
            autoEnrollDirect &&
            autoAppliedJobId !== updated.id &&
            !appliedJobIdsRef.current.has(updated.id)
          ) {
            const existingNames = new Set(
              people.map((existing) => existing.display_name.trim().toLocaleLowerCase()),
            );
            const conflicting = updated.people.filter(
              (person) =>
                !person.skipped &&
                person.usable_photos > 0 &&
                (person.issues.includes("name_collision_requires_employee_id") ||
                  existingNames.has(person.display_name.trim().toLocaleLowerCase())),
            );
            if (conflicting.length > 0) {
              appliedJobIdsRef.current.add(updated.id);
              setAutoAppliedJobId(updated.id);
              setNotice(
                `${conflicting.length} ${conflicting.length === 1 ? "person has" : "people have"} a matching name already enrolled. Choose Merge, Rename, or Ignore below — all other people are ready to enroll.`,
              );
            } else {
              const directEdits = updated.people
                .filter((person) => !person.skipped && person.usable_photos > 0)
                .map((person) => ({
                  folder: person.folder,
                  skip: false,
                  status: "active" as FacePersonStatus,
                  employee_id: person.employee_id,
                  email: person.email,
                  consent_state: "lawful_basis" as FaceConsentState,
                  consent_at: new Date().toISOString(),
                  notice_version: "internal-directory",
                  consent_basis_note: "IIHS employee directory",
                  exclude_photos: [],
                }));
              if (directEdits.length > 0) {
                appliedJobIdsRef.current.add(updated.id);
                setAutoAppliedJobId(updated.id);
                setBusy(true);
                facesApi
                  .apply(updated.id, directEdits)
                  .then((applyResult) => {
                    if (!mountedRef.current) return;
                    setJob((prev) => (prev ? { ...prev, state: "applied", apply_result: applyResult } : prev));
                    setNotice("Employees enrolled automatically and media face recognition started.");
                    return Promise.all([facesApi.people(), facesApi.scanStatus()]).then(([list, scan]) => {
                      if (!mountedRef.current) return;
                      setPeople(list);
                      setPersonDrafts(Object.fromEntries(list.map((person) => [person.id, personDraft(person)])));
                      setScanStatus(scan);
                    });
                  })
                  .catch((reason: unknown) => {
                    if (mountedRef.current) {
                      setError(reason instanceof Error ? reason.message : "Auto-enrollment could not complete.");
                    }
                  })
                  .finally(() => {
                    if (mountedRef.current) setBusy(false);
                  });
              }
            }
          }
        }
        if (updated.state === "failed" && updated.error) setError(updated.error);
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : "Enrollment progress is unavailable.");
      } finally {
        if (active && shouldContinue) {
          timer = window.setTimeout(() => {
            void poll();
          }, 500);
        }
      }
    };
    void poll();
    return () => {
      active = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [activeJobId, activeJobState, autoEnrollDirect, autoAppliedJobId, people]);

  const scanState = scanStatus?.state;
  useEffect(() => {
    if (!["queued", "scanning", "paused", "stopping"].includes(scanState ?? "")) return;
    let active = true;
    let timer: number | undefined;
    const poll = async () => {
      let shouldContinue = true;
      try {
        const updated = await facesApi.scanStatus();
        if (!active) return;
        setScanStatus(updated);
        if (!["queued", "scanning", "paused", "stopping"].includes(updated.state)) {
          shouldContinue = false;
        }
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : "Media scan progress is unavailable.");
      } finally {
        if (active && shouldContinue) {
          timer = window.setTimeout(() => {
            void poll();
          }, 2000);
        }
      }
    };
    timer = window.setTimeout(() => {
      void poll();
    }, 2000);
    return () => {
      active = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [scanState]);

  function updateEnrollmentDraft(folder: string, change: Partial<EnrollmentEdit>) {
    setDrafts((current) => ({
      ...current,
      [folder]: {
        ...initialDraft(
          job?.people.find((person) => person.folder === folder) ?? {
            id: "",
            folder,
            display_name: folder,
            employee_id: null,
            email: null,
            status: "active",
            photos_found: 0,
            usable_photos: 0,
            issues: [],
            photos: [],
            skipped: false,
          },
        ),
        ...current[folder],
        ...change,
      },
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
      setNotice(
        "The exclusion was saved. DigUp could not confirm a settings reload; the enrollment preview will recheck the saved source settings.",
      );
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
    if (!job || !canApplyEnrollment(job) || appliedJobIdsRef.current.has(job.id)) return;
    appliedJobIdsRef.current.add(job.id);
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await facesApi.apply(job.id, buildEnrollmentEdits(job.people, drafts));
      setJob((current) => (current ? { ...current, state: "applied", apply_result: result } : current));
      await refreshPeople();
      setNotice(
        `${result.photos_stored} reference photo${result.photos_stored === 1 ? "" : "s"} enrolled and media recognition started.`,
      );
    } catch (reason) {
      appliedJobIdsRef.current.delete(job.id);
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
  const scanFraction = scanStatus?.total ? Math.min(1, scanStatus.done / scanStatus.total) : 0.1;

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
      consent_basis_note: draft.consent_basis_note || null,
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

  async function saveRetention() {
    setBusy(true);
    setError(null);
    try {
      const saved = await facesApi.saveRetention({
        former_employee_days: retentionFormerDays ? Number(retentionFormerDays) : null,
        review_detection_days: retentionReviewDays ? Number(retentionReviewDays) : null,
      });
      setRetention(saved);
      setNotice("Retention policy saved.");
      try {
        await refreshAudit();
      } catch (reason) {
        setError(
          `Retention policy saved, but the audit viewer could not refresh: ${
            reason instanceof Error ? reason.message : "unknown error"
          }`,
        );
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Retention policy could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  async function purgeRetainedData() {
    setBusy(true);
    setError(null);
    try {
      await facesApi.purgeRetention();
      setNotice("Retention purge completed and was audited.");
      try {
        setRetention(await facesApi.retention());
      } catch (reason) {
        setError(
          `Retention purge completed, but its status could not refresh: ${
            reason instanceof Error ? reason.message : "unknown error"
          }`,
        );
      }
      try {
        await refreshAudit();
      } catch (reason) {
        setError(
          `Retention purge completed, but the audit viewer could not refresh: ${
            reason instanceof Error ? reason.message : "unknown error"
          }`,
        );
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Retention purge could not complete.");
    } finally {
      setBusy(false);
    }
  }

  async function activateKillSwitch() {
    setBusy(true);
    setError(null);
    try {
      await facesApi.killSwitch(killConfirmation);
      setFaceEnabled(false);
      setPeople([]);
      setPersonDrafts({});
      setKillConfirmation("");
      setRetention(null);
      setNotice("Face matching is disabled and the biometric data purge completed.");
      try {
        await refreshAudit();
      } catch (reason) {
        setError(
          `The purge completed, but the audit viewer could not refresh: ${
            reason instanceof Error ? reason.message : "unknown error"
          }`,
        );
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The face-data purge could not complete.");
    } finally {
      setBusy(false);
    }
  }

  async function resetFacialData() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await facesApi.reset();
      setJob(null);
      setDrafts({});
      setPeople([]);
      setPersonDrafts({});
      appliedJobIdsRef.current.clear();
      setAutoAppliedJobId(null);
      setConfirmReset(false);
      setNotice(
        `Facial data reset (${result.cleared_people} enrolled people and ${result.cleared_media} scanned media records cleared). DigUp archive index is untouched.`,
      );
      await Promise.all([refreshPeople(), refreshAudit()]);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Facial data could not be reset.");
    } finally {
      setBusy(false);
    }
  }

  const selectedCount =
    job?.people.filter((person) => !person.skipped && !drafts[person.folder]?.skip).length ?? 0;
  const existingByName = new Map(
    people.map((existing) => [existing.display_name.trim().toLocaleLowerCase(), existing]),
  );
  const nameConflicts =
    job?.state === "ready"
      ? job.people.filter(
          (person) =>
            !person.skipped &&
            (person.issues.includes("name_collision_requires_employee_id") ||
              existingByName.has(person.display_name.trim().toLocaleLowerCase())),
        )
      : [];

  const enrollmentStep = !job
    ? 1
    : job.state === "applied"
      ? 3
      : 2;

  const previewFraction = job?.progress.total
    ? Math.min(1, job.progress.done / job.progress.total)
    : 0.1;

  return (
    <div className="space-y-6">
      {error && (
        <p role="alert" className="rounded-md border border-brick/30 bg-brick/5 px-4 py-3 text-xs leading-5 text-brick">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="rounded-md border border-emerald-800/20 bg-emerald-50/70 px-4 py-3 text-xs leading-5 text-emerald-900">
          {notice}
        </p>
      )}

      {faceEnabled ? (
        <>
          <FaceCalibrationPanel />

          <section className="overflow-hidden rounded-lg border border-rule-grey/45 bg-white">
            <div className="border-b border-rule-grey/35 bg-sand-light/45 px-5 py-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-ink">Enroll people</h2>
                  <p className="mt-1 text-xs leading-5 text-ink/60">
                    Choose a folder containing one subfolder per person. Usable reference photos are enrolled
                    automatically or when you click Enroll all.
                  </p>
                </div>
                <ol aria-label="Enrollment steps" className="flex items-center gap-2 text-xs">
                  {[
                    { step: 1, label: "1. Select folder" },
                    { step: 2, label: "2. Review preview" },
                    { step: 3, label: "3. Enrolled" },
                  ].map(({ step, label }) => (
                    <li
                      key={step}
                      className={`rounded-md border px-2 py-0.5 tabular-nums ${
                        enrollmentStep === step
                          ? "border-brick/40 bg-white font-medium text-brick"
                          : enrollmentStep > step
                            ? "border-rule-grey/35 bg-warm-sand/60 text-ink/75"
                            : "border-transparent text-ink/45"
                      }`}
                    >
                      {label}
                    </li>
                  ))}
                </ol>
              </div>
            </div>

            <div className="space-y-4 px-5 py-4">
              <div className="flex flex-wrap items-center gap-3">
                <Button type="button" size="small" disabled={busy || loading} onClick={onBrowseRoot}>
                  Choose enrollment folder
                </Button>
                {!confirmReset ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="small"
                    disabled={busy || loading}
                    onClick={() => setConfirmReset(true)}
                  >
                    Reset facial data
                  </Button>
                ) : (
                  <div className="inline-flex flex-wrap items-center gap-2 rounded-md border border-brick/35 bg-brick/5 px-3 py-1.5">
                    <span className="text-xs font-medium text-brick">
                      Clear all enrolled people &amp; face detections?
                    </span>
                    <Button type="button" size="small" disabled={busy} onClick={() => void resetFacialData()}>
                      Confirm reset
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="small"
                      disabled={busy}
                      onClick={() => setConfirmReset(false)}
                    >
                      Cancel
                    </Button>
                  </div>
                )}
                <label className="inline-flex items-center gap-2 text-xs text-ink/75">
                  <input
                    type="checkbox"
                    checked={autoEnrollDirect}
                    onChange={(event) => setAutoEnrollDirect(event.target.checked)}
                    className="size-4 accent-brick"
                  />
                  Auto-enroll &amp; start recognition immediately
                </label>
              </div>

              {job && (
                <p className="font-mono text-xs text-ink/60">
                  Selected location: <span className="text-ink">{job.relative_path}</span>
                </p>
              )}

              {exclusionRef && (
                <div className="rounded-md border border-amber-800/25 bg-amber-50 p-4">
                  <p className="text-sm font-medium text-amber-950">This folder is inside a DigUp source.</p>
                  <p className="mt-1 text-xs leading-5 text-amber-950/80">
                    Exclude it from the existing Folders settings before processing. Existing indexed records are
                    preserved.
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="small"
                    disabled={busy}
                    className="mt-3"
                    onClick={() => void addExclusionAndContinue()}
                  >
                    Add as exclusion and continue
                  </Button>
                </div>
              )}

              {job && (
                <div aria-live="polite" className="rounded-md border border-rule-grey/35 bg-sand-light/40 px-4 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-medium text-ink">
                      {job.state === "queued"
                        ? "Waiting to preview…"
                        : job.state === "running"
                          ? "Reviewing synthetic or selected photos…"
                          : job.state === "failed"
                            ? "Preview stopped"
                            : job.state === "applied"
                              ? "Enrollment applied"
                              : "Preview ready"}
                    </p>
                    <p className="font-mono text-xs text-ink/60 tabular-nums">
                      {job.progress.done.toLocaleString("en-US")} of {job.progress.total.toLocaleString("en-US")} photos
                      reviewed
                    </p>
                  </div>
                  {["queued", "running"].includes(job.state) && (
                    <div
                      className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-sand-deep"
                      role="progressbar"
                      aria-label="Enrollment preview progress"
                      aria-valuemin={0}
                      aria-valuemax={job.progress.total || 1}
                      aria-valuenow={job.progress.done}
                    >
                      <div
                        className="h-full w-full origin-left bg-brick transition-transform duration-200 motion-reduce:transition-none"
                        style={{ transform: `scaleX(${previewFraction})` }}
                      />
                    </div>
                  )}
                </div>
              )}

              {job?.state === "ready" && (
                <div className="space-y-4">
                  {job.people.length === 0 && <p className="text-sm text-ink/60">No person folders were found.</p>}

                  {nameConflicts.length > 0 && (
                    <div className="space-y-3 rounded-md border border-amber-800/30 bg-amber-50/75 p-4">
                      <div>
                        <p className="text-xs font-semibold text-amber-950 tabular-nums">
                          Same name already exists ({nameConflicts.length})
                        </p>
                        <p className="mt-1 text-xs leading-5 text-amber-950/80">
                          Choose whether to merge into the existing person, rename/add an employee ID, or ignore them
                          and their photos. All other {Math.max(0, job.people.length - nameConflicts.length)} people
                          have no conflicts and will enroll automatically when you click Enroll all.
                        </p>
                      </div>
                      <ul className="divide-y divide-amber-800/20 overflow-hidden rounded-md border border-amber-800/20 bg-white">
                        {nameConflicts.map((person) => {
                          const existing = existingByName.get(person.display_name.trim().toLocaleLowerCase());
                          const edit = drafts[person.folder] ?? initialDraft(person);
                          const firstCrop = person.photos.find((p) => p.crop_id)?.crop_id;
                          const mode = edit.skip ? "ignore" : edit.merge_into ? "merge" : "rename";
                          return (
                            <li key={person.id} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5">
                              <div className="flex items-center gap-3">
                                {firstCrop ? (
                                  <Image
                                    src={facesApi.cropUrl(firstCrop)}
                                    alt={person.display_name}
                                    width={40}
                                    height={40}
                                    unoptimized
                                    className="size-10 rounded border border-rule-grey/35 object-cover"
                                  />
                                ) : null}
                                <div>
                                  <p className="text-xs font-semibold text-ink">{person.display_name}</p>
                                  <p className="text-xs text-ink/60 tabular-nums">
                                    {existing
                                      ? `Matches enrolled "${existing.display_name}"`
                                      : "Duplicate name in this folder"}{" "}
                                    ({person.usable_photos} usable photo{person.usable_photos === 1 ? "" : "s"})
                                  </p>
                                </div>
                              </div>
                              <div className="flex flex-wrap items-center gap-2">
                                {existing ? (
                                  <Button
                                    type="button"
                                    size="small"
                                    variant={mode === "merge" ? "default" : "outline"}
                                    onClick={() =>
                                      updateEnrollmentDraft(person.folder, { skip: false, merge_into: existing.id })
                                    }
                                  >
                                    Merge into existing
                                  </Button>
                                ) : null}
                                <Button
                                  type="button"
                                  size="small"
                                  variant={mode === "rename" ? "default" : "outline"}
                                  onClick={() =>
                                    updateEnrollmentDraft(person.folder, { skip: false, merge_into: undefined })
                                  }
                                >
                                  Keep separate (rename)
                                </Button>
                                <Button
                                  type="button"
                                  size="small"
                                  variant={mode === "ignore" ? "default" : "outline"}
                                  onClick={() =>
                                    updateEnrollmentDraft(person.folder, { skip: true, merge_into: undefined })
                                  }
                                >
                                  Ignore &amp; skip
                                </Button>
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}

                  {job.people.length > 0 && (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-rule-grey/45 bg-warm-sand/55 px-4 py-3">
                      <div>
                        <p className="text-xs font-semibold text-ink tabular-nums">
                          Ready to enroll {job.people.length.toLocaleString("en-US")} people
                        </p>
                        <p className="mt-0.5 text-xs text-ink/65">
                          Click Enroll all to store usable reference photos and start recognition immediately.
                        </p>
                      </div>
                      <Button
                        type="button"
                        size="small"
                        disabled={busy || !canApplyEnrollment(job) || selectedCount === 0}
                        onClick={() => void applyEnrollment()}
                      >
                        Enroll all ({selectedCount})
                      </Button>
                    </div>
                  )}

                  {job.people.length > 0 && (
                    <div className="divide-y divide-rule-grey/35 overflow-hidden rounded-md border border-rule-grey/40 bg-white">
                      {job.people.map((person) => {
                        const edit = drafts[person.folder] ?? initialDraft(person);
                        return (
                          <article key={person.id} className="p-4">
                            <div className="flex flex-wrap items-start justify-between gap-3">
                              <div>
                                <h3 className="text-sm font-semibold text-ink">{person.display_name}</h3>
                                <p className="mt-0.5 font-mono text-xs text-ink/60 tabular-nums">
                                  {person.photos_found} photos found, {person.usable_photos} usable
                                </p>
                              </div>
                              <label className="inline-flex items-center gap-2 text-xs font-medium text-ink">
                                <input
                                  type="checkbox"
                                  checked={Boolean(edit.skip)}
                                  disabled={person.skipped}
                                  onChange={(event) =>
                                    updateEnrollmentDraft(person.folder, { skip: event.target.checked })
                                  }
                                  className="size-4 accent-brick"
                                />
                                Skip this person
                              </label>
                            </div>

                            {person.issues.length > 0 && (
                              <ul className="mt-3 space-y-1 rounded-md border border-amber-800/20 bg-amber-50/70 px-3 py-2 text-xs text-amber-950">
                                {person.issues.map((issue) => (
                                  <li key={issue}>{issueLabels[issue] ?? issue}</li>
                                ))}
                              </ul>
                            )}

                            <div className="mt-3 grid gap-3 sm:grid-cols-2">
                              <label className="text-xs font-medium text-ink/70">
                                Display name
                                <input
                                  value={edit.rename_to ?? person.display_name}
                                  disabled={person.skipped}
                                  onChange={(event) =>
                                    updateEnrollmentDraft(person.folder, { rename_to: event.target.value })
                                  }
                                  className={inputClass}
                                />
                              </label>
                              <label className="text-xs font-medium text-ink/70">
                                Merge into
                                <select
                                  value={edit.merge_into ?? ""}
                                  disabled={person.skipped}
                                  onChange={(event) =>
                                    updateEnrollmentDraft(person.folder, {
                                      merge_into: event.target.value || undefined,
                                    })
                                  }
                                  className={inputClass}
                                >
                                  <option value="">Keep separate</option>
                                  {job.people
                                    .filter((other) => other.id !== person.id && !other.skipped)
                                    .map((other) => (
                                      <option key={other.id} value={other.folder}>
                                        {other.display_name} (this preview)
                                      </option>
                                    ))}
                                  {people.map((other) => (
                                    <option key={other.id} value={other.id}>
                                      {other.display_name} (enrolled)
                                    </option>
                                  ))}
                                </select>
                              </label>
                              <label className="text-xs font-medium text-ink/70">
                                Employee ID
                                <input
                                  value={edit.employee_id ?? ""}
                                  disabled={person.skipped}
                                  onChange={(event) =>
                                    updateEnrollmentDraft(person.folder, {
                                      employee_id: event.target.value || null,
                                    })
                                  }
                                  className={inputClass}
                                />
                              </label>
                              <label className="text-xs font-medium text-ink/70">
                                Email (optional)
                                <input
                                  type="email"
                                  value={edit.email ?? ""}
                                  disabled={person.skipped}
                                  onChange={(event) =>
                                    updateEnrollmentDraft(person.folder, { email: event.target.value || null })
                                  }
                                  className={inputClass}
                                />
                              </label>
                              <label className="text-xs font-medium text-ink/70">
                                Employment status
                                <select
                                  value={edit.status ?? person.status}
                                  disabled={person.skipped}
                                  onChange={(event) =>
                                    updateEnrollmentDraft(person.folder, {
                                      status: event.target.value as FacePersonStatus,
                                    })
                                  }
                                  className={inputClass}
                                >
                                  <option value="active">Active</option>
                                  <option value="former">Former</option>
                                  <option value="opted_out">Opted out</option>
                                </select>
                              </label>
                            </div>

                            {person.photos.length > 0 && (
                              <ul className="mt-4 grid gap-2 sm:grid-cols-2">
                                {person.photos.map((photo) => {
                                  const excluded = edit.exclude_photos?.includes(photo.relative_path) ?? false;
                                  return (
                                    <li
                                      key={photo.id}
                                      className="flex gap-3 rounded-md border border-rule-grey/30 bg-sand-light/50 p-2.5"
                                    >
                                      {photo.crop_id && (
                                        <Image
                                          src={facesApi.cropUrl(photo.crop_id)}
                                          alt={`Face crop for ${person.display_name}`}
                                          width={64}
                                          height={64}
                                          unoptimized
                                          className="size-16 shrink-0 rounded border border-rule-grey/35 object-cover"
                                        />
                                      )}
                                      <div className="min-w-0 flex-1">
                                        <p className="truncate font-mono text-xs font-medium text-ink">
                                          {photo.relative_path}
                                        </p>
                                        <p className="mt-1 text-xs text-ink/70">
                                          {statusLabels[photo.status] ?? photo.status}
                                        </p>
                                        <p className="mt-1 font-mono text-[11px] text-ink/55 tabular-nums">
                                          {photo.face_count} face{photo.face_count === 1 ? "" : "s"}
                                          {photo.face_size ? `, ${photo.face_size}px` : ""}
                                          {photo.sharpness !== null ? `, sharpness ${photo.sharpness}` : ""}
                                          {photo.detector_score !== null ? `, confidence ${photo.detector_score}` : ""}
                                        </p>
                                      </div>
                                      <label className="flex shrink-0 items-start gap-1.5 text-xs text-ink/70">
                                        <input
                                          type="checkbox"
                                          checked={excluded}
                                          disabled={person.skipped}
                                          onChange={(event) => {
                                            const values = new Set(edit.exclude_photos ?? []);
                                            if (event.target.checked) values.add(photo.relative_path);
                                            else values.delete(photo.relative_path);
                                            updateEnrollmentDraft(person.folder, { exclude_photos: [...values] });
                                          }}
                                          className="mt-0.5 size-3.5 accent-brick"
                                        />
                                        Exclude
                                      </label>
                                    </li>
                                  );
                                })}
                              </ul>
                            )}
                          </article>
                        );
                      })}
                    </div>
                  )}

                  <Button type="button" disabled={busy || selectedCount === 0} onClick={() => void applyEnrollment()}>
                    {busy ? "Enrolling…" : `Enroll all (${selectedCount})`}
                  </Button>
                </div>
              )}

              {job?.state === "applied" && job.apply_result && (
                <p className="font-mono text-xs text-ink/65 tabular-nums">
                  {job.apply_result.people_created} new people, {job.apply_result.photos_stored} reference photos
                  stored, {job.apply_result.photos_skipped} photos not stored
                </p>
              )}
            </div>
          </section>

          <section className="overflow-hidden rounded-lg border border-rule-grey/45 bg-white">
            <div className="border-b border-rule-grey/35 bg-sand-light/45 px-5 py-4">
              <h2 className="text-sm font-semibold text-ink">Media scan</h2>
              <p className="mt-1 text-xs leading-5 text-ink/60">
                Scans only completed image and video files in the read-only DigUp index. The face worker pauses while
                the web indexing owner is active.
              </p>
            </div>
            <div className="space-y-4 px-5 py-4">
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="small" disabled={busy || scanRunning} onClick={() => void startMediaScan()}>
                  Scan newly indexed media
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="small"
                  disabled={busy || scanRunning}
                  onClick={() => void startMediaScan({ rescan_all: true })}
                >
                  Rescan all media
                </Button>
                {scanRunning && (
                  <Button type="button" variant="outline" size="small" disabled={busy} onClick={() => void stopMediaScan()}>
                    Stop scan
                  </Button>
                )}
              </div>

              {scanStatus && (
                <div aria-live="polite" className="rounded-md border border-rule-grey/35 bg-sand-light/40 px-4 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-medium text-ink">
                      {scanStatus.state === "queued"
                        ? "Media scan queued"
                        : scanStatus.state === "scanning"
                          ? "Scanning indexed media"
                          : scanStatus.state === "stopping"
                            ? "Stopping media scan"
                            : scanStatus.state === "paused"
                              ? "Media scan paused"
                              : scanStatus.state === "completed"
                                ? "Media scan complete"
                                : scanStatus.state === "stopped"
                                  ? "Media scan stopped"
                                  : scanStatus.state === "failed"
                                    ? "Media scan failed"
                                    : "Media scan idle"}
                    </p>
                    <p className="font-mono text-xs text-ink/65 tabular-nums">
                      {scanStatus.done.toLocaleString("en-US")} of {scanStatus.total.toLocaleString("en-US")} files,{" "}
                      {scanStatus.detections.toLocaleString("en-US")} review matches,{" "}
                      {scanStatus.errors.toLocaleString("en-US")} errors
                    </p>
                  </div>
                  {scanRunning && (
                    <div
                      className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-sand-deep"
                      role="progressbar"
                      aria-label="Media scan progress"
                      aria-valuemin={0}
                      aria-valuemax={scanStatus.total || 1}
                      aria-valuenow={scanStatus.done}
                    >
                      <div
                        className="h-full w-full origin-left bg-brick transition-transform duration-200 motion-reduce:transition-none"
                        style={{ transform: `scaleX(${scanFraction})` }}
                      />
                    </div>
                  )}
                  {scanStatus.state === "scanning" && scanStatus.priority_lowered === false && (
                    <p className="mt-2 text-xs text-amber-900">Running at normal priority</p>
                  )}
                  {scanStatus.message && (
                    <p role="status" className="mt-2 text-xs text-amber-900">
                      {scanStatus.message}
                    </p>
                  )}
                </div>
              )}
            </div>
          </section>

          <section className="overflow-hidden rounded-lg border border-rule-grey/45 bg-white">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-rule-grey/35 bg-sand-light/45 px-5 py-4">
              <div>
                <h2 className="text-sm font-semibold text-ink">People and consent register</h2>
                <p className="mt-1 text-xs leading-5 text-ink/60">
                  Only admins can view or edit this register. Opting out purges reference crops, embeddings and
                  detections.
                </p>
              </div>
              <span className="font-mono text-xs font-medium text-ink/65 tabular-nums">
                {people.length.toLocaleString("en-US")} enrolled
              </span>
            </div>

            <div className="space-y-5 px-5 py-4">
              <div className="space-y-2 border-b border-rule-grey/30 pb-5">
                <label className="block text-xs font-medium text-ink/70">
                  Employee notice text
                  <textarea
                    value={noticeText}
                    maxLength={5000}
                    rows={3}
                    disabled={busy}
                    onChange={(event) => setNoticeText(event.target.value)}
                    className="mt-1.5 w-full rounded-md border border-rule-grey/55 bg-white p-2.5 text-sm text-ink outline-none transition-colors focus:border-brick focus:ring-2 focus:ring-brick/15"
                  />
                </label>
                <Button type="button" variant="outline" size="small" disabled={busy} onClick={() => void saveNotice()}>
                  Save notice text
                </Button>
              </div>

              {loading && <p className="text-sm text-ink/60">Loading people…</p>}
              {!loading && people.length === 0 && <p className="text-sm text-ink/60">No people have been enrolled.</p>}

              {people.length > 0 && (
                <div className="divide-y divide-rule-grey/35 overflow-hidden rounded-md border border-rule-grey/40 bg-white">
                  {people.map((person) => {
                    const draft = personDrafts[person.id] ?? personDraft(person);
                    const badge = personStatusMeta[person.status];
                    return (
                      <article key={person.id} className="p-4">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="flex flex-wrap items-center gap-2.5">
                            <h3 className="text-sm font-semibold text-ink">{person.display_name}</h3>
                            <span className={`rounded border px-2 py-0.5 text-xs font-medium ${badge.tone}`}>
                              {badge.label}
                            </span>
                            <span className="font-mono text-xs text-ink/55 tabular-nums">
                              {person.reference_count} reference photo{person.reference_count === 1 ? "" : "s"}
                            </span>
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              size="small"
                              disabled={busy || scanRunning}
                              onClick={() => void startMediaScan({ person_id: person.id })}
                            >
                              Rescan appearances
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="small"
                              disabled={busy}
                              onClick={() => void savePerson(person)}
                            >
                              Save person
                            </Button>
                          </div>
                        </div>

                        <div className="mt-4 grid gap-3 sm:grid-cols-2">
                          <label className="text-xs font-medium text-ink/70">
                            Name
                            <input
                              value={draft.display_name}
                              disabled={busy}
                              onChange={(event) => updatePersonDraft(person.id, { display_name: event.target.value })}
                              className={inputClass}
                            />
                          </label>
                          <label className="text-xs font-medium text-ink/70">
                            Status
                            <select
                              value={draft.status}
                              disabled={busy}
                              onChange={(event) =>
                                updatePersonDraft(person.id, { status: event.target.value as FacePersonStatus })
                              }
                              className={inputClass}
                            >
                              <option value="active">Active</option>
                              <option value="former">Former</option>
                              <option value="opted_out">Opted out</option>
                            </select>
                          </label>
                          <label className="text-xs font-medium text-ink/70">
                            Employee ID
                            <input
                              value={draft.employee_id}
                              disabled={busy}
                              onChange={(event) => updatePersonDraft(person.id, { employee_id: event.target.value })}
                              className={inputClass}
                            />
                          </label>
                          <label className="text-xs font-medium text-ink/70">
                            Email
                            <input
                              type="email"
                              value={draft.email}
                              disabled={busy}
                              onChange={(event) => updatePersonDraft(person.id, { email: event.target.value })}
                              className={inputClass}
                            />
                          </label>
                          <label className="text-xs font-medium text-ink/70">
                            Consent or legal basis
                            <select
                              value={draft.consent_state}
                              disabled={busy}
                              onChange={(event) =>
                                updatePersonDraft(person.id, {
                                  consent_state: event.target.value as FaceConsentState,
                                })
                              }
                              className={inputClass}
                            >
                              <option value="unknown">Unknown</option>
                              <option value="pending">Pending</option>
                              <option value="consented">Consent recorded</option>
                              <option value="lawful_basis">Legal basis recorded</option>
                              <option value="opted_out">Opted out</option>
                            </select>
                          </label>
                          <label className="text-xs font-medium text-ink/70">
                            Consent / legal-basis date
                            <input
                              type="date"
                              value={draft.consent_date}
                              disabled={busy}
                              onChange={(event) => updatePersonDraft(person.id, { consent_date: event.target.value })}
                              className={`${inputClass} tabular-nums`}
                            />
                          </label>
                          <label className="text-xs font-medium text-ink/70">
                            Notice version
                            <input
                              value={draft.notice_version}
                              disabled={busy}
                              onChange={(event) => updatePersonDraft(person.id, { notice_version: event.target.value })}
                              className={inputClass}
                            />
                          </label>
                          {draft.consent_state === "lawful_basis" && (
                            <label className="text-xs font-medium text-ink/70 sm:col-span-2">
                              Legal-basis note
                              <textarea
                                value={draft.consent_basis_note}
                                maxLength={500}
                                disabled={busy}
                                onChange={(event) =>
                                  updatePersonDraft(person.id, { consent_basis_note: event.target.value })
                                }
                                className="mt-1 w-full rounded-md border border-rule-grey/55 bg-white p-2.5 text-sm text-ink outline-none transition-colors focus:border-brick focus:ring-2 focus:ring-brick/15"
                              />
                            </label>
                          )}
                        </div>

                        <div className="mt-4 border-t border-rule-grey/25 pt-3">
                          {deleteTarget === person.id ? (
                            <div className="rounded-md border border-brick/30 bg-brick/5 p-3">
                              <p className="text-xs text-brick">
                                Type <strong>DELETE {person.display_name}</strong> to remove this person, all reference
                                biometrics, and detections.
                              </p>
                              <div className="mt-2 flex flex-wrap gap-2">
                                <input
                                  value={confirmation}
                                  onChange={(event) => setConfirmation(event.target.value)}
                                  aria-label={`Type DELETE ${person.display_name}`}
                                  className="h-9 min-w-[220px] rounded-md border border-rule-grey/55 bg-white px-2.5 text-sm text-ink outline-none focus:border-brick focus:ring-2 focus:ring-brick/15"
                                />
                                <Button
                                  type="button"
                                  size="small"
                                  disabled={busy || confirmation !== `DELETE ${person.display_name}`}
                                  onClick={() => void deletePerson(person)}
                                >
                                  Confirm deletion
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="small"
                                  disabled={busy}
                                  onClick={() => {
                                    setDeleteTarget(null);
                                    setConfirmation("");
                                  }}
                                >
                                  Cancel
                                </Button>
                              </div>
                            </div>
                          ) : (
                            <Button
                              type="button"
                              variant="outline"
                              size="small"
                              disabled={busy}
                              onClick={() => {
                                setDeleteTarget(person.id);
                                setConfirmation("");
                              }}
                            >
                              Delete person…
                            </Button>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        </>
      ) : (
        <section role="status" className="rounded-lg border border-amber-800/25 bg-amber-50 p-4 text-sm text-amber-950">
          {loading
            ? "Checking face feature status…"
            : "Face matching is disabled. The biometric-data purge has been applied; DigUp text search remains available."}
        </section>
      )}

      <section className="overflow-hidden rounded-lg border border-rule-grey/45 bg-white">
        <div className="border-b border-rule-grey/35 bg-sand-light/45 px-5 py-4">
          <h2 className="text-sm font-semibold text-ink">Privacy, retention and audit</h2>
          <p className="mt-1 text-xs leading-5 text-ink/60">
            Retention purges are permanent and recorded. Dates are measured from former-status or review-detection
            creation.
          </p>
        </div>

        <div className="space-y-5 px-5 py-4">
          {faceEnabled && (
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-xs font-medium text-ink/70">
                Former-person retention (days)
                <input
                  type="number"
                  min={1}
                  max={3650}
                  value={retentionFormerDays}
                  disabled={busy}
                  onChange={(event) => setRetentionFormerDays(event.target.value)}
                  className={`${inputClass} font-mono tabular-nums`}
                />
              </label>
              <label className="text-xs font-medium text-ink/70">
                Review-detection retention (days)
                <input
                  type="number"
                  min={1}
                  max={3650}
                  value={retentionReviewDays}
                  disabled={busy}
                  onChange={(event) => setRetentionReviewDays(event.target.value)}
                  className={`${inputClass} font-mono tabular-nums`}
                />
              </label>
              <div className="flex flex-wrap gap-2 sm:col-span-2">
                <Button type="button" variant="outline" size="small" disabled={busy} onClick={() => void saveRetention()}>
                  Save retention policy
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="small"
                  disabled={busy || (!retention?.former_employee_days && !retention?.review_detection_days)}
                  onClick={() => void purgeRetainedData()}
                >
                  Run purge now
                </Button>
              </div>
              {retention?.last_run && (
                <p className="font-mono text-xs text-ink/60 tabular-nums sm:col-span-2">
                  Last purge: {retention.last_run.former_people_purged} former people and{" "}
                  {retention.last_run.review_detections_purged} review detections (
                  {new Date(retention.last_run.completed_at).toLocaleString()})
                </p>
              )}
              {retention?.last_error && (
                <p role="alert" className="text-xs text-brick sm:col-span-2">
                  {retention.last_error}
                </p>
              )}
            </div>
          )}

          {faceEnabled && (
            <div className="rounded-md border border-brick/35 bg-brick/5 p-4">
              <h3 className="text-xs font-semibold text-brick">Emergency kill switch</h3>
              <p className="mt-1 text-xs leading-5 text-ink/75">
                Permanently delete all face records and disable this feature. This does not alter DigUp’s media index or
                source files.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <input
                  value={killConfirmation}
                  maxLength={64}
                  disabled={busy}
                  onChange={(event) => setKillConfirmation(event.target.value)}
                  aria-label="Type PURGE ALL FACE DATA"
                  placeholder="Type PURGE ALL FACE DATA"
                  className="h-10 min-w-[240px] rounded-md border border-rule-grey/60 bg-white px-3 font-mono text-sm text-ink outline-none focus:border-brick focus:ring-2 focus:ring-brick/15"
                />
                <Button
                  type="button"
                  size="small"
                  disabled={busy || killConfirmation !== "PURGE ALL FACE DATA"}
                  onClick={() => void activateKillSwitch()}
                >
                  Purge all face data
                </Button>
              </div>
            </div>
          )}

          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-ink">Admin audit events</h3>
              <Button type="button" variant="ghost" size="small" disabled={busy} onClick={() => void refreshAudit()}>
                Refresh
              </Button>
            </div>
            {auditEvents.length === 0 ? (
              <p className="text-xs text-ink/60">No audit events.</p>
            ) : (
              <div className="max-h-64 overflow-auto rounded-md border border-rule-grey/35">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="sticky top-0 bg-sand-light">
                    <tr className="border-b border-rule-grey/35 text-ink/65">
                      <th className="px-3 py-2 font-medium">Action</th>
                      <th className="px-3 py-2 font-medium">Actor</th>
                      <th className="px-3 py-2 font-medium">Person record</th>
                      <th className="px-3 py-2 text-right font-medium">Timestamp</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-rule-grey/25 bg-white">
                    {auditEvents.map((event, index) => (
                      <tr key={`${event.request_id ?? event.action}-${event.created_at}-${index}`} className="hover:bg-sand-light/40">
                        <td className="px-3 py-2 font-mono font-medium text-ink">{event.action}</td>
                        <td className="px-3 py-2 font-mono text-ink/70">{event.actor_user_id}</td>
                        <td className="px-3 py-2 font-mono text-ink/60">{event.target_person_id ?? "—"}</td>
                        <td className="px-3 py-2 text-right font-mono text-ink/65 tabular-nums">
                          {new Date(event.created_at).toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
