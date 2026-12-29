# GitHub Issue Toolkit

[Documentation site](https://milospaunovic.github.io/github-issue-toolkit/) · [Releases](https://github.com/MilosPaunovic/github-issue-toolkit/releases) · [Changelog](CHANGELOG.md) · [Privacy](PRIVACY.md)

<p align="center"><img src="docs/social-preview.png" alt="GitHub Issue Toolkit: custom issue fields, issue age and pinned epics on sub-issue lists and Projects views" width="760"></p>

Browser extension that shows the values of your organization's custom GitHub **issue fields** as badges on every row of the **Sub-issues** list of an issue and on **Projects** views (table and board), plus the **age** of each issue and **pull request** badges that tell you who is behind each PR. An epic's sub-issues can be read as a **kanban board** grouped, ordered and filtered by the fields you choose, where dragging a card writes the new value back, and a small **Pinned issues** panel keeps your epics one click away so you can link the issue you are looking at to them. Works in Chrome, Edge, Brave and other Chromium browsers, and in Firefox.

GitHub itself only shows the issue type there. This extension reads the field values through the GitHub GraphQL API, in batched queries covering all visible rows, across repositories. Everything is read-only except two things you do yourself: linking an issue to a pinned epic, and dragging a card to another column on the kanban board, both of which write through the same API.

## What it looks like

Illustrations of an invented repository, rendered from the documentation site with `scripts/render-examples.py`, using a field named Priority as the example.

**Sub-issues list**: one badge per configured field, right after the issue type.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/example-sub-dark.png">
  <img src="docs/example-sub-light.png" alt="Sub-issues list with Priority badges after the issue type" width="760">
</picture>
</p>

**Contributor load**: who the person behind a username is to the repository and what they already hold, on a button that reads them when pressed.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/example-load-dark.png">
  <img src="docs/example-load-light.png" alt="Comment headers with a contributor button after each username showing the status, and the card with the numbers and issues one of them holds" width="700">
</picture>
</p>

**Projects table view**: badges follow the issue number in the title cell.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/example-table-dark.png">
  <img src="docs/example-table-light.png" alt="Project table rows with Priority and age badges after the issue number" width="760">
</picture>
</p>

**Projects board view**: badges sit under the card title.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/example-board-dark.png">
  <img src="docs/example-board-light.png" alt="Project board cards with Priority and age badges under the title" width="760">
</picture>
</p>

**Epic kanban**: a List and Kanban toggle above the sub-issues list turns an epic into a board; you pick the field that forms the columns, the field that orders the cards inside each column, a value to filter the whole board down to, and a checkbox that hides the closed sub-issues. Dragging a card to another column writes the new field value, or closes and reopens the issue.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/example-kanban-dark.png">
  <img src="docs/example-kanban-light.png" alt="Sub-issues of an epic as a kanban board grouped by Stage and sorted by Priority" width="760">
</picture>
</p>

**Sub-issue progress** (optional, off by default): on a Projects table grouped by parent issue, GitHub's bar in each group header counts every sub-issue, including the ones the view hides with a filter or a slice. This one counts only the sub-issues inside the scope the view is narrowed to and shows the scope as tags.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/example-progress-dark.png">
  <img src="docs/example-progress-light.png" alt="Group headers of a Projects table with a progress bar reading 12 / 18 done, followed by a release:2.1 tag" width="760">
</picture>
</p>

**Issue age** (optional, off by default): a gray badge with the time since the issue was created, in months, weeks or days, or today, this week or this month for an issue younger than the unit; yellow once the issue is older than the threshold, 90 days by default.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/example-age-dark.png">
  <img src="docs/example-age-light.png" alt="Sub-issue rows with an age badge next to the field badges" width="760">
</picture>
</p>

**Pull request list**: the author's relation to the repository, and optionally fork origin, size and merge state, among the labels of each row.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/example-pulls-dark.png">
  <img src="docs/example-pulls-light.png" alt="Pull request rows with author relation, fork, size and merge state badges" width="760">
</picture>
</p>

**Address bar search**: `@gh`, a space and a shortcut in the address bar list matching repositories, issues or pull requests as you type.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/example-search-dark.png">
  <img src="docs/example-search-light.png" alt="Address bar in the extension's keyword mode with pull request suggestions for the words typed" width="720">
</picture>
</p>

**Every badge at a glance**: what each colour means across all features.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/example-palette-dark.png">
  <img src="docs/example-palette-light.png" alt="All badge kinds grouped by feature with their colours" width="760">
</picture>
</p>

**Organization panel**: on the first page of a person's profile, what they have done in the organizations you name.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/example-profile-dark.png">
  <img src="docs/example-profile-light.png" alt="Profile panel for kestra-io with open and merged pull requests, issues, reviews and comments, and two accordions of open work" width="760">
</picture>
</p>

**Related work**: on a pull request, everything connected to it, with the issue it closes in the header.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/example-related-dark.png">
  <img src="docs/example-related-light.png" alt="The related work box of a pull request, with the issue it closes in the header and groups for what it closes, what the description relates it to and the other pull requests on the same issue" width="760">
</picture>
</p>

**Assignment requests**: on an assigned issue, the comments asking to be assigned, with the words that matched highlighted, ready to be hidden as outdated.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/example-assign-dark.png">
  <img src="docs/example-assign-light.png" alt="The assignment requests box with two ticked comments, highlighted words, a Hide 2 as outdated button and closed lists of the assignee's comments and the words searched for" width="760">
</picture>
</p>

**Pinned issues**: a pin button next to the notifications bell opens your pinned epics; Link makes the current issue a sub-issue of one, Copy copies its reference.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/example-pins-dark.png">
  <img src="docs/example-pins-light.png" alt="Pinned issues dropdown with three epics and Link, Copy and unpin actions" width="760">
</picture>
</p>

## Features

- Badges appear next to the issue type on each sub-issue row, in the option's colour.
- The same badges appear on GitHub Projects views: after the issue number in the table layout, under the title on board cards. Fields the view already shows are skipped so nothing appears twice: a column, a card field, or the field a board is grouped by (can be turned off in the settings).
- An optional **age** badge shows how old each issue is, in months (`3 mo`), weeks or days, reads `today`, `this week` or `this month` for an issue younger than the unit, and turns yellow once an issue has been open longer than a threshold you choose (90 days by default). Off by default.
- **Pull request badges** on the pull request list and on Projects views that contain pull requests: the author's relation to the repository (first-time contributor, external, contributor, collaborator, member, bot) on by default, plus optional badges for forks, size (added lines in green, removed in red) and merge state.
- A **sub-issue progress** bar that replaces GitHub's in the group headers of a grouped Projects table and counts only the sub-issues inside the scope the view is narrowed to, a release for example, reading `12 / 18 done` followed by a `release:2.1` tag. Optional, off by default.
- An **epic kanban**: above the sub-issues list of an issue, a List and Kanban toggle draws those sub-issues as a board. The columns come from any field the sub-issues carry (or their state, type or assignee), the cards inside a column are ordered by another, a filter keeps one value of a third, and a checkbox hides the closed sub-issues; every choice is remembered. Dragging a card to another column writes the field value back to GitHub, or closes and reopens the issue. Both the board and the dragging can be switched off in the settings.
- A button that **hides the issue sidebar**: one press folds away the whole metadata column, assignees, labels, type, fields, projects and the rest, and gives the issue body and the board that width. The button sits in the gutter between the two, so it does not move when the sidebar goes, and what you chose holds on every issue. Can be switched off in the settings. A separate, optional setting hides only GitHub's **Projects** section of the sidebar and leaves the rest in place.
- **Related work** on a pull request: a full-width box above its header names the issue it closes and lists the issues and pull requests connected to it, from GitHub's own links and from what the description says (`closes`, `fixes`, `resolves`, `related to`, `part of`, `counterpart of`, `follow-up to`, `backport of`, `depends on` and more), the other pull requests on the same issues and what mentions it. On by default, and it opens folded to its header line.
- **Assignment requests**: on an issue that has been assigned, a full-width box at the very top of the issue, above its title, lists the comments from other people asking to be assigned, with the words that gave them away highlighted, and what the assignee wrote apart, so the stale ones can be marked as outdated, after a confirmation and with an Undo. Off by default.
- An **organization panel** at the top of a person's profile, for each organization you name, in its colours where it has some (Kestra's violet for `kestra-io`): open and merged pull requests, issues opened and assigned, what they reviewed and commented on and what they have open, with a status for membership or experience. Off by default.
- A **contributor load** button next to usernames on issues and pull requests. Pressed, or on its own for someone new to the repository, it reads the person and becomes their status (new contributor, first PR here, returning or regular), with a count beside it when they hold more than the limit you set, and opens a card with the pull requests and the assigned issues for the repository and the organization. Members of the organization are marked as such. Nothing is read until it is pressed. Off by default.
- **Address bar search**: `@gh`, a space, then a shortcut name and your words, `@gh repo flow`, lists matching repositories, issues or pull requests as you type. Shortcuts are yours to define on the settings page, each with a kind and GitHub qualifiers such as `org:acme is:open`; one is the default for text that starts with no shortcut name.
- A **Pinned issues** button in GitHub's top bar: pin epics, copy their reference, or make the issue you are looking at a sub-issue of a pinned epic with one click. Can be switched off in the settings.
- Any field type works: single-select, multi-select, text, number, date.
- Labels too: a `label:area/*` entry shows every label starting with `area/`, `label:bug` only that one.
- Choose which fields to show and in what order, or none at all: without fields the extension shows no field badges and everything else works as usual.
- One API request per page, results cached for five minutes, no polling. A read that fails is not repeated for a minute, a batch that fails does not take the others with it, no more than three requests are out at once, and when GitHub says to wait the extension waits too and tells you for how long.
- Light and dark theme, follows GitHub's own colour tokens.
- No analytics, no third-party services. See [PRIVACY.md](PRIVACY.md).

