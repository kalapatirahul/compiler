"use strict";

// AMIH - ADVANCED MECHANISM INTEGRATION HUB
// PASSWORD-FREE FRONTEND WITH FIREBASE ACTIVITY TRACKING

// CONFIGURATION

const MIN_ROLL = 1;
const MAX_ROLL = 58;
const INDENT = "    ";

const LOCAL_WS_URL =
    "ws://127.0.0.1:3000/terminal";

const PRODUCTION_WS_URL =
    "wss://compiler-jra9.onrender.com/terminal";

const LOCAL_ACTIVITY_URL =
    "http://127.0.0.1:3000/api/activity";

const PRODUCTION_ACTIVITY_URL =
    "https://compiler-jra9.onrender.com/api/activity";

const $ = id => document.getElementById(id);

// APPLICATION STATE

let student = {
    rollNumber: "",
    name: ""
};

let sessionId = "";

let currentMode = "practice";
let secretCode = "";
let secretIndex = 0;

let isRunning = false;
let socket = null;
let stopRequested = false;

let connectionTimer = null;
let stopTimer = null;

// ========================================
// FIREBASE ACTIVITY TRACKING
// ========================================

function getActivityURL() {

    const hostname = window.location.hostname;

    if (
        ["localhost", "127.0.0.1", ""]
            .includes(hostname)
    ) {

        return LOCAL_ACTIVITY_URL;

    }

    return PRODUCTION_ACTIVITY_URL;

}

// GENERATE UNIQUE SESSION ID

function generateSessionId() {

    if (
        window.crypto &&
        typeof window.crypto.randomUUID === "function"
    ) {

        return window.crypto.randomUUID();

    }

    return (
        Date.now().toString(36) +
        "-" +
        Math.random().toString(36).slice(2) +
        "-" +
        Math.random().toString(36).slice(2)
    );

}

// RECORD STUDENT ACTIVITY

async function recordActivity(activity, additionalData = {}) {

    if (
        !student.rollNumber ||
        !student.name ||
        !sessionId
    ) {

        return;

    }

    const activityData = {

        rollNumber: student.rollNumber,

        name: student.name,

        sessionId: sessionId,

        activity: activity,

        ...additionalData

    };

    try {

        const response = await fetch(
            getActivityURL(),
            {
                method: "POST",

                headers: {
                    "Content-Type": "application/json"
                },

                body: JSON.stringify(activityData)

            }
        );

        if (!response.ok) {

            console.warn(
                "Activity recording failed:",
                response.status
            );

        }

    } catch (error) {

        console.warn(
            "Activity tracking unavailable:",
            error.message
        );

    }

}

// ========================================
// ACTIVITY TRACKING NOTICE
// ========================================

function addActivityNotice() {

    const form = $("loginForm");

    if ($("activityNotice")) return;

    const notice = document.createElement("p");

    notice.id = "activityNotice";

    notice.className = "hint";

    notice.textContent =
        "Activity notice: Your name, roll number, login and logout times, " +
        "mode selections and Java code submitted using Run are recorded " +
        "for AMIH administration. Do not include passwords, API keys " +
        "or other sensitive information in your code.";

    notice.style.marginTop = "16px";

    notice.style.textAlign = "left";

    form.appendChild(notice);

}

// ========================================
// PAGE NAVIGATION
// ========================================

function show(pageId) {

    const pages = [
        "loginPage",
        "modePage",
        "prankSetupPage",
        "editorPage"
    ];

    pages.forEach(id => {

        $(id).classList.toggle(
            "hidden",
            id !== pageId
        );

    });

}

// ========================================
// LOGIN
// ========================================

