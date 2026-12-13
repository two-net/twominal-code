// Starts the extension host outside the app, for tests and for the
// compatibility run (scripts/compat).

import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer, type AddressInfo, type Socket } from "node:net";

export interface Launched {
  process: ChildProcess;
  send(messages: Uint8Array): void;
  exited: Promise<number | null>;
  /** Ends the connection, as closing the window does. */
  leave(): void;
  dispose(): Promise<void>;
}

/** Starts the host's process with the Node.js at `node`, and connects to it, as the app does. */
export async function launchProgram(node: string, program: string, on: { messages(bytes: Uint8Array): void; watchdog(bytes: Uint8Array): void; output(text: string): void }): Promise<Launched> {
  const token = randomBytes(16).toString("hex");
  const sockets: Socket[] = [];
  let main!: Socket;
  const server = createServer();
  const connected = new Promise<void>((done) =>
    server.on("connection", (socket) => {
      sockets.push(socket);
      socket.on("error", () => undefined);
      let read: ((bytes: Uint8Array) => void) | undefined;
      let hello = Buffer.alloc(0);
      socket.on("data", (chunk) => {
        if (read) return read(chunk);
        hello = Buffer.concat([hello, chunk]);
        const end = hello.indexOf(10);
        if (end < 0) return;
        const [said, role] = hello.subarray(0, end).toString().split(" ");
        if (said !== token) return void socket.destroy();
        read = role === "main" ? on.messages : on.watchdog;
        if (role === "main") {
          main = socket;
          done();
        }
        read(hello.subarray(end + 1));
      });
    }),
  );
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  const child = spawn(node, [program], { env: { ...process.env, TWOMINAL_EXTENSION_HOST: `${port}:${token}` }, stdio: ["ignore", "pipe", "pipe"] });
  const output: string[] = [];
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk: Buffer) => (output.push(chunk.toString()), on.output(chunk.toString())));
  const exited = new Promise<number | null>((done) => child.once("exit", done));
  await Promise.race([connected, exited.then((code) => Promise.reject(new Error(`The host ended with ${code}: ${output.join("")}`)))]);
  return {
    process: child,
    send: (messages) => void main.write(messages),
    exited,
    leave: () => sockets.forEach((socket) => socket.destroy()),
    dispose: async () => {
      child.kill("SIGKILL");
      await exited;
      sockets.forEach((socket) => socket.destroy());
      server.close();
    },
  };
}
