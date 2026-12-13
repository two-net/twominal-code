// A debug adapter for tests, as the text of a JavaScript file. An extension
// can load it, and it can be a program that talks on its stdout, or on a
// port or a pipe (`--listen=`). It "runs" any file: it stops at once, in
// line 2, and ends when it goes on.

export const TOY_ADAPTER = `
  class Toy {
    constructor(send, over = () => {}) { Object.assign(this, { send, over, seq: 1, config: {}, log: [] }); }
    event(event, body) { this.send({ seq: this.seq++, type: "event", event, body }); }
    handle(message) {
      if (message.type !== "request") return;
      const { command, arguments: args = {} } = message;
      const answer = (body, error) => this.send({ seq: this.seq++, type: "response", request_seq: message.seq, command, success: !error, message: error, body });
      const points = () => args.breakpoints.map((one, i) => ({ id: 100 + i, verified: true, line: one.line, message: "toy" }));
      switch (command) {
        case "initialize":
          answer({ supportsConfigurationDoneRequest: true, supportsFunctionBreakpoints: true, supportsEvaluateForHovers: true, supportsConditionalBreakpoints: true });
          return this.event("initialized");
        case "launch": case "attach":
          this.config = args;
          if (args.refuse) return answer(undefined, "It does not want to.");
          return answer();
        case "setBreakpoints": case "setFunctionBreakpoints": return answer({ breakpoints: points() });
        case "configurationDone":
          answer();
          this.event("output", { category: "stdout", output: "runs " + this.config.program + "\\n" });
          if (args.noDebug || this.config.noDebug) return;
          return this.event("stopped", { reason: "entry", threadId: 1, allThreadsStopped: true });
        case "threads": return answer({ threads: [{ id: 1, name: "main" }] });
        case "stackTrace": return answer({ totalFrames: 2, stackFrames: [
          { id: 7, name: "top", line: 2, column: 1, source: { name: "a.toy", path: this.config.program } },
          { id: 8, name: "made", line: 1, column: 1, source: { name: "made.toy", path: "inner/made.toy", sourceReference: 5 } },
        ] });
        case "source": return answer({ content: "made text " + args.sourceReference });
        case "scopes": return answer({ scopes: [{ name: "Locals", variablesReference: 10, expensive: false }] });
        case "variables": return answer({ variables: [{ name: "x", value: "1", variablesReference: 0 }, { name: "size", value: "20", variablesReference: 0 }] });
        case "evaluate": return answer({ result: "<" + args.expression + ">", variablesReference: 0 });
        case "continue": answer({ allThreadsContinued: true }); return this.event("terminated");
        case "ask": answer({ got: args, env: process.env.TOY, cwd: process.cwd(), config: this.config }); return this.event("toyEvent", { n: 1 });
        case "die": process.exit(3);
        case "disconnect": answer(); return this.over();
        default: return answer(undefined, "It cannot " + command + ".");
      }
    }
  }
  exports.Toy = Toy;
  const frame = (message) => { const body = Buffer.from(JSON.stringify(message)); return Buffer.concat([Buffer.from("Content-Length: " + body.length + "\\r\\n\\r\\n"), body]); };
  const talk = (input, output, over) => {
    const toy = new Toy((message) => output.write(frame(message)), over);
    let rest = Buffer.alloc(0);
    input.on("data", (bytes) => {
      rest = Buffer.concat([rest, bytes]);
      for (;;) {
        const end = rest.indexOf("\\r\\n\\r\\n");
        if (end < 0) return;
        const start = end + 4, stop = start + Number(/\\d+/.exec(rest.toString("latin1", 0, end))[0]);
        if (rest.length < stop) return;
        const message = JSON.parse(rest.toString("utf8", start, stop));
        rest = rest.subarray(stop);
        toy.handle(message);
      }
    });
  };
  /** Gives the port or the pipe that it listens on. */
  exports.serve = (where) => new Promise((done) => {
    const server = require("net").createServer((socket) => { socket.on("error", () => {}); talk(socket, socket, () => { socket.end(); server.close(); }); });
    server.listen(where, () => done(server.address()?.port ?? where));
  });
  if (require.main === module) {
    const listen = process.argv.find((arg) => arg.startsWith("--listen="))?.slice(9);
    console.error("the toy is here");
    if (listen) exports.serve(/^\\d+$/.test(listen) ? Number(listen) : listen);
    else talk(process.stdin, process.stdout, () => process.exit(0));
  }`;