## Install

The extension is plain files with no build step, so "installing from source" means pointing the browser at the folder. It runs in every Chromium-based browser and in Firefox.

### Chrome, Edge, Brave, Opera, Vivaldi, Arc (Chromium)

1. Clone or download this repository.
2. Open the extensions page: `chrome://extensions` (Edge: `edge://extensions`, Brave: `brave://extensions`, Opera: `opera://extensions`, Vivaldi: `vivaldi://extensions`) and enable **Developer mode**.
3. Click **Load unpacked** and select the repository folder.
4. Click the toolbar icon to open the settings, which start on a **Home** tab (or Details > Extension options).

### Firefox

Firefox does not run extension service workers and treats site access as an optional permission, so it uses its own manifest (`manifest.firefox.json`) and asks once for access to `github.com`.

1. Run `scripts/package.sh` to build `github-issue-toolkit-<version>-firefox.zip`, or download it from the releases page.
2. Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on**, and pick the zip. Temporary add-ons are removed when Firefox restarts; a permanent install needs a package signed by Mozilla.
3. Click the toolbar icon to open the settings. If a **Site access** box is shown at the top, click **Allow access to github.com**. Firefox may also show the request on the extensions (puzzle) button.

Minimum version: Firefox 140, required by the `data_collection_permissions` manifest key.

