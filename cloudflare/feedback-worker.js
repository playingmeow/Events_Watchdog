// Events Watchdog feedback endpoint (Cloudflare Worker).
// Secret: GITHUB_TOKEN (contents:read/write). Event IDs are not authentication.
// Deploy separately from the NLB worker. No GitHub token is exposed to the browser.
const REPO = "playingmeow/Events_Watchdog";
const FILE = "feedback.json";
const WATCHES = new Set(["heartbeat-bedok", "our-tampines-hub"]);
const encoder = new TextEncoder();

function response(body, status = 200, type = "text/html; charset=utf-8") {
  return new Response(body, { status, headers: { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" } });
}
function decodeBase64(value) {
  return Uint8Array.from(atob(value.replace(/\n/g, "")), c => c.charCodeAt(0));
}
function encodeBase64(bytes) {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}
async function github(env, method, body, sha) {
  const url = "https://api.github.com/repos/" + REPO + "/contents/" + FILE;
  const headers = { "authorization": "Bearer " + env.GITHUB_TOKEN, "accept": "application/vnd.github+json", "user-agent": "Events-Watchdog-Feedback", "x-github-api-version": "2022-11-28" };
  if (method === "PUT") headers["content-type"] = "application/json";
  const r = await fetch(url, { method, headers, body: body ? JSON.stringify({ message: "chore: record Not Interested feedback", content: encodeBase64(encoder.encode(JSON.stringify(body, null, 2) + "\n")), sha }) : undefined });
  if (!r.ok) throw new Error("GitHub update failed: " + r.status);
  return r.json();
}

function awayPreview() {
  return `<section id="away-periods"><h2>Away-period preview</h2>
    <p>Enter each padded start and end in Singapore time. Saved periods are shared across devices and highlight home-only reminder clashes.</p>
    <div id="trip-list" aria-live="polite"></div>
    <p id="trip-empty" role="status" hidden>No shared away periods are saved yet. If you saved one in this browser before the update, use “Import saved periods from this browser”.</p>
    <button type="button" id="import-trips">Import saved periods from this browser</button>
    <button type="button" id="add-trip">Add away period</button>
    <button type="button" id="save-trips">Save changes</button>
    <p id="trip-preview" role="status"></p><p id="away-result" role="status"></p></section>
    <style>
      .trip-clash{color:#a41123;font-weight:bold}
      #trip-list{display:grid;gap:10px;margin:12px 0}
      .trip-card{border:1px solid #ddd;border-radius:8px;padding:12px;display:grid;grid-template-columns:1fr 1fr auto;gap:10px;align-items:end}
      .trip-card label{display:grid;gap:4px}
      .trip-card input{box-sizing:border-box;width:100%;min-width:0;padding:8px}
      .trip-actions{display:flex;gap:8px}
      @media(max-width:560px){.trip-card{grid-template-columns:1fr}.trip-actions{justify-content:flex-start}}
    </style>
    <script>
      document.addEventListener("DOMContentLoaded", () => {
        const list = document.getElementById("trip-list");
        const empty = document.getElementById("trip-empty");
        const result = document.getElementById("away-result");
        const preview = document.getElementById("trip-preview");
        const storageKey = "meow-away-trips";
        let trips = [];
        const newId = () => (window.crypto && crypto.randomUUID)
          ? crypto.randomUUID()
          : "trip-" + Date.now() + "-" + Math.random().toString(36).slice(2);
        const validRange = (start, end) => /^\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d$/.test(start) &&
          /^\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d$/.test(end) && start < end;
        function highlight() {
          const valid = trips.filter(t => !t.deleted && validRange(t.start, t.end));
          let count = 0;
          for (const row of document.querySelectorAll("[data-home-alert]")) {
            const alert = row.dataset.homeAlert;
            const clash = Boolean(alert && valid.some(t => t.start <= alert && alert < t.end));
            const cell = row.cells[1];
            cell.classList.toggle("trip-clash", clash);
            cell.querySelector(".trip-label")?.remove();
            if (clash) {
              const label = document.createElement("span");
              label.className = "trip-label";
              label.textContent = " · Overlaps trip";
              cell.append(label);
              count++;
            }
          }
          preview.textContent = valid.length ? count + " home-only reminder(s) overlap." : "";
        }
        function render() {
          list.replaceChildren();
          trips.forEach((trip, index) => {
            if (trip.deleted) return;
            const card = document.createElement("div");
            card.className = "trip-card";
            card.dataset.tripId = trip.id;
            const fromLabel = document.createElement("label");
            fromLabel.append("Away period " + (index + 1) + " — From");
            const from = document.createElement("input");
            from.type = "datetime-local";
            from.value = trip.start || "";
            const updateStart = () => { trip.start = from.value; trip.dirty = true; highlight(); };
            from.addEventListener("input", updateStart);
            from.addEventListener("change", updateStart);
            fromLabel.append(from);
            const untilLabel = document.createElement("label");
            untilLabel.append("Until");
            const until = document.createElement("input");
            until.type = "datetime-local";
            until.value = trip.end || "";
            const updateEnd = () => { trip.end = until.value; trip.dirty = true; highlight(); };
            until.addEventListener("input", updateEnd);
            until.addEventListener("change", updateEnd);
            untilLabel.append(until);
            const actions = document.createElement("div");
            actions.className = "trip-actions";
            const remove = document.createElement("button");
            remove.type = "button";
            remove.textContent = "Remove";
            remove.addEventListener("click", () => {
              if (trip.saved) trip.deleted = true;
              else trips = trips.filter(item => item !== trip);
              trip.dirty = true;
              render();
              highlight();
            });
            actions.append(remove);
            card.append(fromLabel, untilLabel, actions);
            list.append(card);
          });
          empty.hidden = trips.some(t => !t.deleted);
          highlight();
        }
        async function sendChanges(changes) {
          const response = await fetch("/travel-periods", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({changes})
          });
          const data = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(data.error || "The shared trip record could not be saved.");
          return data;
        }
        async function loadTrips(manualImport = false) {
          const response = await fetch("/travel-periods", { cache: "no-store" });
          if (!response.ok) throw new Error("The shared trip record could not be loaded.");
          const data = await response.json();
          trips = (data.trips || []).map(t => ({id:t.id, start:t.start, end:t.end, saved:true, dirty:false}));
          let legacy = [];
          try {
            const old = JSON.parse(localStorage.getItem(storageKey) || "[]");
            legacy = Array.isArray(old) ? old.filter(r => Array.isArray(r) && validRange(r[0], r[1])) : [];
          } catch (error) {
            if (manualImport) throw new Error("Could not read this browser’s saved periods: " + error.message);
          }
          // Import legacy browser dates only when no shared periods exist.
          // After a save, localStorage may still contain stale times; re-importing
          // them could create near-duplicate shared periods.
          const toMigrate = trips.length ? [] : legacy
            .map(([start, end]) => ({id:newId(), start, end}));
          if (toMigrate.length) {
            await sendChanges(toMigrate.map(trip => ({action:"upsert", trip})));
            const refreshed = await fetch("/travel-periods", {cache:"no-store"});
            if (!refreshed.ok) throw new Error("The periods were sent, but the shared record could not be reloaded. Refresh the dashboard.");
            const saved = await refreshed.json();
            trips = (saved.trips || []).map(t => ({id:t.id, start:t.start, end:t.end, saved:true, dirty:false}));
            result.textContent = "Imported " + toMigrate.length + " saved period(s) from this browser.";
          } else if (manualImport && !legacy.length) {
            result.textContent = "No older saved periods were found in this browser. Add an away period to create one.";
          } else if (manualImport && legacy.length) {
            result.textContent = trips.length
              ? "Shared away periods already exist; browser-saved dates were left alone to avoid duplicates."
              : "These browser-saved periods are already in shared memory.";
          } else result.textContent = "";
          render();
        }
        document.getElementById("import-trips").addEventListener("click", async event => {
          const button = event.currentTarget;
          button.disabled = true;
          result.textContent = "Checking this browser for saved periods…";
          try {
            await loadTrips(true);
          } catch (error) {
            result.textContent = error.message;
          } finally {
            button.disabled = false;
          }
        });
        document.getElementById("add-trip").addEventListener("click", () => {
          trips.push({id:newId(), start:"", end:"", saved:false, dirty:true});
          render();
          list.lastElementChild?.querySelector("input")?.focus();
        });
        document.getElementById("save-trips").addEventListener("click", async () => {
          // Validate the actual visible picker values, then synchronize them
          // to the active trips by rendered row order before building the save.
          const cards = Array.from(list.querySelectorAll(".trip-card"));
          const active = trips.filter(t => !t.deleted);
          if (cards.length !== active.length) {
            result.textContent = "The away periods could not be matched. Refresh the dashboard and try again.";
            return;
          }
          for (let i = 0; i < cards.length; i++) {
            const trip = active[i];
            const fields = cards[i].querySelectorAll('input[type="datetime-local"]');
            if (fields.length !== 2) {
              result.textContent = "The away-period date fields could not be read. Refresh the dashboard and try again.";
              return;
            }
            const start = fields[0].value;
            const end = fields[1].value;
            if (trip.start !== start || trip.end !== end) trip.dirty = true;
            trip.start = start;
            trip.end = end;
            if ((trip.saved && (!start || !end)) ||
              ((start || end) && !validRange(start, end))) {
              result.textContent = "Each away period needs a start and a later end.";
              return;
            }
          }
          const pending = trips.filter(t => t.dirty);
          if (!pending.length) {
            result.textContent = "No changes to save.";
            return;
          }
          const changes = pending
            .filter(t => t.deleted || t.start || t.end)
            .map(t => t.deleted
              ? {action:"delete", id:t.id}
              : {action:"upsert", trip:{id:t.id, start:t.start, end:t.end}});
          if (!changes.length) {
            trips = trips.filter(t => t.saved || t.start || t.end);
            render();
            result.textContent = "Enter dates for an away period before saving.";
            return;
          }
          const button = document.getElementById("save-trips");
          button.disabled = true;
          try {
            await sendChanges(changes);
            await loadTrips();
            result.textContent = "Changes saved and available on your other devices.";
          } catch (error) {
            result.textContent = error.message + " Any earlier changes in this save are already stored.";
          } finally {
            button.disabled = false;
            render();
          }
        });
        loadTrips().catch(error => {
          result.textContent = error.message + " You can retry by refreshing the dashboard.";
        });
      });
    </script>`;
}

async function travelPeriods(request, env) {
  const api = "https://api.github.com/repos/" + REPO + "/contents/travel_periods.json";
  const headers = { authorization: "Bearer " + env.GITHUB_TOKEN, accept: "application/vnd.github+json",
    "user-agent": "Events-Watchdog-Travel-Periods", "x-github-api-version": "2022-11-28" };
  const json = (body, status = 200) => new Response(JSON.stringify(body), {
    status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
      "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" }
  });
  async function load() {
    const res = await fetch(api, {headers});
    if (res.status === 404) return {sha:null, trips:[]};
    if (!res.ok) throw new Error("Travel-period read failed: " + res.status);
    const file = await res.json();
    const data = JSON.parse(new TextDecoder().decode(decodeBase64(file.content)));
    return {sha:file.sha, trips:Array.isArray(data.trips) ? data.trips : []};
  }
  if (request.method === "GET") {
    try { return json({trips:(await load()).trips}); }
    catch { return json({error:"Could not load the shared trip record."}, 503); }
  }
  if (request.method !== "POST") return json({error:"Method not allowed."}, 405);
  let input;
  try {
    const raw = await request.text();
    if (raw.length > 1000000) return json({error:"The trip update is too large."}, 413);
    input = JSON.parse(raw);
  } catch { return json({error:"Invalid JSON request."}, 400); }
  const validId = id => typeof id === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(id);
  const validDate = value => typeof value === "string" &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value) && !Number.isNaN(Date.parse(value));
  if (!Array.isArray(input.changes) || !input.changes.length) return json({error:"No trip changes supplied."}, 400);
  for (const change of input.changes) {
    if (!change || typeof change !== "object") return json({error:"Invalid trip change."}, 400);
    if (change.action === "upsert") {
      const t = change.trip;
      if (!t || !validId(t.id) || !validDate(t.start) || !validDate(t.end) || t.start >= t.end)
        return json({error:"Enter a valid start and a later end for each away period."}, 400);
    } else if (change.action === "delete") {
      if (!validId(change.id)) return json({error:"Invalid away-period ID."}, 400);
    } else return json({error:"Unsupported trip update."}, 400);
  }
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const current = await load();
      const trips = current.trips.filter(t => t && validId(t.id));
      for (const change of input.changes) {
        if (change.action === "upsert") {
          const trip = {id:change.trip.id, start:change.trip.start, end:change.trip.end};
          const index = trips.findIndex(t => t.id === trip.id);
          if (index >= 0) trips[index] = trip;
          else trips.push(trip);
        } else {
          const index = trips.findIndex(t => t.id === change.id);
          if (index >= 0) trips.splice(index, 1);
        }
      }
      const payload = {message:"chore: update saved away periods",
        content:encodeBase64(encoder.encode(JSON.stringify({trips}, null, 2) + "\n"))};
      if (current.sha) payload.sha = current.sha;
      const saved = await fetch(api, {method:"PUT", headers:{...headers, "content-type":"application/json"},
        body:JSON.stringify(payload)});
      if (saved.ok) return json({ok:true});
      if (saved.status === 409 || saved.status === 422) continue;
      throw new Error("Travel-period update failed: " + saved.status);
    } catch (error) {
      if (attempt === 4 || !String(error).includes("409") && !String(error).includes("422"))
        return json({error:"Could not save the shared trip record. Please try again."}, 503);
    }
  }
  return json({error:"The shared trip record changed repeatedly. Please try again."}, 409);
}

