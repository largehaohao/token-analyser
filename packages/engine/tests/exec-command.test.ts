import { describe, expect, it } from "vitest";
import {
  extractReadPaths,
  hasSourceReadCommand,
  isInspectionCommand,
  isReadCommand,
  isToolingCommand,
  isValidationCommand,
  isVerificationCommand,
  isWriteCommand,
  isWriteOrTest,
} from "../src/exec-command.ts";

describe("extractReadPaths", () => {
  it("takes file operands and ignores flags", () => {
    expect(extractReadPaths("cat README.md")).toEqual(["README.md"]);
    expect(extractReadPaths("rg -n TODO src/app.ts")).toEqual(["src/app.ts"]);
    expect(extractReadPaths("sed -n '1,10p' foo.rs")).toEqual(["foo.rs"]);
    expect(isReadCommand(`bash -lc "cat README.md"`)).toBe(true);
  });
});

describe("isWriteOrTest", () => {
  it("detects patches and tests", () => {
    expect(isWriteOrTest("git apply /tmp/x.patch")).toBe(true);
    expect(isWriteOrTest("pnpm test")).toBe(true);
    expect(isWriteOrTest("python foo.py")).toBe(true);
    expect(isWriteOrTest("python3 foo.py")).toBe(true);
    expect(isWriteOrTest("cat README.md")).toBe(false);
  });

  it("unwraps bash -lc / argv JSON and ignores stdin redirection", () => {
    expect(extractReadPaths(`bash -lc "cat README.md"`)).toEqual(["README.md"]);
    expect(extractReadPaths(`{"cmd":["cat","README.md"]}`)).toEqual(["README.md"]);
    expect(extractReadPaths(`{"cmd":["bash","-lc","cat README.md"]}`)).toEqual([
      "README.md",
    ]);
    expect(extractReadPaths("cat foo.ts | rg bar")).toEqual(["foo.ts"]);
    expect(isWriteOrTest(`bash -lc "python foo.py"`)).toBe(true);
    expect(isWriteOrTest(`{"cmd":["bash","-lc","cat README.md"]}`)).toBe(false);
    expect(isWriteOrTest("grep foo < bar.txt")).toBe(false);
    expect(isWriteOrTest("cat foo > bar")).toBe(true);
  });

  it("recognizes inspection, validation, and tooling commands separately", () => {
    expect(isInspectionCommand("pwd && git status --short && rg -n TODO src")).toBe(true);
    expect(hasSourceReadCommand("pwd && git status --short")).toBe(false);
    expect(isValidationCommand("pnpm --filter engine test")).toBe(true);
    expect(isVerificationCommand("git diff --check && pnpm test")).toBe(true);
    expect(isToolingCommand("pnpm exec tsx probe.mts")).toBe(true);
    expect(isWriteCommand("pnpm test")).toBe(false);
    expect(isWriteCommand("rm -f /tmp/fixture")).toBe(true);
  });
});

describe("shell syntax agents append to commands", () => {
  it("does not mistake descriptor copies or the null device for a write", () => {
    for (const command of [
      "rg TODO src 2>&1",
      "cat README.md 2>/dev/null",
      "cat README.md > /dev/null 2>&1",
      "ls -la >/dev/null",
      "rg TODO src 2>&1 | head -20",
    ]) {
      expect(isWriteCommand(command), command).toBe(false);
    }
    expect(isVerificationCommand("pnpm test 2>&1 | tail -5")).toBe(true);
  });

  it("still sees redirects that write a file", () => {
    for (const command of [
      "echo hi > out.txt",
      "echo hi >> out.txt",
      "echo hi &> out.txt",
      "echo hi >| out.txt",
      "echo hi > /dev/nullish",
      "rg TODO src 2>&1 > out.txt",
    ]) {
      expect(isWriteCommand(command), command).toBe(true);
    }
  });

  it("does not take redirects for read paths", () => {
    expect(extractReadPaths("cat README.md 2>/dev/null")).toEqual(["README.md"]);
    expect(extractReadPaths("cat README.md 2>&1")).toEqual(["README.md"]);
    expect(extractReadPaths("cat README.md 2> err.log")).toEqual(["README.md"]);
  });

  it("keeps escaped quotes intact when splitting on connectors", () => {
    expect(extractReadPaths('rg "a\\"b" src/app.ts | head')).toEqual(["src/app.ts"]);
    expect(isWriteCommand('rg "a\\" > b" src/app.ts')).toBe(false);
  });

  it("splits on newlines and background jobs", () => {
    expect(extractReadPaths("cat a.ts\ncat b.ts")).toEqual(["a.ts", "b.ts"]);
    expect(isVerificationCommand("cd app\npnpm test")).toBe(true);
    expect(isVerificationCommand("cd app && pnpm test")).toBe(true);
    expect(isInspectionCommand("cd app && rg TODO src")).toBe(true);
    expect(isInspectionCommand("cd app")).toBe(true);
    expect(extractReadPaths("cat a.ts & cat b.ts")).toEqual(["a.ts", "b.ts"]);
    expect(extractReadPaths("cat \\\n  a.ts")).toEqual(["a.ts"]);
  });

  it("treats a heredoc body as data, not commands", () => {
    expect(isWriteCommand("cat <<'EOF'\nit's > here\nrm -rf x\nEOF")).toBe(false);
    expect(isWriteCommand("cat > a.txt <<EOF\nhi\nEOF")).toBe(true);
    expect(extractReadPaths("cat <<EOF\ncat fake.ts\nEOF\ncat real.ts")).toEqual(["real.ts"]);
    expect(extractReadPaths("cat a.ts <<< hi")).toEqual(["a.ts"]);
  });
});
