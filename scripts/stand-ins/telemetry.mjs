// Instead of @vscode/extension-telemetry, which reports to Microsoft what is
// done with their extensions: the same class, and nothing is sent.

const nothing = () => undefined;

export class TelemetryReporter {
  telemetryLevel = "off";
  onDidChangeTelemetryLevel = () => ({ dispose: nothing });
  sendTelemetryEvent() {}
  sendRawTelemetryEvent() {}
  sendDangerousTelemetryEvent() {}
  sendTelemetryErrorEvent() {}
  sendDangerousTelemetryErrorEvent() {}
  async dispose() {}
}
export default TelemetryReporter;
