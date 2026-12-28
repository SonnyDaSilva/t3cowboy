import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import { useGT, useMessages } from "gt-react";
import { CircleAlertIcon, ImageIcon, XIcon } from "lucide-react";

import { useAttachmentUploadProgress } from "../../hooks/useAttachmentUploadProgress";
import { useTheme } from "../../hooks/useTheme";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { useAttachmentUploadStore } from "../../lib/attachmentUploadQueue";
import { attachmentUploadFailureText } from "../../lib/attachmentUploadState";
import { cn } from "../../lib/utils";
import { ComposerImageThumbnail } from "../chat/ComposerImageThumbnail";
import { PierreEntryIcon } from "../chat/PierreEntryIcon";
import { Button } from "../ui/button";
import type { QuickAskAttachment } from "./useQuickAskDraft";

export function QuickAskAttachments({
  attachments,
  disabled,
  onRemove,
}: {
  readonly attachments: ReadonlyArray<QuickAskAttachment>;
  readonly disabled: boolean;
  readonly onRemove: (id: string) => void;
}) {
  return (
    <ul className="flex max-h-40 flex-wrap gap-2 overflow-y-auto px-1 pt-1 [-webkit-app-region:no-drag]">
      {attachments.map((attachment) => (
        <QuickAskAttachmentTile
          key={attachment.id}
          attachment={attachment}
          disabled={disabled}
          onRemove={onRemove}
        />
      ))}
    </ul>
  );
}

function QuickAskAttachmentTile({
  attachment,
  disabled,
  onRemove,
}: {
  readonly attachment: QuickAskAttachment;
  readonly disabled: boolean;
  readonly onRemove: (id: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const { resolvedTheme } = useTheme();
  const upload = useAttachmentUploadStore((state) => state.uploadsByImageId[attachment.id]);
  const progress = useAttachmentUploadProgress(attachment.id, upload);
  const failure = upload?.status === "failed" ? attachmentUploadFailureText(upload, m) : null;
  const removeLabel = gt`Remove ${{ name: attachment.name }}`;

  if (attachment.type === "image") {
    return (
      <li
        className={cn(
          "relative size-14 overflow-hidden rounded-lg border",
          failure === null ? "border-border" : "border-destructive",
        )}
      >
        <ComposerImageThumbnail
          file={attachment.file}
          alt={attachment.name}
          className="size-full object-cover"
          fallback={
            <span className="flex size-full items-center justify-center text-secondary-label">
              <ImageIcon aria-hidden className="size-4" />
            </span>
          }
        />
        {failure === null ? null : (
          <span
            role="img"
            aria-label={failure}
            className="pointer-events-none absolute inset-0 flex items-center justify-center bg-background/60 text-destructive"
          >
            <CircleAlertIcon className="size-4" />
          </span>
        )}
        {progress === null ? null : (
          <span className="pointer-events-none absolute inset-x-0 bottom-0 bg-background/85 text-center text-3xs">
            {progress}
          </span>
        )}
        <span className="absolute top-0.5 right-0.5 flex">
          <Button
            type="button"
            variant="media-close"
            size="icon-xs"
            aria-label={removeLabel}
            disabled={disabled}
            onClick={() => onRemove(attachment.id)}
          >
            <XIcon />
          </Button>
        </span>
      </li>
    );
  }
  return (
    <li
      className={cn(
        "flex h-14 max-w-60 min-w-0 items-center gap-2 rounded-lg border bg-foreground/5 pr-1 pl-2.5",
        failure === null ? "border-border" : "border-destructive",
      )}
    >
      <PierreEntryIcon pathValue={attachment.name} kind="file" theme={resolvedTheme} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-xs font-medium">{attachment.name}</span>
        <span
          className={cn(
            "truncate text-2xs",
            failure === null ? "text-secondary-label" : "text-destructive",
          )}
        >
          {failure ?? progress ?? formatAttachmentSize(attachment.sizeBytes, m, locale)}
        </span>
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={removeLabel}
        disabled={disabled}
        onClick={() => onRemove(attachment.id)}
      >
        <XIcon />
      </Button>
    </li>
  );
}
