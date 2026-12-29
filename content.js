(() => {
  const api = typeof browser !== "undefined" && browser.runtime ? browser : chrome;
  const ISSUE_PATH = /^\/([^/]+)\/([^/]+)\/issues\/(\d+)\/?$/;
  const PULL_PATH = /^\/([^/]+)\/([^/]+)\/pull\/(\d+)\/?$/;
  const PROJECT_PATH = /^\/(?:orgs|users)\/[^/]+\/projects\/\d+(?:\/|$)|^\/[^/]+\/[^/]+\/projects\/\d+(?:\/|$)/;
  const CACHE_TTL_MS = 5 * 60 * 1000;
  const DAY_MS = 24 * 60 * 60 * 1000;
  const FETCH_CHUNK = 60;
  const cache = new Map(); // "owner/repo#n" -> { at, values, createdAt }
  const pending = new Set();
  let scheduled = null;
  let noticeShown = false;
  let settings = { ageEnabled: false, ageUnit: "months", ageWarnDays: 90, pinsEnabled: true, skipShownFields: true, prAssociation: true, prFork: false, prSize: false, prMergeState: false, kanbanEnabled: true, kanbanDrag: true, sidebarToggle: true, hideProjectsSection: false, loadEnabled: false, loadAuto: false, loadNew: true, loadMembers: true, loadSkipMembers: false, profileEnabled: false, profileOrgs: "", profileFolded: true, assignEnabled: false, assignFolded: true, assignPrivate: false, relatedEnabled: true, relatedFolded: true, assignWords: "", loadLimit: 1, loadRegular: 5, progressEnabled: false, progressScopeField: "", progressDoneField: "", progressDoneValue: "" };
  const prCache = new Map(); // "owner/repo!n" -> { at, info }
  const prPending = new Set();
  let pins = [];
  let pinsCollapsed = true;

  // A read that failed is not asked again at once. Every change on the page runs a scan, so a rejected token or
  // a rate limit would otherwise send the same request again with each one.
  const FAIL_TTL_MS = 60 * 1000;
  const failures = new Map(); // "kind|key" -> when it may be asked again

  function failedRecently(kind, key) {
    const until = failures.get(`${kind}|${key}`);
    if (until === undefined) return false;
    if (Date.now() < until) return true;
    failures.delete(`${kind}|${key}`);
    return false;
  }

  function noteFailure(kind, keys) {
    const until = Date.now() + FAIL_TTL_MS;
    for (const key of keys) failures.set(`${kind}|${key}`, until);
  }

  // Sends the items to the worker in chunks, all at once (the worker lets only a few through together), and
  // answers one result per chunk: the keys it covered with `part`, or with `error`. A chunk that failed does not
  // take the others with it. `entries` is a list of [key, { owner, repo, number }].
  function sendChunks(type, field, entries, size, extra) {
    const chunks = [];
    for (let i = 0; i < entries.length; i += size) chunks.push(entries.slice(i, i + size));
    return Promise.all(chunks.map(async (chunk) => {
      const keys = chunk.map(([key]) => key);
      const items = chunk.map(([, ref]) => ({ owner: ref.owner, repo: ref.repo, number: ref.number }));
      try {
        const part = await api.runtime.sendMessage({ type, [field]: items, ...extra });
        if (part && !part.error) return { keys, part };
        return { keys, error: part && part.error ? part.error : "unknown error" };
      } catch (err) {
        return { keys, error: err && err.message ? err.message : String(err) };
      }
    }));
  }

  // ---------------------------------------------------------------------------
  // Issue references
  // ---------------------------------------------------------------------------

  function refFromPath(path) {
    const m = ISSUE_PATH.exec(path);
    if (!m) return null;
    return { owner: m[1], repo: m[2], number: Number(m[3]), key: `${m[1]}/${m[2]}#${m[3]}` };
  }

  function issueRef(anchor) {
    try {
      return refFromPath(new URL(anchor.href, location.origin).pathname);
    } catch {
      return null;
    }
  }

  // Accepts a URL, "owner/repo#123", or "#123" / "123" when a repository can be inferred from the page.
  function parseIssueInput(text, fallbackRepo) {
    const s = String(text || "").trim();
    if (!s) return null;
    let m = /^([^/\s]+)\/([^#\s]+)#(\d+)$/.exec(s);
    if (m) return { owner: m[1], repo: m[2], number: Number(m[3]), key: `${m[1]}/${m[2]}#${m[3]}` };
    m = /^#?(\d+)$/.exec(s);
    if (m) {
      if (!fallbackRepo) return null;
      return { owner: fallbackRepo.owner, repo: fallbackRepo.repo, number: Number(m[1]), key: `${fallbackRepo.owner}/${fallbackRepo.repo}#${m[1]}` };
    }
    // Only absolute URLs: a relative value would resolve against the current page and pick up its issue number.
    if (/^https?:\/\//i.test(s)) {
      try {
        const url = new URL(s);
        if (/(^|\.)github\.com$/.test(url.hostname)) return refFromPath(url.pathname);
      } catch { /* not a url */ }
    }
    return null;
  }

  // The issue the user is currently looking at: an issue page, or the item opened in a project side panel.
  function currentIssue() {
    const fromPath = refFromPath(location.pathname);
    if (fromPath) return fromPath;
    const param = new URLSearchParams(location.search).get("issue");
    if (param) {
      const parts = param.split("|");
      if (parts.length === 3 && /^\d+$/.test(parts[2])) {
        return { owner: parts[0], repo: parts[1], number: Number(parts[2]), key: `${parts[0]}/${parts[1]}#${parts[2]}` };
      }
    }
    const dialog = document.querySelector('[role="dialog"][class*="SidePanel"], [role="dialog"] [class*="SidePanel"]');
    if (dialog) {
      for (const a of dialog.querySelectorAll("a[href]")) {
        if (a.closest(".gsf-pins, .gsf-kanban")) continue;
        const ref = issueRef(a);
        if (ref) return ref;
      }
    }
    return null;
  }

  // Title of an issue as shown on the current page: issue header, side panel, project row or board card.
  function titleFromPage(ref) {
    if (refFromPath(location.pathname) && refFromPath(location.pathname).key === ref.key) {
      const h1 = document.querySelector('[data-testid="issue-title"], h1 bdi, .js-issue-title');
      if (h1 && h1.textContent.trim()) return h1.textContent.trim();
    }
    const suffix = `/${ref.owner}/${ref.repo}/issues/${ref.number}`;
    for (const a of document.querySelectorAll("a[href]")) {
      if (a.closest(".gsf-pins, .gsf-badge, .gsf-kanban")) continue;
      let path;
      try { path = new URL(a.href, location.origin).pathname.replace(/\/$/, ""); } catch { continue; }
      if (path !== suffix) continue;
      const text = a.textContent.replace(/\s+/g, " ").trim();
      if (text && !/^#?\d+$/.test(text) && !/^(?:[^/\s]+\/[^#\s]+)?#\d+$/.test(text)) return text;
    }
    return "";
  }

  function currentRepo() {
    const m = /^\/([^/]+)\/([^/]+)(?:\/|$)/.exec(location.pathname);
    if (!m || m[1] === "orgs" || m[1] === "users") return null;
    return { owner: m[1], repo: m[2] };
  }

  // ---------------------------------------------------------------------------
  // Rows: sub-issue lists, project table rows, project board cards
  // ---------------------------------------------------------------------------

  function collectRows() {
    const rows = [];
    const seen = new Set();

    const containers = document.querySelectorAll('[data-testid="sub-issues-issue-container"], [data-testid*="sub-issues"]');
    for (const container of containers) {
      // A list the kanban board has replaced is hidden: its rows are not worth a query or a badge.
      if (container.closest(".gsf-kanban-hidden")) continue;
      for (const li of container.querySelectorAll('li[role="treeitem"]')) {
        if (seen.has(li)) continue;
        seen.add(li);
        const titleLink = [...li.querySelectorAll("a[href]")].find((a) => issueRef(a) && !a.closest(".gsf-badge"));
        if (!titleLink) continue;
        const ownContent = li.querySelector(":scope > .PRIVATE_TreeView-item-container, :scope > [class*='TreeViewItemContainer']") || li;
        if (!ownContent.contains(titleLink)) continue;
        rows.push({ kind: "sub", li, titleLink, ref: issueRef(titleLink), content: ownContent });
      }
    }

    // Project table layout: the title cell of each row.
    for (const cell of document.querySelectorAll('[role="grid"] [role="rowheader"]')) {
      if (seen.has(cell)) continue;
      seen.add(cell);
      const titleLink = [...cell.querySelectorAll("a[href]")].find((a) => issueRef(a) && !a.closest(".gsf-badge"));
      if (!titleLink) continue;
      rows.push({ kind: "table", li: cell, titleLink, ref: issueRef(titleLink), content: cell });
    }

    // Project board layout: one card per item.
    for (const h3 of document.querySelectorAll('h3[id^="board-card-title-"]')) {
      const titleLink = h3.closest("a[href]");
      if (!titleLink) continue;
      const ref = issueRef(titleLink);
      if (!ref) continue;
      // The title link itself has role="button"; the card is the closest one above it.
      const card = titleLink.parentElement.closest('[role="button"]') || titleLink.parentElement;
      if (seen.has(card)) continue;
      seen.add(card);
      rows.push({ kind: "board", li: card, titleLink, ref, content: card });
    }

    return rows;
  }

  // What GitHub already displays for this row, so a badge would only repeat it:
  // board cards list their fields under a "Fields" list whose chips carry a "Field: value" tooltip,
  // table views show fields as columns, and a board grouped by a field names that field's value in the column header.
  function shownOnPage(row) {
    const fields = new Set();
    const values = new Set();
    if (row.kind === "board") {
      for (const chip of row.content.querySelectorAll('ul[aria-label="Fields"] li, [data-testid*="card-field"], [class*="cardLabel"]')) {
        const text = (chip.querySelector('[data-component="Tooltip"]') || chip).textContent.trim();
        const m = /^([^:]{1,60}):\s/.exec(text);
        if (m) fields.add(m[1].trim().toLowerCase());
      }
      const column = row.content.closest("[data-board-column]");
      if (column) values.add(String(column.getAttribute("data-board-column")).trim().toLowerCase());
    } else if (row.kind === "table") {
      const grid = row.content.closest('[role="grid"]');
      for (const th of grid ? grid.querySelectorAll('[role="columnheader"]') : []) {
        // The header holds the column name followed by a "<name> column options" menu label; take the first leaf.
        const leaf = [...th.querySelectorAll("*")].find((el) => el.children.length === 0 && el.textContent.trim());
        const text = (leaf ? leaf.textContent : th.textContent).replace(/\s*column options$/i, "").trim().toLowerCase();
        if (text) fields.add(text);
      }
    }
    return { fields, values };
  }

  function findAnchorSlot(row) {
    if (row.kind === "table") {
      return { parent: row.titleLink.parentElement, before: null };
    }
    if (row.kind === "board") {
      let wrap = row.titleLink.parentElement.querySelector(":scope > .gsf-badges");
      if (!wrap) {
        wrap = document.createElement("div");
        wrap.className = "gsf-badges";
        row.titleLink.parentElement.insertBefore(wrap, row.titleLink.nextSibling);
      }
      return { parent: wrap, before: null };
    }
    const typeIndicator = row.content.querySelector('[data-testid*="sub-issue-type-indicator"]');
    if (typeIndicator) {
      const link = typeIndicator.closest("a") || typeIndicator;
      return { parent: link.parentElement, before: link.nextSibling };
    }
    const titleContainer = row.titleLink.closest('[class*="Title-module__container"]') || row.titleLink.parentElement;
    return { parent: titleContainer, before: titleContainer.firstChild };
  }

  // ---------------------------------------------------------------------------
  // Age
  // ---------------------------------------------------------------------------

  function ageOf(createdAt) {
    const created = new Date(createdAt);
    if (Number.isNaN(created.getTime())) return null;
    const days = Math.max(0, Math.floor((Date.now() - created.getTime()) / DAY_MS));
    let text;
    if (settings.ageUnit === "days") {
      text = days === 0 ? "today" : `${days}d`;
    } else if (settings.ageUnit === "weeks") {
      const weeks = Math.floor(days / 7);
      text = weeks < 1 ? "this week" : `${weeks}w`;
    } else {
      const months = Math.floor(days / 30.4375);
      text = months < 1 ? "this month" : `${months} mo`;
    }
    const months = Math.floor(days / 30.4375);
    const warn = settings.ageWarnDays > 0 && days >= settings.ageWarnDays;
    const title = `Age: ${months} month${months === 1 ? "" : "s"} (${days} day${days === 1 ? "" : "s"}), created ${created.toISOString().slice(0, 10)}`
      + (warn ? `. Open for more than ${settings.ageWarnDays} days.` : "");
    return { text, title, days, color: warn ? "YELLOW" : "GRAY" };
  }

  // ---------------------------------------------------------------------------
  // Badges
  // ---------------------------------------------------------------------------

  function badgeTitle(v) {
    return v.kind === "label" ? `Label: ${v.value}` : `${v.field}: ${v.value}`;
  }

  function render(row, hit) {
    const shown = settings.skipShownFields ? shownOnPage(row) : { fields: new Set(), values: new Set() };
    const values = ((hit && hit.values) || []).filter((v) => !shown.fields.has(v.kind === "label" ? "labels" : String(v.field).toLowerCase()) && !shown.values.has(String(v.value).trim().toLowerCase()));
    const scope = row.content.contains(row.titleLink) ? row.content : row.titleLink.parentElement;
    scope.querySelectorAll(`.gsf-badge[data-gsf-for="${row.ref.key}"]`).forEach((el) => el.remove());
    row.titleLink.parentElement.querySelectorAll(`.gsf-badge[data-gsf-for="${row.ref.key}"]`).forEach((el) => el.remove());
    const age = settings.ageEnabled && hit && hit.createdAt ? ageOf(hit.createdAt) : null;
    if (!values.length && !age) {
      row.li.dataset.gsfState = "empty";
      return;
    }
    const slot = findAnchorSlot(row);
    if (!slot || !slot.parent) return;
    const frag = document.createDocumentFragment();
    for (const v of values) {
      const badge = document.createElement("a");
      badge.className = "gsf-badge";
      badge.dataset.gsfColor = v.color || "GRAY";
      badge.dataset.gsfFor = row.ref.key;
      badge.textContent = v.value;
      badge.title = badgeTitle(v);
      const q = v.kind === "label" ? `label:"${v.value}"` : `field.${v.field}:"${v.value}"`;
      badge.href = `/${row.ref.owner}/${row.ref.repo}/issues?q=${encodeURIComponent(q)}`;
      badge.addEventListener("click", (e) => e.stopPropagation());
      frag.appendChild(badge);
    }
    if (age) {
      const badge = document.createElement("span");
      badge.className = "gsf-badge gsf-age";
      badge.dataset.gsfColor = age.color;
      badge.dataset.gsfFor = row.ref.key;
      badge.textContent = age.text;
      badge.title = age.title;
      frag.appendChild(badge);
    }
    slot.parent.insertBefore(frag, slot.before);
    row.li.dataset.gsfState = "done";
  }

  function hasBadges(row) {
    const sel = `.gsf-badge[data-gsf-for="${row.ref.key}"]`;
    return Boolean(row.content.querySelector(sel) || row.titleLink.parentElement.querySelector(sel));
  }

  function showNotice(message, withOptionsButton) {
    if (noticeShown) return;
    const container = document.querySelector('[data-testid="sub-issues-issue-container"]');
    if (!container) {
      // No sub-issues list on this page (project view): report through the pins panel and flag its button.
      if (panel) setPanelStatus(message, false, withOptionsButton);
      flagHeaderButton(message);
      return;
    }
    noticeShown = true;
    const box = document.createElement("div");
    box.className = "gsf-notice";
    const text = document.createElement("span");
    text.textContent = message;
    box.appendChild(text);
    if (withOptionsButton) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = "Open extension options";
      btn.addEventListener("click", () => api.runtime.sendMessage({ type: "openOptions" }));
      box.appendChild(btn);
    }
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "Dismiss";
    close.addEventListener("click", () => box.remove());
    box.appendChild(close);
    container.prepend(box);
  }

  async function scan() {
    scheduled = null;
    syncPanel();
    syncKanban();
    syncSidebar();
    scanPulls().catch((err) => console.warn("[github-issue-toolkit]", err));
    scanProgress().catch((err) => console.warn("[github-issue-toolkit]", err));
    scanLoad().catch((err) => console.warn("[github-issue-toolkit]", err));
    scanProfile();
    scanAssign();
    scanRelated();
    const rows = collectRows();
    if (!rows.length) return;

    const now = Date.now();
    const toFetch = new Map();
    for (const row of rows) {
      const hit = cache.get(row.ref.key);
      if (hit && now - hit.at < CACHE_TTL_MS) {
        if (!hasBadges(row) && row.li.dataset.gsfState !== "empty") render(row, hit);
        continue;
      }
      if (!pending.has(row.ref.key) && !failedRecently("fields", row.ref.key)) toFetch.set(row.ref.key, row.ref);
    }
    if (!toFetch.size) return;

    for (const key of toFetch.keys()) pending.add(key);
    // Project tables can hold hundreds of rows: keep each GraphQL request small enough for GitHub's limits.
    const results = await sendChunks("fetchFieldValues", "issues", [...toFetch], FETCH_CHUNK);
    for (const key of toFetch.keys()) pending.delete(key);

    const at = Date.now();
    let error = null;
    for (const result of results) {
      if (result.error) {
        error = error || result.error;
        noteFailure("fields", result.keys);
        continue;
      }
      for (const key of result.keys) {
        cache.set(key, {
          at,
          values: (result.part.values && result.part.values[key]) || [],
          createdAt: (result.part.created && result.part.created[key]) || null
        });
      }
    }

    if (error) {
      if (error === "NO_TOKEN") {
        showNotice("GitHub Issue Toolkit: add a GitHub token in the extension settings to show field values here.", true);
      } else {
        showNotice(`GitHub Issue Toolkit: ${error}`, true);
      }
    }
    for (const row of collectRows()) {
      const hit = cache.get(row.ref.key);
      if (hit && toFetch.has(row.ref.key)) render(row, hit);
    }
  }


  // ---------------------------------------------------------------------------
  // Pull request lists: author association, fork, size and merge state badges
  // ---------------------------------------------------------------------------

  function prEnabled() {
    return settings.prAssociation || settings.prFork || settings.prSize || settings.prMergeState;
  }

  function pullRef(anchor) {
    let path;
    try { path = new URL(anchor.href, location.origin).pathname; } catch { return null; }
    const m = PULL_PATH.exec(path);
    if (!m) return null;
    return { owner: m[1], repo: m[2], number: Number(m[3]), key: `${m[1]}/${m[2]}!${m[3]}` };
  }

  // Pull request rows: the pull request list (repository /pulls and the global /pulls pages),
  // and Projects views whose items are pull requests (table title cells and board cards).
  function collectPullRows() {
    const rows = [];
    const seen = new Set();
    for (const link of document.querySelectorAll('li a[data-testid="listitem-title-link"], li a[data-testid="issue-pr-title-link"]')) {
      const ref = pullRef(link);
      const li = ref && link.closest("li");
      if (!li || seen.has(li)) continue;
      seen.add(li);
      rows.push({ kind: "list", li, titleLink: link, ref });
    }
    for (const cell of document.querySelectorAll('[role="grid"] [role="rowheader"]')) {
      if (seen.has(cell)) continue;
      const link = [...cell.querySelectorAll("a[href]")].find((a) => pullRef(a) && !a.closest(".gsf-badge"));
      if (!link) continue;
      seen.add(cell);
      rows.push({ kind: "table", li: cell, titleLink: link, ref: pullRef(link) });
    }
    for (const h3 of document.querySelectorAll('h3[id^="board-card-title-"]')) {
      const link = h3.closest("a[href]");
      const ref = link && pullRef(link);
      if (!ref) continue;
      const card = link.parentElement.closest('[role="button"]') || link.parentElement;
      if (seen.has(card)) continue;
      seen.add(card);
      rows.push({ kind: "board", li: card, titleLink: link, ref });
    }
    return rows;
  }

  const ASSOCIATION = {
    FIRST_TIMER: ["First PR on GitHub", "GREEN", "This is the author's first pull request on GitHub"],
    FIRST_TIME_CONTRIBUTOR: ["First-time contributor", "GREEN", "First pull request from this author to this repository"],
    NONE: ["External", "PURPLE", "The author has no previous contributions to this repository"],
    CONTRIBUTOR: ["Contributor", "GRAY", "The author has contributed to this repository before"],
    COLLABORATOR: ["Collaborator", "BLUE", "The author has write access to this repository"],
    MEMBER: ["Member", "BLUE", "The author is a member of the organization"],
    OWNER: ["Owner", "BLUE", "The author owns the repository"]
  };
  const MERGE_STATE = {
    CLEAN: ["Mergeable", "GREEN", "All requirements are met"],
    BEHIND: ["Behind base", "YELLOW", "The branch is behind its base branch"],
    BLOCKED: ["Blocked", "RED", "Branch rules are not satisfied yet"],
    DIRTY: ["Conflicts", "RED", "The branch has merge conflicts"],
    UNSTABLE: ["Checks failing", "YELLOW", "Required checks are failing or pending"]
  };

  function pullBadges(info) {
    const out = [];
    if (settings.prAssociation) {
      if (info.bot) out.push(["Bot", "GRAY", "Opened by an app"]);
      else if (ASSOCIATION[info.association]) out.push(ASSOCIATION[info.association]);
    }
    if (settings.prFork && info.fork) out.push(["From fork", "GRAY", "Opened from a fork of the repository"]);
    if (settings.prSize && Number.isFinite(info.additions)) {
      out.push([{ additions: info.additions, deletions: info.deletions }, "GRAY", `${info.files} changed file${info.files === 1 ? "" : "s"}`]);
    }
    if (settings.prMergeState && !info.draft && MERGE_STATE[info.mergeState]) out.push(MERGE_STATE[info.mergeState]);
    return out;
  }

  function renderPull(row, info) {
    row.li.querySelectorAll(`.gsf-badge[data-gsf-for="${row.ref.key}"]`).forEach((el) => el.remove());
    const badges = pullBadges(info);
    row.li.dataset.gsfPr = "done";
    if (!badges.length) return;
    let parent;
    if (row.kind === "board") {
      parent = row.titleLink.parentElement.querySelector(":scope > .gsf-badges");
      if (!parent) {
        parent = document.createElement("div");
        parent.className = "gsf-badges";
        row.titleLink.parentElement.insertBefore(parent, row.titleLink.nextSibling);
      }
    } else if (row.kind === "table") {
      parent = row.titleLink.parentElement;
    } else {
      const container = row.titleLink.closest('[class*="Title-module__container"]');
      parent = (container && container.querySelector('[class*="trailingBadgesContainer"]')) || container || row.titleLink.parentElement;
    }
    const frag = document.createDocumentFragment();
    for (const [text, color, title] of badges) {
      const badge = document.createElement("span");
      badge.className = "gsf-badge gsf-pr";
      badge.dataset.gsfColor = color;
      badge.dataset.gsfFor = row.ref.key;
      badge.title = title;
      if (typeof text === "object") {
        // diffstat: green additions, red deletions, like GitHub's own file counters
        const add = document.createElement("span");
        add.className = "gsf-add";
        add.textContent = `+${text.additions}`;
        const del = document.createElement("span");
        del.className = "gsf-del";
        del.textContent = `-${text.deletions}`;
        badge.classList.add("gsf-size");
        badge.append(add, " ", del);
      } else {
        badge.textContent = text;
      }
      frag.appendChild(badge);
    }
    parent.appendChild(frag);
  }

  async function scanPulls() {
    if (!prEnabled()) return;
    const rows = collectPullRows();
    if (!rows.length) return;
    const now = Date.now();
    const toFetch = new Map();
    for (const row of rows) {
      const hit = prCache.get(row.ref.key);
      if (hit && now - hit.at < CACHE_TTL_MS) {
        if (!row.li.querySelector(`.gsf-badge[data-gsf-for="${row.ref.key}"]`) && row.li.dataset.gsfPr !== "done") renderPull(row, hit.info);
        continue;
      }
      if (!prPending.has(row.ref.key) && !failedRecently("pulls", row.ref.key)) toFetch.set(row.ref.key, row.ref);
    }
    if (!toFetch.size) return;
    for (const key of toFetch.keys()) prPending.add(key);
    const results = await sendChunks("fetchPullRequests", "pulls", [...toFetch], FETCH_CHUNK);
    for (const key of toFetch.keys()) prPending.delete(key);

    const at = Date.now();
    let error = null;
    for (const result of results) {
      if (result.error) {
        error = error || result.error;
        noteFailure("pulls", result.keys);
        continue;
      }
      for (const key of result.keys) prCache.set(key, { at, info: (result.part.pulls && result.part.pulls[key]) || null });
    }
    if (error) {
      if (error === "NO_TOKEN") flagHeaderButton("GitHub Issue Toolkit: add a GitHub token in the extension settings to show pull request badges.");
      else flagHeaderButton(`GitHub Issue Toolkit: ${error}`);
    }
    for (const row of collectPullRows()) {
      const hit = prCache.get(row.ref.key);
      if (hit && hit.info && toFetch.has(row.ref.key)) renderPull(row, hit.info);
    }
  }

  function clearBadges() {
    cache.clear();
    prCache.clear();
    epicCache.clear();
    failures.clear();
    boardSignature = null;
    document.querySelectorAll("[data-gsf-pr]").forEach((el) => delete el.dataset.gsfPr);
    noticeShown = false;
    if (headerButton) {
      headerButton.classList.remove("gsf-has-error");
      headerButton.title = "Pinned issues";
    }
    document.querySelectorAll(".gsf-badge, .gsf-badges, .gsf-notice").forEach((el) => el.remove());
    document.querySelectorAll("[data-gsf-state]").forEach((el) => delete el.dataset.gsfState);
    clearProgress();
  }

  // ---------------------------------------------------------------------------
  // Scoped sub-issue progress: GitHub's own bar counts every sub-issue of an issue, whatever the view is
  // showing. This one counts only the sub-issues inside the scope the view is narrowed to, a release for example.
  // ---------------------------------------------------------------------------

  const PROGRESS_CHUNK = 10;
  const progressCache = new Map(); // "scope|owner/repo#n" -> { at, counts }, counts null when it could not be read
  const progressPending = new Set();

  // The value the view is sliced by when the slicer is on `field`: GitHub keeps it in the address.
  function sliceValue(field) {
    const value = new URLSearchParams(location.search).get("sliceBy[value]");
    if (!value) return "";
    const button = document.querySelector('[class*="SlicerPanel"] button');
    const label = button ? (button.querySelector(".prc-Button-Label") || button) : null;
    const name = label ? label.textContent.trim() : "";
    // A slicer on another field says nothing about this one; one that cannot be read is taken at its word.
    return !name || name.toLowerCase() === field.toLowerCase() ? value : "";
  }

  // The value of `field` in the filter typed above the view: `release:2.1` or `release:"Q4 2026"`. A negated
  // term (`-release:2.1`) and a list of values are not a scope.
  function filterValue(field) {
    const input = document.querySelector('input[name="filter-bar-component-inputname"], input[placeholder^="Filter by keyword"]');
    const text = (input && input.value) || new URLSearchParams(location.search).get("filterQuery") || "";
    const term = /(^|\s)(-?)([^\s:"]+):(?:"([^"]*)"|(\S+))/g;
    for (let m = term.exec(text); m; m = term.exec(text)) {
      if (m[2] || m[3].toLowerCase() !== field.toLowerCase()) continue;
      const value = m[4] !== undefined ? m[4] : m[5];
      if (value && !value.includes(",")) return value;
    }
    return "";
  }

  // { scope } when the progress can be drawn, scope being a list of { field, value } or null for "count every
  // sub-issue"; null when scope fields are set but the view is narrowed to a value of none of them, in which case
  // GitHub's own bar stays. Every listed field the view is narrowed on takes part, a release and an owner for example.
  function progressScope() {
    const fields = settings.progressScopeField.split(",").map((f) => f.trim()).filter(Boolean);
    if (!fields.length) return { scope: null };
    const scope = [];
    for (const field of fields) {
      const value = sliceValue(field) || filterValue(field);
      if (value) scope.push({ field, value });
    }
    return scope.length ? { scope } : null;
  }

  function scopeName(scope) {
    return scope.map(({ field, value }) => `${field.toLowerCase()}:${/\s/.test(value) ? `"${value}"` : value}`).join(" ");
  }

  // GitHub's progress is a "done / total" text, a segmented bar and a percentage in one flex box. The one in a group
  // header of a table grouped by parent issue is what gets replaced; the box in the "Sub-issues progress" column stays.
  function collectProgress() {
    const targets = [];
    for (const bar of document.querySelectorAll('[role="row"] [data-component="ProgressBar"]')) {
      const native = bar.parentElement;
      if (!native || native.closest(".gsf-progress") || !native.closest('[class*="groupHeader"]') || !/\d+\s*\/\s*\d+/.test(native.textContent)) continue;
      const row = native.closest('[role="row"]');
      const anchor = [...row.querySelectorAll("a[href]")].find((a) => issueRef(a) && !a.closest(".gsf-badge, .gsf-progress"));
      const ref = anchor && issueRef(anchor);
      if (ref && !targets.some((t) => t.native === native)) targets.push({ native, ref });
    }
    return targets;
  }

  function mountProgress(native, key) {
    let mine = native.previousElementSibling;
    if (mine && mine.classList.contains("gsf-progress")) {
      if (mine.dataset.gsfKey === key) return mine;
      mine.remove();
    }
    mine = document.createElement("span");
    mine.className = "gsf-progress";
    mine.dataset.gsfKey = key;
    native.before(mine);
    native.dataset.gsfNative = "true";
    return mine;
  }

  function fillProgress(mine, counts, scope) {
    const { done, total, all } = counts;
    const text = document.createElement("span");
    text.className = "gsf-progress-num";
    text.textContent = `${done} / ${total} done`;
    const track = document.createElement("span");
    track.className = "gsf-progress-bar";
    const fill = document.createElement("i");
    const percent = total ? Math.round((done / total) * 100) : 0;
    fill.style.width = `${percent}%`;
    track.append(fill);
    const pct = document.createElement("span");
    pct.className = "gsf-progress-pct";
    pct.textContent = `${percent}%`;
    // The scope reads as one tag per value, so it says what is counted without turning the label into a long string.
    const chips = (scope || []).map((entry) => {
      const chip = document.createElement("span");
      chip.className = "gsf-progress-chip";
      chip.textContent = scopeName([entry]);
      return chip;
    });
    mine.title = `${done} of ${total} sub-issues done${scope ? ` in ${scopeName(scope)}` : ""}${all !== total ? `, ${all} sub-issues in total` : ""}`;
    mine.replaceChildren(text, track, pct, ...chips);
    mine.dataset.gsfFilled = "true";
  }

  // Give GitHub's own bar back where this one cannot be drawn.
  function releaseProgress(native) {
    const mine = native.previousElementSibling;
    if (mine && mine.classList.contains("gsf-progress")) mine.remove();
    delete native.dataset.gsfNative;
  }

  function clearProgress() {
    progressCache.clear();
    document.querySelectorAll(".gsf-progress").forEach((el) => el.remove());
    document.querySelectorAll("[data-gsf-native]").forEach((el) => delete el.dataset.gsfNative);
  }

  async function scanProgress() {
    if (!settings.progressEnabled) {
      if (document.querySelector(".gsf-progress, [data-gsf-native]")) clearProgress();
      return;
    }
    const resolved = progressScope();
    if (!resolved) {
      if (document.querySelector(".gsf-progress, [data-gsf-native]")) clearProgress();
      return;
    }
    const { scope } = resolved;
    const done = settings.progressDoneField && settings.progressDoneValue ? { field: settings.progressDoneField, value: settings.progressDoneValue } : null;
    const scopeKey = JSON.stringify([scope, done]);
    const now = Date.now();
    const toFetch = new Map();
    for (const { native, ref } of collectProgress()) {
      const key = `${scopeKey}|${ref.key}`;
      const hit = progressCache.get(key);
      if (hit && now - hit.at < CACHE_TTL_MS) {
        if (!hit.counts) releaseProgress(native);
        else {
          const mine = mountProgress(native, key);
          if (mine.dataset.gsfFilled !== "true") fillProgress(mine, hit.counts, scope);
        }
        continue;
      }
      if (progressPending.has(key)) continue;
      mountProgress(native, key);
      toFetch.set(key, ref);
    }
    if (!toFetch.size) return;

    for (const key of toFetch.keys()) progressPending.add(key);
    const results = await sendChunks("fetchProgress", "issues", [...toFetch], PROGRESS_CHUNK, { scope, done });
    for (const key of toFetch.keys()) progressPending.delete(key);

    // A chunk that failed leaves GitHub's own bar in place for its rows, and does not take the others with it.
    const at = Date.now();
    let error = null;
    for (const result of results) {
      if (result.error) error = error || result.error;
      for (const key of result.keys) {
        const ref = toFetch.get(key);
        progressCache.set(key, { at, counts: result.error ? null : (result.part.progress[`${ref.owner}/${ref.repo}#${ref.number}`] || null) });
      }
    }
    if (error) {
      showNotice(error === "NO_TOKEN"
        ? "GitHub Issue Toolkit: add a GitHub token in the extension settings to show the sub-issue progress here."
        : `GitHub Issue Toolkit: ${error}`, true);
    }
    for (const { native, ref } of collectProgress()) {
      const key = `${scopeKey}|${ref.key}`;
      if (!toFetch.has(key)) continue;
      const hit = progressCache.get(key);
      if (hit && hit.counts) fillProgress(mountProgress(native, key), hit.counts, scope);
      else releaseProgress(native);
    }
  }

  // ---------------------------------------------------------------------------
  // Contributor load: who the person behind a username is to this repository, and what they hold
  // ---------------------------------------------------------------------------

  // A colour for the organizations that have one, used as an accent on what belongs to them, the card, the status
  // and the profile panel; any other organization keeps GitHub's own colours.
  const ORG_BRANDS = { "kestra-io": "#8405ff" };

  function brandOf(org) {
    return ORG_BRANDS[String(org || "").toLowerCase()] || "";
  }

  // Marks an element as an organization's own and gives it the colour, or leaves it plain.
  function brandApply(el, org) {
    const brand = brandOf(org);
    if (brand) {
      el.dataset.brand = "1";
      el.style.setProperty("--gsf-brand", brand);
    } else {
      delete el.dataset.brand;
      el.style.removeProperty("--gsf-brand");
    }
  }

  // GitHub's own label sits at the right of a comment header and says what the person is to the repository: Owner,
  // Member, Collaborator, Contributor, First-time contributor. The button stands where the name is and says the same
  // until it is pressed, so the label is hidden for as long as a button is there to carry it, and its words are the
  // button's first text instead of a general one.
  const LOAD_HEADER = "[data-testid=\"comment-header\"], [class*=\"ActivityHeaderContainer\"], [class*=\"IssueBodyHeaderContainer\"], [comment-header], .timeline-comment-header";
  const LOAD_ASSOCIATION = "[data-testid=\"comment-author-association\"], [comment-author-association], .timeline-comment-label, .timeline-comment-header .Label";
  const LOAD_ASSOC_WORDS = /^(owner|member|collaborator|contributor|first[- ]time contributor|first[- ]timer)$/i;
  const LOAD_HIDE_WORDS = /^(member|owner)$/i;
  // The words that still mean nothing of theirs is in the repository yet.
  const LOAD_FIRST_WORDS = /^(first[- ]time contributor|first[- ]timer)$/i;
  // How many reads nobody pressed for are out at once, so a long thread of strangers is not asked all together.
  const LOAD_UNASKED_PARALLEL = 2;
  // GitHub's Author label says who opened the thread, which is no part of the button's words but is hidden with them.
  const LOAD_HIDDEN_WORDS = /^(owner|member|collaborator|contributor|first[- ]time contributor|first[- ]timer|author)$/i;

  // The header this button is in. A header that names two people is not read, so a label cannot be taken for
  // the wrong one.
  function loadHeader(button) {
    const header = button.closest(LOAD_HEADER);
    if (!header) return null;
    const names = new Set([...header.querySelectorAll(".gsf-load")].map((b) => b.dataset.login.toLowerCase()));
    return names.size === 1 ? header : null;
  }

  // GitHub's labels in that header.
  function loadHeaderLabels(button) {
    const header = loadHeader(button);
    if (!header) return [];
    return [...header.querySelectorAll(LOAD_ASSOCIATION)].filter((label) => LOAD_HIDDEN_WORDS.test(label.textContent.trim()));
  }

  function loadHeaderWord(button) {
    const label = loadHeaderLabels(button).find((l) => LOAD_ASSOC_WORDS.test(l.textContent.trim()));
    return label ? label.textContent.trim() : "";
  }

  function loadShowAssociation() {
    document.querySelectorAll("[data-gsf-hidden]").forEach((el) => {
      el.style.removeProperty("display");
      delete el.dataset.gsfHidden;
    });
  }

  function loadHideAssociation() {
    loadShowAssociation();
    if (!settings.loadEnabled) return;
    document.querySelectorAll(".gsf-load").forEach((button) => {
      // A button still waiting to be shown does not carry the label yet.
      if (button.dataset.pending) return;
      const labels = loadHeaderLabels(button);
      labels.forEach((label) => {
        label.style.setProperty("display", "none", "important");
        label.dataset.gsfHidden = "1";
      });
      // The header may have been drawn after the button was, so its words are taken when they appear.
      const first = labels.find((l) => LOAD_ASSOC_WORDS.test(l.textContent.trim()));
      const word = first ? first.textContent.trim() : "";
      if ((button.dataset.assoc || "") !== word) loadPaint(button);
    });
    // An app and the person at the keyboard get no button, so nothing there would carry the label, and what GitHub
    // says about a bot or about oneself is no news.
    document.querySelectorAll(LOAD_HEADER).forEach((header) => {
      if (header.querySelector(".gsf-load") || !(loadIsAppHeader(header) || loadIsOwnHeader(header))) return;
      header.querySelectorAll(LOAD_ASSOCIATION).forEach((label) => {
        if (!LOAD_HIDDEN_WORDS.test(label.textContent.trim())) return;
        label.style.setProperty("display", "none", "important");
        label.dataset.gsfHidden = "1";
      });
    });
  }

  // A header written by the person at the keyboard.
  function loadIsOwnHeader(header) {
    if (!loadViewer) return false;
    return [...header.querySelectorAll("a[href]")].some((link) => (loadLogin(link) || "").toLowerCase() === loadViewer);
  }

  // A header written by an app: its name links to /apps/ and a Bot badge stands beside it.
  function loadIsAppHeader(header) {
    if (header.querySelector("a[href^=\"/apps/\"]")) return true;
    return [...header.querySelectorAll("span, div")].some((el) => !el.children.length && el.textContent.trim() === "Bot");
  }

  const LOAD_CARD_ITEMS = 25;
  // Single segment paths that look like a login but are not one.
  const LOAD_RESERVED = new Set(["orgs", "issues", "pulls", "notifications", "settings", "apps", "marketplace", "search", "about", "sponsors", "topics", "collections", "explore"]);
  // The author is who an issue or pull request is about, so they are the only one the automatic read covers.
  const LOAD_AUTO_SELECTOR = "[data-testid=\"issue-body-header-author\"], .gh-header-meta a.author";
  // The sidebar is left alone: its assignees, reviewers and participants get no button, and neither does a name in a timeline event, only the headers of the page and of the comments do.
  // So is the text of a comment: a name written in it is a mention, not who wrote the comment.
  const LOAD_EXCLUDE = ".markdown-body, .comment-body, .js-comment-body, [data-testid=\"markdown-body\"], [data-testid=\"sidebar-section\"], [data-testid=\"sidebar-assignees-section\"], [data-testid=\"issue-assignees\"], #partial-discussion-sidebar, .discussion-sidebar-item, aside";
  // Where a button is put without being asked: the author, and the authors of the comments.
  const LOAD_NAME_SELECTOR = `${LOAD_AUTO_SELECTOR}, [data-testid="avatar-link"], .timeline-comment-header a.author`;
  // The rows of the card: label, key of the answer, and the search terms behind the number.
  const LOAD_GROUPS = [
    ["Pull requests", [
      ["Open", "open", (login) => `is:pr is:open author:${login}`],
      ["Merged", "merged", (login) => `is:pr is:merged author:${login}`],
      ["Closed", "closed", (login) => `is:pr is:closed is:unmerged author:${login}`, "Pull requests closed without being merged"]
    ]],
    ["Issues", [
      ["Assigned, open", "assigned", (login) => `is:issue is:open assignee:${login}`],
      ["Assigned, done", "done", (login) => `is:issue is:closed reason:completed assignee:${login}`]
    ]]
  ];
  // Kept for as long as the tab is open: GitHub moves between pages without reloading, so a person read
  // on one issue is already known on the next, and the card says how old the answer is. The refresh
  // button reads one person again.
  const loadCache = new Map(); // "org/repo/login" -> { at, data }, data is null when the read failed
  const loadPending = new Map();
  let loadCard = null;
  let loadAnchor = null;
  let loadViewer = null;
  // Who belongs to the organization, known before anyone presses a button: "org/login" -> true, false or null when it could not be told.
  const loadMembership = new Map();
  // "show" (the default): a member gets a plain Member mark. "skip": a member gets nothing. "plain": a member is like anyone else.
  function loadModeApply(mode) {
    settings.loadMembers = mode !== "plain";
    settings.loadSkipMembers = mode === "skip";
  }
  let loadMembersBusy = false;
  let loadUnaskedFailed = false;

  // Only issue and pull request conversations. The question "who is this person to us" only comes up
  // where someone is asking for work or offering it.
  function loadRef() {
    const m = ISSUE_PATH.exec(location.pathname) || PULL_PATH.exec(location.pathname);
    return m ? { org: m[1], repo: m[2] } : null;
  }

  function loadKey(ref, login) {
    return `${ref.org}/${ref.repo}/${login.toLowerCase()}`;
  }

  // Your own name needs no button: you are not deciding whether to assign yourself.
  async function loadWhoami() {
    if (loadViewer !== null) return loadViewer;
    const meta = document.querySelector("meta[name=\"user-login\"]");
    if (meta && meta.content) return (loadViewer = meta.content.toLowerCase());
    try {
      const res = await api.runtime.sendMessage({ type: "viewerLogin" });
      loadViewer = res && res.login ? res.login.toLowerCase() : "";
    } catch {
      // Asked again on the next scan rather than remembered as nobody.
      return "";
    }
    return loadViewer;
  }

  function loadLogin(anchor) {
    let path;
    try {
      path = new URL(anchor.href, location.origin).pathname;
    } catch {
      return null;
    }
    const parts = path.split("/").filter(Boolean);
    if (parts.length !== 1) return null;
    return LOAD_RESERVED.has(parts[0].toLowerCase()) ? null : parts[0];
  }

  function loadSearchUrl(scope, terms) {
    return `https://github.com/issues?q=${encodeURIComponent(`${scope} ${terms}`)}`;
  }

  // An answer is usable when it has the shape of one. A count GitHub did not return, a search that was rate
  // limited for example, is shown as a dash rather than throwing the rest away.
  function loadComplete(data) {
    return Boolean(data && data.merged && data.open && data.closed && data.assigned && data.done);
  }

  // Why a read failed, in words the person at the keyboard can act on.
  function loadReason(res) {
    if (!res || !res.error) return "The extension did not answer. Reload the page and try again.";
    if (res.error === "NO_TOKEN") return "No token yet. Add one on the Access tab of the extension settings.";
    return String(res.error).slice(0, 240);
  }

  function loadStatus(data, org, repo) {
    const here = data.merged.repo;
    const all = data.merged.org;
    if (data.member) return { key: "member", label: "Member", hint: `Member of ${org}` };
    if (here === null || all === null) return { key: "unknown", label: "Contributor", hint: "Some of the counts could not be read" };
    if (!all) return { key: "new", label: "New contributor", hint: `No merged pull request in ${org} yet` };
    if (!here) return { key: "first", label: "First PR here", hint: `No merged pull request in ${org}/${repo} yet, ${all} merged elsewhere in ${org}` };
    if (here >= settings.loadRegular) return { key: "regular", label: "Regular", hint: `${here} merged pull requests in ${org}/${repo}` };
    return { key: "returning", label: "Returning", hint: `${here} merged pull request${here === 1 ? "" : "s"} in ${org}/${repo}` };
  }

  // A ring that turns, for the moment between pressing the button and the answer.
  function loadSpinner() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("width", "12");
    svg.setAttribute("height", "12");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", "gsf-load-spin");
    const ring = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    ring.setAttribute("cx", "8");
    ring.setAttribute("cy", "8");
    ring.setAttribute("r", "6");
    ring.setAttribute("fill", "none");
    ring.setAttribute("stroke", "currentColor");
    ring.setAttribute("stroke-width", "2");
    ring.setAttribute("stroke-linecap", "round");
    ring.setAttribute("stroke-dasharray", "26 12");
    svg.append(ring);
    return svg;
  }

  function loadIcon() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("width", "12");
    svg.setAttribute("height", "12");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("fill", "currentColor");
    path.setAttribute("d", "M1.5 8.5h3v6h-3Zm5-7h3v13h-3Zm5 4h3v9h-3Z");
    svg.append(path);
    return svg;
  }

  // The button is what the person reads: an icon until they are read, then their status, with a count
  // beside it once they hold more than the limit.
  function loadPaint(button) {
    const { login, org, repo } = button.dataset;
    const key = button.dataset.gsfKey;
    const entry = loadCache.get(key);
    // What GitHub says about the person in this header: the button's first text, and a note in its tooltip.
    const assoc = loadHeaderWord(button);
    if (assoc) button.dataset.assoc = assoc;
    else delete button.dataset.assoc;
    button.textContent = "";
    delete button.dataset.static;
    button.removeAttribute("tabindex");
    button.removeAttribute("aria-disabled");
    brandApply(button, org);
    // A member is shown as a plain mark: nothing to press and nothing read for them.
    if (settings.loadMembers && !settings.loadSkipMembers && loadMembership.get(`${org}/${login.toLowerCase()}`) === true) {
      button.removeAttribute("aria-busy");
      button.dataset.state = "static";
      button.dataset.status = "member";
      button.dataset.static = "1";
      button.tabIndex = -1;
      button.setAttribute("aria-disabled", "true");
      button.append("Member");
      button.title = `${login} is a member of ${org}`;
      button.setAttribute("aria-label", button.title);
      return;
    }
    button.removeAttribute("aria-busy");
    delete button.dataset.status;
    delete button.dataset.idle;
    if (!entry || !entry.data) {
      const state = loadPending.has(key) ? "busy" : (entry ? "err" : "idle");
      button.dataset.state = state;
      if (state === "busy") {
        button.setAttribute("aria-busy", "true");
        button.append(loadSpinner(), "Looking up");
      } else {
        button.append(loadIcon(), state === "err" ? "Try again" : (assoc || "Contributor"));
      }
      const text = state === "err"
        ? `${login}: could not be read. ${entry.error || ""} Click to try again.`.replace("  ", " ")
        : (state === "busy" ? `Looking up ${login}` : `${assoc ? `GitHub lists ${login} as ${assoc.toLowerCase()}. ` : ""}Show who ${login} is to ${org}/${repo}`);
      button.title = text;
      button.setAttribute("aria-label", text);
      return;
    }
    const data = entry.data;
    const status = loadStatus(data, org, repo);
    button.dataset.state = "ready";
    button.dataset.status = status.key;
    button.append(status.label);
    const assigned = data.assigned.org || 0;
    const pulls = data.open.org || 0;
    if (assigned > settings.loadLimit) {
      const over = document.createElement("span");
      over.className = "gsf-load-over";
      over.textContent = `${assigned}/${pulls}`;
      if (!pulls) over.dataset.idle = "1";
      button.append(over);
    }
    button.title = `${status.hint}. ${assigned} assigned, ${pulls} open pull request${pulls === 1 ? "" : "s"}.${assoc ? ` GitHub lists them as ${assoc.toLowerCase()}.` : ""}`;
    button.setAttribute("aria-label", `${login}: ${status.label}, ${assigned} assigned, ${pulls} open`);
  }

  // Every button for the same person, not only the clicked one, since they all show the same answer.
  function loadRepaint(key) {
    document.querySelectorAll(".gsf-load").forEach((button) => {
      if (button.dataset.gsfKey === key) loadPaint(button);
    });
    loadHideAssociation();
  }

  function loadRepaintAll() {
    loadApplyMembership();
    document.querySelectorAll(".gsf-load").forEach(loadPaint);
    loadHideAssociation();
  }

  // With members left out, a button for one is taken away, and the ones that waited for the answer are shown.
  function loadApplyMembership() {
    document.querySelectorAll(".gsf-load").forEach((button) => {
      const belongs = loadMembership.get(`${button.dataset.org}/${button.dataset.login.toLowerCase()}`);
      if (settings.loadSkipMembers && belongs === true) {
        button.remove();
        return;
      }
      if (belongs !== undefined || !settings.loadMembers) delete button.dataset.pending;
    });
  }

  // One request per person and repository, however many times the name is on the page and however
  // many pages are visited: a read that succeeded is never repeated unless the refresh button asks.
  async function loadFetch(ref, login, force) {
    const key = loadKey(ref, login);
    const hit = loadCache.get(key);
    if (!force && hit && hit.data) return hit.data;
    if (!force && loadPending.has(key)) return loadPending.get(key);

    const request = (async () => {
      // Wait one tick so the line below has stored `request` before anything here reads it: when the extension was
      // reloaded under an open tab, sendMessage throws at once and this body would otherwise run to its end first.
      await null;
      let data = null;
      let error = "";
      try {
        const res = await api.runtime.sendMessage({ type: "fetchContributorLoad", contributor: { org: ref.org, repo: ref.repo, login }, force: Boolean(force) });
        data = res && !res.error && loadComplete(res) ? res : null;
        if (!data) error = loadReason(res && !res.error ? { error: "GitHub answered with something this extension could not read." } : res);
      } catch {
        // The worker is gone, or the extension reloaded under this tab.
        error = loadReason(null);
      }
      // The worker may answer from what another tab read a little while ago, and says when it was read.
      loadCache.set(key, { at: (data && data.at) || Date.now(), data, error });
      // A bad token or a rate limit would fail for every name, so one failure ends the unasked reads until a read works.
      loadUnaskedFailed = !data;
      // A forced read replaces the entry, so only the request that still owns it clears it.
      if (loadPending.get(key) === request) loadPending.delete(key);
      loadRepaint(key);
      return data;
    })();

    loadPending.set(key, request);
    loadRepaint(key);
    return request;
  }

  // Puts the button after a name. Returns the button, or null when this name gets none.
  function loadHasButton(anchor) {
    const next = anchor.nextElementSibling;
    return Boolean(next && next.classList.contains("gsf-load"));
  }

  function loadDecorate(anchor, ref, viewer) {
    // The page may rebuild a comment header and drop what was put in it, so what counts is the button itself, not a mark on the name.
    if (!anchor.isConnected || loadHasButton(anchor) || anchor.closest(LOAD_EXCLUDE)) return null;
    // An avatar on its own is not a name; the sidebar's assignee link is an avatar with the login beside it.
    if (anchor.querySelector("img") && !anchor.textContent.trim()) return null;
    const login = loadLogin(anchor);
    if (!login || login.toLowerCase() === viewer) return null;
    // Members of the organization can be left out altogether: no button for a known one, and none shown for a
    // name until it is known whether it belongs, which one shared request for the page answers.
    const belongs = loadMembership.get(`${ref.org}/${login.toLowerCase()}`);
    if (settings.loadSkipMembers && belongs === true) return null;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "gsf-load";
    button.dataset.gsfKey = loadKey(ref, login);
    button.dataset.org = ref.org;
    button.dataset.repo = ref.repo;
    button.dataset.login = login;
    if (settings.loadMembers && belongs === undefined) button.dataset.pending = "1";
    anchor.after(button);
    loadPaint(button);
    return button;
  }

  // GitHub labels a comment's author when they have a history in the repository. No label, or only the one for
  // a first pull request, says there is none, and the button cannot tell who they are without asking.
  function loadReadNewcomers(ref) {
    if (!settings.loadNew || loadUnaskedFailed) return;
    for (const button of document.querySelectorAll(".gsf-load")) {
      if (loadPending.size >= LOAD_UNASKED_PARALLEL) return;
      const { login, gsfKey: key } = button.dataset;
      if (key !== loadKey(ref, login) || loadCache.has(key) || loadPending.has(key) || !loadHeader(button)) continue;
      const word = loadHeaderWord(button);
      if (word && !LOAD_FIRST_WORDS.test(word)) continue;
      const belongs = loadMembership.get(`${ref.org}/${login.toLowerCase()}`);
      if (settings.loadMembers && (belongs === undefined || belongs === true)) continue;
      loadFetch(ref, login, false).then(schedule);
    }
  }

  // Buttons for the author and the comment authors, then the reads that wait for no press: the author with the
  // automatic read on, and anyone new to the repository. Nothing else is asked of GitHub until a button is pressed.
  async function scanLoad() {
    if (!settings.loadEnabled) return;
    const ref = loadRef();
    if (!ref) return;
    const viewer = await loadWhoami();
    document.querySelectorAll(".gsf-load").forEach((button) => { if (button.closest(LOAD_EXCLUDE)) button.remove(); });
    for (const anchor of document.querySelectorAll(LOAD_NAME_SELECTOR)) {
      loadDecorate(anchor, ref, viewer);
      if (!settings.loadAuto || !anchor.matches(LOAD_AUTO_SELECTOR)) continue;
      const login = loadLogin(anchor);
      if (!login || login.toLowerCase() === viewer) continue;
      const key = loadKey(ref, login);
      // Unless members are treated like anyone else, the author is read only once it is known that they do not belong.
      const belongsAuto = loadMembership.get(`${ref.org}/${login.toLowerCase()}`);
      if (settings.loadMembers && (belongsAuto === undefined || belongsAuto === true)) continue;
      // A person who could not be read is left alone here, so a bad token is not asked again on every scan.
      if (!loadCache.has(key) && !loadPending.has(key)) loadFetch(ref, login, false);
    }
    loadReadNewcomers(ref);
    if (settings.loadMembers) loadMarkMembers(ref);
    loadHideAssociation();
  }

  // One request for every name on the page that is not yet known to belong or not to the organization.
  // Names that appear while it is out wait for the next scan, and a failed lookup is not asked again.
  // GitHub already says in the header of a comment that its author is a member or an owner, so such a name is
  // known without asking. Only that answer is read from the page: a header with another label, or none, says
  // nothing sure about who does not belong. Returns whether something was learned.
  function loadReadAssociation(ref) {
    let learned = false;
    for (const button of document.querySelectorAll(".gsf-load")) {
      const key = `${ref.org}/${button.dataset.login.toLowerCase()}`;
      if (button.dataset.org !== ref.org || loadMembership.has(key)) continue;
      if (!LOAD_HIDE_WORDS.test(loadHeaderWord(button))) continue;
      loadMembership.set(key, true);
      learned = true;
    }
    return learned;
  }

  async function loadMarkMembers(ref) {
    if (loadReadAssociation(ref)) loadRepaintAll();
    if (loadMembersBusy) return;
    const asked = [...new Set([...document.querySelectorAll(".gsf-load")]
      .filter((button) => button.dataset.org === ref.org && !loadMembership.has(`${ref.org}/${button.dataset.login.toLowerCase()}`))
      .map((button) => button.dataset.login))];
    if (!asked.length) return;
    loadMembersBusy = true;
    let answer = null;
    try {
      const res = await api.runtime.sendMessage({ type: "fetchMembers", ref: { org: ref.org, logins: asked } });
      answer = res && !res.error ? res.members : null;
    } catch {
      // The worker is gone, or the extension reloaded under this tab.
    }
    for (const login of asked) {
      const known = answer && Object.prototype.hasOwnProperty.call(answer, login) ? answer[login] : null;
      loadMembership.set(`${ref.org}/${login.toLowerCase()}`, known);
    }
    loadMembersBusy = false;
    loadRepaintAll();
    // Anyone added to the page meanwhile.
    schedule();
  }

  function loadCardElement() {
    if (loadCard) return loadCard;
    loadCard = document.createElement("div");
    loadCard.className = "gsf-load-card";
    document.body.append(loadCard);
    return loadCard;
  }

  function loadAgo(at) {
    const minutes = Math.floor((Date.now() - at) / 60000);
    if (minutes < 1) return "just now";
    if (minutes < 60) return `${minutes} min ago`;
    const hours = Math.floor(minutes / 60);
    return hours < 24 ? `${hours} h ago` : `${Math.floor(hours / 24)} d ago`;
  }

  function loadRow(item) {
    const row = document.createElement("div");
    row.className = "gsf-load-row";
    if (item.pull) row.dataset.linked = "1";

    const meta = document.createElement("div");
    meta.className = "gsf-load-meta";
    const ref = document.createElement("span");
    ref.className = "gsf-load-ref";
    ref.textContent = `${item.repo}#${item.number}`;
    meta.append(ref);

    if (item.pull) {
      const pull = document.createElement("a");
      pull.className = "gsf-load-pr";
      pull.href = item.pull.url;
      pull.target = "_blank";
      pull.rel = "noopener";
      pull.title = `Pull request #${item.pull.number} closes this issue`;
      pull.textContent = `PR #${item.pull.number}`;
      meta.append(pull);
    }

    const title = document.createElement("a");
    title.className = "gsf-load-title";
    title.href = item.url;
    title.target = "_blank";
    title.rel = "noopener";
    title.textContent = item.title;
    title.title = item.title;

    row.append(meta, title);
    return row;
  }

  // The card is a stack of sections, each with its own heading and a rule above it: who the person is,
  // their pull requests, their issues, the issues they hold open, and when it was read. The two sections
  // of counts share their columns, the repository and the organization, and name them in their headings.
  function loadSection(title, columns) {
    // columns: [label, full name] pairs, the label on the card and the name when the pointer rests on it
    const section = document.createElement("section");
    section.className = "gsf-load-section";
    const head = document.createElement("div");
    head.className = "gsf-load-line gsf-load-sectionhead";
    const name = document.createElement("span");
    name.textContent = title;
    head.append(name);
    for (const [text, full] of columns || []) {
      const label = document.createElement("span");
      label.textContent = text;
      label.title = full;
      head.append(label);
    }
    section.append(head);
    return section;
  }

  function loadCounts(ref, login, data, title, rows) {
    const section = loadSection(title, [["This repo", `${ref.org}/${ref.repo}`], ["Organization", ref.org]]);
    for (const [label, key, terms, hint] of rows) {
      const line = document.createElement("div");
      line.className = "gsf-load-line";
      const name = document.createElement("span");
      name.textContent = label;
      if (hint) name.title = hint;
      line.append(name);
      [[`repo:${ref.org}/${ref.repo}`, data[key].repo], [`org:${ref.org}`, data[key].org]].forEach(([scope, value]) => {
        const cell = document.createElement("span");
        if (value === null || value === undefined) {
          cell.textContent = "-";
        } else {
          const link = document.createElement("a");
          link.href = loadSearchUrl(scope, terms(login));
          link.target = "_blank";
          link.rel = "noopener";
          link.textContent = String(value);
          link.title = `Open the matching search on GitHub`;
          if (!value) link.className = "gsf-load-none";
          cell.append(link);
        }
        line.append(cell);
      });
      section.append(line);
    }
    return section;
  }

  function loadCardBuild(ref, login) {
    const card = loadCardElement();
    card.textContent = "";
    brandApply(card, ref.org);
    const entry = loadCache.get(loadKey(ref, login));
    const data = entry && entry.data;

    const head = document.createElement("div");
    head.className = "gsf-load-head";
    const name = document.createElement("a");
    name.className = "gsf-load-name";
    name.href = `https://github.com/${login}`;
    name.target = "_blank";
    name.rel = "noopener";
    name.textContent = login;
    head.append(name);
    if (data) {
      const status = loadStatus(data, ref.org, ref.repo);
      const tag = document.createElement("span");
      tag.className = "gsf-load-tag";
      tag.dataset.status = status.key;
      tag.textContent = status.label;
      tag.title = status.hint;
      head.append(tag);
    }
    card.append(head);

    // The counts are as old as the page, which is long enough for someone to open the very pull request
    // the card says is missing, so one person can be read again without reloading. The button sits beside
    // the age it resets.
    const refresh = document.createElement("button");
    refresh.type = "button";
    refresh.className = "gsf-load-refresh";
    refresh.title = "Read this person again";
    refresh.setAttribute("aria-label", `Refresh ${login}`);
    refresh.append(loadRefreshIcon());
    refresh.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      loadReload(ref, login).catch((err) => console.warn("[github-issue-toolkit]", err));
    });
    const foot = document.createElement("div");
    foot.className = "gsf-load-foot";
    foot.append(document.createTextNode(data ? `Read ${loadAgo(entry.at)}` : "Not read"), refresh);

    if (!data) {
      const error = document.createElement("div");
      error.className = "gsf-load-empty";
      error.textContent = (entry && entry.error) || "This person could not be read.";
      card.append(error, foot);
      return card;
    }

    card.append(
      loadCounts(ref, login, data, "Pull requests", LOAD_GROUPS[0][1]),
      loadCounts(ref, login, data, "Issues", LOAD_GROUPS[1][1])
    );

    if (data.items.length) {
      const section = loadSection(`Assigned issues, open (${data.assigned.org || data.items.length})`);
      // Two are shown and the rest scroll, so a person with many open issues does not push the card off the screen.
      const list = document.createElement("div");
      list.className = "gsf-load-list";
      data.items.slice(0, LOAD_CARD_ITEMS).forEach((item) => list.append(loadRow(item)));
      section.append(list);
      const rest = (data.assigned.org || 0) - data.items.length;
      if (rest > 0) {
        const more = document.createElement("a");
        more.className = "gsf-load-more";
        more.href = loadSearchUrl(`org:${ref.org}`, `is:issue is:open assignee:${login}`);
        more.target = "_blank";
        more.rel = "noopener";
        more.textContent = `${rest} more, open the full list`;
        section.append(more);
      }
      card.append(section);
    }

    card.append(foot);
    return card;
  }

  function loadRefreshIcon() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("width", "12");
    svg.setAttribute("height", "12");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("fill", "currentColor");
    path.setAttribute("d", "M8 2.5a5.5 5.5 0 1 0 5.17 3.63.75.75 0 0 1 1.41.5A7 7 0 1 1 8 1a6.97 6.97 0 0 1 4.5 1.64V1.75a.75.75 0 0 1 1.5 0v3a.75.75 0 0 1-.75.75h-3a.75.75 0 0 1 0-1.5h1.3A5.47 5.47 0 0 0 8 2.5Z");
    svg.append(path);
    return svg;
  }

  // The buttons and the card are both rebuilt from the new answer, so the status on the page agrees
  // with the numbers under it.
  async function loadReload(ref, login) {
    if (loadCard) loadCard.dataset.busy = "1";
    await loadFetch(ref, login, true);
    if (loadCard) delete loadCard.dataset.busy;
    loadCardBuild(ref, login);
    if (loadAnchor && loadAnchor.isConnected) loadCardPlace(loadAnchor);
  }

  function loadCardPlace(anchor) {
    const rect = anchor.getBoundingClientRect();
    const card = loadCard;
    card.style.visibility = "hidden";
    card.dataset.open = "1";
    const width = card.offsetWidth;
    const height = card.offsetHeight;
    let left = rect.left + rect.width / 2 - width / 2;
    left = Math.max(10, Math.min(left, window.innerWidth - width - 10));
    const below = rect.bottom + 8;
    const above = rect.top - height - 8;
    const top = below + height < window.innerHeight - 10 ? below : Math.max(10, above);
    card.style.left = `${Math.round(left)}px`;
    card.style.top = `${Math.round(top)}px`;
    card.style.visibility = "";
  }

  function loadCardClose() {
    if (loadCard) delete loadCard.dataset.open;
    loadAnchor = null;
  }

  // A press reads the person if they are not read yet, then opens the card; pressing the same button
  // again closes it.
  async function loadToggle(button) {
    if (loadCard && loadCard.dataset.open && loadAnchor === button) {
      loadCardClose();
      return;
    }
    const ref = { org: button.dataset.org, repo: button.dataset.repo };
    const login = button.dataset.login;
    const entry = loadCache.get(loadKey(ref, login));
    loadAnchor = button;
    if (!entry || !entry.data) await loadFetch(ref, login, Boolean(entry));
    if (loadAnchor !== button) return;
    // The page can rebuild a header while the person is being read and drop the button that was pressed; the card opens at the one that took its place.
    const target = button.isConnected ? button : [...document.querySelectorAll(".gsf-load")].find((other) => other.dataset.gsfKey === button.dataset.gsfKey);
    if (!target) return;
    loadAnchor = target;
    loadCardBuild(ref, login);
    loadCardPlace(target);
  }

  // `drop` also forgets what was read, which only a different token calls for.
  function clearLoad(drop) {
    if (drop) {
      loadCache.clear();
      loadPending.clear();
      loadViewer = null;
      loadMembership.clear();
      loadUnaskedFailed = false;
    }
    loadCardClose();
    document.querySelectorAll(".gsf-load").forEach((el) => el.remove());
    loadShowAssociation();
  }

  document.addEventListener("click", (event) => {
    const target = event.target;
    if (!target || !target.closest) return;
    const button = target.closest(".gsf-load");
    if (button) {
      if (!settings.loadEnabled || button.dataset.static) return;
      event.preventDefault();
      event.stopPropagation();
      loadToggle(button).catch((err) => console.warn("[github-issue-toolkit]", err));
      return;
    }
    if (loadCard && loadCard.dataset.open && !target.closest(".gsf-load-card")) loadCardClose();
  }, true);

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && loadCard && loadCard.dataset.open) loadCardClose();
  });

  // The page moving under the card leaves it pointing at nothing, so it closes. Its own list
  // scrolling is not that, and the capture phase sees both.
  document.addEventListener("scroll", (event) => {
    if (!loadCard || !loadCard.dataset.open) return;
    const target = event.target;
    if (target && target.nodeType === 1 && loadCard.contains(target)) return;
    loadCardClose();
  }, true);

  // ---------------------------------------------------------------------------
  // Profile panel: what a person has done in an organization, at the top of their profile
  // ---------------------------------------------------------------------------

  const PROFILE_MAX_ORGS = 3;
  // Kept for as long as the tab is open, like the contributor reads: "org/login" -> { at, data, error }.
  const profileCache = new Map();
  const profilePending = new Map();
  // The numbers come in three groups, so each reads as part of one question: what they did with pull
  // requests, what they did with issues, and how they take part. A tile is label, key of the answer, what
  // it counts for the tooltip, the terms behind the number, and an optional note for under it.
  // The wording is neutral: it never repeats the person's name or leans on a pronoun, since the profile
  // already says whose it is.
  const PROFILE_GROUPS = [
    ["Pull requests", [
      ["Open", "open", "Pull requests opened by this person that are still open", (l) => `is:pr is:open author:${l}`],
      ["Merged", "merged", "Pull requests opened by this person that were merged", (l) => `is:pr is:merged author:${l}`]
    ]],
    ["Issues", [
      ["Opened", "issues", "Issues opened by this person", (l) => `is:issue author:${l}`],
      ["Assigned", "assignedOpen", "Issues assigned to this person that are still open", (l) => `is:issue is:open assignee:${l}`]
    ]],
    ["Community", [
      ["PRs reviewed", "reviewed", "Pull requests by other people that this person reviewed", (l) => `is:pr reviewed-by:${l} -author:${l}`],
      ["Comments added", "commented", "Issues and pull requests by other people that this person commented on, counted once each however many comments they left", (l) => `commenter:${l} -author:${l}`]
    ]]
  ];

  function profileOrgs() {
    return settings.profileOrgs.split(",").map((s) => s.trim().replace(/^@/, "")).filter(Boolean).slice(0, PROFILE_MAX_ORGS);
  }

  // A person's own profile page, not an organization's: GitHub marks the first with a schema.org Person.
  function profileLogin() {
    const parts = location.pathname.split("/").filter(Boolean);
    if (parts.length !== 1 || LOAD_RESERVED.has(parts[0].toLowerCase())) return null;
    // Only the first page of the profile, the overview: its other tabs, repositories, stars, followers, are lists of their own.
    const tab = new URLSearchParams(location.search).get("tab");
    if (tab && tab !== "overview") return null;
    return document.querySelector("[itemtype=\"http://schema.org/Person\"]") ? parts[0] : null;
  }

  function profileStatus(data) {
    if (data.member) return { key: "member", label: "Member", hint: "A member of the organization" };
    if (!data.merged && !data.issues) return { key: "none", label: "No activity yet", hint: "No merged pull request and no issue opened" };
    if (!data.merged) return { key: "none", label: "No merged PR yet", hint: "Nothing merged yet" };
    if (data.merged >= settings.loadRegular) return { key: "regular", label: "Regular contributor", hint: `${data.merged} merged pull requests` };
    return { key: "returning", label: "Contributor", hint: `${data.merged} merged pull request${data.merged === 1 ? "" : "s"}` };
  }

  function profileUrl(org, terms) {
    return `https://github.com/issues?q=${encodeURIComponent(`org:${org} ${terms}`)}`;
  }

  async function profileFetch(org, login, force) {
    const key = `${org}/${login.toLowerCase()}`;
    const hit = profileCache.get(key);
    if (!force && hit && hit.data) return hit;
    if (!force && profilePending.has(key)) return profilePending.get(key);
    const request = (async () => {
      await null; // see loadFetch: `request` must exist before this body can read it
      let data = null;
      let error = "";
      try {
        const res = await api.runtime.sendMessage({ type: "fetchOrgActivity", ref: { org, login }, force: Boolean(force) });
        data = res && !res.error && typeof res.merged !== "undefined" ? res : null;
        if (!data) error = loadReason(res && !res.error ? { error: "GitHub answered with something this extension could not read." } : res);
      } catch {
        error = loadReason(null);
      }
      const entry = { at: (data && data.at) || Date.now(), data, error };
      profileCache.set(key, entry);
      if (profilePending.get(key) === request) profilePending.delete(key);
      return entry;
    })();
    profilePending.set(key, request);
    return request;
  }

  // The two panels (profile and assignment requests) fold down to their header line. Each kind starts the way the
  // settings say, folded unless told otherwise; the header's arrow or any empty part of it flips it for as long as the tab stays open.
  const panelsCollapsed = { profile: true, assign: true, related: true };

  function panelFoldApply(block) {
    const on = !!panelsCollapsed[block.dataset.kind];
    if (on) block.dataset.collapsed = "1";
    else delete block.dataset.collapsed;
    const arrow = block.querySelector(".gsf-profile-arrow");
    if (!arrow) return;
    arrow.setAttribute("aria-expanded", String(!on));
    arrow.title = on ? "Show this panel" : "Fold this panel";
    arrow.setAttribute("aria-label", arrow.title);
  }

  function panelFold(kind, on) {
    panelsCollapsed[kind] = on;
    document.querySelectorAll(`.gsf-profile-org[data-kind="${kind}"]`).forEach(panelFoldApply);
  }

  // Puts the arrow first in a panel's header and makes the header itself fold it, apart from its links and buttons.
  function panelHead(head, block) {
    const arrow = document.createElement("button");
    arrow.type = "button";
    arrow.className = "gsf-profile-arrow";
    head.prepend(arrow);
    head.addEventListener("click", (event) => {
      const hit = event.target.closest("a, button");
      if (hit && hit !== arrow) return;
      panelFold(block.dataset.kind, !panelsCollapsed[block.dataset.kind]);
    });
    panelFoldApply(block);
  }

  function profileRefreshIcon() {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "gsf-profile-refresh";
    button.title = "Read this person again";
    button.setAttribute("aria-label", "Refresh");
    button.append(loadRefreshIcon());
    return button;
  }

  function profileRender(block, org, login, entry) {
    block.textContent = "";
    block.dataset.state = entry ? (entry.data ? "ready" : "err") : "busy";

    const head = document.createElement("div");
    head.className = "gsf-profile-head";
    const logo = document.createElement("img");
    logo.className = "gsf-profile-logo";
    logo.src = `https://github.com/${encodeURIComponent(org)}.png?size=48`;
    logo.alt = "";
    logo.width = 24;
    logo.height = 24;
    const title = document.createElement("a");
    title.className = "gsf-profile-title";
    title.href = `https://github.com/${org}`;
    title.target = "_blank";
    title.rel = "noopener";
    title.textContent = org;
    const sub = document.createElement("span");
    sub.className = "gsf-profile-sub";
    sub.textContent = "contributions";
    // The words of the header share a baseline, in a line of their own beside the avatar.
    const line = document.createElement("div");
    line.className = "gsf-profile-line";
    head.append(logo, line);
    line.append(title, sub);

    if (entry && entry.data) {
      const status = profileStatus(entry.data);
      const tag = document.createElement("span");
      tag.className = "gsf-profile-tag";
      tag.dataset.status = status.key;
      tag.textContent = status.label;
      tag.title = status.hint;
      line.append(tag);
    }

    const age = document.createElement("span");
    age.className = "gsf-profile-age";
    age.textContent = entry ? (entry.data ? `Read ${loadAgo(entry.at)}` : "Not read") : "Reading...";
    if (entry) {
      const refresh = profileRefreshIcon();
      refresh.addEventListener("click", () => profileLoad(block, org, login, true).catch((err) => console.warn("[github-issue-toolkit]", err)));
      age.append(refresh);
    }
    line.append(age);
    block.append(head);
    panelHead(head, block);

    if (!entry) {
      const wait = document.createElement("div");
      wait.className = "gsf-profile-note";
      wait.textContent = `Looking up ${login} in ${org}`;
      block.append(wait);
      return;
    }
    if (!entry.data) {
      const note = document.createElement("div");
      note.className = "gsf-profile-note";
      note.textContent = entry.error || "This person could not be read.";
      block.append(note);
      return;
    }

    const stats = document.createElement("div");
    stats.className = "gsf-profile-stats";
    for (const [title, tiles] of PROFILE_GROUPS) {
      const group = document.createElement("div");
      group.className = "gsf-profile-group";
      group.style.setProperty("--n", String(tiles.length));
      const heading = document.createElement("div");
      heading.className = "gsf-profile-grouphead";
      heading.textContent = title;
      const row = document.createElement("div");
      row.className = "gsf-profile-tiles";
      for (const [label, key, what, terms, note, noteWhat] of tiles) {
        const value = entry.data[key];
        const tile = document.createElement("a");
        tile.className = "gsf-profile-tile";
        tile.href = profileUrl(org, terms(login));
        tile.target = "_blank";
        tile.rel = "noopener";
        tile.title = `${what}. Opens the matching search on GitHub.`;
        if (!value) tile.dataset.zero = "1";
        const number = document.createElement("span");
        number.className = "gsf-profile-num";
        number.textContent = value === null || value === undefined ? "-" : value.toLocaleString();
        const name = document.createElement("span");
        name.className = "gsf-profile-label";
        name.textContent = label;
        tile.append(number, name);
        // What goes under the number, when it needs saying.
        const text = note ? note(entry.data) : "";
        if (text) {
          const line = document.createElement("span");
          line.className = "gsf-profile-label";
          line.textContent = text;
          if (noteWhat) line.title = noteWhat(entry.data);
          tile.append(line);
        }
        row.append(tile);
      }
      group.append(heading, row);
      stats.append(group);
    }
    block.append(stats);
    profileExtras(block, org, entry.data);
  }

  // Under the numbers: what the person has open right now.
  function profileExtras(block, org, data) {
    if (data.openWork && data.openWork.length) {
      block.append(profileAccordion(`Open pull requests (${(data.open || data.openWork.length).toLocaleString()})`, data.openWork));
    }
    if (data.openIssues && data.openIssues.length) {
      block.append(profileAccordion(`Assigned issues, open (${(data.assignedOpen || data.openIssues.length).toLocaleString()})`, data.openIssues));
    }
  }

  // An accordion, closed at first: what someone has open is a second question, asked by opening it. Opened, it
  // shows up to five rows and the rest are below a scroll.
  function profileAccordion(title, items) {
    const box = document.createElement("details");
    box.className = "gsf-profile-work";
    const heading = document.createElement("summary");
    heading.textContent = title;
    const list = document.createElement("div");
    list.className = "gsf-profile-list";
    for (const item of items) {
      const row = document.createElement("a");
      row.className = "gsf-profile-pr";
      row.href = item.url;
      row.target = "_blank";
      row.rel = "noopener";
      const ref = document.createElement("span");
      ref.className = "gsf-profile-ref";
      ref.textContent = `${item.repo}#${item.number}`;
      const name = document.createElement("span");
      name.className = "gsf-profile-prtitle";
      name.textContent = item.title;
      name.title = item.title;
      row.append(ref, name);
      if (item.draft) {
        const draft = document.createElement("span");
        draft.className = "gsf-profile-draft";
        draft.textContent = "Draft";
        row.append(draft);
      }
      list.append(row);
    }
    box.append(heading, list);
    return box;
  }

  async function profileLoad(block, org, login, force) {
    if (!force) {
      const hit = profileCache.get(`${org}/${login.toLowerCase()}`);
      profileRender(block, org, login, hit && hit.data ? hit : null);
      if (hit && hit.data) return;
    } else {
      profileRender(block, org, login, null);
    }
    const entry = await profileFetch(org, login, force);
    if (block.isConnected) profileRender(block, org, login, entry);
  }

  // One panel for each organization named in the settings, above the profile's own columns, rebuilt when the
  // page moves to another person and taken away when the setting is off or the page is not a profile.
  function scanProfile() {
    const existing = document.querySelector(".gsf-profile");
    const login = settings.profileEnabled ? profileLogin() : null;
    const orgs = login ? profileOrgs() : [];
    if (!login || !orgs.length) {
      if (existing) existing.remove();
      return;
    }
    const wanted = `${login.toLowerCase()}|${orgs.join(",").toLowerCase()}`;
    if (existing && existing.dataset.wanted === wanted && existing.isConnected) return;
    if (existing) existing.remove();
    const anchor = document.querySelector("main > .container-xl") || document.querySelector("main > div");
    if (!anchor) return;
    const host = document.createElement("section");
    host.className = "gsf-profile";
    host.dataset.wanted = wanted;
    for (const org of orgs) {
      const block = document.createElement("div");
      block.className = "gsf-profile-org";
      block.dataset.kind = "profile";
      brandApply(block, org);
      host.append(block);
      profileLoad(block, org, login, false).catch((err) => console.warn("[github-issue-toolkit]", err));
    }
    anchor.before(host);
  }

  function clearProfile(drop) {
    if (drop) {
      profileCache.clear();
      profilePending.clear();
    }
    document.querySelectorAll(".gsf-profile").forEach((el) => el.remove());
  }

  // ---------------------------------------------------------------------------
  // Assignment requests: on an issue that has been assigned, the comments of other people asking to be, to hide
  // as outdated. The box sits at the top of the issue.
  // ---------------------------------------------------------------------------

  const ASSIGN_DEFAULT_WORDS = "assign, work on, working on, take this, take on, pick this, pick up, can i, may i, i'd like to, i would like to, would love to, i'd love to, i want to, let me work, let me take, let me try, let me handle, give it a shot, give it a try, have a go, still available, is this available, start working, volunteer, claim, contribute, interested";
  // A longer comment is discussion, not a request, so it is never offered.
  const ASSIGN_MAX_CHARS = 400;
  const ASSIGN_PREVIEW_CHARS = 240;
  const assignCache = new Map(); // "org/repo#number" -> { at, data, error }
  const assignPending = new Map();
  // Chosen and hidden comments per issue, kept as long as the tab is open: key -> { chosen: Set, hidden: Set, last: [], note }
  const assignState = new Map();

  function assignWordList() {
    const words = String(settings.assignWords || "").split(",").map((w) => w.trim()).filter(Boolean);
    return words.length ? words : ASSIGN_DEFAULT_WORDS.split(",").map((w) => w.trim());
  }

  // A single word matches whatever it starts, so assign finds assigned and assigning; a phrase matches as written.
  function assignRegex() {
    const parts = assignWordList().map((w) => {
      const escaped = w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return /\s/.test(w) ? `\\b${escaped}\\b` : `\\b${escaped}\\w*`;
    });
    return new RegExp(parts.join("|"), "gi");
  }

  function assignKey() {
    const m = ISSUE_PATH.exec(location.pathname);
    return m ? { org: m[1], repo: m[2], number: Number(m[3]), key: `${m[1]}/${m[2]}#${m[3]}` } : null;
  }

  function assignWhen(iso) {
    const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
    if (days < 1) return "today";
    if (days < 31) return `${days} d ago`;
    const months = Math.floor(days / 30.4);
    return months < 12 ? `${months} mo ago` : `${Math.floor(months / 12)} y ago`;
  }

  // The start of a comment, or the stretch around its first match when that is further in, with the words marked.
  function assignPreview(body, regex, max) {
    const text = body.replace(/\s+/g, " ").trim();
    regex.lastIndex = 0;
    const first = regex.exec(text);
    let start = 0;
    if (first && first.index > max - 60) start = Math.max(0, first.index - 60);
    const slice = text.slice(start, start + max);
    const frag = document.createDocumentFragment();
    if (start > 0) frag.append("...");
    let last = 0;
    const re = new RegExp(regex.source, "gi");
    for (let m = re.exec(slice); m; m = re.exec(slice)) {
      if (m[0] === "") { re.lastIndex++; continue; }
      if (m.index > last) frag.append(slice.slice(last, m.index));
      const mark = document.createElement("mark");
      mark.className = "gsf-assign-mark";
      mark.textContent = m[0];
      frag.append(mark);
      last = m.index + m[0].length;
    }
    if (last < slice.length) frag.append(slice.slice(last));
    if (start + max < text.length) frag.append("...");
    return frag;
  }

  async function assignFetch(info, force) {
    const hit = assignCache.get(info.key);
    if (!force && hit && hit.data) return hit;
    if (!force && assignPending.has(info.key)) return assignPending.get(info.key);
    const request = (async () => {
      await null; // see loadFetch
      let data = null;
      let error = "";
      try {
        const res = await api.runtime.sendMessage({ type: "fetchIssueComments", ref: { owner: info.org, repo: info.repo, number: info.number } });
        data = res && !res.error && Array.isArray(res.comments) ? res : null;
        if (!data) error = loadReason(res && !res.error ? { error: "GitHub answered with something this extension could not read." } : res);
      } catch {
        error = loadReason(null);
      }
      const entry = { at: Date.now(), data, error };
      assignCache.set(info.key, entry);
      if (assignPending.get(info.key) === request) assignPending.delete(info.key);
      return entry;
    })();
    assignPending.set(info.key, request);
    return request;
  }

  // Who the comments are from: the assignees' own are shown apart, the viewer's own are left out, and a comment
  // already hidden is not offered again.
  async function assignSplit(data) {
    const viewer = await loadWhoami();
    const assignees = new Set(data.assignees.map((l) => l.toLowerCase()));
    const regex = assignRegex();
    const requests = [];
    const fromAssignees = [];
    for (const comment of data.comments) {
      const who = comment.author.toLowerCase();
      if (assignees.has(who)) {
        if (!comment.hidden) fromAssignees.push(comment);
        continue;
      }
      if (comment.hidden || who === viewer || comment.length > ASSIGN_MAX_CHARS) continue;
      regex.lastIndex = 0;
      if (regex.test(comment.body)) requests.push(comment);
    }
    return { requests, fromAssignees: fromAssignees.reverse(), regex };
  }

  function assignButton(text, handler, className) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = className || "gsf-assign-button";
    button.textContent = text;
    button.addEventListener("click", handler);
    return button;
  }

  function assignAccordion(title, open) {
    const box = document.createElement("details");
    box.className = "gsf-profile-work";
    if (open) box.open = true;
    const summary = document.createElement("summary");
    summary.textContent = title;
    box.append(summary);
    return box;
  }

  async function assignRender(panel, info, entry) {
    panel.textContent = "";
    const data = entry && entry.data;
    if (!data || !data.assignees.length) {
      panel.hidden = true;
      return;
    }
    // Only people with access can comment in a private repository, so nobody there is asking to be let in.
    if (data.isPrivate && !settings.assignPrivate) {
      panel.hidden = true;
      return;
    }
    const { requests, fromAssignees, regex } = await assignSplit(data);
    if (!panel.isConnected) return;
    if (!requests.length && !fromAssignees.length) {
      panel.hidden = true;
      return;
    }
    panel.hidden = false;
    const state = assignState.get(info.key) || { chosen: new Set(requests.map((c) => c.id)), hidden: new Set(), last: [], note: "" };
    assignState.set(info.key, state);
    const hideable = requests.filter((c) => c.canHide && !state.hidden.has(c.id));

    const head = document.createElement("div");
    head.className = "gsf-profile-head";
    // The organization's avatar, as on the profile panel.
    const logo = document.createElement("img");
    logo.className = "gsf-profile-logo";
    logo.src = `https://github.com/${encodeURIComponent(info.org)}.png?size=48`;
    logo.alt = "";
    logo.width = 24;
    logo.height = 24;
    const title = document.createElement("span");
    title.className = "gsf-profile-title";
    title.textContent = "Assignment requests";
    const sub = document.createElement("span");
    sub.className = "gsf-profile-sub";
    sub.textContent = `assigned to ${data.assignees.join(", ")}`;
    const age = document.createElement("span");
    age.className = "gsf-profile-age";
    age.textContent = `Read ${loadAgo(entry.at)}`;
    const refresh = profileRefreshIcon();
    refresh.addEventListener("click", () => assignLoad(panel, info, true).catch((err) => console.warn("[github-issue-toolkit]", err)));
    age.append(refresh);
    const line = document.createElement("div");
    line.className = "gsf-profile-line";
    line.append(title, sub, age);
    head.append(logo, line);
    panel.append(head);
    panelHead(head, panel);

    if (requests.length) {
      const box = assignAccordion(`Comments asking to be assigned (${requests.length})`, true);
      const list = document.createElement("div");
      list.className = "gsf-assign-list";
      for (const comment of requests) {
        const row = document.createElement("label");
        row.className = "gsf-assign-row";
        const hidden = state.hidden.has(comment.id);
        if (hidden) row.dataset.hidden = "1";
        const check = document.createElement("input");
        check.type = "checkbox";
        check.checked = !hidden && state.chosen.has(comment.id);
        check.disabled = hidden || !comment.canHide;
        check.addEventListener("change", () => {
          if (check.checked) state.chosen.add(comment.id);
          else state.chosen.delete(comment.id);
          assignRender(panel, info, entry).catch((err) => console.warn("[github-issue-toolkit]", err));
        });
        const text = document.createElement("div");
        text.className = "gsf-assign-text";
        const meta = document.createElement("div");
        meta.className = "gsf-assign-meta";
        const who = document.createElement("b");
        who.textContent = comment.author || "ghost";
        const when = document.createElement("span");
        when.textContent = assignWhen(comment.createdAt);
        const open = document.createElement("a");
        open.href = comment.url;
        open.textContent = hidden ? "Hidden as outdated" : "Open";
        open.addEventListener("click", (e) => e.stopPropagation());
        meta.append(who, when, open);
        const preview = document.createElement("div");
        preview.className = "gsf-assign-preview";
        preview.append(assignPreview(comment.body, regex, ASSIGN_PREVIEW_CHARS));
        text.append(meta, preview);
        row.append(check, text);
        list.append(row);
      }
      box.append(list);

      const bar = document.createElement("div");
      bar.className = "gsf-assign-bar";
      const actions = document.createElement("div");
      actions.className = "gsf-assign-actions";
      const chosen = hideable.filter((c) => state.chosen.has(c.id));
      const say = (text) => {
        const note = document.createElement("div");
        note.className = "gsf-assign-note";
        note.textContent = text;
        return note;
      };
      if (!hideable.length && !state.hidden.size) {
        actions.append(say("You cannot hide comments in this repository."));
      } else if (state.confirming) {
        actions.append(
          say(`Mark ${chosen.length} comment${chosen.length === 1 ? "" : "s"} as outdated on GitHub?`),
          assignButton("Confirm", () => assignHide(panel, info, entry, state, chosen), "gsf-assign-button gsf-assign-danger"),
          assignButton("Cancel", () => { state.confirming = false; assignRender(panel, info, entry); }, "gsf-assign-button"));
      } else {
        if (hideable.length) {
          // With nothing ticked there is nothing to press, so the bar says what to do instead of offering Hide 0.
          if (chosen.length) {
            actions.append(assignButton(`Hide ${chosen.length} as outdated`, () => {
              state.confirming = true;
              state.note = "";
              assignRender(panel, info, entry);
            }, "gsf-assign-button gsf-assign-primary"));
          } else {
            actions.append(say("Tick the comments to hide as outdated."));
          }
          const spacer = document.createElement("span");
          spacer.className = "gsf-assign-spacer";
          actions.append(spacer,
            assignButton("Select all", () => { hideable.forEach((c) => state.chosen.add(c.id)); assignRender(panel, info, entry); }, "gsf-assign-button gsf-assign-ghost"),
            assignButton("None", () => { state.chosen.clear(); assignRender(panel, info, entry); }, "gsf-assign-button gsf-assign-ghost"));
        }
        if (state.last.length) {
          actions.append(assignButton("Undo", () => assignUndo(panel, info, entry, state), "gsf-assign-button"));
        }
      }
      bar.append(actions);
      if (state.note) bar.append(say(state.note));
      box.append(bar);
      panel.append(box);
    }

    if (fromAssignees.length) {
      const box = assignAccordion(`Comments by the assignee (${fromAssignees.length})`, false);
      const list = document.createElement("div");
      list.className = "gsf-assign-list";
      for (const comment of fromAssignees.slice(0, 20)) {
        const row = document.createElement("a");
        row.className = "gsf-assign-row gsf-assign-plain";
        row.href = comment.url;
        const text = document.createElement("div");
        text.className = "gsf-assign-text";
        const meta = document.createElement("div");
        meta.className = "gsf-assign-meta";
        const who = document.createElement("b");
        who.textContent = comment.author;
        const when = document.createElement("span");
        when.textContent = assignWhen(comment.createdAt);
        meta.append(who, when);
        const preview = document.createElement("div");
        preview.className = "gsf-assign-preview";
        preview.append(assignPreview(comment.body, regex, ASSIGN_PREVIEW_CHARS));
        text.append(meta, preview);
        row.append(text);
        list.append(row);
      }
      box.append(list);
      panel.append(box);
    }

    panel.append(assignWordsBox());
  }

  // Which words are being looked for, read-only, with the way to change them: the extension's settings page.
  function assignWordsBox() {
    const words = assignWordList();
    const box = assignAccordion(`Words searched for (${words.length})`, false);
    const body = document.createElement("div");
    body.className = "gsf-assign-words";
    const list = document.createElement("div");
    list.className = "gsf-assign-wordlist";
    for (const word of words) {
      const tag = document.createElement("span");
      tag.className = "gsf-assign-word";
      tag.textContent = word;
      list.append(tag);
    }
    const note = document.createElement("div");
    note.className = "gsf-assign-note";
    note.append("A comment is offered when it contains one of these. A single word also matches what it starts. ",
      assignButton("Edit the list in the extension settings", () => {
        api.runtime.sendMessage({ type: "openOptions" }).catch(() => {});
      }, "gsf-assign-link"));
    body.append(list, note);
    box.append(body);
    return box;
  }

  // Marks the chosen comments as outdated, after the person confirmed. GitHub shows them collapsed on the next load.
  async function assignHide(panel, info, entry, state, chosen) {
    state.confirming = false;
    state.note = "Hiding...";
    await assignRender(panel, info, entry);
    let res = null;
    try {
      res = await api.runtime.sendMessage({ type: "setCommentsHidden", ids: chosen.map((c) => c.id), hide: true });
    } catch {
      res = null;
    }
    const done = res && res.done ? chosen.filter((c) => res.done[c.id]).map((c) => c.id) : [];
    done.forEach((id) => { state.hidden.add(id); state.chosen.delete(id); });
    state.last = done;
    const failed = chosen.length - done.length;
    state.note = done.length
      ? `Hidden ${done.length} as outdated.${failed ? ` ${failed} could not be hidden: ${res && res.reason ? res.reason : "GitHub refused."}` : ""} Reload the page to see them collapsed.`
      : `Nothing was hidden: ${res && res.error ? loadReason(res) : (res && res.reason) || loadReason(null)}`;
    await assignRender(panel, info, entry);
  }

  async function assignUndo(panel, info, entry, state) {
    const ids = state.last.slice();
    state.note = "Bringing them back...";
    await assignRender(panel, info, entry);
    let res = null;
    try {
      res = await api.runtime.sendMessage({ type: "setCommentsHidden", ids, hide: false });
    } catch {
      res = null;
    }
    const back = res && res.done ? ids.filter((id) => res.done[id]) : [];
    back.forEach((id) => { state.hidden.delete(id); state.chosen.add(id); });
    state.last = ids.filter((id) => !back.includes(id));
    state.note = back.length ? `Brought back ${back.length}. Reload the page to see them again.` : `Nothing was brought back: ${(res && res.reason) || loadReason(res || null)}`;
    await assignRender(panel, info, entry);
  }

  async function assignLoad(panel, info, force) {
    const hit = assignCache.get(info.key);
    if (!force && hit && hit.data) {
      await assignRender(panel, info, hit);
      return;
    }
    const entry = await assignFetch(info, force);
    if (panel.isConnected) await assignRender(panel, info, entry);
  }

  // One panel at the top of an issue, above its description, there only while the setting is on, and only shown when
  // the issue has an assignee and something to show.
  function assignAnchor() {
    const header = document.querySelector("[data-testid=\"issue-header\"]");
    if (header && header.parentElement) return header.parentElement;
    return document.querySelector("[data-testid=\"issue-viewer-issue-container\"]") || document.querySelector("[data-testid=\"issue-viewer-comments-container\"]") || document.querySelector(".js-discussion");
  }

  function scanAssign() {
    const existing = document.querySelector(".gsf-assign");
    const info = settings.assignEnabled ? assignKey() : null;
    if (!info) {
      if (existing) existing.remove();
      return;
    }
    if (existing && existing.dataset.key === info.key && existing.isConnected) {
      // The header can arrive after the panel did; move the panel to it then.
      const anchor = assignAnchor();
      if (anchor && existing.nextElementSibling !== anchor && !existing.contains(anchor)) anchor.before(existing);
      return;
    }
    if (existing) existing.remove();
    // Full width at the very top of the issue, above its title; the conversation is the fallback for a page laid out differently.
    const anchor = assignAnchor();
    if (!anchor) return;
    const panel = document.createElement("section");
    panel.className = "gsf-assign gsf-profile-org";
    panel.dataset.key = info.key;
    panel.dataset.kind = "assign";
    panel.hidden = true;
    brandApply(panel, info.org);
    anchor.before(panel);
    assignLoad(panel, info, false).catch((err) => console.warn("[github-issue-toolkit]", err));
  }

  function clearAssign(drop) {
    if (drop) {
      assignCache.clear();
      assignPending.clear();
    }
    document.querySelectorAll(".gsf-assign").forEach((el) => el.remove());
  }

  // ---------------------------------------------------------------------------
  // Related work: on a pull request, the issues it closes, what its description says it is related to, the other
  // pull requests on the same issues and what mentions it. One panel at the top of the page, like the others.
  // ---------------------------------------------------------------------------

  const relatedCache = new Map(); // "org/repo#number" -> { at, data, error }
  const relatedPending = new Map();
  const RELATED_GROUPS = [
    ["closes", "Closes", true],
    ["related", "Related, from the description", true],
    ["siblings", "Other pull requests on the same issues", true],
    ["mentions", "Named in the description", false],
    ["mentioned", "Mentioned in", false]
  ];

  function relatedKey() {
    const m = PULL_PATH.exec(location.pathname);
    return m ? { org: m[1], repo: m[2], number: Number(m[3]), key: `${m[1]}/${m[2]}#${m[3]}` } : null;
  }

  async function relatedFetch(info, force) {
    const hit = relatedCache.get(info.key);
    if (!force && hit && hit.data) return hit;
    if (!force && relatedPending.has(info.key)) return relatedPending.get(info.key);
    const request = (async () => {
      await null; // see loadFetch
      let data = null;
      let error = "";
      try {
        const res = await api.runtime.sendMessage({ type: "fetchPullRelations", ref: { owner: info.org, repo: info.repo, number: info.number } });
        data = res && !res.error && Array.isArray(res.items) ? res : null;
        if (!data) error = loadReason(res && !res.error ? { error: "GitHub answered with something this extension could not read." } : res);
      } catch {
        error = loadReason(null);
      }
      const entry = { at: Date.now(), data, error };
      relatedCache.set(info.key, entry);
      if (relatedPending.get(info.key) === request) relatedPending.delete(info.key);
      return entry;
    })();
    relatedPending.set(info.key, request);
    return request;
  }

  // "#12" on this repository, "owner/repo#12" on another.
  function relatedRef(item, info) {
    const same = item.owner.toLowerCase() === info.org.toLowerCase() && item.repo.toLowerCase() === info.repo.toLowerCase();
    return same ? `#${item.number}` : `${item.owner}/${item.repo}#${item.number}`;
  }

  function relatedStateOf(item) {
    if (item.type === "pull") {
      if (item.merged) return ["merged", "Merged"];
      if (item.state === "CLOSED") return ["closed", "Closed"];
      return item.draft ? ["draft", "Draft"] : ["open", "Open"];
    }
    return item.state === "CLOSED" ? ["closed", "Closed"] : ["open", "Open"];
  }

  function relatedRow(item, info) {
    const row = document.createElement("a");
    row.className = "gsf-related-row";
    row.href = item.url;
    row.title = item.title;
    const [state, label] = relatedStateOf(item);
    const chip = document.createElement("span");
    chip.className = "gsf-related-state";
    chip.dataset.state = state;
    chip.textContent = label;
    const kind = document.createElement("span");
    kind.className = "gsf-related-kind";
    kind.textContent = item.type === "pull" ? "PR" : "Issue";
    const ref = document.createElement("span");
    ref.className = "gsf-related-ref";
    ref.textContent = relatedRef(item, info);
    const title = document.createElement("span");
    title.className = "gsf-related-title";
    title.textContent = item.title;
    row.append(chip, kind, ref, title);
    const note = item.group === "siblings" && item.viaNumber ? `on ${item.viaRepo.toLowerCase() === `${info.org}/${info.repo}`.toLowerCase() ? "#" : `${item.viaRepo}#`}${item.viaNumber}` : (item.group === "closes" ? "" : item.word);
    if (note) {
      const word = document.createElement("span");
      word.className = "gsf-related-word";
      word.textContent = note;
      row.append(word);
    }
    return row;
  }

  // What the header says while the panel is folded: the issue it closes, and how much else there is.
  function relatedSummary(items, info) {
    const frag = document.createDocumentFragment();
    const closes = items.filter((i) => i.group === "closes");
    const lead = closes[0] || items.find((i) => i.type === "issue" && i.group !== "siblings" && i.group !== "mentioned");
    if (lead) {
      const word = document.createElement("span");
      word.className = "gsf-profile-sub";
      word.textContent = closes[0] ? "closes" : "relates to";
      const link = document.createElement("a");
      link.className = "gsf-related-lead";
      link.href = lead.url;
      link.target = "_blank";
      link.rel = "noopener";
      link.title = lead.title;
      link.textContent = `${relatedRef(lead, info)} ${lead.title}`;
      frag.append(word, link);
    }
    const parts = [];
    const more = closes.length - (closes[0] ? 1 : 0);
    if (more > 0) parts.push(`${more} more to close`);
    const pulls = items.filter((i) => i.type === "pull").length;
    const issues = items.filter((i) => i.type === "issue").length;
    if (issues > (lead && lead.type === "issue" ? 1 : 0) + Math.max(0, more)) parts.push(`${issues} issue${issues === 1 ? "" : "s"}`);
    if (pulls) parts.push(`${pulls} pull request${pulls === 1 ? "" : "s"}`);
    if (parts.length) {
      const sub = document.createElement("span");
      sub.className = "gsf-profile-sub";
      sub.textContent = lead ? `(${parts.join(", ")})` : parts.join(", ");
      frag.append(sub);
    }
    return frag;
  }

  async function relatedRender(panel, info, entry) {
    panel.textContent = "";
    panel.dataset.state = entry && entry.data ? "ready" : (entry ? "err" : "busy");
    const data = entry && entry.data;
    if (!data || !data.items.length) {
      panel.hidden = true;
      return;
    }
    panel.hidden = false;

    const head = document.createElement("div");
    head.className = "gsf-profile-head";
    const logo = document.createElement("img");
    logo.className = "gsf-profile-logo";
    logo.src = `https://github.com/${encodeURIComponent(info.org)}.png?size=48`;
    logo.alt = "";
    logo.width = 24;
    logo.height = 24;
    const title = document.createElement("span");
    title.className = "gsf-profile-title";
    title.textContent = "Related work";
    const age = document.createElement("span");
    age.className = "gsf-profile-age";
    age.textContent = `Read ${loadAgo(entry.at)}`;
    const refresh = profileRefreshIcon();
    refresh.addEventListener("click", () => relatedLoad(panel, info, true).catch((err) => console.warn("[github-issue-toolkit]", err)));
    age.append(refresh);
    const line = document.createElement("div");
    line.className = "gsf-profile-line";
    line.append(title, relatedSummary(data.items, info), age);
    head.append(logo, line);
    panel.append(head);
    panelHead(head, panel);

    for (const [group, label, open] of RELATED_GROUPS) {
      const items = data.items.filter((i) => i.group === group);
      if (!items.length) continue;
      const box = assignAccordion(`${label} (${items.length})`, open);
      const list = document.createElement("div");
      list.className = "gsf-related-list";
      for (const item of items) list.append(relatedRow(item, info));
      box.append(list);
      panel.append(box);
    }
  }

  async function relatedLoad(panel, info, force) {
    const hit = relatedCache.get(info.key);
    if (!force && hit && hit.data) {
      await relatedRender(panel, info, hit);
      return;
    }
    const entry = await relatedFetch(info, force);
    if (panel.isConnected) await relatedRender(panel, info, entry);
  }

  // Full width above the pull request's header, the way the issue's box sits above its title.
  function relatedAnchor() {
    return document.querySelector("#diff-comparison-viewer-container") || document.querySelector("#partial-discussion-header");
  }

  function scanRelated() {
    const existing = document.querySelector(".gsf-related");
    const info = settings.relatedEnabled ? relatedKey() : null;
    if (!info) {
      if (existing) existing.remove();
      return;
    }
    if (existing && existing.dataset.key === info.key && existing.isConnected) {
      const anchor = relatedAnchor();
      if (anchor && existing.nextElementSibling !== anchor && !existing.contains(anchor)) anchor.before(existing);
      return;
    }
    if (existing) existing.remove();
    const anchor = relatedAnchor();
    if (!anchor) return;
    const panel = document.createElement("section");
    panel.className = "gsf-related gsf-profile-org";
    panel.dataset.key = info.key;
    panel.dataset.kind = "related";
    panel.hidden = true;
    brandApply(panel, info.org);
    anchor.before(panel);
    relatedLoad(panel, info, false).catch((err) => console.warn("[github-issue-toolkit]", err));
  }

  function clearRelated(drop) {
    if (drop) {
      relatedCache.clear();
      relatedPending.clear();
    }
    document.querySelectorAll(".gsf-related").forEach((el) => el.remove());
  }

  // ---------------------------------------------------------------------------
  // Epic kanban: the sub-issues of an issue shown as a board
  // ---------------------------------------------------------------------------

  const SUB_ISSUES_LIST = '[data-testid*="sub-issues-issue-container"]';
  const STATE_ICONS = {
    open: ["M8 9.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z", "M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Z"],
    closed: ["M11.28 6.78a.75.75 0 0 0-1.06-1.06L7.25 8.69 5.78 7.22a.75.75 0 0 0-1.06 1.06l2 2a.75.75 0 0 0 1.06 0l3.5-3.5Z", "M16 8A8 8 0 1 1 0 8a8 8 0 0 1 16 0Zm-1.5 0a6.5 6.5 0 1 0-13 0 6.5 6.5 0 0 0 13 0Z"]
  };
  const GROUP_BUILTINS = [
    { id: "state", label: "State" },
    { id: "type", label: "Type" },
    { id: "assignee", label: "Assignee" }
  ];
  const SORT_BUILTINS = [
    { id: "number", label: "Issue number" },
    { id: "created", label: "Creation date" },
    { id: "title", label: "Title" },
    { id: "state", label: "State" },
    { id: "type", label: "Type" },
    { id: "assignee", label: "Assignee" }
  ];
  // A short option list keeps its empty columns, because a stage nothing sits in is worth seeing;
  // a long one would push the board off screen, so only the columns that hold something are drawn.
  const EMPTY_COLUMN_LIMIT = 10;

  // `filterValue` is a column key, so "" is a real value (the items with nothing) and "*" means every value.
  // `hideClosed` takes the finished sub-issues off the board whatever the columns are made of.
  let kanban = { on: false, groupBy: "", sortBy: "number", sortDir: "asc", filterBy: "", filterValue: "*", hideClosed: false };
  const epicCache = new Map(); // "owner/repo#n" -> { at, items, total, fields, fieldDefs }
  const epicPending = new Set();
  let barParts = null;
  let boardRoot = null;
  let boardEpicKey = null;
  let boardSignature = null;
  let noteTimer = null;
  let dragKey = null;
  const moving = new Set();

  // The sub-issues list of the issue page we are on, if GitHub has rendered one.
  function epicList() {
    if (!refFromPath(location.pathname)) return null;
    return document.querySelector(SUB_ISSUES_LIST);
  }

  function saveKanbanView() {
    api.storage.local.set({ kanban: { ...kanban } });
  }

  // Keeping only one dimension's value is enough to answer "show me just S1": the columns still say the rest.
  function matchesFilter(item) {
    if (kanban.hideClosed && item.state === "CLOSED") return false;
    if (!kanban.filterBy || kanban.filterValue === "*") return true;
    const bucket = bucketOf(item, kanban.filterBy);
    return (bucket ? bucket.key : "") === kanban.filterValue;
  }

  // The values that dimension actually holds, in column order, each with how many issues carry it.
  function filterValueChoices(data) {
    if (!kanban.filterBy) return [];
    const columns = columnsOf(data.items, kanban.filterBy, data.fieldDefs).filter((column) => column.items.length);
    return [{ id: "*", label: "Any value" }, ...columns.map((column) => ({ id: column.key, label: `${column.label} (${column.items.length})` }))];
  }

  function valueOf(item, field) {
    const name = String(field).toLowerCase();
    return item.values.find((v) => v.field.toLowerCase() === name) || null;
  }

  // The fields the loaded sub-issues carry, with the id and option list of the single-select ones, taken
  // once from the fetched payload: a board grouped by a field keeps its columns and stays droppable even
  // after the last card holding a value for it is dragged into the "No field" column.
  function fieldDefsOf(items) {
    const defs = new Map();
    for (const item of items) {
      for (const v of item.values) {
        const key = v.field.toLowerCase();
        const def = defs.get(key) || { name: v.field, fieldId: null, options: [] };
        if (!def.fieldId && v.fieldId) def.fieldId = v.fieldId;
        if (!def.options.length && v.options && v.options.length) def.options = v.options;
        defs.set(key, def);
      }
    }
    return defs;
  }

  // Everything the loaded sub-issues can be grouped or ordered by: the fields they carry, in the order the
  // settings list them so the field you care about comes first, then the ones GitHub gives every issue.
  function fieldChoices(data) {
    const configured = (data.fields || []).map((f) => f.toLowerCase());
    const found = new Map();
    for (const [key, def] of data.fieldDefs || []) found.set(key, def.name);
    for (const item of data.items) {
      for (const v of item.values) if (!found.has(v.field.toLowerCase())) found.set(v.field.toLowerCase(), v.field);
    }
    // An issue can carry several labels matching one `label:` entry, so those entries cannot form columns.
    const names = [...found.entries()]
      .filter(([key]) => !key.startsWith("label:"))
      .sort((a, b) => {
        const ia = configured.indexOf(a[0]);
        const ib = configured.indexOf(b[0]);
        if (ia !== ib) return (ia < 0 ? configured.length : ia) - (ib < 0 ? configured.length : ib);
        return a[1].localeCompare(b[1]);
      })
      .map(([, name]) => name);
    return names.map((name) => ({ id: `field:${name}`, label: name }));
  }

  function groupChoices(data) {
    return [...fieldChoices(data), ...GROUP_BUILTINS];
  }

  function sortChoices(data) {
    return [...SORT_BUILTINS, ...fieldChoices(data)];
  }

  // The column an item belongs to, or null when it has no value for the grouping.
  function bucketOf(item, groupBy) {
    if (groupBy === "state") {
      const closed = item.state === "CLOSED";
      return { key: closed ? "closed" : "open", label: closed ? "Closed" : "Open", color: closed ? "PURPLE" : "GREEN" };
    }
    if (groupBy === "type") {
      return item.type ? { key: `type:${item.type}`, label: item.type, color: item.typeColor || "GRAY" } : null;
    }
    if (groupBy === "assignee") {
      const who = item.assignees[0];
      return who ? { key: `user:${who.login}`, label: who.login, color: "GRAY" } : null;
    }
    const value = valueOf(item, groupBy.slice(6));
    return value ? { key: `value:${value.value}`, label: value.value, color: value.color || "GRAY" } : null;
  }

  function emptyLabel(groupBy) {
    if (groupBy === "assignee") return "Unassigned";
    if (groupBy === "type") return "No type";
    return `No ${groupBy.startsWith("field:") ? groupBy.slice(6) : groupBy}`;
  }

  // Columns in the order the organization defined the field's options, so a board grouped by a stage reads
  // left to right the way the stage does. Without an option list there is nothing to follow but the labels.
  function columnsOf(items, groupBy, fieldDefs) {
    const columns = new Map();
    const none = { key: "", label: emptyLabel(groupBy), color: "GRAY", items: [] };
    const order = [];
    let trimEmpty = false;
    const seed = (column) => {
      order.push(column.key);
      columns.set(column.key, column);
    };
    if (groupBy === "state") {
      seed({ key: "open", label: "Open", color: "GREEN", state: "OPEN", items: [] });
      seed({ key: "closed", label: "Closed", color: "PURPLE", state: "CLOSED", items: [] });
    } else if (groupBy.startsWith("field:")) {
      const name = groupBy.slice(6);
      const def = fieldDefs ? fieldDefs.get(name.toLowerCase()) : null;
      const defined = def && def.options.length ? def : items.map((item) => valueOf(item, name)).find((v) => v && v.options && v.options.length);
      const options = defined ? defined.options : [];
      none.fieldId = defined ? defined.fieldId : null;
      none.options = options;
      // Every option gets a column carrying the ids a drop needs, whatever the length of the list; whether
      // the empty ones are drawn is decided below.
      for (const option of options) {
        seed({ key: `value:${option.name}`, label: option.name, color: option.color || "GRAY", fieldId: none.fieldId, optionId: option.id, options, items: [] });
      }
      trimEmpty = options.length > EMPTY_COLUMN_LIMIT;
    }
    for (const item of items) {
      const bucket = bucketOf(item, groupBy);
      if (!bucket) {
        none.items.push(item);
        continue;
      }
      if (!columns.has(bucket.key)) columns.set(bucket.key, { ...bucket, items: [] });
      columns.get(bucket.key).items.push(item);
    }
    let list = [...columns.values()];
    if (trimEmpty) list = list.filter((column) => column.items.length);
    if (order.length) {
      const rank = (column) => (order.indexOf(column.key) < 0 ? order.length : order.indexOf(column.key));
      list.sort((a, b) => rank(a) - rank(b));
    } else {
      list.sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
    }
    if (none.items.length) list.push(none);
    return list;
  }

  // What to order by within a column. `missing` keeps the items without a value at the bottom in both
  // directions, and the comparison stays inside one type because every item is measured on the same key.
  function sortKeyOf(item, sortBy) {
    if (sortBy === "number") return { value: item.number };
    if (sortBy === "created") return { value: new Date(item.createdAt).getTime() || 0 };
    if (sortBy === "title") return { value: item.title.toLowerCase() };
    if (sortBy === "state") return { value: item.state === "CLOSED" ? 1 : 0 };
    if (sortBy === "type") return item.type ? { value: item.type.toLowerCase() } : { value: "", missing: true };
    if (sortBy === "assignee") return item.assignees[0] ? { value: item.assignees[0].login.toLowerCase() } : { value: "", missing: true };
    const value = valueOf(item, sortBy.slice(6));
    if (!value) return { value: "", missing: true };
    if (value.options && value.options.length) {
      const index = value.options.findIndex((o) => o.name === value.value);
      return { value: index < 0 ? value.options.length : index };
    }
    if (value.kind === "number") return { value: Number(value.value) || 0 };
    if (value.kind === "date") return { value: new Date(value.value).getTime() || 0 };
    return { value: value.value.toLowerCase() };
  }

  function sortItems(items, sortBy, sortDir) {
    return items.sort((a, b) => {
      const ka = sortKeyOf(a, sortBy);
      const kb = sortKeyOf(b, sortBy);
      if (Boolean(ka.missing) !== Boolean(kb.missing)) return ka.missing ? 1 : -1;
      let order = ka.value < kb.value ? -1 : ka.value > kb.value ? 1 : a.number - b.number;
      return sortDir === "desc" ? -order : order;
    });
  }

  // A column can take a dropped card when the move is one GitHub can be asked to make: the state of an
  // issue, or a single-select field whose options carry their ids. Everything else is read-only.
  function canDrop(column, groupBy) {
    if (!settings.kanbanDrag) return false;
    if (groupBy === "state") return Boolean(column.state);
    return Boolean(column.fieldId) && Boolean(column.optionId || column.key === "");
  }

  function moveOf(item, groupBy, column) {
    if (groupBy === "state") return { kind: "state", issueId: item.id, state: column.state, stateReason: item.closedReason || null };
    return { kind: "field", issueId: item.id, fieldId: column.fieldId, optionId: column.optionId || null };
  }

  // The same move applied to the copy the board holds, so the card lands in its new column right away.
  function applyMove(item, groupBy, column) {
    if (groupBy === "state") {
      // Reopening remembers how the issue had been closed, so closing it again keeps a "not planned".
      if (item.state === "CLOSED" && item.stateReason) item.closedReason = item.stateReason;
      item.state = column.state;
      item.stateReason = column.state === "CLOSED" ? item.closedReason || "COMPLETED" : null;
      return;
    }
    const name = groupBy.slice(6);
    const current = valueOf(item, name);
    if (!column.optionId) {
      item.values = item.values.filter((v) => v !== current);
      return;
    }
    if (current) {
      current.value = column.label;
      current.color = column.color;
      return;
    }
    item.values.push({ field: name, value: column.label, color: column.color, kind: "singleselect", options: column.options || null, fieldId: column.fieldId });
  }

  async function moveCard(key, column, groupBy) {
    const epic = refFromPath(location.pathname);
    const data = epic && epicCache.get(epic.key);
    const item = data && data.items.find((candidate) => candidate.key === key);
    if (!item || moving.has(key)) return;
    const from = bucketOf(item, groupBy);
    if ((from ? from.key : "") === column.key) return;

    const before = { state: item.state, stateReason: item.stateReason, closedReason: item.closedReason || null, values: item.values.map((v) => ({ ...v })) };
    applyMove(item, groupBy, column);
    moving.add(key);
    setBoardNote(`Moving #${item.number} to ${column.label}...`, false);
    redrawBoard();

    let response;
    try {
      response = await api.runtime.sendMessage({ type: "moveIssue", move: moveOf(item, groupBy, column) });
    } catch (err) {
      response = { error: err && err.message ? err.message : String(err) };
    }
    moving.delete(key);
    if (!response || response.error) {
      Object.assign(item, before);
      setBoardNote(response && response.error === "NO_TOKEN"
        ? "Add a GitHub token in the extension settings to move cards."
        : `Could not move #${item.number}: ${response ? response.error : "unknown error"}`, true);
      redrawBoard();
      return;
    }
    setBoardNote(`#${item.number} moved to ${column.label}.`, false);
  }

  function stateIcon(item) {
    const closed = item.state === "CLOSED";
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", "gsf-kanban-state");
    svg.dataset.state = closed ? (item.stateReason === "NOT_PLANNED" ? "skipped" : "closed") : "open";
    for (const d of STATE_ICONS[closed ? "closed" : "open"]) {
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", d);
      svg.appendChild(path);
    }
    return svg;
  }

  function kanbanBadge(text, color, title, extraClass) {
    const badge = document.createElement("span");
    badge.className = `gsf-badge${extraClass ? ` ${extraClass}` : ""}`;
    badge.dataset.gsfColor = color || "GRAY";
    badge.textContent = text;
    if (title) badge.title = title;
    return badge;
  }

  function kanbanCard(item, data, groupBy, movable) {
    const card = document.createElement("a");
    card.className = "gsf-kanban-card";
    card.href = item.url || `/${item.owner}/${item.repo}/issues/${item.number}`;
    card.dataset.closed = String(item.state === "CLOSED");
    if (movable && item.id) {
      // An anchor drags its own link by default, so the card says what it carries instead.
      card.draggable = true;
      card.addEventListener("dragstart", (e) => {
        dragKey = item.key;
        card.classList.add("gsf-dragging");
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", item.key);
        e.stopPropagation();
      });
      card.addEventListener("dragend", () => {
        dragKey = null;
        card.classList.remove("gsf-dragging");
        if (boardRoot) boardRoot.querySelectorAll(".gsf-over").forEach((el) => el.classList.remove("gsf-over"));
      });
    }

    const head = document.createElement("span");
    head.className = "gsf-kanban-card-head";
    head.appendChild(stateIcon(item));
    const ref = document.createElement("span");
    ref.className = "gsf-kanban-ref";
    const repo = currentRepo();
    const sameRepo = repo && repo.owner === item.owner && repo.repo === item.repo;
    ref.textContent = sameRepo ? `#${item.number}` : `${item.key}`;
    head.appendChild(ref);
    if (item.assignees.length) {
      const who = document.createElement("span");
      who.className = "gsf-kanban-assignees";
      for (const assignee of item.assignees) {
        if (!assignee.avatarUrl) continue;
        const avatar = document.createElement("img");
        avatar.className = "gsf-kanban-avatar";
        avatar.src = assignee.avatarUrl;
        avatar.alt = "";
        avatar.title = assignee.login;
        avatar.loading = "lazy";
        who.appendChild(avatar);
      }
      if (who.childElementCount) head.appendChild(who);
    }
    card.appendChild(head);

    const title = document.createElement("span");
    title.className = "gsf-kanban-title";
    title.textContent = item.title;
    card.appendChild(title);

    // The column already says what the grouping field holds, so the badges repeat the other fields only.
    const grouped = groupBy.startsWith("field:") ? groupBy.slice(6).toLowerCase() : "";
    const badges = document.createElement("span");
    badges.className = "gsf-kanban-badges";
    for (const name of data.fields || []) {
      if (settings.skipShownFields && name.toLowerCase() === grouped) continue;
      for (const value of item.values.filter((v) => v.field.toLowerCase() === name.toLowerCase())) {
        badges.appendChild(kanbanBadge(value.value, value.color, badgeTitle(value)));
      }
    }
    if (item.type && groupBy !== "type") badges.appendChild(kanbanBadge(item.type, item.typeColor || "GRAY", `Type: ${item.type}`));
    const age = settings.ageEnabled ? ageOf(item.createdAt) : null;
    if (age) badges.appendChild(kanbanBadge(age.text, age.color, age.title, "gsf-age"));
    if (badges.childElementCount) card.appendChild(badges);
    return card;
  }

  function kanbanColumn(column, data, groupBy, movable) {
    const col = document.createElement("section");
    col.className = "gsf-kanban-col";
    if (canDrop(column, groupBy)) {
      col.addEventListener("dragover", (e) => {
        if (!dragKey) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        col.classList.add("gsf-over");
      });
      col.addEventListener("dragleave", (e) => {
        if (!col.contains(e.relatedTarget)) col.classList.remove("gsf-over");
      });
      col.addEventListener("drop", (e) => {
        e.preventDefault();
        e.stopPropagation();
        col.classList.remove("gsf-over");
        const key = dragKey || e.dataTransfer.getData("text/plain");
        dragKey = null;
        if (key) moveCard(key, column, groupBy).catch((err) => console.warn("[github-issue-toolkit]", err));
      });
    }

    const head = document.createElement("header");
    head.className = "gsf-kanban-col-head";
    const dot = document.createElement("span");
    dot.className = "gsf-kanban-dot";
    dot.dataset.gsfColor = column.color || "GRAY";
    const name = document.createElement("span");
    name.className = "gsf-kanban-col-name";
    name.textContent = column.label;
    name.title = column.label;
    const count = document.createElement("span");
    count.className = "gsf-kanban-count";
    count.textContent = String(column.items.length);
    head.append(dot, name, count);
    col.appendChild(head);

    const cards = document.createElement("div");
    cards.className = "gsf-kanban-cards";
    for (const item of column.items) cards.appendChild(kanbanCard(item, data, groupBy, movable));
    col.appendChild(cards);
    return col;
  }

  function setBarStatus(message) {
    if (!barParts) return;
    barParts.status.textContent = message || "";
  }

  // What a move is doing, or why it did not happen. An error stays until the next one; progress fades.
  function setBoardNote(message, isError) {
    if (!barParts) return;
    const { note } = barParts;
    note.textContent = message || "";
    note.dataset.error = String(Boolean(isError));
    clearTimeout(noteTimer);
    if (message && !isError) noteTimer = setTimeout(() => { note.textContent = ""; }, 5000);
  }

  function redrawBoard() {
    boardSignature = null;
    syncKanban();
  }

  function fillSelect(select, choices, selected) {
    select.textContent = "";
    for (const choice of choices) {
      const option = document.createElement("option");
      option.value = choice.id;
      option.textContent = choice.label;
      select.appendChild(option);
    }
    select.value = selected;
  }

  function buildBar() {
    const root = document.createElement("div");
    root.className = "gsf-kanban-bar";

    const toggle = document.createElement("div");
    toggle.className = "gsf-kanban-toggle";
    toggle.setAttribute("role", "group");
    toggle.setAttribute("aria-label", "Sub-issues view");
    const views = {};
    for (const [view, label] of [["list", "List"], ["board", "Kanban"]]) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.addEventListener("click", () => {
        if (kanban.on === (view === "board")) return;
        kanban.on = view === "board";
        saveKanbanView();
        boardSignature = null;
        schedule();
      });
      views[view] = button;
      toggle.appendChild(button);
    }
    root.appendChild(toggle);

    const controls = document.createElement("div");
    controls.className = "gsf-kanban-controls";
    const group = document.createElement("select");
    const sort = document.createElement("select");
    const filter = document.createElement("select");
    const filterValue = document.createElement("select");
    filterValue.setAttribute("aria-label", "Filter value");
    for (const [select, label, key] of [[group, "Columns", "groupBy"], [sort, "Sort", "sortBy"]]) {
      const wrap = document.createElement("label");
      wrap.className = "gsf-kanban-field";
      const text = document.createElement("span");
      text.textContent = label;
      select.className = "gsf-kanban-select";
      // GitHub's keyboard shortcuts must not fire while the select has focus.
      select.addEventListener("keydown", (e) => e.stopPropagation());
      select.addEventListener("change", () => {
        kanban[key] = select.value;
        saveKanbanView();
        boardSignature = null;
        schedule();
      });
      wrap.append(text, select);
      controls.appendChild(wrap);
    }
    const dir = document.createElement("button");
    dir.type = "button";
    dir.className = "gsf-kanban-dir";
    dir.addEventListener("click", () => {
      kanban.sortDir = kanban.sortDir === "desc" ? "asc" : "desc";
      saveKanbanView();
      boardSignature = null;
      schedule();
    });
    controls.appendChild(dir);

    const filterWrap = document.createElement("label");
    filterWrap.className = "gsf-kanban-field";
    const filterText = document.createElement("span");
    filterText.textContent = "Filter";
    filterWrap.append(filterText, filter, filterValue);
    for (const [select, key] of [[filter, "filterBy"], [filterValue, "filterValue"]]) {
      select.className = "gsf-kanban-select";
      select.addEventListener("keydown", (e) => e.stopPropagation());
      select.addEventListener("change", () => {
        kanban[key] = select.value;
        // A new dimension starts unfiltered rather than on a value it may not have.
        if (key === "filterBy") kanban.filterValue = "*";
        saveKanbanView();
        boardSignature = null;
        schedule();
      });
    }
    controls.appendChild(filterWrap);

    const hideWrap = document.createElement("label");
    hideWrap.className = "gsf-kanban-field gsf-kanban-check";
    const hideClosed = document.createElement("input");
    hideClosed.type = "checkbox";
    hideClosed.addEventListener("keydown", (e) => e.stopPropagation());
    hideClosed.addEventListener("change", () => {
      kanban.hideClosed = hideClosed.checked;
      saveKanbanView();
      boardSignature = null;
      schedule();
    });
    const hideText = document.createElement("span");
    hideText.textContent = "Hide closed";
    hideWrap.append(hideClosed, hideText);
    controls.appendChild(hideWrap);
    root.appendChild(controls);

    const note = document.createElement("span");
    note.className = "gsf-kanban-note";
    root.appendChild(note);

    const hint = document.createElement("span");
    hint.className = "gsf-kanban-hint";
    root.appendChild(hint);

    const status = document.createElement("span");
    status.className = "gsf-kanban-status";
    root.appendChild(status);

    barParts = { root, views, group, sort, dir, filter, filterValue, hideClosed, status, note, hint, controls };
    return root;
  }

  function syncBar(list, data) {
    if (!barParts) buildBar();
    const { root, views, group, sort, dir, filter, filterValue, hideClosed, controls } = barParts;
    if (!root.isConnected || root.nextElementSibling !== list) list.before(root);
    views.list.dataset.active = String(!kanban.on);
    views.board.dataset.active = String(kanban.on);
    views.list.setAttribute("aria-pressed", String(!kanban.on));
    views.board.setAttribute("aria-pressed", String(kanban.on));
    if (!kanban.on) barParts.hint.textContent = "";
    controls.hidden = !kanban.on || (!data && !group.options.length);
    dir.textContent = kanban.sortDir === "desc" ? "↓" : "↑";
    dir.title = kanban.sortDir === "desc" ? "Descending, click for ascending" : "Ascending, click for descending";
    dir.setAttribute("aria-label", dir.title);
    hideClosed.checked = kanban.hideClosed === true;
    if (!kanban.on || !data || !data.items.length) return;
    const groups = groupChoices(data);
    const sorts = sortChoices(data);
    if (!groups.some((c) => c.id === kanban.groupBy)) kanban.groupBy = groups.length ? groups[0].id : "state";
    if (!sorts.some((c) => c.id === kanban.sortBy)) kanban.sortBy = "number";
    fillSelect(group, groups, kanban.groupBy);
    fillSelect(sort, sorts, kanban.sortBy);

    const dimensions = [{ id: "", label: "No filter" }, ...groups];
    if (!dimensions.some((choice) => choice.id === kanban.filterBy)) kanban.filterBy = "";
    fillSelect(filter, dimensions, kanban.filterBy);
    const values = filterValueChoices(data);
    if (!values.some((choice) => choice.id === kanban.filterValue)) kanban.filterValue = "*";
    fillSelect(filterValue, values, kanban.filterValue);
    filterValue.hidden = !kanban.filterBy;
  }

  function boardBody() {
    if (!boardRoot) {
      boardRoot = document.createElement("div");
      boardRoot.className = "gsf-kanban";
    }
    boardRoot.textContent = "";
    return boardRoot;
  }

  function showBoardMessage(list, message) {
    const root = boardBody();
    const note = document.createElement("p");
    note.className = "gsf-kanban-message";
    note.textContent = message;
    root.appendChild(note);
    if (!root.isConnected || root.previousElementSibling !== list) list.after(root);
  }

  function renderBoard(list, epic, data) {
    syncBar(list, data);
    const signature = [epic.key, data.at, kanban.groupBy, kanban.sortBy, kanban.sortDir, kanban.filterBy, kanban.filterValue, kanban.hideClosed,
      settings.ageEnabled, settings.ageUnit, settings.ageWarnDays, settings.skipShownFields].join("|");
    if (boardRoot && boardRoot.isConnected && boardRoot.previousElementSibling === list && boardSignature === signature) return;
    boardSignature = signature;

    boardBody();
    const items = data.error ? [] : data.items.filter(matchesFilter);
    if (data.error || !data.items.length || !items.length) {
      barParts.hint.textContent = "";
      const filtered = kanban.filterBy && kanban.filterValue !== "*";
      showBoardMessage(list, data.error
        || (!data.items.length ? "This issue has no sub-issues yet."
          : filtered ? "No sub-issue matches the filter." : "Every sub-issue is closed."));
      setBarStatus(data.items.length ? `0 of ${data.items.length} sub-issues` : "");
      return;
    }
    const root = boardRoot;
    const columns = columnsOf(items, kanban.groupBy, data.fieldDefs);
    const movable = columns.some((column) => canDrop(column, kanban.groupBy));
    barParts.hint.textContent = movable || !settings.kanbanDrag
      ? ""
      : "Cards move between columns when the columns come from a single-select field or from the issue state.";
    for (const column of columns) {
      sortItems(column.items, kanban.sortBy, kanban.sortDir);
      root.appendChild(kanbanColumn(column, data, kanban.groupBy, movable));
    }
    if (!root.isConnected || root.previousElementSibling !== list) list.after(root);
    const loaded = data.items.length;
    setBarStatus(items.length < loaded || data.total > loaded
      ? `${items.length} of ${Math.max(loaded, data.total)} sub-issues`
      : `${loaded} sub-issue${loaded === 1 ? "" : "s"}`);
  }

  async function loadEpic(list, epic) {
    if (epicPending.has(epic.key)) return;
    epicPending.add(epic.key);
    setBarStatus("Loading sub-issues...");
    if (!boardRoot || !boardRoot.isConnected || !boardRoot.childElementCount) showBoardMessage(list, "Loading sub-issues...");
    let response;
    try {
      response = await api.runtime.sendMessage({ type: "fetchEpic", issue: { owner: epic.owner, repo: epic.repo, number: epic.number } });
    } catch (err) {
      response = { error: err && err.message ? err.message : String(err) };
    } finally {
      epicPending.delete(epic.key);
    }
    if (!response || response.error) {
      const message = response && response.error === "NO_TOKEN"
        ? "Add a GitHub token in the extension settings to show the board."
        : `Could not load the sub-issues: ${response ? response.error : "unknown error"}`;
      epicCache.set(epic.key, { at: Date.now(), items: [], total: 0, fields: [], fieldDefs: new Map(), error: message });
      boardSignature = null;
      schedule();
      return;
    }
    const items = response.items || [];
    pruneEpicCache(epic.key);
    epicCache.set(epic.key, { at: Date.now(), items, total: response.total || 0, fields: response.fields || [], fieldDefs: fieldDefsOf(items) });
    boardSignature = null;
    schedule();
  }

  // Entries past their time are dropped whenever a fresh one comes in, so a long-lived tab that visited many
  // epics does not keep every one of their sub-issue lists. The epic being drawn is kept until it is replaced.
  function pruneEpicCache(keep) {
    const now = Date.now();
    for (const [key, entry] of epicCache) {
      if (key !== keep && now - entry.at >= CACHE_TTL_MS) epicCache.delete(key);
    }
  }

  function removeBoard(list) {
    if (list) list.classList.remove("gsf-kanban-hidden");
    if (boardRoot && boardRoot.isConnected) boardRoot.remove();
    boardSignature = null;
  }

  // Put the view toggle above the sub-issues list, and swap the list for the board when it is on.
  function syncKanban() {
    const list = epicList();
    const epic = list ? refFromPath(location.pathname) : null;
    if (!settings.kanbanEnabled || !epic) {
      if (barParts && barParts.root.isConnected) barParts.root.remove();
      removeBoard(list || document.querySelector(SUB_ISSUES_LIST));
      return;
    }
    if (!kanban.on) {
      syncBar(list, null);
      removeBoard(list);
      return;
    }
    list.classList.add("gsf-kanban-hidden");
    if (boardEpicKey !== epic.key) {
      // Another epic: the previous board and the choices its fields offered must not linger while this one loads.
      boardEpicKey = epic.key;
      boardSignature = null;
      if (boardRoot) boardBody();
      if (barParts) for (const select of [barParts.group, barParts.sort, barParts.filter, barParts.filterValue]) select.textContent = "";
    }
    const hit = epicCache.get(epic.key);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) renderBoard(list, epic, hit);
    else {
      syncBar(list, null);
      loadEpic(list, epic).catch((err) => console.warn("[github-issue-toolkit]", err));
    }
  }

  // ---------------------------------------------------------------------------
  // Issue sidebar: a button that hides the metadata column
  // ---------------------------------------------------------------------------

  // The metadata column of the issue page, and the flex row holding it next to the issue itself.
  const SIDEBAR_COLUMN = '[data-testid="issue-viewer-metadata-container"]';
  const CHEVRON_RIGHT = "M6.22 3.22a.75.75 0 0 1 1.06 0l4.25 4.25a.75.75 0 0 1 0 1.06l-4.25 4.25a.751.751 0 0 1-1.042-.018.751.751 0 0 1-.018-1.042L9.94 8 6.22 4.28a.75.75 0 0 1 0-1.06Z";
  const CHEVRON_LEFT = "M9.78 12.78a.75.75 0 0 1-1.06 0L4.47 8.53a.75.75 0 0 1 0-1.06l4.25-4.25a.751.751 0 0 1 1.042.018.751.751 0 0 1 .018 1.042L6.06 8l3.72 3.72a.75.75 0 0 1 0 1.06Z";

  let sidebarCollapsed = false;
  let railParts = null;
  // Whether the row holding the issue and its sidebar lays them side by side, measured once per row element
  // and again after a resize or a remount: getComputedStyle forces a layout flush, and scan runs often.
  let sidebarLayout = { row: null, wide: false };
  let sidebarLayoutStale = true;

  function sidebarSideBySide(row) {
    if (sidebarLayoutStale || sidebarLayout.row !== row || !railParts || !railParts.rail.isConnected) {
      const style = getComputedStyle(row);
      sidebarLayout = { row, wide: style.display === "flex" && style.flexDirection === "row" };
      sidebarLayoutStale = false;
    }
    return sidebarLayout.wide;
  }

  function chevronIcon(collapsed) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", "gsf-sidebar-chevron");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", collapsed ? CHEVRON_LEFT : CHEVRON_RIGHT);
    svg.appendChild(path);
    return svg;
  }

  function buildRail() {
    const rail = document.createElement("div");
    rail.className = "gsf-sidebar-rail";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "gsf-sidebar-toggle";
    button.addEventListener("click", () => {
      sidebarCollapsed = !sidebarCollapsed;
      api.storage.local.set({ sidebarCollapsed });
      syncSidebar();
    });
    rail.appendChild(button);
    railParts = { rail, button };
    return rail;
  }

  function renderRail(sidebar) {
    const { button } = railParts;
    button.textContent = "";
    button.appendChild(chevronIcon(sidebarCollapsed));
    button.title = sidebarCollapsed ? "Show the issue sidebar" : "Hide the issue sidebar";
    button.setAttribute("aria-label", button.title);
    button.setAttribute("aria-expanded", String(!sidebarCollapsed));
    sidebar.classList.toggle("gsf-sidebar-hidden", sidebarCollapsed);
  }

  function unmountRail(sidebar) {
    if (railParts && railParts.rail.isConnected) railParts.rail.remove();
    if (sidebar) sidebar.classList.remove("gsf-sidebar-hidden");
  }

  // The button lives in a rail of its own between the issue and the sidebar, so it stays in the same place
  // whether the sidebar is there or not. Only the wide layout has the two side by side; stacked, it is skipped.
  function syncSidebar() {
    const sidebar = refFromPath(location.pathname) ? document.querySelector(SIDEBAR_COLUMN) : null;
    if (!settings.sidebarToggle || !sidebar || !sidebar.parentElement) {
      unmountRail(sidebar || document.querySelector(SIDEBAR_COLUMN));
      return;
    }
    if (!sidebarSideBySide(sidebar.parentElement)) {
      unmountRail(sidebar);
      return;
    }
    if (!railParts) buildRail();
    if (railParts.rail.nextElementSibling !== sidebar) sidebar.parentElement.insertBefore(railParts.rail, sidebar);
    renderRail(sidebar);
  }

  // GitHub's own Projects section of the sidebar is hidden by a class on the root element and a stylesheet rule,
  // so it stays hidden however often GitHub re-renders the sidebar, and on the first paint rather than after a scan.
  function syncProjectsSection() {
    document.documentElement.classList.toggle("gsf-hide-projects", settings.hideProjectsSection);
  }

  // ---------------------------------------------------------------------------
  // Pinned issues panel
  // ---------------------------------------------------------------------------

  let panel = null;
  let panelParts = null;
  let panelStatusTimer = null;
  let lastHref = null;
  let headerButton = null;

  const PIN_ICON = "M11.294.984l3.722 3.722a1.75 1.75 0 0 1-.504 2.826l-1.327.613a3.089 3.089 0 0 0-1.707 2.084l-.584 2.454c-.317 1.332-1.972 1.8-2.94.832L5.75 11.311 1.78 15.28a.749.749 0 1 1-1.06-1.06l3.969-3.97-2.204-2.204c-.968-.968-.5-2.623.832-2.94l2.454-.584a3.08 3.08 0 0 0 2.084-1.707l.613-1.327a1.75 1.75 0 0 1 2.826-.504ZM6.283 9.723l2.732 2.731a.25.25 0 0 0 .42-.119l.584-2.454a4.586 4.586 0 0 1 2.537-3.098l1.328-.613a.25.25 0 0 0 .072-.404l-3.722-3.722a.25.25 0 0 0-.404.072l-.613 1.328a4.584 4.584 0 0 1-3.098 2.537l-2.454.584a.25.25 0 0 0-.119.42l2.731 2.732Z";

  function pinIcon() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("width", "16");
    svg.setAttribute("height", "16");
    svg.setAttribute("fill", "currentColor");
    svg.setAttribute("aria-hidden", "true");
    svg.classList.add("octicon", "octicon-pin");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", PIN_ICON);
    svg.appendChild(path);
    return svg;
  }

  // Panel content is useful on project views and issue pages; the header button is shown everywhere the header is.
  function panelWanted() {
    return PROJECT_PATH.test(location.pathname) || ISSUE_PATH.test(location.pathname);
  }

  // GitHub's global header: put our button among the action icons, right before the notifications bell.
  // Class names change between GitHub's header variants, so this is structural: find the bell *button*
  // (never a breadcrumb or page-title link that also points at /notifications), or fall back to the user menu.
  function isBellButton(el) {
    if (!el || el.closest('[class*="Breadcrumb"], nav[aria-label*="readcrumb"], h1, h2')) return false;
    if (el.tagName === "NOTIFICATION-INDICATOR" || el.id === "AppHeader-notifications-button") return true;
    const cls = String(el.className);
    return /IconButton|appHeaderButton|AppHeader-button|Button--iconOnly/.test(cls) || Boolean(el.querySelector("svg.octicon-bell, svg.octicon-inbox"));
  }

  function findHeaderSlot() {
    for (const header of document.querySelectorAll("header")) {
      const candidates = [...header.querySelectorAll('notification-indicator, #AppHeader-notifications-button, a[href^="/notifications"], [data-testid*="notification"]')];
      const bell = candidates.find(isBellButton) || null;
      let ref = bell;
      if (!ref) {
        // No bell on this page (the notifications page hides it): sit before the user menu instead.
        ref = header.querySelector('[class*="GlobalNavUserMenu"], .AppHeader-user, button[aria-label*="user navigation" i], [data-login]');
        if (!ref) continue;
      }
      while (ref.parentElement && ref.parentElement !== header && ref.parentElement.children.length === 1) ref = ref.parentElement;
      let twin = bell && bell.tagName === "A" ? bell : header.querySelector('a[href="/pulls"], a[href="/issues"], #AppHeader-notifications-button');
      if (twin && twin.closest('[class*="Breadcrumb"], nav')) twin = null;
      return { header, ref, twin };
    }
    return null;
  }

  function mountHeaderButton() {
    if (headerButton && headerButton.isConnected) return true;
    const slot = findHeaderSlot();
    if (!slot) return false;
    if (!headerButton) {
      headerButton = document.createElement("button");
      headerButton.type = "button";
      headerButton.setAttribute("aria-label", "Pinned issues");
      headerButton.title = "Pinned issues";
      headerButton.appendChild(pinIcon());
      const count = document.createElement("span");
      count.className = "gsf-pins-count";
      headerButton.appendChild(count);
      headerButton.addEventListener("click", (e) => {
        e.stopPropagation();
        setCollapsed(!pinsCollapsed);
      });
    }
    const twinClasses = slot.twin
      ? [...slot.twin.classList].filter((c) => !/hasIndicator|unread|selected|gsf-/.test(c)).join(" ")
      : "AppHeader-button Button--iconOnly Button--secondary Button--medium Button";
    headerButton.className = `gsf-pins-header-btn ${twinClasses}`;
    slot.ref.parentElement.insertBefore(headerButton, slot.ref);
    updateHeaderButton();
    return true;
  }

  function flagHeaderButton(message) {
    if (!headerButton) return;
    headerButton.classList.add("gsf-has-error");
    headerButton.title = message ? `Pinned issues. ${message}` : "Pinned issues";
  }

  function updateHeaderButton() {
    if (!headerButton) return;
    const count = headerButton.querySelector(".gsf-pins-count");
    count.textContent = pins.length ? String(pins.length) : "";
    count.hidden = !pins.length;
    headerButton.setAttribute("aria-expanded", pinsCollapsed ? "false" : "true");
    headerButton.classList.toggle("gsf-open", !pinsCollapsed);
  }

  function positionBox() {
    if (!panelParts) return;
    const { box } = panelParts;
    if (headerButton && headerButton.isConnected) {
      const r = headerButton.getBoundingClientRect();
      const width = box.offsetWidth || 320;
      const left = Math.min(Math.max(8, Math.round(r.right - width)), Math.max(8, window.innerWidth - width - 8));
      box.style.top = `${Math.round(r.bottom + 8)}px`;
      box.style.left = `${left}px`;
      box.style.right = "auto";
    } else {
      box.style.top = "";
      box.style.left = "";
      box.style.right = "";
    }
  }

  function buildPanel() {
    const root = document.createElement("aside");
    root.className = "gsf-pins";
    root.setAttribute("aria-label", "Pinned issues");

    const pill = document.createElement("button");
    pill.type = "button";
    pill.className = "gsf-pins-pill";
    pill.title = "Pinned issues";
    pill.setAttribute("aria-label", "Pinned issues");
    pill.appendChild(pinIcon());
    const pillCount = document.createElement("span");
    pillCount.className = "gsf-pins-count";
    pill.appendChild(pillCount);
    pill.addEventListener("click", (e) => { e.stopPropagation(); setCollapsed(false); });

    const box = document.createElement("div");
    box.className = "gsf-pins-box";

    const head = document.createElement("div");
    head.className = "gsf-pins-head";
    const heading = document.createElement("span");
    heading.className = "gsf-pins-title";
    heading.textContent = "Pinned issues";
    const collapse = document.createElement("button");
    collapse.type = "button";
    collapse.className = "gsf-pins-icon";
    collapse.title = "Close";
    collapse.setAttribute("aria-label", "Close pinned issues");
    collapse.textContent = "×";
    collapse.addEventListener("click", () => setCollapsed(true));
    head.append(heading, collapse);

    const current = document.createElement("div");
    current.className = "gsf-pins-current";

    const list = document.createElement("ul");
    list.className = "gsf-pins-list";

    const form = document.createElement("form");
    form.className = "gsf-pins-form";
    const input = document.createElement("input");
    input.type = "text";
    input.placeholder = "Issue URL or owner/repo#123";
    input.setAttribute("aria-label", "Issue to pin");
    input.spellcheck = false;
    input.autocomplete = "off";
    const add = document.createElement("button");
    add.type = "submit";
    add.textContent = "Pin";
    form.append(input, add);
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const ref = parseIssueInput(input.value, currentRepo());
      if (!ref) {
        setPanelStatus("Enter an issue URL or owner/repo#number.", false);
        return;
      }
      input.value = "";
      await pinIssue(ref);
    });
    // GitHub's keyboard shortcuts must not fire while typing here; Escape still closes the panel.
    for (const type of ["keydown", "keyup", "keypress"]) input.addEventListener(type, (e) => e.stopPropagation());
    input.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); setCollapsed(true); } });

    const status = document.createElement("div");
    status.className = "gsf-pins-status";
    status.setAttribute("role", "status");

    box.append(head, current, list, form, status);
    box.addEventListener("click", (e) => e.stopPropagation());
    root.append(pill, box);
    document.documentElement.appendChild(root);
    panel = root;
    panelParts = { pill, pillCount, box, current, list, input, status };

    // Behave like a GitHub overlay: click outside or Escape closes it.
    document.addEventListener("click", (e) => {
      if (pinsCollapsed || !panel || panel.hidden) return;
      if (box.contains(e.target) || (headerButton && headerButton.contains(e.target))) return;
      setCollapsed(true);
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !pinsCollapsed && panel && !panel.hidden && !e.defaultPrevented) setCollapsed(true);
    });
    window.addEventListener("resize", positionBox);
  }

  function setCollapsed(collapsed) {
    pinsCollapsed = collapsed;
    renderPanel();
  }

  function setPanelStatus(message, ok, withOptionsButton) {
    if (!panelParts) return;
    const { status } = panelParts;
    status.textContent = "";
    status.className = `gsf-pins-status ${ok ? "ok" : "err"}`;
    const text = document.createElement("span");
    text.textContent = message;
    status.appendChild(text);
    if (withOptionsButton) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = "Open options";
      btn.addEventListener("click", () => api.runtime.sendMessage({ type: "openOptions" }));
      status.appendChild(btn);
    }
    clearTimeout(panelStatusTimer);
    if (ok) panelStatusTimer = setTimeout(() => { status.textContent = ""; status.className = "gsf-pins-status"; }, 4000);
  }

  function pinIndex(key) {
    return pins.findIndex((p) => p.key === key);
  }

  async function savePins() {
    await api.storage.local.set({ pins });
    renderPanel();
  }

  async function pinIssue(ref) {
    if (pinIndex(ref.key) !== -1) {
      setPanelStatus(`${ref.key} is already pinned.`, false);
      return;
    }
    const pin = { key: ref.key, owner: ref.owner, repo: ref.repo, number: ref.number, title: titleFromPage(ref), type: null, typeColor: null };
    pins.push(pin);
    await savePins();
    let res;
    try {
      res = await api.runtime.sendMessage({ type: "fetchIssueMeta", issue: { owner: ref.owner, repo: ref.repo, number: ref.number } });
    } catch (err) {
      res = { error: err && err.message ? err.message : String(err) };
    }
    if (res && res.issue) {
      // Saving above fired storage.onChanged in this tab too, which replaced `pins` with a fresh copy:
      // update the entry that is in the array now, not the object created before the save.
      const saved = pins[pinIndex(ref.key)] || pin;
      saved.title = res.issue.title || saved.title;
      saved.type = res.issue.type;
      saved.typeColor = res.issue.typeColor;
      saved.state = res.issue.state;
      await savePins();
      setPanelStatus(`Pinned ${ref.key}.`, true);
    } else if (res && res.error === "NO_TOKEN") {
      setPanelStatus(pin.title
        ? "Pinned. Add a GitHub token in the options to load the issue type and to link issues."
        : "Pinned without title: add a GitHub token in the options to load issue details.", false, true);
    } else {
      setPanelStatus(res && res.error ? res.error : "Could not load the issue.", false);
    }
  }

  async function unpin(key) {
    const i = pinIndex(key);
    if (i === -1) return;
    pins.splice(i, 1);
    await savePins();
  }

  async function copyRef(pin) {
    const text = pin.key;
    try {
      await navigator.clipboard.writeText(text);
      setPanelStatus(`Copied ${text}.`, true);
    } catch {
      setPanelStatus(`Could not copy. Reference: ${text}`, false);
    }
  }

  async function linkCurrentTo(pin, replaceParent) {
    const child = currentIssue();
    if (!child) {
      setPanelStatus("Open an issue first, then link it.", false);
      return;
    }
    if (child.key === pin.key) {
      setPanelStatus("An issue cannot be its own sub-issue.", false);
      return;
    }
    setPanelStatus(`Linking ${child.key} to ${pin.key}...`, true);
    let res;
    try {
      res = await api.runtime.sendMessage({
        type: "linkSubIssue",
        parent: { owner: pin.owner, repo: pin.repo, number: pin.number },
        child: { owner: child.owner, repo: child.repo, number: child.number },
        replaceParent: Boolean(replaceParent)
      });
    } catch (err) {
      res = { error: err && err.message ? err.message : String(err) };
    }
    if (res && res.ok) {
      setPanelStatus(`${res.child} is now a sub-issue of ${res.parent}. Reload the page to see it.`, true);
      return;
    }
    if (res && res.error === "HAS_PARENT") {
      if (res.parent === pin.key) {
        setPanelStatus(`${child.key} is already a sub-issue of ${pin.key}.`, true);
        return;
      }
      const ok = window.confirm(`${child.key} already has parent ${res.parent}.\nMove it under ${pin.key} instead?`);
      if (ok) await linkCurrentTo(pin, true);
      else setPanelStatus("Kept the existing parent.", false);
      return;
    }
    if (res && res.error === "NO_TOKEN") {
      setPanelStatus("Add a GitHub token in the options to link issues.", false, true);
      return;
    }
    setPanelStatus(res && res.error ? `${res.error} Linking needs a token with write access to the issue's repository.` : "Linking failed.", false);
  }

  function typeBadge(pin) {
    if (!pin.type) return null;
    const el = document.createElement("span");
    el.className = "gsf-badge gsf-pin-type";
    el.dataset.gsfColor = pin.typeColor || "GRAY";
    el.textContent = pin.type;
    return el;
  }

  function renderPanel() {
    if (!panel || !panelParts) return;
    const { pillCount, current, list } = panelParts;
    panel.dataset.collapsed = pinsCollapsed ? "true" : "false";
    panel.dataset.inHeader = headerButton && headerButton.isConnected ? "true" : "false";
    pillCount.textContent = pins.length ? String(pins.length) : "";
    pillCount.hidden = !pins.length;
    updateHeaderButton();
    if (pinsCollapsed) return;
    positionBox();

    const cur = currentIssue();
    current.textContent = "";
    if (cur) {
      const label = document.createElement("span");
      label.className = "gsf-pins-current-label";
      label.textContent = "Current: ";
      const code = document.createElement("code");
      code.textContent = cur.key;
      current.append(label, code);
      if (pinIndex(cur.key) === -1) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = "Pin it";
        btn.title = "Pin the issue you are looking at";
        btn.addEventListener("click", () => pinIssue(cur));
        current.appendChild(btn);
      }
    } else {
      const hint = document.createElement("span");
      hint.className = "gsf-pins-current-label";
      hint.textContent = PROJECT_PATH.test(location.pathname)
        ? "Open an item to link it to a pinned epic."
        : "Open an issue to link it to a pinned epic.";
      current.appendChild(hint);
    }

    list.textContent = "";
    if (!pins.length) {
      const empty = document.createElement("li");
      empty.className = "gsf-pins-empty";
      empty.textContent = "No pinned issues yet. Pin the epics you link to most often.";
      list.appendChild(empty);
    }
    for (const pin of pins) {
      const li = document.createElement("li");
      li.className = "gsf-pin";
      if (pin.state === "CLOSED") li.dataset.closed = "true";

      const main = document.createElement("div");
      main.className = "gsf-pin-main";
      const type = typeBadge(pin);
      if (type) main.appendChild(type);
      const link = document.createElement("a");
      link.className = "gsf-pin-title";
      link.href = `https://github.com/${pin.owner}/${pin.repo}/issues/${pin.number}`;
      link.target = "_blank";
      link.rel = "noopener";
      link.textContent = pin.title || pin.key;
      link.title = `${pin.key}${pin.title ? ` – ${pin.title}` : ""}`;
      main.appendChild(link);

      const meta = document.createElement("div");
      meta.className = "gsf-pin-meta";
      const ref = document.createElement("span");
      ref.className = "gsf-pin-ref";
      ref.textContent = pin.key;
      meta.appendChild(ref);

      const actions = document.createElement("div");
      actions.className = "gsf-pin-actions";
      const linkBtn = document.createElement("button");
      linkBtn.type = "button";
      linkBtn.className = "gsf-pin-link";
      linkBtn.textContent = "Link";
      linkBtn.title = cur
        ? `Make ${cur.key} a sub-issue of ${pin.key}`
        : "Open an issue to link it as a sub-issue of this one";
      linkBtn.disabled = !cur || cur.key === pin.key;
      linkBtn.addEventListener("click", () => linkCurrentTo(pin, false));
      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.textContent = "Copy";
      copyBtn.title = `Copy ${pin.key} to the clipboard`;
      copyBtn.addEventListener("click", () => copyRef(pin));
      const unpinBtn = document.createElement("button");
      unpinBtn.type = "button";
      unpinBtn.className = "gsf-pins-icon";
      unpinBtn.textContent = "×";
      unpinBtn.title = `Unpin ${pin.key}`;
      unpinBtn.setAttribute("aria-label", `Unpin ${pin.key}`);
      unpinBtn.addEventListener("click", () => unpin(pin.key));
      actions.append(linkBtn, copyBtn, unpinBtn);
      meta.appendChild(actions);

      li.append(main, meta);
      list.appendChild(li);
    }
  }

  // Show, hide or refresh the panel when the page or the open item changes (GitHub navigates without reloads).
  function syncPanel() {
    if (!settings.pinsEnabled) {
      if (headerButton && headerButton.isConnected) headerButton.remove();
      if (panel) panel.hidden = true;
      return;
    }
    const inHeader = mountHeaderButton();
    const wanted = inHeader || panelWanted();
    if (wanted && !panel) buildPanel();
    if (!panel) return;
    panel.hidden = !wanted;
    if (!wanted) return;
    const href = location.href;
    if (href !== lastHref) {
      lastHref = href;
      renderPanel();
    } else if (panel.dataset.inHeader !== String(inHeader)) {
      renderPanel();
    }
  }

  // ---------------------------------------------------------------------------
  // Wiring
  // ---------------------------------------------------------------------------

  function schedule() {
    if (scheduled) return;
    scheduled = setTimeout(() => scan().catch((err) => console.warn("[github-issue-toolkit]", err)), 250);
  }

  // Everything this extension adds to the page, so its own mutations never schedule another scan.
  const OURS = ["gsf-badge", "gsf-badges", "gsf-notice", "gsf-pins", "gsf-pins-header-btn", "gsf-kanban", "gsf-kanban-bar", "gsf-sidebar-rail", "gsf-load", "gsf-load-card", "gsf-progress", "gsf-profile", "gsf-assign", "gsf-related"];
  const OURS_SELECTOR = OURS.map((name) => `.${name}`).join(", ");

  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (m.target && m.target.closest && m.target.closest(OURS_SELECTOR)) continue;
      let ours = true;
      for (const n of m.addedNodes) {
        if (!(n.nodeType === 1 && n.classList && OURS.some((name) => n.classList.contains(name)))) { ours = false; break; }
      }
      if (ours && m.addedNodes.length) continue;
      schedule();
      return;
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener("popstate", schedule);
  window.addEventListener("resize", () => {
    sidebarLayoutStale = true;
    schedule();
  });

  api.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.token || changes.fields || changes.ageEnabled || changes.ageUnit || changes.ageWarnDays || changes.skipShownFields || changes.prAssociation || changes.prFork || changes.prSize || changes.prMergeState) {
      if (changes.ageWarnDays) settings.ageWarnDays = Number.isFinite(Number(changes.ageWarnDays.newValue)) ? Number(changes.ageWarnDays.newValue) : 90;
      if (changes.skipShownFields) settings.skipShownFields = changes.skipShownFields.newValue !== false;
      if (changes.prAssociation) settings.prAssociation = changes.prAssociation.newValue !== false;
      if (changes.prFork) settings.prFork = changes.prFork.newValue === true;
      if (changes.prSize) settings.prSize = changes.prSize.newValue === true;
      if (changes.prMergeState) settings.prMergeState = changes.prMergeState.newValue === true;
      if (changes.ageEnabled) settings.ageEnabled = changes.ageEnabled.newValue === true;
      if (changes.ageUnit) settings.ageUnit = changes.ageUnit.newValue || "months";
      clearBadges();
      if (changes.token) {
        clearLoad(true);
        clearProfile(true);
        clearAssign(true);
        clearRelated(true);
      }
      schedule();
    }
    if (changes.progressEnabled || changes.progressScopeField || changes.progressDoneField || changes.progressDoneValue) {
      if (changes.progressEnabled) settings.progressEnabled = changes.progressEnabled.newValue === true;
      if (changes.progressScopeField) settings.progressScopeField = String(changes.progressScopeField.newValue || "").trim();
      if (changes.progressDoneField) settings.progressDoneField = String(changes.progressDoneField.newValue || "").trim();
      if (changes.progressDoneValue) settings.progressDoneValue = String(changes.progressDoneValue.newValue || "").trim();
      clearProgress();
      schedule();
    }
    if (changes.loadEnabled || changes.loadAuto || changes.loadNew || changes.loadMembersMode || changes.loadLimit || changes.loadRegular) {
      if (changes.loadMembersMode) loadModeApply(changes.loadMembersMode.newValue);
      if (changes.loadEnabled) settings.loadEnabled = changes.loadEnabled.newValue === true;
      if (changes.loadAuto) settings.loadAuto = changes.loadAuto.newValue === true;
      if (changes.loadNew) settings.loadNew = changes.loadNew.newValue !== false;
      if (changes.loadLimit) settings.loadLimit = Math.max(0, Number(changes.loadLimit.newValue) || 0);
      if (changes.loadRegular) settings.loadRegular = Math.max(1, Number(changes.loadRegular.newValue) || 5);
      // Switching it off takes the buttons away but keeps what was read, so switching it on again costs nothing.
      if (changes.loadEnabled && !settings.loadEnabled) clearLoad(false);
      else loadRepaintAll();
      schedule();
    }
    if (changes.profileEnabled || changes.profileOrgs) {
      if (changes.profileEnabled) settings.profileEnabled = changes.profileEnabled.newValue === true;
      if (changes.profileOrgs) settings.profileOrgs = String(changes.profileOrgs.newValue || "");
      clearProfile(false);
      schedule();
    }
    if (changes.assignEnabled || changes.assignWords || changes.assignPrivate) {
      if (changes.assignPrivate) settings.assignPrivate = changes.assignPrivate.newValue === true;
      if (changes.assignEnabled) settings.assignEnabled = changes.assignEnabled.newValue === true;
      if (changes.assignWords) settings.assignWords = String(changes.assignWords.newValue || "");
      clearAssign(false);
      schedule();
    }
    if (changes.relatedEnabled) {
      settings.relatedEnabled = changes.relatedEnabled.newValue !== false;
      clearRelated(false);
      schedule();
    }
    if (changes.relatedFolded) {
      settings.relatedFolded = changes.relatedFolded.newValue !== false;
      panelFold("related", settings.relatedFolded);
    }
    if (changes.sidebarToggle || changes.sidebarCollapsed) {
      if (changes.sidebarToggle) settings.sidebarToggle = changes.sidebarToggle.newValue !== false;
      if (changes.sidebarCollapsed) sidebarCollapsed = changes.sidebarCollapsed.newValue === true;
      syncSidebar();
    }
    if (changes.hideProjectsSection) {
      settings.hideProjectsSection = changes.hideProjectsSection.newValue === true;
      syncProjectsSection();
    }
    if (changes.kanbanEnabled || changes.kanbanDrag) {
      if (changes.kanbanEnabled) settings.kanbanEnabled = changes.kanbanEnabled.newValue !== false;
      if (changes.kanbanDrag) settings.kanbanDrag = changes.kanbanDrag.newValue !== false;
      boardSignature = null;
      schedule();
    }
    if (changes.profileFolded) {
      settings.profileFolded = changes.profileFolded.newValue !== false;
      panelFold("profile", settings.profileFolded);
    }
    if (changes.assignFolded) {
      settings.assignFolded = changes.assignFolded.newValue !== false;
      panelFold("assign", settings.assignFolded);
    }
    if (changes.kanban) {
      kanban = { ...kanban, ...(changes.kanban.newValue || {}) };
      boardSignature = null;
      schedule();
    }
    if (changes.pinsEnabled) {
      settings.pinsEnabled = changes.pinsEnabled.newValue !== false;
      lastHref = null;
      syncPanel();
    }
    if (changes.pins) {
      pins = Array.isArray(changes.pins.newValue) ? changes.pins.newValue : [];
      lastHref = null;
      syncPanel();
    }
  });

  api.storage.local.get(["ageEnabled", "ageUnit", "ageWarnDays", "pinsEnabled", "skipShownFields", "prAssociation", "prFork", "prSize", "prMergeState", "pins", "kanbanEnabled", "kanbanDrag", "kanban", "sidebarToggle", "sidebarCollapsed", "hideProjectsSection", "loadEnabled", "loadAuto", "loadNew", "loadMembersMode", "profileEnabled", "profileOrgs", "assignEnabled", "assignWords", "loadLimit", "loadRegular", "progressEnabled", "progressScopeField", "progressDoneField", "progressDoneValue", "profileFolded", "assignFolded", "assignPrivate", "relatedEnabled", "relatedFolded"]).then((stored) => {
    settings.ageWarnDays = Number.isFinite(Number(stored.ageWarnDays)) && stored.ageWarnDays !== undefined ? Number(stored.ageWarnDays) : 90;
    settings.skipShownFields = stored.skipShownFields !== false;
    settings.prAssociation = stored.prAssociation !== false;
    settings.prFork = stored.prFork === true;
    settings.prSize = stored.prSize === true;
    settings.prMergeState = stored.prMergeState === true;
    settings.ageEnabled = stored.ageEnabled === true;
    settings.ageUnit = stored.ageUnit || "months";
    settings.pinsEnabled = stored.pinsEnabled !== false;
    settings.kanbanEnabled = stored.kanbanEnabled !== false;
    settings.kanbanDrag = stored.kanbanDrag !== false;
    settings.sidebarToggle = stored.sidebarToggle !== false;
    settings.loadEnabled = stored.loadEnabled === true;
    settings.loadAuto = stored.loadAuto === true;
    settings.loadNew = stored.loadNew !== false;
    settings.profileEnabled = stored.profileEnabled === true;
    settings.profileOrgs = String(stored.profileOrgs || "");
    settings.assignEnabled = stored.assignEnabled === true;
    settings.assignWords = String(stored.assignWords || "");
    loadModeApply(stored.loadMembersMode);
    settings.loadRegular = Number.isFinite(Number(stored.loadRegular)) && stored.loadRegular !== undefined ? Math.max(1, Number(stored.loadRegular)) : 5;
    settings.loadLimit = Number.isFinite(Number(stored.loadLimit)) && stored.loadLimit !== undefined ? Math.max(0, Number(stored.loadLimit)) : 1;
    sidebarCollapsed = stored.sidebarCollapsed === true;
    settings.hideProjectsSection = stored.hideProjectsSection === true;
    settings.progressEnabled = stored.progressEnabled === true;
    settings.progressScopeField = String(stored.progressScopeField || "").trim();
    settings.progressDoneField = String(stored.progressDoneField || "").trim();
    settings.progressDoneValue = String(stored.progressDoneValue || "").trim();
    syncProjectsSection();
    kanban = { ...kanban, ...(stored.kanban || {}) };
    settings.profileFolded = stored.profileFolded !== false;
    settings.assignFolded = stored.assignFolded !== false;
    settings.assignPrivate = stored.assignPrivate === true;
    settings.relatedEnabled = stored.relatedEnabled !== false;
    settings.relatedFolded = stored.relatedFolded !== false;
    panelsCollapsed.profile = settings.profileFolded;
    panelsCollapsed.assign = settings.assignFolded;
    panelsCollapsed.related = settings.relatedFolded;
    pins = Array.isArray(stored.pins) ? stored.pins : [];
    lastHref = null;
    schedule();
  }).catch(() => schedule());
})();
