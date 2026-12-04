const express = require("express");
const http = require("http");
const WebSocket = require("ws");
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const os = require("os");

const app = express();
const server = http.createServer(app);

const wss = new WebSocket.Server({
    server,
    path: "/terminal",
    maxPayload: 128 * 1024
});

const PORT = 3000;

// SERVE WEBSITE

app.get("/", (req, res) => {
    res.sendFile(path.join(__dirname, "index.html"));
});

app.get("/style.css", (req, res) => {
    res.sendFile(path.join(__dirname, "style.css"));
});

app.get("/script.js", (req, res) => {
    res.sendFile(path.join(__dirname, "script.js"));
});

// WEBSOCKET CONNECTION

wss.on("connection", (ws) => {

    let javaProcess = null;
    let workDir = null;
    let timer = null;
    let running = false;
    let stopped = false;
    let outputSize = 0;

    function send(type, data) {
        if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({
                type,
                ...data
            }));
        }
    }

    function cleanup() {
        clearTimeout(timer);

        if (workDir) {
            try {
                fs.rmSync(workDir, {
                    recursive: true,
                    force: true
                });
            } catch (error) {
                console.error(error.message);
            }

            workDir = null;
        }

        javaProcess = null;
        running = false;
    }

    function stopProgram() {
        if (javaProcess) {
            stopped = true;
            javaProcess.kill();
        }
    }

    function output(data) {
        const text = data.toString();

        outputSize += Buffer.byteLength(text);

        if (outputSize > 1024 * 1024) {
            send("error", {
                data: "Output limit exceeded."
            });

            stopProgram();
            return;
        }

        send("output", { data: text });
    }

    function runJava() {

        if (stopped) {
            send("stopped", {});
            cleanup();
            return;
        }

        javaProcess = spawn(
            "java",
            [
                "-Xmx128m",
                "-cp",
                workDir,
                "Main"
            ],
            {
                cwd: workDir,
                windowsHide: true
            }
        );

        const processRef = javaProcess;

        processRef.stdin.on("error", () => {});

        processRef.on("spawn", () => {

            send("started", {});
            send("input", {});

        });

        processRef.stdout.on("data", output);
        processRef.stderr.on("data", output);

        processRef.on("error", (error) => {

            send("error", {
                data: error.message
            });

        });

        processRef.on("close", (code) => {

            if (stopped) {

                send("stopped", {});

            } else {

                send("finished", {
                    exitCode: code
                });

            }

            cleanup();

        });

    }

    function compileJava(code) {

        if (running) return;

        running = true;
        stopped = false;
        outputSize = 0;

        try {

            workDir = fs.mkdtempSync(
                path.join(os.tmpdir(), "amih-")
            );

            const filePath = path.join(
                workDir,
                "Main.java"
            );

            fs.writeFileSync(filePath, code);

        } catch (error) {

            send("error", {
                data: error.message
            });

            send("finished", {
                exitCode: 1
            });

            cleanup();
            return;

        }

        timer = setTimeout(() => {

            send("error", {
                data: "Execution time limit exceeded."
            });

            stopProgram();

        }, 120000);

        javaProcess = spawn(
            "javac",
            ["Main.java"],
            {
                cwd: workDir,
                windowsHide: true
            }
        );

        javaProcess.stdout.on("data", output);
        javaProcess.stderr.on("data", output);

        javaProcess.on("error", (error) => {

            send("error", {
                data: error.message
            });

        });

        javaProcess.on("close", (code) => {

            javaProcess = null;

            if (stopped) {

                send("stopped", {});
                cleanup();

            } else if (code === 0) {

                runJava();

            } else {

                send("finished", {
                    exitCode: code
                });

                cleanup();

            }

        });

    }

    ws.on("message", (data) => {

        let message;

        try {

            message = JSON.parse(data.toString());

        } catch {

            send("error", {
                data: "Invalid request."
            });

            return;

        }

        if (!message || typeof message !== "object") {
            return;
        }

        switch (message.type) {

            case "start":

                if (typeof message.code === "string") {
                    compileJava(message.code);
                }

                break;

            case "input":

                if (
                    javaProcess &&
                    javaProcess.stdin.writable &&
                    typeof message.data === "string"
                ) {

                    javaProcess.stdin.write(message.data);

                }

                break;

            case "stop":

                stopProgram();

                break;

        }

    });

    ws.on("close", () => {

        if (javaProcess) {

            stopProgram();

        } else {

            cleanup();

        }

    });

    ws.on("error", () => {
        stopProgram();
    });

});

// START SERVER

server.listen(PORT, "127.0.0.1", () => {

    console.log("AMIH Server is running!");
    console.log("http://127.0.0.1:3000");

});