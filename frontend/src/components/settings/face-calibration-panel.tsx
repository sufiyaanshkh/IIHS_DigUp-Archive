"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { facesApi, type FaceCalibrationStatus } from "@/lib/faces-api";

function percentage(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

export function FaceCalibrationPanel() {
  const [status, setStatus] = useState<FaceCalibrationStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    facesApi.calibration()
      .then((result) => {
        if (!active) return;
        setStatus(result);
        setError(null);
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : "Calibration status could not be loaded.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, []);

  async function runCalibration() {
    setBusy(true);
    setError(null);
    try {
      setStatus(await facesApi.runCalibration());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Calibration could not be completed.");
    } finally {
      setBusy(false);
    }
  }

  async function toggleAutoAccept(enabled: boolean) {
    setBusy(true);
    setError(null);
    try {
      setStatus(await facesApi.setAutoAccept(enabled));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Auto-accept could not be updated.");
    } finally {
      setBusy(false);
    }
  }

  const calibration = status?.calibration;
  return <section className="overflow-hidden rounded-lg border border-rule-grey/45 bg-white">
    <div className="border-b border-rule-grey/35 px-4 py-3 sm:px-5">
      <h2 className="text-sm font-semibold text-ink">Review calibration</h2>
      <p className="mt-1 text-xs leading-5 text-ink/55">
        Calibration uses only human-reviewed detections for the current model and pipeline. Image and video are the operational groups; no demographic grouping is collected.
      </p>
    </div>
    <div className="space-y-3 px-4 py-4 sm:px-5">
      {error ? <p role="alert" className="text-sm text-brick">{error}</p> : null}
      {loading ? <p role="status" className="text-sm text-ink/55">Loading calibration…</p> : null}
      {!loading && !calibration ? <p className="text-sm text-ink/55">No calibration has been completed for this model and pipeline.</p> : null}
      {calibration && !status?.valid_for_current_pipeline
        ? <p role="status" className="text-sm text-amber-900">The saved calibration is stale. Review and label detections for the current model and recalibrate before enabling auto-accept.</p>
        : null}
      {calibration ? <>
        <p className="text-xs text-ink/60">
          {calibration.validation_count} reviewed examples · {calibration.positives} confirmed · {calibration.negatives} rejected
        </p>
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="rounded-md bg-sand-light p-3 text-xs">
            <p className="font-medium text-ink">Overall</p>
            <p className="mt-1 text-ink/65">Precision {percentage(calibration.metrics.overall.precision)}</p>
            <p className="text-ink/65">Recall {percentage(calibration.metrics.overall.recall)}</p>
          </div>
          {calibration.metrics.by_group.map((group) => <div key={group.group} className="rounded-md bg-sand-light p-3 text-xs">
            <p className="font-medium capitalize text-ink">{group.group}</p>
            <p className="mt-1 text-ink/65">Precision {percentage(group.precision)}</p>
            <p className="text-ink/65">Recall {percentage(group.recall)}</p>
          </div>)}
        </div>
        {calibration.metrics.by_person.length ? <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead><tr className="border-b border-rule-grey/35 text-ink/55">
              <th className="py-2 pr-3 font-medium">Person</th><th className="py-2 pr-3 font-medium">Precision</th><th className="py-2 pr-3 font-medium">Recall</th><th className="py-2 font-medium">Reviewed</th>
            </tr></thead>
            <tbody>{calibration.metrics.by_person.map((person) => <tr key={person.person_id} className="border-b border-rule-grey/20">
              <td className="py-2 pr-3 text-ink">{person.display_name}</td>
              <td className="py-2 pr-3 text-ink/65">{percentage(person.precision)}</td>
              <td className="py-2 pr-3 text-ink/65">{percentage(person.recall)}</td>
              <td className="py-2 text-ink/65">{person.positive_count + person.negative_count}</td>
            </tr>)}</tbody>
          </table>
        </div> : null}
      </> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="small" disabled={busy || loading} onClick={() => void runCalibration()}>
          {busy ? "Working…" : "Run calibration"}
        </Button>
        {calibration ? <Button type="button" variant="outline" size="small"
          disabled={busy || !status?.can_enable_auto_accept}
          onClick={() => void toggleAutoAccept(!calibration.auto_accept_enabled)}>
          {calibration.auto_accept_enabled ? "Disable auto-accept" : "Enable auto-accept"}
        </Button> : null}
      </div>
      <p className="text-xs text-ink/55">
        Auto-accept remains off after calibration and is blocked until at least 20 reviewed examples include five confirmed and five rejected labels. Recalibrate after model or pipeline changes.
      </p>
    </div>
  </section>;
}
