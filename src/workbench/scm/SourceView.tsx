// The changes of an extension's source control, in the Source Control view.

import { isMac } from "../../base/os";
import { t } from "../../base/l10n";
import { basename } from "../../base/paths";
import { fileDecoration } from "../decorations/decorations";
import { keybindingLabel } from "../keybindings/defaults";
import { contextMenu, type MenuContext } from "../menus";
import { resourceContext } from "../resourceContext";
import { showContextMenu } from "../ui/contextMenu";
import { AnyIcon, FileIcon } from "../ui/FileIcon";
import { IconLabel } from "../ui/labels";
import { MenuActions } from "../ui/MenuActions";
import { moveBetweenRows } from "../ui/rowKeys";
import { folderOf, shown, tildify } from "../ui/paths";
import { workspaceFolders } from "../workspace";
import { action, GroupHeader, isCollapsed, MessageBox, SectionHeader } from "./parts";
import { activeSource, changeCount, sourceContext, type ScmSource, type SourceChange, type SourceGroup } from "./sources";

const titleMenu = (source: ScmSource) => showContextMenu(contextMenu("scm/title", [], { context: sourceContext(source), args: [source.argument], without: "navigation" }));

/** The buttons above the changes of a source. */
export function SourceActions({ source }: { source: ScmSource }) {
  const { accept } = source.info.value;
  return (
    <>
      {accept && action("check", accept.tooltip || plain(accept.title), () => source.accept())}
      <MenuActions menu="scm/title" context={sourceContext(source)} args={[source.argument]} hideMore />
      {action("ellipsis", t("More Actions..."), () => titleMenu(source))}
    </>
  );
}

const plain = (title: string) => title.replace(/\$\([^)]*\)\s*/g, "").trim();

/** `alone`: there is no other, so it needs no header. */
export function SourceSection({ source, alone }: { source: ScmSource; alone: boolean }) {
  const { label, root } = source.info.value;
  const context = sourceContext(source);
  const body = (
    <>
      <SourceInput source={source} />
      <div class="scm-groups" role="tree" aria-label={t("{0}: Changes", label)} data-vim-keys onKeyDown={(e) => moveBetweenRows(e, ".scm-row")}>
        {source.groups.value.map((group) => group.changes.length || !group.hideWhenEmpty ? <Group key={group.handle} source={source} group={group} context={context} /> : null)}
      </div>
    </>
  );
  if (alone) return body;
  return (
    <div class="scm-repository">
      <SectionHeader
        id={source.key}
        title={root ? `${label}: ${tildify(root.fsPath)}` : label}
        name={root ? basename(root.path) : label}
        detail={root && label}
        active={activeSource.value === source}
        count={changeCount(source)}
        actions={<SourceActions source={source} />}
        onMenu={() => showContextMenu([...contextMenu("scm/sourceControl", [], { context, args: [source.argument], without: "inline" }), ...contextMenu("scm/repository", [], { context, args: [source.argument], without: "inline" })])}
      />
      {!isCollapsed(source.key) && <div class="scm-repository-body">{body}</div>}
    </div>
  );
}

function SourceInput({ source }: { source: ScmSource }) {
  const { input, accept } = source.info.value;
  if (!input.visible) return null;
  return (
    <div class="scm-input">
      <MessageBox
        value={source.message.value}
        disabled={!input.enabled}
        // "{0}" stands for the key, as in VS Code.
        placeholder={input.placeholder.replace("{0}", keybindingLabel("scm.acceptInput") ?? (isMac() ? "⌘Enter" : "Ctrl+Enter"))}
        onInput={source.setMessage}
        onFocus={() => (activeSource.value = source)}
      />
      {accept && (
        <div class="scm-commit-row">
          <button class="button scm-commit" disabled={!input.enabled} title={accept.tooltip} onClick={() => void source.accept()}>
            <IconLabel text={accept.title} />
          </button>
        </div>
      )}
    </div>
  );
}

function Group({ source, group, context: outer }: { source: ScmSource; group: SourceGroup; context: MenuContext }) {
  const key = `${source.key}:${group.handle}`;
  const context = { ...outer, scmResourceGroup: group.id, scmResourceGroupState: group.context ?? "" };
  const menu = "scm/resourceGroup/context";
  return (
    <div class="scm-group" role="group">
      <GroupHeader
        id={key}
        label={group.label}
        count={group.changes.length}
        actions={<MenuActions menu={menu} shown="inline" context={context} args={[group.argument]} />}
        onMenu={() => showContextMenu(contextMenu(menu, [], { context, args: [group.argument], without: "inline" }))}
      />
      {!isCollapsed(key) && group.changes.map((change) => <Change key={change.id} source={source} group={group} change={change} context={context} />)}
    </div>
  );
}

function Change({ source, group, change, context: outer }: { source: ScmSource; group: SourceGroup; change: SourceChange; context: MenuContext }) {
  const { uri, icon, tooltip, strikethrough, faded } = change;
  const path = uri.scheme === "file" ? uri.fsPath : uri.path;
  const decoration = uri.scheme === "file" ? fileDecoration(path) : undefined;
  const folder = folderOf(path, workspaceFolders.value);
  const menu = "scm/resourceState/context";
  const context = { ...outer, ...resourceContext(uri), scmResourceState: change.context ?? "" };
  const open = () => source.open(group, change);
  return (
    <div
      class={`scm-row scm-resource${faded ? " faded" : ""}`}
      role="treeitem"
      aria-level={2}
      aria-label={[basename(path), folder !== "." && folder, tooltip ?? decoration?.tooltip].filter(Boolean).join(", ")}
      tabIndex={0}
      title={tooltip ? `${shown(path)} • ${tooltip}` : shown(path)}
      onClick={() => void open()}
      onKeyDown={(e) => {
        if (e.key !== "Enter" || e.target !== e.currentTarget) return;
        e.preventDefault();
        void open();
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        void showContextMenu(contextMenu(menu, [], { context, args: [change.argument], without: "inline" }));
      }}
    >
      <FileIcon path={path} class="scm-file-icon" />
      <span class={`scm-name${strikethrough || decoration?.strikethrough ? " deleted" : ""}`} style={decoration?.color ? { color: decoration.color } : undefined}>
        {basename(path)}
      </span>
      {folder && folder !== "." && <span class="scm-folder">{folder}</span>}
      <span class="scm-row-actions">
        <MenuActions menu={menu} shown="inline" context={context} args={[change.argument]} />
      </span>
      {icon ? (
        <AnyIcon icon={icon} class="scm-letter" />
      ) : (
        decoration?.letter && (
          <span class="scm-letter" style={{ color: decoration.color }}>
            {decoration.letter}
          </span>
        )
      )}
    </div>
  );
}

