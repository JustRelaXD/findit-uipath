// Sample reports appear whenever the page is opened.
const sampleItems = [];
const apiBase = (window.FINDIT_API_URL || "").replace(/\/$/, "");

let items = sampleItems.slice();
let selectedFilter = "All";
let isAdmin = false;

// Demo password only. Do not use this frontend-only check for real security.
const ADMIN_PASSWORD = null;

const form = document.getElementById("report-form");
const itemsContainer = document.getElementById("items");
const search = document.getElementById("search");
const message = document.getElementById("message");
const adminLoginButton = document.getElementById("admin-login-button");
const adminModal = document.getElementById("admin-modal");
const adminForm = document.getElementById("admin-form");
const adminPassword = document.getElementById("admin-password");
const adminMessage = document.getElementById("admin-message");

// The status file is a local, read-only view of UiPath-reported milestones.
// No stage is inferred from a timer, a sent email, or the existence of a PDF.
const workflowStageNames = ["email", "download", "ocr", "listing"];
let lastWorkflowRun = null;

function renderWorkflowStatus(data) {
    if (!data || !["waiting", "running", "blocked", "error", "complete"].includes(data.state) ||
        !Array.isArray(data.completed) || !data.completed.every(function (stage, index) {
            return workflowStageNames[index] === stage;
        }) || data.completed.length > workflowStageNames.length ||
        (data.stage != null && !workflowStageNames.includes(data.stage)) ||
        ((data.state === "running" || data.state === "error") &&
            data.stage !== workflowStageNames[data.completed.length]) ||
        (data.state === "complete" && data.completed.length !== workflowStageNames.length)) {
        throw new Error("Invalid workflow status");
    }
    const title = { waiting: "Waiting", running: "In progress", blocked: "Paused", error: "Failed", complete: "Complete" };
    const stateEl = document.getElementById("workflow-state");
    stateEl.textContent = title[data.state];
    stateEl.dataset.state = data.state;
    document.getElementById("workflow-message").textContent = typeof data.message === "string" ? data.message : "";
    document.querySelectorAll(".workflow-steps li").forEach(function (step, index) {
        const stage = workflowStageNames[index];
        const status = data.completed.includes(stage) ? "complete" :
            (data.stage === stage && data.state === "running") ? "running" :
            (data.stage === stage && data.state === "error") ? "error" : "waiting";
        step.dataset.status = status;
        step.querySelector("small").textContent = { complete: "Done", running: "In progress", error: "Failed", waiting: "Waiting" }[status];
        step.querySelector(".step-icon").textContent = status === "complete" ? "✓" : status === "error" ? "!" : String(index + 1);
    });
    const updated = Date.parse(data.updatedAt);
    document.getElementById("workflow-updated").textContent = Number.isNaN(updated) ?
        "Stages update only when the workflow reports them." :
        "Last status update: " + new Date(updated).toLocaleString() + ". Stages require workflow confirmation.";
    if (data.state === "complete" && data.runId && data.runId !== lastWorkflowRun) {
        // Preserve locally created reports while reloading the generated datasets.
        lastWorkflowRun = data.runId;
        refreshImports();
    }
}

function pollWorkflowStatus() {
    fetch(apiBase + "/api/status", { cache: "no-store" }).then(function (response) {
        if (!response.ok) throw new Error("Status unavailable");
        return response.json();
    }).then(renderWorkflowStatus).catch(function () {
        document.getElementById("workflow-state").textContent = "Unavailable";
        document.getElementById("workflow-state").dataset.state = "error";
        document.getElementById("workflow-message").textContent = "Cannot reach the workflow API.";
        document.getElementById("workflow-updated").textContent = "Check the API connection.";
        document.querySelectorAll(".workflow-steps li").forEach(function (step, index) {
            step.dataset.status = "waiting";
            step.querySelector("small").textContent = "Unknown";
            step.querySelector(".step-icon").textContent = String(index + 1);
        });
    });
}
pollWorkflowStatus();
setInterval(pollWorkflowStatus, 2000);
setInterval(refreshImports, 5000);

// Create a card for each report.
function makeCard(item) {
    const card = document.createElement("article");
    card.className = "item-card";

    const top = document.createElement("div");
    top.className = "card-top";
    const badge = document.createElement("span");
    badge.className = "badge " + item.type;
    badge.textContent = item.type.toUpperCase();
    top.appendChild(badge);
    if (item.sourceFile) {
        const review = document.createElement("span");
        review.className = "review-indicator";
        review.textContent = "Draft · Review needed";
        top.appendChild(review);
    }
    card.appendChild(top);

    const title = document.createElement("h3");
    title.textContent = item.name;
    card.appendChild(title);

    const detailsList = document.createElement("dl");
    detailsList.className = "card-fields";
    function addField(label, value) {
        const row = document.createElement("div");
        const term = document.createElement("dt");
        const detail = document.createElement("dd");
        term.textContent = label;
        detail.textContent = value || "Not specified";
        row.append(term, detail);
        detailsList.appendChild(row);
    }
    addField("Category", item.category);
    addField("Location", item.location);
    addField(item.sourceFile ? (item.dateBasis || (item.date ? "Event date" : item.noticeDate ? "Notice date" : "Date")) : "Date", item.date || item.noticeDate);
    card.appendChild(detailsList);

    const description = document.createElement("p");
    description.className = "card-description";
    description.textContent = item.description;
    card.appendChild(description);

    if (item.sourceFile) {
        const details = document.createElement("details");
        details.className = "review-details";
        const summary = document.createElement("summary");
        summary.textContent = "Source & review notes";
        details.appendChild(summary);
        const noticeDate = document.createElement("p");
        noticeDate.textContent = "Notice date: " + (item.noticeDate || "Not recognized");
        const source = document.createElement("p");
        source.textContent = "Source: " + item.sourceFile;
        details.append(noticeDate, source);
        if (Array.isArray(item.reviewFlags) && item.reviewFlags.length) {
            const notes = document.createElement("ul");
            notes.className = "review-notes";
            item.reviewFlags.forEach(function (flag) {
                const note = document.createElement("li");
                note.textContent = flag;
                notes.appendChild(note);
            });
            details.appendChild(notes);
        }
        card.appendChild(details);
    }

    // Only show the status-change button after admin login.
    if (isAdmin) {
        const action = document.createElement("div");
        action.className = "admin-action";

        const changeButton = document.createElement("button");
        changeButton.type = "button";
        changeButton.className = "button";
        changeButton.textContent = item.type === "Lost" ? "Change to Found" : "Change to Lost";

        changeButton.addEventListener("click", function () {
            item.type = item.type === "Lost" ? "Found" : "Lost";
            showItems();
        });

        action.appendChild(changeButton);
        card.appendChild(action);

    }

    return card;
}

