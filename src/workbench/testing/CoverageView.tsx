// The Test Coverage view (SRS EXT-6): how much of each file and folder the
// tests of a run went through.

import { effect, untracked } from "@preact/signals";
import { t } from "../../base/l10n";
import { isEqualOrParent, relative } from "../../base/paths";
import { textFiles } from "../../editor-core/textFiles";
import { monaco } from "../../editor-core/monaco";
import { editors } from "../editor/editors";
import { errorMessage } from "../../platform/ipc";
import { settingValue } from "../config/settingValue";
import { mainLog } from "../output/output";
import { FileIcon } from "../ui/FileIcon";
import { Codicon } from "../ui/labels";
import { Tree, type TreeRow } from "../ui/Tree";
import { shown } from "../ui/paths";
import { TreeModel, type TreeNode } from "../ui/treeModel";
import { workspaceFolders } from "../workspace";
import { coveredLines, coverageTree, percentOf, percentText, shownCoverage, type CoverageNode, type Percent } from "./coverage";
import { resultsVersion, type FileCoverage } from "./results";
import { findTest } from "./tests";

const model = new TreeModel<CoverageNode>({
  children: async (parent) => parent?.children ?? tree(),
  idOf: ({ id }) => id,
  stateOf: ({ file }) => (file ? "leaf" : "open"),
});

function tree(): CoverageNode[] {
  const files = [...(shownCoverage.peek()?.coverage.values() ?? [])];
  const folders = workspaceFolders.peek();
  const inside = (path: string) => {
    const folder = folders.find(({ path: root }) => isEqualOrParent(path, root));
    if (!folder) return shown(path);
    const rest = relative(folder.path, path)!;
    return folders.length > 1 ? `${folder.name}/${rest}` : rest;
  };
  return coverageTree(files.map((file) => ({ path: inside(file.uri.fsPath), file })));
}

function rowOf({ value: node, expanded }: TreeNode<CoverageNode>): TreeRow {
  const part = percentOf(node, settingValue<Percent>("testing.displayedCoveragePercent", "totalCoverage"));
  const line = (say: (covered: number, all: number, part: string) => string, count: readonly [number, number] | undefined) => count && say(count[0], count[1], percentText(count[1] ? count[0] / count[1] : 1));
  return {
    label: node.name,
    text: node.name,
    icon: node.file ? <FileIcon path={node.file.uri.fsPath} /> : <Codicon name={expanded ? "folder-opened" : "folder"} />,
    end: (
      <span class="testing-coverage-part">
        {percentText(part)}
        <meter class="testing-coverage-bar" min={0} max={1} low={0.6} high={0.9} optimum={1} value={part} aria-hidden="true" />
      </span>
    ),
    hover: () => 
      [
        line((covered, all, part) => t("{0} of {1} statements covered ({2})", covered, all, part), node.statements),
        line((covered, all, part) => t("{0} of {1} branches covered ({2})", covered, all, part), node.branches),
        line((covered, all, part) => t("{0} of {1} declarations covered ({2})", covered, all, part), node.declarations),
      ]
        .filter(Boolean)
        .join("\n"),
    aria: t("{0}, {1} covered", node.name, percentText(part)),
  };
}

export function CoverageView() {
  void model.version.value;
  return <Tree model={model} label={t("Test Coverage")} row={rowOf} foldsOnClick={({ value }) => !value.file} onOpen={({ value: { file } }, keep) => file && void editors.openPlace(file.uri, { preserveFocus: keep })} />;
}

// ---- In the editor ----

const decorated = new Map<monaco.editor.ITextModel, { file: FileCoverage; ids: string[]; listener: monaco.IDisposable }>();

function undecorate(text: monaco.editor.ITextModel): void {
  const known = decorated.get(text);
  decorated.delete(text);
  known?.listener.dispose();
  if (known && !text.isDisposed()) text.deltaDecorations(known.ids, []);
}

async function decorate(text: monaco.editor.ITextModel, file: FileCoverage): Promise<void> {
  // A changed text has its statements elsewhere, so what is drawn goes.
  const entry = { file, ids: [] as string[], listener: text.onDidChangeContent(() => undecorate(text)) };
  decorated.set(text, entry);
  let details;
  try {
    const only = file.tests?.length === 1 && findTest(file.tests[0]!) ? file.tests[0] : undefined;
    details = await file.controller.actions.coverage(file.run, file.id, only);
  } catch (error) {
    mainLog.warn(`The coverage of a file cannot be read: ${errorMessage(error)}`);
    return;
  }
  if (decorated.get(text) !== entry || text.isDisposed()) return;
  entry.ids = text.deltaDecorations(
    [],
    coveredLines(details)
      .filter(({ line }) => line <= text.getLineCount())
      .map(({ line, state, text: said }) => ({
        range: new monaco.Range(line, 1, line, 1),
        options: { isWholeLine: true, className: state === "uncovered" ? "testing-line-uncovered" : undefined, linesDecorationsClassName: `testing-coverage testing-coverage-${state}`, hoverMessage: { value: said }, stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges },
      })),
  );
}

export function followCoverage(): void {
  effect(() => {
    void resultsVersion.value;
    const coverage = shownCoverage.value?.coverage;
    // The tree has signals of its own, which are not what this follows.
    untracked(() => void model.refresh());
    const files = textFiles.files.value;
    for (const text of [...decorated.keys()]) if (text.isDisposed() || coverage?.get(text.uri.toString()) !== decorated.get(text)!.file) undecorate(text);
    if (!coverage) return;
    for (const { model: text } of files) {
      const file = text.isDisposed() ? undefined : coverage.get(text.uri.toString());
      if (file && !decorated.has(text)) void decorate(text, file);
    }
  });
}