function login(event) {

    event.preventDefault();

    const rollNumber =
        $("rollNumber").value.trim().toUpperCase();

    const name =
        $("studentName").value.trim();

    const error = $("loginError");

    error.textContent = "";

    if (!name) {

        error.textContent =
            "Please enter your name.";

        return;

    }

    if (name.length > 80) {

        error.textContent =
            "Name must be 80 characters or fewer.";

        return;

    }

    const match = rollNumber.match(
        /^24102A05(\d{4})$/
    );

    if (!match) {

        error.textContent =
            "This website is only for VI Semester IT Students.";

        return;

    }

    const rollSuffix = Number(match[1]);

    if (
        rollSuffix < MIN_ROLL ||
        rollSuffix > MAX_ROLL
    ) {

        error.textContent =
            "This website is only for VI Semester IT Students.";

        return;

    }

    student.rollNumber = rollNumber;
    student.name = name;

    // CREATE NEW LOGIN SESSION

    sessionId = generateSessionId();

    // RECORD LOGIN

    void recordActivity("login");

    $("welcomeMessage").textContent =
        `Welcome, ${student.name}! Choose your coding mode.`;

    show("modePage");

}

// ========================================
// MODE SELECTION
// ========================================

function openMode(mode) {

    if (isRunning) return;

    currentMode = mode;

    secretCode = "";
    secretIndex = 0;

    $("codeEditor").value = "";
    $("language").value = "java";

    updateFileName();
    updateLineNumbers();
    clearTerminal();

    if (mode === "practice") {

        // RECORD PRACTICE SELECTION

        void recordActivity("practice");

        show("editorPage");

        $("codeEditor").focus();

    } else {

        // RECORD AUTOTYPE SELECTION

        void recordActivity("autotype");

        $("secretCode").value = "";

        show("prankSetupPage");

        $("secretCode").focus();

    }

}

// ========================================
// AUTOTYPE SETUP
// ========================================

function finishPrankSetup() {

    const enteredCode =
        $("secretCode").value;

    if (!enteredCode.trim()) {

        alert("Please enter a secret code first.");

        return;

    }

    secretCode = enteredCode;
    secretIndex = 0;
    currentMode = "prank";

    $("codeEditor").value = "";

    updateLineNumbers();
    updateFileName();
    clearTerminal();

    show("editorPage");

    $("codeEditor").focus();

}

// ========================================
// EDITOR UTILITIES
// ========================================

const BRACKET_PAIRS = {

    "{": "}",
    "(": ")",
    "[": "]",
    '"': '"',
    "'": "'"

};

function insertText(editor, text, start, end, cursor) {

    editor.value =
        editor.value.slice(0, start) +
        text +
        editor.value.slice(end);

    editor.setSelectionRange(
        cursor,
        cursor
    );

    updateLineNumbers();

}

function getCurrentLine(editor) {

    const position = editor.selectionStart;

    const before =
        editor.value.slice(0, position);

    return before.slice(
        before.lastIndexOf("\n") + 1
    );

}

function getIndentation(line) {

    return line.match(/^\s*/)[0];

}

// ========================================
// PRACTICE MODE
// ========================================

