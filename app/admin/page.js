"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { supabase } from "../../lib/supabaseClient";
import { requireAdmin, fetchAll, localDateKey, startOfLocalDay } from "../../lib/adminAuth";
import { isMySite } from "../../lib/sites";
import { formatMobile } from "../../lib/mobile";
import AdminNav from "./AdminNav";

// Admin landing page (v1.10.0): where every coordinator is today, and what needs a look.
// The full record of past days, the CSV export and the leave list are on /admin/records.

const REASON_LABELS = { day_off: "Day off", sick_leave: "Sick leave", absent: "Absent" };
const GRACE_MS = 30 * 60 * 1000; // same 30-minute grace as the Records page's missed check-ins
const REFRESH_MS = 2 * 60 * 1000;

const STATUS = {
  in: { label: "Checked in", cls: "info" },
  late: { label: "Not in yet", cls: "pending" },
  none: { label: "No visit yet", cls: "done" },
  done: { label: "Done", cls: "ok" },
  leave: { label: "On leave", cls: "done" },
};

const FILTERS = [
  { id: "all", label: "All" },
  { id: "in", label: "Checked in" },
  { id: "late", label: "Not in yet" },
  { id: "flag", label: "Far from site" },
  { id: "done", label: "Done" },
  { id: "leave", label: "On leave" },
];

function fmtTime(iso) {
  return iso ? new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : "—";
}
function fmtExpected(t) {
  if (!t) return "";
  const [h, m] = t.split(":").map(Number);
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return fmtTime(d.toISOString());
}
function expectedPassed(t, now) {
  if (!t) return false;
  const [h, m] = t.split(":").map(Number);
  const d = new Date(now);
  d.setHours(h, m, 0, 0);
  return now - d >= GRACE_MS;
}