async function dashboard(env) {
  const api = "https://api.github.com/repos/" + REPO + "/contents/maintenance.json";
  const r = await fetch(api, {headers:{authorization:"Bearer "+env.GITHUB_TOKEN,accept:"application/vnd.github+json","user-agent":"Meow-Dashboard"}});
  if (!r.ok) return response("Dashboard unavailable",503,"text/plain");
  const file = await r.json();
  const data = JSON.parse(new TextDecoder().decode(decodeBase64(file.content)));
  const today = new Date(Date.now()+8*3600000).toISOString().slice(0,10);
  const esc = s => String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
  const days = (a,b) => Math.round((Date.parse(a+"T00:00:00Z")-Date.parse(b+"T00:00:00Z"))/86400000);
  const rows = data.tasks.filter(t=>t.enabled!==false).map(t=>{
    let due,summary;
    let frequency = t.interval_days ? `Every ${t.interval_days} ${t.interval_days === 1 ? "day" : "days"}` : "Once";
    if(t.kind==="daily"){
      frequency="Daily";
      due=t.initial_due;
      const elapsed=Math.max(0,days(today,due)+1);
      const taken=(t.completed_dates||[]).filter(d=>d>=due&&d<=today).length;
      summary=elapsed ? taken+"/"+elapsed+" days ("+Math.round(taken/elapsed*100)+"%)" : "Starts "+due;
      due=today;
    }else if(t.kind==="monthly_day"){
      const day=t.day_of_month;
      frequency="Monthly (day "+day+")";
      const current=today.slice(0,8)+String(day).padStart(2,"0");
      const prev=new Date(Date.parse(today.slice(0,8)+"01T00:00:00Z"));
      prev.setUTCMonth(prev.getUTCMonth()-1);
      const previous=prev.toISOString().slice(0,8)+String(day).padStart(2,"0");
      const cycle=current<=today?current:previous;
      due=cycle<t.initial_due?t.initial_due:cycle;
      summary="Completed cycles: "+(t.completed_cycles||[]).length;
      if(cycle>=t.initial_due && (t.completed_cycles||[]).includes(cycle)) summary+="; current cycle done";
    }else{
      due=t.last_done&&t.interval_days ? new Date(Date.parse(t.last_done+"T00:00:00Z")+t.interval_days*86400000).toISOString().slice(0,10) : t.initial_due;
      const h=t.history||[];
      summary=h.length+" completions; "+h.filter(x=>x.days_late===0).length+" on time; "+h.reduce((s,x)=>s+(x.days_late||0),0)+" late days";
    }
    const monthlyDone=t.kind==="monthly_day" && (t.completed_cycles||[]).includes(due);
    const status=monthlyDone ? "Done this cycle" : t.kind==="daily" && today<t.initial_due ? "Starts "+t.initial_due : t.kind==="daily"&&(t.completed_dates||[]).includes(today) ? "Done today" : due<=today ? "Due / overdue" : "Next "+due;
    const homeOnly = /^(princess-antiflea|honey-antiflea|dust-bag)$/.test(t.id) ||
      /roller|hepa filter|fan cleaning|clean.*fan|clean sensors|brush wear/i.test(t.name);
    const alertDate = due < today ? today : due;
    const alert = homeOnly && /^\d{4}-\d{2}-\d{2}$/.test(alertDate) ? alertDate + "T09:30" : "";
    return '<tr data-home-alert="'+alert+'"><td>'+esc(t.name)+'</td><td>'+esc(status)+"</td><td>"+esc(frequency)+"</td><td>"+esc(summary)+"</td></tr>";
  }).join("");
  return response('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Meow Accountability</title><style>body{font:16px system-ui;max-width:850px;margin:32px auto;padding:0 16px}table{border-collapse:collapse;width:100%}td,th{padding:12px;border-bottom:1px solid #ddd;text-align:left}</style><h1>Meow Accountability</h1><p>Today: '+today+'</p>'+awayPreview()+'<table><tr><th>Task</th><th>Status</th><th>Frequency</th><th>History</th></tr>'+rows+'</table><p><small>Daily completion is counted only when Done is tapped; it does not prove consumption.</small></p>');
}