### Other browsers

- **Safari** needs Apple's `xcrun safari-web-extension-converter`, an Xcode project, and an Apple developer account. Not provided.
- Any other browser that implements Manifest V3 WebExtensions should work with one of the two manifests; the code uses the `browser` namespace when present and falls back to `chrome`.

## Setup

<p align="center"><img src="docs/settings-dark.png" alt="Settings page" width="640"></p>

1. Create a GitHub personal access token:
   - **Classic** (recommended): https://github.com/settings/tokens/new with the `repo` scope. If the organization enforces SSO, click "Configure SSO" next to the new token and authorize it for the organization.
   - **Fine-grained**: https://github.com/settings/personal-access-tokens/new. Set the organization as resource owner, pick the repositories, and under Repository permissions set `Issues` and `Pull requests` to `Read-only` (the pull request badges, the contributor button and the profile panel count pull requests), or `Issues` to `Read and write` if you want to link issues to pinned epics from the panel, drag cards on the kanban board or hide comments as outdated. The token's owner also needs write or triage access to a repository to hide comments in it. Members of an organization who keep their membership private are only seen as members by a classic token with the `read:org` scope.
2. Open the **Access** tab, paste the token, click **Test token**, then **Save**.
3. On the **Badges** tab, optionally add the **Field names** to show: each field is a chip, press Enter or comma to add one, Backspace or the × button to remove one. Names are matched case-insensitively. An entry starting with `label:` shows labels instead, `label:area/*` for every label starting with `area/` or `label:bug` for one, in the badge colour nearest to the label's own. With no field, no field badges are shown and nothing is asked of the API for them.
4. Everything else is optional. On **Badges**: the **Issue age** badge (off by default), its unit and the age after which it turns yellow (90 days by default). On **Pull requests**: which **Pull request badges** you want (author relation on by default; fork, size and merge state off) and **Related work on pull requests** (on by default). On **Epics**: the **Epic kanban** toggle and dragging cards on it, whether to replace GitHub's **Sub-issue progress** with one that counts a scope (off by default), the button that hides the **Issue sidebar** (on), and whether to hide the sidebar's **Projects** section (off). On **Contributors**: **Contributor load**, the number of merged pull requests that makes someone a regular (5) and the limit above which someone is flagged (off by default, limit 1). On **Shortcuts**: the **Pinned issues** button in GitHub's top bar (on) and your **Address bar search** shortcuts (a `repo` and a `pr` one to start with).
5. Open any issue with sub-issues, or a project view such as `https://github.com/orgs/<org>/projects/<n>/views/<v>`.

### Settings tabs