export default function TodayPage() {
  const router = useRouter();
  const [me, setMe] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [people, setPeople] = useState([]);
  const [logs, setLogs] = useState([]);
  const [leaves, setLeaves] = useState([]);
  const [assigns, setAssigns] = useState([]);
  const [review, setReview] = useState(null); // { total, mine }
  const [loadedAt, setLoadedAt] = useState(null);
  const [filter, setFilter] = useState("all");
  const [adminFilter, setAdminFilter] = useState("all");
  const [, setTick] = useState(0);

  const load = useCallback(async () => {
    const todayStart = startOfLocalDay(localDateKey());
    const [p, l, lv, a] = await Promise.all([
      supabase.from("profiles").select("id, full_name, email, mobile, role, admin_id, active"),
      supabase
        .from("attendance_logs")
        .select("id, coordinator_id, location_id, type, captured_at, is_flagged, distance_from_site_m, locations(name)")
        .gte("captured_at", todayStart.toISOString())
        .order("captured_at", { ascending: true }),
      supabase.from("leave_records").select("coordinator_id, reason, note").eq("leave_date", localDateKey()),
      supabase
        .from("location_assignments")
        .select("coordinator_id, location_id, expected_time, store_label, locations(name, active)")
        .eq("active", true),
    ]);
    const err = p.error || l.error || lv.error || a.error;
    setError(err ? err.message : "");
    setPeople(p.data || []);
    setLogs(l.data || []);
    setLeaves(lv.data || []);
    setAssigns((a.data || []).filter((x) => x.locations?.active !== false));
    setLoadedAt(new Date());
  }, []);

  useEffect(() => {
    (async () => {
      const profile = await requireAdmin(router);
      if (!profile) return;
      setMe(profile);
      await load();
      setLoading(false);
      // Sites to review: a count for the side card (every admin can see every site).
      try {
        const flagged = await fetchAll(() =>
          supabase.from("locations").select("id, pm_names, created_by").eq("needs_review", true).neq("active", false)
        );
        setReview({ total: flagged.length, mine: flagged.filter((s) => isMySite(s, profile)).length });
      } catch {
        setReview(null);
      }
    })();
  }, [router, load]);

  // Keep the board fresh while it's open, and the "updated" line honest.
  useEffect(() => {
    if (!me) return;
    const refresh = setInterval(() => { if (!document.hidden) load(); }, REFRESH_MS);
    const clock = setInterval(() => setTick((t) => t + 1), 30 * 1000);
    return () => { clearInterval(refresh); clearInterval(clock); };
  }, [me, load]);

  const adminsById = useMemo(() => {
    const map = {};
    people.filter((p) => p.role === "hr_admin" || p.role === "super_admin").forEach((p) => { map[p.id] = p; });
    return map;
  }, [people]);

  const rows = useMemo(() => {
    const now = new Date();
    const leaveBy = {};
    leaves.forEach((l) => { leaveBy[l.coordinator_id] = l; });
    const logsBy = {};
    logs.forEach((l) => { (logsBy[l.coordinator_id] ||= []).push(l); });
    const assignBy = {};
    assigns.forEach((a) => { (assignBy[a.coordinator_id] ||= []).push(a); });

    return people
      .filter((p) => p.role === "coordinator" && p.active !== false)
      .map((p) => {
        const mine = logsBy[p.id] || [];
        const myAssigns = (assignBy[p.id] || []).slice().sort((a, b) => (a.expected_time || "99").localeCompare(b.expected_time || "99"));
        const leave = leaveBy[p.id] || null;
        // Per site: the latest check-in and whether a check-out followed it.
        const visits = {};
        mine.forEach((l) => {
          const v = (visits[l.location_id] ||= { name: l.locations?.name || "Site", in: null, out: null });
          if (l.type === "check_in") { v.in = l.captured_at; v.out = null; } else v.out = l.captured_at;
        });
        const vs = Object.values(visits);
        const active = vs.find((v) => v.in && !v.out);
        const last = mine[mine.length - 1];
        const flagged = mine.filter((l) => l.is_flagged);
        const firstIn = mine.find((l) => l.type === "check_in");
        const lastOut = [...mine].reverse().find((l) => l.type === "check_out");
        const nextExpected = myAssigns.find((a) => a.expected_time);
        const assignedName = (a) => (a ? `${a.locations?.name || "Site"}${a.store_label ? ` · ${a.store_label}` : ""}` : "");

        let status;
        if (active) status = "in";
        else if (mine.length) status = "done";
        else if (leave) status = "leave";
        else if (nextExpected && expectedPassed(nextExpected.expected_time, now)) status = "late";
        else status = "none";

        let site;
        if (active) site = active.name;
        else if (last) site = last.locations?.name || "Site";
        else if (leave) site = REASON_LABELS[leave.reason] || "Leave";
        else site = assignedName(nextExpected || myAssigns[0]) || "No site assigned";

        return {
          id: p.id,
          name: p.full_name || p.email,
          mobile: p.mobile,
          adminId: p.admin_id || null,
          status,
          site,
          leave,
          flagged,
          expected: nextExpected ? fmtExpected(nextExpected.expected_time) : "",
          in: firstIn ? fmtTime(firstIn.captured_at) : "—",
          out: status === "done" && lastOut ? fmtTime(lastOut.captured_at) : "—",
          order: { in: 0, late: 1, none: 2, done: 3, leave: 4 }[status],
        };
      })
      .sort((a, b) => (b.flagged.length > 0) - (a.flagged.length > 0) || a.order - b.order || a.name.localeCompare(b.name));
  }, [people, logs, leaves, assigns]);

  const scoped = rows.filter((r) => {
    if (!me?.isSuper || adminFilter === "all") return true;
    if (adminFilter === "mine") return r.adminId === me.id;
    if (adminFilter === "unassigned") return !r.adminId;
    return r.adminId === adminFilter;
  });
  const count = (id) => (id === "all" ? scoped.length : id === "flag" ? scoped.filter((r) => r.flagged.length).length : scoped.filter((r) => r.status === id).length);
  const shown = scoped.filter((r) => filter === "all" || (filter === "flag" ? r.flagged.length > 0 : r.status === filter));
  const attention = [
    ...scoped.filter((r) => r.flagged.length).map((r) => ({ kind: "flag", r })),
    ...scoped.filter((r) => r.status === "late").map((r) => ({ kind: "late", r })),
  ];
  const adminOptions = Object.values(adminsById).sort((a, b) => (a.full_name || "").localeCompare(b.full_name || ""));

  if (loading) {
    return (
      <div className="admin-container">
        <p className="muted">Loading today…</p>
      </div>
    );
  }

  const mins = loadedAt ? Math.floor((Date.now() - loadedAt) / 60000) : 0;
  const updated = mins < 1 ? "updated just now" : `updated ${mins} min ago`;
  const dateLine = new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });

  return (
    <div className="admin-container">
      <AdminNav me={me} title="Today" />

      <div className="page-head">
        <p className="muted" style={{ margin: 0 }}>
          {dateLine} · {updated}{" "}
          <button className="link" onClick={load}>Refresh</button>
        </p>
        <div className="page-actions">
          <Link className="btn secondary" href="/admin/records">Records and CSV export</Link>
          <Link className="btn primary" href="/admin/announcements">Send announcement</Link>
        </div>
      </div>

      {error && <div className="error-box" role="alert">{error}</div>}

      <div className="today-grid">
        <section className="card board" aria-labelledby="board-h">
          <div className="board-top">
            <h2 id="board-h">Coordinators</h2>
            {me.isSuper && (
              <label className="inline-field">
                <span>PM</span>
                <select value={adminFilter} onChange={(e) => setAdminFilter(e.target.value)}>
                  <option value="all">All PMs</option>
                  <option value="mine">My coordinators</option>
                  {adminOptions.filter((a) => a.id !== me.id).map((a) => (
                    <option key={a.id} value={a.id}>{a.full_name || a.email}</option>
                  ))}
                  <option value="unassigned">No PM</option>
                </select>
              </label>
            )}
          </div>

          <div className="filter-pills" role="group" aria-label="Filter by status">
            {FILTERS.map((f) => (
              <button
                key={f.id}
                className={`pill ${filter === f.id ? "active" : ""}`}
                aria-pressed={filter === f.id}
                onClick={() => setFilter(f.id)}
              >
                {f.label}
                <span className="pill-count">{count(f.id)}</span>
              </button>
            ))}
          </div>

          <div className="table-scroll">
            <table className="board-table">
              <thead>
                <tr>
                  <th scope="col">Coordinator</th>
                  <th scope="col">Site</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="num">In</th>
                  <th scope="col" className="num">Out</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.id}>
                    <td className="strong">{r.name}</td>
                    <td className="wrap">
                      {r.site}
                      {r.status === "late" && r.expected && <span className="muted"> · expected {r.expected}</span>}
                    </td>
                    <td>
                      <span className="status-cell">
                        <span className={`badge ${STATUS[r.status].cls}`}>{STATUS[r.status].label}</span>
                        {r.flagged.length > 0 && <span className="badge flagged">Far from site</span>}
                      </span>
                    </td>
                    <td className="num">{r.in}</td>
                    <td className="num">{r.out}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {shown.length === 0 && (
            <p className="muted" style={{ margin: 0 }}>
              {scoped.length === 0 ? "No coordinators here yet. Add them on the Coordinators page." : "Nobody matches this filter right now."}
            </p>
          )}
        </section>

        <aside className="today-side">
          <section className="card" aria-labelledby="attn-h">
            <h2 id="attn-h">Needs your attention</h2>
            {attention.length === 0 && <p className="muted" style={{ margin: 0 }}>Nothing right now. Late check-ins and check-ins far from the site show up here.</p>}
            <div className="attn-list">
              {attention.map(({ kind, r }) => (
                <div key={`${kind}-${r.id}`} className={`attn-item ${kind}`}>
                  {kind === "flag" ? (
                    <>
                      <p className="attn-title">
                        Checked {r.flagged[0].type === "check_out" ? "out" : "in"} {r.flagged[0].distance_from_site_m ?? "?"} m from the site
                      </p>
                      <p className="muted">{r.name} · {r.flagged[0].locations?.name || "Site"} · {fmtTime(r.flagged[0].captured_at)}</p>
                      <Link href="/admin/records">See photos in Records</Link>
                    </>
                  ) : (
                    <>
                      <p className="attn-title">Not checked in, expected {r.expected}</p>
                      <p className="muted">{r.name} · {r.site}</p>
                      {r.mobile && <a href={`tel:${r.mobile}`}>Call {formatMobile(r.mobile)}</a>}
                    </>
                  )}
                </div>
              ))}
            </div>
          </section>

          {review && review.total > 0 && (
            <section className="card" aria-labelledby="rev-h">
              <h2 id="rev-h">Sites to review</h2>
              <p className="muted" style={{ marginTop: 0 }}>
                {review.total} site {review.total === 1 ? "pin still needs" : "pins still need"} a PM to confirm {review.total === 1 ? "it" : "them"}.
                {review.mine > 0 && ` Yours: ${review.mine}.`}
              </p>
              <Link className="btn secondary" href={review.mine > 0 ? "/admin/locations?review=mine" : "/admin/locations?review=all"}>
                {review.mine > 0 ? "Review my sites" : "Review sites"}
              </Link>
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}