function handlePracticeKey(event) {

    const editor = $("codeEditor");

    const code = editor.value;

    const start = editor.selectionStart;
    const end = editor.selectionEnd;

    const selected = code.slice(start, end);

    if (
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.isComposing
    ) return;

    // TAB

    if (event.key === "Tab") {

        event.preventDefault();

        insertText(
            editor,
            INDENT,
            start,
            end,
            start + INDENT.length
        );

        return;

    }

    // AUTOMATIC BRACKETS

    if (BRACKET_PAIRS[event.key]) {

        event.preventDefault();

        const closing =
            BRACKET_PAIRS[event.key];

        if (selected) {

            insertText(
                editor,
                event.key + selected + closing,
                start,
                end,
                start + 1 + selected.length
            );

            return;

        }

        if (
            (event.key === '"' ||
                event.key === "'") &&
            code[start] === event.key
        ) {

            editor.setSelectionRange(
                start + 1,
                start + 1
            );

            return;

        }

        insertText(
            editor,
            event.key + closing,
            start,
            end,
            start + 1
        );

        return;

    }

    // SKIP EXISTING CLOSING BRACKETS

    if (
        ["}", ")", "]"].includes(event.key) &&
        code[start] === event.key &&
        start === end
    ) {

        event.preventDefault();

        editor.setSelectionRange(
            start + 1,
            start + 1
        );

        return;

    }

    // SMART BACKSPACE

    if (event.key === "Backspace") {

        if (start === end && start > 0) {

            const previous = code[start - 1];
            const next = code[start];

            if (BRACKET_PAIRS[previous] === next) {

                event.preventDefault();

                editor.value =
                    code.slice(0, start - 1) +
                    code.slice(start + 1);

                editor.setSelectionRange(
                    start - 1,
                    start - 1
                );

                updateLineNumbers();

            }

        }

        return;

    }

    // SMART ENTER

    if (event.key === "Enter") {

        event.preventDefault();

        const line = getCurrentLine(editor);

        const indentation =
            getIndentation(line);

        const previousChar = code[start - 1];
        const nextChar = code[end];

        if (
            start === end &&
            previousChar === "{" &&
            nextChar === "}"
        ) {

            const innerIndent =
                indentation + INDENT;

            const insertion =
                "\n" + innerIndent +
                "\n" + indentation;

            insertText(
                editor,
                insertion,
                start,
                end,
                start + 1 + innerIndent.length
            );

            return;

        }

        let newIndent = indentation;

        if (line.trimEnd().endsWith("{")) {

            newIndent += INDENT;

        }

        if (
            nextChar === "}" &&
            newIndent.length >= INDENT.length
        ) {

            newIndent =
                newIndent.slice(0, -INDENT.length);

        }

        insertText(
            editor,
            "\n" + newIndent,
            start,
            end,
            start + 1 + newIndent.length
        );

    }

}

// ========================================
// AUTOTYPE MODE
// ========================================

function handlePrankKey(event) {

    if (currentMode !== "prank") return;

    const editor = $("codeEditor");

    if (event.ctrlKey || event.metaKey) {

        const key = event.key.toLowerCase();

        if (["v", "x", "z", "y"].includes(key)) {

            event.preventDefault();

        }

        return;

    }

    if (event.altKey || event.isComposing) return;

    if (
        event.key === "Backspace" ||
        event.key === "Delete"
    ) {

        event.preventDefault();

        return;

    }

    if (
        event.key.length !== 1 &&
        event.key !== "Enter" &&
        event.key !== "Tab"
    ) return;

    event.preventDefault();

    if (secretIndex >= secretCode.length) return;

    secretIndex++;

    editor.value =
        secretCode.slice(0, secretIndex);

    editor.setSelectionRange(
        editor.value.length,
        editor.value.length
    );

    editor.scrollTop = editor.scrollHeight;

    updateLineNumbers();

}

function preventPrankEditing(event) {

    if (currentMode === "prank") {

        event.preventDefault();

    }

}

// ========================================
// FILE NAME
// ========================================

function updateFileName() {

    const language = $("language").value;

    const fileNames = {

        java: "Main.java",
        python: "main.py",
        c: "main.c",
        cpp: "main.cpp"

    };

    $("fileName").textContent =
        fileNames[language] || "main.txt";

}

// ========================================
// LINE NUMBERS
// ========================================

function updateLineNumbers() {

    const code = $("codeEditor").value;

    const lineCount =
        Math.max(1, code.split("\n").length);

    $("lineNumbers").textContent =
        Array.from(
            { length: lineCount },
            (_, index) => index + 1
        ).join("\n");

    $("lineNumbers").scrollTop =
        $("codeEditor").scrollTop;

}

// ========================================
// TERMINAL UTILITIES
// ========================================

function appendTerminal(text) {

    const output = $("output");

    if (
        output.textContent ===
        "Output will appear here..."
    ) {

        output.textContent = "";

    }

    output.textContent += text;

    $("terminal").scrollTop =
        $("terminal").scrollHeight;

}

function clearTerminal() {

    $("output").textContent =
        "Output will appear here...";

    $("terminalStatus").textContent = "Ready";

    $("terminalInput").value = "";

    setTerminalInput(false);

}

