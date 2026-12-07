import { execFile } from "node:child_process";

export function realExec(env = {}) {
  return (command, args = [], options = {}) =>
    new Promise((resolve, reject) => {
      execFile(command, args, { env: { ...process.env, ...env }, timeout: options.timeout ?? 30000, encoding: "utf8" }, (error, stdout, stderr) => {
        if (error && error.code === "ENOENT") return reject(error);
        resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, stdout, stderr });
      });
    });
}

export function scriptedExec(rules) {
  const calls = [];
  const exec = async (command, args = [], options = {}) => {
    calls.push({ command, args, options });
    const rule = rules.find(([matches]) => matches(command, args));
    if (!rule) throw new Error(`unexpected exec: ${command} ${args.join(" ")}`);
    const outcome = typeof rule[1] === "function" ? await rule[1](command, args) : rule[1];
    if (outcome instanceof Error) throw outcome;
    return { code: 0, stdout: "", stderr: "", ...outcome };
  };
  return { exec, calls };
}

export const isCommand = (name) => (command) => command === name;
export const isShell = (needle) => (command, args) => command === "/bin/sh" && args.some((arg) => arg.includes(needle));
export const detectOutput = ({ server = "", cli = "", model = "" } = {}) => `whisper-server=${server}\nwhisper-cli=${cli}\nmodel=${model}\n`;
export const isScript = (script) => (command, args) => command === "/bin/sh" && args[1] === script;