The toolbar icon opens the settings page, which is split into tabs: Home, Access, Badges, Pull requests, Epics, Contributors and Shortcuts. Home is a short welcome with the state of your token and of the site access, and a map of the other tabs. It opens by itself the first time and not again once you pick another tab; after that the page opens on the tab you used last, and Home stays one click away. While there is no token, Home has an Add your token button that goes straight to the Access tab. A Save button sits at the bottom of every tab and saves all of them at once, so what you typed on one tab is kept while you look at another. Once something has changed the bar says so and offers Discard, which puts every setting back to what is saved.

### Epic kanban

An issue that has sub-issues gets a **List** and **Kanban** toggle above the list. Kanban replaces the list with a board of the same sub-issues, read in one query with every field value they carry, so the board can group by a field you never added to the badge list.

- **Columns** picks what forms the columns: any field the sub-issues carry, or their state, type or assignee. A single-select field's columns follow the order the organization gave its options, and keep the empty ones when there are ten or fewer, so a stage nothing sits in is still visible. Issues without a value land in a last column, for example `No Stage`.
- **Sort** picks what orders the cards inside each column: the issue number, the creation date, the title, the state, the type, the assignee or any field; the arrow button flips the direction. Items with no value for the sort field stay at the bottom either way.
- **Filter** keeps one value of any of those same dimensions, so you can read a single sprint or the P1 issues alone. The count in the toolbar then says how many of the epic's sub-issues are left, and the columns stay as they are. Filtering happens in the page, with no extra request.
- **Hide closed** takes every closed sub-issue off the board, whatever forms the columns, so an epic in progress shows only what is left to do. The count in the toolbar says how many of the sub-issues remain, and when the columns come from the state the empty Closed column stays, so a card can still be dropped there.
- **Dragging** a card to another column moves it, when the columns come from a single-select field or from the issue state: the field value is written with `createIssueFieldValue`, the "No <field>" column clears it with `deleteIssueFieldValue`, and the state columns use `closeIssue` and `reopenIssue`, closing an issue the way it had been closed before, as completed or as not planned. The card moves first and slides back with the reason in the toolbar if GitHub refuses. Columns made of types or assignees are not drop targets. This is the only part of the board that writes, it needs a token with write access, and the whole behaviour can be switched off in the settings.
- Each card shows the issue state, its number, its assignees, the title and the badges for your configured fields, the issue type and the age when enabled. The field that forms the columns is not repeated on the cards.
- Both choices and the toggle itself are remembered across issues and tabs. Up to 500 sub-issues are loaded, in pages of 100; beyond that the toolbar count says how many of the total are shown.
- Apart from a card you drag yourself, the board only reads. A change made elsewhere shows up once the five-minute cache expires or the page is reloaded.

### Sub-issue progress

GitHub's progress bar next to a parent issue, in a group header of a table grouped by parent, counts every sub-issue of that issue. A view sliced by release 2.1 and filtered with `-stage:done` shows the sub-issues of that release that are not done, yet the bar still reads done over all of them, releases included.

With **Sub-issue progress** on, the extension draws its own bar in place of GitHub's in the group headers, counting only the sub-issues inside the scope and showing the scope as one tag per value: `12 / 18 done` followed by `release:2.1`. The Sub-issues progress column keeps GitHub's own bar.

- **Scope field** is the field, or a comma separated list of fields, that narrows the count, `Release` or `Release, Owner`. A field takes part when the view is narrowed to a value of it: the value the view is sliced by when the slicer is on that field, or a term of the filter typed above the view, `release:2.1` or `owner:"Platform"`. A negated term, `-owner:Platform`, and a list of values are not a scope. A sub-issue is counted when it has every one of those values. When the view is narrowed to none of the fields, GitHub's own bar stays. Left empty, every sub-issue is counted.
- **Counts as done** is a field and a value, `Stage` and `Done`. A sub-issue is done when its field has that value. Left empty, a closed sub-issue is a done one.
- The tooltip on the bar adds how many sub-issues the issue has in total, whatever the scope.
- Counts are read in batches of ten issues, cached for five minutes, and need a token that can read issue fields, like the badges. Nothing is written.

### Issue sidebar

A small chevron in the gutter between an issue and its sidebar hides the metadata column: assignees, labels, type, the custom fields, projects, milestone, everything. The issue body and the kanban board take the freed width, GitHub's own layout does the reflowing, and the button stays where it was so pressing it again brings the sidebar back.

- The choice holds on every issue and in every tab until you press the button again.
- On a narrow window, where GitHub already stacks the sidebar under the issue instead of beside it, the button is not shown; there is nothing to gain there.
- The whole thing can be switched off on the settings page.
- Separately, **Hide the Projects section** takes GitHub's own Projects box, with its status and project fields, out of the sidebar on every issue, for a team that tracks work in issue fields and does not need it. The issue stays in its projects; only the box is hidden. Off by default.