function setTerminalInput(enabled) {

    $("terminalInputRow").classList.toggle(
        "hidden",
        !enabled
    );

    $("terminalInput").disabled = !enabled;

    if (enabled) {

        $("terminalInput").focus();

        $("terminal").scrollTop =
            $("terminal").scrollHeight;

    }

}

// ========================================
// CLEAR CODE
// ========================================

function clearEditor() {

    if (isRunning) return;

    $("codeEditor").value = "";

    if (currentMode === "prank") {

        secretIndex = 0;

    }

    updateLineNumbers();
    clearTerminal();

    $("codeEditor").focus();

}

// ========================================
// WEBSOCKET URL
// ========================================

function getWebSocketURL() {

    const hostname = window.location.hostname;

    if (
        ["localhost", "127.0.0.1", ""]
            .includes(hostname)
    ) {

        return LOCAL_WS_URL;

    }

    return PRODUCTION_WS_URL;

}

// ========================================
// RUN AND STOP BUTTONS
// ========================================

function resetRunButtons() {

    isRunning = false;

    $("runBtn").disabled = false;

    $("runBtn").textContent = "▶ Run";

    $("stopBtn").disabled = true;

    $("clearBtn").disabled = false;

    $("editorBackBtn").disabled = false;

    $("codeEditor").readOnly = false;

    setTerminalInput(false);

}

// ========================================
// FINISH EXECUTION
// ========================================

function finishExecution(status) {

    clearTimeout(connectionTimer);
    clearTimeout(stopTimer);

    connectionTimer = null;
    stopTimer = null;

    const currentSocket = socket;

    socket = null;

    resetRunButtons();

    $("terminalStatus").textContent = status;

    if (
        currentSocket &&
        (
            currentSocket.readyState === WebSocket.OPEN ||
            currentSocket.readyState === WebSocket.CONNECTING
        )
    ) {

        currentSocket.close();

    }

}

// ========================================
// WEBSOCKET CONNECTION
// ========================================

function connectTerminal(code) {

    $("output").textContent = "";

    setTerminalInput(false);

    const wsUrl = getWebSocketURL();

    const isOnline = wsUrl.startsWith("wss://");

    if (
        !wsUrl.startsWith("ws://") &&
        !wsUrl.startsWith("wss://")
    ) {

        appendTerminal(
            "Invalid WebSocket URL: " + wsUrl
        );

        finishExecution("Invalid backend URL.");

        return;

    }

    $("terminalStatus").textContent =
        isOnline
            ? "Connecting to Render server..."
            : "Connecting to local AMIH server...";

    let ws;

    try {

        ws = new WebSocket(wsUrl);

        socket = ws;

    } catch (error) {

        appendTerminal(
            "Connection error: " + error.message
        );

        finishExecution("Connection failed.");

        return;

    }

    // CONNECTION TIMEOUT

    connectionTimer = setTimeout(() => {

        if (socket !== ws) return;

        if (ws.readyState === WebSocket.CONNECTING) {

            appendTerminal(
                "\nConnection timed out.\n" +
                "The backend server may be starting. Try again."
            );

            finishExecution("Connection timed out.");

        }

    }, isOnline ? 90000 : 10000);

    // CONNECTION OPEN

    ws.addEventListener("open", () => {

        if (socket !== ws) return;

        clearTimeout(connectionTimer);

        if (stopRequested) {

            finishExecution("Connection cancelled.");

            return;

        }

        ws.send(JSON.stringify({

            type: "start",

            code: code

        }));

        $("terminalStatus").textContent =
            "Compiling Java program...";

    });

    // SERVER MESSAGES

    ws.addEventListener("message", event => {

        if (socket !== ws) return;

        let message;

        try {

            message = JSON.parse(event.data);

        } catch {

            appendTerminal(String(event.data));

            return;

        }

        if (!message || typeof message !== "object") {

            return;

        }

        switch (message.type) {

            case "output":

                appendTerminal(
                    message.data ?? ""
                );

                break;

            case "input":

                if (stopRequested) break;

                setTerminalInput(true);

                $("terminalStatus").textContent =
                    "Program is waiting for input...";

                break;

            case "started":

                if (stopRequested) break;

                $("terminalStatus").textContent =
                    "Program is running.";

                break;

            case "error":

                appendTerminal(
                    "\n" +
                    (message.data || "Unknown server error") +
                    "\n"
                );

                setTerminalInput(false);

                break;

            case "finished":

                finishExecution(
                    `Program finished (exit code: ${message.exitCode ?? "unknown"}).`
                );

                break;

            case "stopped":

                finishExecution(
                    "Program stopped."
                );

                break;

        }

    });

    // CONNECTION ERROR

    ws.addEventListener("error", () => {

        if (socket !== ws) return;

        if (isOnline) {

            appendTerminal(
                "\nCannot connect to Render backend.\n" +
                "Backend URL: " + wsUrl + "\n" +
                "Check whether your Render service is live."
            );

        } else {

            appendTerminal(
                "\nCannot connect to AMIH server.\n" +
                "Make sure server.js is running on port 3000."
            );

        }

        finishExecution("Connection failed.");

    });

    // CONNECTION CLOSED

    ws.addEventListener("close", () => {

        if (socket !== ws) return;

        finishExecution("Connection closed.");

    });

}

