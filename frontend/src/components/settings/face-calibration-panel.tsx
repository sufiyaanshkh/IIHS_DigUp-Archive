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
    facesApi
      .calibration()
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
    return () => {
      active = false;
    };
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
  return (
    <section className="overflow-hidden rounded-lg border border-rule-grey/45 bg-white">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-rule-grey/35 bg-sand-light/45 px-5 py-4">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-ink">Review calibration</h2>
          <p className="mt-1 text-xs leading-5 text-ink/60">
            Calibration uses only human-reviewed detections for the current model and pipeline. Image and video are the
            operational groups; no demographic grouping is collected.
          </p>
        </div>
        {calibration ? (
          <span
            className={`shrink-0 rounded-md border px-2.5 py-1 text-xs font-medium ${
              calibration.auto_accept_enabled
                ? "border-emerald-800/20 bg-emerald-50/80 text-emerald-900"
                : "border-rule-grey/45 bg-white text-ink/70"
            }`}
          >
            {calibration.auto_accept_enabled ? "Auto-accept on" : "Auto-accept off"}
          </span>
        ) : null}
      </div>

      <div className="space-y-4 px-5 py-4">
        {error ? (
          <p role="alert" className="rounded-md border border-brick/30 bg-brick/5 px-3 py-2 text-xs text-brick">
            {error}
          </p>
        ) : null}
        {loading ? (
          <p role="status" className="text-sm text-ink/60">
            Loading calibration…
          </p>
        ) : null}
        {!loading && !calibration ? (
          <p className="text-sm text-ink/60">No calibration has been completed for this model and pipeline.</p>
        ) : null}
        {calibration && !status?.valid_for_current_pipeline ? (
          <p role="status" className="rounded-md border border-amber-800/25 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-950">
            The saved calibration is stale. Review and label detections for the current model and recalibrate before
            enabling auto-accept.
          </p>
        ) : null}

        {calibration ? (
          <>
            <p className="font-mono text-xs text-ink/65 tabular-nums">
              {calibration.validation_count.toLocaleString("en-US")} reviewed examples,{" "}
              {calibration.positives.toLocaleString("en-US")} confirmed,{" "}
              {calibration.negatives.toLocaleString("en-US")} rejected
            </p>

            <div className="grid divide-y divide-rule-grey/30 overflow-hidden rounded-md border border-rule-grey/40 bg-sand-light/45 sm:grid-cols-3 sm:divide-x sm:divide-y-0">
              <div className="p-4">
                <p className="text-xs font-medium text-ink/70">Overall</p>
                <dl className="mt-2 space-y-1 text-xs">
                  <div className="flex items-baseline justify-between gap-2">
                    <dt className="text-ink/55">Precision</dt>
                    <dd className="font-mono text-sm font-semibold text-ink tabular-nums">
                      {percentage(calibration.metrics.overall.precision)}
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-2">
                    <dt className="text-ink/55">Recall</dt>
                    <dd className="font-mono text-sm font-semibold text-ink tabular-nums">
                      {percentage(calibration.metrics.overall.recall)}
                    </dd>
                  </div>
                </dl>
              </div>

              {calibration.metrics.by_group.map((group) => (
                <div key={group.group} className="p-4">
                  <p className="text-xs font-medium capitalize text-ink/70">{group.group}</p>
                  <dl className="mt-2 space-y-1 text-xs">
                    <div className="flex items-baseline justify-between gap-2">
                      <dt className="text-ink/55">Precision</dt>
                      <dd className="font-mono text-sm font-semibold text-ink tabular-nums">
                        {percentage(group.precision)}
                      </dd>
                    </div>
                    <div className="flex items-baseline justify-between gap-2">
                      <dt className="text-ink/55">Recall</dt>
                      <dd className="font-mono text-sm font-semibold text-ink tabular-nums">
                        {percentage(group.recall)}
                      </dd>
                    </div>
                  </dl>
                </div>
              ))}
            </div>

            {calibration.metrics.by_person.length ? (
              <div className="overflow-x-auto rounded-md border border-rule-grey/35">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-rule-grey/35 bg-sand-light/60 text-ink/65">
                      <th className="px-3 py-2 font-medium">Person</th>
                      <th className="px-3 py-2 text-right font-medium">Precision</th>
                      <th className="px-3 py-2 text-right font-medium">Recall</th>
                      <th className="px-3 py-2 text-right font-medium">Reviewed</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-rule-grey/25 bg-white">
                    {calibration.metrics.by_person.map((person) => (
                      <tr key={person.person_id} className="hover:bg-sand-light/40">
                        <td className="px-3 py-2 font-medium text-ink">{person.display_name}</td>
                        <td className="px-3 py-2 text-right font-mono text-ink/75 tabular-nums">
                          {percentage(person.precision)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-ink/75 tabular-nums">
                          {percentage(person.recall)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-ink/75 tabular-nums">
                          {(person.positive_count + person.negative_count).toLocaleString("en-US")}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </>
        ) : null}

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button type="button" size="small" disabled={busy || loading} onClick={() => void runCalibration()}>
            {busy ? "Working…" : "Run calibration"}
          </Button>
          {calibration ? (
            <Button
              type="button"
              variant="outline"
              size="small"
              disabled={busy || !status?.can_enable_auto_accept}
              onClick={() => void toggleAutoAccept(!calibration.auto_accept_enabled)}
            >
              {calibration.auto_accept_enabled ? "Disable auto-accept" : "Enable auto-accept"}
            </Button>
          ) : null}
        </div>
        <p className="text-xs leading-5 text-ink/55">
          Auto-accept remains off after calibration and is blocked until at least 20 reviewed examples include five
          confirmed and five rejected labels. Recalibrate after model or pipeline changes.
        </p>
      </div>
    </section>
  );
}
