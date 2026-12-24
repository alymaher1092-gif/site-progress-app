# Site Progress app

A web app the site team adds to their phone's home screen (Android and iPhone) to record progress on P6 activities while on site.

## What it does (version 1)

- Lists the 9,459 site activities from the P6 update of 26-Nov-2026, filtered by Area > Building > Trade, with search by activity ID or name.
- Quick lists: Due now (planned to have started and not finished), In progress, Not started, Completed, Updated by me.
- For each activity: record **actual start**, **actual finish**, **% complete**, **photos** (camera or gallery) and an optional note.
- The phone's GPS position is saved with each update (used later for the site map).
- Works with no signal. Updates and photos are kept on the phone until they are synced.
- **Sync:** automatic once a day when the app is opened with internet, plus a **Sync now** button. After syncing, everyone sees the team's latest progress.
- Photos are shrunk to about 200 KB each to stay within the free storage plan.
- Checks before saving: finish needs a start, finish can't be before start, no future dates, 100% needs a finish date.

## Office review page (`office.html`)

Open `<your app address>/office.html` on a computer. Only users whose role is `reviewer` or `admin` can sign in.

- **Review updates:** filter by status, area, building, trade, person and date. Each row shows the % before the update beside the new one; a drop in % and a 100% without a photo are flagged, and **Only flagged** shows just those. Approve or reject one by one or in bulk. View photos and the GPS position.
- **Progress summary:** completed, in progress and average % by area. Pick an area to see buildings, and a building to see trades.
- **Export for P6:** Excel with the newest approved update per activity up to a cut-off date.
  - `TASK` sheet in P6 import layout: row 1 field names (`task_code`, `wbs_id`, `status_code`, `act_start_date`, `act_end_date`, `complete_pct`), row 2 titles.
  - `Progress` sheet for checking, with the P6 values before the update.
  - `All updates` sheet with every site entry.
  - Test the first import on a copy of the project. Export a few activities from your P6 to Excel once and confirm row 1 field names match your P6 version.

## Folders

| Path | What it is |
|---|---|
| `app/` | The web app. Published by Vercel from this repository (vercel.json sets the folder). |
| `app/config.js` | The only file to edit: Supabase Project URL and anon key. Empty = demo mode. |
| `app/data/activities.json` | Activity list generated from the P6 export. Replace it after each P6 update. |
| `supabase/schema.sql` | Database, security rules and photo storage. Run once in Supabase. |

## Setup (one time)

1. Create a free project at supabase.com.
2. In Supabase, open **SQL Editor**, paste `supabase/schema.sql` and run it.
3. In **Authentication > Users**, add each team member with an email and password (about 20 people).
   In **Authentication > Sign In / Providers**, turn off "Allow new users to sign up" so only people you add can log in.
4. Make yourself a reviewer: in **Table Editor > profiles**, set your `role` to `admin`.
5. Put the Project URL and anon public key from **Project Settings > API** into `app/config.js`.
6. Publish the `app/` folder on a static host with HTTPS (needed for camera, GPS and offline use).

## Installing on phones

- **iPhone (Safari):** open the link, tap Share, then "Add to Home Screen".
- **Android (Chrome):** open the link, tap the ⋮ menu, then "Install app".

## Known limits

- On iPhone, automatic sync happens when the app is opened, not in the background (an Apple limit for web apps).
- Signing in the first time needs internet. After that the app opens offline.
- Uninstalling the app or clearing browser data before syncing deletes unsynced updates. Sync before leaving site.

## Site map (Map tab)

