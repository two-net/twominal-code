// What `npm run perf` has to know about the computer, and how to keep it awake.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { release } from "node:os";

const read = (program, ...args) => execFileSync(program, args, { encoding: "utf8" }).trim();

/** Nobody touches the computer during the run, and a window on a display that is off draws nothing. `stayAwake` prevents that until it is ended. */
export function thisComputer() {
  if (process.platform === "darwin") {
    return {
      model: read("sysctl", "-n", "hw.model"),
      system: `macOS ${read("sw_vers", "-productVersion")} (Darwin ${release()})`,
      onBattery: !read("pmset", "-g", "batt").includes("AC Power"),
      stayAwake: ["caffeinate", "-disu", "-w", String(process.pid)],
      purge: ["purge"],
    };
  }
  if (process.platform === "win32") {
    const powershell = ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command"];
    const ask = (line) => read(...powershell, line);
    const awake = "$power = Add-Type -PassThru -Name Power -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint state);'; while ($true) { [void]$power::SetThreadExecutionState(3); Start-Sleep 30 }";
    return {
      model: ask("(Get-CimInstance Win32_ComputerSystem).Model"),
      system: `${ask("(Get-CimInstance Win32_OperatingSystem).Caption")} (${release()})`,
      // 1: it gives power.
      onBattery: ask("@(Get-CimInstance Win32_Battery).BatteryStatus") === "1",
      stayAwake: [...powershell, awake],
    };
  }
  const text = (file) => (existsSync(file) ? readFileSync(file, "utf8").trim() : "");
  const supplies = existsSync("/sys/class/power_supply") ? readdirSync("/sys/class/power_supply") : [];
  return {
    model: text("/sys/devices/virtual/dmi/id/product_name") || text("/proc/device-tree/model").replaceAll("\0", "") || "unknown",
    system: `${/^PRETTY_NAME="?([^"\n]+)/m.exec(text("/etc/os-release"))?.[1] ?? "Linux"} (Linux ${release()})`,
    onBattery: supplies.some((name) => text(`/sys/class/power_supply/${name}/status`) === "Discharging"),
    stayAwake: ["systemd-inhibit", "--what=idle:sleep", "--why=npm run perf", "sleep", "infinity"],
    purge: ["sh", "-c", "sync; echo 3 > /proc/sys/vm/drop_caches"],
  };
}