async function maintenanceDone(request, env, url) {
  const taskId = url.searchParams.get("task") || "";
  if (!/^[a-z0-9-]{1,40}$/.test(taskId)) return response("Invalid task", 400, "text/plain");
  const api = "https://api.github.com/repos/" + REPO + "/contents/maintenance.json";
  const headers = { authorization: "Bearer " + env.GITHUB_TOKEN, accept: "application/vnd.github+json",
    "user-agent": "Events-Watchdog-Maintenance", "x-github-api-version": "2022-11-28" };
  async function load() {
    const res = await fetch(api, { headers });
    if (!res.ok) throw new Error("Maintenance read failed: " + res.status);
    const file = await res.json();
    return { sha: file.sha, data: JSON.parse(new TextDecoder().decode(decodeBase64(file.content))) };
  }
  try {
    if (request.method === "GET") {
      const { data } = await load();
      const task = data.tasks.find(t => t.id === taskId);
      if (!task) return response("Unknown task", 404, "text/plain");
      const safeName = task.name.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
      return response('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Maintenance</title><h2>Mark maintenance done?</h2><p>' + safeName + '</p><form method="POST"><button type="submit">Confirm Done</button></form>');
    }
    if (request.method !== "POST") return response("Method not allowed", 405, "text/plain");
    for (let attempt = 0; attempt < 3; attempt++) {
      const { sha, data } = await load();
      const task = data.tasks.find(t => t.id === taskId);
      if (!task) return response("Unknown task", 404, "text/plain");
      const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
      if (task.kind === "monthly_day") {
        const cycle = url.searchParams.get("cycle") || "";
        const day = task.day_of_month;
        const current = today.slice(0,8) + String(day).padStart(2,"0");
        const prev = new Date(Date.parse(today.slice(0,8)+"01T00:00:00Z"));
        prev.setUTCMonth(prev.getUTCMonth()-1);
        const previous = prev.toISOString().slice(0,8)+String(day).padStart(2,"0");
        const active = current <= today ? current : previous;
        if (active < task.initial_due || cycle !== active) return response("This reminder belongs to an old or inactive cycle.",409,"text/plain");
        task.completed_cycles ||= [];
        if (task.completed_cycles.includes(cycle)) return response("<h2>Already Done for this cycle!</h2>");
        task.completed_cycles.push(cycle);
        task.history ||= [];
        task.history.push({done:today,due:cycle,days_late:Math.max(0,Math.round((Date.parse(today+"T00:00:00Z")-Date.parse(cycle+"T00:00:00Z"))/86400000))});
      } else if (task.kind === "daily") {
        task.completed_dates ||= [];
        if (task.completed_dates.includes(today)) return response("<h2>Already marked Done today!</h2>");
        task.completed_dates.push(today);
      } else {
        if (task.last_done === today) return response("<h2>Already marked Done today!</h2>");
        const due = task.last_done && task.interval_days ? new Date(Date.parse(task.last_done + "T00:00:00Z") + task.interval_days * 86400000).toISOString().slice(0,10) : task.initial_due;
        task.history ||= [];
        task.history.push({done:today, due, days_late:Math.max(0,Math.round((Date.parse(today+"T00:00:00Z")-Date.parse(due+"T00:00:00Z"))/86400000))});
        task.last_done = today;
      }
      const payload = { message: "chore: complete maintenance " + taskId,
        content: encodeBase64(encoder.encode(JSON.stringify(data, null, 2) + "\n")), sha };
      const result = await fetch(api, { method: "PUT",
        headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(payload) });
      if (result.ok) return response(task.kind==="monthly_day" ? "<h2>Saved!</h2><p>No more nags until the next scheduled cycle.</p>" : "<h2>Saved!</h2><p>Countdown restarted from today.</p>");
      if (result.status !== 409 && result.status !== 422) throw new Error("Maintenance update failed: " + result.status);
    }
    throw new Error("Concurrent updates");
  } catch (err) {
    return response("Could not save maintenance. Please try again later.", 503, "text/plain");
  }
}

