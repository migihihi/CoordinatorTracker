"use client";
import { useEffect, useState, useCallback, useMemo } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "../../../lib/supabaseClient";
import { requireAdmin } from "../../../lib/adminAuth";
import AdminNav from "../AdminNav";
import ActionMenu from "../ActionMenu";
import CredentialsCard from "../CredentialsCard";

// Super admin only: create admins and super admins, assign coordinators to admins.
export default function TeamPage() {
  const router = useRouter();
  const [me, setMe] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [people, setPeople] = useState([]);
  const [newAdmin, setNewAdmin] = useState({ full_name: "", email: "" });
  const [creating, setCreating] = useState(false);
  const [creds, setCreds] = useState(null);
  const [savingId, setSavingId] = useState(null);
  const [search, setSearch] = useState("");
  const [onlyUnassigned, setOnlyUnassigned] = useState(false);
  const [showInactive, setShowInactive] = useState(false);
  const [view, setView] = useState("team"); // team | super
  const [newSuper, setNewSuper] = useState({ full_name: "", email: "" });

  const load = useCallback(async () => {
    const { data, error: err } = await supabase
      .from("profiles")
      .select("id, full_name, email, role, admin_id, active, created_at")
      .order("full_name");
    if (err) setError(err.message);
    setPeople(data || []);
  }, []);

  useEffect(() => {
    (async () => {
      const profile = await requireAdmin(router, { superOnly: true });
      if (!profile) return;
      setMe(profile);
      await load();
      setLoading(false);
    })();
  }, [router, load]);

  const admins = useMemo(() => people.filter((p) => p.role === "hr_admin"), [people]);
  const supers = useMemo(() => people.filter((p) => p.role === "super_admin"), [people]);
  // Coordinators can belong to an admin or a super admin.
  const activeAdmins = useMemo(
    () => people.filter((p) => (p.role === "hr_admin" || p.role === "super_admin") && p.active !== false),
    [people]
  );
  const activeSuperCount = supers.filter((p) => p.active !== false).length;
  const coordinators = useMemo(() => {
    let list = people.filter((p) => p.role === "coordinator");
    if (onlyUnassigned) list = list.filter((p) => !p.admin_id);
    if (!showInactive) list = list.filter((p) => p.active !== false);
    const q = search.trim().toLowerCase();
    if (q) list = list.filter((p) => `${p.full_name} ${p.email}`.toLowerCase().includes(q));
    return list;
  }, [people, search, onlyUnassigned, showInactive]);
  const unassignedCount = people.filter((p) => p.role === "coordinator" && !p.admin_id && p.active !== false).length;
  const inactiveCoordCount = people.filter((p) => p.role === "coordinator" && p.active === false).length;

  async function setActive(person, active) {
    setError("");
    const who = person.full_name || person.email;
    const theirs = people.filter((p) => p.role === "coordinator" && p.admin_id === person.id && p.active !== false).length;
    const note = theirs ? `\n\nTheir ${theirs} coordinator${theirs === 1 ? "" : "s"} will still be able to check in, but only super admins will see them until you move them to another admin.` : "";
    if (!active && !window.confirm(`Deactivate ${who}? They won't be able to sign in. Their history is kept, and you can reactivate them later.${note}`)) return;
    setSavingId(person.id);
    const { error: err } = await supabase.from("profiles").update({ active }).eq("id", person.id);
    setSavingId(null);
    if (err) { setError(err.message); return; }
    setPeople((prev) => prev.map((p) => (p.id === person.id ? { ...p, active } : p)));
    flash(active ? `${who} reactivated.` : `${who} deactivated.`);
  }

  async function removeAdminRights(admin) {
    setError("");
    const theirs = people.filter((p) => p.role === "coordinator" && p.admin_id === admin.id);
    const who = admin.full_name || admin.email;
    const extra = theirs.length ? ` Their ${theirs.length} coordinator${theirs.length === 1 ? "" : "s"} will become unassigned.` : "";
    if (!window.confirm(`Remove admin rights from ${who}? They'll become a regular coordinator account.${extra}`)) return;
    setSavingId(admin.id);
    if (theirs.length) {
      const { error: uErr } = await supabase.from("profiles").update({ admin_id: null }).eq("admin_id", admin.id);
      if (uErr) { setSavingId(null); setError(uErr.message); return; }
    }
    const { error: err } = await supabase.from("profiles").update({ role: "coordinator" }).eq("id", admin.id);
    setSavingId(null);
    if (err) { setError(err.message); return; }
    flash(`${who} is no longer an admin.${extra}`);
    load();
  }

  async function resetPassword(person) {
    setError("");
    const who = person.full_name || person.email;
    if (!window.confirm(`Make a new temporary password for ${who}? Their current password will stop working, and they'll set a new one when they sign in.`)) return;
    setSavingId(person.id);
    const { data, error: fnErr } = await supabase.functions.invoke("manage-coordinator", {
      body: { action: "reset_password", user_id: person.id },
    });
    let message = data?.error;
    if (fnErr) {
      try { message = (await fnErr.context.json()).error; } catch { message = fnErr.message; }
    }
    setSavingId(null);
    if (message) { setError(message); return; }
    setCreds({ name: who, email: person.email, password: data.temp_password, reset: true });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function flash(msg) {
    setNotice(msg);
    setTimeout(() => setNotice(""), 3500);
  }

  async function createAdmin(e, role = "hr_admin") {
    e.preventDefault();
    setError("");
    const form = role === "super_admin" ? newSuper : newAdmin;
    const full_name = form.full_name.trim();
    const email = form.email.trim();
    if (!full_name || !email) { setError(`Enter the ${role === "super_admin" ? "super admin" : "admin"}'s name and email.`); return; }
    setCreating(true);
    const { data, error: fnErr } = await supabase.functions.invoke("create-admin", { body: { full_name, email, role } });
    let message = data?.error;
    if (fnErr) {
      try { message = (await fnErr.context.json()).error; } catch { message = fnErr.message; }
    }
    setCreating(false);
    if (message) { setError(message); return; }
    if (role === "super_admin") setNewSuper({ full_name: "", email: "" });
    else setNewAdmin({ full_name: "", email: "" });
    if (data?.temp_password) {
      setCreds({ name: full_name, email: data.email || email, password: data.temp_password });
    } else {
      flash(`${full_name} already had an account and is now ${role === "super_admin" ? "a super admin" : "an admin"}.`);
    }
    load();
  }

  async function removeSuperAccess(person) {
    setError("");
    const who = person.full_name || person.email;
    if (!window.confirm(`Remove super admin access from ${who}? They'll stay on as a regular admin and keep any coordinators assigned to them.`)) return;
    setSavingId(person.id);
    const { error: err } = await supabase.from("profiles").update({ role: "hr_admin" }).eq("id", person.id);
    setSavingId(null);
    if (err) { setError(err.message); return; }
    flash(`${who} is now a regular admin.`);
    load();
  }

  async function setAdminFor(coordId, adminId) {
    setError("");
    setSavingId(coordId);
    const { error: err } = await supabase
      .from("profiles")
      .update({ admin_id: adminId || null })
      .eq("id", coordId);
    setSavingId(null);
    if (err) { setError(err.message); return; }
    setPeople((prev) => prev.map((p) => (p.id === coordId ? { ...p, admin_id: adminId || null } : p)));
  }

  if (loading) return <div className="admin-container"><p className="muted">Loading...</p></div>;

  return (
    <div className="admin-container">
      <AdminNav me={me} title="Team" />

      {error && <div className="error-box">{error}</div>}
      {notice && <div className="card status-done" style={{ padding: "10px 14px" }}>{notice}</div>}
      {creds && <CredentialsCard creds={creds} onClose={() => setCreds(null)} />}

      <div className="tab-row">
        <button className={`tab-btn ${view === "team" ? "active" : ""}`} onClick={() => { setView("team"); setError(""); }}>
          Admins &amp; coordinators
        </button>
        <button className={`tab-btn ${view === "super" ? "active" : ""}`} onClick={() => { setView("super"); setError(""); }}>
          Super admins ({activeSuperCount})
        </button>
      </div>

      {view === "super" && (
        <>
          <div className="card">
            <h2 style={{ marginBottom: 4 }}>Add a super admin</h2>
            <p className="muted" style={{ marginTop: 0 }}>
              Super admins see every coordinator, site and record, and can manage admins and other super admins.
              You&apos;ll get a temporary password to send them. If the email already has an account, it&apos;s promoted instead.
            </p>
            <form onSubmit={(e) => createAdmin(e, "super_admin")} className="filter-row">
              <label className="field" style={{ flex: 1, minWidth: 180 }}>
                <span>Full name</span>
                <input value={newSuper.full_name} onChange={(e) => setNewSuper({ ...newSuper, full_name: e.target.value })} />
              </label>
              <label className="field" style={{ flex: 1, minWidth: 200 }}>
                <span>Email</span>
                <input type="email" value={newSuper.email} autoCapitalize="none"
                  onChange={(e) => setNewSuper({ ...newSuper, email: e.target.value })} />
              </label>
              <button type="submit" className="primary" style={{ width: "auto", marginBottom: 0 }} disabled={creating}>
                {creating ? "Creating..." : "Create super admin"}
              </button>
            </form>
          </div>

          <div className="card" style={{ overflowX: "auto" }}>
            <h2>Super admins ({supers.length})</h2>
            <table>
              <thead>
                <tr><th>Name</th><th>Email</th><th>Status</th><th></th></tr>
              </thead>
              <tbody>
                {supers.map((p) => {
                  const isMe = p.id === me.id;
                  const lastOne = p.active !== false && activeSuperCount <= 1;
                  return (
                    <tr key={p.id} style={p.active === false ? { opacity: 0.6 } : undefined}>
                      <td>{p.full_name}{isMe && <span className="badge done" style={{ marginLeft: 6 }}>You</span>}</td>
                      <td>{p.email}</td>
                      <td>{p.active === false ? <span className="badge flagged">Deactivated</span> : <span className="badge ok">Active</span>}</td>
                      <td className="cell-actions">
                        {isMe ? (
                          <span className="muted">Another super admin can change your access</span>
                        ) : (
                          <ActionMenu
                            label={`Actions for ${p.full_name || p.email}`}
                            disabled={savingId === p.id}
                            items={[
                              p.active !== false && { label: "Reset password", onSelect: () => resetPassword(p) },
                              {
                                label: p.active === false ? "Reactivate" : "Deactivate",
                                disabled: lastOne,
                                hint: lastOne ? "Needs another active super admin" : undefined,
                                onSelect: () => setActive(p, p.active === false),
                              },
                              { divider: true },
                              {
                                label: "Remove super admin access",
                                danger: true,
                                disabled: lastOne,
                                hint: lastOne ? "Needs another active super admin" : undefined,
                                onSelect: () => removeSuperAccess(p),
                              },
                            ]}
                          />
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      {view === "team" && (
      <>
      <div className="card">
        <h2 style={{ marginBottom: 4 }}>Add an admin</h2>
        <p className="muted" style={{ marginTop: 0 }}>
          You&apos;ll get a temporary password to send them; they set their own at first sign-in. Admins only see the coordinators assigned to them.
        </p>
        <form onSubmit={createAdmin} className="filter-row">
          <label className="field" style={{ flex: 1, minWidth: 180 }}>
            <span>Full name</span>
            <input value={newAdmin.full_name} onChange={(e) => setNewAdmin({ ...newAdmin, full_name: e.target.value })} />
          </label>
          <label className="field" style={{ flex: 1, minWidth: 200 }}>
            <span>Email</span>
            <input type="email" value={newAdmin.email} onChange={(e) => setNewAdmin({ ...newAdmin, email: e.target.value })} />
          </label>
          <button type="submit" className="primary" style={{ width: "auto", marginBottom: 0 }} disabled={creating}>
            {creating ? "Creating..." : "Create admin"}
          </button>
        </form>
      </div>

      <div className="card" style={{ overflowX: "auto" }}>
        <h2>Admins ({admins.length})</h2>
        {admins.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>No admins yet. Add one above.</p>
        ) : (
          <table>
            <thead>
              <tr><th>Name</th><th>Email</th><th>Coordinators</th><th>Status</th><th></th></tr>
            </thead>
            <tbody>
              {admins.map((a) => (
                <tr key={a.id} style={a.active === false ? { opacity: 0.6 } : undefined}>
                  <td>{a.full_name}</td>
                  <td>{a.email}</td>
                  <td>{people.filter((p) => p.role === "coordinator" && p.admin_id === a.id).length}</td>
                  <td>{a.active === false ? <span className="badge flagged">Deactivated</span> : <span className="badge ok">Active</span>}</td>
                  <td className="cell-actions">
                    <ActionMenu
                      label={`Actions for ${a.full_name || a.email}`}
                      disabled={savingId === a.id}
                      items={[
                        a.active !== false && { label: "Reset password", onSelect: () => resetPassword(a) },
                        { label: a.active === false ? "Reactivate" : "Deactivate", onSelect: () => setActive(a, a.active === false) },
                        { divider: true },
                        { label: "Remove admin rights", danger: true, onSelect: () => removeAdminRights(a) },
                      ]}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="card" style={{ overflowX: "auto" }}>
        <h2 style={{ marginBottom: 4 }}>Coordinators</h2>
        <p className="muted" style={{ marginTop: 0 }}>
          Choose which admin each coordinator belongs to.
          {unassignedCount > 0 && <> <strong>{unassignedCount} unassigned.</strong></>}
        </p>
        <div className="filter-row" style={{ marginBottom: 10 }}>
          <label className="field" style={{ flex: 1, minWidth: 200 }}>
            <span>Search</span>
            <input placeholder="Name or email" value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
          <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "0.9rem", paddingBottom: 10 }}>
            <input type="checkbox" style={{ width: "auto", margin: 0 }} checked={onlyUnassigned}
              onChange={(e) => setOnlyUnassigned(e.target.checked)} />
            Unassigned only
          </label>
          {inactiveCoordCount > 0 && (
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "0.9rem", paddingBottom: 10 }}>
              <input type="checkbox" style={{ width: "auto", margin: 0 }} checked={showInactive}
                onChange={(e) => setShowInactive(e.target.checked)} />
              Show deactivated ({inactiveCoordCount})
            </label>
          )}
        </div>
        <table>
          <thead>
            <tr><th>Coordinator</th><th>Email</th><th>Admin</th><th></th></tr>
          </thead>
          <tbody>
            {coordinators.map((c) => (
              <tr key={c.id} className={!c.admin_id && c.active !== false ? "flagged-row" : ""} style={c.active === false ? { opacity: 0.6 } : undefined}>
                <td>{c.full_name}</td>
                <td>{c.email}</td>
                <td>
                  <select
                    style={{ marginBottom: 0, minWidth: 180 }}
                    value={c.admin_id || ""}
                    disabled={savingId === c.id}
                    onChange={(e) => setAdminFor(c.id, e.target.value)}
                  >
                    <option value="">Unassigned</option>
                    {c.admin_id && !activeAdmins.some((a) => a.id === c.admin_id) && (
                      <option value={c.admin_id}>
                        {people.find((p) => p.id === c.admin_id)?.full_name || "Unknown"} (deactivated)
                      </option>
                    )}
                    {activeAdmins.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.full_name || a.email}{a.role === "super_admin" ? " (super admin)" : ""}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <button className="link" style={{ color: c.active === false ? "var(--primary)" : "var(--danger)" }}
                    disabled={savingId === c.id} onClick={() => setActive(c, c.active === false)}>
                    {c.active === false ? "Reactivate" : "Deactivate"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {coordinators.length === 0 && <p className="muted" style={{ marginTop: 10 }}>No coordinators match.</p>}
      </div>
      </>
      )}
    </div>
  );
}