### Contributor load

Maintainers who hand out issues keep asking the same question when somebody volunteers: is this person already holding something? Answering it means opening a search, reading a count, then checking whether any of it has a pull request yet.

With **Contributor load** enabled, a small button follows the author and the comment authors on an issue or pull request. Nothing else gets one: not the sidebar, not a name in a timeline event such as an assignment, and not the text of a comment, so an @mention stays plain. Until you press it, it reads what GitHub says about that person in the header, **Contributor** or **First-time contributor** for example, with a small chart icon, and **Contributor** when GitHub says nothing; GitHub's own labels at the right of the header, the relation and **Author**, are hidden, so nothing is said twice; on a comment by an app or by you, which get no button, that label is hidden too. While the answer is on its way it turns blue and says **Looking up** beside a turning ring, then it becomes their status:

- **Member**: a member of the organization, shown before anything else since a teammate's history is not the question. GitHub says so for the token you use, or marks the person's own pull requests in the organization as made by a member. What happens to members is one choice on the Contributors tab, **Members of the organization**: **show Member in place of the button** (the default), where a member is marked at once and has no button to press, **leave them out**, where a member gets no button and no mark so the button is for the people you do not already know, or **give them a button like anyone else**. With the first choice Member is a plain mark, not a button: it cannot be pressed and nothing is read for it. With the third a member is read after a press, like anyone else. Which names belong to the organization is asked once for the whole page, in a shared request, and a button or a mark is shown for a name only after that answer, so a member never flashes as a button first. With members left out there is nothing to mark and GitHub's own labels stay as they are; with the other choices, the button takes the place of GitHub's own label beside the name, Member or Owner included, so it is not said twice.
- **New contributor**: no merged pull request in the organization yet.
- **First PR here**: merged elsewhere in the organization, none in this repository yet.
- **Returning**: merged here, fewer than the regular limit.
- **Regular**: merged here at least as many as the regular limit, 5 by default.

Above the assigned limit, an amber count is added, `3/2`: three issues assigned and two pull requests open. It fills in when that second number is zero, which is the case worth a comment.

The card the button opens is split into sections. Pull requests (open, merged, closed without merging) and issues (assigned and open, assigned and done) each have their own heading and give the numbers for the repository and for the whole organization, each a link to the matching GitHub search. Assigned issues, open lists what the person holds with the pull request that closes each, two in view and the rest below a scroll. Those links come from GitHub's own issue to pull request references, not from reading closing keywords out of descriptions, so a pull request that never wrote `Closes #12` is still shown against its issue. The card says how old the answer is, with a refresh button beside it that reads that one person again.

GitHub labels a person who has a history in the repository. Someone with no label, or only **First-time contributor**, is looked up without a press, two at a time, so a newcomer's status is there on sight. That is one choice on the Contributors tab, **Look up anyone new to the repository**, on by default, and after a read fails these lookups stop until one works.

Apart from that, nothing about a person is read until a button is pressed, except whether they belong to the organization, and a person is read once per repository: the same name appearing ten times on a thread, or on the next issue you open, reuses the answer for as long as the tab stays open, since GitHub moves between pages without reloading, and a new tab or a reload reuses what another tab read in the last ten minutes. Whether someone belongs to the organization is asked once for all the names that are not yet known, and not at all for a comment author whose header already says Member or Owner; an answer is kept for six hours. A setting reads the author automatically when an issue opens, so their status is there on sight and costs one request (off by default). Your own name gets no button.

- Counts come from GitHub search with your token, so they cover the repositories that token can read. A fine-grained token limited to a few repositories counts only those.
- A red outline on the button means the read failed, usually because no token is set. Pressing it again retries, and an automatic read is not repeated on its own, so a bad token is not asked again on every page.

### Organization panel

Opening a person's profile, the first thing you want to know is often what they have done in your organization. With **Organization panel** on and one or more organizations named on the **Contributors** tab, a panel sits at the very top of the profile for each of them, coloured after the organization where it has a colour of its own, with the organization's avatar and name.

It shows six numbers in three groups, each a link to the matching GitHub search and each with a tooltip saying what it counts: **Pull requests** (open and merged), **Issues** (opened with how many are still open, and assigned and open) and **Community** (pull requests by other people they reviewed, and issues and pull requests by other people they commented on). Beneath them two accordions, closed at first, show what they have open right now: **Open pull requests** and **Assigned issues, open**. Opened, each lists up to five rows and the rest are below a scroll. Beside the name a status says **Member** for people in the organization, otherwise **Regular contributor** from the regular limit you set for the contributor button (5 merged pull requests by default), **Contributor**, **No merged PR yet** or **No activity yet**. The panel says how old its numbers are and has a refresh button beside that.