- Shows the site coordination layout (28-11-2026) with 131 structures outlined and coloured by progress: grey not started, orange started, yellow over half, green complete.
- Tap a structure to see its P6 activities and record progress. 3,713 of the 9,459 site activities are linked to a structure on the map. Network work (raceways, drainage, duct banks, HV, circulating water) is not tied to one spot, so it is found from the Activities tab.
- **Update a whole building on one screen:** tap a building, then **Update all activities**. Tap the % for each activity and save once. Going above 0% fills the actual start and Done fills the actual finish, both with the **Work done on** date at the top (today unless changed). A start date already recorded is kept, and dates, notes and photos can be set per activity. A manhole, duct bank, chamber or pipe has the same button for its own activities; its updates are saved for that element and rolled up to the P6 activity.
- **Photo with the name on it:** tap anything on the map (building, manhole, duct bank, pipe, chamber...), then **Take a photo with its name**. The app adds a band under the photo with `Activity - Structure - Area`, the date and time, and the logo: the name and area come from the map, the activity is picked from its list or typed (optional). **Save photo** keeps it in the phone (on iPhone the share sheet opens: Save Image, WhatsApp...). A copy of about 200 KB goes to the team at the next sync. The **Photos** list (phone: Updates tab, office page: Photos tab) lists every photo with filters by area and date, download of one photo, or all of them as ZIP files with a list. Photos are kept until the person who took them deletes them. They do not change the progress.
- **Near me:** uses the phone's GPS (about ±3 to 10 m) and lists the structures around you, closest first.
- **Calibrate map (once, by a reviewer):** Settings > Calibrate map. Stand on a point you can find exactly on the drawing, tap it on the map, press Measure (hold still 12 seconds). Repeat at a second point at least 50 m away, ideally 100 m or more. The app checks that the distance between the points matches on the drawing and by GPS, then saves it for everyone.
- **Satellite background:** the Satellite button on the Map tab puts satellite pictures under the layout. It needs signal and a calibrated map, and shows only when `ARCGIS_API_KEY` is set in `app/config.js` (free ArcGIS Location Platform account; give the key basemap access only and limit it to the app's web address). Pictures come from Esri World Imagery and are not stored on the phone.
- The links between drawing blocks and P6 buildings are listed in `map-links.xlsx`. Tell Claude about any wrong link.
- **Networks (Infra and Raceways manholes & duct banks):** 1,452 elements from the tracking sheets (manholes, duct banks, chambers, catch basins, sumps, pipe runs) linked to 3,998 P6 activities. 1,143 are placed from their labels in the layout, 89 at their group's position (dashed outline, approximate) and 220 have no label in the drawing, so they are reached from their activity. Progress is recorded per element and activity; the P6 activity % is the amount-weighted average of its elements (equal weights where the sheet has no amount). Elements without a site update keep the tracking sheet's progress (data date 19-Nov-2026).
- When the layout drawing is revised, the map images and links need to be regenerated from the new DXF.

## Updates 3-Dec-2026

- **Site map** now uses the Mourjan dashboard layout (area plans and every building / foundation outline, site coordination layout 28-11-2026). Rebuild with `python3 tools/dash_layout.py <Mourjan_Dashboard_Export folder>`, which writes `app/data/layout.json` and `app/data/plans/*.svg`. Area buttons along the top jump to each area. Tapping a building lists only its remaining activities (in progress or not started); tapping a manhole, duct bank, pipe or drain point opens that element.
- **Part links** (Aly's link drawings, 5-Dec): after `dash_layout.py`, run `python3 tools/apply_links.py`. It splits the outdoor transformers (West / North), the GT fuel transfer bridge pads (No 01-04) and the HRSG / Steam pipe bridge footings (01-03) into parts with their own P6 activities, so tapping one part lists only its activities. HRSG-11 and HRSG-12 Footings 02/03 are not in the dashboard layout and are drawn from the PDF (about ±1.5 m). The check list is `tools/part-links.csv`.
- **Infra networks** (5-Dec, from `19- Mech ... Site Coordination layout 25-11-2026.dxf`): then run `python3 tools/infra_dxf.py "<that dxf>"`. It draws the Storm, Oily, Chemical, Sea Water and Sewage pipe routes on the map and places infra elements that were missing or approximate: labelled valve chambers, sumps (by KKS) and manholes at their labels, and the unlabelled Oily Wastewater groups by matching each pipe's length and each chamber's type. The result list is `tools/infra-placement.csv`. Pipes are now drawn along their route.
  It also places the HRSG Chemical / Oily / Storm "Zone G11-G15" items: P6 names the side of the HRSG (G11, G12 East; G13, G14 South; G15 West) and the split of each side follows the HRSG raceway groups 11-15. A zone's pipes item shows all its pipe runs, its MH-CH item all its chambers; earthworks open from the zone's pipes.
  Since 5-Dec (Aly's "HRSG Area.pdf") a zone holds only the HRSG-network items that drawing shows (`tools/hrsg_area_labels.txt`), found by label on the DXF; site Storm Water items in the HRSG area stay with their own network.
- **Tabs**: the app opens on My work, then Dashboard, Activities, Map, Concerns, Updates, Settings.
- **My work** tab: the user's buildings (recorded on in the last 30 days, or ticked; kept on the phone per project) with what is due: in progress, or expected to have started by today, and not finished. Tap one to update all its due activities. **Where I am** opens the map and finds the nearest elements.
- **Dashboard sections** are closed until opened; the summary on top shows the overall figure, the month's target and the three areas with the largest gap to plan (also on the office page).
- **Activities filters**: new "Remaining" chip. When the building is INFRA, pick Network type (Chemical / Oily / Storm / Valve chambers), then Group, then the element. For Raceways, pick Group, then the manhole or duct bank.
- **Areas of concern** tab: raise a concern with photos, tag the affected areas (and optionally buildings) or General (all buildings). Filter by area (general ones always show). The person who raised it or a reviewer can close it. The office page has an "Areas of concern" tab with Excel export. Database table `concerns` is in `supabase/schema.sql`.
- **Dashboard** tab: overall value of work, actual vs planned to date (baseline Rev.05-BL-1, values from the Mourjan dashboard), by area; and the monthly lookahead target (actual vs planned to date vs month target, by area / engineer / trade, plus the activities furthest behind). Rebuild each month with `python3 tools/dashboard_data.py <Mourjan_Dashboard_Export folder> <lookahead.xlsx> "Dec -Lookahead"`.
- Activities filters: Raceways now go Manholes / Duct banks, then Group, then the manhole or duct.
- **Batch 8 (6-Dec)**:
  - **Office Dashboard** tab, first and default. Same charts as the phone (shared `app/js/dashboard.js`); actual = P6 plus approved site updates.
  - **Concerns owner and due date**: set when raising a concern or later (by whoever raised it, the owner or a reviewer). Overdue ones are flagged, sorted first, and counted on the Concerns tab (phone: overdue and mine; office: all overdue). The phone shows a reminder once a day. Columns `owner_name`, `owner_id`, `due_date` in `concerns`.
  - **Voice input** (`app/js/voice.js`): the 🎤 next to the Activities search finds the element or activity from what is said ("GT-13 group 7 MH-01 forty percent started yesterday") and fills the form; the "Say it" button in the form fills %, actual start / finish and a note. The user checks and taps Save. Uses the phone's speech recognition, which needs a signal on most phones.
  - **P6 export**: sheet `TASK` in P6's spreadsheet import layout (row 1 field names, row 2 titles). Followed by the tracking sheets in their own layout with the site updates filled in: rebuild their template with `python3 tools/tracking_template.py <09-MRJ_Infra_Tracking_Sheet.xlsx> <01-Raceways_Part_03_...xlsx>` (writes `app/data/tracking.json`, loaded only when exporting).
- **Batch 9 (6-Dec)**:
  - **New interface**: icon tab bar, dashboard summary card, folding area/building/trade filters, tidier cards, Save pinned at the bottom of the update form; office review with Waiting / Approved / Rejected counters.
  - **Map: Site progress / Lookahead** switch above the areas. Lookahead colours each building and network element by how much of this month's lookahead target is reached (from `data/dashboard.json`); tapping a building lists its lookahead activities.
  - **Building-level voice** (building popup on the map): speak for the whole building in English or Arabic (switch EN / عربي). The Supabase Edge Function `voice-progress` (in `supabase/functions/`) asks Gemini (default model `gemini-3.5-flash-lite`, secret `GEMINI_API_KEY`, optional `GEMINI_MODEL`) to map it to the building's activities. The app records until Done is tapped (up to 5 min, `MAX_REC_SECONDS`; pauses do not stop it), the same function writes the recording out, and the text is then mapped. Without the key, offline, or when the free daily limit is used, keyword rules in `app/js/voice.js` do it. The user sees every change and confirms before anything is saved. Network activities are excluded (recorded per element).
- **Batch 10 (6-Dec) AutoCAD status drawing**: Export tab on the office page (and admin Settings on the phone) downloads one DXF with 7 layouts: buildings substructure (up to RC foundations), buildings superstructure, raceways, oily, chemical, storm, sea water networks. Buildings / pits: grey excavation not complete, red excavation complete and PC not started, cyan PC started up to screed, yellow after-screed works, green complete. Pipes / duct banks: grey, red excavation, yellow in progress, green completed. The drawing is prepared by `python3 tools/cad_template.py` (writes `app/data/cad-template.dxf` and `cad-items.json`; rerun after rebuilding layout.json or network.json); `app/js/cadexport.js` sets each shape's status layer and the legend counts.


## Batch 11 (6-Dec-2026): baseline from the XER, manpower, drawing names
- `tools/baseline_xer.py "<baseline .xer>" --fallback "<older baseline .xer>"` writes dashboard.json `values`
  ({id: [value, baseline start, baseline finish]}) and `mp` (average required manpower per day = baseline labour
  hours ÷ planned duration hours, rounded up). Activities not in the new baseline take the fallback baseline.
  Current: MRJ-WBL-Rev.05-BL-4, fallback BL-1 for 328 re-coded HRSG Auxiliaries activities. XER copies in
  project files `progress-app/baseline/`.
- Dashboard: progress curve (baseline vs current schedule, actual today), quantities planned to date vs done per
  trade, biggest slippage vs baseline. Activities: "+N d vs baseline" tag, "Behind baseline" chip; activity form
  shows baseline dates, planned % today and manpower per day.
- `tools/dxf_names.py "<annotation-report.xlsx>"` (after infra_dxf.py, before cad_template.py) checks network
  element names / positions against the annotated mechanical DXF: moves elements to their named drawing position,
  takes the drawing name for placeholder names (tracking-sheet name kept in `n0`), flags differences (`dn`, `df`),
  writes app/data/dxf-names.json (map labels when zoomed in) and tools/dxf-names-check.csv.

## Batch 12 (7-Dec-2026)
- Dashboard quantities: one Concrete line in m³ (PC, RC foundations, walls/pedestals, slabs, SOG, grout), one Insulation
  line in m² (horizontal + vertical); concrete removed from m² and metres; Ladder/Girder (m³), Finishes (m², m), Metal
  Works and Fence (m) removed; no Numbers section (`qtyLine` in js/dashboard.js).
- Concerns: `start_date` column (applied 7-Dec), editable on the phone and office page, in the Excel export.

## Projects (8-Dec-2026): Mourjan and Yanbu Substation

- Tap the project name at the top of the phone app (or Settings > Project) to switch. The office page has a project list next to its title. A link can open a project directly: `?project=yanbu`.
- Each project has its own data folder (`app/data/` for Mourjan, `app/data/yanbu/` for Yanbu), its own phone database (updates, photos, concerns and map calibration are kept apart) and its own rows on the server (column `project` = `mrj` or `yanbu` in `progress_entries`, `concerns`, `map_calibration`).
- **Yanbu data**: `python3 tools/yanbu_xer.py "<update .xer>" "<baseline .xer>" [YYYY-MM]` writes `app/data/yanbu/activities.json` and `dashboard.json`. Construction activities only (776 in the 02-Dec-2026 update). Area = WBS level 2, building = the structure's WBS node, trade = code "CC5 - Sub.Trade". Value of work = resource "HE-P" from the baseline (Rev.02, 43.5M SAR). The lookahead is worked out from the schedule (activities planned in the month) until there is an agreed lookahead sheet. Infra is kept as plain activities (no per-element network tracking).
- **Yanbu lookahead** (8-Dec): add `--lookahead "<Dec-26 Target .xlsm>"` to `tools/yanbu_xer.py`. The target sheet lists the month's activities but holds no target %, so target = 100% when the sheet's finish is in the month, else the share of the remaining duration that falls in the month.
- **Yanbu map**: `python3 tools/yanbu_layout.py "<02-YANBU Co-ordination Drawings ....dxf>" --boundaries "<edited boundaries dxf>" --raceway-pdf "<Raceways & Trenches PDF plot>"` (the PDF gives the real-width duct banks and trenches; needs pdfplumber + shapely) then `python3 tools/cad_template.py yanbu`. Outlines are read off the drawing at its KKS labels (list in the tool); oily, storm and sewage networks come from their IFC blocks. Not on the drawing: cable trenches, duct banks, sleepers, service / potable water tank and pumps, chemical / potable / service / irrigation networks, roads, parking shed.

## Mourjan status of 03-Dec-2026 (10-Dec-2026)
Starting status for recording progress in the app from 10-Dec. Sources (project files `progress-app/source/`):
- **Infra**: `15-MRJ_Infra_Tracking_Sheet.xlsx` (same elements as sheet 11, progress to 03-Dec; its "Data date" cell still
  reads 19-Nov). The HRSG Oily / Storm zone split was applied again: `tools/split_hrsg_zones.py` needs the network.json
  from before the split (commit 22fb9c0), so run it in a worktree of that commit → `15-... (HRSG split).xlsx`. Then
  `python3 tools/infra_tracking.py "<15 split>" --data-date 2026-12-03`. Only the element progress changed (431 rows),
  so the map placement steps (infra_dxf / dxf_names / cad_template) were not needed.
- **Raceways**: `python3 tools/raceways_tracking.py "<Raceways Update - Activity Tracker.xlsx>"` refreshes amount, %,
  actual start / finish of each manhole / duct bank activity (rows sharing an element activity are combined).
- **Lookahead and week-1 actuals**: `python3 tools/lookahead_mrj.py "<16-Mrj Civil Lookahead target ....xlsx>" "Dec -Lookahead" --actuals 2026-12-03`
  refreshes the month's lookahead and raises the % of the non-network activities whose "Actual % Complete To date" is
  higher (actual dates estimated from the lookahead dates, capped at 03-Dec). Report: `tools/lookahead-actuals.csv`.
- Then `python3 tools/tracking_template.py "<15 split>" "<raceways tracker>"` for the export tabs.

## Voice notes (23-Dec-2026)
`app/js/voicenote.js`: record (up to 5 min), play and download. Separate from `voice.js` (speech → progress).
- **Building** (site map → tap a building): table `voice_notes` + bucket `voice-notes`. Kept `NOTE_DAYS` = 6 days from the
  recording; then hidden on every phone, and the first phone that syncs afterwards deletes the file and the row on the server.
  The same 6 days is in the delete policies (`supabase/schema.sql` section 10): change both together.
- **All notes**: phone Updates tab › All voice notes, office Voice notes tab. Download all = one ZIP of the notes shown plus `Voice notes list.csv`.
- **Concern**: columns `voice_path / voice_mime / voice_seconds` on `concerns`; not deleted automatically. The title is optional when a voice note is recorded.

## Mourjan update of 23-Dec-2026 (schedule UP.04-10, layout v45, tracking sheet 43)
Sources are in project files `progress-app/source/`. Rebuild in this order:
1. `tools/tracker_mrj.py "<43-Tracking sheet.xlsx>" "<cleaned.xlsx>"`: brings the combined tracking workbook to the
   sheet names and date formats the other tools read (`--buildings <csv>` lists its Buildings tab against P6).
2. `tools/mrj_xer.py "<update .xer>"` → activities.json (construction works only; dewatering is left out).
3. `tools/infra_tracking.py "<cleaned>" --data-date 2026-12-23`, then `tools/raceways_tracking.py "<cleaned>" --add`.
4. `tools/layout_v45.py "<unzipped handoff folder>"` → layout.json, network.json positions, plans/cw.svg. 3D is ignored.
   Every change is listed in `tools/layout-v45-changes.csv`.
   Then `python3 tools/link_shapes.py`: the package puts all valve chambers of a GT on one spot; this puts each on its own
   outline, and links outlines drawn twice (MH-08 / MH-8).
5. `tools/baseline_xer.py "<BL-4 .xer>" --update "<update .xer>"`: activities that are not in the baseline take the
   update's own start and finish as planned dates (Aly, 23-Dec). Values of work come from the update for all activities.
6. `tools/lookahead_handoff.py "<handoff>/lookahead_jan27.json" 2027-01`, `tools/shop_drawings.py`,
   `tools/cad_template.py`, `tools/tracking_template.py "<cleaned>" "<cleaned>"`.
7. `tools/links.py mrj "<update .xer>" "<BL-4 .xer>"` → links.json (suggested dates, below).

**Older site updates**: an update recorded before the data date (P6 17-Dec, tracking sheet 23-Dec) gives way to the
new base only when the base % is higher (`superseded` in js/project.js). Nothing is deleted from the server.

## Several structures, one update (23-Dec-2026)
Site map › **Select several**: tap manholes, duct banks, pipes or buildings, then **Update N together** gives a work step
(e.g. Excavation) one % and date for all of them. One normal update is saved per structure, so review and export are unchanged.
- The same step is found in each structure by its activity name: `app/js/steps.js` drops the structure part of the name and
  evens out spelling. When a new schedule brings new wording, add it there.
- A recorded start is kept. A structure already above the new % is left out unless it is ticked.

## Suggested dates for earlier activities (23-Dec-2026)
On **Update all activities**, marking an activity Done (or one already done) suggests dates for the earlier activities of
the same structure that have no finish yet (`app/js/backdate.js`). Nothing is saved until **OK** on the row or **OK to all**.
- Order: the P6 links of the current update, inside the structure only. Duration: baseline (the update's own for activities
  not in the baseline). Days: each activity's P6 calendar, so Fridays and holidays are skipped.
- Recorded dates stay. A started activity keeps its start and gets a finish only. The activity marked Done gets its start
  counted back too, when it has none.
- A P6 activity shared by several manholes or pipes: one of them takes its share of the duration (rounded up), and steps
  that P6 overlaps across the group (start-start with finish-finish) follow each other.
- After a new P6 update: `python3 tools/links.py mrj|yanbu "<update .xer>" "<baseline .xer>"`.

## Map filters in the Activities tab (23-Dec-2026)
Choosing an area or Buildings / Raceways / Infra works on the site map sets the same filters in the Activities tab
(`mapToFilters` in js/app.js), and clears its building, trade, group and search. Changes made in Activities stay until the next choice
on the map. Cooling towers 10 and 20 share one P6 area, so their P6 building is set as well.

## Status without some activities (23-Dec-2026)
Site map › **Status without…**: tick work types (Ladder, Backfilling, ...) or single activities and the map colours every
building, manhole, duct bank and pipe as if they were not there, e.g. a manhole missing only its ladder turns green. Display
only: recorded progress, dashboard and exports do not change, and it is off again when the app is reopened.
- Activities are matched by name (`stepOf` in `app/js/steps.js`) and listed under work types (`workType`, same file). New wording
  in a new schedule that lands under "Other" gets its word added there.

## Outlines without a tracked item of their own (23-Dec-2026)
Some outlines on the map (pipes and drain points from the drawing, Valve Chamber 04) have no line in the tracking sheet. A tap
opens the nearest item of the same network, otherwise the whole group, where **Update all activities of its N network items**
gives a work step one % and date for the items ticked (the Select several screen).

## Data date and month by month (24-Dec-2026)
Dashboard › **Data date › Change** (reviewers and admins, phone or office page): planned and actual are read up to that day. One date per
project, shared by the team (`project_settings`, supabase/schema.sql section 12; `app/js/datadate.js`). "Today" moves on every day.
It also sets the planned % on activities. Exports, due lists and overdue concerns keep using today.
- **Month by month**: planned (baseline) and actual value of work per month, for the project or one area, with the month's
  areas or buildings and a table of all months (`monthlyHtml` in `app/js/dashboard.js`).
- Actual by month: P6 and the updates keep only the latest %, so each activity's (or network element's) % is spread evenly from
  its actual start to its actual finish, or to the day the % was recorded while it is open (`piece`). Checked against the P6 data
  held at 26-Nov and 3-Dec (activities outside the networks): within about 1 point.

## My location on the map (24-Dec-2026)
While the site map is open the phone's position is followed and drawn as a blue dot (`app/js/mylocation.js`, `trackMe` / `drawMe` in
`app/js/app.js`). It stops when another tab or app is opened, to save battery, and needs the project's GPS calibration.
- Outside the part of the map on screen: an arrow at the edge with the distance; a tap goes there. The map never moves by itself.
- Grey dot: last known position, no GPS at the moment. A note above the map buttons says so, or that location is off, weak or far away.

## Easier updates (24-Dec-2026)

- **Upload after every save** (`push` in `app/js/app.js`): when there is internet, what was saved uploads at once, quietly. A failed upload is tried again within a minute, when the signal returns and when the app is opened. The team's progress still downloads once a day or with Sync now.
- **Saving does not wait for GPS**: the position is added in the background, before the upload.
- **Undo last save**: a button in the message after saving, and in Updates for 24 hours. All records of one Save share a `save_id` on the phone. Updates already uploaded are taken back from the server (needs internet), except those the office has already reviewed.
- **Sent back by the office**: rejected updates no longer count on the phone that recorded them; they are listed with the reason in Updates and on My work until corrected or dismissed.
- **Weekly round** (`app/js/round.js`): structures with work under way or due to start by the end of the week. Covered = an update in the week, or **No change** (table `site_visits`). Shown on My work, on the map (Weekly round), and on the office page. The week starts on `WEEK_START` in `app/config.js` (6 = Saturday).
- **Quick confirm** (`app/js/confirm.js`): asks about activities expected to have started or finished by today. Done uses the expected finish date unless changed. Not yet counts as checked for the week and the question returns the next week.
- Database: section 13 of `supabase/schema.sql`.

## Remaining / Completed filter while updating (24-Dec-2026)

**Update all activities** has a filter at the top: **Remaining** (opens first), **Completed** and **All**, each with its count.
Tap a completed activity to correct its % or dates. Changes made under one filter stay when switching, and Save takes them all.
For several structures or a network group, **Completed** lists each finished step with its structures and dates, to read only.

## Completed work without IRs (24-Dec-2026)

`tools/ir_log.py` reads the civil IR log workbook and matches every inspection request to an activity, or to an activity on one manhole,
duct bank, chamber or pipe, and writes `app/data/irs.json` (Mourjan only). Run it again with each new log, and after a schedule,
layout or tracking sheet rebuild, then bump `app/sw.js`:

    python3 tools/ir_log.py "<10 Inspection Request log Civil Scope.xlsx>" [--dump out.json]

- A match needs the same area, structure and work step. An uncertain one is `check` and is never shown as missing.
- Steps the log never has IRs for (curing, formwork removal, scaffolding, epoxy paint, embedded parts in manholes, bedding of pits...)
  are left out. A closed release IR also counts for concrete pouring. The rules are in `STEPS` and the comments of the tool.
- The file holds IR numbers, types, dates and status only: no descriptions and no names, because the app's data files are public.
- In the app (`app/js/irs.js`): chip **Completed without IR** in Activities, **IRs** on the site map, the missing ones in a structure's
  sheet, and the IRs found in the activity details. Not counted (Aly, 24-Dec): backfilling of buildings and raceways,
  and excavation of the Gas Turbine and HRSG buildings (`irLeftOut` in `app/js/app.js`). Whether work is complete always comes from the live progress.

## Tracking sheet export (24-Dec-2026)

Export > **Download tracking sheet** (office page and phone Settings, reviewers, Mourjan only) gives the team's own workbook
("Tracking sheet almourjan Civil") back with the app's progress filled in: `app/js/trackexport.js`. The workbook is **not in this
repository** (it holds rates and amounts): a reviewer uploads it on the same screen, it is kept in the private Supabase bucket
`tracking-sheets` (`supabase/schema.sql` section 14), and a newer sheet can be uploaded at any time without a rebuild.

- Tabs are found by their column titles: Buildings ("Activity ID_DIV", "Actual%"), R.Activity Tracker, Element Activities, Sumps.
  Only Actual Start, Actual Finish, % and the Buildings "Daily Activity date" are written, in the workbook's XML, so
  slicers, charts and formulas stay. Filters are cleared so filled rows are visible. Excel recalculates on opening.
- A site update older than the sheet's last save counts only where it is ahead of the sheet; a newer one always counts.
- HRSG Oily / Storm zone rows get the average of the zone's pipes / chambers.
- The Excel import reads this workbook too. In Buildings a row whose dates differ from P6 but whose % does not is no change.
