// Sample reports appear whenever the page is opened.
const sampleItems = [];
const apiBase = (window.FINDIT_API_URL || "").replace(/\/$/, "");

let items = sampleItems.slice();
let selectedFilter = "All";
let isAdmin = false;

// Presentation-only browser password. It is deliberately public.
const DEMO_ADMIN_PASSWORD = "findit123";
let adminToken = "";
let editingId = null;

const form = document.getElementById("report-form");
const itemsContainer = document.getElementById("items");
const search = document.getElementById("search");
const message = document.getElementById("message");
const adminLoginButton = document.getElementById("admin-login-button");
const adminModal = document.getElementById("admin-modal");
const adminForm = document.getElementById("admin-form");
const adminPassword = document.getElementById("admin-password");
const adminMessage = document.getElementById("admin-message");
const editModal = document.getElementById("edit-modal");
const editForm = document.getElementById("edit-form");
const editMessage = document.getElementById("edit-message");
const inspectorToggle = document.getElementById("inspector-toggle");
const inspectorPanel = document.getElementById("inspector-panel");
const inspectorPdf = document.getElementById("inspector-pdf");
const inspectorPdfEmpty = document.getElementById("inspector-pdf-empty");
const inspectorPdfLink = document.getElementById("inspector-open-pdf");
let inspectorOpen = false;
let inspectorBusy = false;
let inspectorDocument = null;
let inspectorVersion = null;
let inspectorPdfUrl = null;

// The status file is a local, read-only view of UiPath-reported milestones.
// No stage is inferred from a timer, a sent email, or the existence of a PDF.
const workflowStageNames = ["email", "download", "ocr", "listing"];
let lastWorkflowRun = null;
const workflowPanel = document.getElementById("workflow-panel");
let workflowHideTimer = null;