// ========================================
// RUNTIME INPUT
// ========================================

function sendTerminalInput() {

    if (
        !socket ||
        socket.readyState !== WebSocket.OPEN ||
        !isRunning ||
        stopRequested
    ) return;

    const input = $("terminalInput").value;

    socket.send(JSON.stringify({

        type: "input",

        data: input + "\n"

    }));

    appendTerminal(input + "\n");

    $("terminalInput").value = "";

    $("terminalInput").focus();

    $("terminalStatus").textContent =
        "Input sent. Waiting for program...";

}

// ========================================
// RUN CODE
// ========================================

function runCode() {

    if (isRunning) return;

    const code = $("codeEditor").value;

    const language = $("language").value;

    if (!code.trim()) {

        $("output").textContent =
            "Please enter some code first.";

        return;

    }

    if (
        currentMode === "prank" &&
        secretIndex < secretCode.length
    ) {

        alert(
            "Please reveal the complete secret code before running."
        );

        return;

    }

    if (language !== "java") {

        $("output").textContent =
            "Please select Java.";

        return;

    }

    if (
        new TextEncoder().encode(code).length >
        100 * 1024
    ) {

        $("output").textContent =
            "Source code size limit exceeded.";

        return;

    }

    // RECORD RUN ACTIVITY AND JAVA SOURCE CODE

    void recordActivity("run", {

        mode:
            currentMode === "practice"
                ? "practice"
                : "autotype",

        language: "Java",

        code: code

    });

    isRunning = true;
    stopRequested = false;

    $("runBtn").disabled = true;

    $("runBtn").textContent = "Running...";

    $("stopBtn").disabled = false;

    $("clearBtn").disabled = true;

    $("editorBackBtn").disabled = true;

    $("codeEditor").readOnly = true;

    connectTerminal(code);

}

// ========================================
// STOP PROGRAM
// ========================================

function stopProgram() {

    if (!socket || !isRunning) return;

    stopRequested = true;

    $("stopBtn").disabled = true;

    setTerminalInput(false);

    $("terminalStatus").textContent =
        "Stopping program...";

    if (socket.readyState === WebSocket.OPEN) {

        socket.send(JSON.stringify({

            type: "stop"

        }));

        stopTimer = setTimeout(() => {

            if (isRunning && stopRequested) {

                finishExecution(
                    "Disconnected. Server stop not confirmed."
                );

            }

        }, 3000);

    } else {

        finishExecution(
            "Connection cancelled."
        );

    }

}

// ========================================
// BACK TO MODE SELECTION
// ========================================