export default {
  async fetch(request, env) {
    if (!env.GITHUB_TOKEN) return response("Not configured", 503, "text/plain");
    const url = new URL(request.url);
    if (url.pathname === "/dashboard" && request.method === "GET") return dashboard(env);
    if (url.pathname === "/travel-periods") return travelPeriods(request, env);
    if (url.pathname === "/maintenance/done") return maintenanceDone(request, env, url);
    if (url.pathname !== "/dismiss") return response("Not found", 404, "text/plain");
    const watch = url.searchParams.get("watch") || "";
    const key = url.searchParams.get("key") || "";
    if (!WATCHES.has(watch) || !/^[a-f0-9]{24}$/.test(key)) return response("Invalid link", 400, "text/plain");
    if (request.method === "GET") {
      return response('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Events Watchdog</title><h2>Not Interested?</h2><p>This will hide future alerts about this specific event.</p><form method="POST"><button type="submit">Confirm Not Interested</button></form>');
    }
    if (request.method !== "POST") return response("Method not allowed", 405, "text/plain");
    try {
      const stateUrl = "https://api.github.com/repos/" + REPO + "/contents/state.json";
      const stateRes = await fetch(stateUrl, { headers: { authorization: "Bearer " + env.GITHUB_TOKEN, accept: "application/vnd.github+json", "user-agent": "Events-Watchdog-Feedback" } });
      if (!stateRes.ok) throw new Error("Could not read event catalog");
      const stateFile = await stateRes.json();
      const state = JSON.parse(new TextDecoder().decode(decodeBase64(stateFile.content)));
      const catalog = state.event_catalog?.[watch]?.[key];
      if (!catalog || typeof catalog.text !== "string") return response("Event not recorded yet. Please try later.", 404, "text/plain");
      for (let attempt = 0; attempt < 3; attempt++) {
        const file = await github(env, "GET");
        const feedback = JSON.parse(new TextDecoder().decode(decodeBase64(file.content)));
        const entries = feedback[watch] ||= [];
        if (entries.some(e => e.key === catalog.story_key)) return response("<h2>Already marked Not Interested</h2>");
        entries.push({ key: catalog.story_key, text: catalog.text, date: new Date().toISOString().slice(0, 10) });
        try {
          await github(env, "PUT", feedback, file.sha);
          return response("<h2>Saved!</h2><p>You will not be notified again about this event.</p>");
        } catch (err) {
          if (attempt === 2 || !String(err).includes("409")) throw err;
        }
      }
    } catch (err) {
      return response("Could not save feedback. Please try again later.", 503, "text/plain");
    }
  }
};

// Production deploys from main through Cloudflare Workers Builds.


