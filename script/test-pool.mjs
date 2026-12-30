#!/usr/bin/env node
// Standard Node test pool (test-plan.v1).
// Built-ins only (Node 20.11+ in version 20, or 21.2+). Resolves repository root as dirname(script)/..
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  accessSync,
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, cpus, homedir, hostname, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

const SELF_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = resolve(dirname(SELF_PATH), "..");

const SIGNAL_NUMBERS = {
  SIGHUP: 1,
  SIGINT: 2,
  SIGTERM: 15,
};

const FORBIDDEN_GIT_ENV = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
];

const MESSAGES = {
  test_pool_usage:
    "Usage: {program} --run-root <dir> [--own <path>]... [--installed] [--only <job or file>]... [--fresh] [--results-fd <n>]",
  test_pool_invalid_arg: "Invalid option: {detail}.",
  test_pool_invalid_plan: "Invalid test plan at {path}: {detail}.",
  test_pool_start: "Running {jobs} jobs, {workers} at a time ({cores} checker slots).",
  test_pool_recorded_all:
    "All {jobs} jobs ({tests} tests) already passed on this code, the last one {age} ago. Nothing to run. Pass --fresh to run them again.",
  test_pool_recorded_some: "{covered} of {jobs} jobs already passed on this code. Running the other {rest}.",
  test_pool_unaffected_all:
    "{covered} of {jobs} jobs already passed on this code, and {unaffected} more did not run because nothing they read has changed. Nothing to run. To run them now, add --fresh. To run them for every change, set reuse_unaffected to false in script/test-plan.json.",
  test_pool_unaffected_some:
    "{covered} of {jobs} jobs already passed on this code, and {unaffected} more did not run because nothing they read has changed. Running the other {rest}. To run them all, add --fresh. To run them for every change, set reuse_unaffected to false in script/test-plan.json.",
  test_pool_no_footprints: "Did not record what the tests read, so they run again after any change: {reason}.",
  test_pool_no_clones: "copy-on-write copies from {root} to {path} do not work",
  test_pool_no_trace: "the access times of files do not show {step} as expected",
  test_pool_no_copy: "copying the checkout failed ({detail})",
  test_pool_no_link_copy: "the symbolic link {path} would lead to another place in a copy",
  test_pool_wrong_footprint:
    "{name} failed, although nothing it was seen to read has changed since it passed. Until its own file changes, it runs again after any change.",
  test_pool_mark_not_saved:
    "{name} failed, although nothing it was seen to read has changed since it passed. The note that makes it run after every change could not be saved ({detail}). Remove the cause. Without that note, only a run with --fresh is sure to include this test.",
  test_pool_not_reused: "Did not reuse the passes saved for this code: {reason}.",
  test_pool_not_added:
    "Some files are new or deleted and not added to Git yet. Run git add first, and this run also counts after the commit.",
  test_pool_job_ok: "ok   {seconds}s {name}",
  test_pool_job_skipped_check: "     {name}: {line}",
  test_pool_skipped_test: "skipped test: {test} ({reason})",
  test_pool_skipped_no_reason: "no reason given",
  test_pool_parts_slots: "     {name}: parts {slots} at a time",
  test_pool_part: "     {name}: part {seconds}s {part}",
  test_pool_parts_ignored:
    "     {name}: ignored line {number} of TEST_PARTS_FILE, which is not a part, slots or skipped line: {line}",
  test_pool_job_fail: "FAIL {seconds}s {name} ({outcome})",
  test_pool_job_output_header: "=== {name} failed ({outcome}) in {seconds}s ===",
  test_pool_leftovers_files: "Temporary files left by {name} ({outcome}): {files}",
  test_pool_leftovers_late: "Late temporary files found after all jobs ended for {name} ({outcome}): {files}",
  test_pool_leftovers_job_folder: "Files left by {name} in its job folder, outside its TMPDIR and HOME: {files}",
  test_pool_leftovers_run_folder: "Files left in the run folder, outside every job's folder: {files}",
  test_pool_leftovers_processes: "Processes left running by {name} after exit: {pids}",
  test_pool_waiting:
    "{name} has ended, but processes it started have not: {pids}. Press Ctrl-C again, or send a second stop signal, to end them.",
  test_pool_quiet:
    "Stopped {name}: it reported nothing for {seconds} seconds, so it counts as failed. A program it started may still be running. TEST_QUIET_SECONDS changes this limit, and 0 turns it off.",
  test_pool_expect_short: "Job {name} reported {actual} tests, fewer than the expected {expected}.",
  test_pool_expect_short_screens:
    "Job {name} reported {actual} real-terminal checks, fewer than the expected {expected}.",
  test_pool_stopped: "Stopped by {signal} (exit {code}).",
  test_pool_not_saved: "Did not save this run's passes, so the next run repeats them: {reason}.",
  test_pool_summary_jobs: "=== {ran} of {total} jobs ran, {workers} at a time, in {seconds}s ===",
  test_pool_summary_tests: "Tests: {tests} total, {pass} pass, {fail} fail, {cancelled} cancelled, {skipped} skipped.",
  test_pool_summary_screens: "Real-terminal checks: {screens} total, {pass} pass, {fail} fail.",
  test_pool_repeat_imported:
    "Repeated tests: {count} of {first} in {place}, also imported by {file}. Only {place} runs them.",
  test_pool_repeat_inherited:
    "Repeated tests: {count} of {first} in {place} run again as {case} in {file}. Put shared setup in a class without tests.",
  test_pool_slowest_header: "Slowest jobs:",
  test_pool_slowest_row: "  {seconds}s {status} {name}",
  test_pool_failed_list: "Failed jobs: {names}",
  test_pool_not_started_header: "Not started:",
  test_pool_not_started_row: "  {name} ({reason})",
  test_pool_folder_replaced: "Did not delete {path}: something else replaced it during the run.",
  test_pool_folder_missing: "{path} was deleted or moved away during the run.",
  test_pool_folder_replaced_preserved:
    "Moved {path} to {preserved} instead of deleting it: it was replaced during the run.",
};

// Runs one unittest target as `python -m unittest -v` does, without the classes it imports from another target of the
// same plan entry. Repositories without Node run their tests with a Python version of this file, script/test-pool. It
// holds the same program.
const UNITTEST_ONCE = `import json, os, sys, unittest
from unittest import TestCase, TestLoader

TARGETS = {os.path.realpath(t) if os.path.isabs(t) else t for t in json.loads(sys.argv[1])}
# What Python and unittest set on every class.
OWN = {"__annotate_func__", "__annotations__", "__annotations_cache__", "__dict__", "__doc__", "__firstlineno__"}
OWN |= {"__module__", "__qualname__", "__static_attributes__", "__weakref__", "_classSetupFailed", "_class_cleanups"}
repeats = {}


def file_of(cls):
    path = getattr(sys.modules.get(cls.__module__), "__file__", None)
    return path and os.path.realpath(path)


def overrides(case, first):
    added = {n for k in case.__mro__ if k not in first.__mro__ for n in vars(k)} - OWN
    return any(hasattr(first, n) for n in added)


class Once(TestLoader):
    module = None

    def loadTestsFromModule(self, module, *args, **kwargs):
        # A file with load_tests chooses its own tests.
        before, self.module = self.module, None if hasattr(module, "load_tests") else module
        try:
            return super().loadTestsFromModule(module, *args, **kwargs)
        finally:
            self.module = before

    def collected(self, cls, name):
        module = sys.modules.get(cls.__module__)
        return (
            issubclass(cls, TestCase)
            and cls is not TestCase
            and (cls.__module__ in TARGETS or file_of(cls) in TARGETS)
            and getattr(module, cls.__name__, None) is cls
            and not hasattr(module, "load_tests")
            and name in super().getTestCaseNames(cls)
        )

    def getTestCaseNames(self, case):
        names = super().getTestCaseNames(case)
        if self.module is None:
            return names
        imported = case.__module__ != self.module.__name__
        kept = []
        for name in names:
            places = [case] if imported else [c for c in case.__mro__[1:] if not overrides(case, c)]
            first = next((c for c in places if self.collected(c, name)), None)
            # An imported class is the same class. An inherited test may act differently, so it runs and is only named.
            if first is None or not imported:
                kept.append(name)
            if first is not None:
                key = (case.__name__, self.module.__file__, first.__name__, file_of(first), imported)
                repeats[key] = repeats.get(key, 0) + 1
        return kept


if sys.path and sys.path[0] == "":
    sys.path[0] = os.getcwd()
sys.argv = ["python -m unittest", "-v", sys.argv[2]]
result = unittest.main(module=None, argv=sys.argv, testLoader=Once(), exit=False).result
for key, count in repeats.items():
    print("test-pool-repeat " + json.dumps([*key, count]), file=sys.stderr)
for skipped, reason in result.skipped:
    print("test-pool-skip " + json.dumps([skipped.id(), str(reason)]), file=sys.stderr)
if not result.wasSuccessful():
    sys.exit(1)
if result.testsRun == 0 and not result.skipped and not repeats and sys.version_info >= (3, 12):
    sys.exit(5)
`;

function fmt(key, vars = {}) {
  return MESSAGES[key].replace(/\{([a-zA-Z0-9_]+)\}/g, (_, k) => String(vars[k] ?? ""));
}

function fmtSeconds(ms) {
  return (ms / 1000).toFixed(1);
}

// Exit once everything written to stdout and stderr has reached the operating system. On macOS a pipe takes
// writes asynchronously, so exiting at once can cut off output a slow reader has not taken yet.
function exitAfterFlush(code) {
  process.exitCode = code;
  process.stdout.write("", () => process.stderr.write("", () => process.exit(code)));
}

// Lines a passing job prints when it skipped a checker that is not installed, so a green run still shows them.
const SKIPPED_CHECK_RE = /^(?:check: )?skipped: /i;

// What names a skipped test: node's spec output, a line from UNITTEST_ONCE, and the line of a pool inside this one.
const NODE_SKIP_RE = /^\s*﹣ (.+) \(\d+(?:\.\d+)?ms\) # (.*)$/;
const PY_SKIP_RE = /^test-pool-skip (\[.*\])$/;
const POOL_SKIP_RE = /^ {5}(\S.*: skipped test: .+)$/;

/**
 * One line for each test that a job skipped, with the reason it gave.
 * @param {string} kind @param {string} output @returns {string[]}
 */
function skippedTests(kind, output) {
  return output.split(/\r?\n/).flatMap((line) => {
    const node = kind === "node-test" && NODE_SKIP_RE.exec(line);
    // Node says SKIP in the reason's place when there is none.
    if (node) return [skippedLine(node[1], node[2] === "SKIP" ? "" : node[2])];
    const py = kind === "unittest" && PY_SKIP_RE.exec(line);
    if (py) {
      let fields;
      try {
        fields = JSON.parse(py[1]);
      } catch {
        return [];
      }
      // A test can print such a line too.
      if (fields.length !== 2 || !fields.every((field) => typeof field === "string")) return [];
      return [skippedLine(fields[0], fields[1])];
    }
    const inner = kind === "command" && POOL_SKIP_RE.exec(line);
    return inner ? [inner[1]] : [];
  });
}

// The parts file of a command job, in a private folder outside everything the leftover checks read. A job whose file
// cannot be made gets none.
function makePartsFile() {
  let folder = null;
  try {
    folder = mkdtempSync(join(resolve(tmpdir()), "test-parts-"));
    const path = join(folder, "parts.jsonl");
    writeFileSync(path, "", { mode: 0o600 });
    return { path, folder, ident: folderIdentity(folder) };
  } catch {
    if (folder !== null) removeLinkSafe(folder);
    return null;
  }
}

/**
 * Reads and removes the parts file of a job. `reported` holds what the job's row in the results gets.
 * A folder that is not the one made for the job is kept and named.
 * @param {{ path: string, folder: string, ident: string | null } | null} file
 */
function takeParts(file) {
  let text = "";
  if (file !== null) {
    try {
      // Only a plain file is read: reading a pipe left in its place would never end.
      if (statSync(file.path).isFile()) text = readFileSync(file.path, "utf8");
    } catch {
      // The job removed it.
    }
    if (file.ident !== null && folderIdentity(file.folder) !== null) {
      const report = quarantineRemove(file.folder, file.ident, false, file.folder);
      if (report !== null) process.stderr.write(`${report}\n`);
    }
  }
  const parts = [];
  const skipped = [];
  const ignored = [];
  let slots = null;
  for (const [index, raw] of text.split("\n").entries()) {
    const line = raw.replace(/^[ \t\r]+|[ \t\r]+$/g, "");
    if (line === "") continue;
    let said = null;
    try {
      said = JSON.parse(line);
    } catch {
      // Named below.
    }
    if (typeof said?.part === "string" && Number.isFinite(said.seconds) && said.seconds >= 0) {
      parts.push({ part: said.part, seconds: said.seconds });
    } else if (Number.isSafeInteger(said?.slots) && said.slots > 0) {
      slots = said.slots;
    } else if (typeof said?.skipped === "string" && typeof said.reason === "string") {
      skipped.push({ skipped: said.skipped, reason: said.reason });
    } else {
      ignored.push({ number: index + 1, line });
    }
  }
  const reported = {
    ...(parts.length > 0 ? { parts } : {}),
    ...(slots === null ? {} : { slots }),
    ...(skipped.length > 0 ? { skipped_tests: skipped } : {}),
  };
  return { reported, ignored };
}

// The keys of a job's row that come from its parts file, as a saved pass holds them.
function reportedFields({ parts, slots, skipped_tests }) {
  return JSON.parse(JSON.stringify({ parts, slots, skipped_tests }));
}

// Text from a parts file on one line of output.
function oneLine(text) {
  return text.replace(/\s+/g, " ").trim();
}

function skippedLine(test, reason) {
  return fmt("test_pool_skipped_test", {
    test: oneLine(test),
    reason: oneLine(reason) || fmt("test_pool_skipped_no_reason"),
  });
}

// ---------------------------------------------------------------------------
// Internal job leader mode
// ---------------------------------------------------------------------------

function listGroupPids(pgid) {
  try {
    // -A lists every process: a job runs in its own session with no controlling terminal.
    const res = spawnSync("ps", ["-A", "-o", "pid=,pgid="], { encoding: "utf8" });
    if (res.status !== 0 || !res.stdout) return [pgid];
    const pids = [];
    for (const line of res.stdout.split("\n")) {
      const m = line.trim().match(/^(\d+)\s+(\d+)$/);
      if (m && Number(m[2]) === pgid) pids.push(Number(m[1]));
    }
    pids.sort((a, b) => a - b);
    return pids.length > 0 ? pids : [pgid];
  } catch {
    return [pgid];
  }
}

// How long a node-test job may report nothing before it is stopped. Node ends each test within 5 minutes, so a longer
// silence means that no test is running and the file cannot end by itself.
function quietLimit() {
  const raw = process.env.TEST_QUIET_SECONDS ?? "";
  return /^(?:0|[1-9][0-9]{0,5})$/.test(raw) ? Number(raw) : 360;
}