// Show items matching the search text and selected filter.
function showItems() {
    const word = search.value.toLowerCase().trim();

    const results = items.filter(function (item) {
        const correctType = selectedFilter === "All" || item.type === selectedFilter;
        const correctText = item.name.toLowerCase().includes(word) ||
            (item.location || "").toLowerCase().includes(word);
        return correctType && correctText;
    });

    itemsContainer.innerHTML = "";

    results.forEach(function (item) {
        itemsContainer.appendChild(makeCard(item));
    });

    document.getElementById("result-count").textContent = results.length + " item(s) shown";
    document.getElementById("empty").hidden = results.length > 0;

    document.getElementById("lost-count").textContent =
        items.filter(function (item) { return item.type === "Lost"; }).length;
    document.getElementById("found-count").textContent =
        items.filter(function (item) { return item.type === "Found"; }).length;
}

// Add a new report to the list without reloading the page.
form.addEventListener("submit", function (event) {
    event.preventDefault();

    const newItem = {
        type: "Lost",
        name: document.getElementById("name").value.trim(),
        category: document.getElementById("category").value,
        location: document.getElementById("location").value.trim(),
        date: document.getElementById("date").value,
        description: document.getElementById("description").value.trim()
    };

    if (!newItem.name || !newItem.category || !newItem.location ||
        !newItem.date || !newItem.description) {
        message.textContent = "Please complete every field.";
        message.style.color = "#b73535";
        return;
    }

    items.unshift(newItem);
    form.reset();
    message.textContent = "Report added successfully!";
    message.style.color = "#17734e";

    search.value = "";
    selectedFilter = "All";
    document.querySelectorAll(".filter").forEach(function (button) {
        button.classList.toggle("active", button.dataset.filter === "All");
    });

    showItems();
});

// Search as the user types.
search.addEventListener("input", showItems);

// Filter by All, Lost, or Found.
document.querySelectorAll(".filter").forEach(function (button) {
    button.addEventListener("click", function () {
        selectedFilter = button.dataset.filter;

        document.querySelectorAll(".filter").forEach(function (otherButton) {
            otherButton.classList.toggle("active", otherButton === button);
        });

        showItems();
    });
});

// Refresh generated datasets without removing manually added in-memory reports.
let importedItems = [];
function refreshImports() {
return Promise.allSettled([apiBase + "/api/listings"].map(function (url) {
    return fetch(url, { cache: "no-store" }).then(function (response) {
        if (!response.ok) throw new Error("Import unavailable");
        return response.json();
    }).then(function (data) {
        if (!Array.isArray(data)) throw new Error("Invalid import file");
        return data;
    });
})).then(function (results) {
    const imports = [];
    results.forEach(function (result) {
        if (result.status === "fulfilled") imports.push(...result.value);
    });
    items = imports.concat(items.filter(function (item) { return !importedItems.includes(item); }));
    importedItems = imports;
    showItems();
    document.getElementById("import-status").textContent =
        imports.length + " imported report(s) loaded." +
        (results.some(function (r) { return r.status === "rejected"; }) ?
            " An import file is unavailable; check the guide." : "");
});
}
showItems();
refreshImports();

/* Admin login popup controls. */
adminLoginButton.addEventListener("click", function () {
    if (isAdmin) {
        isAdmin = false;
        adminLoginButton.textContent = "Admin Login";
        showItems();
    } else {
        adminMessage.textContent = "";
        adminMessage.style.color = "#25332d";
        adminPassword.value = "";
        adminModal.hidden = false;
        adminPassword.focus();
    }
});

function closeAdminModal() {
    adminModal.hidden = true;
}

document.getElementById("cancel-admin").addEventListener("click", closeAdminModal);
document.getElementById("modal-backdrop").addEventListener("click", closeAdminModal);

adminForm.addEventListener("submit", function (event) {
    event.preventDefault();

    if (adminPassword.value === ADMIN_PASSWORD) {
        isAdmin = true;
        adminLoginButton.textContent = "Logout Admin";
        closeAdminModal();
        showItems();
    } else {
        adminMessage.textContent = "Incorrect password. Please try again.";
        adminMessage.style.color = "#b73535";
    }
});