function updateWorkflowVisibility(data, updated) {
    if (workflowHideTimer !== null) {
        clearTimeout(workflowHideTimer);
        workflowHideTimer = null;
    }
    if (!data.completed.includes("email") || data.state === "waiting") {
        workflowPanel.hidden = true;
        return;
    }
    if (data.state === "complete") {
        const remaining = Number.isFinite(updated) ? updated + 5000 - Date.now() : 0;
        workflowPanel.hidden = remaining <= 0;
        if (remaining > 0) {
            workflowHideTimer = setTimeout(() => {
                workflowPanel.hidden = true;
                workflowHideTimer = null;
            }, remaining);
        }
        return;
    }
    workflowPanel.hidden = false;
}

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
    updateWorkflowVisibility(data, updated);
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
    if (item.extractionMethod === "AI") addField("Extraction", item.extractionModel ? "Groq · " + item.extractionModel : "AI");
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

    if (isAdmin && item.sourceId) {
        const action = document.createElement("div");
        action.className = "admin-action";
        const editButton = document.createElement("button");
        editButton.type = "button";
        editButton.className = "button";
        editButton.textContent = "Edit";
        editButton.addEventListener("click", () => openEdit(item));
        const deleteButton = document.createElement("button");
        deleteButton.type = "button";
        deleteButton.className = "delete-button";
        deleteButton.textContent = "Delete";
        deleteButton.addEventListener("click", async () => {
            if (!window.confirm("Delete " + item.name + " from FindIt?")) return;
            try {
                await adminRequest("/delete", { sourceId: item.sourceId });
                await refreshImports();
            } catch (error) {
                window.alert(error.message);
            }
        });
        action.append(editButton, deleteButton);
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

// Admin-created manual reports are saved to the same shared database.
form.addEventListener("submit", async function (event) {
    event.preventDefault();
    if (!isAdmin) {
        message.textContent = "Please sign in as an admin to submit a report.";
        openAdminModal();
        return;
    }
    const newItem = {
        type: document.getElementById("report-type").value,
        name: document.getElementById("name").value.trim(),
        category: document.getElementById("category").value,
        location: document.getElementById("location").value.trim(),
        date: document.getElementById("date").value,
        description: document.getElementById("description").value.trim()
    };
    try {
        await adminRequest("/create", newItem);
        form.reset();
        message.textContent = "Report saved successfully.";
        message.style.color = "#17734e";
        await refreshImports();
    } catch (error) {
        message.textContent = error.message;
        message.style.color = "#b73535";
    }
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

// Refresh records from the shared database.
async function refreshImports() {
    try {
        const response = await fetch(apiBase + "/api/listings", { cache: "no-store" });
        if (!response.ok) throw new Error("Reports unavailable");
        const data = await response.json();
        if (!Array.isArray(data)) throw new Error("Invalid reports");
        items = data;
        showItems();
        document.getElementById("import-status").textContent = items.length + " report(s) loaded.";
    } catch (error) {
        document.getElementById("import-status").textContent = "Unable to refresh reports. Please try again.";
    }
}
showItems();
refreshImports();

function openAdminModal() {
    adminMessage.textContent = "";
    adminPassword.value = "";
    adminModal.hidden = false;
    adminPassword.focus();
}
function closeAdminModal() {
    adminModal.hidden = true;
    adminPassword.value = "";
}
function clearAdmin() {
    isAdmin = false;
    adminToken = "";
    adminLoginButton.textContent = "Admin Login";
    closeEdit();
    closeInspector();
    inspectorToggle.hidden = true;
    showItems();
}
// The prompt is handled entirely in the browser. Obtain a server session only
// when an actual database change needs to be saved.
async function getAdminToken() {
    if (adminToken) return adminToken;
    const response = await fetch(apiBase + "/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: DEMO_ADMIN_PASSWORD }),
        cache: "no-store"
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Unable to connect to the database");
    if (!isAdmin) throw new Error("Admin login required");
    adminToken = result.token;
    return adminToken;
}
async function adminRequest(path, data) {
    if (!isAdmin) throw new Error("Admin login required");
    const send = token => fetch(apiBase + "/api/admin" + path, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": "Bearer " + token },
        body: JSON.stringify(data),
        cache: "no-store"
    });
    try {
        let response = await send(await getAdminToken());
        if (response.status === 401) {
            adminToken = "";
            response = await send(await getAdminToken());
        }
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Admin request failed");
        return result;
    } catch (error) {
        if (error instanceof TypeError) throw new Error("Can't reach the database. Try again when connected.");
        throw error;
    }
}
adminLoginButton.addEventListener("click", function () {
    if (!isAdmin) return openAdminModal();
    const token = adminToken;
    clearAdmin();
    if (token) {
        fetch(apiBase + "/api/admin/logout", {
            method: "POST",
            headers: { "Content-Type": "application/json", "Authorization": "Bearer " + token },
            body: "{}"
        }).catch(() => {});
    }
});
document.getElementById("cancel-admin").addEventListener("click", closeAdminModal);
document.getElementById("modal-backdrop").addEventListener("click", closeAdminModal);
adminForm.addEventListener("submit", function (event) {
    event.preventDefault();
    if (adminPassword.value !== DEMO_ADMIN_PASSWORD) {
        adminMessage.textContent = "Incorrect password";
        adminMessage.style.color = "#b73535";
        return;
    }
    isAdmin = true;
    adminToken = "";
    adminLoginButton.textContent = "Logout Admin";
    inspectorToggle.hidden = false;
    closeAdminModal();
    showItems();
});

function openEdit(item) {
    editingId = item.sourceId;
    document.getElementById("edit-name").value = item.name || "";
    document.getElementById("edit-type").value = item.type;
    document.getElementById("edit-category").value = item.category;
    document.getElementById("edit-location").value = item.location || "";
    document.getElementById("edit-date").value = item.date || "";
    document.getElementById("edit-description").value = item.description || "";
    editMessage.textContent = "";
    editModal.hidden = false;
    document.getElementById("edit-name").focus();
}
function closeEdit() {
    editingId = null;
    editModal.hidden = true;
}
document.getElementById("cancel-edit").addEventListener("click", closeEdit);
document.getElementById("edit-backdrop").addEventListener("click", closeEdit);
editForm.addEventListener("submit", async function (event) {
    event.preventDefault();
    if (!editingId) return;
    const button = editForm.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
        await adminRequest("/update", {
            sourceId: editingId,
            name: document.getElementById("edit-name").value,
            type: document.getElementById("edit-type").value,
            category: document.getElementById("edit-category").value,
            location: document.getElementById("edit-location").value,
            date: document.getElementById("edit-date").value,
            description: document.getElementById("edit-description").value
        });
        closeEdit();
        await refreshImports();
    } catch (error) {
        editMessage.textContent = error.message;
    } finally {
        button.disabled = false;
    }
});


// A presentation viewer for actual workflow artifacts. Only the latest notice is retained.
function resetInspectorPdf() {
    if (inspectorPdfUrl) URL.revokeObjectURL(inspectorPdfUrl);
    inspectorPdfUrl = null;
    inspectorPdf.removeAttribute("src");
    inspectorPdfLink.removeAttribute("href");
    inspectorPdf.hidden = true;
    inspectorPdfLink.hidden = true;
    inspectorPdfEmpty.hidden = false;
}
function closeInspector() {
    inspectorOpen = false;
    inspectorPanel.hidden = true;
    inspectorDocument = null;
    inspectorVersion = null;
    resetInspectorPdf();
}
inspectorToggle.addEventListener("click", function () {
    if (!isAdmin) return;
    inspectorOpen = true;
    inspectorPanel.hidden = false;
    inspectorPanel.scrollIntoView({ behavior: "smooth", block: "start" });
    refreshInspector();
});
document.getElementById("inspector-close").addEventListener("click", closeInspector);
async function inspectorFetch(path) {
    const send = token => fetch(apiBase + "/api/admin/inspector" + path, {
        headers: { Authorization: "Bearer " + token }, cache: "no-store"
    });
    let response = await send(await getAdminToken());
    if (response.status === 401) {
        adminToken = "";
        response = await send(await getAdminToken());
    }
    if (!response.ok) throw new Error("Inspector unavailable");
    return response;
}
function formatMillis(ms) {
    if (!Number.isFinite(ms)) return "";
    return (ms / 1000).toFixed(1) + " s";
}
function renderHighlightedOcr(text, items) {
    const viewer = document.getElementById("inspector-ocr");
    viewer.replaceChildren();
    if (!text) {
        viewer.textContent = "Waiting for OCR…";
        return;
    }
    const terms = [...new Set(items.flatMap(item => [item.name, item.location]).filter(value => typeof value === "string" && value.length > 3))].sort((a, b) => b.length - a.length);
    if (!terms.length) {
        viewer.textContent = text;
        return;
    }
    const escape = term => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Only exact, case-insensitive matches in the original OCR text are highlighted.
    const matcher = new RegExp(terms.map(escape).join("|"), "gi");
    let cursor = 0;
    for (const match of text.matchAll(matcher)) {
        viewer.append(document.createTextNode(text.slice(cursor, match.index)));
        const mark = document.createElement("mark");
        mark.textContent = match[0];
        viewer.appendChild(mark);
        cursor = match.index + match[0].length;
    }
    viewer.append(document.createTextNode(text.slice(cursor)));
}
function renderInspectorItems(items) {
    const container = document.getElementById("inspector-items");
    container.replaceChildren();
    if (!items.length) {
        const placeholder = document.createElement("p");
        placeholder.className = "inspector-placeholder";
        placeholder.textContent = "Structured results will appear after classification.";
        container.appendChild(placeholder);
        return;
    }
    items.forEach(item => {
        const card = document.createElement("article");
        card.className = "inspector-item";
        const title = document.createElement("h4");
        title.textContent = item.name || "Item";
        const badge = document.createElement("span");
        badge.className = "badge " + (item.type === "Lost" ? "Lost" : "Found");
        badge.textContent = item.type || "";
        const fields = document.createElement("dl");
        fields.className = "inspector-fields";
        for (const [label, value] of [
            ["Category", item.category], ["Location", item.location],
            [item.dateBasis || "Date", item.date || item.noticeDate],
            ["Description", item.description]
        ]) {
            const row = document.createElement("div");
            const dt = document.createElement("dt");
            const dd = document.createElement("dd");
            dt.textContent = label;
            dd.textContent = value || "Not specified";
            row.append(dt, dd);
            fields.appendChild(row);
        }
        card.append(title, badge, fields);
        container.appendChild(card);
    });
}
async function renderInspector(data) {
    const phase = document.getElementById("inspector-phase");
    if (!data.active) {
        inspectorDocument = null;
        inspectorVersion = null;
        resetInspectorPdf();
        inspectorPdfEmpty.textContent = "The downloaded document will appear here.";
        document.getElementById("inspector-source").textContent = "Waiting for a new PDF notice.";
        phase.textContent = "Waiting";
        phase.dataset.state = "waiting";
        document.getElementById("inspector-ocr-time").textContent = "";
        document.getElementById("inspector-model").textContent = "";
        document.getElementById("inspector-extract-time").textContent = "";
        renderHighlightedOcr("", []);
        renderInspectorItems([]);
        document.getElementById("inspector-message").textContent = "Live data from the UiPath workflow.";
        return;
    }
    const changed = inspectorDocument !== data.documentId;
    if (changed) {
        resetInspectorPdf();
        inspectorDocument = data.documentId;
    }
    if (changed || inspectorVersion !== data.updatedAt) {
        inspectorVersion = data.updatedAt;
        document.getElementById("inspector-source").textContent = data.sourceFile;
        phase.textContent = { downloaded: "OCR running", ocr: "Extracting and classifying", complete: "Complete" }[data.phase] || "Processing";
        phase.dataset.state = data.phase === "complete" ? "complete" : "running";
        document.getElementById("inspector-ocr-time").textContent = formatMillis(data.ocrMs);
        const extractionModel = data.method === "AI" && data.model ? "Groq · " + data.model : data.method === "Rules" ? "UiPath rules" : data.method === "Mixed" ? "AI + UiPath rules" : "";
        document.getElementById("inspector-model").textContent = extractionModel;
        document.getElementById("inspector-extract-time").textContent = data.providerMs != null ?
            "AI response: " + formatMillis(data.providerMs) : data.extractionMs != null ? "Extraction and publishing: " + formatMillis(data.extractionMs) : "";
        renderHighlightedOcr(data.ocrText || "", data.items || []);
        renderInspectorItems(data.items || []);
        document.getElementById("inspector-message").textContent = data.resultMessage ||
            (data.textTruncated ? "OCR text truncated at the preview limit." : data.phase === "downloaded" ? "UiPath has downloaded the PDF." : "UiPath OCR completed; extracting item fields.");
    }
    if (!data.pdfAvailable) {
        inspectorPdfEmpty.textContent = "PDF exceeds the preview limit or is unavailable.";
    } else if (!inspectorPdfUrl) {
        inspectorPdfEmpty.textContent = "Loading original PDF…";
        try {
            const response = await inspectorFetch("/pdf?documentId=" + encodeURIComponent(data.documentId));
            const blob = await response.blob();
            if (!inspectorOpen || inspectorDocument !== data.documentId) return;
            inspectorPdfUrl = URL.createObjectURL(blob);
            inspectorPdf.src = inspectorPdfUrl;
            inspectorPdfLink.href = inspectorPdfUrl;
            inspectorPdf.hidden = false;
            inspectorPdfLink.hidden = false;
            inspectorPdfEmpty.hidden = true;
        } catch (error) {
            inspectorPdfEmpty.textContent = "PDF preview unavailable. Retrying…";
        }
    }
}
async function refreshInspector() {
    if (!inspectorOpen || !isAdmin || inspectorBusy) return;
    inspectorBusy = true;
    try {
        const response = await inspectorFetch("");
        const data = await response.json();
        if (inspectorOpen && isAdmin) await renderInspector(data);
    } catch (error) {
        document.getElementById("inspector-message").textContent = "Unable to reach the inspector. Retrying…";
    } finally {
        inspectorBusy = false;
    }
}
setInterval(refreshInspector, 1500);