function runLeader(args) {
  // Ignore stop signals in the leader itself; parent controls via stdin pipe.
  process.on("SIGINT", () => {});
  process.on("SIGTERM", () => {});
  process.on("SIGHUP", () => {});

  const sepIdx = args.indexOf("--");
  if (args.length < 4 || sepIdx < 3 || sepIdx >= args.length - 1) {
    process.stderr.write("internal-leader: invalid arguments\n");
    process.exit(2);
  }
  const logPath = args[0];
  const cwd = args[1];
  const envPath = args[2];
  const quietSeconds = sepIdx > 3 ? Number(args[3]) : 0;
  const copy = sepIdx > 4 ? JSON.parse(args[4]) : null;
  const cmdArgv = args.slice(sepIdx + 1);

  let childEnv;
  try {
    childEnv = JSON.parse(readFileSync(envPath, "utf8"));
    // The file holds the job's whole environment, so it goes as soon as it has been read.
    unlinkSync(envPath);
  } catch (err) {
    process.stdout.write(`${JSON.stringify({ code: 1, signal: null, spawnError: err.message, leftoverPids: [] })}\n`);
    exitAfterFlush(0);
    return;
  }

  let untouched = null; // what the job's own copy of the checkout holds before the job starts
  if (copy !== null) {
    try {
      untouched = takeCopy(copy);
    } catch (err) {
      process.stdout.write(`${JSON.stringify({ code: 1, signal: null, copyFailed: err.message })}\n`);
      exitAfterFlush(0);
      return;
    }
  }

  let logFd;
  try {
    logFd = openSync(logPath, "w", 0o600);
  } catch (err) {
    process.stdout.write(`${JSON.stringify({ code: 1, signal: null, spawnError: err.message, leftoverPids: [] })}\n`);
    exitAfterFlush(0);
    return;
  }

  let child;
  try {
    child = spawn(cmdArgv[0], cmdArgv.slice(1), {
      cwd,
      env: childEnv,
      detached: true,
      stdio: ["ignore", logFd, logFd],
    });
  } catch (err) {
    try {
      closeSync(logFd);
    } catch {
      // ignore
    }
    process.stdout.write(`${JSON.stringify({ code: 127, signal: null, spawnError: err.message, leftoverPids: [] })}\n`);
    exitAfterFlush(0);
    return;
  }
  try {
    closeSync(logFd);
  } catch {
    // ignore
  }

  const childPgid = child.pid;
  let stopRequested = false;
  let killed = false;
  let done = false;
  let childExited = false;
  let exitCode = null;
  let exitSignal = null;
  let leftoverPids = [];
  let quiet = false;

  function signalGroup(sig) {
    if (!childPgid) return;
    try {
      process.kill(-childPgid, sig);
      return;
    } catch (err) {
      if (err && err.code === "ESRCH") return;
      if (err && err.code === "EPERM") {
        try {
          process.kill(childPgid, sig);
        } catch {
          // already gone
        }
      }
    }
  }

  function isGroupAlive() {
    if (!childPgid) return false;
    try {
      process.kill(-childPgid, 0);
      return true;
    } catch (err) {
      if (err && err.code === "EPERM") {
        try {
          process.kill(childPgid, 0);
          return true;
        } catch {
          return false;
        }
      }
      return false;
    }
  }

  function finishLeader() {
    if (done) return;
    done = true;
    let seen = null;
    if (untouched !== null) {
      if (exitCode === 0) seen = readSince(copy.to, untouched);
      emptyCopy(copy.to, untouched);
    }
    process.stdout.write(`${JSON.stringify({ code: exitCode, signal: exitSignal, leftoverPids, quiet, seen })}\n`);
    exitAfterFlush(0);
  }

  function waitForGroupDrain() {
    if (!isGroupAlive()) {
      finishLeader();
      return;
    }
    const timer = setInterval(() => {
      if (!isGroupAlive()) {
        clearInterval(timer);
        finishLeader();
      }
    }, 20);
  }

  // Watch parent control/lifetime pipe (close-on-exec, exclusive to this leader).
  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buf += chunk;
    let idx = buf.indexOf("\n");
    while (idx !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line.startsWith("SIGNAL ")) {
        const sig = line.slice(7).trim();
        stopRequested = true;
        if (sig) signalGroup(sig);
      } else if (line === "KILL") {
        stopRequested = true;
        killed = true;
        signalGroup("SIGKILL");
      }
      idx = buf.indexOf("\n");
    }
  });
  const onParentGone = () => {
    if (done) return;
    stopRequested = true;
    killed = true;
    signalGroup("SIGKILL");
    if (childExited) {
      waitForGroupDrain();
    } else {
      const timer = setInterval(() => {
        if (!isGroupAlive()) {
          clearInterval(timer);
          process.exit(0);
        }
      }, 20);
    }
  };
  process.stdin.on("end", onParentGone);
  process.stdin.on("close", onParentGone);
  process.stdin.resume();

  // Stop a job whose log has not grown for quietSeconds. Each look adds its own interval, so a computer that sleeps
  // or runs late never makes a job look quiet for longer than it was. A stop gives the job all the time it needs.
  if (quietSeconds > 0) {
    const stepMs = Math.min(5000, quietSeconds * 100);
    let size = 0;
    let quietMs = 0;
    const watch = setInterval(() => {
      if (childExited || stopRequested) {
        clearInterval(watch);
        return;
      }
      let now = size;
      try {
        now = statSync(logPath).size;
      } catch {
        // An unreadable log counts as quiet.
      }
      quietMs = now === size ? quietMs + stepMs : 0;
      size = now;
      if (quietMs >= quietSeconds * 1000) {
        clearInterval(watch);
        quiet = true;
        signalGroup("SIGKILL");
      }
    }, stepMs);
  }

  child.on("error", (err) => {
    childExited = true;
    exitCode = 127;
    exitSignal = null;
    try {
      writeFileSync(logPath, `spawn error: ${err.message}\n`, { flag: "a" });
    } catch {
      // ignore
    }
    finishLeader();
  });

  child.on("exit", (code, sig) => {
    childExited = true;
    exitCode = code;
    exitSignal = sig;
    if (!stopRequested && !quiet && isGroupAlive()) {
      leftoverPids = listGroupPids(childPgid);
      signalGroup("SIGKILL");
    } else if (stopRequested && !killed && isGroupAlive()) {
      // A stop gives these processes all the time they need, so the pool says what the run waits for.
      process.stdout.write(`${JSON.stringify({ waitingPids: listGroupPids(childPgid) })}\n`);
    }
    waitForGroupDrain();
  });
}

// ---------------------------------------------------------------------------
// Glob matching (POSIX relative paths, Node 20+ compatible)
// ---------------------------------------------------------------------------

function globToRegExp(pattern) {
  let re = "^";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        if (pattern[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 2;
        } else {
          re += ".*";
          i += 1;
        }
      } else {
        re += "[^/]*";
      }
    } else if (ch === "?") {
      re += "[^/]";
    } else if ("\\^$.|+()[]{}".includes(ch)) {
      re += `\\${ch}`;
    } else {
      re += ch;
    }
  }
  re += "$";
  // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
  return new RegExp(re);
}

function hasGlobMeta(pattern) {
  return /[*?]/.test(pattern);
}

function expandRepoGlob(repoRoot, pattern) {
  if (!hasGlobMeta(pattern)) {
    const abs = resolve(repoRoot, pattern);
    if (!isInsideDir(repoRoot, abs)) return [];
    try {
      const st = lstatSync(abs);
      if (st.isFile() || st.isSymbolicLink()) return [pattern.replaceAll("\\", "/")];
    } catch {
      return [];
    }
    return [];
  }
  const re = globToRegExp(pattern);
  const matches = [];
  const skipDirs = new Set([".git", "node_modules"]);
  function walk(dir, relPrefix) {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (skipDirs.has(entry.name) && !pattern.includes(entry.name)) continue;
        walk(full, rel);
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        if (re.test(rel)) matches.push(rel);
      }
    }
  }
  walk(repoRoot, "");
  matches.sort();
  return matches;
}

function isInsideDir(base, candidate) {
  const rel = relative(base, candidate);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function isSafeRelPath(p) {
  if (typeof p !== "string" || p.length === 0 || p.startsWith("/")) return false;
  const parts = p.split("/");
  return !parts.includes("..");
}

// ---------------------------------------------------------------------------
// CLI argument parsing
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const opts = {
    runRoot: null,
    own: [],
    installed: false,
    only: [],
    fresh: false,
    resultsFd: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--run-root") {
      if (i + 1 >= argv.length || !argv[i + 1]) return { error: "missing value for --run-root" };
      opts.runRoot = argv[++i];
    } else if (arg === "--own") {
      if (i + 1 >= argv.length || !argv[i + 1]) return { error: "missing value for --own" };
      opts.own.push(argv[++i]);
    } else if (arg === "--installed") {
      opts.installed = true;
    } else if (arg === "--fresh") {
      opts.fresh = true;
    } else if (arg === "--results-fd") {
      const value = argv[++i];
      if (!/^\d+$/.test(value) || Number(value) < 3 || !Number.isSafeInteger(Number(value))) {
        return { error: "--results-fd needs a separate file descriptor" };
      }
      opts.resultsFd = Number(value);
    } else if (arg === "--only") {
      if (i + 1 >= argv.length || !argv[i + 1]) return { error: "missing value for --only" };
      opts.only.push(argv[++i]);
    } else {
      return { error: `unknown option ${arg}` };
    }
  }
  if (!opts.runRoot) return { error: "missing required --run-root <dir>" };
  return { opts };
}

// ---------------------------------------------------------------------------
// Plan loading and semantic validation
// ---------------------------------------------------------------------------

const ALLOWED_TOP_KEYS = new Set(["schema", "jobs", "receipt_blockers", "inputs", "reuse_unaffected"]);
const INPUT_NAMES = { programs: /^[A-Za-z0-9][A-Za-z0-9._+-]*$/, env: /^[A-Za-z_][A-Za-z0-9_]*$/ };

function areInputs(value) {
  if (!isPlainObject(value)) return false;
  return Object.entries(value).every(
    ([kind, names]) =>
      Object.hasOwn(INPUT_NAMES, kind) &&
      Array.isArray(names) &&
      new Set(names).size === names.length &&
      names.every((name) => typeof name === "string" && INPUT_NAMES[kind].test(name)),
  );
}

const ALLOWED_JOB_KEYS = new Set([
  "name",
  "node-test",
  "unittest",
  "python",
  "command",
  "cwd",
  "env",
  "cost",
  "after",
  "checker",
  "sandbox",
  "expect",
  "slots",
  "installed",
  "finally",
]);

function isPlainObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isPositiveInt(v) {
  return typeof v === "number" && Number.isInteger(v) && v >= 1;
}

