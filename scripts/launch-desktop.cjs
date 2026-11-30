const { spawn } = require("node:child_process");
const path = require("node:path");
const electronBinary = require("electron");

// ELECTRON_RUN_AS_NODE makes Electron behave like plain Node, which breaks the
// app launch; strip it for this child process.
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electronBinary, [path.join(__dirname, "..")], { stdio: "inherit", env });
child.on("exit", (code) => process.exit(code ?? 0));