Each person and organization is read once, in one request, when the profile opens, and kept until the tab is closed, so going back to a profile costs nothing, and another tab or a reload reuses it for ten minutes. Up to three organizations can be named. The panel is one flat box in GitHub's own style, with the organization's colour as an accent: a thin outline and a tinted header in the colour, the headings and numbers, and the Member status. The panel opens folded down to its header line; the arrow at the left of the header, or a click on it, unfolds it and folds it again for as long as the tab stays open. A setting under the panel makes it start open instead. It appears only on the first page of a person's own profile, the overview, never on its other tabs and never on an organization's.

### Assignment requests

An issue that has been picked up still collects comments of the "can I work on this?" kind, which then sit between the real discussion. With **Assignment requests** on, the **Contributors** tab, a full-width box appears at the very top of an issue that has an assignee, above its title and with something to show. It stays away from issues in private repositories, where only people with access can comment so nobody is asking to be let in, unless you tick **Also show it on issues in private repositories**. Like the profile panel, it opens folded down to its header line, and the arrow at its left, or a click on the header, unfolds it; a setting under it makes it start open instead.

- **Comments asking to be assigned** lists the comments of other people that contain one of your words, oldest first, each with a preview in which the matching words are highlighted, its author and age, and a link to the comment. Every one starts ticked; untick any that is a real comment. The words are a list of tags, starting from these defaults, that you add to with an input, remove from with the cross on a tag, or reset: `assign`, `work on`, `working on`, `take this`, `take on`, `pick this`, `pick up`, `can i`, `may i`, `i'd like to`, `i would like to`, `would love to`, `i'd love to`, `i want to`, `let me work`, `let me take`, `let me try`, `let me handle`, `give it a shot`, `give it a try`, `have a go`, `still available`, `is this available`, `start working`, `volunteer`, `claim`, `contribute` and `interested`. The defaults were chosen by reading a month of real comments, October 2026 on a busy open source repository, where about nine in ten short comments from people outside the team were requests of this kind; the bare phrase `let me` was left out because it mostly matched "let me know" in comments announcing a pull request. A single word also matches what it starts, so `assign` finds assigned, while a phrase matches as written.
- **Words searched for** is a third list, closed at first, with the words in use and a link that opens the extension's settings to change them.
- **Comments by the assignee** is a second list, closed at first, with what the people the issue is assigned to wrote, so you can see where it stands.
- **Hide N as outdated** asks for a confirmation that names the count, then marks the ticked comments as outdated, which is GitHub's own Hide, Outdated, and an **Undo** brings the last batch back. GitHub shows the comments collapsed on the next load.

A comment of more than 400 characters is discussion rather than a request and is never offered, and neither are your own comments, the assignee's, or comments that are already hidden. Marking a comment writes to GitHub and needs a token with write access to the repository, the same as linking and dragging; without it the box says so and hides nothing. The issue's comments are read in one request per issue, up to 300 of them, kept until the tab is closed, with a refresh button beside their age.

### Related work

On a pull request, a full-width box above its header, in the same flat style as the other panels, lists what is connected to it. The issue it closes is named in the header, so it shows while the box is folded; the box opens folded to its header line, with an arrow to unfold it, and a setting makes it start open. It can be turned off with **Related work on pull requests** on the **Pull requests** tab. It is only shown when there is something to show.

- **Closes** lists the issues the pull request will close: the ones GitHub has linked to it in its Development list, and the ones its description closes with `close`, `closes`, `closed`, `fix`, `fixes`, `fixed`, `resolve`, `resolves` or `resolved`.
- **Related, from the description** lists what the description ties the pull request to with words such as `related to`, `relates to`, `part of`, `counterpart of`, `follow-up to`, `backport of`, `port of`, `continues`, `depends on`, `blocked by`, `supersedes`, `replaces`, `duplicate of`, `see`, `ref` and a few more, each shown with the word that was used. This is how a counterpart in another repository, a `kestra-ee` pull request for a `kestra` one, shows up.
- **Other pull requests on the same issues** lists the pull requests that close or mention the issues above it, up to eight for each issue, the open ones first and then the most recent, so competing or follow-up work is visible at once. Only the issues the pull request closes or is related to lead here, not a passing mention.
- **Named in the description** lists the references with no word before them, and **Mentioned in** lists the issues and pull requests that mention this one.

A reference is `#123`, `owner/repo#123` or a link to an issue or a pull request. A bare number below 100 with no relation word before it is ignored, since it is as likely to be step 3 or iteration 2 as an issue. Text in code blocks, code spans and HTML comments is ignored, so the template's own instructions do not count. Each pull request costs two requests, one for the pull request and one that looks up what its description names, held until the tab is closed.

