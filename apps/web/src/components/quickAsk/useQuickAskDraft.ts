import {
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  type ChatAttachment,
  type EnvironmentId,
} from "@t3tools/contracts";
import { fileAttachmentTooLargeMessage } from "@t3tools/client-runtime/state/attachments";
import { msg, useMessages } from "gt-react";
import { useState } from "react";

import type { ComposerFileAttachment, ComposerImageAttachment } from "../../composerDraftStore";
import { readResizeImageAttachments } from "../../hooks/useResizeImageAttachments";
import type { MessageResolver } from "../../i18n/messages";
import {
  getUploadedAttachments,
  readAttachmentUpload,
  refreshExpiredAttachmentUploads,
  releaseAttachmentUpload,
  retryAttachmentUpload,
  startAttachmentUpload,
} from "../../lib/attachmentUploadQueue";
import { prepareImageForAttachment } from "../../lib/imageCompression";
import { randomUUID } from "../../lib/utils";
import {
  classifyComposerAttachmentFile,
  composerFileAttachmentMimeType,
  normalizeComposerImageFileMimeType,
} from "../chat/composerAttachmentFiles";

export type QuickAskAttachment = ComposerImageAttachment | ComposerFileAttachment;

type PreparedAttachment = { readonly attachment: QuickAskAttachment } | { readonly error: string };

async function prepareAttachment(
  file: File,
  maxFileBytes: number | null,
  m: MessageResolver,
): Promise<PreparedAttachment> {
  const kind = classifyComposerAttachmentFile(file);
  if (kind === "unsupported-image") {
    return {
      error: m(
        msg`'${{ name: file.name }}' is not a supported image type. Attach GIF, HEIC, HEIF, JPEG, PNG, or WebP images.`,
      ),
    };
  }
  if (kind === "image") {
    const prepared = await prepareImageForAttachment(
      normalizeComposerImageFileMimeType(file),
      PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
      { resize: readResizeImageAttachments() },
    ).catch(() => ({ ok: false, reason: "unreadable" }) as const);
    if (!prepared.ok) {
      return {
        error:
          prepared.reason === "unreadable"
            ? m(msg`'${{ name: file.name }}' could not be read as an image.`)
            : m(msg`'${{ name: file.name }}' is too large to attach, even after compression.`),
      };
    }
    return {
      attachment: {
        type: "image",
        id: randomUUID(),
        name: prepared.file.name || "image",
        mimeType: prepared.file.type,
        sizeBytes: prepared.file.size,
        // The thumbnail draws from the file, so there is no object URL to revoke.
        previewUrl: "",
        file: prepared.file,
      },
    };
  }
  if (maxFileBytes === null) {
    return { error: m(msg("This server does not support file attachments.")) };
  }
  if (file.size > maxFileBytes) {
    return { error: fileAttachmentTooLargeMessage(file.name, maxFileBytes, m) };
  }
  return {
    attachment: {
      type: "file",
      id: randomUUID(),
      name: file.name || "file",
      mimeType: composerFileAttachmentMimeType(file),
      sizeBytes: file.size,
      file,
    },
  };
}

/** The question being written. The page holds it, so it survives a look at the history. */
export function useQuickAskDraft() {
  const m = useMessages();
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<ReadonlyArray<QuickAskAttachment>>([]);
  const [preparingCount, setPreparingCount] = useState(0);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const addFiles = async (input: {
    readonly environmentId: EnvironmentId;
    readonly files: ReadonlyArray<File>;
    readonly maxFileBytes: number | null;
  }) => {
    if (sending || input.files.length === 0) return;
    if (
      attachments.length + preparingCount + input.files.length >
      PROVIDER_SEND_TURN_MAX_ATTACHMENTS
    ) {
      setError(
        m(
          msg`You can attach up to ${{ max: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }} files per message.`,
        ),
      );
      return;
    }
    setError(null);
    setPreparingCount((count) => count + input.files.length);
    const prepared = await Promise.all(
      input.files.map((file) => prepareAttachment(file, input.maxFileBytes, m)),
    );
    const added = prepared.flatMap((result) => ("attachment" in result ? [result.attachment] : []));
    for (const image of added) {
      startAttachmentUpload({ environmentId: input.environmentId, image });
    }
    setAttachments((current) => [...current, ...added]);
    setPreparingCount((count) => count - input.files.length);
    const failed = prepared.find((result) => "error" in result);
    if (failed) setError(failed.error);
  };

  const removeAttachment = (id: string) => {
    releaseAttachmentUpload(id);
    setAttachments((current) => current.filter((attachment) => attachment.id !== id));
  };

  /** Waits for the uploads, trying failed ones again. Null when one still did not make it. */
  const uploadAttachments = async (
    environmentId: EnvironmentId,
  ): Promise<ReadonlyArray<ChatAttachment> | null> => {
    for (const image of attachments) {
      if (readAttachmentUpload(image.id)?.status === "failed") {
        retryAttachmentUpload({ environmentId, image });
      } else {
        startAttachmentUpload({ environmentId, image });
      }
    }
    await refreshExpiredAttachmentUploads({ environmentId, images: attachments });
    return getUploadedAttachments({ environmentId, images: attachments });
  };

  const clear = () => {
    for (const attachment of attachments) releaseAttachmentUpload(attachment.id);
    setText("");
    setAttachments([]);
  };

  return {
    text,
    setText,
    attachments,
    preparing: preparingCount > 0,
    addFiles,
    removeAttachment,
    uploadAttachments,
    sending,
    setSending,
    error,
    setError,
    clear,
  };
}

export type QuickAskDraft = ReturnType<typeof useQuickAskDraft>;
