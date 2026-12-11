import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  VERCEL_PINNED_PROJECTS_MAX,
  type VercelPinnedProject,
  type VercelSettings,
} from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import { XIcon } from "lucide-react";
import { useEffect, useEffectEvent, useId, useState } from "react";

import { usePrimarySettings } from "~/hooks/useSettings";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { formatEnvironmentQueryError } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { vercelEnvironment } from "~/state/vercel";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { SecretInput } from "./SecretInput";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

function VercelSettingsDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly saved: VercelSettings;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const tokenId = useId();
  const save = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const list = useAtomCommand(vercelEnvironment.listProjects, { reportFailure: false });
  const [token, setToken] = useState("");
  const [clearSavedToken, setClearSavedToken] = useState(false);
  const [pinned, setPinned] = useState<ReadonlyArray<VercelPinnedProject>>(props.saved.projects);
  const [loaded, setLoaded] = useState<ReadonlyArray<VercelPinnedProject> | null>(null);
  const [busy, setBusy] = useState<"loading" | "saving" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const draftToken = token.trim();
  const keepsSavedToken = props.saved.token !== "" && !clearSavedToken;
  const isPinned = (project: VercelPinnedProject) =>
    pinned.some((candidate) => candidate.projectId === project.projectId);
  const projects = [...pinned, ...(loaded ?? []).filter((project) => !isPinned(project))];
  const atLimit = pinned.length >= VERCEL_PINNED_PROJECTS_MAX;

  const loadProjects = async () => {
    setBusy("loading");
    setError(null);
    const result = await list({
      environmentId: props.environmentId,
      input: draftToken ? { token: draftToken } : {},
    });
    setBusy(null);
    if (result._tag === "Failure") return setError(formatEnvironmentQueryError(result.cause, m));
    setLoaded(result.value);
  };
  const loadSavedTokenProjects = useEffectEvent(() => {
    if (keepsSavedToken) void loadProjects();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- one Vercel project listing when the dialog opens with a saved token
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- The list changes only after the response arrives.
    loadSavedTokenProjects();
  }, []);

  const submit = async () => {
    // A token with nothing pinned shows nothing in the sidebar, so the first save lists what to pin.
    if (loaded === null && pinned.length === 0 && (draftToken !== "" || keepsSavedToken)) {
      return loadProjects();
    }
    setBusy("saving");
    setError(null);
    const result = await save({
      environmentId: props.environmentId,
      input: {
        patch: {
          vercel: {
            projects: pinned,
            ...(draftToken ? { token: draftToken } : clearSavedToken ? { token: "" } : {}),
          },
        },
      },
    });
    setBusy(null);
    if (result._tag === "Failure") return setError(formatEnvironmentQueryError(result.cause, m));
    props.onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && busy === null) props.onClose();
      }}
    >
      <DialogPopup showCloseButton={busy === null}>
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            if (busy === null) void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{gt`Vercel deployments`}</DialogTitle>
            <DialogDescription>
              <T>
                The sidebar shows the newest deployment of each project you pin. This environment's
                server reads them with an access token from your Vercel account settings.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-1.5 text-sm">
              <label htmlFor={tokenId} className="block">
                <T>Access token</T>
              </label>
              <div className="flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <SecretInput
                    id={tokenId}
                    autoFocus={!keepsSavedToken}
                    value={token}
                    configured={keepsSavedToken}
                    disabled={busy !== null}
                    maxLength={4096}
                    onChange={(event) => setToken(event.target.value)}
                  />
                </div>
                {keepsSavedToken ? (
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost-destructive"
                    aria-label={gt`Clear access token`}
                    disabled={busy !== null}
                    onClick={() => {
                      setClearSavedToken(true);
                      setToken("");
                    }}
                  >
                    <XIcon className="size-3.5" />
                  </Button>
                ) : null}
              </div>
            </div>
            <div className="space-y-1.5 text-sm">
              <div className="flex items-center justify-between gap-3">
                <span>
                  <T>Pinned projects</T>
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy !== null || (!keepsSavedToken && draftToken === "")}
                  onClick={() => void loadProjects()}
                >
                  {busy === "loading" ? <Spinner size="xs" /> : null} <T>Load projects</T>
                </Button>
              </div>
              {projects.length === 0 ? (
                <p className="rounded-lg border border-border/60 px-3 py-2.5 text-xs text-muted-foreground">
                  {loaded === null ? (
                    <T>Load your projects, then tick the ones to show in the sidebar.</T>
                  ) : (
                    <T>This token cannot see any Vercel projects.</T>
                  )}
                </p>
              ) : (
                <div className="max-h-64 overflow-y-auto rounded-lg border border-border/60 py-1">
                  {projects.map((project) => {
                    const checked = isPinned(project);
                    return (
                      <label
                        key={project.projectId}
                        className="flex items-center gap-2.5 px-3 py-1.5"
                      >
                        <Checkbox
                          checked={checked}
                          disabled={busy !== null || (!checked && atLimit)}
                          onCheckedChange={(next) =>
                            setPinned((current) =>
                              next === true
                                ? [...current, project]
                                : current.filter(
                                    (candidate) => candidate.projectId !== project.projectId,
                                  ),
                            )
                          }
                        />
                        <span className="min-w-0 truncate">
                          <span className="text-muted-foreground">{project.teamSlug} / </span>
                          {project.name}
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}
              {atLimit ? (
                <p className="text-xs text-muted-foreground">
                  <T>
                    Up to <Var>{VERCEL_PINNED_PROJECTS_MAX}</Var> projects can be pinned.
                  </T>
                </p>
              ) : null}
            </div>
            {error === null ? null : (
              <p className="text-xs text-destructive" role="alert">
                {error}
              </p>
            )}
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={busy !== null} onClick={props.onClose}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={busy !== null}>
              {busy === "saving" ? <Spinner size="xs" /> : null} <T>Save</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

export function VercelSettingsRow() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const environmentId = usePrimaryEnvironmentId();
  const saved = usePrimarySettings((settings) => settings.vercel);
  const canManage = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const [open, setOpen] = useState(false);

  return (
    <>
      <SettingsRow
        {...setting("vercel-deployments")}
        description={
          <T>Show the newest deployment of each pinned Vercel project in the sidebar.</T>
        }
        control={
          <Button
            variant="outline"
            size="sm"
            disabled={environmentId === null || !canManage}
            onClick={() => setOpen(true)}
          >
            {saved.token !== "" && saved.projects.length > 0 ? gt`Edit` : gt`Set up`}
          </Button>
        }
      />
      {open && environmentId !== null ? (
        <VercelSettingsDialog
          environmentId={environmentId}
          saved={saved}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