### Address bar search

Type `@gh` and a space in the address bar: the browser shows the extension's name in front of what you type, the same way it does for `@history` or `@bookmarks`. What follows is a shortcut name and the words to look for.

- `@gh` and a space alone lists your shortcuts; arrow onto one to fill it in.
- `@gh repo flow` searches with the `repo` shortcut. Each shortcut searches repositories, issues or pull requests, and adds its qualifiers to your words in GitHub search syntax, for example `org:acme` or `repo:acme/webapp is:open`.
- `@gh pr` on its own searches as soon as the name is typed, with nothing but the shortcut's qualifiers: with `org:acme is:open` it lists the open pull requests of that organization, the most recently updated first.
- Each shortcut can carry an optional icon, an emoji such as 📦 or 🔀, put before each of its results. The browser draws the same magnifier in front of every extension suggestion and has no way to change it, so the icon is part of the text.
- `@gh flow`, with no shortcut name first, uses the shortcut marked as default.
- Repository names inside an `org:` or `user:` qualifier match on any part of the name, so `app` finds `webapp`: the extension reads that owner's repositories, up to 500, as soon as you type `@gh` and a space, and keeps them for ten minutes in session storage, so name matches show up on each keystroke without waiting for GitHub. Matches are ordered by relevance: the exact name first, then names that start with your words, then names where a part starts with them (`kafka` in `plugin-kafka`), then the rest, shorter names before longer ones. When the list has no match, or is not read yet, GitHub search is asked instead. GitHub search alone matches whole words only.
- With one `repo:` qualifier, `#1234` or `1234` goes straight to that issue or pull request.
- Each issue and pull request shows its state, author and last update (`open · octocat · updated 3d ago`), each repository its description and last push.
- Enter on a suggestion opens it; Enter on the text itself opens the GitHub search page for it, in the current tab or, with Alt, a new one.
- The keyword is fixed by the extension, so it does not appear in the browser's own `@` list; type it in full. Without a token the suggestions say so, and Enter still opens the GitHub search page.

### Pinned issues

A pin button sits in GitHub's top bar, next to the notifications bell, with the number of pinned issues. It opens the pinned issues panel as a dropdown; clicking outside or pressing Escape closes it, and the open or closed state is per tab. On pages without the GitHub header a small floating pin button in the top right corner takes its place. A red dot on the button means the last request failed (for example no token yet); open the panel to read the message. The whole feature can be switched off in the settings.

- **Pin it** pins the issue you are looking at: the current issue page, or the item open in the project side panel. You can also paste an issue URL or `owner/repo#123` and press **Pin**.
- Each pin shows its type (for example `Epic`) and title, and has three actions: **Link** makes the current issue a sub-issue of the pin (asks before moving an issue that already has a different parent), **Copy** copies `owner/repo#123` to the clipboard, and **×** unpins it.
- Pins are stored locally in the browser and shared across tabs. The settings page can remove them all.

Linking calls GitHub's `addSubIssue` mutation and needs a token with write access to the issue's repository. Classic tokens with the `repo` scope have it; fine-grained tokens need `Issues: Read and write`.

Fields with "Organization only" visibility are returned only for tokens that belong to an organization member.

The token is stored with `chrome.storage.local` on your device and is only ever sent to `https://api.github.com/graphql`.

## How it works