function loadAndValidatePlan(repoRoot) {
  const planPath = join(repoRoot, "script", "test-plan.json");
  if (!existsSync(planPath)) {
    return { error: "file does not exist", path: planPath };
  }
  let raw;
  try {
    raw = JSON.parse(readFileSync(planPath, "utf8"));
  } catch (err) {
    return { error: `invalid JSON (${err.message})`, path: planPath };
  }
  if (!isPlainObject(raw)) return { error: "top-level value must be an object", path: planPath };
  for (const k of Object.keys(raw)) {
    if (!ALLOWED_TOP_KEYS.has(k)) return { error: `unknown top-level property "${k}"`, path: planPath };
  }
  if (raw.schema !== "test-plan.v1") {
    return { error: `schema must be "test-plan.v1"`, path: planPath };
  }
  if (!Array.isArray(raw.jobs) || raw.jobs.length === 0) {
    return { error: "jobs must be a non-empty array", path: planPath };
  }

  // receipt_blockers here and each job's sandbox below are checked only for other programs that read the plan.
  if (
    raw.receipt_blockers !== undefined &&
    (!Array.isArray(raw.receipt_blockers) || !raw.receipt_blockers.every(isSafeRelPath))
  ) {
    return { error: "receipt_blockers must be an array of relative paths", path: planPath };
  }
  if (raw.inputs !== undefined && !areInputs(raw.inputs)) {
    return { error: "inputs may hold programs and env, each an array of plain names", path: planPath };
  }
  if (raw.reuse_unaffected !== undefined && typeof raw.reuse_unaffected !== "boolean") {
    return { error: "reuse_unaffected must be true or false", path: planPath };
  }

  const entryNames = new Set();
  const expandedJobs = [];
  const expandedNameSet = new Set();
  const entryToExpanded = new Map();
  const entryIsFinally = new Map();
  const groupExpects = [];

  for (let idx = 0; idx < raw.jobs.length; idx += 1) {
    const entry = raw.jobs[idx];
    if (!isPlainObject(entry)) return { error: `jobs[${idx}] must be an object`, path: planPath };
    for (const k of Object.keys(entry)) {
      if (!ALLOWED_JOB_KEYS.has(k)) return { error: `jobs[${idx}] has unknown property "${k}"`, path: planPath };
    }
    if (typeof entry.name !== "string" || entry.name.trim().length === 0) {
      return { error: `jobs[${idx}].name must be a non-empty string`, path: planPath };
    }
    if (entryNames.has(entry.name)) {
      return { error: `duplicate plan entry name "${entry.name}"`, path: planPath };
    }
    entryNames.add(entry.name);

    const kinds = ["node-test", "unittest", "command"].filter((k) => entry[k] !== undefined);
    if (kinds.length !== 1) {
      return {
        error: `job "${entry.name}" must specify exactly one of node-test, unittest, or command`,
        path: planPath,
      };
    }
    const kind = kinds[0];
    if (kind === "unittest") {
      if (
        !Array.isArray(entry.python) ||
        entry.python.length === 0 ||
        !entry.python.every((s) => typeof s === "string" && s.length > 0)
      ) {
        return { error: `unittest job "${entry.name}" requires non-empty python argument array`, path: planPath };
      }
    } else if (entry.python !== undefined) {
      return { error: `job "${entry.name}" may only set python when kind is unittest`, path: planPath };
    }

    let cwdRel = ".";
    if (entry.cwd !== undefined) {
      if (!isSafeRelPath(entry.cwd)) {
        return { error: `job "${entry.name}" has invalid cwd "${entry.cwd}"`, path: planPath };
      }
      const absCwd = resolve(repoRoot, entry.cwd);
      if (!isInsideDir(repoRoot, absCwd) || !existsSync(absCwd) || !statSync(absCwd).isDirectory()) {
        return { error: `job "${entry.name}" cwd "${entry.cwd}" does not exist inside repository`, path: planPath };
      }
      cwdRel = entry.cwd;
    }

    const jobEnv = {};
    if (entry.env !== undefined) {
      if (!isPlainObject(entry.env)) return { error: `job "${entry.name}" env must be an object`, path: planPath };
      for (const [ek, ev] of Object.entries(entry.env)) {
        if (typeof ev !== "string") return { error: `job "${entry.name}" env.${ek} must be a string`, path: planPath };
        if (FORBIDDEN_GIT_ENV.includes(ek)) {
          return { error: `job "${entry.name}" must not set ${ek}`, path: planPath };
        }
        jobEnv[ek] = ev;
      }
    }

    let cost = null;
    if (entry.cost !== undefined) {
      if (typeof entry.cost !== "number" || !Number.isFinite(entry.cost) || entry.cost < 0) {
        return { error: `job "${entry.name}" cost must be a non-negative number`, path: planPath };
      }
      cost = entry.cost;
    }

    const isFinally = entry.finally === true;
    if (entry.finally !== undefined && typeof entry.finally !== "boolean") {
      return { error: `job "${entry.name}" finally must be a boolean`, path: planPath };
    }
    entryIsFinally.set(entry.name, isFinally);

    const after = [];
    if (entry.after !== undefined) {
      if (isFinally) return { error: `finally job "${entry.name}" cannot declare after`, path: planPath };
      if (!Array.isArray(entry.after)) return { error: `job "${entry.name}" after must be an array`, path: planPath };
      const seenAfter = new Set();
      for (const a of entry.after) {
        if (typeof a !== "string" || a.trim().length === 0) {
          return { error: `job "${entry.name}" after entries must be non-empty strings`, path: planPath };
        }
        if (seenAfter.has(a)) return { error: `job "${entry.name}" has duplicate after "${a}"`, path: planPath };
        seenAfter.add(a);
        after.push(a);
      }
    }

    if (entry.sandbox !== undefined && typeof entry.sandbox !== "boolean") {
      return { error: `job "${entry.name}" sandbox must be a boolean`, path: planPath };
    }
    const checker = entry.checker === true;
    if (entry.checker !== undefined && typeof entry.checker !== "boolean") {
      return { error: `job "${entry.name}" checker must be a boolean`, path: planPath };
    }
    const installed = entry.installed === true;
    if (entry.installed !== undefined && typeof entry.installed !== "boolean") {
      return { error: `job "${entry.name}" installed must be a boolean`, path: planPath };
    }
    let slots = 1;
    if (entry.slots !== undefined) {
      if (!isPositiveInt(entry.slots)) {
        return { error: `job "${entry.name}" slots must be a positive integer`, path: planPath };
      }
      slots = entry.slots;
    }

    const jobCwd = resolve(repoRoot, cwdRel);
    // Expand targets by kind.
    let targets = [];
    if (kind === "node-test") {
      const pattern = entry["node-test"];
      if (typeof pattern !== "string" || !isSafeRelPath(pattern)) {
        return { error: `job "${entry.name}" node-test must be a relative path or glob`, path: planPath };
      }
      const matched = expandRepoGlob(repoRoot, pattern);
      if (matched.length === 0) {
        return { error: `job "${entry.name}" pattern "${pattern}" matched no files`, path: planPath };
      }
      targets = matched.map((file) => {
        const absFile = resolve(repoRoot, file);
        const runArg = relative(jobCwd, absFile) || file;
        return {
          jobName: matched.length === 1 && !hasGlobMeta(pattern) ? entry.name : file,
          targetKey: file,
          filePath: absFile,
          argv: [
            process.execPath,
            "--test",
            "--test-timeout=300000",
            "--test-concurrency=1",
            "--test-reporter=spec",
            runArg,
          ],
        };
      });
    } else if (kind === "unittest") {
      const spec = entry.unittest;
      if (typeof spec === "string") {
        if (!isSafeRelPath(spec)) {
          return { error: `job "${entry.name}" unittest glob must be a relative path or glob`, path: planPath };
        }
        const matched = expandRepoGlob(repoRoot, spec);
        if (matched.length === 0) {
          return { error: `job "${entry.name}" pattern "${spec}" matched no files`, path: planPath };
        }
        const places = JSON.stringify(matched.map((file) => resolve(repoRoot, file)));
        targets = matched.map((file) => {
          const absFile = resolve(repoRoot, file);
          const runArg = relative(jobCwd, absFile) || file;
          return {
            jobName: matched.length === 1 && !hasGlobMeta(spec) ? entry.name : file,
            targetKey: file,
            filePath: absFile,
            argv: [...entry.python, "-c", UNITTEST_ONCE, places, runArg],
          };
        });
      } else if (
        Array.isArray(spec) &&
        spec.length > 0 &&
        spec.every((s) => typeof s === "string" && s.trim().length > 0)
      ) {
        const seenMod = new Set();
        for (const item of spec) {
          if (seenMod.has(item))
            return { error: `job "${entry.name}" has duplicate unittest target "${item}"`, path: planPath };
          seenMod.add(item);
        }
        const placeOf = (item) => (existsSync(resolve(repoRoot, item)) ? resolve(repoRoot, item) : item);
        const places = JSON.stringify(spec.map(placeOf));
        targets = spec.map((item) => {
          const absCand = resolve(repoRoot, item);
          const isFile = existsSync(absCand);
          const runArg = isFile ? relative(jobCwd, absCand) || item : item;
          return {
            jobName: spec.length === 1 ? entry.name : item,
            targetKey: item,
            filePath: isFile ? absCand : null,
            argv: [...entry.python, "-c", UNITTEST_ONCE, places, runArg],
          };
        });
      } else {
        return {
          error: `job "${entry.name}" unittest must be a glob string or non-empty string array`,
          path: planPath,
        };
      }
    } else {
      const cmd = entry.command;
      if (!Array.isArray(cmd) || cmd.length === 0 || !cmd.every((s) => typeof s === "string" && s.length > 0)) {
        return { error: `job "${entry.name}" command must be a non-empty array of strings`, path: planPath };
      }
      targets = [{ jobName: entry.name, targetKey: entry.name, filePath: null, argv: cmd }];
    }

    // Validate expect.
    const perTargetExpect = new Map();
    if (entry.expect !== undefined) {
      if (isPositiveInt(entry.expect)) {
        if (targets.length === 1) {
          perTargetExpect.set(targets[0].jobName, entry.expect);
        } else {
          groupExpects.push({
            entryName: entry.name,
            expected: entry.expect,
            memberNames: targets.map((t) => t.jobName),
          });
        }
      } else if (kind !== "command" && isPlainObject(entry.expect) && Object.keys(entry.expect).length > 0) {
        const validKeys = new Set(targets.map((t) => t.targetKey));
        const keyToJobName = new Map(targets.map((t) => [t.targetKey, t.jobName]));
        for (const [ek, ev] of Object.entries(entry.expect)) {
          if (!isPositiveInt(ev)) {
            return { error: `job "${entry.name}" expect["${ek}"] must be a positive integer`, path: planPath };
          }
          if (!validKeys.has(ek)) {
            return {
              error: `job "${entry.name}" expect key "${ek}" does not match any expanded target`,
              path: planPath,
            };
          }
          perTargetExpect.set(keyToJobName.get(ek), ev);
        }
      } else {
        return { error: `job "${entry.name}" has invalid expect value`, path: planPath };
      }
    }

    const memberNames = [];
    for (const target of targets) {
      if (expandedNameSet.has(target.jobName)) {
        return { error: `duplicate expanded job name "${target.jobName}"`, path: planPath };
      }
      expandedNameSet.add(target.jobName);
      memberNames.push(target.jobName);
      let fileSize = 0;
      if (target.filePath) {
        try {
          fileSize = statSync(target.filePath).size;
        } catch {
          fileSize = 0;
        }
      }
      expandedJobs.push({
        name: target.jobName,
        entryName: entry.name,
        targetKey: target.targetKey,
        kind,
        argv: target.argv,
        cwd: resolve(repoRoot, cwdRel),
        env: jobEnv,
        cost,
        fileSize,
        rawAfter: after,
        deps: [],
        checker,
        expect: perTargetExpect.get(target.jobName) ?? null,
        slots,
        installed,
        finally: isFinally,
        planIndex: expandedJobs.length,
      });
    }
    entryToExpanded.set(entry.name, memberNames);
  }

  // Resolve `after` references to expanded job names and validate non-finally & acyclicity.
  const jobByName = new Map(expandedJobs.map((j) => [j.name, j]));
  for (const job of expandedJobs) {
    const resolvedDeps = new Set();
    for (const ref of job.rawAfter) {
      if (entryToExpanded.has(ref)) {
        if (entryIsFinally.get(ref)) {
          return { error: `job "${job.name}" cannot depend on finally entry "${ref}"`, path: planPath };
        }
        for (const m of entryToExpanded.get(ref)) resolvedDeps.add(m);
      } else if (jobByName.has(ref)) {
        if (jobByName.get(ref).finally) {
          return { error: `job "${job.name}" cannot depend on finally job "${ref}"`, path: planPath };
        }
        resolvedDeps.add(ref);
      } else {
        return { error: `job "${job.name}" after target "${ref}" does not exist`, path: planPath };
      }
    }
    job.deps = [...resolvedDeps];
  }

  // Detect cycles in `after` graph.
  const state = new Map(); // 0=unvisited, 1=visiting, 2=visited
  function dfs(name) {
    const st = state.get(name) || 0;
    if (st === 1) return true;
    if (st === 2) return false;
    state.set(name, 1);
    const job = jobByName.get(name);
    for (const dep of job.deps) {
      if (dfs(dep)) return true;
    }
    state.set(name, 2);
    return false;
  }
  for (const job of expandedJobs) {
    if (dfs(job.name)) {
      return { error: `after dependency cycle involving "${job.name}"`, path: planPath };
    }
  }

  return {
    path: planPath,
    jobs: expandedJobs,
    inputs: raw.inputs,
    reuseUnaffected: raw.reuse_unaffected === true,
    entryToExpanded,
    groupExpects,
  };
}

// ---------------------------------------------------------------------------
// Workers, durations cache, and output counter parsing
// ---------------------------------------------------------------------------

// On platforms that inherit open descriptors, explicitly replace the caller's
// results channel in the worker helper and every job leader. A read-only null
// device works whether the original channel was a file, pipe or socket.
function childStdio(resultsFd) {
  const stdio = ["pipe", "pipe", "pipe"];
  if (resultsFd !== null) {
    fstatSync(resultsFd);
    // Node skips holes when normalizing stdio, so keep every lower slot explicit.
    while (stdio.length < resultsFd) stdio.push("ignore");
    stdio.push(openSync("/dev/null", "r"));
  }
  return stdio;
}

function resolveWorkerBudget(repoRoot, stdio) {
  const cpuCount = typeof availableParallelism === "function" ? availableParallelism() : cpus().length;
  const leaseRaw = process.env.TEST_LEASE_CORES || "";
  const hasValidLease = /^[1-9][0-9]{0,8}$/.test(leaseRaw);
  const leasedCores = hasValidLease ? Number(leaseRaw) : Math.max(1, cpuCount - 1);

  let workerLimit = leasedCores;
  const helper = join(repoRoot, "script", "test-workers");
  if (existsSync(helper)) {
    const res = spawnSync(helper, [], { cwd: repoRoot, env: process.env, encoding: "utf8", stdio });
    if (res.status === 0 && (hasValidLease || leaseRaw === "")) {
      const out = (res.stdout || "").trim();
      if (/^[1-9][0-9]*$/.test(out)) {
        const parsed = Number(out);
        if (Number.isSafeInteger(parsed) && parsed >= 1) workerLimit = parsed;
      }
    }
  }
  return { leased: hasValidLease, leasedCores, workerLimit };
}

// Where job times are kept: in this checkout, which is the working copy that holds this file, and beside the saved
// passes for every other working copy of the repository on this computer, such as a new clone or a Git worktree.
function durationFiles(repoRoot, stdio) {
  const files = [join(repoRoot, ".test-cache", "durations.json")];
  const folder = recordsFolder();
  const env = { ...process.env };
  for (const k of FORBIDDEN_GIT_ENV) delete env[k];
  const origin =
    folder === null
      ? null
      : spawnSync("git", ["-C", repoRoot, "config", "remote.origin.url"], { env, encoding: "utf8", stdio });
  const name = origin?.status === 0 ? repositoryName(origin.stdout) : null;
  if (name !== null) files.push(join(folder, "durations", `${name}.json`));
  return files.map((path) => ({ path, base: existingFolder(path) }));
}

// The last two parts of a repository's address, such as example__tool, or null.
function repositoryName(origin) {
  const named = origin.trim().match(/([\w.-]+)[/:]([\w.-]+?)(?:\.git)?\/?$/);
  return named ? `${named[1]}__${named[2]}` : null;
}

// The closest folder above a path that is there now.
function existingFolder(path) {
  const parent = dirname(path);
  return parent === path || existsSync(parent) ? parent : existingFolder(parent);
}

function readDurations(path) {
  try {
    const data = JSON.parse(readFileSync(path, "utf8"));
    if (!isPlainObject(data)) return {};
    const clean = {};
    for (const [k, v] of Object.entries(data)) {
      if (typeof v === "number" && Number.isFinite(v) && v >= 0) clean[k] = v;
    }
    return clean;
  } catch {
    return {};
  }
}

function saveDurations({ path, base }, updates) {
  // A folder that was there at the start and is gone now was removed on purpose, so it stays away.
  if (Object.keys(updates).length === 0 || !existsSync(base)) return;
  const folder = dirname(path);
  const tmpPath = join(folder, `.durations.${process.pid}.tmp`);
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const merged = { ...readDurations(path), ...updates };
    writeFileSync(tmpPath, `${JSON.stringify(merged, null, 2)}\n`, { mode: 0o600 });
    chmodSync(tmpPath, 0o600);
    renameSync(tmpPath, path);
  } catch {
    try {
      unlinkSync(tmpPath);
    } catch {
      // ignore
    }
  }
}

// The count a job's expect is checked against: its tests, or its real-terminal checks when it reports no tests.
function countedTests(counters) {
  if (counters.tests === 0 && counters.screens > 0) {
    return { count: counters.screens, key: "test_pool_expect_short_screens" };
  }
  return { count: counters.tests, key: "test_pool_expect_short" };
}