function backToModes() {

    if (isRunning) return;

    currentMode = "practice";

    secretCode = "";
    secretIndex = 0;

    $("codeEditor").value = "";

    $("secretCode").value = "";

    resetRunButtons();

    updateLineNumbers();

    clearTerminal();

    show("modePage");

}

// ========================================
// LOGOUT
// ========================================

function logout() {

    if (isRunning) return;

    // RECORD LOGOUT BEFORE CLEARING STUDENT DATA

    void recordActivity("logout");

    student = {

        rollNumber: "",

        name: ""

    };

    sessionId = "";

    currentMode = "practice";

    secretCode = "";
    secretIndex = 0;

    $("loginForm").reset();

    $("loginError").textContent = "";

    $("welcomeMessage").textContent = "";

    $("secretCode").value = "";

    $("codeEditor").value = "";

    $("language").value = "java";

    resetRunButtons();

    updateLineNumbers();

    updateFileName();

    clearTerminal();

    show("loginPage");

}

// ========================================
// EVENT LISTENERS
// ========================================

document.addEventListener("DOMContentLoaded", () => {

    // ACTIVITY NOTICE

    addActivityNotice();

    // LOGIN

    $("loginForm").addEventListener(
        "submit",
        login
    );

    // MODE SELECTION

    $("practiceBtn").addEventListener(
        "click",
        () => openMode("practice")
    );

    $("prankBtn").addEventListener(
        "click",
        () => openMode("prank")
    );

    // AUTOTYPE SETUP

    $("doneBtn").addEventListener(
        "click",
        finishPrankSetup
    );

    $("setupBackBtn").addEventListener(
        "click",
        backToModes
    );

    // NAVIGATION

    $("editorBackBtn").addEventListener(
        "click",
        backToModes
    );

    $("logoutBtn").addEventListener(
        "click",
        logout
    );

    // RUN AND STOP

    $("runBtn").addEventListener(
        "click",
        runCode
    );

    $("stopBtn").addEventListener(
        "click",
        stopProgram
    );

    // CLEAR CODE

    $("clearBtn").addEventListener(
        "click",
        clearEditor
    );

    // CLEAR OUTPUT

    $("clearOutputBtn").addEventListener(
        "click",
        () => {

            if (!isRunning) {

                clearTerminal();

            }

        }
    );

    // RUNTIME INPUT

    $("terminalInput").addEventListener(
        "keydown",
        event => {

            if (event.key === "Enter") {

                event.preventDefault();

                sendTerminalInput();

            }

        }
    );

    // TERMINAL FOCUS

    $("terminal").addEventListener(
        "click",
        () => {

            if (
                isRunning &&
                !$("terminalInputRow")
                    .classList.contains("hidden")
            ) {

                $("terminalInput").focus();

            }

        }
    );

    // LANGUAGE SELECTION

    $("language").addEventListener(
        "change",
        updateFileName
    );

    // LINE NUMBERS

    $("codeEditor").addEventListener(
        "input",
        () => {

            if (currentMode === "prank") {

                $("codeEditor").value =
                    secretCode.slice(0, secretIndex);

            }

            updateLineNumbers();

        }
    );

    // KEYBOARD HANDLING

    $("codeEditor").addEventListener(
        "keydown",
        event => {

            if (isRunning) return;

            if (currentMode === "practice") {

                handlePracticeKey(event);

            } else if (currentMode === "prank") {

                handlePrankKey(event);

            }

        }
    );

    // PREVENT UNWANTED AUTOTYPE EDITING

    ["beforeinput", "paste", "cut", "drop"].forEach(
        eventName => {

            $("codeEditor").addEventListener(
                eventName,
                preventPrankEditing
            );

        }
    );

    // SYNCHRONIZE SCROLLING

    $("codeEditor").addEventListener(
        "scroll",
        () => {

            $("lineNumbers").scrollTop =
                $("codeEditor").scrollTop;

        }
    );

    // INITIAL SETUP

    updateLineNumbers();

    updateFileName();

    clearTerminal();

    show("loginPage");

});