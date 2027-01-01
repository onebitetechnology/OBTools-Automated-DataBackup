"use strict";

function createRecoveryView({document, desktop, getHelp}) {
  const dates = typeof module === "object" ? require("./backup-view") : window.DataSafeBackupView;
  const dialog = document.getElementById("recovery-dialog");
  const routes = {
    latest: "Restore files or folders",
    history: "Recover an earlier version",
    newPC: "Recover onto a new computer"
  };
  const messages = {
    invalid: "This selection is no longer valid. Refresh the drive and select the files again.",
    expired: "Your review or connection expired. Review again or refresh the drive.",
    busy: "Another backup or restore is running. Wait for it to finish and try again.",
    drive: "Choose the drive itself, such as E:\\, not a folder inside it.",
    destination: "Choose a writable local folder on a different drive (NTFS, exFAT or FAT32).",
    sync: "Choose a local folder outside OneDrive or other synced folders, such as C:\\Recovery.",
    changed: "The drive or backup changed. Reconnect the drive and refresh.",
    empty: "No files found. Check the backup drive or try another selection.",
    conflict: "Choose just one version of each file.",
    unavailable: "Check the drive connection and your permission to read the backup. If it is damaged, try another copy or browse in Explorer."
  };
  const historyNote = "Partial history: saved contents only, not a complete folder or PC at that date. Dates show when files were backed up, not edited.";
  const destinationNote = "Choose a local folder on another drive, outside OneDrive and other synced folders. Other sync or backup apps may copy recovered files.";
  let revision = 0, running = false, back, opener;
  let body, actions, sessionId, pcs, mode, pc, folder, query, allLatest;
  const selected = new Map();

  function add(parent, tag, text, className = "") {
    const node = document.createElement(tag);
    node.className = className;
    if (text) node.textContent = text;
    parent.appendChild(node);
    return node;
  }

  function button(parent, label, action, className) {
    const stamp = revision;
    const node = add(parent, "button", label, className);
    node.type = "button";
    node.addEventListener("click", () => {
      if (stamp === revision && !node.disabled) action();
    });
    return node;
  }

  function checkbox(parent, text, checked, change) {
    const label = add(parent, "label", "", "recover-check");
    const input = add(label, "input");
    input.type = "checkbox";
    input.checked = checked;
    add(label, "span", text);
    const stamp = revision;
    input.addEventListener("change", () => {
      if (stamp === revision) change(input.checked);
    });
    return input;
  }

  function release() {
    if (sessionId) desktop.cancelRecovery({sessionId}).catch(() => {});
    sessionId = null;
  }

  function close() {
    if (running || !dialog.open) return;
    revision++;
    release();
    selected.clear();
    dialog.close();
    dialog.replaceChildren();
    opener?.focus();
  }

  dialog.addEventListener("cancel", event => {
    event.preventDefault();
    if (!running) (back || close)();
  });

  function screen(title, previous, done = false) {
    revision++;
    back = previous;
    dialog.replaceChildren();
    const head = add(dialog, "header");
    add(head, "span", "Restore Centre", "recover-kicker");
    const heading = add(head, "h2", title);
    heading.id = "recovery-heading";
    heading.tabIndex = -1;
    body = add(dialog, "section");
    body.tabIndex = 0;
    actions = add(dialog, "footer");
    if (!running) {
      if (previous) button(actions, "Back", previous);
      button(actions, done ? "Done" : "Cancel", close, "quiet");
      button(actions, "Get help", getHelp, "quiet");
    }
    if (!dialog.open) dialog.showModal();
    heading.focus();
    return revision;
  }

  function warn(message) {
    add(body, "p", message, "recover-warning").setAttribute("role","alert");
  }

  function issues(list, parent = body) {
    if (!list?.length) return;
    const items = add(parent, "ul", "", "recover-warning");
    for (const issue of list) add(items, "li", issue);
  }

  async function request(call) {
    const stamp = revision;
    const isCurrent = () => stamp === revision;
    try {
      const reply = await call();
      const items = reply?.pcs || reply?.rows || reply?.destinations;
      if (isCurrent() && reply?.ok && Array.isArray(items)) {
        const missing = items.filter(item => !dates.validOffset(labelOffset(item)));
        const offsets = await dates.requestDisplayOffsets(desktop, missing.map(item => dates.displayEpoch(item.createdUtc)), isCurrent);
        if (!isCurrent()) return reply;
        for (const item of missing) displayTimes.set(item, offsets);
      }
      return reply;
    }
    catch { return {ok:false, code:"unavailable"}; }
  }

  function problem(reply, previous) {
    if (reply.canceled) return previous();
    screen("Restore needs attention", previous);
    warn(messages[reply.code] || messages.unavailable);
    button(body, "Refresh or change drive", choose);
  }

  function start() {
    release();
    screen("What would you like to recover?");
    add(body, "p", "Connect your incremental backup drive. Select the drive itself (for example E:\\) in the next window. No backup setup is needed.");
    for (const [key, title] of Object.entries(routes)) {
      button(body, title, () => { mode = key; choose(); }, "recover-route");
    }
    add(body, "p", "Personal files only. DataSafe makes new copies without replacing files or installing Windows or programs. Browser and email files may still need setup and sign-in.");
    add(body, "p", "For legacy snapshots or Explorer browsing, go to Settings → Restore.");
  }

  async function choose() {
    release();
    const stamp = screen("Checking the backup drive…", start);
    add(body, "p", "Choose the drive itself, not a folder inside it.");
    const reply = await request(() => desktop.chooseRecoveryDrive());
    if (stamp !== revision) {
      if (reply.ok) desktop.cancelRecovery({sessionId:reply.sessionId}).catch(() => {});
      return;
    }
    if (!reply.ok) return problem(reply, start);
    sessionId = reply.sessionId;
    pcs = reply.pcs;
    computers();
  }

  function computers() {
    screen(mode === "newPC" ? "Choose your old PC" : "Choose a computer", start);
    if (!pcs.length) warn("No incremental backups found. Check that you chose the right drive. For legacy backups use Settings → Restore.");
    pcs.forEach((item, index) => {
      const same = pcs.some(other => other !== item && other.name === item.name);
      const label = [item.name, same && "PC " + (index + 1), savedDate(item)].filter(Boolean).join(" · ");
      const pick = button(body, label, () => {
        pc = {...item, label};
        resetSelection();
        list();
      }, "recover-route");
      pick.disabled = item.state !== "ready";
      if (item.state === "capacity") {
        warn("This backup is too large for guided restore in this beta. In File Explorer, open DataSafe Backups on the backup drive, then the computer folder. Copy files from Latest Backup or individual older copies from Earlier Versions to a new local folder. Explorer cannot reconstruct former names or locations of moved files. Manual copies are not verified by DataSafe.");
      } else if (pick.disabled) warn("This backup is incomplete or unreadable. Reconnect the drive or choose another backup.");
      issues(item.issues);
    });
    button(actions, "Refresh or change drive", choose);
  }

  function resetSelection() {
    selected.clear();
    folder = null;
    query = "";
    allLatest = false;
  }

  function scope() { return {sessionId, pcId:pc.pcId, mode}; }
  function reload() { return list(); }
  function up() {
    if (query) query = "";
    else if (folder) folder = folder.parent;
    else return computers();
    list();
  }

  function size(bytes) {
    const exact = bytes.toLocaleString() + " bytes";
    if (bytes < 1024) return exact;
    const unit = Math.min(4, Math.floor(Math.log2(bytes) / 10));
    const readable = (bytes / 1024 ** unit).toLocaleString(undefined, {maximumFractionDigits:2});
    return readable + " " + ["bytes","KB","MB","GB","TB"][unit] + " (" + exact + ")";
  }

  const displayTimes = new WeakMap();
  function labelOffset(item) {
    // Windows supplies the offset at this backup instant, which can differ from Electron's.
    const match = /^\d{4}-\d{2}-\d{2} \d{2}-\d{2}-\d{2} UTC([+-])(\d{2})([0-5]\d)$/.exec(item.localLabel);
    if (match) {
      const minutes = Number(match[2]) * 60 + Number(match[3]);
      if (minutes <= 840) return match[1] === "-" ? -minutes : minutes;
    }
  }

  function savedDate(item) {
    return dates.formatDisplayTime(item.createdUtc, labelOffset(item), displayTimes.get(item), dates.recoveryDate) || item.localLabel;
  }

  function describe(row) {
    const version = {deleted:"Deleted", replaced:"Replaced", moved:"Moved or renamed", history:"Saved contents only"}[row.version];
    return [row.source, row.relativePath, row.kind === "directory" ? "Folder" : size(row.size),
      savedDate(row), version, !row.available && "Unavailable — check drive access or try another copy"].filter(Boolean).join(" · ");
  }

  async function list(cursor = null) {
    const stamp = screen("Reading the backup…", computers);
    const reply = await request(() => desktop.listRecovery({...scope(), parentId:folder?.id || null, query, cursor}));
    if (stamp !== revision) return;
    if (!reply.ok) return problem(reply, computers);
    screen(routes[mode], up);
    add(body, "strong", pc.label + " / " + (folder?.label || "Source folders"));
    if (mode === "history") add(body, "p", historyNote, "recover-warning");
    if (mode === "newPC") {
      add(body, "p", "All latest files excludes deleted and replaced copies. You can also choose individual folders below.");
      button(body, "All latest files", () => {
        allLatest = true;
        showAll();
      });
      button(body, routes.history, () => { mode = "history"; resetSelection(); list(); }, "quiet");
    }
    const search = add(body, "div", "", "recover-row");
    const input = add(search, "input");
    input.type = "search";
    input.maxLength = 256;
    input.placeholder = "Search files and folders";
    input.setAttribute("aria-label", input.placeholder);
    input.value = query;
    const submit = button(search, "Search", () => { query = input.value; list(); });
    input.addEventListener("keydown", e => { if (e.key === "Enter") submit.click(); });
    if (query || cursor) button(search, "Show first page", () => { query = ""; list(); });
    if (mode === "newPC") add(body, "p", "On a new computer, files go into a separate folder. " + destinationNote);
    const clear = button(body, "Clear selection", () => { selected.clear(); list(); }, "quiet");
    const count = add(actions, "span");
    count.setAttribute("role","status");
    const next = button(actions, "Choose destination", chooseDestination, "primary");
    function update() {
      clear.disabled = !selected.size;
      count.textContent = selected.size + " selected";
      next.disabled = !selected.size || selected.size > 1000;
      if (selected.size > 1000) count.textContent = "Select at most 1,000 items";
    }
    update();
    if (!reply.rows.length) add(body, "p", "No matching items. Try another search or folder.");
    for (const row of reply.rows) {
      const line = add(body, "div", "", "recover-row");
      const text = describe(row);
      if (row.selectable) {
        checkbox(line, text, selected.has(row.entryId), checked => {
          if (checked) selected.set(row.entryId, text);
          else selected.delete(row.entryId);
          update();
        });
      } else add(line, "span", text);
      if (row.navigable) {
        const label = [row.source,row.relativePath].filter(Boolean).join(" / ");
        const open = button(line, "Browse", () => {
          folder = {id:row.entryId, label, parent:folder};
          query = "";
          list();
        });
        open.setAttribute("aria-label", "Browse " + label);
      }
    }
    if (reply.cursor) button(body, "Next page", () => list(reply.cursor));
  }

  function showAll() {
    screen("All latest files", () => { allLatest = false; list(); });
    add(body, "strong", pc.label);
    add(body, "p", "Recover every source folder in the latest backup. Deleted and replaced versions are excluded.");
    add(body, "p", destinationNote);
    button(actions, "Choose destination", review, "primary");
  }

  function chooseDestination() {
    if (mode === "newPC") return review();
    screen("Where should we restore your files?", reload);
    button(body, "Original location", () => review("original"), "recover-route");
    add(body, "p", "Keep both: existing files stay untouched. Recovered copies get new names if needed. Requires one protected source on the original computer and drive.");
    button(body, "Another location", review, "recover-route");
    add(body, "p", "Save copies in a new Recovered files folder. " + destinationNote);
  }

  function showNames(plan) {
    const names = add(body, "ul");
    for (const destination of plan.destinations) {
      const {requested,actual} = destination;
      const name = requested === actual ? actual : requested + " → " + actual;
      add(names, "li", [savedDate(destination),name].filter(Boolean).join(" · "));
    }
  }

  async function review(destinationMode = "separate") {
    const original = destinationMode === "original";
    const previous = allLatest ? () => { allLatest = false; list(); } : reload;
    const stamp = screen("Checking your selection…", previous);
    add(body, "p", "Nothing will be copied until you confirm.");
    const entryIds = allLatest ? [] : [...selected.keys()];
    const selection = {...scope(), entryIds, allLatest};
    if (original) selection.destinationMode = destinationMode;
    const reply = await request(() => desktop.reviewRecovery(selection));
    if (stamp !== revision) return;
    if (original && (!reply.ok || reply.destinationMode !== "original" || !reply.canRun)) {
      screen("Original location unavailable", previous);
      if (reply.code === "preview") warn("We cannot show every destination safely. Select fewer files or choose another location.");
      else if (reply.ok) {
        issues(reply.issues);
        warn("Check free space and permissions or choose another location.");
      } else {
        warn("We couldn't verify a safe original location. Select files from one protected source on the original computer and drive, or choose another location.");
        if (messages[reply.code] && reply.code !== "unavailable") warn(messages[reply.code]);
      }
      add(body, "p", destinationNote);
      button(body, "Another location", review, "primary");
      button(body, "Refresh or change drive", choose);
      return;
    }
    if (!reply.ok) return problem(reply, previous);
    screen("Review before restoring", previous);
    add(body, "strong", pc.label);
    if (original) {
      add(body, "p", "Keep both: no existing files will be replaced. Original location: " + reply.outputFolder);
      showNames(reply);
    } else add(body, "p", "New folder: " + reply.outputFolder);
    add(body, "p", `Files: ${reply.fileCount} · ${size(reply.bytes)} · ${size(reply.freeBytes)} free · Skipped: ${reply.skipped}`);
    if (reply.partialHistory || mode === "history") add(body, "p", historyNote, "recover-warning");
    if (allLatest) add(body, "p", "All latest files (no deleted or replaced versions)");
    else {
      const details = add(body, "details");
      add(details, "summary", `Selected files and folders (${selected.size})`);
      for (const item of selected.values()) add(details, "p", item);
    }
    if (reply.skipped && reply.canRun && (!reply.partial || reply.issues?.length !== reply.skipped)) {
      warn("Cannot show every skipped item. Go back and choose a smaller selection.");
      return;
    }
    if (!reply.canRun || !reply.reviewId) {
      issues(reply.issues);
      warn("Cannot restore this selection here. Check free space and permissions or choose another folder.");
      button(actions, "Review again", review);
      return;
    }
    const restore = button(actions, "Restore", () => run(reply), "primary");
    if (reply.partial) {
      restore.disabled = true;
      const page = add(body, "div");
      function showSkipped(offset) {
        page.replaceChildren();
        const end = Math.min(offset + 100, reply.issues.length);
        const title = add(page, "strong", `Skipped items ${offset+1}–${end} of ${reply.skipped}`);
        title.tabIndex = -1;
        restore.disabled = true;
        issues(reply.issues.slice(offset,end), page);
        if (offset) button(page, "Previous skipped items", () => showSkipped(offset-100));
        if (end < reply.skipped) button(page, "Next skipped items", () => showSkipped(end));
        else checkbox(page, "Restore available files only", false, checked => { restore.disabled = !checked; });
        if (reply.skipped > 100) title.focus();
      }
      showSkipped(0);
    }
  }

  async function run(plan) {
    running = true;
    const stamp = screen("Restoring files…");
    add(body, "p", "Keep both drives connected. Saving to " + plan.outputFolder);
    const status = add(body, "p", "Checking the backup before copying…");
    status.setAttribute("role", "status");
    const unsubscribe = desktop.onRecoveryProgress(p => {
      if (stamp !== revision || p.reviewId !== plan.reviewId) return;
      status.textContent = `${p.processed} of ${p.total} · Verified: ${p.verified} · Failed: ${p.failed}`;
    });
    const result = await request(() => desktop.runRecovery({reviewId:plan.reviewId,allowPartial:plan.partial}));
    unsubscribe();
    running = false;
    const complete = result.ok && result.status === "complete" && !plan.partial &&
      !result.failed && !result.skipped && result.verified === plan.fileCount;
    screen(complete ? "Restore complete" : "Restore incomplete", null, true);
    if (result.ok) {
      add(body, "strong", `Verified: ${result.verified} · Skipped: ${result.skipped} · Failed: ${result.failed}`);
      issues(result.issues);
    } else warn(messages[result.code] || "The restore was interrupted. We couldn't confirm how many files were copied.");
    add(body, "p", "Destination: " + (result.outputFolder || plan.outputFolder));
    if (plan.destinationMode === "original") {
      add(body, "strong", complete ? "Recovered files and folders" : "Planned names (some copies may be missing)");
      showNames(plan);
      if (!complete) button(body, "Another location", review);
    }
    if (!complete) warn("Keep verified files. Ignore Incomplete-*.partial files. Check both drives, free space and permissions, and close any apps locking files before trying again.");
    if (result.resultId) {
      const current = revision;
      const open = button(actions, "Open recovered folder", async () => {
        open.disabled = true;
        const reply = await request(() => desktop.openRecoveredFolder({resultId:result.resultId}));
        if (revision !== current) return;
        if (!reply.ok) warn("Could not safely open the folder. Check the drive and folder location.");
        open.disabled = false;
      }, "primary");
    }
    if (!complete) {
      button(actions, "Review again", () => review(plan.destinationMode));
      button(body, "Refresh or change drive", choose);
    }
  }

  return {
    open() {
      if (dialog.open) return;
      opener = document.activeElement;
      start();
    },
    close
  };
}

if (typeof module !== "undefined") module.exports = {createRecoveryView};
else window.createRecoveryView = createRecoveryView;
