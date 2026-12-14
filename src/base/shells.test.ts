import { describe, expect, it } from "vitest";
import { argumentsIn, lineOf, quoted, runsLine, shellName } from "./shells";

const CMD = "C:\\Windows\\System32\\cmd.exe";
const PWSH = "C:\\Program Files\\PowerShell\\7\\pwsh.exe";
const GIT_BASH = "C:\\Program Files\\Git\\bin\\bash.exe";

describe("shells", () => {
  it("have a name", () => {
    expect([CMD, PWSH, GIT_BASH, "/bin/zsh", "PowerShell"].map(shellName)).toEqual(["cmd", "pwsh", "bash", "zsh", "powershell"]);
  });

  it.each([
    ["a-b/c.txt", ["a-b/c.txt", "a-b/c.txt", "a-b/c.txt"]],
    ["c:\\a\\b.txt", ["c:\\a\\b.txt", "c:\\a\\b.txt", "c:/a/b.txt"]],
    ["c:\\a b\\c", ['"c:\\a b\\c"', "'c:\\a b\\c'", "'c:/a b/c'"]],
    ["c:\\a b\\", ['"c:\\a b\\\\"', "'c:\\a b\\'", "'c:/a b/'"]],
    ["it's", ['"it\'s"', "'it''s'", "'it'\\''s'"]],
    ['a "b"', ['"a ""b"""', "'a \"b\"'", "'a \"b\"'"]],
    ["a&b", ['"a&b"', "'a&b'", "'a&b'"]],
    ["@a,b", ['"@a,b"', "'@a,b'", "@a,b"]],
    ["-x.y", ["-x.y", "'-x.y'", "-x.y"]],
    ["", ['""', "''", "''"]],
  ])("take %j as an argument", (argument, expected) => {
    expect([CMD, PWSH, GIT_BASH].map((shell) => quoted(argument, shell))).toEqual(expected);
  });

  it("run a program whose path has a space", () => {
    const words = ["c:\\my tools\\x.exe", "a b"];
    expect([CMD, PWSH, GIT_BASH].map((shell) => lineOf(words, shell))).toEqual(['"c:\\my tools\\x.exe" "a b"', "& 'c:\\my tools\\x.exe' 'a b'", "'c:/my tools/x.exe' 'a b'"]);
    expect(lineOf(["npm", "run", "x"], PWSH)).toBe("npm run x");
  });

  it("are told to run a line", () => {
    expect(runsLine("/bin/zsh", ["-l"])).toEqual(["-l", "-c"]);
    expect(runsLine("/bin/bash", ["-c"])).toEqual(["-c"]);
    expect(runsLine(CMD, [])).toEqual(["/d", "/c"]);
    expect(runsLine("pwsh.exe", ["-NoLogo"])).toEqual(["-NoLogo", "-Command"]);
  });

  it.each([
    ["-NoExit  -Command ls", PWSH, ["-NoExit", "-Command", "ls"]],
    ['-c "a b" "c\\\\" "d\\"e" f\\g ""', GIT_BASH, ["-c", "a b", "c\\", 'd"e', "f\\g", ""]],
    ['/K "C:\\a b\\x.bat" arg', CMD, ["/K", '"C:\\a b\\x.bat" arg']],
    ["/d /c echo hi", CMD, ["/d", "/c", "echo hi"]],
    ["", PWSH, []],
  ])("take the line %j apart", (line, shell, expected) => {
    expect(argumentsIn(line, shell)).toEqual(expected);
  });
});