- `content.js` watches the page for sub-issue lists, project table rows (`role="rowheader"` cells), board cards and pull request list rows, collects the issue and pull request links, and asks the background script for the field values, creation dates and pull request details.
- `background.js` groups the issues by repository and runs one GraphQL query per batch of 60 issues using `Issue.issueFieldValues` and `createdAt`, then returns only the configured fields. Without a token or without anything to show it answers with a hint that `content.js` shows above the sub-issues list or in the pins panel. For pull requests it reads `authorAssociation`, whether the head is a fork, additions, deletions, changed files and `mergeStateStatus`. It also resolves pinned issues (title, type), runs the `addSubIssue` mutation, and answers the `@gh` address bar keyword through the `omnibox` API with GitHub `search` queries. It runs as a service worker on Chromium and as an event page on Firefox.
- `content.js` renders a badge per value after the issue type badge (or after the issue number in project tables, under the title on board cards), plus the age badge, styled by `content.css` with GitHub's colour tokens. It also renders the pinned issues panel; the current issue is taken from the page URL or from the `issue=owner|repo|number` parameter GitHub adds when a project side panel is open.
- The kanban has its own path: `background.js` reads the open issue's `subIssues` connection, paginated by 100 up to 500 sub-issues, returning every field value each one carries plus its state, type, assignees and creation date. `content.js` groups, orders and filters those in the page and draws the board in place of the list, so changing any of the three redraws without another request. A dropped card is the exception: it writes through `createIssueFieldValue`, `deleteIssueFieldValue`, `closeIssue` or `reopenIssue`, updating the board first and reverting it if the write fails. The result is cached per epic like everything else.
- The sidebar button is a small rail `content.js` inserts between GitHub's content area and its metadata column, both flex items of the same row. Collapsing sets `display: none` on the metadata column, which is what GitHub itself does when its artifacts panel opens, and its content area grows into the space on its own. Hiding the Projects section is a class on the root element and a `content.css` rule on GitHub's `sidebar-projects-section`, so it holds however often GitHub re-renders the sidebar.
- Related work reads a pull request in one request (`fetchPullRelations` in `background.js`: its Development links, the cross-references on its timeline, and for each issue the pull requests that close or mention it) and resolves what its description names in a second. The description is parsed in `parseRelations`, which ignores code and comments and takes the relation word from the same line, before the reference.
- The contributor button, the profile panel and the assignment requests box each make one request per person or issue, on demand, and keep the answer in memory for as long as the tab is open. `background.js` answers them with search counts (`fetchContributorLoad`, `fetchOrgActivity`), a batched membership lookup (`fetchMembers`), the comments of an issue (`fetchIssueComments`) and, for the one write among them, `minimizeComment` and `unminimizeComment` (`setCommentsHidden`), which `content.js` only sends after an inline confirmation.
- Every request goes through one `graphql()` in `background.js`. It lets three requests run at once, however many tabs and batches ask, and it reads GitHub's refusals: a `429`, a `403` that carries `Retry-After` or an empty allowance, or a `RATE_LIMITED` error stops requests for that token until the time GitHub gave, with an error that says how long. What was read about a person (the contributor load, the organization activity and who belongs to an organization) is also kept in `chrome.storage.session`, memory only, and shared by the tabs: a person for ten minutes, membership for six hours, only when the answer is whole, dropped when the token changes. In `content.js`, `sendChunks` sends the batches of one scan and answers one result per batch, so a batch that fails costs only its own rows, and `failedRecently` holds a failed read off for a minute so the next scan does not repeat it.
- `options.html` / `options.js` provide the settings page, with its Home welcome, its tabs, a fixed Save bar that says when something is unsaved and offers Discard, and the one-time site-access prompt Firefox needs.
- All scripts start with `const api = browser ?? chrome`, so the same code runs on both engines.

## Development

No build step. Edit the files, then reload the extension (Chromium: reload icon on the extension card; Firefox: **Reload** on `about:debugging`).

- `manifest.json` is the Chromium manifest, `manifest.firefox.json` the Firefox one. Keep them in sync except for the `background` and `browser_specific_settings` keys.
- `python3 scripts/make-icons.py` regenerates the icons, dark tiles for the manifests and light tiles for the settings page and the docs site (needs Pillow).
- `python3 scripts/render-examples.py` re-renders the example images in `docs/` from the mock-ups in `docs/index.html` (needs Chrome and Pillow). Run it after changing those mock-ups.
- `python3 scripts/render-social-preview.py` re-renders `docs/social-preview.png`, the card used by the repository's social preview and by the site's link previews. Run it after changing the icon, the name or the tagline, then upload the file again in the repository settings.
- `scripts/package.sh` builds two zips one level above the repo (or into `OUT_DIR`): `github-issue-toolkit-<version>-chrome.zip` for Chromium browsers and `github-issue-toolkit-<version>-firefox.zip` for Firefox. Pass a `.pem` path as the first argument to also build a signed `.crx` for Chromium. Keep the key outside the repository; `.gitignore` excludes `*.pem`, `*.crx` and `*.zip`.

### Releasing

Releases are cut by pushing a tag:

1. Bump `version` in `manifest.json` and `manifest.firefox.json`, and move the `Unreleased` notes in [CHANGELOG.md](CHANGELOG.md) under the new version.
2. Commit, then tag and push: `git tag v1.1.0 && git push origin main v1.1.0`.

The `release` workflow (`.github/workflows/release.yml`) checks that the tag matches the manifest version, builds both zips with `scripts/package.sh`, and publishes a GitHub release with the zips attached and the matching changelog section as notes. Built packages are never committed.

## Documentation site

`docs/index.html` is a single-page site (no build step) describing what the extension does, how it works, and how to set it up. It is served by GitHub Pages from the `docs/` folder: in the repository settings open **Pages**, choose **Deploy from a branch**, branch `main`, folder `/docs`, save. The site is available at https://milospaunovic.github.io/github-issue-toolkit/. Its screenshots are the same `docs/settings-*.png` files used in this README.

## License

[MIT](LICENSE). Not affiliated with or endorsed by GitHub.
