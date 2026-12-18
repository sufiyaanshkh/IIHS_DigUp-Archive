"use client";

import { useRef, useState } from "react";
import { FolderUp, Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ArchiveApiError, archiveApi } from "@/lib/archive-api";

const FATAL_UPLOAD_STATUSES = new Set([401, 403, 429, 500, 507]);

type SelectedUpload = {
  file: File;
  relativePath: string;
};

function defaultFolderName(): string {
  return `Upload_${new Date().toISOString().slice(0, 10)}`;
}

export function UploadButtonAndDialog() {
  const [open, setOpen] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [files, setFiles] = useState<SelectedUpload[]>([]);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0, skipped: 0 });
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const filesInputRef = useRef<HTMLInputElement>(null);

  function collectFiles(fileList: FileList | null, fromFolder: boolean) {
    if (!fileList || fileList.length === 0) return;
    const next: SelectedUpload[] = [];
    let inferredFolder = "";
    for (const file of Array.from(fileList)) {
      if (file.name.startsWith(".")) continue;
      const rawRel = fromFolder && file.webkitRelativePath ? file.webkitRelativePath : file.name;
      const parts = rawRel.split("/").filter((part) => part && part !== "." && part !== "..");
      if (!parts.length || parts.some((part) => part.startsWith("."))) continue;
      if (fromFolder && parts.length > 1) {
        if (!inferredFolder) inferredFolder = parts[0];
        next.push({ file, relativePath: parts.slice(1).join("/") });
      } else {
        next.push({ file, relativePath: parts.join("/") });
      }
    }
    setFiles(next);
    if (inferredFolder && !folderName.trim()) {
      setFolderName(inferredFolder);
    }
    setError(null);
    setNotice(null);
  }

  async function startUpload() {
    if (!files.length || uploading) return;
    setUploading(true);
    setError(null);
    setNotice(null);
    const targetFolder = folderName.trim() || defaultFolderName();
    let uploadedCount = 0;
    let skippedCount = 0;
    let fatalError: string | null = null;
    let finalFolder = `Uploads/${targetFolder}`;
    setProgress({ done: 0, total: files.length, skipped: 0 });

    for (let i = 0; i < files.length; i += 1) {
      const item = files[i];
      try {
        const res = await archiveApi.uploadFile({
          folder: targetFolder,
          relativePath: item.relativePath,
          file: item.file,
          triggerIndex: false,
        });
        uploadedCount += 1;
        finalFolder = res.target_folder;
      } catch (reason) {
        if (reason instanceof ArchiveApiError && (FATAL_UPLOAD_STATUSES.has(reason.status) || reason.status >= 500)) {
          fatalError = reason.message || `Upload failed (${reason.status}).`;
          break;
        }
        skippedCount += 1;
      }
      setProgress({ done: i + 1, total: files.length, skipped: skippedCount });
    }

    let indexTriggerFailed = false;
    if (uploadedCount > 0) {
      try {
        await archiveApi.startIndexing();
      } catch {
        indexTriggerFailed = true;
      }
    }

    setUploading(false);
    if (fatalError) {
      setError(
        uploadedCount > 0
          ? `Upload stopped: ${fatalError} (${uploadedCount} ${uploadedCount === 1 ? "file" : "files"} uploaded before the error).`
          : fatalError,
      );
      if (uploadedCount > 0) {
        setNotice(
          indexTriggerFailed
            ? `Uploaded ${uploadedCount} ${uploadedCount === 1 ? "file" : "files"} into ${finalFolder}, but automatic indexing could not be started.`
            : `Uploaded ${uploadedCount} ${uploadedCount === 1 ? "file" : "files"} into ${finalFolder}. Indexing and face recognition will run automatically.`,
        );
      }
    } else if (uploadedCount > 0) {
      setFiles([]);
      setNotice(
        indexTriggerFailed
          ? `Uploaded ${uploadedCount} ${uploadedCount === 1 ? "file" : "files"} into ${finalFolder}${skippedCount ? ` (${skippedCount} skipped)` : ""}, but automatic indexing could not be started.`
          : `Uploaded ${uploadedCount} ${uploadedCount === 1 ? "file" : "files"} into ${finalFolder}${skippedCount ? ` (${skippedCount} skipped)` : ""}. Indexing and face recognition will run automatically.`,
      );
    } else {
      setError("No files could be uploaded. Check that an archive folder is online and file types are supported.");
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOpen(true);
          setError(null);
          setNotice(null);
        }}
        className="ml-auto my-1.5 inline-flex h-8 items-center gap-1.5 rounded-md border border-brick/35 bg-warm-sand/80 px-3 text-xs font-medium text-brick transition-colors hover:bg-warm-sand focus-visible:outline-2 focus-visible:outline-brick"
      >
        <Upload aria-hidden="true" className="size-3.5" strokeWidth={1.9} />
        <span>Upload folder / files</span>
      </button>

      {open ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Upload folder or files to the archive"
          className="fixed inset-0 z-50 grid place-items-center bg-ink/40 p-4"
        >
          <div className="w-full max-w-lg rounded-xl border border-rule-grey/60 bg-white p-5 shadow-[0_20px_60px_rgba(34,34,34,0.18)]">
            <div className="flex items-start justify-between gap-3 border-b border-rule-grey/35 pb-3.5">
              <div>
                <h2 className="font-serif text-lg font-normal tracking-[-0.02em] text-ink">Upload to IIHS Media Archive</h2>
                <p className="mt-1 text-xs leading-5 text-ink/65">
                  Select a folder or files from your device. Uploaded media is saved to the archive and indexed automatically.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close upload dialog"
                disabled={uploading}
                onClick={() => setOpen(false)}
                className="grid size-8 shrink-0 place-items-center rounded-md text-ink/60 transition-colors hover:bg-sand-light hover:text-ink focus-visible:outline-2 focus-visible:outline-brick disabled:opacity-40"
              >
                <X aria-hidden="true" className="size-4" />
              </button>
            </div>

            <div className="mt-4 space-y-4">
              {error ? <p role="alert" className="rounded-md border border-brick/30 bg-brick/[0.06] px-3 py-2 text-xs leading-5 text-brick">{error}</p> : null}
              {notice ? <p role="status" className="rounded-md border border-emerald-700/25 bg-emerald-50/80 px-3 py-2 text-xs leading-5 text-emerald-900">{notice}</p> : null}

              <label className="block text-xs font-medium text-ink/75">
                Folder / Event name
                <input
                  type="text"
                  value={folderName}
                  disabled={uploading}
                  onChange={(event) => setFolderName(event.target.value)}
                  placeholder="e.g. Urban Arc 2026"
                  className="mt-1.5 h-10 w-full rounded-md border border-rule-grey/55 bg-sand-light/40 px-3 text-sm text-ink outline-none transition-colors focus:border-brick focus:bg-white focus:ring-2 focus:ring-brick/12"
                />
              </label>

              <div className="rounded-lg border border-dashed border-rule-grey/60 bg-sand-light/45 p-3.5">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    ref={folderInputRef}
                    type="file"
                    multiple
                    // @ts-expect-error webkitdirectory is supported by Chrome, Safari, and Edge for folder uploads
                    webkitdirectory=""
                    directory=""
                    className="hidden"
                    onChange={(event) => {
                      collectFiles(event.target.files, true);
                      event.target.value = "";
                    }}
                  />
                  <input
                    ref={filesInputRef}
                    type="file"
                    multiple
                    className="hidden"
                    onChange={(event) => {
                      collectFiles(event.target.files, false);
                      event.target.value = "";
                    }}
                  />
                  <Button
                    type="button"
                    size="small"
                    variant="outline"
                    className="h-9"
                    disabled={uploading}
                    onClick={() => folderInputRef.current?.click()}
                  >
                    <FolderUp aria-hidden="true" className="size-3.5 text-brick" />
                    Choose folder
                  </Button>
                  <Button
                    type="button"
                    size="small"
                    variant="outline"
                    className="h-9"
                    disabled={uploading}
                    onClick={() => filesInputRef.current?.click()}
                  >
                    <Upload aria-hidden="true" className="size-3.5 text-brick" />
                    Choose files
                  </Button>
                  {files.length > 0 ? (
                    <span className="ml-auto font-mono text-xs tabular-nums text-ink/75">
                      {files.length} {files.length === 1 ? "file" : "files"} ready
                    </span>
                  ) : null}
                </div>
              </div>

              {uploading ? (
                <div aria-live="polite" className="space-y-1.5">
                  <div className="h-2 overflow-hidden rounded-full bg-sand-deep/60">
                    <div
                      className="h-full origin-left bg-brick transition-transform motion-reduce:transition-none"
                      style={{
                        transform: `scaleX(${progress.total ? Math.min(1, progress.done / progress.total) : 0.1})`,
                      }}
                    />
                  </div>
                  <p className="font-mono text-xs tabular-nums text-ink/65">
                    Uploading {progress.done} of {progress.total} files…
                  </p>
                </div>
              ) : null}

              <div className="flex items-center justify-end gap-2 border-t border-rule-grey/35 pt-3.5">
                <Button type="button" variant="outline" size="small" className="h-9" disabled={uploading} onClick={() => setOpen(false)}>
                  Close
                </Button>
                <Button type="button" size="small" className="h-9" disabled={uploading || files.length === 0} onClick={() => void startUpload()}>
                  {uploading ? "Uploading…" : `Upload ${files.length || ""} ${files.length === 1 ? "file" : "files"}`}
                </Button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
