import type { DesktopPreviewColorScheme } from "@t3tools/contracts";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";
import { Minus, MoreVertical, Plus as PlusIcon, RotateCcw } from "lucide-react";

import { T3_CHROME_NAME } from "~/browser/t3ChromeProfile";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuShortcut,
  MenuRadioGroup,
  MenuRadioItem,
  MenuGroup,
  MenuGroupLabel,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "~/components/ui/menu";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";

const COLOR_SCHEME_OPTIONS: ReadonlyArray<{
  value: DesktopPreviewColorScheme;
  label: string | Msg;
}> = [
  { value: "system", label: msg({ context: "color scheme" })`System` },
  { value: "light", label: msg({ context: "color scheme" })`Light` },
  { value: "dark", label: msg({ context: "color scheme" })`Dark` },
];

export interface PreviewMoreMenuActions {
  readonly hardReload: () => void;
  readonly setColorScheme: (colorScheme: DesktopPreviewColorScheme) => void;
  readonly zoomIn: () => void;
  readonly zoomOut: () => void;
  readonly resetZoom: () => void;
  /** Absent for a T3 Chrome tab: its data is managed in Chrome's own settings. */
  readonly clearCookies?: () => void;
  readonly clearCache?: () => void;
  /** Raises the tab's own Chrome window. Only a T3 Chrome tab has one. */
  readonly showInT3Chrome?: () => void;
  readonly openDevTools?: () => void;
  readonly toggleNativePictureInPicture?: () => void;
  readonly find?: () => void;
}

interface Props {
  enabled: boolean;
  actions: PreviewMoreMenuActions;
  zoomFactor: number;
  colorScheme: DesktopPreviewColorScheme;
  deviceToolbarVisible: boolean;
  onToggleDeviceToolbar: () => void;
  nativePictureInPicture: boolean;
  profileName: string | undefined;
  findShortcutLabel?: string | null;
  move?: { readonly label: string; readonly onMove: () => void };
}

const MenuTriggerButton = () => {
  const gt = useGT();
  return (
    <SharedTooltipTrigger
      render={
        <MenuTrigger
          render={
            <Button variant="ghost" size="icon-xs" type="button" aria-label={gt`Preview menu`} />
          }
        />
      }
      label={
        <>
          <T context="more actions menu">More</T>
        </>
      }
    >
      <MoreVertical />
    </SharedTooltipTrigger>
  );
};

export function PreviewMoreMenu({
  enabled,
  actions,
  zoomFactor,
  colorScheme,
  deviceToolbarVisible,
  onToggleDeviceToolbar,
  nativePictureInPicture,
  profileName,
  findShortcutLabel,
  move,
}: Props) {
  const gt = useGT();
  const m = useMessages();
  const zoomLabel = `${Math.round(zoomFactor * 100)}%`;
  // T3 Chrome's window sizes and zooms its own pages.
  const ownsItsWindow = actions.showInT3Chrome !== undefined;
  const disabled = !enabled;
  return (
    <Menu>
      <MenuTriggerButton />
      <MenuPopup align="end" sideOffset={6}>
        {actions.find ? (
          <MenuItem onClick={actions.find} disabled={disabled}>
            <T>Find on page</T>
            {findShortcutLabel ? <MenuShortcut>{findShortcutLabel}</MenuShortcut> : null}
          </MenuItem>
        ) : null}
        <MenuItem onClick={actions.hardReload} disabled={disabled}>
          <T>Hard reload</T>
        </MenuItem>
        {actions.openDevTools ? (
          <MenuItem onClick={actions.openDevTools} disabled={disabled}>
            <T>Open DevTools</T>
          </MenuItem>
        ) : null}
        {actions.toggleNativePictureInPicture ? (
          <MenuItem onClick={actions.toggleNativePictureInPicture} disabled={disabled}>
            {nativePictureInPicture
              ? gt`Close separate preview window`
              : gt`Open separate preview window`}
          </MenuItem>
        ) : null}
        {move ? <MenuItem onClick={move.onMove}>{move.label}</MenuItem> : null}
        {ownsItsWindow ? null : (
          <MenuItem onClick={onToggleDeviceToolbar} disabled={disabled}>
            {deviceToolbarVisible ? gt`Hide device toolbar` : gt`Show device toolbar`}
          </MenuItem>
        )}
        <MenuSub>
          <MenuSubTrigger disabled={disabled}>
            <T>Appearance</T>
          </MenuSubTrigger>
          <MenuSubPopup>
            <MenuRadioGroup
              value={colorScheme}
              onValueChange={(value) => actions.setColorScheme(value as DesktopPreviewColorScheme)}
            >
              {COLOR_SCHEME_OPTIONS.map((option) => (
                <MenuRadioItem key={option.value} value={option.value}>
                  {m(option.label)}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuSubPopup>
        </MenuSub>
        <MenuSeparator />
        {ownsItsWindow ? null : (
          <>
            <MenuItem
              closeOnClick={false}
              onClick={(event: React.MouseEvent) => event.preventDefault()}
              className="justify-between"
              disabled={disabled}
            >
              <span>
                <T>Zoom</T>
              </span>
              <span className="flex items-center gap-1">
                <Button
                  variant="outline"
                  size="icon-xs"
                  type="button"
                  onClick={actions.zoomOut}
                  aria-label={gt`Zoom out`}
                  disabled={disabled}
                >
                  <Minus />
                </Button>
                <span className="min-w-12 text-center text-xs tabular-nums text-muted-foreground">
                  {zoomLabel}
                </span>
                <Button
                  variant="outline"
                  size="icon-xs"
                  type="button"
                  onClick={actions.zoomIn}
                  aria-label={gt`Zoom in`}
                  disabled={disabled}
                >
                  <PlusIcon />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  type="button"
                  onClick={actions.resetZoom}
                  aria-label={gt`Reset zoom`}
                  disabled={disabled}
                >
                  <RotateCcw />
                </Button>
              </span>
            </MenuItem>
            <MenuSeparator />
          </>
        )}
        <MenuGroup>
          {profileName ? (
            <MenuGroupLabel className="max-w-64">
              <span className="block truncate">
                <T>
                  Profile: <Var>{profileName}</Var>
                </T>
              </span>
            </MenuGroupLabel>
          ) : null}
          {actions.showInT3Chrome ? (
            <MenuItem onClick={actions.showInT3Chrome} disabled={disabled}>
              {gt`Show in ${{ browser: T3_CHROME_NAME }}`}
            </MenuItem>
          ) : null}
          {actions.clearCookies ? (
            <MenuItem onClick={actions.clearCookies}>
              <T>Clear cookies</T>
            </MenuItem>
          ) : null}
          {actions.clearCache ? (
            <MenuItem onClick={actions.clearCache}>
              <T>Clear cache</T>
            </MenuItem>
          ) : null}
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}
