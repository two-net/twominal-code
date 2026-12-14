// What extensions have for agents (SRS EXT-15): tools, which run here, and
// tool servers (MCP), which are programs or addresses of their own.

import type * as vscode from "vscode";
import type { HostAi, ServerData, ServersData, ToolPreview } from "../../protocol/ai";
import { runWork, type Extension } from "../extension";
import type { Host } from "../host";
import { tokenFor } from "../convert";
import { fromParts } from "../convertAi";
import { CancellationError, Disposable, NO_CANCELLATION } from "./events";
import { LanguageModelToolResult, McpHttpServerDefinition } from "./objects";

type Declared = Record<string, unknown>;
const listOf = (value: unknown): Declared[] => (Array.isArray(value) ? value : [value]).filter((one): one is Declared => typeof one === "object" && one !== null);
const textOf = (text: string | vscode.MarkdownString | undefined): string => (typeof text === "string" ? text : (text?.value ?? ""));

interface Registered {
  extension: Extension;
  tool: vscode.LanguageModelTool<object>;
}

/** Undefined if it makes no sense. A variable that is null is one that is not to be there. */
function fromServer(server: vscode.McpServerDefinition): ServerData | undefined {
  const label = String(server.label);
  const texts = (given: object | undefined) => Object.fromEntries(Object.entries(given ?? {}).flatMap(([name, value]) => (value === null || value === undefined ? [] : [[name, String(value)]])));
  if (server instanceof McpHttpServerDefinition || "uri" in server) return { label, type: "http", url: server.uri.toString(true), headers: texts(server.headers) };
  if (!server.command) return undefined;
  return { label, type: "stdio", command: server.command, args: [...(server.args ?? [])].map(String), env: texts(server.env), ...(server.cwd && { cwd: server.cwd.fsPath }) };
}

export class AgentTools {
  private readonly tools = new Map<string, Registered>();
  private readonly providers = new Map<string, { extension: Extension; provider: vscode.McpServerDefinitionProvider }>();
  private lastCall = 0;

  constructor(
    private readonly host: Host,
    /** The conversation that a token of the API stands for. */
    private readonly sessionOf: (token: unknown) => number | undefined,
  ) {}

  readonly service: Pick<HostAi, "previewTool" | "useTool" | "toolServers"> = {
    previewTool: async (name, input, cancel) => this.preview(await this.found(name), input as object, tokenFor(cancel)),
    useTool: async (name, input, work, cancel) => {
      const { extension, tool } = await this.found(name);
      const result = await runWork(work, () => extension.run(() => tool.invoke({ input: input as object, toolInvocationToken: undefined }, tokenFor(cancel))));
      return fromParts(result?.content ?? []);
    },
    toolServers: async (cancel) => {
      const ids = this.host.extensions.all.flatMap(({ manifest }) => listOf(manifest.contributes.mcpServerDefinitionProviders).map(({ id }) => String(id)));
      await Promise.all(ids.map((id) => this.host.activator.activateByEvent(`onMcpCollection:${id}`)));
      const token = tokenFor(cancel);
      const all = await Promise.all(
        [...this.providers.values()].map(async ({ extension, provider }): Promise<ServersData> => {
          try {
            const found = (await extension.run(() => provider.provideMcpServerDefinitions(token))) ?? [];
            const resolved = await Promise.all(found.map((one) => (provider.resolveMcpServerDefinition ? extension.run(() => provider.resolveMcpServerDefinition!(one, token)) : one)));
            return { extension: extension.id, servers: resolved.flatMap((one) => (one && fromServer(one)) ?? []) };
          } catch (error) {
            this.host.log("error", `The tool servers could not be read: ${error instanceof Error ? error.message : String(error)}`, extension.id);
            return { extension: extension.id, servers: [] };
          }
        }),
      );
      return all.filter(({ servers }) => servers.length);
    },
  };

  private async found(name: string): Promise<Registered> {
    if (!this.tools.has(name)) await this.host.activator.activateByEvent(`onLanguageModelTool:${name}`);
    const found = this.tools.get(name);
    if (!found) throw new Error(`There is no tool '${name}'.`);
    return found;
  }

  private async preview({ extension, tool }: Registered, input: object, token: vscode.CancellationToken): Promise<ToolPreview> {
    const prepared = tool.prepareInvocation && (await extension.run(() => tool.prepareInvocation!({ input }, token)));
    const { invocationMessage, confirmationMessages } = prepared ?? {};
    return {
      ...(invocationMessage && { message: textOf(invocationMessage) }),
      ...(confirmationMessages && { confirm: { title: String(confirmationMessages.title ?? ""), message: textOf(confirmationMessages.message) } }),
    };
  }

  /** One extension uses a tool, of its own or of another one. */
  private async invoke(name: string, options: vscode.LanguageModelToolInvocationOptions<object>, token: vscode.CancellationToken = NO_CANCELLATION): Promise<vscode.LanguageModelToolResult> {
    const registered = await this.found(name);
    const { input = {}, toolInvocationToken, tokenizationOptions } = options ?? {};
    const preview = await this.preview(registered, input, token);
    const call = ++this.lastCall;
    const { ai } = this.host.window;
    const session = this.sessionOf(toolInvocationToken);
    if (!(await ai.mayUseTool(call, name, input, preview, session, token))) throw new CancellationError();
    try {
      const result = await registered.extension.run(() => registered.tool.invoke({ input, toolInvocationToken, tokenizationOptions }, token));
      ai.onToolEnded(call, session);
      return result ?? new LanguageModelToolResult([]);
    } catch (error) {
      ai.onToolEnded(call, session, error instanceof Error ? error.message : String(error));
      throw error;
    }
  }

  /** Those that extensions declare. One that does not run yet starts when its tool is used. */
  private get declared(): vscode.LanguageModelToolInformation[] {
    return this.host.extensions.all.flatMap(({ manifest }) =>
      listOf(manifest.contributes.languageModelTools).flatMap(({ name, modelDescription, inputSchema, tags }) =>
        typeof name === "string" ? [Object.freeze({ name, description: String(modelDescription ?? ""), inputSchema: inputSchema as object | undefined, tags: Object.freeze(Array.isArray(tags) ? tags.map(String) : []) })] : [],
      ),
    );
  }

  api(extension: Extension): Pick<typeof vscode.lm, "tools" | "registerTool" | "invokeTool" | "registerMcpServerDefinitionProvider"> {
    const self = this;
    const put = <T>(map: Map<string, T>, what: string, id: string, value: T): Disposable => {
      if (map.has(id)) throw new Error(`${what} '${id}' is registered already.`);
      map.set(id, value);
      return new Disposable(() => void (map.get(id) === value && map.delete(id)));
    };
    return {
      get tools() {
        return self.declared;
      },
      registerTool: (name, tool) => put(self.tools, "The tool", name, { extension, tool: tool as vscode.LanguageModelTool<object> }),
      invokeTool: (name, options, token) => this.invoke(name, options, token),
      registerMcpServerDefinitionProvider: (id, provider) => put(self.providers, "The provider of tool servers", id, { extension, provider }),
    };
  }
}