function parseJobCounters(output) {
  const counters = { tests: 0, pass: 0, fail: 0, cancelled: 0, skipped: 0, screens: 0, screensPass: 0, screensFail: 0 };
  const lines = output.split(/\r?\n/);

  // 1. node --test spec & TAP summary lines
  let foundNodeSummary = false;
  for (const line of lines) {
    const m = line.match(/^(?:ℹ|#) (tests|pass|fail|cancelled|skipped) (\d+)$/);
    if (m) {
      foundNodeSummary = true;
      counters[m[1]] += Number(m[2]);
    }
  }

  // 2. Python unittest -v summary lines
  if (!foundNodeSummary) {
    let utRan = 0;
    let utFail = 0;
    let utSkip = 0;
    for (let i = 0; i < lines.length; i += 1) {
      const mRan = lines[i].match(/^Ran (\d+) tests? in /);
      if (mRan) {
        const n = Number(mRan[1]);
        utRan += n;
        // Look ahead up to 3 lines for OK / FAILED (...)
        for (let j = i + 1; j < Math.min(lines.length, i + 4); j += 1) {
          const stLine = lines[j].trim();
          if (stLine.startsWith("OK") || stLine.startsWith("FAILED")) {
            const mFail = stLine.match(/(?:^|[(,]\s*)failures=(\d+)/);
            const mErr = stLine.match(/(?:^|[(,]\s*)errors=(\d+)/);
            const mSkip = stLine.match(/(?:^|[(,]\s*)skipped=(\d+)/);
            if (mFail) utFail += Number(mFail[1]);
            if (mErr) utFail += Number(mErr[1]);
            if (mSkip) utSkip += Number(mSkip[1]);
            break;
          }
        }
      }
    }
    if (utRan > 0) {
      counters.tests += utRan;
      counters.fail += utFail;
      counters.skipped += utSkip;
      counters.pass += Math.max(0, utRan - utFail - utSkip);
    }
  }

  // 3. Nested standard pool summary lines
  if (!foundNodeSummary && counters.tests === 0) {
    for (const line of lines) {
      const mTests = line.match(/^Tests: (\d+) total, (\d+) pass, (\d+) fail, (\d+) cancelled, (\d+) skipped\.$/);
      if (mTests) {
        counters.tests += Number(mTests[1]);
        counters.pass += Number(mTests[2]);
        counters.fail += Number(mTests[3]);
        counters.cancelled += Number(mTests[4]);
        counters.skipped += Number(mTests[5]);
      }
      const mScreens = line.match(/^Real-terminal checks: (\d+) total, (\d+) pass, (\d+) fail\.$/);
      if (mScreens) {
        counters.screens += Number(mScreens[1]);
        counters.screensPass += Number(mScreens[2]);
        counters.screensFail += Number(mScreens[3]);
      }
    }
  }

  // 4. Visual real-terminal check lines (only if not already counted via nested pool summary)
  if (counters.screens === 0) {
    for (const line of lines) {
      if (/^ok {3}\S+$/.test(line)) {
        counters.screens += 1;
        counters.screensPass += 1;
      } else if (/^FAIL \S+$/.test(line)) {
        counters.screens += 1;
        counters.screensFail += 1;
      }
    }
  }
  return counters;
}

// ---------------------------------------------------------------------------
// Leftovers inspection and link-safe cleanup
// ---------------------------------------------------------------------------

// Names directly inside folder, or none when it cannot be read.
function listNames(folder) {
  try {
    return readdirSync(folder).sort();
  } catch {
    return [];
  }
}

function listRelativeEntries(rootDir) {
  const found = [];
  function walk(dir, prefix) {
    let names;
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    names.sort();
    for (const name of names) {
      const full = join(dir, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      let st;
      try {
        st = lstatSync(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink() || !st.isDirectory()) {
        found.push(rel);
      } else {
        const before = found.length;
        walk(full, rel);
        if (found.length === before) found.push(`${rel}/`);
      }
    }
  }
  walk(rootDir, "");
  return found;
}

function removeLinkSafe(targetPath) {
  let st;
  try {
    st = lstatSync(targetPath);
  } catch (err) {
    if (err && err.code === "ENOENT") return;
    throw err;
  }
  if (st.isSymbolicLink() || !st.isDirectory()) {
    try {
      unlinkSync(targetPath);
    } catch {
      // Best effort. The folder that holds the target is not the pool's, so its permissions stay as they are.
    }
    return;
  }
  // Directory: restore owner rwx so read-only directories can be listed and unlinked.
  try {
    chmodSync(targetPath, (st.mode & 0o777) | 0o700);
  } catch {
    // best effort
  }
  let entries = [];
  try {
    entries = readdirSync(targetPath);
  } catch {
    entries = [];
  }
  for (const name of entries) {
    removeLinkSafe(join(targetPath, name));
  }
  try {
    rmdirSync(targetPath);
  } catch {
    // best effort
  }
}

function folderIdentity(path) {
  try {
    const st = lstatSync(path, { bigint: true });
    return `${st.dev}:${st.ino}`;
  } catch {
    return null;
  }
}

// A path's name with every symbolic link in it resolved, the last part included. The parts of a path that do
// not exist yet keep their names.
function canonicalPath(path) {
  try {
    return realpathSync(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(canonicalPath(parent), basename(path));
  }
}

// A folder named two ways, such as through a symbolic link in a parent folder, is recorded once, under its first name.
function recordFolder(recorded, path) {
  try {
    const st = lstatSync(path, { bigint: true });
    const ident = `${st.dev}:${st.ino}`;
    if (st.isDirectory() && ![...recorded.values()].includes(ident)) recorded.set(path, ident);
  } catch {
    // not there: nothing to record
  }
}

// Remove a recorded folder by moving it into a fresh sibling folder and checking it there.
// Returns a report line when the folder at the path was not the recorded one.
function quarantineRemove(path, ident, emptyOnly, label) {
  if (emptyOnly) {
    try {
      if (readdirSync(path).length > 0) return null;
    } catch {
      return null;
    }
  }
  let quarantine;
  try {
    quarantine = mkdtempSync(`${path}.removing.`);
  } catch {
    if (!emptyOnly && folderIdentity(path) === ident) removeLinkSafe(path);
    return null;
  }
  const moved = join(quarantine, "dir");
  try {
    renameSync(path, moved);
  } catch (err) {
    removeLinkSafe(quarantine);
    if (err && err.code === "ENOENT") return fmt("test_pool_folder_missing", { path: label });
    if (!emptyOnly && folderIdentity(path) === ident) removeLinkSafe(path);
    return null;
  }
  if (folderIdentity(moved) !== ident) {
    return fmt("test_pool_folder_replaced_preserved", { path: label, preserved: moved });
  }
  if (emptyOnly) {
    try {
      rmdirSync(moved);
    } catch {
      try {
        renameSync(moved, path);
      } catch {
        return fmt("test_pool_folder_replaced_preserved", { path: label, preserved: moved });
      }
    }
  }
  removeLinkSafe(quarantine);
  return null;
}

// Remove recorded folders deepest first, leaving in place any folder deleted, moved, or replaced during the run.
// The folders that contain such a folder stay in place too. Reports name the job whose folder held it.
function removeRecordedFolders(recorded, emptyOnly, unrecorded, jobDirs) {
  const label = (path) => {
    for (const [jobDir, name] of jobDirs) {
      if (isInsideDir(jobDir, path)) return `${path} (job ${name})`;
    }
    return path;
  };
  const reports = [];
  const lost = [];
  const depth = (p) => p.split("/").length;
  const byDepth = [...recorded.keys()].sort((a, b) => depth(a) - depth(b));
  for (const path of byDepth) {
    if (lost.some((gone) => isInsideDir(gone, path))) continue;
    const ident = folderIdentity(path);
    if (ident !== recorded.get(path)) {
      lost.push(path);
      const key = ident === null ? "test_pool_folder_missing" : "test_pool_folder_replaced";
      reports.push(fmt(key, { path: label(path) }));
    }
  }
  const kept = [...lost];
  const skipped = (path) => lost.some((gone) => isInsideDir(gone, path)) || kept.some((k) => isInsideDir(path, k));
  // An owned path the pool did not record goes first, so an emptied run root it does not own can be removed after it.
  // One that holds recorded folders, such as a run root given as a symbolic link, goes after them.
  const holders = unrecorded.filter((p) => byDepth.some((r) => isInsideDir(p, r)));
  for (const path of unrecorded) {
    if (!holders.includes(path) && !skipped(path)) removeLinkSafe(path);
  }
  for (const path of [...byDepth].reverse()) {
    if (skipped(path)) continue;
    const report = quarantineRemove(path, recorded.get(path), emptyOnly.has(path), label(path));
    if (report !== null) {
      reports.push(report);
      kept.push(path);
    }
  }
  for (const path of holders) {
    if (!skipped(path)) removeLinkSafe(path);
  }
  return reports;
}

// ---------------------------------------------------------------------------
// Saved passes: a job that passed on exactly this code does not need another run
// ---------------------------------------------------------------------------

const RECORD_SCHEMA = "test-record.v1";
const SAVE_INTERVAL_MS = 2000;
const DAY_MS = 86_400_000;

// Where passes are saved. An empty TEST_RECORDS_DIR turns saving off.
function recordsFolder() {
  const set = process.env.TEST_RECORDS_DIR;
  if (set !== undefined) return isAbsolute(set) ? set : null;
  const state = process.env.XDG_STATE_HOME;
  return join(state && isAbsolute(state) ? state : join(homedir(), ".local", "state"), "test-records");
}

// Names the checkout's exact content, uncommitted and untracked files included, as Git would name it once committed.
// It works on a private index and object folder, so it changes nothing in the repository.
function openCodeReader(repoRoot, stdio) {
  const env = { ...process.env };
  for (const k of FORBIDDEN_GIT_ENV) delete env[k];
  const git = (args, own = {}) => {
    // A split index would put its shared part into the repository and delete the part the repository's own index uses.
    const command = ["-C", repoRoot, "-c", "core.fsmonitor=false", "-c", "core.splitIndex=false", ...args];
    const options = { env: { ...env, ...own }, encoding: "utf8", stdio, maxBuffer: Number.POSITIVE_INFINITY };
    const r = spawnSync("git", command, options);
    return r.status === 0 ? r.stdout.trim() : null;
  };
  const top = git(["rev-parse", "--show-toplevel"]);
  if (top === null || canonicalPath(top) !== canonicalPath(repoRoot)) return null;
  const paths = ["index", "objects"].map((name) => git(["rev-parse", "--git-path", name]));
  if (paths.includes(null)) return null;
  const [index, objects] = paths.map((path) => resolve(repoRoot, path));
  const dir = mkdtempSync(join(tmpdir(), "test-code-"));
  // The folder goes however the pool ends.
  process.once("exit", () => removeLinkSafe(dir));
  const own = {
    GIT_INDEX_FILE: join(dir, "index"),
    GIT_OBJECT_DIRECTORY: join(dir, "objects"),
    GIT_ALTERNATE_OBJECT_DIRECTORIES: objects,
  };
  mkdirSync(own.GIT_OBJECT_DIRECTORY);
  if (existsSync(index)) {
    copyFileSync(index, own.GIT_INDEX_FILE);
    // Git rereads a file as new as its index. An older time on the copy keeps that check.
    const saved = Math.floor(statSync(index).mtimeMs / 1000);
    utimesSync(own.GIT_INDEX_FILE, saved, saved);
  }
  return {
    tree: () => (git(["add", "-A"], own) === null ? null : git(["write-tree"], own)),
    // New and deleted files that the repository's own index does not have yet.
    notAdded: () => git(["ls-files", "--others", "--deleted", "--exclude-standard"]),
    list: (tree) => git(["ls-tree", "-r", "-t", "-z", "--full-tree", tree], own),
    // Where Git keeps this checkout's data. In a worktree, a part of it is in a folder that all worktrees share.
    places() {
      const [own, shared] = ["--absolute-git-dir", "--git-common-dir"].map((flag) => git(["rev-parse", flag]));
      if (own === null || shared === null) return null;
      const linked = !lstatSync(join(repoRoot, ".git")).isDirectory();
      return { own, shared: canonicalPath(resolve(repoRoot, shared)), objects, linked };
    },
    origin: () => git(["config", "remote.origin.url"]) ?? "",
    // The commit of the checkout that tracks a file, here or elsewhere, or null.
    commitOf(path) {
      const at = ["-C", dirname(path)];
      return git([...at, "ls-files", "--", basename(path)]) ? git([...at, "rev-parse", "HEAD"]) : null;
    },
    close: () => removeLinkSafe(dir),
  };
}

function digest(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(value)}\n`, { mode: 0o600 });
    renameSync(tmp, path);
  } catch (error) {
    removeLinkSafe(tmp);
    throw error;
  }
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function supportsPlatform(list, value) {
  if (!Array.isArray(list) || list.length === 0) return true;
  return !list.includes(`!${value}`) && (list.includes(value) || list.every((x) => x.startsWith("!")));
}

// Why the installed packages may differ from what the lockfiles name, or null when they match.
function packagesProblem(repoRoot) {
  const lock = readJson(join(repoRoot, "package-lock.json"))?.packages;
  if (isPlainObject(lock) && Object.keys(lock).some((key) => key !== "")) {
    const found = readJson(join(repoRoot, "node_modules", ".package-lock.json"))?.packages ?? {};
    const same = (key, pkg) => {
      const have = found[key];
      if (have) return ["version", "integrity", "resolved"].every((field) => pkg[field] === have[field]);
      const optional = pkg.optional || pkg.devOptional || pkg.peer;
      return (
        Boolean(optional) || !supportsPlatform(pkg.os, process.platform) || !supportsPlatform(pkg.cpu, process.arch)
      );
    };
    const wanted = Object.entries(lock).filter(([key]) => key !== "");
    if (!wanted.every(([key, pkg]) => same(key, pkg)) || Object.keys(found).some((key) => key && !lock[key])) {
      return "node_modules does not match package-lock.json";
    }
  }
  return venvProblem(repoRoot);
}

function venvProblem(repoRoot) {
  return venvMatches(repoRoot) ? null : ".venv does not match uv.lock";
}

// Whether each package in .venv has a version uv.lock names. A checkout with no .venv holds nothing stale.
function venvMatches(repoRoot) {
  let lock;
  try {
    lock = readFileSync(join(repoRoot, "uv.lock"), "utf8");
  } catch {
    return true;
  }
  const plain = (name) => name.toLowerCase().replace(/[-_.]+/g, "-");
  const versions = new Map();
  for (const block of lock.split("[[package]]").slice(1)) {
    const name = /^name = "([^"]+)"$/m.exec(block)?.[1];
    if (!name) continue;
    if (!versions.has(plain(name))) versions.set(plain(name), new Set());
    const version = /^version = "([^"]+)"$/m.exec(block)?.[1];
    if (version) versions.get(plain(name)).add(version);
  }
  const lib = join(repoRoot, ".venv", "lib");
  for (const python of listNames(lib)) {
    for (const entry of listNames(join(lib, python, "site-packages"))) {
      const installed = /^(.+?)-([^-]+)\.dist-info$/.exec(entry);
      if (!installed) continue;
      const allowed = versions.get(plain(installed[1]));
      if (!allowed || (allowed.size > 0 && !allowed.has(installed[2]))) return false;
    }
  }
  return true;
}

// What a unittest job said about tests that another job runs too.
function repeatLines(output) {
  const shown = (path) => relative(canonicalPath(REPO_ROOT), canonicalPath(path));
  return [...output.matchAll(/^test-pool-repeat (\[.*\])$/gm)].flatMap(([, row]) => {
    let fields;
    try {
      fields = JSON.parse(row);
    } catch {
      return [];
    }
    const [name, file, first, place, imported, count] = fields;
    // A test can print such a line too.
    if (![name, file, first, place].every((field) => typeof field === "string") || !Number.isInteger(count)) return [];
    const key = imported ? "test_pool_repeat_imported" : "test_pool_repeat_inherited";
    return fmt(key, { case: name, file: shown(file), count, first, place: shown(place) });
  });
}

function countersFromWire({ screens_pass, screens_fail, ...counts }) {
  return { ...counts, screensPass: screens_pass, screensFail: screens_fail };
}

function countersToWire({ screensPass, screensFail, ...counts }) {
  return { ...counts, screens_pass: screensPass, screens_fail: screensFail };
}

// What the plan says its tests depend on outside the code: each program's version, and a digest of each setting.
function readInputs(inputs, stdio) {
  // A program written for Node, such as pi, would otherwise leave a compile cache in the caller's temporary folder.
  const probeEnv = { ...process.env, NODE_DISABLE_COMPILE_CACHE: "1" };
  const programs = {};
  for (const name of inputs.programs ?? []) {
    const r = spawnSync(name, ["--version"], { encoding: "utf8", env: probeEnv, stdio });
    programs[name] = r.status === 0 ? r.stdout.trim() : null;
  }
  const env = {};
  for (const name of inputs.env ?? []) {
    const value = process.env[name];
    env[name] = value === undefined ? null : createHash("sha256").update(value).digest("hex");
  }
  return { programs, env };
}

// The path of the program that a start by name finds, or null. A folder, or a file that cannot be executed, is passed
// over.
function programPath(name) {
  const runs = (path) => {
    try {
      accessSync(path, constants.X_OK);
      return statSync(path).isFile();
    } catch {
      return false;
    }
  };
  const folder = (process.env.PATH ?? "").split(":").find((entry) => runs(join(entry, name)));
  return folder === undefined ? null : join(folder, name);
}

// The version of the python3 on PATH, or "none". On a Mac, /usr/bin/python3 stands in for the one in Apple's developer
// tools, and starting it without them opens a dialog that asks to install them. It then counts as missing.
function pythonVersion(stdio) {
  const read = (command, args) => {
    const r = spawnSync(command, args, { encoding: "utf8", stdio });
    return r.status === 0 ? r.stdout.trim() : null;
  };
  const found = programPath("python3");
  const standIn = found !== null && canonicalPath(found) === "/usr/bin/python3";
  if (process.platform === "darwin" && standIn && read("xcode-select", ["-p"]) === null) return "none";
  return read("python3", ["--version"])?.replace(/^Python /, "") ?? "none";
}

// The saved passes for this checkout, or null when it is not a Git checkout or saving is off.
function openRecords(repoRoot, stdio, { inputs: planInputs, reuseUnaffected }, ownedPaths) {
  const folder = recordsFolder();
  const holdsFolder = (path) => folder !== null && isInsideDir(canonicalPath(path), canonicalPath(folder));
  const doomed = ownedPaths.find(holdsFolder);
  const code = folder === null ? null : openCodeReader(repoRoot, stdio);
  if (code === null) return null;
  const tree = code.tree();
  const notAdded = code.notAdded();
  if (!tree || notAdded === null) {
    code.close();
    return null;
  }
  const runtimes = { node: process.version.slice(1), python: pythonVersion(stdio) };
  const inputs = planInputs === undefined ? null : readInputs(planInputs, stdio);
  const platform = `${process.platform}-${process.arch}`;
  const host = hostname().split(".")[0];
  const requireAll = process.env.CHECK_REQUIRE_ALL ?? "";
  const dir = join(folder, tree);
  const keyFor = (name) => {
    // A job that asks Git for its files does not see one that is not added, so its pass counts only in that state.
    const state = [...(inputs === null ? [] : [inputs]), ...(notAdded === "" ? [] : [notAdded])];
    return digest([name, platform, runtimes.node, runtimes.python, ...state]);
  };
  const pathFor = (name) => join(dir, `${keyFor(name)}.json`);
  const footprints = reuseUnaffected ? openFootprints(folder, code, tree, keyFor, planInputs?.programs ?? []) : null;
  // A job may install node_modules, so a checkout without it is judged when a pass is saved. A stale .venv never waits.
  const hadPackages = existsSync(join(repoRoot, "node_modules"));
  const stale = hadPackages ? packagesProblem(repoRoot) : venvProblem(repoRoot);
  let problem = stale;
  if (doomed !== undefined) problem = `${folder} is inside ${doomed}, which this run deletes`;
  let waiting = [];
  let unsaved = false;
  let lastSave = Date.now();
  let pruned = false;

  const forget = (name) => {
    waiting = waiting.filter(({ record }) => record.name !== name);
    footprints?.forget(name);
    try {
      unlinkSync(pathFor(name));
    } catch {
      // Nothing was saved for this job.
    }
  };

  const prune = () => {
    pruned = true;
    const days = /^[1-9][0-9]{0,5}$/.test(process.env.TEST_RECORDS_DAYS ?? "")
      ? Number(process.env.TEST_RECORDS_DAYS)
      : 30;
    for (const name of listNames(folder)) {
      const path = join(folder, name);
      if (!/^[0-9a-f]{40,64}$/.test(name) || name === tree) continue;
      try {
        if (lstatSync(path).mtimeMs < Date.now() - days * DAY_MS) removeLinkSafe(path);
      } catch {
        // Another run removed it.
      }
    }
    footprints?.prune(Date.now() - days * DAY_MS);
  };

  const unchanged = () => code.tree() === tree && code.notAdded() === notAdded;

  const save = (last = false) => {
    lastSave = Date.now();
    if (waiting.length === 0) return;
    if (problem === null && !unchanged()) problem = "files changed during the run";
    if (problem === null) {
      const mismatch = packagesProblem(repoRoot);
      // A later job may still install the packages, so these passes wait.
      if (mismatch !== null && !hadPackages && !last && venvMatches(repoRoot)) return;
      problem = mismatch;
    }
    if (problem === null) {
      try {
        for (const { record, footprint } of waiting) {
          writeJson(pathFor(record.name), record);
          if (footprint !== null) footprints.save(record, footprint);
        }
      } catch {
        problem = `cannot write to ${folder}`;
      }
    }
    if (problem !== null) unsaved = true;
    else if (!pruned) prune();
    waiting = [];
  };

  // A pass that skipped tests counts only where the same tests would be skipped. A strict run fails where a loose one
  // skips for a missing tool, so its pass covers both.
  const countsHere = (r) =>
    (r.counts.skipped === 0 && !r.skipped_tests) ||
    (r.host === host && (r.require_all === requireAll || r.require_all === "1"));
  // What a job must count can rise under the same plan, as when its group falls to one file.
  const answers = (job) => (r) =>
    countsHere(r) && (job.expect === null || countedTests(countersFromWire(r.counts)).count >= job.expect);

  return {
    notAdded: notAdded !== "",
    footprints,
    // Whether this run may save passes, as far as the start of it shows.
    saves: problem === null,
    // Why the installed packages rule out every saved pass, or null.
    stale,
    // The saved pass for a job, or null.
    find(job) {
      if (job.installed) return null;
      const r = readJson(pathFor(job.name));
      if (r?.schema !== RECORD_SCHEMA || r.tree !== tree || r.name !== job.name || !isPlainObject(r.counts))
        return null;
      // This pass came from a footprint that turned out to be wrong.
      if (r.unaffected_since && footprints?.marked(job)) return null;
      return countsHere(r) ? r : null;
    },
    // The pass of a job that read nothing that differs here, saved for this code too, or null.
    findUnaffected(job) {
      const pass = footprints.find(job, answers(job));
      if (pass === null) return null;
      const record = { ...pass, tree, unaffected_since: pass.tree };
      try {
        writeJson(pathFor(job.name), record);
      } catch {
        // The next run finds the footprint again.
      }
      return record;
    },
    // Whether a job failed although its footprint says that nothing it read has changed.
    disproves(job) {
      return stale === null && Boolean(footprints?.find(job, answers(job))) && unchanged();
    },
    add(rec) {
      if (rec.job.installed) return;
      const record = {
        schema: RECORD_SCHEMA,
        tree,
        name: rec.job.name,
        entry: rec.job.entryName,
        target: rec.job.targetKey,
        platform,
        runtimes,
        ...(inputs === null ? {} : { inputs }),
        require_all: requireAll,
        counts: countersToWire(rec.counters),
        ...rec.reported,
        duration_ms: rec.elapsedMs,
        ended_at: new Date().toISOString(),
        host,
      };
      waiting.push({ record, footprint: rec.seen ? footprints.of(rec.job, rec.seen) : null });
      if (Date.now() - lastSave >= SAVE_INTERVAL_MS) save();
    },
    forget,
    finish() {
      save(true);
      code.close();
      return unsaved ? problem : null;
    },
  };
}

function fmtAge(ms) {
  const seconds = Math.max(1, Math.round(ms / 1000));
  const [value, unit] =
    seconds < 90
      ? [seconds, "second"]
      : seconds < 5400
        ? [Math.round(seconds / 60), "minute"]
        : seconds < 129_600
          ? [Math.round(seconds / 3600), "hour"]
          : [Math.round(seconds / 86_400), "day"];
  return `${value} ${unit}${value === 1 ? "" : "s"}`;
}

// ---------------------------------------------------------------------------
// Footprints: a change that touches nothing a test read does not run that test again (reuse_unaffected)
//
// Such a test runs in a copy of the checkout whose access times were set back. What has another one after it was read.
// ---------------------------------------------------------------------------

const FOOTPRINT_SCHEMA = "test-footprint.v1";
const LONG_AGO = 1_000_000_000; // seconds: September 2001

// These decide how every test runs, so each footprint holds them, whether they exist or not.
const RUNNER_FILES = [
  "script/test",
  "script/test-pool.mjs",
  "script/test-workers",
  "script/test-plan.json",
  "package.json",
  "package-lock.json",
];

// What Git reads in its folder whenever it starts. Anything else there, such as a ref or a log, is the history.
const GIT_START = /^\.git\/(?:HEAD|config|config\.worktree|info\/.+)$/;
const GIT_INDEX = /^\.git\/(?:index|sharedindex\.[^/]+)$/;

// The parts of Git's folder that all worktrees of a repository share, without the objects.
const GIT_SHARED = /^(?:config|description|hooks|info|lfs|logs|modules|packed-refs|refs|shallow)$/;
// Left out of a copy: the objects, what only a worktree has, and what a running Git keeps there.
const GIT_LEFT_OUT = /^(?:objects|worktrees|commondir|gitdir|locked|.*\.lock|fsmonitor--daemon.*)$/;

// Copies names from one folder into another as copy-on-write copies with their times. Links stay links.
function cloneInto(from, names, to) {
  if (names.length === 0) return;
  // On a Mac, another cp found on PATH may not know -c.
  const [cp, flags] = process.platform === "darwin" ? ["/bin/cp", ["-cpR"]] : ["cp", ["--reflink=always", "-pR"]];
  const r = spawnSync(cp, [...flags, ...names.map((name) => `./${name}`), `${to}/`], { cwd: from, encoding: "utf8" });
  if (r.status === 0) return;
  throw new Error(r.stderr?.trim().split("\n")[0] || `cp: ${r.error?.code ?? r.signal ?? r.status}`);
}

// Copies a repository's objects, and those it borrows from others, once for all copies of the checkout. Returns the
// folders. Git renews the date of an object it is asked to add again, so no test gets the repository's own.
function copyObjects(objects, to) {
  const stores = [objects];
  for (const store of stores) {
    const list = join(store, "info", "alternates");
    const lines = existsSync(list) ? readFileSync(list, "utf8").split("\n") : [];
    for (const line of lines) {
      const other = resolve(store, line);
      if (line !== "" && !line.startsWith("#") && !stores.includes(other)) stores.push(other);
    }
  }
  return stores.map((store, i) => {
    const copy = join(to, `${i}`);
    mkdirSync(copy);
    // Without info/alternates, which names the stores that are copied here too.
    const names = readdirSync(store).filter((name) => name !== "info");
    cloneInto(store, names, copy);
    const info = listNames(join(store, "info")).filter((name) => name !== "alternates");
    mkdirSync(join(copy, "info"));
    cloneInto(join(store, "info"), info, join(copy, "info"));
    return copy;
  });
}

// Gives a copy Git data of its own, so nothing a test does there changes the repository's. The copy borrows its objects
// through objects/info/alternates. Git reads that file before any object, so its access time shows that a test read the
// history.
function copyGitData({ own, shared, objects, linked }, to) {
  mkdirSync(join(to, "objects", "info"), { recursive: true });
  if (own !== shared) {
    // Here each worktree has refs of its own in another format, which cannot be put together by copying.
    if (existsSync(join(shared, "reftable"))) throw new Error("reftable");
    cloneInto(
      shared,
      readdirSync(shared).filter((name) => GIT_SHARED.test(name)),
      to,
    );
  }
  cloneInto(
    own,
    readdirSync(own).filter((name) => !GIT_LEFT_OUT.test(name)),
    to,
  );
  writeFileSync(join(to, "objects", "info", "alternates"), objects.map((store) => `${store}\n`).join(""));
  // A process that watches the files would outlive the test. In a worktree or a submodule, the settings name another
  // folder as the checkout, or none.
  const place = linked ? "\tbare = false\n\tworktree = ..\n" : "";
  // The settings may be a link to a file elsewhere, which stays as it is.
  const config = join(to, "config");
  removeLinkSafe(config);
  writeFileSync(config, `${readFileSync(join(shared, "config"), "utf8")}\n[core]\n\tfsmonitor = false\n${place}`);
}

// Copies a checkout and sets the access times back. Returns what each file and folder of the copy looked like then.
function takeCopy({ root, git, to, skip }) {
  cloneInto(
    root,
    readdirSync(root).filter((name) => name !== ".git"),
    to,
  );
  copyGitData(git, join(to, ".git"));
  const untouched = new Map();
  const visit = (path) => {
    const full = join(to, path);
    const st = lstatSync(full);
    if (st.isSymbolicLink()) {
      // Reads through a link that leaves the copy would not show, and one that leaves the checkout may not be there.
      const target = readlinkSync(full);
      const inside = isInsideDir(root, canonicalPath(resolve(root, dirname(path), target)));
      if (isAbsolute(target) === inside) throw new Error(fmt("test_pool_no_link_copy", { path }));
      return;
    }
    if (st.isDirectory()) {
      const names = path === "" ? readdirSync(full).filter((name) => name !== skip) : readdirSync(full);
      for (const name of names) visit(path === "" ? name : `${path}/${name}`);
    }
    // Reading leaves the access time of a file alone unless it is older than the time of the last change.
    const changed = st.mtimeMs / 1000;
    if (changed >= 2) utimesSync(full, Math.min(LONG_AGO, changed - 1), changed);
    const { ino, atimeNs, mtimeNs, ctimeNs } = lstatSync(full, { bigint: true });
    untouched.set(path, { folder: st.isDirectory(), ino, atimeNs, mtimeNs, ctimeNs });
  };
  visit("");
  return untouched;
}

// What was read in a copy since takeCopy. This only looks at what was there before, and lists no folder.
function readSince(to, untouched) {
  const seen = { files: [], folders: [], index: false, history: false, changed: false };
  for (const [path, was] of untouched) {
    const now = lstatSync(join(to, path), { bigint: true, throwIfNoEntry: false });
    const same = now?.ino === was.ino && (was.folder || now.ctimeNs === was.ctimeNs);
    // A file from before 1970 always counts as read, because its access time cannot be older.
    if (same && now.atimeNs === was.atimeNs && was.atimeNs < was.mtimeNs) continue;
    if (GIT_INDEX.test(path)) seen.index = true;
    else if (path === ".git" || path.startsWith(".git/")) seen.history ||= !same || !GIT_START.test(path);
    else if (!same) seen.changed = true;
    else seen[was.folder ? "folders" : "files"].push(path);
  }
  return seen;
}

// Empties a copy at the end of its job. The run removes the folder itself with the job's other folders.
function emptyCopy(to, untouched) {
  const now = lstatSync(to, { bigint: true, throwIfNoEntry: false });
  if (now?.ino === untouched.get("").ino) for (const name of listNames(to)) removeLinkSafe(join(to, name));
}

// Settings that name the checkout name the copy instead, also where they reach it through a symbolic link.
function movedEnv(env, root, to) {
  const moved = (part) => {
    // /work/tool is not a part of /work/tool-2.
    const pieces = part.split(root);
    if (pieces.length > 1) return pieces.reduce((done, piece) => done + (/^[\w.-]/.test(piece) ? root : to) + piece);
    const real = isAbsolute(part) ? canonicalPath(part) : "";
    return real !== "" && isInsideDir(root, real) ? join(to, relative(root, real)) : part;
  };
  return Object.fromEntries(Object.entries(env).map(([key, value]) => [key, value.split(":").map(moved).join(":")]));
}

// Why access times cannot show here what a test reads, or null when they can. It reads files in known ways and compares
// what readSince makes of that.
function footprintProblem(root, place) {
  const dir = mkdtempSync(join(canonicalPath(place), "self-test-"));
  try {
    const noClones = fmt("test_pool_no_clones", { root, path: place });
    // A folder inside the checkout would be copied into itself.
    if (statSync(root).dev !== statSync(dir).dev || isInsideDir(root, dir)) return noClones;
    const [base, to] = [join(dir, "base"), join(dir, "copy")];
    for (const folder of [to, join(base, "listed"), join(base, "tree", "in")]) mkdirSync(folder, { recursive: true });
    for (const file of ["read", "stat", "copied", "listed/x", "tree/in/x"]) writeFileSync(join(base, file), file);
    const env = { ...process.env };
    for (const k of FORBIDDEN_GIT_ENV) delete env[k];
    const run = (cwd, command, ...args) => {
      const r = spawnSync(command, args, { cwd, env, encoding: "utf8" });
      if (r.status !== 0) throw new Error(`${command} ${args[0]}: ${r.error?.code ?? r.status}`);
      return r.stdout.trim();
    };
    run(base, "git", "init", "-q");
    run(base, "git", "add", "-A");
    const tree = run(base, "git", "write-tree");
    const git = join(base, ".git");
    const places = { own: git, shared: git, objects: [join(git, "objects")], linked: false };
    // A Mac's cp copies a file whole when it cannot clone it. That reads the file, and a clone does not.
    utimesSync(join(base, "read"), LONG_AGO, statSync(join(base, "read")).mtimeMs / 1000);
    const untouched = takeCopy({ root: base, git: places, to });
    if (statSync(join(base, "read")).atimeMs !== LONG_AGO * 1000) return noClones;
    /** @type {[string, () => unknown, object][]} */
    const steps = [
      ["a file that is read", () => run(to, "cat", "read"), { files: ["read"] }],
      ["a file that is only looked at", () => run(to, "test", "-f", "stat"), {}],
      ["a file that is copied", () => run(to, "cp", "copied", join(dir, "out")), { files: ["copied", "read"] }],
      ["a folder that is listed", () => readdirSync(join(to, "listed")), { folders: ["listed"] }],
      [
        "a folder that is copied",
        () => cpSync(join(to, "tree"), join(dir, "tree"), { recursive: true }),
        { files: ["copied", "read", "tree/in/x"], folders: ["listed", "tree", "tree/in"] },
      ],
      ["git ls-files", () => run(to, "git", "ls-files"), { index: true }],
      ["git show", () => run(to, "git", "show", `${tree}:read`), { history: true }],
    ];
    // Each step adds to what the ones before it have read.
    let expected = { files: [], folders: [], index: false, history: false, changed: false };
    for (const [step, act, added] of steps) {
      act();
      expected = { ...expected, ...added };
      const seen = readSince(to, untouched);
      const sorted = { ...seen, files: seen.files.sort(), folders: seen.folders.sort() };
      if (JSON.stringify(sorted) !== JSON.stringify(expected)) return fmt("test_pool_no_trace", { step });
    }
    return null;
  } catch (error) {
    return fmt("test_pool_no_copy", { detail: error.message });
  } finally {
    removeLinkSafe(dir);
  }
}

// What a footprint is compared with, from Git's own list of a tree.
function treeFacts(listing) {
  const files = new Map(); // path -> mode and blob
  const names = new Map([["", []]]); // folder -> the kinds and names in it
  for (const row of listing.split("\0")) {
    if (row === "") continue;
    const [, mode, id, path] = /^(\d+) \w+ (\w+)\t(.*)$/s.exec(row);
    names.get(dirname(path) === "." ? "" : dirname(path)).push([mode.slice(0, 3), basename(path)]);
    if (mode === "040000") names.set(path, []);
    else files.set(path, `${mode} ${id}`);
  }
  const all = [...files];
  return {
    files,
    folders: new Map([...names].map(([folder, rows]) => [folder, digest(rows)])),
    // Reading a link leaves no trace, so every footprint holds where all of them lead.
    links: digest(all.filter(([, fact]) => fact.startsWith("120"))),
    // Git's index names the modes too.
    index: digest(all.map(([path, fact]) => [path, fact.slice(0, 6)])),
  };
}

// Which install of each program a run would start. A program can print the same version for many commits, and a footprint
// outlives an install. So this holds where the program is, its file and, when Git tracks that file, the commit.
function installedPrograms(names, code) {
  const fileDigest = (path) => {
    try {
      return createHash("sha256").update(readFileSync(path)).digest("hex");
    } catch {
      return null; // a program can be one that may be started and not read
    }
  };
  return digest(
    names.map((name) => {
      const found = programPath(name);
      if (found === null) return [name, null];
      const path = canonicalPath(found);
      return [name, path, fileDigest(path), code.commitOf(path)];
    }),
  );
}

// The footprints of this repository and what they say about a tree, or null when Git does not answer.
function openFootprints(folder, code, tree, keyFor, programNames) {
  const [listing, git] = [code.list(tree), code.places()];
  if (listing === null || git === null) return null;
  const now = { ...treeFacts(listing), programs: installedPrograms(programNames, code) };
  const fileFact = (path) => now.files.get(path) ?? null;
  const ownFile = (job) => normalize(job.targetKey); // as Git names it
  const dir = join(folder, "footprints", repositoryName(code.origin()) ?? digest(git.shared));
  // A mark names the test's file as it is, so it ends when that file changes.
  const markFor = (job) => join(dir, "marks", `${digest([job.name, fileFact(ownFile(job))])}.json`);
  // The lockfile stands for the packages only when it names them, because only then are they compared with it.
  const locked = Object.keys(readJson(join(REPO_ROOT, "package-lock.json"))?.packages ?? {}).some((key) => key !== "");
  const skip = locked && !now.folders.has("node_modules") ? "node_modules" : null;

  const matches = (print) =>
    print?.schema === FOOTPRINT_SCHEMA &&
    isPlainObject(print.pass?.counts) &&
    print.links === now.links &&
    print.programs === now.programs &&
    (print.index === null || print.index === now.index) &&
    print.files.every(([path, fact]) => fileFact(path) === fact) &&
    print.folders.every(([path, names]) => now.folders.get(path) === names);
  const matching = (name) => {
    const own = join(dir, keyFor(name));
    return listNames(own)
      .map((file) => ({ path: join(own, file), print: readJson(join(own, file)) }))
      .filter(({ print }) => matches(print));
  };
  const marked = (job) => existsSync(markFor(job));
  // A mark as a file below the folder for saved passes, so that a caller can leave it on another computer too.
  const markOf = (job) => ({
    file: relative(folder, markFor(job)),
    content: { schema: "test-footprint-mark.v1", name: job.name, target: job.targetKey, tree },
  });

  return {
    copies: { git, skip },
    marked,
    markOf,
    // The latest real pass of a job whose footprint is the same here, or null.
    find(job, counts) {
      if (marked(job)) return null;
      const passes = matching(job.name).map(({ print }) => print.pass);
      return passes.filter(counts).sort((a, b) => Date.parse(b.ended_at) - Date.parse(a.ended_at))[0] ?? null;
    },
    // The footprint of a job that passed, or null when what it read cannot be compared in another tree.
    of(job, seen) {
      if (seen.history || seen.changed) return null;
      const files = new Map([ownFile(job), ...RUNNER_FILES].map((path) => [path, fileFact(path)]));
      for (const path of seen.files) files.set(path, fileFact(path));
      const folders = seen.folders.map((path) => [path, now.folders.get(path) ?? null]);
      // Git does not know what the job read, so a change to it would not show.
      if (seen.files.some((path) => !now.files.has(path)) || folders.some(([, names]) => names === null)) return null;
      return {
        schema: FOOTPRINT_SCHEMA,
        links: now.links,
        programs: now.programs,
        index: seen.index ? now.index : null,
        files: [...files].sort(),
        folders: folders.sort(),
      };
    },
    save(pass, print) {
      writeJson(join(dir, keyFor(pass.name), `${digest(print)}.json`), { ...print, pass });
    },
    // Saves the mark of a job. Returns why it could not, or null. The footprint that was wrong goes in any case.
    mark(job) {
      try {
        writeJson(markFor(job), markOf(job).content);
        return null;
      } catch (error) {
        return error.message;
      }
    },
    // A job that failed here takes along each footprint that would answer for it.
    forget(name) {
      for (const { path } of matching(name)) removeLinkSafe(path);
    },
    prune(before) {
      const sweep = (path) => {
        for (const name of listNames(path)) {
          const full = join(path, name);
          const st = lstatSync(full, { throwIfNoEntry: false });
          if (st?.isDirectory()) sweep(full);
          if (!st || st.mtimeMs >= before) continue;
          try {
            if (st.isDirectory()) rmdirSync(full);
            else unlinkSync(full);
          } catch {
            // It holds something newer, or another run removed it.
          }
        }
      };
      sweep(join(folder, "footprints"));
    },
  };
}

// ---------------------------------------------------------------------------
// Main pool orchestration
// ---------------------------------------------------------------------------

async function main(stopState) {
  const program = basename(SELF_PATH);
  const rawArgv = process.argv.slice(2);
  const rawOwnPaths = [];
  for (let i = 0; i + 1 < rawArgv.length; i += 1) {
    if (!["--run-root", "--own", "--only", "--results-fd"].includes(rawArgv[i])) continue;
    const value = rawArgv[++i];
    // script/test gives absolute paths. Anything else could name a folder it did not make.
    if (rawArgv[i - 1] === "--own" && isAbsolute(value)) rawOwnPaths.push(value);
  }
  const cleanupRawOwn = () => {
    for (const ownPath of rawOwnPaths) {
      removeLinkSafe(resolve(ownPath));
    }
  };
  stopState.onStartFault = cleanupRawOwn;
  const parsedArgs = parseArgs(rawArgv);
  if (parsedArgs.error) {
    process.stderr.write(`${fmt("test_pool_invalid_arg", { detail: parsedArgs.error })}\n`);
    process.stderr.write(`${fmt("test_pool_usage", { program })}\n`);
    cleanupRawOwn();
    return 2;
  }
  const opts = parsedArgs.opts;
  let stdio;
  try {
    stdio = childStdio(opts.resultsFd);
  } catch {
    process.stderr.write(
      `${fmt("test_pool_invalid_arg", { detail: "--results-fd names a descriptor that is not open" })}\n`,
    );
    process.stderr.write(`${fmt("test_pool_usage", { program })}\n`);
    cleanupRawOwn();
    return 2;
  }
  const runRoot = resolve(opts.runRoot);
  if (!existsSync(runRoot) || !statSync(runRoot).isDirectory()) {
    process.stderr.write(`${fmt("test_pool_invalid_arg", { detail: `--run-root does not exist: ${opts.runRoot}` })}\n`);
    process.stderr.write(`${fmt("test_pool_usage", { program })}\n`);
    cleanupRawOwn();
    return 2;
  }
  const ownedSet = new Set(opts.own.map((p) => resolve(p)));
  // An owned path can be named another way, such as through a symbolic link in a parent folder.
  const isOwned = (path) => {
    if (ownedSet.has(path)) return true;
    const ident = folderIdentity(path);
    return ident !== null && [...ownedSet].some((p) => folderIdentity(p) === ident);
  };
  const runRootOwned = isOwned(runRoot);
  const recorded = new Map();
  recordFolder(recorded, runRoot);
  for (const p of ownedSet) recordFolder(recorded, p);
  // Owned names of a folder recorded under another name go with that folder, never on their own.
  const startIdents = new Set(recorded.values());
  const aliases = new Set([...ownedSet].filter((p) => !recorded.has(p) && startIdents.has(folderIdentity(p))));

  const plan = loadAndValidatePlan(REPO_ROOT);
  if (plan.error) {
    process.stderr.write(`${fmt("test_pool_invalid_plan", { path: plan.path, detail: plan.error })}\n`);
    cleanupRawOwn();
    return 2;
  }

  // Filter by --installed first.
  const eligible = plan.jobs.filter((j) => opts.installed || !j.installed);
  const eligibleByName = new Map(eligible.map((j) => [j.name, j]));
  const eligibleEntries = new Map();
  for (const j of eligible) {
    if (!eligibleEntries.has(j.entryName)) eligibleEntries.set(j.entryName, []);
    eligibleEntries.get(j.entryName).push(j.name);
  }

  // Filter by --only if supplied.
  let selectedSet;
  if (opts.only.length > 0) {
    selectedSet = new Set();
    const queue = [];
    for (const target of opts.only) {
      if (eligibleByName.has(target)) {
        queue.push(target);
      } else if (eligibleEntries.has(target)) {
        for (const m of eligibleEntries.get(target)) queue.push(m);
      } else {
        process.stderr.write(`${fmt("test_pool_invalid_arg", { detail: `unknown --only target "${target}"` })}\n`);
        process.stderr.write(`${fmt("test_pool_usage", { program })}\n`);
        cleanupRawOwn();
        return 2;
      }
    }
    while (queue.length > 0) {
      const name = queue.shift();
      if (selectedSet.has(name)) continue;
      selectedSet.add(name);
      const job = eligibleByName.get(name);
      if (job) {
        for (const dep of job.deps) {
          if (eligibleByName.has(dep) && !selectedSet.has(dep)) queue.push(dep);
        }
      }
    }
    // Always include active finally jobs.
    for (const j of eligible) {
      if (j.finally) selectedSet.add(j.name);
    }
  } else {
    selectedSet = new Set(eligible.map((j) => j.name));
  }

  const selectedRegular = eligible.filter((j) => !j.finally && selectedSet.has(j.name));
  const selectedFinally = eligible.filter((j) => j.finally && selectedSet.has(j.name));
  const records = openRecords(REPO_ROOT, stdio, plan, [...ownedSet]);
  const saved = new Map(); // jobName -> saved pass
  // A job that another one waits for may make something in the checkout, so it runs there.
  const awaited = new Set(plan.jobs.flatMap((j) => j.deps));
  const mayHaveFootprint = (j) =>
    Boolean(records?.footprints) && j.kind === "node-test" && !j.installed && !j.finally && !awaited.has(j.name);
  const hasFootprint = (j) => mayHaveFootprint(j) && !records.footprints.marked(j);
  if (records !== null && !opts.fresh) {
    for (const j of [...selectedRegular, ...selectedFinally]) {
      const found = records.find(j);
      if (found) saved.set(j.name, found);
    }
    if (records.stale !== null && saved.size > 0) {
      saved.clear();
      process.stdout.write(`${fmt("test_pool_not_reused", { reason: records.stale })}\n`);
    }
    for (const j of selectedRegular) {
      if (records.stale !== null || saved.has(j.name) || !hasFootprint(j)) continue;
      const found = records.findUnaffected(j);
      if (found) saved.set(j.name, found);
    }
    // A job another one waits for may make something that job needs, so it runs beside it.
    const needed = selectedRegular.filter((j) => !saved.has(j.name));
    for (const j of needed) {
      for (const dep of j.deps) if (saved.delete(dep)) needed.push(eligibleByName.get(dep));
    }
  }
  const regularJobs = selectedRegular.filter((j) => !saved.has(j.name));
  const savedRegular = selectedRegular.filter((j) => saved.has(j.name));
  // Final jobs check what the other jobs did, so they run whenever one of those does.
  const finallyJobs = selectedFinally.filter((j) => regularJobs.length > 0 || !saved.has(j.name));
  const savedJobs = [...savedRegular, ...selectedFinally.filter((j) => !finallyJobs.includes(j))];
  const unaffected = savedJobs.filter((j) => saved.get(j.name).unaffected_since).length;
  const nothingToRun = savedJobs.length > 0 && regularJobs.length === 0 && finallyJobs.length === 0;
  const { leased, leasedCores, workerLimit } = resolveWorkerBudget(REPO_ROOT, stdio);
  const durations = durationFiles(REPO_ROOT, stdio);
  const savedDurations = Object.assign({}, ...durations.map(({ path }) => readDurations(path)));

  // Prepare private run directories inside runRoot.
  // What the run root holds before the pool adds to it, such as folders script/test made.
  const runRootBefore = new Set(listNames(runRoot));
  const logsDir = join(runRoot, "logs");
  const jobsDir = join(runRoot, "jobs");
  const logsBefore = listNames(logsDir);
  const jobsBefore = listNames(jobsDir);
  const objectsDir = join(jobsDir, "objects"); // the copy of Git's objects that all copies of the checkout share
  mkdirSync(logsDir, { recursive: true, mode: 0o700 });
  mkdirSync(jobsDir, { recursive: true, mode: 0o700 });
  chmodSync(logsDir, 0o700);
  chmodSync(jobsDir, 0o700);
  recordFolder(recorded, logsDir);
  recordFolder(recorded, jobsDir);

  // Yield one event-loop turn so any signal delivered during start-up is observed first.
  await new Promise((r) => setImmediate(r));

  // From here the end of the run removes what it owns, because jobs may still use it.
  stopState.onStartFault = null;
  const runStart = Date.now();
  const totalRegular = regularJobs.length;
  let copies = null; // what each job needs for a copy of the checkout, or null when jobs run in the checkout
  const stopCopies = (reason) => {
    if (copies !== null) process.stdout.write(`${fmt("test_pool_no_footprints", { reason })}\n`);
    copies = null;
  };
  const rest = regularJobs.length + finallyJobs.length;
  const covered = { covered: savedJobs.length - unaffected, unaffected, jobs: savedJobs.length + rest, rest };
  if (nothingToRun && unaffected > 0) {
    process.stdout.write(`${fmt("test_pool_unaffected_all", covered)}\n`);
  } else if (nothingToRun) {
    const passes = savedJobs.map((j) => saved.get(j.name));
    const last = passes.reduce((a, b) => (Date.parse(b.ended_at) > Date.parse(a.ended_at) ? b : a));
    const vars = {
      jobs: passes.length,
      tests: passes.reduce((sum, r) => sum + countedTests(countersFromWire(r.counts)).count, 0),
      age: fmtAge(Date.now() - Date.parse(last.ended_at)),
    };
    process.stdout.write(`${fmt("test_pool_recorded_all", vars)}\n`);
  } else {
    if (savedJobs.length > 0) {
      const key = unaffected > 0 ? "test_pool_unaffected_some" : "test_pool_recorded_some";
      process.stdout.write(`${fmt(key, covered)}\n`);
    }
    if (records?.notAdded) process.stdout.write(`${fmt("test_pool_not_added")}\n`);
    if (records?.saves && regularJobs.some(hasFootprint)) {
      copies = records.footprints.copies;
      const problem = footprintProblem(REPO_ROOT, jobsDir);
      if (problem !== null) stopCopies(problem);
      else {
        const { git } = copies;
        try {
          mkdirSync(objectsDir);
          recordFolder(recorded, objectsDir);
          copies = { ...copies, git: { ...git, objects: copyObjects(git.objects, canonicalPath(objectsDir)) } };
        } catch (error) {
          stopCopies(fmt("test_pool_no_copy", { detail: error.message }));
        }
      }
    }
    process.stdout.write(
      `${fmt("test_pool_start", { jobs: totalRegular, workers: workerLimit, cores: leasedCores })}\n`,
    );
  }

  const activeLeaders = new Map(); // jobName -> { stdin }
  stopState.onFirstStop = (sig) => {
    for (const entry of activeLeaders.values()) {
      try {
        entry.stdin.write(`SIGNAL ${sig}\n`);
      } catch {
        // ignore EPIPE
      }
    }
  };
  stopState.onSecondStop = () => {
    for (const entry of activeLeaders.values()) {
      try {
        entry.stdin.write("KILL\n");
      } catch {
        // ignore EPIPE
      }
    }
  };

  // Base isolated environment (strip GIT_*, NODE_TEST_CONTEXT and the marks of a delegated run, which belong to whoever
  // runs the tests, such as a subagent).
  const baseEnv = { ...process.env };
  for (const k of FORBIDDEN_GIT_ENV) delete baseEnv[k];
  for (const k of Object.keys(baseEnv)) if (k.startsWith("PI_DELEGATED_RUN")) delete baseEnv[k];
  delete baseEnv.NODE_TEST_CONTEXT;
  // The file of a runner this run is a job of. Only this run's command jobs get one of their own.
  delete baseEnv.TEST_PARTS_FILE;
  // A pool that a job starts saves its own passes only when that job asks it to.
  baseEnv.TEST_RECORDS_DIR = "";

  const results = new Map(); // jobName -> result record
  for (const job of savedJobs) {
    results.set(job.name, { job, passed: true, counters: countersFromWire(saved.get(job.name).counts) });
  }
  const ranList = [];
  const notStarted = []; // { name, reason }
  const jobTmpSnapshots = new Map(); // jobName -> { tmpDir, initialLeftovers, outcome }
  const repeats = []; // one line for each class whose tests another job runs too
  let jobCounter = 0;
  const jobFolderNames = new Map();

  function sortScore(job) {
    if (savedDurations[job.name] !== undefined) return { tier: 0, val: savedDurations[job.name] };
    if (job.cost !== null) return { tier: 1, val: job.cost };
    if (job.fileSize > 0) return { tier: 2, val: job.fileSize };
    return { tier: 3, val: 0 };
  }

  function compareJobs(a, b) {
    const sa = sortScore(a);
    const sb = sortScore(b);
    if (sa.tier !== sb.tier) return sa.tier - sb.tier;
    if (sa.val !== sb.val) return sb.val - sa.val;
    return a.planIndex - b.planIndex;
  }

  function formatRawOutcome(code, sig) {
    if (sig) return `signal ${sig}`;
    return `exit ${code ?? 1}`;
  }

  function parseLeaderLine(line) {
    try {
      const said = JSON.parse(line);
      return isPlainObject(said) ? said : null;
    } catch {
      return null;
    }
  }

  function runOneJob(job, effectiveSlots) {
    return new Promise((resolveJob) => {
      const idx = ++jobCounter;
      const jobDir = join(jobsDir, `${idx}`);
      jobFolderNames.set(`${idx}`, job.name);
      const tmpDir = join(jobDir, "tmp");
      const homeDir = join(jobDir, "home");
      const logPath = join(logsDir, `${idx}.log`);
      const copyDir = copies !== null && hasFootprint(job) ? join(jobDir, "checkout") : null;
      // The job sees the copy under its real name, as Node names the files it loads.
      const copy = copyDir === null ? null : { ...copies, root: REPO_ROOT, to: canonicalPath(copyDir) };
      const cwd = copy === null ? job.cwd : join(copy.to, relative(REPO_ROOT, job.cwd));

      const env = {
        ...(copy === null ? { ...baseEnv, ...job.env } : movedEnv({ ...baseEnv, ...job.env }, REPO_ROOT, copy.to)),
        TMPDIR: tmpDir,
        HOME: homeDir,
      };
      if (job.slots > 1) {
        // Whoever starts this run may lease it a number of cores with TEST_LEASE_CORES. Without that, a job that may
        // use every slot keeps its own runner's default.
        if (leased || effectiveSlots < workerLimit) env.TEST_LEASE_CORES = String(effectiveSlots);
        if (!Object.hasOwn(job.env, "TEST_FILES_PER_CORE")) {
          delete env.TEST_FILES_PER_CORE;
        }
      }

      // The plan can name the variable too, and a path that is not this job's own would mislead it.
      delete env.TEST_PARTS_FILE;
      const partsFile = job.kind === "command" ? makePartsFile() : null;
      if (partsFile !== null) env.TEST_PARTS_FILE = partsFile.path;

      const failUnstarted = (outcome) => {
        takeParts(partsFile);
        process.stdout.write(`${fmt("test_pool_job_fail", { seconds: fmtSeconds(0), name: job.name, outcome })}\n`);
        const counters = parseJobCounters("");
        const rec = { job, passed: false, outcome, elapsedMs: 0, counters, leftovers: [], leftoverPids: [] };
        results.set(job.name, rec);
        ranList.push(rec);
        records?.forget(job.name);
        resolveJob(rec);
      };

      const envPath = join(jobDir, "env.json");
      try {
        mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
        mkdirSync(homeDir, { recursive: true, mode: 0o700 });
        if (copyDir !== null) mkdirSync(copyDir);
        for (const created of [jobDir, tmpDir, homeDir, copyDir]) if (created !== null) recordFolder(recorded, created);
        writeFileSync(envPath, JSON.stringify(env), { mode: 0o600 });
      } catch (error) {
        // Something else holds the name, so it is a leftover and not this job's folder.
        if (!recorded.has(jobDir)) jobFolderNames.delete(`${idx}`);
        failUnstarted(`no job folder: ${error.code}`);
        return;
      }

      const startMs = Date.now();
      const quietSeconds = job.kind === "node-test" ? quietLimit() : 0;
      const leaderLost = (error) => failUnstarted(`leader failed: ${error.code}`);
      let leader;
      try {
        leader = spawn(
          process.execPath,
          [
            SELF_PATH,
            "--internal-leader",
            logPath,
            cwd,
            envPath,
            `${quietSeconds}`,
            ...(copy === null ? [] : [JSON.stringify(copy)]),
            "--",
            ...job.argv,
          ],
          {
            cwd: job.cwd,
            env: process.env,
            detached: true,
            stdio,
          },
        );
      } catch (error) {
        leaderLost(error);
        return;
      }
      if (leader.pid === undefined) {
        // Node reports most failed starts, such as a missing working folder, in an event instead.
        leader.once("error", leaderLost);
        return;
      }
      leader.stdin.on("error", () => {});
      let leaderOut = "";
      let parsed = null;
      leader.stdout.setEncoding("utf8");
      leader.stdout.on("data", (d) => {
        const lines = (leaderOut + d).split("\n");
        leaderOut = lines.pop();
        for (const line of lines) {
          const said = parseLeaderLine(line);
          if (said && ("code" in said || "signal" in said)) parsed = said;
          else if (Array.isArray(said?.waitingPids)) {
            const pids = said.waitingPids.join(", ");
            process.stdout.write(`${fmt("test_pool_waiting", { name: job.name, pids })}\n`);
          }
        }
      });
      leader.stderr.resume();

      activeLeaders.set(job.name, { stdin: leader.stdin });

      // If a stop happened concurrently right as we spawned, deliver immediately.
      if (stopState.secondStop) {
        try {
          leader.stdin.write("KILL\n");
        } catch {
          // ignore
        }
      } else if (stopState.signal && !job.finally) {
        try {
          leader.stdin.write(`SIGNAL ${stopState.signal}\n`);
        } catch {
          // ignore
        }
      }

      leader.on("close", (lCode, lSig) => {
        // Remove from activeLeaders before finishing/reaping.
        activeLeaders.delete(job.name);
        try {
          leader.stdin.end();
        } catch {
          // ignore
        }
        if (parsed?.copyFailed) {
          // The job has not started, so it starts again in the checkout.
          stopCopies(fmt("test_pool_no_copy", { detail: parsed.copyFailed }));
          resolveJob(runOneJob(job, effectiveSlots));
          return;
        }
        const elapsedMs = Date.now() - startMs;
        const reportMissing = parsed === null;
        const code = reportMissing ? (lCode && lCode !== 0 ? lCode : 1) : parsed.code;
        const signal = reportMissing ? lSig : parsed.signal;
        const leftoverPids = parsed && Array.isArray(parsed.leftoverPids) ? parsed.leftoverPids : [];

        let output = "";
        try {
          output = readFileSync(logPath, "utf8");
        } catch {
          output = "";
        }
        // A leader that could not write to the job's log reports why here.
        if (output === "" && parsed?.spawnError) output = `spawn error: ${parsed.spawnError}\n`;

        // A runner may color its lines, so they are read without the color codes. The output is shown as it was.
        const plain = stripVTControlCharacters(output);
        if (job.kind === "unittest") repeats.push(...repeatLines(plain));
        const counters = parseJobCounters(plain);
        const { reported, ignored } = takeParts(partsFile);
        const under = (line) => fmt("test_pool_job_skipped_check", { name: job.name, line });
        const partLines = [...(reported.parts ?? [])]
          .sort((a, b) => b.seconds - a.seconds)
          .map((p) => fmt("test_pool_part", { name: job.name, part: oneLine(p.part), seconds: p.seconds.toFixed(1) }));
        if (partLines.length > 0 && reported.slots !== undefined) {
          partLines.unshift(fmt("test_pool_parts_slots", { name: job.name, slots: reported.slots }));
        }
        const fromFile = (reported.skipped_tests ?? []).map((s) => skippedLine(s.skipped, s.reason));
        const badLines = ignored.map((bad) => fmt("test_pool_parts_ignored", { name: job.name, ...bad }));
        const leftovers = listRelativeEntries(tmpDir);
        const quiet = parsed?.quiet === true;
        const rawOutcome = reportMissing
          ? "leader failed"
          : quiet
            ? `quiet for ${quietSeconds}s`
            : formatRawOutcome(code, signal);
        jobTmpSnapshots.set(job.name, { tmpDir, initial: new Set(leftovers), outcome: rawOutcome });

        let passed = !reportMissing && !quiet && code === 0 && !signal;
        let outcome = rawOutcome;
        let expectShort = false;
        const counted = countedTests(counters);

        if (passed && leftoverPids.length > 0) {
          passed = false;
          outcome = "leftover processes";
        }
        if (passed && job.expect !== null && counted.count < job.expect) {
          passed = false;
          outcome = "short count";
          expectShort = true;
        }
        if (leftovers.length > 0 && passed) {
          passed = false;
          outcome = "leftover files";
        }

        const sec = fmtSeconds(elapsedMs);
        const skippedChecks = passed
          ? output.split(/\r?\n/).filter((line) => SKIPPED_CHECK_RE.test(stripVTControlCharacters(line)))
          : [];
        if (passed) {
          process.stdout.write(`${fmt("test_pool_job_ok", { seconds: sec, name: job.name })}\n`);
          const skips = [...skippedTests(job.kind, plain), ...fromFile];
          for (const line of [...partLines, ...[...skips, ...skippedChecks].map(under), ...badLines]) {
            process.stdout.write(`${line}\n`);
          }
        } else {
          process.stdout.write(`${fmt("test_pool_job_fail", { seconds: sec, name: job.name, outcome })}\n`);
          for (const line of [...partLines, ...fromFile.map(under), ...badLines]) process.stdout.write(`${line}\n`);
          if (output.length > 0) {
            process.stdout.write(`${fmt("test_pool_job_output_header", { name: job.name, outcome, seconds: sec })}\n`);
            process.stdout.write(output.endsWith("\n") ? output : `${output}\n`);
          }
        }
        if (quiet) {
          process.stdout.write(`${fmt("test_pool_quiet", { name: job.name, seconds: quietSeconds })}\n`);
        }
        if (leftovers.length > 0) {
          process.stdout.write(
            `${fmt("test_pool_leftovers_files", { name: job.name, outcome: rawOutcome, files: leftovers.join(", ") })}\n`,
          );
        }
        if (leftoverPids.length > 0) {
          process.stdout.write(
            `${fmt("test_pool_leftovers_processes", { name: job.name, pids: leftoverPids.join(", ") })}\n`,
          );
        }
        if (expectShort) {
          process.stdout.write(
            `${fmt(counted.key, { name: job.name, actual: counted.count, expected: job.expect })}\n`,
          );
        }

        const rec = {
          job,
          passed,
          outcome,
          elapsedMs,
          counters,
          reported,
          leftovers,
          leftoverPids,
          seen: parsed?.seen ?? null,
          disproved: false, // whether the job failed although its footprint matched
          marked: false, // whether this run left a mark for the job
        };
        results.set(job.name, rec);
        ranList.push(rec);
        rec.disproved = !passed && opts.fresh && hasFootprint(job) && records.disproves(job);
        // A pass that skipped a checker is not a full one.
        if (passed && skippedChecks.length === 0) records?.add(rec);
        else records?.forget(job.name);
        resolveJob(rec);
      });
    });
  }

  // Schedule regular jobs with dependency, worker-slot, and checker-core accounting.
  const pending = new Set(regularJobs.map((j) => j.name));
  const failedOrSkipped = new Map(); // jobName -> reason
  let usedSlots = 0;
  let usedCheckerSlots = 0;
  let runningCount = 0;

  await new Promise((resolveAllRegular) => {
    function pruneBlocked() {
      let changed = true;
      while (changed) {
        changed = false;
        for (const name of [...pending]) {
          const job = eligibleByName.get(name);
          const failedDep = job.deps.find((d) => failedOrSkipped.has(d));
          if (failedDep) {
            pending.delete(name);
            const reason = `dependency failed: ${failedDep}`;
            failedOrSkipped.set(name, reason);
            notStarted.push({ name, reason });
            changed = true;
          }
        }
      }
    }

    function schedule() {
      pruneBlocked();
      if (stopState.signal) {
        for (const name of [...pending]) {
          pending.delete(name);
          notStarted.push({ name, reason: "stopped" });
        }
        if (runningCount === 0) resolveAllRegular();
        return;
      }

      if (pending.size === 0 && runningCount === 0) {
        resolveAllRegular();
        return;
      }

      const ready = [];
      for (const name of pending) {
        const job = eligibleByName.get(name);
        if (job.deps.every((d) => !selectedSet.has(d) || results.get(d)?.passed === true)) {
          ready.push(job);
        }
      }
      ready.sort(compareJobs);

      for (const job of ready) {
        const effectiveSlots = job.checker
          ? Math.min(job.slots, leasedCores, workerLimit)
          : Math.min(job.slots, workerLimit);
        if (usedSlots + effectiveSlots > workerLimit) continue;
        if (job.checker && usedCheckerSlots + effectiveSlots > leasedCores) continue;

        pending.delete(job.name);
        usedSlots += effectiveSlots;
        if (job.checker) usedCheckerSlots += effectiveSlots;
        runningCount += 1;

        runOneJob(job, effectiveSlots).then((rec) => {
          usedSlots -= effectiveSlots;
          if (job.checker) usedCheckerSlots -= effectiveSlots;
          runningCount -= 1;
          if (!rec.passed) failedOrSkipped.set(job.name, rec.outcome);
          schedule();
        });
      }
    }

    schedule();
  });

  // Run `finally` jobs sequentially in plan order unless a second stop arrived.
  for (const job of finallyJobs) {
    if (stopState.secondStop) break;
    await runOneJob(job, Math.min(job.slots, workerLimit));
  }

  // Check group-level expect totals when all members ran and no stop interrupted.
  const groups = [];
  if (!stopState.signal) {
    for (const ge of plan.groupExpects) {
      if (!ge.memberNames.every((m) => results.has(m))) continue;
      const sum = (field) => ge.memberNames.reduce((acc, m) => acc + results.get(m).counters[field], 0);
      const counted = countedTests({ tests: sum("tests"), screens: sum("screens") });
      const passed = counted.count >= ge.expected;
      groups.push({ entry: ge.entryName, expected: ge.expected, actual: counted.count, passed });
      if (!passed) {
        process.stdout.write(
          `${fmt(counted.key, { name: ge.entryName, actual: counted.count, expected: ge.expected })}\n`,
        );
      }
    }
  }

  // Second pass: check every job's tmp/ for late leftover files written after exit.
  const passed = (name) => ranList.every((r) => r.job.name !== name || r.passed);
  let lateLeftoversFound = false;
  let lateLeftoversUnexplained = false;
  for (const [name, snap] of jobTmpSnapshots.entries()) {
    const afterEntries = listRelativeEntries(snap.tmpDir);
    const late = afterEntries.filter((e) => !snap.initial.has(e));
    if (late.length > 0) {
      lateLeftoversFound = true;
      if (passed(name)) lateLeftoversUnexplained = true;
      records?.forget(name);
      process.stdout.write(
        `${fmt("test_pool_leftovers_late", { name, outcome: snap.outcome, files: late.join(", ") })}\n`,
      );
    }
  }

  // Third pass: files written into the run root or a job folder, outside every TMPDIR and HOME.
  // An owned entry is not a leftover. An entry that holds an owned path, such as a folder a job made for one, is
  // looked into, so anything else it holds still is.
  const canonicalOwned = [...ownedSet].map(canonicalPath);
  // Only a real folder holds an owned path. A file or link left at that name is a leftover.
  const holdsOwned = (path) => {
    try {
      if (!lstatSync(path).isDirectory()) return false;
    } catch {
      return false;
    }
    if ([...ownedSet].some((p) => isInsideDir(path, p))) return true;
    const real = canonicalPath(path);
    return canonicalOwned.some((p) => isInsideDir(real, p));
  };
  const strays = (folder, prefix, expected) => {
    const found = [];
    for (const n of listNames(folder)) {
      const path = join(folder, n);
      if (expected.has(n) || isOwned(path)) continue;
      if (holdsOwned(path)) found.push(...strays(path, `${prefix}${n}/`, new Set()));
      else found.push(prefix + n);
    }
    return found;
  };
  let runFolderLeftoversFound = false;
  for (const [idx, name] of jobFolderNames) {
    const own = ["tmp", "home", "env.json", ...(recorded.has(join(jobsDir, idx, "checkout")) ? ["checkout"] : [])];
    const found = strays(join(jobsDir, idx), `jobs/${idx}/`, new Set(own));
    if (found.length > 0) {
      runFolderLeftoversFound = true;
      process.stdout.write(`${fmt("test_pool_leftovers_job_folder", { name, files: found.join(", ") })}\n`);
    }
  }
  const ownObjects = recorded.has(objectsDir) ? ["objects"] : [];
  // The run root's own top level is checked only when the pool owns it, so a shared folder's other files never count.
  const runStrays = [
    ...(runRootOwned ? strays(runRoot, "", new Set([...runRootBefore, "logs", "jobs"])) : []),
    ...strays(jobsDir, "jobs/", new Set([...jobsBefore, ...jobFolderNames.keys(), ...ownObjects])),
    ...strays(logsDir, "logs/", new Set([...logsBefore, ...[...jobFolderNames.keys()].map((idx) => `${idx}.log`)])),
  ];
  if (runStrays.length > 0) {
    runFolderLeftoversFound = true;
    process.stdout.write(`${fmt("test_pool_leftovers_run_folder", { files: runStrays.join(", ") })}\n`);
  }

  // Link-safe cleanup that leaves in place any folder moved or replaced during the run.
  const recordedIdents = new Set(recorded.values());
  const folderReports = removeRecordedFolders(
    recorded,
    runRootOwned ? new Set() : new Set([runRoot]),
    [...ownedSet].filter((p) => !recorded.has(p) && !aliases.has(p) && !recordedIdents.has(folderIdentity(p))).sort(),
    new Map([...jobFolderNames].map(([idx, name]) => [join(jobsDir, idx), name])),
  );
  for (const line of folderReports) process.stderr.write(`${line}\n`);

  // A fault no failed job explains may belong to any job, so it leaves no pass to trust. A late file in a failed job's
  // folder is that job's. A failed closing job checks again next time, since a job that failed has to run again.
  const jobFailed = ranList.some((r) => !r.job.finally && !r.passed);
  const finalFailed = !jobFailed && ranList.some((r) => r.job.finally && !r.passed);
  const leftovers = lateLeftoversUnexplained || runFolderLeftoversFound || folderReports.length > 0;
  if (finalFailed || leftovers || groups.some((group) => !group.passed)) {
    for (const name of results.keys()) records?.forget(name);
  }
  const notSaved = records?.finish() ?? null;

  // A stop can be why a test failed, so only a run that ends by itself leaves marks.
  for (const rec of stopState.signal ? [] : ranList.filter((r) => r.disproved)) {
    const detail = records.footprints.mark(rec.job);
    rec.marked = detail === null;
    const key = rec.marked ? "test_pool_wrong_footprint" : "test_pool_mark_not_saved";
    process.stdout.write(`${fmt(key, { name: rec.job.name, detail })}\n`);
  }

  // Save durations for passing jobs only.
  if (!stopState.signal) {
    const updates = {};
    for (const rec of ranList) {
      if (rec.passed) updates[rec.job.name] = Math.round(rec.elapsedMs / 10) / 100;
    }
    for (const file of durations) saveDurations(file, updates);
  }

  // Aggregate counters and print summary.
  const totalElapsedMs = Date.now() - runStart;
  const totals = { tests: 0, pass: 0, fail: 0, cancelled: 0, skipped: 0, screens: 0, screensPass: 0, screensFail: 0 };
  for (const rec of ranList) {
    totals.tests += rec.counters.tests;
    totals.pass += rec.counters.pass;
    totals.fail += rec.counters.fail;
    totals.cancelled += rec.counters.cancelled;
    totals.skipped += rec.counters.skipped;
    totals.screens += rec.counters.screens;
    totals.screensPass += rec.counters.screensPass;
    totals.screensFail += rec.counters.screensFail;
  }

  const regularRanCount = ranList.filter((r) => !r.job.finally).length;
  if (!nothingToRun) {
    process.stdout.write(
      `${fmt("test_pool_summary_jobs", {
        ran: regularRanCount,
        total: totalRegular,
        workers: workerLimit,
        seconds: fmtSeconds(totalElapsedMs),
      })}\n`,
    );
  }
  if (totals.tests > 0) {
    process.stdout.write(`${fmt("test_pool_summary_tests", totals)}\n`);
  }
  if (totals.screens > 0) {
    process.stdout.write(
      `${fmt("test_pool_summary_screens", {
        screens: totals.screens,
        pass: totals.screensPass,
        fail: totals.screensFail,
      })}\n`,
    );
  }

  for (const line of repeats) process.stdout.write(`${line}\n`);

  if (ranList.length > 0) {
    const slowest = [...ranList].sort((a, b) => b.elapsedMs - a.elapsedMs).slice(0, 10);
    process.stdout.write(`${fmt("test_pool_slowest_header")}\n`);
    for (const rec of slowest) {
      process.stdout.write(
        `${fmt("test_pool_slowest_row", {
          seconds: fmtSeconds(rec.elapsedMs),
          status: rec.passed ? "ok" : "FAIL",
          name: rec.job.name,
        })}\n`,
      );
    }
  }

  if (opts.resultsFd !== null) {
    closeSync(stdio[opts.resultsFd]);
    const jobRow = ({ job, passed, outcome, elapsedMs, counters, reported }) => ({
      entry: job.entryName,
      name: job.name,
      target: job.targetKey,
      passed,
      outcome,
      duration_ms: elapsedMs,
      counts: countersToWire(counters),
      ...reported,
    });
    // A stopped test proves nothing, so it has no mark.
    const markOf = ({ job, passed, marked }) =>
      passed || stopState.signal || !mayHaveFootprint(job)
        ? {}
        : { mark: { ...records.footprints.markOf(job), saved: marked } };
    const jobs = ranList.map((rec) => ({ ...jobRow(rec), ...markOf(rec) }));
    const report = { schema: "test-results.v1", jobs, groups, not_started: notStarted };
    if (savedJobs.length > 0) {
      report.recorded = savedJobs.map((job) => {
        const pass = saved.get(job.name);
        const { counts, duration_ms, ended_at, host, unaffected_since } = pass;
        const row = {
          entry: job.entryName,
          name: job.name,
          target: job.targetKey,
          passed: true,
          outcome: "saved pass",
        };
        const since = unaffected_since ? { unaffected_since } : {};
        return { ...row, duration_ms, counts, ...reportedFields(pass), ended_at, host, ...since };
      });
    }
    if (unaffected > 0) report.unaffected = unaffected;
    writeFileSync(opts.resultsFd, `${JSON.stringify(report)}\n`);
    closeSync(opts.resultsFd);
  }

  const failedNames = ranList.filter((r) => !r.passed).map((r) => r.job.name);
  if (failedNames.length > 0) {
    process.stdout.write(`${fmt("test_pool_failed_list", { names: failedNames.join(", ") })}\n`);
  }

  if (notStarted.length > 0) {
    process.stdout.write(`${fmt("test_pool_not_started_header")}\n`);
    for (const item of notStarted) {
      process.stdout.write(`${fmt("test_pool_not_started_row", item)}\n`);
    }
  }

  if (notSaved !== null) process.stdout.write(`${fmt("test_pool_not_saved", { reason: notSaved })}\n`);

  if (stopState.signal) {
    const code = 128 + (SIGNAL_NUMBERS[stopState.signal] || 15);
    process.stdout.write(`${fmt("test_pool_stopped", { signal: stopState.signal, code })}\n`);
    return code;
  }
  if (
    failedNames.length > 0 ||
    notStarted.length > 0 ||
    groups.some((group) => !group.passed) ||
    lateLeftoversFound ||
    runFolderLeftoversFound ||
    folderReports.length > 0
  ) {
    return 1;
  }
  return 0;
}

// Entry dispatch (all top-level constants initialized above).
if (process.argv[2] === "--internal-leader") {
  runLeader(process.argv.slice(3));
} else {
  const stopState = {
    signal: null,
    secondStop: false,
    onFirstStop: null,
    onSecondStop: null,
    onStartFault: null,
  };

  function handleStopSignal(sig) {
    if (!stopState.signal) {
      stopState.signal = sig;
      if (stopState.onFirstStop) stopState.onFirstStop(sig);
    } else {
      stopState.secondStop = true;
      if (stopState.onSecondStop) stopState.onSecondStop(sig);
    }
  }

  // Whoever read the output has gone, as in `script/test | head -n 1`: print nothing more and stop as for SIGTERM.
  function handleOutputError(err) {
    if (err.code !== "EPIPE") throw err;
    for (const stream of [process.stdout, process.stderr]) {
      // Node's own write takes an encoding before the callback, or leaves it out.
      stream.write = (_text, encoding, callback) => {
        const written = typeof encoding === "function" ? encoding : callback;
        if (written) setImmediate(written);
        return true;
      };
    }
    if (!stopState.signal) handleStopSignal("SIGTERM");
  }

  process.stdout.on("error", handleOutputError);
  process.stderr.on("error", handleOutputError);
  process.on("SIGINT", () => handleStopSignal("SIGINT"));
  process.on("SIGTERM", () => handleStopSignal("SIGTERM"));
  if (process.env.TEST_POOL_HUP_IGNORED === "1") {
    // Node resets inherited SIG_IGN on SIGHUP to SIG_DFL at startup; keep it ignored.
    process.on("SIGHUP", () => {});
  } else {
    process.on("SIGHUP", () => handleStopSignal("SIGHUP"));
  }

  main(stopState).then(
    (code) => exitAfterFlush(code),
    (err) => {
      process.stderr.write(`${err?.stack || err}\n`);
      stopState.onStartFault?.();
      exitAfterFlush(1);
    },
  );
}
